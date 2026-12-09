import { describe, expect, it } from "vitest";
import type { PMTask, Project, WorkableWeekday } from "../../state/types";
import { buildWeekPlan, type WeekPlan, type WeekPlanInput, type WeekPlanSettings } from "./weekPlan";

const SETTINGS: WeekPlanSettings = {
    workMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    segmentLength: 4,
    startOfDay: "09:00",
    endOfDay: "17:00",
};

const MON = "2026-12-07";
const TUE = "2026-12-08";

/** A local time in December 2026; the 7th is a Monday. */
function at(day: number, hours: number, minutes = 0, seconds = 0): Date {
    return new Date(2026, 11, day, hours, minutes, seconds);
}

function meeting(day: number, from: [number, number], to: [number, number]) {
    return { start: at(day, ...from), end: at(day, ...to) };
}

function task(id: string, workPeriods = 1, overrides: Partial<PMTask> = {}): PMTask {
    return {
        id,
        title: id,
        projectId: null,
        status: "Next",
        priority: "Medium",
        estimatePomos: workPeriods,
        timeSpentMinutes: 0,
        tags: [],
        links: [],
        checklist: [],
        sortOrder: 0,
        isArchived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        relatedTo: [],
        ...overrides,
    };
}

function project(id: string, workableStart: string, workableEnd: string, workableDays: WorkableWeekday[] = [1, 2, 3, 4, 5]): Project {
    return {
        id,
        name: id,
        color: "#000000",
        workableStart,
        workableEnd,
        workableDays,
        isArchived: false,
        sortOrder: 0,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
    };
}

function input(overrides: Partial<WeekPlanInput> = {}): WeekPlanInput {
    return {
        now: at(7, 9),
        tasks: [task("a")],
        projects: {},
        settings: SETTINGS,
        busyIntervals: [],
        scheduleItemBlocks: [],
        ...overrides,
    };
}

function clock(date: Date): string {
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** One line per block: "09:00-09:25 a W0" (work) or "09:25-09:30 a B0" (break). */
function rows(plan: WeekPlan, dayKey = MON): string[] {
    return (plan.blocksByDay[dayKey] ?? []).map((block) =>
        `${clock(block.start)}-${clock(block.end)} ${block.taskId} ${block.kind === "work" ? "W" : "B"}${block.workPeriodIndex}`);
}

function workBlocks(plan: WeekPlan) {
    return Object.values(plan.blocksByDay).flat().filter((block) => block.kind === "work");
}

/** Asserts that no two Work blocks in the whole plan overlap in time. */
function expectNoOverlappingWork(plan: WeekPlan): void {
    const blocks = workBlocks(plan).sort((left, right) =>
        left.start.getTime() - right.start.getTime() || left.end.getTime() - right.end.getTime());
    for (let index = 1; index < blocks.length; index += 1) {
        expect(blocks[index].start.getTime()).toBeGreaterThanOrEqual(blocks[index - 1].end.getTime());
    }
}

describe("buildWeekPlan: break rhythm", () => {
    it("alternates work and short breaks and ends on work", () => {
        const plan = buildWeekPlan(input({ tasks: [task("a", 3)] }));

        expect(rows(plan)).toEqual([
            "09:00-09:25 a W0",
            "09:25-09:30 a B0",
            "09:30-09:55 a W1",
            "09:55-10:00 a B1",
            "10:00-10:25 a W2",
        ]);
        expect(Object.keys(plan.blocksByDay)).toEqual([MON]);
        expect(plan.cutOff).toEqual([]);
        expect(plan.horizonWeekStartKey).toBe(MON);
    });

    it("takes a long break after the 4th Work period", () => {
        const plan = buildWeekPlan(input({ tasks: [task("a", 5)] }));

        expect(rows(plan)).toEqual([
            "09:00-09:25 a W0",
            "09:25-09:30 a B0",
            "09:30-09:55 a W1",
            "09:55-10:00 a B1",
            "10:00-10:25 a W2",
            "10:25-10:30 a B2",
            "10:30-10:55 a W3",
            "10:55-11:10 a B3",
            "11:10-11:35 a W4",
        ]);
    });

    it("gives no break to a Work period ending exactly at a meeting", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9, 35),
            tasks: [task("a", 2)],
            busyIntervals: [meeting(7, [10, 0], [10, 30])],
        }));

        expect(rows(plan)).toEqual(["09:35-10:00 a W0", "10:30-10:55 a W1"]);
    });

    it("clips a break at the next occupied time", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 2)],
            busyIntervals: [meeting(7, [9, 27], [9, 35])],
        }));

        expect(rows(plan)).toEqual(["09:00-09:25 a W0", "09:25-09:27 a B0", "09:35-10:00 a W1"]);
    });

    it("restarts after a 15-minute meeting", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 7)],
            busyIntervals: [meeting(7, [10, 0], [10, 15])],
        }));

        expect(rows(plan)).toEqual([
            "09:00-09:25 a W0",
            "09:25-09:30 a B0",
            "09:30-09:55 a W1",
            "09:55-10:00 a B1",
            "10:15-10:40 a W2",
            "10:40-10:45 a B2",
            "10:45-11:10 a W3",
            "11:10-11:15 a B3",
            "11:15-11:40 a W4",
            "11:40-11:45 a B4",
            "11:45-12:10 a W5",
            "12:10-12:25 a B5",
            "12:25-12:50 a W6",
        ]);
    });

    it("restarts at the next day's first allowed time", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 6)],
            settings: { ...SETTINGS, endOfDay: "10:30" },
        }));

        expect(rows(plan)).toEqual([
            "09:00-09:25 a W0",
            "09:25-09:30 a B0",
            "09:30-09:55 a W1",
            "09:55-10:00 a B1",
            "10:00-10:25 a W2",
        ]);
        // The 4th Work period of the plan is the 1st of its day, so its break is short.
        expect(rows(plan, TUE)).toEqual([
            "09:00-09:25 a W3",
            "09:25-09:30 a B3",
            "09:30-09:55 a W4",
            "09:55-10:00 a B4",
            "10:00-10:25 a W5",
        ]);
    });

    it("carries the rhythm across back-to-back Tasks", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("b", 3, { sortOrder: 2 }), task("a", 2, { sortOrder: 1 })],
            projects: { p: project("p", "09:00", "17:00") },
        }));

        expect(rows(plan)).toEqual([
            "09:00-09:25 a W0",
            "09:25-09:30 a B0",
            "09:30-09:55 a W1",
            "09:55-10:00 a B1",
            "10:00-10:25 b W0",
            "10:25-10:30 b B0",
            "10:30-10:55 b W1",
            "10:55-11:10 b B1",
            "11:10-11:35 b W2",
        ]);
    });

    it("drops a break that the end of the allowed window would cut", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 1, { projectId: "p" }), task("b", 1, { sortOrder: 1 })],
            projects: { p: { ...project("p", "09:00", "09:27"), priority: 1 } },
        }));

        expect(rows(plan)).toEqual(["09:00-09:25 a W0", "09:25-09:50 b W0"]);
    });
});

