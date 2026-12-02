import { describe, expect, it } from "vitest";
import {
    anchorMonth,
    cadencePreview,
    CadenceReviewError,
    collisionKey,
    keepAllRemaining,
    missingDecisions,
    monthlyAnchor,
    planCadenceRemap,
    resolveCadenceRemap,
    stepCadenceAnchor,
    suggestCadenceAnchor,
    type CadenceDecisions,
} from "./cadenceEdit";
import { buildGoalCheckInFixture, buildGoalFixture, buildGoalTrackerFixture } from "./testFixtures";
import { dueState, earlyDeckState, goalGrid, mostRecentCompletedPeriod } from "./periods";
import { maxHabitMetricBuckets } from "./habitMetric";
import { slipSummary } from "./slips";
import { parseGoalSet, serializeGoalSet } from "./goalSetFile";
import type { GoalCadence } from "../../state/types";
import type { LocalDateKey } from "../todos/types";

const EVERY_TWO_SUNDAYS: GoalCadence = { kind: "every-n-weeks", weekday: 0, intervalWeeks: 2 };
const WEEKLY_SUNDAY: GoalCadence = { kind: "every-n-weeks", weekday: 0, intervalWeeks: 1 };
const MONTHLY_SUNDAY: GoalCadence = { kind: "monthly-weekday", weekday: 0 };
const NOW = "2026-12-20T12:00:00.000Z";
const none: CadenceDecisions = { beforeFirst: {}, collisions: {} };

describe("cadencePreview", () => {
    const tracker = buildGoalTrackerFixture({ cadence: EVERY_TWO_SUNDAYS, cadenceAnchorAt: "2026-11-01", createdAt: "2026-11-10T12:00:00.000Z" });

    it("keeps the anchor and the actual first Period apart (creation-date rule)", () => {
        expect(cadencePreview(tracker, { cadence: EVERY_TWO_SUNDAYS, cadenceAnchorAt: "2026-11-01" }, "2026-12-01")).toMatchObject({
            anchor: "2026-11-01",
            first: { periodStart: "2026-11-15", periodEnd: "2026-11-29" },
            current: { periodStart: "2026-11-29", periodEnd: "2026-12-13" },
        });
    });

    it("moves the first Period when the alternating Sunday changes", () => {
        expect(cadencePreview(tracker, { cadence: EVERY_TWO_SUNDAYS, cadenceAnchorAt: "2026-11-08" }, "2026-12-01").first.periodStart).toBe("2026-11-22");
    });

    it("reports no current Period when the proposal starts in the future", () => {
        const preview = cadencePreview(tracker, { cadence: EVERY_TWO_SUNDAYS, cadenceAnchorAt: "2027-01-10" }, "2026-12-01");
        expect(preview.first.periodStart).toBe("2027-01-10");
        expect(preview.current).toBeNull();
    });

    it("identifies a monthly boundary in the preceding month by its nominal month", () => {
        const monthly = buildGoalTrackerFixture({ cadence: MONTHLY_SUNDAY, cadenceAnchorAt: "2026-11-01", createdAt: "2026-10-20T12:00:00.000Z" });
        const preview = cadencePreview(monthly, { cadence: MONTHLY_SUNDAY, cadenceAnchorAt: "2026-11-29" }, "2026-12-10");
        expect(preview.first).toEqual({ periodStart: "2026-11-29", periodEnd: "2027-01-03", monthKey: "2026-12" });
        expect(anchorMonth(MONTHLY_SUNDAY, "2026-11-29")).toBe("2026-12");
        expect(monthlyAnchor(MONTHLY_SUNDAY, "2026-12")).toBe("2026-11-29");
    });

    it("rejects an anchor that is not a cadence occurrence", () => {
        expect(() => cadencePreview(tracker, { cadence: EVERY_TWO_SUNDAYS, cadenceAnchorAt: "2026-11-02" }, "2026-12-01")).toThrow(RangeError);
        expect(() => cadencePreview(tracker, { cadence: MONTHLY_SUNDAY, cadenceAnchorAt: "2026-11-08" }, "2026-12-01")).toThrow(RangeError);
    });
});

