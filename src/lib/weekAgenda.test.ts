import { describe, expect, it } from "vitest";
import type { GoogleCalendarEvent } from "./data/GoogleCalendarDataAccess";
import type { PlannedBlock, WeekPlan } from "./engine/weekPlan";
import { buildWeekAgenda } from "./weekAgenda";
import type { AgendaDay, AgendaEntry, BuildWeekAgendaInput } from "./weekAgenda";

const MON = "2026-12-07";
const TUE = "2026-12-08";

function at(day: number, hours: number, minutes = 0): Date {
    return new Date(2026, 11, day, hours, minutes);
}

function block(
    taskId: string,
    kind: "work" | "break",
    start: Date,
    end: Date,
    overrides: Partial<PlannedBlock> = {},
): PlannedBlock {
    return { taskId, kind, start, end, workPeriodIndex: 0, ...overrides };
}

function planWith(blocksByDay: Record<string, PlannedBlock[]>): WeekPlan {
    return { blocksByDay, horizonWeekStartKey: MON, cutOff: [], unplaced: [], lateTaskIds: [] };
}

function event(id: string, title: string, start: Date, end: Date, overrides: Partial<GoogleCalendarEvent> = {}): GoogleCalendarEvent {
    return { id, title, start: start.toISOString(), end: end.toISOString(), allDay: false, ...overrides };
}

function build(overrides: Partial<BuildWeekAgendaInput> = {}): AgendaDay[] {
    return buildWeekAgenda({
        weekStartKey: MON,
        now: at(7, 8),
        plan: planWith({}),
        events: [],
        scheduleItemBlocks: [],
        scheduleItemMarkers: [],
        workMinutes: 25,
        startOfDay: "09:00",
        endOfDay: "17:00",
        ...overrides,
    });
}

function day(days: readonly AgendaDay[], key: string): AgendaDay {
    const found = days.find((candidate) => candidate.dateKey === key);
    if (!found) throw new Error(`No agenda day for ${key}`);
    return found;
}

function entriesOf(agendaDay: AgendaDay): AgendaEntry[] {
    return agendaDay.items.flatMap((item) => (item.kind === "overlap" ? item.entries : [item]));
}

function entriesOn(days: readonly AgendaDay[], key: string, kind: AgendaEntry["kind"]): AgendaEntry[] {
    return entriesOf(day(days, key)).filter((entry) => entry.kind === kind);
}