describe("buildWeekPlan: splitting", () => {
    const afternoonMeeting = [meeting(7, [14, 0], [14, 30])];

    function planFrom(hours: number, minutes: number, workPeriods = 1) {
        return buildWeekPlan(input({
            now: at(7, hours, minutes),
            tasks: [task("a", workPeriods)],
            busyIntervals: afternoonMeeting,
        }));
    }

    it("skips a gap under 10 minutes after rounding 13:52 to 13:55", () => {
        expect(rows(planFrom(13, 52))).toEqual(["14:30-14:55 a W0"]);
    });

    it("skips a 20-minute gap that would leave a 5-minute piece", () => {
        expect(rows(planFrom(13, 40))).toEqual(["14:30-14:55 a W0"]);
    });

    it("splits 15 + 10 and breaks only after the full Work period", () => {
        expect(rows(planFrom(13, 45, 2))).toEqual([
            "13:45-14:00 a W0",
            "14:30-14:40 a W0",
            "14:40-14:45 a B0",
            "14:45-15:10 a W1",
        ]);
    });

    it("splits 12 + 13", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 13, 45),
            busyIntervals: [meeting(7, [13, 45], [13, 48]), ...afternoonMeeting],
        }));

        expect(rows(plan)).toEqual(["13:48-14:00 a W0", "14:30-14:43 a W0"]);
    });

    it("continues in the next day's window", () => {
        const plan = buildWeekPlan(input({ now: at(7, 16, 45) }));

        expect(rows(plan)).toEqual(["16:45-17:00 a W0"]);
        expect(rows(plan, TUE)).toEqual(["09:00-09:10 a W0"]);
    });
});

describe("buildWeekPlan: allowed windows", () => {
    it("places a lower-ranked Task in the morning a 13:00 Project cannot use", () => {
        const plan = buildWeekPlan(input({
            tasks: [
                task("b", 2, { projectId: "day", sortOrder: 2 }),
                task("a", 2, { projectId: "late", sortOrder: 1 }),
            ],
            projects: {
                late: { ...project("late", "13:00", "17:00"), priority: 1 },
                day: { ...project("day", "09:00", "17:00"), priority: 2 },
            },
        }));

        expect(rows(plan)).toEqual([
            "09:00-09:25 b W0",
            "09:25-09:30 b B0",
            "09:30-09:55 b W1",
            "13:00-13:25 a W0",
            "13:25-13:30 a B0",
            "13:30-13:55 a W1",
        ]);
    });

    it("intersects Working hours with Project hours", () => {
        const planAt = (now: Date) => buildWeekPlan(input({
            now,
            tasks: [task("a", 1, { projectId: "p" })],
            projects: { p: project("p", "08:00", "12:00") },
        }));

        expect(rows(planAt(at(7, 7)))).toEqual(["09:00-09:25 a W0"]);
        expect(rows(planAt(at(7, 11, 45)))).toEqual(["11:45-12:00 a W0"]);
        expect(rows(planAt(at(7, 11, 45)), TUE)).toEqual(["09:00-09:10 a W0"]);
    });

    it("uses only the Project's workable days", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 1, { projectId: "p" })],
            projects: { p: project("p", "09:00", "17:00", [3]) },
        }));

        expect(Object.keys(plan.blocksByDay)).toEqual(["2026-12-09"]);
    });

    it.each([null, "missing"])("plans a Task with Project %s on Monday, not Saturday", (projectId) => {
        const plan = buildWeekPlan(input({ now: at(12, 10), tasks: [task("a", 1, { projectId })] }));

        expect(Object.keys(plan.blocksByDay)).toEqual(["2026-12-14"]);
        expect(rows(plan, "2026-12-14")).toEqual(["09:00-09:25 a W0"]);
        expect(plan.horizonWeekStartKey).toBe("2026-12-14");
    });

    it("falls back to 09:00-17:00 for invalid Working hours", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 16, 35),
            tasks: [task("a", 2)],
            settings: { ...SETTINGS, startOfDay: "soon", endOfDay: "25:00" },
        }));

        expect(rows(plan)).toEqual(["16:35-17:00 a W0"]);
        expect(rows(plan, TUE)).toEqual(["09:00-09:25 a W1"]);
    });
});

describe("buildWeekPlan: anchors and plan start", () => {
    it.each([
        [at(7, 10, 41), at(7, 10, 45)],
        [at(7, 10, 45), at(7, 10, 45)],
        [at(7, 10, 45, 30), at(7, 10, 50)],
        [at(7, 13, 52), at(7, 13, 55)],
        [at(7, 23, 58), at(8, 9)],
    ])("starts at %s rounded up", (now, expected) => {
        expect(workBlocks(buildWeekPlan(input({ now })))[0].start).toEqual(expected);
    });

    it("rounds 23:58 up to midnight of the next day", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 23, 58),
            settings: { ...SETTINGS, startOfDay: "00:00" },
            projects: { p: project("p", "00:00", "17:00") },
            tasks: [task("a", 1, { projectId: "p" })],
        }));

        expect(rows(plan, TUE)).toEqual(["00:00-00:25 a W0"]);
    });

    it("treats Schedule item blocks as occupied time", () => {
        const plan = buildWeekPlan(input({ scheduleItemBlocks: [meeting(7, [9, 0], [9, 30])] }));

        expect(rows(plan)).toEqual(["09:30-09:55 a W0"]);
    });

    it("takes the union of overlapping anchors, given as ISO strings or Dates", () => {
        const plan = buildWeekPlan(input({
            busyIntervals: [{ start: at(7, 9).toISOString(), end: at(7, 9, 40).toISOString() }],
            scheduleItemBlocks: [meeting(7, [9, 30], [10, 0]), meeting(7, [9, 10], [9, 20])],
        }));

        expect(rows(plan)).toEqual(["10:00-10:25 a W0"]);
    });
});

