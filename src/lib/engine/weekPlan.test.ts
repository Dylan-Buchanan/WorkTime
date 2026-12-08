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

        expect(plan).toEqual({ blocksByDay: {}, horizonWeekStartKey: MON, cutOff: [] });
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
});