describe("buildWeekAgenda", () => {
    it("merges three back-to-back Work periods of one Task into one entry with no breaks", () => {
        const days = build({
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 25)),
                    block("a", "break", at(7, 9, 25), at(7, 9, 30)),
                    block("a", "work", at(7, 9, 30), at(7, 9, 55), { workPeriodIndex: 1 }),
                    block("a", "break", at(7, 9, 55), at(7, 10)),
                    block("a", "work", at(7, 10), at(7, 10, 25), { workPeriodIndex: 2 }),
                ],
            }),
        });

        const work = entriesOn(days, MON, "work");
        expect(work).toHaveLength(1);
        expect(work[0]).toMatchObject({
            taskId: "a",
            id: `work:a:${at(7, 9).getTime()}`,
            start: at(7, 9),
            end: at(7, 10, 25),
            workPeriods: 3,
            late: false,
            pinned: false,
            running: false,
        });
        expect(entriesOn(days, MON, "break")).toHaveLength(0);
    });

    it("splits one Task into two entries when a meeting interrupts it", () => {
        const days = build({
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 25)),
                    block("a", "work", at(7, 10), at(7, 10, 25), { workPeriodIndex: 1 }),
                ],
            }),
            events: [event("meeting", "Meeting", at(7, 9, 25), at(7, 10))],
        });

        const work = entriesOn(days, MON, "work");
        expect(work.map((entry) => (entry.kind === "work" ? [entry.start, entry.end] : null))).toEqual([
            [at(7, 9), at(7, 9, 25)],
            [at(7, 10), at(7, 10, 25)],
        ]);
    });

    it("keeps split pieces of one Work period as fractions of a Work period", () => {
        const days = build({
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 20)),
                    block("a", "work", at(7, 9, 40), at(7, 9, 45), { workPeriodIndex: 0 }),
                ],
            }),
            events: [event("meeting", "Meeting", at(7, 9, 20), at(7, 9, 40))],
        });

        const work = entriesOn(days, MON, "work");
        expect(work.map((entry) => entry.kind === "work" ? entry.workPeriods : null)).toEqual([0.8, 0.2]);
    });

    it("keeps a break before a different Task as a break entry", () => {
        const days = build({
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 25)),
                    block("a", "break", at(7, 9, 25), at(7, 9, 30)),
                    block("b", "work", at(7, 9, 30), at(7, 9, 55)),
                ],
            }),
        });

        expect(entriesOn(days, MON, "break")).toEqual([
            expect.objectContaining({ start: at(7, 9, 25), end: at(7, 9, 30) }),
        ]);
        expect(entriesOn(days, MON, "work")).toHaveLength(2);
    });

    it("shows free gaps of 30 minutes or more and hides shorter ones", () => {
        const long = build({
            events: [
                event("m1", "First", at(8, 9), at(8, 9, 15)),
                event("m2", "Second", at(8, 10), at(8, 10, 15)),
            ],
        });
        expect(entriesOn(long, TUE, "free")).toContainEqual(
            expect.objectContaining({ start: at(8, 9, 15), end: at(8, 10), minutes: 45 }),
        );

        const exact = build({
            events: [
                event("m1", "First", at(8, 9), at(8, 9, 15)),
                event("m2", "Second", at(8, 9, 45), at(8, 10)),
            ],
        });
        expect(entriesOn(exact, TUE, "free")).toContainEqual(
            expect.objectContaining({ start: at(8, 9, 15), end: at(8, 9, 45), minutes: 30 }),
        );

        const short = build({
            events: [
                event("m1", "First", at(8, 9), at(8, 9, 15)),
                event("m2", "Second", at(8, 9, 40), at(8, 9, 55)),
            ],
        });
        expect(entriesOn(short, TUE, "free").some((entry) => entry.kind === "free" && entry.minutes === 25)).toBe(false);
        expect(entriesOn(short, TUE, "free").some((entry) => entry.start.getTime() === at(8, 9, 15).getTime())).toBe(false);
    });

    it("shows free time before the first entry and after the last", () => {
        const days = build({
            events: [event("meeting", "Meeting", at(8, 10), at(8, 11))],
        });

        const free = entriesOn(days, TUE, "free");
        expect(free).toContainEqual(
            expect.objectContaining({ start: at(8, 9), end: at(8, 10), minutes: 60 }),
        );
        expect(free).toContainEqual(
            expect.objectContaining({ start: at(8, 11), end: at(8, 17), minutes: 360 }),
        );
    });

    it("puts two overlapping meetings side by side and three stacked", () => {
        const two = build({
            events: [
                event("a", "A", at(8, 9), at(8, 10)),
                event("b", "B", at(8, 9, 30), at(8, 10, 30)),
            ],
        });
        const twoGroup = day(two, TUE).items.find((item) => item.kind === "overlap");
        expect(twoGroup).toMatchObject({ kind: "overlap", layout: "side-by-side" });
        if (twoGroup?.kind === "overlap") expect(twoGroup.entries).toHaveLength(2);

        const three = build({
            events: [
                event("a", "A", at(8, 9), at(8, 10)),
                event("b", "B", at(8, 9, 30), at(8, 10, 30)),
                event("c", "C", at(8, 10), at(8, 11)),
            ],
        });
        const threeGroup = day(three, TUE).items.find((item) => item.kind === "overlap");
        expect(threeGroup).toMatchObject({ kind: "overlap", layout: "stacked" });
        if (threeGroup?.kind === "overlap") expect(threeGroup.entries).toHaveLength(3);
    });

    it("groups a tick with a meeting at the same start minute", () => {
        const days = build({
            events: [event("meeting", "Meeting", at(8, 11, 30), at(8, 12, 30))],
            scheduleItemMarkers: [
                { itemId: "potty", label: "Potty", activityType: "potty", start: at(8, 12) },
            ],
        });

        const group = day(days, TUE).items.find((item) => item.kind === "overlap");
        expect(group).toMatchObject({ kind: "overlap", layout: "side-by-side" });
        if (group?.kind === "overlap") {
            expect(group.entries.map((entry) => entry.kind).sort()).toEqual(["event", "tick"]);
        }
    });

    it("passes late, pinned and running through a merge", () => {
        const days = build({
            now: at(7, 9, 5),
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 25), { late: true }),
                    block("a", "break", at(7, 9, 25), at(7, 9, 30)),
                    block("a", "work", at(7, 9, 30), at(7, 9, 55), { workPeriodIndex: 1, pinned: true }),
                ],
            }),
            activeWork: { taskId: "a", start: at(7, 9, 10), end: at(7, 9, 20) },
        });

        expect(entriesOn(days, MON, "work")).toEqual([
            expect.objectContaining({ late: true, pinned: true, running: true }),
        ]);
    });

    it("sets nowIndex and past for today, and past for earlier but not later days", () => {
        const today = build({
            now: at(7, 10),
            events: [
                event("past", "Past", at(7, 9), at(7, 9, 30)),
                event("just-past", "Just past", at(7, 9, 30), at(7, 10)),
                event("next", "Next", at(7, 10, 15), at(7, 11)),
            ],
        });
        const todayItems = day(today, MON).items;
        expect(day(today, MON).nowIndex).toBe(2);
        expect(todayItems[0]).toMatchObject({ past: true });
        expect(todayItems[1]).toMatchObject({ past: true });
        expect(todayItems[2]).toMatchObject({ past: false });
        expect(todayItems[3]).toMatchObject({ kind: "free", past: false });

        const earlier = build({
            now: at(8, 10),
            events: [event("past", "Past", at(7, 9), at(7, 10))],
        });
        expect(day(earlier, MON).nowIndex).toBeNull();
        expect(entriesOf(day(earlier, MON)).every((entry) => entry.past)).toBe(true);

        const later = build({
            now: at(7, 10),
            events: [event("next", "Next", at(8, 9), at(8, 10))],
        });
        expect(day(later, TUE).nowIndex).toBeNull();
        expect(entriesOf(day(later, TUE)).every((entry) => entry.past === false)).toBe(true);
    });

    it("keeps all-day events out of items and drops events pushed for a Task", () => {
        const allDay: GoogleCalendarEvent = {
            id: "holiday",
            title: "Holiday",
            start: "2026-12-08",
            end: "2026-12-09",
            allDay: true,
        };
        const pushed = event("focus", "Focus", at(8, 9), at(8, 9, 25), { taskId: "a" });
        const plain = event("standup", "Standup", at(8, 10), at(8, 11));
        const days = build({ events: [allDay, pushed, plain] });

        expect(day(days, TUE).allDayEvents).toEqual([allDay]);
        expect(days.flatMap((agendaDay) => agendaDay.allDayEvents)).toEqual([allDay]);
        expect(entriesOn(days, TUE, "event").map((entry) => entry.id)).toEqual(["event:standup"]);
    });

    it("is stable for the same input", () => {
        const input: BuildWeekAgendaInput = {
            weekStartKey: MON,
            now: at(7, 10),
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 25)),
                    block("a", "break", at(7, 9, 25), at(7, 9, 30)),
                    block("a", "work", at(7, 9, 30), at(7, 9, 55), { workPeriodIndex: 1 }),
                ],
            }),
            events: [
                event("meeting", "Meeting", at(7, 10, 30), at(7, 11)),
                event("meeting-2", "Meeting 2", at(7, 10, 45), at(7, 11, 15)),
            ],
            scheduleItemBlocks: [
                { itemId: "feed", activityType: "feeding", label: "Feed", start: at(7, 12), end: at(7, 12, 10) },
            ],
            scheduleItemMarkers: [
                { itemId: "potty", label: "Potty", activityType: "potty", start: at(7, 13) },
            ],
            activeWork: { taskId: "a", start: at(7, 9, 10), end: at(7, 9, 20) },
            workMinutes: 25,
            startOfDay: "09:00",
            endOfDay: "17:00",
        };

        expect(buildWeekAgenda(input)).toEqual(buildWeekAgenda(input));
    });
});