describe("buildWeekPlan: Tasks and limit", () => {
    it("plans no blocks for Done, Archived, Blocked, or Waiting Tasks", () => {
        const plan = buildWeekPlan(input({
            tasks: [
                task("done", 1, { status: "Done" }),
                task("archived", 1, { isArchived: true }),
                task("blocked", 1, { status: "Blocked" }),
                task("waiting", 1, { waiting: { type: "person", since: "2026-12-01T00:00:00.000Z" } }),
            ],
        }));

        expect(plan).toEqual({
            blocksByDay: {},
            horizonWeekStartKey: MON,
            cutOff: [],
            unplaced: [
                { taskId: "waiting", reason: "waiting" },
                { taskId: "blocked", reason: "blocked" },
            ],
            lateTaskIds: [],
            heldBusy: [],
        });
    });

    it("plans at least one Work period for a Task past its Estimate", () => {
        const plan = buildWeekPlan(input({ tasks: [task("a", 1, { workedPomos: 3 })] }));

        expect(rows(plan)).toEqual(["09:00-09:25 a W0"]);
    });

    it("cuts off a queue bigger than the 13 weeks after the current week", () => {
        const plan = buildWeekPlan(input({ now: at(9, 9), tasks: [task("a", 2000), task("b", 2, { status: "Backlog" })] }));
        const placed = workBlocks(plan);
        const placedPeriods = new Set(placed.map((block) => block.workPeriodIndex)).size;

        expect(plan.cutOff).toEqual([
            { taskId: "a", remainingWorkPeriods: 2000 - placedPeriods },
            { taskId: "b", remainingWorkPeriods: 2 },
        ]);
        expect(placed[placed.length - 1].end.getTime()).toBeLessThanOrEqual(new Date(2027, 2, 12, 17).getTime());
        expect(plan.horizonWeekStartKey).toBe("2027-03-08");
    });

    it("places nothing of a Work period that cannot be completed before the limit", () => {
        const plan = buildWeekPlan(input({
            now: at(9, 9),
            tasks: [task("a", 2)],
            busyIntervals: [{ start: at(9, 9), end: new Date(2027, 2, 12, 16, 45) }],
        }));

        expect(plan).toEqual({
            blocksByDay: {},
            horizonWeekStartKey: MON,
            cutOff: [{ taskId: "a", remainingWorkPeriods: 2 }],
            unplaced: [],
            lateTaskIds: [],
            heldBusy: [],
        });
    });

    it("cuts off every Work period of a Project outside Working hours", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 3, { projectId: "night" })],
            projects: { night: project("night", "18:00", "20:00") },
        }));

        expect(plan.blocksByDay).toEqual({});
        expect(plan.cutOff).toEqual([{ taskId: "a", remainingWorkPeriods: 3 }]);
    });

    it("gives the same output for the same input and changes nothing", () => {
        const value = input({
            tasks: [task("b", 3, { sortOrder: 2 }), task("a", 2, { sortOrder: 1 })],
            busyIntervals: [meeting(7, [11, 0], [11, 30]), meeting(7, [9, 40], [9, 50])],
            scheduleItemBlocks: [meeting(7, [10, 0], [10, 10])],
        });
        const before = structuredClone(value);
        const plan = buildWeekPlan(value);

        expect(buildWeekPlan(value)).toEqual(plan);
        expect(buildWeekPlan({ ...value, busyIntervals: [...value.busyIntervals].reverse() })).toEqual(plan);
        expect(value).toEqual(before);
    });

    it("reports empty Unplaced and Late lists for a simple plan", () => {
        const plan = buildWeekPlan(input({ tasks: [task("a", 2)] }));

        expect(plan.unplaced).toEqual([]);
        expect(plan.lateTaskIds).toEqual([]);
    });

    it("gives the same output with pins and a running Work period", () => {
        const value = input({
            now: at(7, 8),
            tasks: [task("b", 2, { sortOrder: 2 }), task("a", 3, { sortOrder: 1 })],
            pins: [
                { taskId: "a", start: at(7, 10), end: at(7, 11) },
                { taskId: "b", start: at(8, 9), end: at(8, 9, 30) },
            ],
            activeWork: { taskId: "b", start: at(7, 8, 30), end: at(7, 8, 55) },
            busyIntervals: [meeting(7, [12, 0], [12, 30])],
        });
        const before = structuredClone(value);
        const plan = buildWeekPlan(value);

        expect(buildWeekPlan(value)).toEqual(plan);
        expect(buildWeekPlan({ ...value, pins: [...value.pins!].reverse() })).toEqual(plan);
        expect(value).toEqual(before);
    });
});

describe("buildWeekPlan: Unplaced and Prerequisites", () => {
    it("sends Blocked and Waiting Tasks to the Unplaced tray with no blocks", () => {
        const plan = buildWeekPlan(input({
            tasks: [
                task("a", 1),
                task("blocked", 2, { status: "Blocked" }),
                task("waiting", 2, { waiting: { type: "person", since: "2026-12-01T00:00:00.000Z" } }),
            ],
        }));

        expect(rows(plan)).toEqual(["09:00-09:25 a W0"]);
        expect(workBlocks(plan).map((block) => block.taskId)).toEqual(["a"]);
        expect(plan.unplaced).toEqual([
            { taskId: "waiting", reason: "waiting" },
            { taskId: "blocked", reason: "blocked" },
        ]);
        expect(plan.cutOff).toEqual([]);
    });

    it("places a Prerequisite before a dependent that sorts first", () => {
        const plan = buildWeekPlan(input({
            tasks: [
                task("b", 1, { priority: "High", relatedTo: ["a"] }),
                task("a", 1, { priority: "Low" }),
            ],
        }));

        expect(rows(plan)).toEqual([
            "09:00-09:25 a W0",
            "09:25-09:30 a B0",
            "09:30-09:55 b W0",
        ]);
        expect(plan.unplaced).toEqual([]);
    });

    it("sends dependents of a Blocked Prerequisite to the Unplaced tray down the chain", () => {
        const plan = buildWeekPlan(input({
            tasks: [
                task("a", 1, { status: "Blocked" }),
                task("b", 1, { relatedTo: ["a"] }),
                task("c", 1, { relatedTo: ["b"] }),
            ],
        }));

        expect(plan.blocksByDay).toEqual({});
        expect(plan.unplaced).toEqual([
            { taskId: "b", reason: "prerequisite" },
            { taskId: "c", reason: "prerequisite" },
            { taskId: "a", reason: "blocked" },
        ]);
    });

    it("places a two-Task Prerequisite loop normally", () => {
        const plan = buildWeekPlan(input({
            tasks: [
                task("a", 1, { relatedTo: ["b"] }),
                task("b", 1, { relatedTo: ["a"] }),
            ],
        }));

        expect(rows(plan)).toEqual([
            "09:00-09:25 a W0",
            "09:25-09:30 a B0",
            "09:30-09:55 b W0",
        ]);
        expect(plan.unplaced).toEqual([]);
    });

    it("ignores missing and Done Prerequisites", () => {
        const plan = buildWeekPlan(input({
            tasks: [
                task("b", 1, { relatedTo: ["missing-id", "d"] }),
                task("d", 1, { status: "Done" }),
            ],
        }));

        expect(rows(plan)).toEqual(["09:00-09:25 b W0"]);
        expect(plan.unplaced).toEqual([]);
    });

    it("cuts off a dependent when its Prerequisite was cut off", () => {
        const plan = buildWeekPlan(input({
            tasks: [
                task("a", 2, { projectId: "night" }),
                task("b", 1, { relatedTo: ["a"] }),
            ],
            projects: { night: project("night", "18:00", "20:00") },
        }));

        expect(plan.blocksByDay).toEqual({});
        expect(plan.cutOff).toEqual([
            { taskId: "a", remainingWorkPeriods: 2 },
            { taskId: "b", remainingWorkPeriods: 1 },
        ]);
        expect(plan.unplaced).toEqual([]);
    });
});