describe("anchor stepping and suggestions", () => {
    it("steps every-N-weeks anchors by whole Periods", () => {
        expect(stepCadenceAnchor(EVERY_TWO_SUNDAYS, "2026-11-01", 1)).toBe("2026-11-15");
        expect(stepCadenceAnchor(EVERY_TWO_SUNDAYS, "2026-11-01", -1)).toBe("2026-10-18");
        expect(stepCadenceAnchor(WEEKLY_SUNDAY, "2026-12-27", 1)).toBe("2027-01-03");
    });

    it("steps monthly anchors across snapped boundaries and the year end", () => {
        expect(stepCadenceAnchor(MONTHLY_SUNDAY, "2026-11-01", 1)).toBe("2026-11-29");
        expect(stepCadenceAnchor(MONTHLY_SUNDAY, "2026-11-29", 1)).toBe("2027-01-03");
        expect(stepCadenceAnchor(MONTHLY_SUNDAY, "2027-01-03", -1)).toBe("2026-11-29");
    });

    it("suggests the closest valid anchor, earlier on a tie", () => {
        // Wednesday Nov 4: Sunday Nov 1 is 3 days back, Nov 8 is 4 days ahead.
        expect(suggestCadenceAnchor(WEEKLY_SUNDAY, "2026-11-04")).toBe("2026-11-01");
        expect(suggestCadenceAnchor({ kind: "every-n-weeks", weekday: 6, intervalWeeks: 3 }, "2026-11-01")).toBe("2026-10-31");
        expect(suggestCadenceAnchor(EVERY_TWO_SUNDAYS, "2026-11-08")).toBe("2026-11-08");
        expect(suggestCadenceAnchor(MONTHLY_SUNDAY, "2026-11-08")).toBe("2026-11-01");
        expect(suggestCadenceAnchor(MONTHLY_SUNDAY, "2026-11-22")).toBe("2026-11-29");
        // Monthly Sundays Nov 1 and Nov 29 are 14 days either side of Nov 15.
        expect(suggestCadenceAnchor(MONTHLY_SUNDAY, "2026-11-15")).toBe("2026-11-01");
    });
});

