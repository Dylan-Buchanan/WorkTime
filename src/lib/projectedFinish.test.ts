import { describe, expect, it } from "vitest";
import { projectFinish, type ProjectedFinishInput, type ProjectedFinishWork } from "./projectedFinish";
import { EPSILON } from "./timer";

function at(hour: number, minute = 0, day = 6) {
    return new Date(2025, 0, day, hour, minute);
}

function block(start: Date, end: Date) {
    return { start, end };
}

function due(remainingWorkPeriods: number, projectSchedule: ProjectedFinishWork["projectSchedule"] = null) {
    return { remainingWorkPeriods, projectSchedule, due: true };
}

function flexible(count: number) {
    return { ...due(count), due: false };
}

const settings = {
    workMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15,
    segmentLength: 4, startOfDay: "09:00", endOfDay: "21:00",
};

function input(overrides: Partial<ProjectedFinishInput> = {}): ProjectedFinishInput {
    return {
        now: at(10), work: [due(1)], settings, busyIntervals: [], scheduleItemBlocks: [],
        completedInCycle: 0, runningBreakMs: 0, ...overrides,
    };
}

function project(overrides: Partial<ProjectedFinishInput> = {}) {
    return projectFinish(input(overrides));
}

describe("Projected finish", () => {
    it("ends at the last Work period without a trailing break", () => {
        expect(project()).toEqual({
            dayEnd: at(21), dayEnded: false, finish: at(10, 25), focusMinutes: 25,
            breakMinutes: 0, meetingMinutes: 0, leftoverDueWorkPeriods: 0,
        });
        expect(project({ work: [due(2)] })).toMatchObject({
            finish: at(10, 55), focusMinutes: 50, breakMinutes: 5, meetingMinutes: 0,
        });
    });

    it.each([
        [30, 5, at(11, 55)],
        [27, 2, at(11, 52)],
        [25, 0, at(11, 50)],
    ] as const)("cuts the break at 10:%i without making it up", (minute, breakMinutes, finish) => {
        expect(project({
            work: [due(2)], busyIntervals: [block(at(10, minute), at(11, minute))],
        })).toMatchObject({ finish, focusMinutes: 50, breakMinutes, meetingMinutes: 60 });
    });

    it("counts Busy time before the Project opens without delaying work", () => {
        const morning = { now: at(9), work: [due(2, { workableStart: "13:00" })] };
        expect(project(morning).finish).toEqual(at(13, 55));
        expect(project({ ...morning, busyIntervals: [block(at(10), at(11))] }))
            .toMatchObject({ finish: at(13, 55), meetingMinutes: 60 });
    });

    it("clips Busy time to now and ignores meetings after the finish", () => {
        expect(project({ now: at(10, 30), busyIntervals: [block(at(10), at(11))] }))
            .toMatchObject({ finish: at(11, 25), meetingMinutes: 30 });
        expect(project({ busyIntervals: [block(at(15), at(16))] }))
            .toMatchObject({ finish: at(10, 25), meetingMinutes: 0 });
    });

    it("merges overlapping Busy time and Schedule items for placement only", () => {
        expect(project({
            busyIntervals: [block(at(10), at(11))], scheduleItemBlocks: [block(at(10, 30), at(11, 15))],
        })).toMatchObject({ finish: at(11, 40), meetingMinutes: 60 });
    });

    it("splits at exactly ten minutes before a Schedule item", () => {
        expect(project({ scheduleItemBlocks: [block(at(10, 10), at(10, 20))] }))
            .toMatchObject({ finish: at(10, 35), breakMinutes: 0, meetingMinutes: 0 });
    });

    it.each([8, 9, 16, 20])("rejects a split at minute %i with either piece too short", minute => {
        expect(project({ busyIntervals: [block(at(10, minute), at(11))] }).finish).toEqual(at(11, 25));
    });

    it("accepts exactly ten minutes left and resumes before the next unit", () => {
        expect(project({ work: [due(2)], busyIntervals: [block(at(10, 15), at(11))] }))
            .toMatchObject({ finish: at(11, 40), breakMinutes: 5 });
    });

    it("caps overflow at End of day and counts only due leftovers", () => {
        expect(project({ now: at(18), work: [due(10)] }))
            .toMatchObject({ finish: at(21), leftoverDueWorkPeriods: 5 });
        expect(project({ now: at(18), work: [flexible(10), due(1)] }))
            .toMatchObject({ finish: at(21), leftoverDueWorkPeriods: 0 });
        expect(project({ now: at(20, 50) }))
            .toMatchObject({ finish: at(21), focusMinutes: 10, leftoverDueWorkPeriods: 0.6 });
    });

    it("prioritizes the soonest close and excludes breaks after the last work", () => {
        const early = { workableEnd: "12:00" };
        expect(project({ now: at(11), work: [due(4), due(2, early)] }).leftoverDueWorkPeriods).toBe(0);
        expect(project({ now: at(11), work: [due(5, early)] }))
            .toMatchObject({ finish: at(11, 55), leftoverDueWorkPeriods: 3, breakMinutes: 5 });
    });

    it("yields to due work at opening and resumes flexible work after its break", () => {
        expect(project({
            now: at(12, 50), work: [flexible(1), due(1, { workableStart: "13:00", workableEnd: "14:00" })],
        })).toMatchObject({ finish: at(13, 45), breakMinutes: 5, leftoverDueWorkPeriods: 0 });
    });

    it("leaves weekday Projects unplaced on Saturday but allows work without a Project", () => {
        const now = at(10, 0, 11);
        const weekday = due(2, { workableDays: [1, 2, 3, 4, 5] });
        expect(project({ now, work: [weekday, flexible(1)] }))
            .toMatchObject({ finish: at(10, 25, 11), leftoverDueWorkPeriods: 2 });
        expect(project({ now, work: [weekday], busyIntervals: [block(now, at(11, 0, 11))] }))
            .toMatchObject({ finish: null, leftoverDueWorkPeriods: 2, meetingMinutes: 0 });
    });

    it("starts at Start of day and falls back to default Working hours", () => {
        expect(project({ now: at(7) }).finish).toEqual(at(9, 25));
        const invalid = { ...settings, startOfDay: "18:00", endOfDay: "09:00" };
        expect(project({ settings: invalid })).toMatchObject({ finish: at(10, 25), dayEnd: at(17) });
        expect(project({ now: at(7), settings: invalid }).finish).toEqual(at(9, 25));
    });

    it.each([21, 22])("returns every due Work period at or after End of day (%i)", hour => {
        expect(project({ now: at(hour), work: [due(2), flexible(1)] })).toEqual({
            dayEnd: at(21), dayEnded: true, finish: null, leftoverDueWorkPeriods: 2,
            focusMinutes: 0, breakMinutes: 0, meetingMinutes: 0,
        });
    });

    it("resolves midnight to the next local date", () => {
        expect(project({ now: at(23), settings: { ...settings, endOfDay: "00:00" } }))
            .toMatchObject({ dayEnd: at(24), finish: at(23, 25), dayEnded: false });
    });

    it("uses completed Work periods until a long gap resets the count", () => {
        const nearBreak = { completedInCycle: 3, work: [due(2)] };
        expect(project(nearBreak)).toMatchObject({ finish: at(11, 5), breakMinutes: 15 });
        expect(project({ ...nearBreak, busyIntervals: [block(at(10), at(10, 15))] }))
            .toMatchObject({ finish: at(11, 10), breakMinutes: 5 });
    });

    it.each([
        ["resets after a long gap", at(7), 0, at(9, 55), 5],
        ["keeps the count after a short gap", at(8, 50), 0, at(10, 5), 15],
        ["resets after a running break and a long gap", at(7), 15 * 60_000, at(9, 55), 5],
    ] as const)("%s before Start of day", (_name, now, runningBreakMs, finish, breakMinutes) => {
        expect(project({ now, runningBreakMs, completedInCycle: 3, work: [due(2)] }))
            .toMatchObject({ finish, breakMinutes });
    });

    it.each([0, -25])("places nothing but keeps due leftovers when workMinutes is %i", workMinutes => {
        const work = [due(2), due(0.5), flexible(3), ...[NaN, Infinity, -1, EPSILON].map(value => due(value))];
        expect(project({ work, settings: { ...settings, workMinutes }, busyIntervals: [block(at(10), at(11))] })).toEqual({
            dayEnd: at(21), dayEnded: false, finish: null, focusMinutes: 0,
            breakMinutes: 0, meetingMinutes: 0, leftoverDueWorkPeriods: 2.5,
        });
    });

    it("counts only free running break time inside Working hours before work", () => {
        expect(project({ runningBreakMs: 180_000 })).toMatchObject({ finish: at(10, 28), breakMinutes: 3 });
        expect(project({
            now: at(8, 55), runningBreakMs: 15 * 60_000, busyIntervals: [block(at(9, 2), at(9, 7))],
        })).toMatchObject({ finish: at(9, 35), breakMinutes: 5, meetingMinutes: 5 });
        expect(project({ now: at(20, 59), runningBreakMs: 180_000 }).breakMinutes).toBe(0);
    });

    it("combines equal hours before placing whole and fractional Work periods", () => {
        const ignored = [NaN, Infinity, -1, 0, EPSILON].map(value => due(value));
        expect(project({ work: [...ignored, due(0.4), due(0.6, { workableEnd: "21:00" }), due(0.2)] }))
            .toMatchObject({ finish: at(10, 35), focusMinutes: 30, breakMinutes: 5 });
    });

    it.each([
        ["flexible-only", [flexible(1)], 0],
        ["due-only", [due(1)], 1],
    ] as const)("returns no finish when only %s work is left in the last minutes", (_name, work, leftover) => {
        expect(project({ now: at(20, 55), work: [...work] }))
            .toMatchObject({ finish: null, focusMinutes: 0, leftoverDueWorkPeriods: leftover });
    });

    it.each([
        ["flexible-only", [flexible(1)], 0],
        ["due-only", [due(1)], 1],
    ] as const)("returns no finish when only %s work is left and a meeting runs to End of day", (_name, work, leftover) => {
        expect(project({
            now: at(18), work: [...work], busyIntervals: [block(at(18), at(21))],
        })).toMatchObject({
            finish: null, focusMinutes: 0, meetingMinutes: 0, leftoverDueWorkPeriods: leftover,
        });
    });

    it("cuts the break at unavailable time before dropping it at End of day", () => {
        expect(project({
            now: at(20, 21), work: [due(1.16)], completedInCycle: 3,
            busyIntervals: [block(at(20, 50), at(20, 52))],
        })).toMatchObject({
            finish: at(20, 56), focusMinutes: 29, breakMinutes: 4, meetingMinutes: 2,
        });
    });

    it("merges unsorted Busy time without mutating inputs", () => {
        const first = block(at(10), at(10, 45));
        const second = block(at(10, 30), at(11));
        const original = input({
            busyIntervals: [second, first], work: [due(1, { workableDays: [5, 1] })],
            scheduleItemBlocks: [block(at(10), at(10, 15))],
        });
        const snapshot = structuredClone(original);
        const result = projectFinish(original);
        expect(original).toEqual(snapshot);
        expect(result).toEqual(projectFinish({ ...original, busyIntervals: [first, second] }));
        expect(result).toMatchObject({ finish: at(11, 25), meetingMinutes: 60 });
    });
});