describe("buildWeekPlan: pins", () => {
    it("pins a future Task and continues its Work periods after the pin", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 8),
            tasks: [task("a", 3)],
            pins: [{ taskId: "a", start: at(8, 9), end: at(8, 10) }],
        }));

        expect(rows(plan, TUE)).toEqual([
            "09:00-10:00 a W0",
            "10:00-10:15 a W2",
        ]);
        const tuesday = plan.blocksByDay[TUE];
        expect(tuesday[0].pinned).toBe(true);
        expect(tuesday[1].pinned).toBeUndefined();
    });

    it("cuts a pin short when the Task has less work left", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 8),
            tasks: [task("a", 1)],
            pins: [{ taskId: "a", start: at(8, 9), end: at(8, 10) }],
        }));

        expect(rows(plan, TUE)).toEqual(["09:00-09:25 a W0"]);
        expect(plan.blocksByDay[TUE][0].pinned).toBe(true);
    });

    it("keeps a pin in place when it overlaps a meeting and blocks the union", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [
                task("a", 3, { sortOrder: 1 }),
                task("b", 1, { projectId: "late", sortOrder: 2 }),
            ],
            projects: { late: { ...project("late", "09:30", "17:00"), priority: 1 } },
            busyIntervals: [meeting(7, [10, 0], [11, 0])],
            pins: [{ taskId: "a", start: at(7, 9, 30), end: at(7, 10, 30) }],
        }));

        expect(rows(plan)).toEqual([
            "09:30-10:30 a W0",
            "11:00-11:25 b W0",
            "11:25-11:30 b B0",
            "11:30-11:45 a W2",
        ]);
        expect(plan.blocksByDay[MON][0].pinned).toBe(true);
    });

    it("ignores a pin that ended in the past", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 8),
            tasks: [task("a", 1)],
            pins: [{ taskId: "a", start: at(7, 7), end: at(7, 7, 30) }],
        }));

        expect(rows(plan)).toEqual(["09:00-09:25 a W0"]);
        expect(plan.blocksByDay[MON][0].pinned).toBeUndefined();
    });

    it("starts a pin that began before now at now", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 8),
            tasks: [task("a", 3)],
            pins: [{ taskId: "a", start: at(7, 7), end: at(7, 9) }],
        }));

        expect(rows(plan)).toEqual([
            "08:00-09:00 a W0",
            "09:00-09:15 a W2",
        ]);
    });

    it("pins in full after Working hours", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [task("a", 5)],
            pins: [{ taskId: "a", start: at(7, 16), end: at(7, 18) }],
        }));

        expect(rows(plan)).toEqual(["16:00-18:00 a W0"]);
        expect(rows(plan, TUE)).toEqual(["09:00-09:05 a W4"]);
        expect(plan.blocksByDay[MON][0].pinned).toBe(true);
    });

    it("applies pins of the same Task in start order", () => {
        const pins = [
            { taskId: "a", start: at(8, 9), end: at(8, 9, 30) },
            { taskId: "a", start: at(8, 10), end: at(8, 10, 30) },
        ];
        const plan = buildWeekPlan(input({ now: at(7, 8), tasks: [task("a", 4)], pins: [...pins].reverse() }));

        expect(rows(plan, TUE)).toEqual([
            "09:00-09:30 a W0",
            "10:00-10:30 a W1",
            "10:30-10:45 a W2",
            "10:45-10:50 a B2",
            "10:50-11:15 a W3",
        ]);
        expect(plan.blocksByDay[TUE].filter((block) => block.pinned)).toHaveLength(2);
    });

    it("gives a Blocked Task no pin, running Work block, or continuation", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 10, 10),
            tasks: [task("blocked", 3, { status: "Blocked" })],
            pins: [{ taskId: "blocked", start: at(7, 11), end: at(7, 12) }],
            activeWork: { taskId: "blocked", start: at(7, 10), end: at(7, 10, 25) },
        }));

        expect(rows(plan)).toEqual([]);
        expect(plan.unplaced).toEqual([{ taskId: "blocked", reason: "blocked" }]);
        expectNoOverlappingWork(plan);
    });
});

describe("buildWeekPlan: running Work period", () => {
    it("shows the running Work period, its break, and the Task's continuation", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 10, 10),
            tasks: [task("a", 3)],
            activeWork: { taskId: "a", start: at(7, 10), end: at(7, 10, 25) },
        }));

        expect(rows(plan)).toEqual([
            "10:10-10:25 a W0",
            "10:25-10:30 a B0",
            "10:30-10:55 a W1",
            "10:55-11:00 a B1",
            "11:00-11:25 a W2",
        ]);
    });

    it("shows a paused timer with 12 minutes left from now", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 10, 10),
            tasks: [task("a", 3)],
            activeWork: { taskId: "a", start: at(7, 10, 10), end: at(7, 10, 22) },
        }));

        expect(rows(plan)).toEqual([
            "10:10-10:22 a W0",
            "10:22-10:27 a B0",
            "10:27-10:52 a W1",
            "10:52-10:57 a B1",
            "10:57-11:22 a W2",
        ]);
    });

    it("ignores a running Work period that already ended", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 10, 10),
            tasks: [task("a", 1)],
            activeWork: { taskId: "a", start: at(7, 9), end: at(7, 10) },
        }));

        expect(rows(plan)).toEqual(["10:10-10:35 a W0"]);
    });
});

describe("buildWeekPlan: late Work blocks", () => {
    it("marks the blocks that land after a due date of today", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 20, { dueDate: MON })],
        }));

        const mondayWork = (plan.blocksByDay[MON] ?? []).filter((block) => block.kind === "work");
        const tuesdayWork = (plan.blocksByDay[TUE] ?? []).filter((block) => block.kind === "work");
        expect(mondayWork.length).toBeGreaterThan(0);
        expect(tuesdayWork.length).toBeGreaterThan(0);
        expect(mondayWork.some((block) => block.late)).toBe(false);
        expect(tuesdayWork.some((block) => block.late)).toBe(true);
        expect(plan.lateTaskIds).toEqual(["a"]);
    });

    it("marks every block late when the due date is in the past", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 2, { dueDate: "2026-12-06" })],
        }));

        expect(workBlocks(plan)).not.toHaveLength(0);
        expect(workBlocks(plan).every((block) => block.late)).toBe(true);
        expect(plan.lateTaskIds).toEqual(["a"]);
    });
});

describe("buildWeekPlan: early-review fixes", () => {
    it("re-times breaks in day order when a lower-ranked Task backfills", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [
                task("a", 4, { projectId: "late", sortOrder: 1 }),
                task("b", 2, { projectId: "day", sortOrder: 2 }),
            ],
            projects: {
                late: { ...project("late", "09:30", "17:00"), priority: 1 },
                day: { ...project("day", "09:00", "17:00"), priority: 2 },
            },
        }));

        expect(rows(plan)).toEqual([
            "09:00-09:25 b W0",
            "09:25-09:30 b B0",
            "09:30-09:55 a W0",
            "09:55-10:00 a B0",
            "10:00-10:25 a W1",
            "10:25-10:30 a B1",
            "10:30-10:55 a W2",
            // The 4th Work period of the day: its long break is clipped at a W3.
            "10:55-11:00 a B2",
            "11:00-11:25 a W3",
            // a W3 starts a new Pomodoro, so its break is short, not long.
            "11:25-11:30 a B3",
            "11:40-12:05 b W1",
        ]);
    });

    it("keeps a break when work follows exactly a long break after its end", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 2)],
            busyIntervals: [meeting(7, [9, 30], [9, 45])],
        }));

        expect(rows(plan)).toEqual([
            "09:00-09:25 a W0",
            "09:25-09:30 a B0",
            "09:45-10:10 a W1",
        ]);
    });

    it("lets an anchor across midnight block Tuesday until 10:00", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 21, 45),
            tasks: [task("a", 1)],
            busyIntervals: [{ start: at(7, 22), end: at(8, 10) }],
        }));

        expect(rows(plan, TUE)).toEqual(["10:00-10:25 a W0"]);
    });

    it("leaves no partial pieces of a Work period that cannot finish before the horizon", () => {
        const plan = buildWeekPlan(input({
            now: at(9, 9),
            tasks: [task("a", 1)],
            busyIntervals: [{ start: at(9, 9), end: new Date(2027, 2, 12, 16, 45) }],
        }));

        expect(plan.blocksByDay).toEqual({});
        expect(plan.cutOff).toEqual([{ taskId: "a", remainingWorkPeriods: 1 }]);
        expect(plan.unplaced).toEqual([]);
        expect(plan.lateTaskIds).toEqual([]);
    });
});