describe("planCadenceRemap", () => {
    const tracker = buildGoalTrackerFixture({ cadence: WEEKLY_SUNDAY, cadenceAnchorAt: "2026-11-01", createdAt: "2026-10-25T12:00:00.000Z" });
    const goal = buildGoalFixture({ createdAt: "2026-10-25T12:00:00.000Z" });
    const other = buildGoalFixture({ id: "goal-other", title: "Other", sortOrder: 1, createdAt: "2026-10-25T12:00:00.000Z" });
    const checkIn = (id: string, periodStart: LocalDateKey, fields: Parameters<typeof buildGoalCheckInFixture>[0] = {}) =>
        buildGoalCheckInFixture({ id, periodStart, ...fields });

    it("moves each weekly Check-in into the monthly Period and reports collisions in Period order", () => {
        const rows = [checkIn("a", "2026-11-01"), checkIn("b", "2026-11-08"), checkIn("c", "2026-11-29"), checkIn("o", "2026-11-08", { goalId: other.id })];
        const plan = planCadenceRemap({ tracker, goals: [goal, other], checkIns: rows, proposal: { cadence: MONTHLY_SUNDAY, cadenceAnchorAt: "2026-11-01" } });
        expect(plan.beforeFirst).toEqual([]);
        expect(plan.collisions.map(row => [row.key, row.candidates.map(source => source.checkIn.id)])).toEqual([
            [collisionKey(goal.id, "2026-11-01"), ["a", "b"]],
        ]);
        expect(plan.sources.find(source => source.checkIn.id === "c")!.destination!.monthKey).toBe("2026-12");
        expect(resolveCadenceRemap(plan, keepAllRemaining(plan, none), NOW).deletes).toEqual(["b"]);
    });

    it("splits a monthly Check-in into the weekly Period that holds the Goal's creation date", () => {
        const monthly = buildGoalTrackerFixture({ cadence: MONTHLY_SUNDAY, cadenceAnchorAt: "2026-11-01", createdAt: "2026-10-25T12:00:00.000Z" });
        const late = buildGoalFixture({ id: "goal-late", createdAt: "2026-12-12T12:00:00.000Z" });
        const plan = planCadenceRemap({ tracker: monthly, goals: [late], checkIns: [checkIn("d", "2026-11-29", { goalId: late.id })], proposal: { cadence: WEEKLY_SUNDAY, cadenceAnchorAt: "2026-11-01" } });
        expect(plan.sources[0].mappedFrom).toBe("2026-12-12");
        expect(plan.sources[0].destination).toMatchObject({ periodStart: "2026-12-06", periodEnd: "2026-12-13" });
        expect(resolveCadenceRemap(plan, none, NOW).upserts).toEqual([{ ...checkIn("d", "2026-11-29", { goalId: late.id }), periodStart: "2026-12-06", updatedAt: NOW }]);
    });

    it("narrows the interval without collisions and widens it with collisions", () => {
        const biweekly = buildGoalTrackerFixture({ cadence: EVERY_TWO_SUNDAYS, cadenceAnchorAt: "2026-11-01", createdAt: "2026-10-25T12:00:00.000Z" });
        const rows = [checkIn("a", "2026-11-01"), checkIn("b", "2026-11-15")];
        const narrow = planCadenceRemap({ tracker: biweekly, goals: [goal], checkIns: rows, proposal: { cadence: WEEKLY_SUNDAY, cadenceAnchorAt: "2026-11-01" } });
        expect(narrow.collisions).toEqual([]);
        expect(resolveCadenceRemap(narrow, none, NOW)).toEqual({ upserts: [], deletes: [] });
        const wide = planCadenceRemap({ tracker: biweekly, goals: [goal], checkIns: rows, proposal: { cadence: { kind: "every-n-weeks", weekday: 0, intervalWeeks: 4 }, cadenceAnchorAt: "2026-11-01" } });
        expect(wide.collisions).toHaveLength(1);
    });

    it("requires a move or discard for Check-ins before the revised first Period, and a move can collide", () => {
        const rows = [checkIn("a", "2026-11-01", { did: "early" }), checkIn("b", "2026-11-15", { did: "kept" })];
        const plan = planCadenceRemap({ tracker, goals: [goal], checkIns: rows, proposal: { cadence: WEEKLY_SUNDAY, cadenceAnchorAt: "2026-11-15" } });
        expect(plan.first.periodStart).toBe("2026-11-15");
        expect(plan.beforeFirst.map(source => source.checkIn.id)).toEqual(["a"]);
        expect(missingDecisions(plan, none)).toEqual({ beforeFirst: ["a"], collisions: [] });
        expect(() => resolveCadenceRemap(plan, none, NOW)).toThrow(CadenceReviewError);

        expect(resolveCadenceRemap(plan, { beforeFirst: { a: "discard" }, collisions: {} }, NOW)).toEqual({ upserts: [], deletes: ["a"] });

        const moved = planCadenceRemap({ tracker, goals: [goal], checkIns: rows, proposal: plan.proposal, decisions: { beforeFirst: { a: "move" }, collisions: {} } });
        expect(moved.collisions.map(row => row.key)).toEqual([collisionKey(goal.id, "2026-11-15")]);
        const kept = resolveCadenceRemap(moved, { beforeFirst: { a: "move" }, collisions: { [moved.collisions[0].key]: { kind: "keep", checkInId: "a" } } }, NOW);
        expect(kept).toEqual({ upserts: [{ ...rows[0], periodStart: "2026-11-15", updatedAt: NOW }], deletes: ["b"] });
    });

    it("keeps one Check-in per Goal and Period and merges deterministically under ADR 0003", () => {
        const rows = [
            checkIn("b", "2026-11-08", { did: "second did", current: "", missReason: "busy", planned: [{ text: "Write docs", dueDate: null }, { text: "Ship", dueDate: "2026-12-01" }], statusPill: "blocked", isFocus: true, evidenceTaskIds: ["t2", "t1"] }),
            checkIn("a", "2026-11-01", { did: "first did", current: "now", missReason: "", planned: [{ text: "Write docs", dueDate: null }], statusPill: "at-risk", isFocus: false, evidenceTaskIds: ["t1"] }),
        ];
        const plan = planCadenceRemap({ tracker, goals: [goal], checkIns: rows, proposal: { cadence: MONTHLY_SUNDAY, cadenceAnchorAt: "2026-11-01" } });
        const result = resolveCadenceRemap(plan, keepAllRemaining(plan, none), NOW);
        expect(result.deletes).toEqual(["b"]);
        expect(result.upserts).toEqual([{
            ...rows[1],
            id: "a",
            periodStart: "2026-11-01",
            did: "Nov 1 – Nov 7, 2026:\nfirst did\n\nNov 8 – Nov 14, 2026:\nsecond did",
            current: "Nov 1 – Nov 7, 2026:\nnow",
            missReason: "Nov 8 – Nov 14, 2026:\nbusy",
            planned: [{ text: "Write docs", dueDate: null }, { text: "Ship", dueDate: "2026-12-01" }],
            statusPill: "blocked",
            isFocus: true,
            evidenceTaskIds: ["t1", "t2"],
            updatedAt: NOW,
        }]);
    });

    it("lets a manual decision override Keep all and fills only the remaining collisions", () => {
        const rows = [checkIn("a", "2026-11-01"), checkIn("b", "2026-11-08"), checkIn("c", "2026-11-29"), checkIn("d", "2026-12-06")];
        const plan = planCadenceRemap({ tracker, goals: [goal], checkIns: rows, proposal: { cadence: MONTHLY_SUNDAY, cadenceAnchorAt: "2026-11-01" } });
        expect(plan.collisions).toHaveLength(2);
        const manual: CadenceDecisions = { beforeFirst: {}, collisions: { [plan.collisions[0].key]: { kind: "keep", checkInId: "b" } } };
        const decisions = keepAllRemaining(plan, manual);
        expect(decisions.collisions[plan.collisions[0].key]).toEqual({ kind: "keep", checkInId: "b" });
        expect(decisions.collisions[plan.collisions[1].key]).toEqual({ kind: "merge" });
        const result = resolveCadenceRemap(plan, decisions, NOW);
        expect(result.deletes.sort()).toEqual(["a", "d"]);
        expect(result.upserts.map(row => [row.id, row.periodStart])).toEqual([["b", "2026-11-01"], ["c", "2026-11-29"]]);
    });

    it("signs the source Check-ins so a changed Check-in invalidates the review", () => {
        const proposal = { cadence: MONTHLY_SUNDAY, cadenceAnchorAt: "2026-11-01" as LocalDateKey };
        const before = planCadenceRemap({ tracker, goals: [goal], checkIns: [checkIn("a", "2026-11-01")], proposal });
        const after = planCadenceRemap({ tracker, goals: [goal], checkIns: [checkIn("a", "2026-11-01", { updatedAt: NOW })], proposal });
        expect(before.sourceSignature).not.toBe(after.sourceSignature);
        expect(before.unchanged).toBe(false);
        expect(planCadenceRemap({ tracker, goals: [goal], checkIns: [], proposal: { cadence: WEEKLY_SUNDAY, cadenceAnchorAt: "2026-11-01" } }).unchanged).toBe(true);
    });
});