describe("buildWeekPlan: fixed blocks stay non-overlapping", () => {
    it("clips a pin around the running Work period and continues after both", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 10, 10),
            tasks: [task("t", 4)],
            pins: [{ taskId: "t", start: at(7, 10), end: at(7, 11) }],
            activeWork: { taskId: "t", start: at(7, 10), end: at(7, 10, 25) },
        }));

        expect(rows(plan)).toEqual([
            "10:10-10:25 t W0",
            // The running Work period credits W0, so the pin continues with W1.
            "10:25-11:00 t W1",
            "11:00-11:15 t W2",
            "11:15-11:20 t B2",
            "11:20-11:45 t W3",
        ]);
        expect(plan.blocksByDay[MON][0].pinned).toBeUndefined();
        expect(plan.blocksByDay[MON][1].pinned).toBe(true);
        expectNoOverlappingWork(plan);
    });

    it("clips a later pin away from earlier pins", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 8),
            tasks: [task("a", 4, { sortOrder: 1 }), task("b", 4, { sortOrder: 2 })],
            pins: [
                { taskId: "a", start: at(7, 9), end: at(7, 10) },
                { taskId: "b", start: at(7, 9, 30), end: at(7, 10, 30) },
            ],
        }));

        const pinned = (plan.blocksByDay[MON] ?? [])
            .filter((block) => block.pinned)
            .map((block) => `${clock(block.start)}-${clock(block.end)} ${block.taskId} W${block.workPeriodIndex}`);
        expect(pinned).toEqual(["09:00-10:00 a W0", "10:00-10:30 b W0"]);
        expectNoOverlappingWork(plan);
    });

    it("gives a pin fully inside an earlier pin of the same Task nothing", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 8),
            tasks: [task("a", 4)],
            pins: [
                { taskId: "a", start: at(7, 9), end: at(7, 10) },
                { taskId: "a", start: at(7, 9, 30), end: at(7, 9, 45) },
            ],
        }));

        const pinned = (plan.blocksByDay[MON] ?? [])
            .filter((block) => block.pinned)
            .map((block) => `${clock(block.start)}-${clock(block.end)} ${block.taskId} W${block.workPeriodIndex}`);
        expect(pinned).toEqual(["09:00-10:00 a W0"]);
        // Coverage stays 60 minutes, so 15 minutes of W2 and all of W3 remain.
        expect(workBlocks(plan).filter((block) => block.taskId === "a" && !block.pinned)).toHaveLength(2);
        expectNoOverlappingWork(plan);
    });

    it("drops a later pin fully covered by an earlier pin of another Task", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 8),
            tasks: [task("b", 5, { sortOrder: 1 }), task("a", 4, { sortOrder: 2 })],
            pins: [
                { taskId: "b", start: at(7, 9), end: at(7, 11) },
                { taskId: "a", start: at(7, 9, 30), end: at(7, 10) },
            ],
        }));

        const pinned = (plan.blocksByDay[MON] ?? [])
            .filter((block) => block.pinned)
            .map((block) => `${clock(block.start)}-${clock(block.end)} ${block.taskId} W${block.workPeriodIndex}`);
        expect(pinned).toEqual(["09:00-11:00 b W0"]);
        expect(workBlocks(plan).some((block) => block.taskId === "a" && !block.pinned)).toBe(true);
        expectNoOverlappingWork(plan);
    });
});

describe("buildWeekPlan: final-review fixes", () => {
    it("places the running Task's Prerequisite before its continuation", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 10, 10),
            tasks: [
                task("a", 1, { projectId: "late" }),
                task("b", 3, { relatedTo: ["a"] }),
            ],
            projects: { late: project("late", "13:00", "17:00") },
            activeWork: { taskId: "b", start: at(7, 10), end: at(7, 10, 25) },
        }));

        expect(rows(plan)).toEqual([
            "10:10-10:25 b W0",
            "13:00-13:25 a W0",
            "13:25-13:30 a B0",
            "13:30-13:55 b W1",
            "13:55-14:00 b B1",
            "14:00-14:25 b W2",
        ]);
        const aEnd = workBlocks(plan).find((block) => block.taskId === "a")!.end.getTime();
        for (const block of workBlocks(plan).filter((block) => block.taskId === "b" && block.workPeriodIndex > 0)) {
            expect(block.start.getTime()).toBeGreaterThanOrEqual(aEnd);
        }
        expect(plan.cutOff).toEqual([]);
        expectNoOverlappingWork(plan);
    });

    it("cuts off the running Task's continuation when its Prerequisite is cut off", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 10, 10),
            tasks: [
                task("a", 1, { projectId: "night" }),
                task("b", 3, { relatedTo: ["a"] }),
            ],
            projects: { night: project("night", "18:00", "20:00") },
            activeWork: { taskId: "b", start: at(7, 10), end: at(7, 10, 25) },
        }));

        expect(rows(plan)).toEqual(["10:10-10:25 b W0"]);
        expect(plan.cutOff).toEqual([
            { taskId: "a", remainingWorkPeriods: 1 },
            { taskId: "b", remainingWorkPeriods: 2 },
        ]);
        expectNoOverlappingWork(plan);
    });

    it("holds back the pin of a Task whose Prerequisite is cut off and cuts off the chain", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [
                task("a", 1, { projectId: "night" }),
                task("b", 1, { relatedTo: ["a"] }),
                task("c", 2, { relatedTo: ["b"] }),
            ],
            projects: { night: project("night", "18:00", "20:00") },
            pins: [{ taskId: "b", start: at(7, 11), end: at(7, 11, 25) }],
        }));

        expect(rows(plan)).toEqual([]);
        expect(workBlocks(plan)).toEqual([]);
        expect(plan.cutOff).toEqual([
            { taskId: "a", remainingWorkPeriods: 1 },
            { taskId: "b", remainingWorkPeriods: 1 },
            { taskId: "c", remainingWorkPeriods: 2 },
        ]);
        expectNoOverlappingWork(plan);
    });

    it("keeps today's piece of a running Work period when 23:58 rounds to midnight", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 23, 58),
            tasks: [task("a", 1)],
            activeWork: { taskId: "a", start: at(7, 23, 55), end: at(8, 0, 10) },
        }));

        expect(rows(plan, MON)).toEqual(["23:58-00:00 a W0"]);
        expect(plan.blocksByDay[MON][0].end).toEqual(at(8, 0));
        expect(rows(plan, TUE)).toEqual(["00:00-00:10 a W0"]);
        expectNoOverlappingWork(plan);
    });

    it.each([
        "2026-11-01T01:32:30-05:00", // US Eastern, repeated hour (EST)
        "2026-11-01T01:32:30-06:00", // US Central, repeated hour (CST)
        "2026-11-01T01:47:10-08:00", // US Pacific, repeated hour (PST)
        "2026-10-25T02:32:30+01:00", // Central Europe, repeated hour (CET)
        "2026-10-25T01:58:00+00:00", // UK, repeated hour (GMT)
    ])("starts the plan within 5 minutes after now during a fall-back hour (%s)", (iso) => {
        const now = new Date(iso);
        const plan = buildWeekPlan(input({
            now,
            settings: { ...SETTINGS, workMinutes: 1, startOfDay: "00:00", endOfDay: "23:59" },
            projects: { p: project("p", "00:00", "23:59", [0, 1, 2, 3, 4, 5, 6]) },
            tasks: [task("a", 1, { projectId: "p" })],
        }));

        const first = workBlocks(plan)[0].start.getTime();
        expect(first).toBeGreaterThanOrEqual(now.getTime());
        expect(first).toBeLessThan(now.getTime() + 5 * 60_000);
        expect(first % (5 * 60_000)).toBe(0);
        expectNoOverlappingWork(plan);
    });

    it.each([
        ["unknown", [task("a", 2)]],
        ["done", [task("a", 2), task("done", 2, { status: "Done" })]],
        ["archived", [task("a", 2), task("archived", 2, { isArchived: true })]],
        ["waiting", [task("a", 2), task("waiting", 2, { waiting: { type: "person", since: "2026-12-01T00:00:00.000Z" } })]],
        ["dependent", [task("a", 2), task("blocked", 1, { status: "Blocked" }), task("dependent", 2, { relatedTo: ["blocked"] })]],
    ])("keeps the running time of an uncredited %s Task occupied without a block", (runningId, tasks) => {
        const plan = buildWeekPlan(input({
            now: at(7, 10, 10),
            tasks,
            activeWork: { taskId: runningId, start: at(7, 10), end: at(7, 10, 25) },
        }));

        expect(rows(plan)).toEqual([
            "10:25-10:50 a W0",
            "10:50-10:55 a B0",
            "10:55-11:20 a W1",
        ]);
        expect(workBlocks(plan).some((block) => block.taskId === runningId)).toBe(false);
        expectNoOverlappingWork(plan);
    });

    it("clips a pin against the running time of an uncredited Task", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 10, 10),
            tasks: [task("a", 4)],
            pins: [{ taskId: "a", start: at(7, 10), end: at(7, 11) }],
            activeWork: { taskId: "unknown", start: at(7, 10), end: at(7, 10, 25) },
        }));

        expect(rows(plan)[0]).toBe("10:25-11:00 a W0");
        expect(plan.blocksByDay[MON][0].pinned).toBe(true);
        expect(workBlocks(plan).some((block) => block.taskId === "unknown")).toBe(false);
        expectNoOverlappingWork(plan);
    });
});

describe("buildWeekPlan: S-002 review fixes", () => {
    it("plans until midnight when Working hours end at 00:00", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 23),
            tasks: [task("a", 2)],
            settings: { ...SETTINGS, endOfDay: "00:00" },
        }));

        expect(rows(plan)).toEqual([
            "23:00-23:25 a W0",
            "23:25-23:30 a B0",
            "23:30-23:55 a W1",
        ]);
        expect(plan.cutOff).toEqual([]);
    });

    it.each([
        ["17:00", "09:00"],
        ["09:00", "09:00"],
    ])("falls back to 09:00-17:00 for Working hours %s-%s that do not end after they start", (startOfDay, endOfDay) => {
        const plan = buildWeekPlan(input({
            now: at(7, 16, 35),
            tasks: [task("a", 2)],
            settings: { ...SETTINGS, startOfDay, endOfDay },
        }));

        expect(rows(plan)).toEqual(["16:35-17:00 a W0"]);
        expect(rows(plan, TUE)).toEqual(["09:00-09:25 a W1"]);
    });

    it("plans until real midnight on a 25-hour fall-back day in America/New_York", () => {
        const previousTZ = process.env.TZ;
        process.env.TZ = "America/New_York";
        try {
            // 2026-11-01 is a Sunday with 25 hours.
            const plan = buildWeekPlan(input({
                now: new Date(2026, 10, 1, 23),
                settings: { ...SETTINGS, endOfDay: "00:00", shortBreakMinutes: 0 },
                projects: { p: project("p", "00:00", "23:59", [0, 1, 2, 3, 4, 5, 6]) },
                tasks: [task("a", 2, { projectId: "p" })],
            }));

            expect(rows(plan, "2026-11-01")).toEqual(["23:00-23:25 a W0", "23:25-23:50 a W1"]);
        } finally {
            if (previousTZ === undefined) delete process.env.TZ;
            else process.env.TZ = previousTZ;
        }
    });

    it("places only the minutes a partial pin leaves of a Work period", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 8),
            tasks: [task("a", 1)],
            pins: [{ taskId: "a", start: at(8, 9), end: at(8, 9, 10) }],
        }));

        expect(rows(plan, TUE)).toEqual(["09:00-09:10 a W0", "09:10-09:25 a W0"]);
        const workMinutes = workBlocks(plan).reduce((total, block) => total + (block.end.getTime() - block.start.getTime()) / 60_000, 0);
        expect(workMinutes).toBe(25);
    });

    it("holds back a pin that starts before its Prerequisite finishes and keeps its time Busy", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [task("b", 1, { priority: "High", relatedTo: ["a"] }), task("a", 2, { priority: "Low" })],
            pins: [{ taskId: "b", start: at(7, 9), end: at(7, 9, 25) }],
        }));

        expect(rows(plan)).toEqual([
            "09:25-09:50 a W0",
            "09:50-09:55 a B0",
            "09:55-10:20 a W1",
            "10:20-10:25 a B1",
            "10:25-10:50 b W0",
        ]);
        expect(workBlocks(plan).some((block) => block.pinned)).toBe(false);
        expectNoOverlappingWork(plan);
    });

    it("credits a pin that starts after its Prerequisite's last Work block", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [task("b", 1, { priority: "High", relatedTo: ["a"] }), task("a", 2, { priority: "Low" })],
            pins: [{ taskId: "b", start: at(7, 11), end: at(7, 11, 25) }],
        }));

        expect(rows(plan)).toEqual([
            "09:00-09:25 a W0",
            "09:25-09:30 a B0",
            "09:30-09:55 a W1",
            "11:00-11:25 b W0",
        ]);
        expect(plan.blocksByDay[MON][3].pinned).toBe(true);
    });

    it("credits a later pin in full when an earlier pin of the same Task is held back", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [task("b", 2, { priority: "High", relatedTo: ["a"] }), task("a", 1, { priority: "Low" })],
            pins: [
                { taskId: "b", start: at(7, 9), end: at(7, 9, 50) },
                { taskId: "b", start: at(7, 11), end: at(7, 11, 50) },
            ],
        }));

        expect(rows(plan)).toEqual(["09:50-10:15 a W0", "11:00-11:50 b W0"]);
        expect(plan.blocksByDay[MON][1].pinned).toBe(true);
        expect(plan.cutOff).toEqual([]);
    });

    it("keeps the pin of a Task waiting on a Blocked Prerequisite as Busy time", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [
                task("a", 1, { status: "Blocked" }),
                task("b", 1, { relatedTo: ["a"] }),
                task("c", 1),
            ],
            pins: [{ taskId: "b", start: at(7, 9), end: at(7, 9, 30) }],
        }));

        expect(rows(plan)).toEqual(["09:30-09:55 c W0"]);
        expect(plan.unplaced).toEqual([
            { taskId: "b", reason: "prerequisite" },
            { taskId: "a", reason: "blocked" },
        ]);
    });

    it("shows a reserved break that ends at a later meeting", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 1)],
            busyIntervals: [meeting(7, [9, 30], [10, 0])],
        }));

        expect(rows(plan)).toEqual(["09:00-09:25 a W0", "09:25-09:30 a B0"]);
    });

    it("shows a reserved break before another Task's pin", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 1, { sortOrder: 1 }), task("b", 1, { sortOrder: 2 })],
            pins: [{ taskId: "b", start: at(7, 9, 35), end: at(7, 10) }],
        }));

        expect(rows(plan)).toEqual(["09:00-09:25 a W0", "09:25-09:30 a B0", "09:35-10:00 b W0"]);
    });

    it("leaves out a break followed by nothing within a long break", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 1)],
            busyIntervals: [meeting(7, [11, 0], [12, 0])],
        }));

        expect(rows(plan)).toEqual(["09:00-09:25 a W0"]);
    });
});