describe("downstream consumers on the revised Periods", () => {
    it("drive due state, deck availability, habit buckets, Slips and Goal tracker files from the revised grid", () => {
        const before = buildGoalTrackerFixture({ cadence: WEEKLY_SUNDAY, cadenceAnchorAt: "2026-11-01", createdAt: "2026-10-25T12:00:00.000Z", lastBuiltPeriodStart: "2026-11-29" });
        const goal = buildGoalFixture({ createdAt: "2026-10-25T12:00:00.000Z" });
        const rows = [
            buildGoalCheckInFixture({ id: "a", periodStart: "2026-11-01", did: "", planned: [{ text: "Ship", dueDate: null }] }),
            buildGoalCheckInFixture({ id: "b", periodStart: "2026-11-29", did: "Nothing", planned: [{ text: "Ship", dueDate: null }] }),
        ];
        const proposal = { cadence: MONTHLY_SUNDAY, cadenceAnchorAt: "2026-11-01" as LocalDateKey };
        const plan = planCadenceRemap({ tracker: before, goals: [goal], checkIns: rows, proposal });
        const result = resolveCadenceRemap(plan, none, NOW);
        const after = { ...before, cadence: proposal.cadence, cadenceAnchorAt: proposal.cadenceAnchorAt, lastBuiltPeriodStart: null };
        const checkIns = rows.map(row => result.upserts.find(upsert => upsert.id === row.id) ?? row);
        const today: LocalDateKey = "2026-12-10";

        expect(dueState(goalGrid(before), today)).toMatchObject({ kind: "not-due" });
        expect(dueState(goalGrid(after), today)).toMatchObject({ kind: "due", current: { periodStart: "2026-11-29" }, mostRecentCompleted: { periodStart: "2026-11-01" } });
        expect(mostRecentCompletedPeriod(goalGrid(after), today)?.periodEnd).toBe("2026-11-29");
        expect(earlyDeckState(goalGrid(after), [goal], checkIns, today)).toMatchObject({ kind: "ready", period: { periodStart: "2026-11-29" }, built: false });
        expect(maxHabitMetricBuckets(before.cadence, "daily")).toBe(7);
        expect(maxHabitMetricBuckets(after.cadence, "daily")).toBeGreaterThan(7);
        expect(slipSummary(goal.id, checkIns, "2026-11-29").slippedPeriods).toEqual(["2026-11-29"]);
        const file = parseGoalSet(serializeGoalSet(after, [goal], {}));
        expect(file.tracker.cadence).toEqual(MONTHLY_SUNDAY);
        expect(JSON.stringify(file)).not.toContain("cadenceAnchorAt");
    });
});