describe("buildWeekPlan: S-002 re-review fixes", () => {
    function pinnedRows(plan: WeekPlan, dayKey = MON): string[] {
        return (plan.blocksByDay[dayKey] ?? [])
            .filter((block) => block.pinned)
            .map((block) => `${clock(block.start)}-${clock(block.end)} ${block.taskId} W${block.workPeriodIndex}`);
    }

    function heldRows(plan: WeekPlan): string[] {
        return (plan.heldBusy ?? []).map((span) => `${clock(span.start)}-${clock(span.end)}`);
    }

    it("reports no held time when every pin counts as Work", () => {
        const plan = buildWeekPlan(input({
            tasks: [task("a", 1)],
            pins: [{ taskId: "a", start: at(7, 10), end: at(7, 10, 25) }],
        }));

        expect(plan.heldBusy).toEqual([]);
    });

    it("reports the time a pin holds before its Prerequisite finishes", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [task("b", 1, { priority: "High", relatedTo: ["a"] }), task("a", 2, { priority: "Low" })],
            pins: [{ taskId: "b", start: at(7, 9), end: at(7, 9, 25) }],
        }));

        expect(heldRows(plan)).toEqual(["09:00-09:25"]);
    });

    it("reports the time a pin holds while its Prerequisite is Blocked, merged and sorted", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [
                task("a", 1, { status: "Blocked" }),
                task("b", 1, { relatedTo: ["a"] }),
                task("c", 1),
            ],
            pins: [
                { taskId: "b", start: at(7, 13), end: at(7, 14) },
                { taskId: "b", start: at(7, 9), end: at(7, 9, 30) },
                { taskId: "b", start: at(7, 9, 15), end: at(7, 9, 45) },
            ],
        }));

        expect(heldRows(plan)).toEqual(["09:00-09:45", "13:00-14:00"]);
    });

    it("gives no future pin credit to a Task whose last Work period is running", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [task("a", 1)],
            activeWork: { taskId: "a", start: at(7, 9), end: at(7, 9, 25) },
            pins: [{ taskId: "a", start: at(7, 14), end: at(7, 14, 25) }],
        }));

        expect(rows(plan)).toEqual(["09:00-09:25 a W0"]);
        expect(pinnedRows(plan)).toEqual([]);
    });

    it("credits a pin only the work left after the running Work period", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [task("a", 2)],
            activeWork: { taskId: "a", start: at(7, 9), end: at(7, 9, 25) },
            pins: [{ taskId: "a", start: at(7, 14), end: at(7, 15) }],
        }));

        expect(pinnedRows(plan)).toEqual(["14:00-14:25 a W1"]);
        const workMinutes = workBlocks(plan).reduce((total, block) => total + (block.end.getTime() - block.start.getTime()) / 60_000, 0);
        expect(workMinutes).toBe(50);
    });

    it("lets another Task's pin use the part a held-back pin does not credit", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [
                task("b", 1, { priority: "High", relatedTo: ["a"] }),
                task("c", 1, { priority: "Medium" }),
                task("a", 1, { priority: "Low" }),
            ],
            pins: [
                { taskId: "b", start: at(7, 10), end: at(7, 11) },
                { taskId: "c", start: at(7, 10, 30), end: at(7, 10, 55) },
            ],
        }));

        expect(pinnedRows(plan)).toEqual(["10:00-10:25 b W0", "10:30-10:55 c W0"]);
        expect(workBlocks(plan).filter((block) => block.taskId === "c" && !block.pinned)).toEqual([]);
        expect(plan.heldBusy).toEqual([]);
        expectNoOverlappingWork(plan);
    });

    it("keeps another Task's pin out of a held-back pin that stays Busy", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [
                task("b", 1, { priority: "High", relatedTo: ["a"] }),
                task("c", 1, { priority: "Medium" }),
                task("a", 1, { priority: "Low" }),
            ],
            pins: [
                { taskId: "b", start: at(7, 9), end: at(7, 10) },
                { taskId: "c", start: at(7, 9, 30), end: at(7, 9, 55) },
            ],
        }));

        expect(pinnedRows(plan)).toEqual([]);
        expect(heldRows(plan)).toEqual(["09:00-10:00"]);
        for (const block of workBlocks(plan)) {
            expect(block.start.getTime() >= at(7, 10).getTime() || block.end.getTime() <= at(7, 9).getTime()).toBe(true);
        }
        expectNoOverlappingWork(plan);
    });
});

describe("buildWeekPlan: S-002 re-review 2 fixes", () => {
    function pinnedRows(plan: WeekPlan, dayKey = MON): string[] {
        return (plan.blocksByDay[dayKey] ?? [])
            .filter((block) => block.pinned)
            .map((block) => `${clock(block.start)}-${clock(block.end)} ${block.taskId} W${block.workPeriodIndex}`);
    }

    function heldRows(plan: WeekPlan): string[] {
        return (plan.heldBusy ?? []).map((span) => `${clock(span.start)}-${clock(span.end)}`);
    }

    function expectNoWorkIn(plan: WeekPlan, start: Date, end: Date): void {
        for (const block of workBlocks(plan)) {
            expect(block.end.getTime() <= start.getTime() || block.start.getTime() >= end.getTime()).toBe(true);
        }
    }

    it("keeps the D2 hold of a later pin inside the uncredited part of an earlier held-back pin", () => {
        // b's pin is credited 10:00-10:25 only; d's pin starts before e finishes.
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [
                task("b", 1, { priority: "High", relatedTo: ["a"] }),
                task("d", 1, { priority: "High", relatedTo: ["e"] }),
                task("a", 1, { priority: "Low" }),
                task("e", 4, { priority: "Low" }),
            ],
            pins: [
                { taskId: "b", start: at(7, 10), end: at(7, 11) },
                { taskId: "d", start: at(7, 10, 30), end: at(7, 11) },
            ],
        }));

        expect(pinnedRows(plan)).toEqual(["10:00-10:25 b W0"]);
        expect(heldRows(plan)).toEqual(["10:30-11:00"]);
        expectNoWorkIn(plan, at(7, 10, 30), at(7, 11));
        expectNoOverlappingWork(plan);
    });

    it("credits a later pin in the uncredited part of an earlier held-back pin", () => {
        // b's pin is credited 10:00-10:25 only; d's Prerequisite finishes before 10:30.
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [
                task("b", 1, { priority: "High", relatedTo: ["a"] }),
                task("d", 1, { priority: "High", relatedTo: ["e"] }),
                task("a", 1, { priority: "Low" }),
                task("e", 1, { priority: "Low" }),
            ],
            pins: [
                { taskId: "b", start: at(7, 10), end: at(7, 11) },
                { taskId: "d", start: at(7, 10, 30), end: at(7, 11) },
            ],
        }));

        expect(pinnedRows(plan)).toEqual(["10:00-10:25 b W0", "10:30-10:55 d W0"]);
        expect(workBlocks(plan).filter((block) => block.taskId === "d" && !block.pinned)).toEqual([]);
        expect(plan.heldBusy).toEqual([]);
        expectNoOverlappingWork(plan);
    });

    it("keeps a pin Busy when it starts before its Prerequisite finishes and the last Work period is running", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [task("a", 1, { relatedTo: ["p"] }), task("p", 12)],
            activeWork: { taskId: "a", start: at(7, 9), end: at(7, 9, 25) },
            pins: [{ taskId: "a", start: at(7, 14), end: at(7, 14, 25) }],
        }));

        expect(pinnedRows(plan)).toEqual([]);
        expect(heldRows(plan)).toEqual(["14:00-14:25"]);
        expectNoWorkIn(plan, at(7, 14), at(7, 14, 25));
    });

    it("drops a pin with no Work credit left once its Prerequisite has finished", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [task("a", 1, { relatedTo: ["p"] }), task("p", 1)],
            activeWork: { taskId: "a", start: at(7, 9), end: at(7, 9, 25) },
            pins: [{ taskId: "a", start: at(7, 14), end: at(7, 14, 25) }],
        }));

        expect(pinnedRows(plan)).toEqual([]);
        expect(plan.heldBusy).toEqual([]);
    });
});

describe("buildWeekPlan: S-002 re-review 3 fixes", () => {
    function heldRows(plan: WeekPlan): string[] {
        return (plan.heldBusy ?? []).map((span) => `${clock(span.start)}-${clock(span.end)}`);
    }

    function pinnedRows(plan: WeekPlan, dayKey = MON): string[] {
        return (plan.blocksByDay[dayKey] ?? [])
            .filter((block) => block.pinned)
            .map((block) => `${clock(block.start)}-${clock(block.end)} ${block.taskId} W${block.workPeriodIndex}`);
    }

    /** Asserts that no Work block, pinned or not, overlaps time held as Busy. */
    function expectNoWorkInHolds(plan: WeekPlan): void {
        for (const span of plan.heldBusy ?? []) {
            for (const block of workBlocks(plan)) {
                expect(block.end.getTime() <= span.start.getTime() || block.start.getTime() >= span.end.getTime()).toBe(true);
            }
        }
    }

    it("keeps every D2 hold when the pin passes never agree", () => {
        // p's outcome flips every pass: when p is predicted Busy, n's pin gets no
        // credit, n is planned at 09:00, q finishes at 09:55 and p is credited;
        // when p is predicted credited, n's pin is credited, q finishes after
        // 10:00 and p stays Busy. The pass limit is reached and the first pass is
        // used, in which p provisionally claims 10:00-11:30 and r 11:30-12:00.
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [
                task("n", 1, { priority: "High" }),
                task("q", 1, { priority: "High", relatedTo: ["n"] }),
                task("p", 1, { relatedTo: ["q"] }),
                task("r", 1, { relatedTo: ["q"] }),
                task("x", 1, { relatedTo: ["z"] }),
                task("y", 1, { relatedTo: ["z"] }),
                task("z", 1, { status: "Blocked" }),
                task("w", 20, { priority: "Low" }),
            ],
            pins: [
                { taskId: "p", start: at(7, 10), end: at(7, 11, 30) },
                { taskId: "n", start: at(7, 10, 30), end: at(7, 10, 55) },
                { taskId: "x", start: at(7, 10, 30), end: at(7, 11, 30) },
                { taskId: "r", start: at(7, 11), end: at(7, 12) },
                { taskId: "y", start: at(7, 11, 15), end: at(7, 12, 15) },
            ],
        }));

        expect(plan.unplaced).toEqual(expect.arrayContaining([
            { taskId: "x", reason: "prerequisite" },
            { taskId: "y", reason: "prerequisite" },
        ]));
        expect(pinnedRows(plan)).toEqual(["10:00-10:25 p W0", "11:30-11:55 r W0"]);
        // x holds what p does not credit; y holds what r does not credit.
        expect(heldRows(plan)).toEqual(["10:30-11:30", "11:55-12:15"]);
        expectNoWorkInHolds(plan);
        expectNoOverlappingWork(plan);
    });

    it("keeps a settled afternoon pin's credit when the morning pin passes never agree", () => {
        // The afternoon group settles on its own: ac's Prerequisite is placed
        // early, but ac's provisional first-pass claim covers ad's 14:40 pin.
        // Once ac is predicted to credit only 14:00-14:25, ad's pin is credited
        // at 14:40. The morning group still never settles, so the fallback must
        // not discard the afternoon credit.
        const afternoonTasks = [
            task("ac", 1, { relatedTo: ["acp"] }),
            task("acp", 1),
            task("ad", 1),
        ];
        const afternoonPins = [
            { taskId: "ac", start: at(7, 14), end: at(7, 15, 30) },
            { taskId: "ad", start: at(7, 14, 40), end: at(7, 15, 5) },
        ];
        const morningTasks = [
            task("n", 1, { priority: "High" }),
            task("q", 1, { priority: "High", relatedTo: ["n"] }),
            task("p", 1, { relatedTo: ["q"] }),
            task("r", 1, { relatedTo: ["q"] }),
            task("x", 1, { relatedTo: ["z"] }),
            task("y", 1, { relatedTo: ["z"] }),
            task("z", 1, { status: "Blocked" }),
            task("w", 20, { priority: "Low" }),
        ];
        const morningPins = [
            { taskId: "p", start: at(7, 10), end: at(7, 11, 30) },
            { taskId: "n", start: at(7, 10, 30), end: at(7, 10, 55) },
            { taskId: "x", start: at(7, 10, 30), end: at(7, 11, 30) },
            { taskId: "r", start: at(7, 11), end: at(7, 12) },
            { taskId: "y", start: at(7, 11, 15), end: at(7, 12, 15) },
        ];

        const afternoonOnly = buildWeekPlan(input({ tasks: afternoonTasks, pins: afternoonPins }));
        const combined = buildWeekPlan(input({
            tasks: [...morningTasks, ...afternoonTasks],
            pins: [...morningPins, ...afternoonPins],
        }));

        const adWork = (plan: WeekPlan) => workBlocks(plan)
            .filter((block) => block.taskId === "ad")
            .map((block) => [block.start.getTime(), block.end.getTime()]);
        expect(adWork(afternoonOnly)).toEqual([[at(7, 14, 40).getTime(), at(7, 15, 5).getTime()]]);
        expect(adWork(combined)).toEqual(adWork(afternoonOnly));
        expect(pinnedRows(combined)).toEqual(expect.arrayContaining(["14:40-15:05 ad W0"]));
        // The morning group still reaches the pass limit, so its D2 holds stay.
        expect(heldRows(combined)).toEqual(expect.arrayContaining(["10:30-11:30", "11:55-12:15"]));
        expectNoWorkInHolds(combined);
        expectNoOverlappingWork(combined);
    });

    it("keeps a Blocked Prerequisite's pin hold inside a chain of five held-back pins", () => {
        const plan = buildWeekPlan(input({
            now: at(7, 9),
            tasks: [
                task("a", 1, { priority: "High" }),
                ...["t1", "t2", "t3", "t4", "t5"].map((id) => task(id, 1, { relatedTo: ["a"] })),
                task("x", 1, { relatedTo: ["z"] }),
                task("z", 1, { status: "Blocked" }),
                task("w", 20, { priority: "Low" }),
            ],
            pins: [
                { taskId: "t1", start: at(7, 11), end: at(7, 12, 30) },
                { taskId: "x", start: at(7, 11, 30), end: at(7, 12, 30) },
                { taskId: "t2", start: at(7, 12), end: at(7, 13) },
                { taskId: "t3", start: at(7, 12, 30), end: at(7, 13, 30) },
                { taskId: "t4", start: at(7, 13), end: at(7, 14) },
                { taskId: "t5", start: at(7, 13, 30), end: at(7, 14, 30) },
            ],
        }));

        expect(plan.unplaced).toEqual(expect.arrayContaining([{ taskId: "x", reason: "prerequisite" }]));
        expect(heldRows(plan)).toEqual(["11:30-12:30"]);
        expect(pinnedRows(plan)).toEqual([
            "11:00-11:25 t1 W0",
            "12:30-12:55 t2 W0",
            "12:55-13:20 t3 W0",
            "13:20-13:45 t4 W0",
            "13:45-14:10 t5 W0",
        ]);
        expectNoWorkInHolds(plan);
        expectNoOverlappingWork(plan);
    });
});
