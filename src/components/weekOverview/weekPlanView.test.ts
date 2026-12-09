import { describe, expect, it } from "vitest";
import type { ActiveTimer, PMTask } from "../../state/types";
import type { CalendarRead } from "../../state/CalendarRangesContext";
import { GoogleCalendarIntegrationError } from "../../lib/data/GoogleCalendarDataAccess";
import type { GoogleCalendarTaskLink } from "../../lib/data/GoogleCalendarDataAccess";
import { dateKey } from "../../lib/calendar/calendarWeek";
import { buildWeekPlan, type PlannedBlock, type WeekPlan, type WeekPlanInput, type WeekPlanSettings } from "../../lib/engine/weekPlan";
import {
    activeWorkFromTimer,
    busyChunkRanges,
    calendarStatusOf,
    computeDayTotals,
    summarizeWeekPlan,
    taskLinksToPins,
} from "./weekPlanView";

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

function at(day: number, hours: number, minutes = 0): Date {
    return new Date(2026, 11, day, hours, minutes);
}

function task(id: string, overrides: Partial<PMTask> = {}): PMTask {
    return {
        id,
        title: id,
        projectId: null,
        status: "Next",
        priority: "Medium",
        estimatePomos: 1,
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

function link(id: string, scheduledStart: string, scheduledEnd: string): GoogleCalendarTaskLink {
    return {
        taskId: id,
        calendarId: "calendar-1",
        eventId: `event-${id}`,
        scheduledStart,
        scheduledEnd,
        estimatePomos: 1,
        workMinutes: 25,
        updatedAt: "2026-12-01T00:00:00.000Z",
    };
}

function block(taskId: string, start: Date, end: Date, overrides: Partial<PlannedBlock> = {}): PlannedBlock {
    return { taskId, start, end, kind: "work", workPeriodIndex: 0, ...overrides };
}

function planWith(blocksByDay: Record<string, PlannedBlock[]>, overrides: Partial<WeekPlan> = {}): WeekPlan {
    return {
        blocksByDay,
        horizonWeekStartKey: MON,
        cutOff: [],
        unplaced: [],
        lateTaskIds: [],
        ...overrides,
    };
}

function read<T>(overrides: Partial<CalendarRead<T>> = {}): CalendarRead<T> {
    return {
        data: {} as T,
        refreshedAt: "2026-12-07T09:00:00.000Z",
        status: "fresh",
        error: null,
        ...overrides,
    };
}

describe("busyChunkRanges", () => {
    it("requests one chunk when the horizon is the current week", () => {
        expect(busyChunkRanges(MON, MON).map((chunk) => [dateKey(chunk.start), dateKey(chunk.end)]))
            .toEqual([[MON, "2027-01-04"]]);
    });

    it("requests a second chunk for a horizon six weeks away", () => {
        expect(busyChunkRanges(MON, "2027-01-18").map((chunk) => [dateKey(chunk.start), dateKey(chunk.end)]))
            .toEqual([
                [MON, "2027-01-04"],
                ["2027-01-04", "2027-02-01"],
            ]);
    });

    it("caps a thirteen-week horizon at four chunks ending fourteen weeks out", () => {
        expect(busyChunkRanges(MON, "2027-03-08").map((chunk) => [dateKey(chunk.start), dateKey(chunk.end)]))
            .toEqual([
                [MON, "2027-01-04"],
                ["2027-01-04", "2027-02-01"],
                ["2027-02-01", "2027-03-01"],
                ["2027-03-01", "2027-03-15"],
            ]);
    });

    it("never requests more than four chunks and treats an earlier horizon as the current week", () => {
        expect(busyChunkRanges(MON, "2027-12-06")).toHaveLength(4);
        expect(busyChunkRanges(MON, "2026-11-30").map((chunk) => [dateKey(chunk.start), dateKey(chunk.end)]))
            .toEqual([[MON, "2027-01-04"]]);
    });
});

describe("taskLinksToPins", () => {
    it("maps valid pushed events to pins and drops invalid dates", () => {
        const pins = taskLinksToPins([
            link("a", "2026-12-07T14:00:00.000Z", "2026-12-07T14:50:00.000Z"),
            link("bad-start", "not-a-date", "2026-12-07T15:00:00.000Z"),
            link("bad-end", "2026-12-07T15:00:00.000Z", "nope"),
        ]);

        expect(pins).toHaveLength(1);
        expect(pins[0]).toMatchObject({ taskId: "a" });
        expect(pins[0].start.toISOString()).toBe("2026-12-07T14:00:00.000Z");
        expect(pins[0].end.toISOString()).toBe("2026-12-07T14:50:00.000Z");
    });
});

describe("activeWorkFromTimer", () => {
    function timer(overrides: Partial<ActiveTimer> = {}): ActiveTimer {
        return {
            task_id: "app-task",
            started_at: at(7, 9).toISOString(),
            ends_at: at(7, 9, 25).toISOString(),
            kind: "Work",
            ...overrides,
        };
    }

    it("maps a running Work timer to the planned fixed work", () => {
        expect(activeWorkFromTimer(timer(), "pm-task", at(7, 9))).toEqual({
            taskId: "pm-task",
            start: at(7, 9),
            end: at(7, 9, 25),
        });
    });

    it("starts a paused timer at now and uses its remaining twelve minutes", () => {
        expect(activeWorkFromTimer(timer({ paused: true, paused_remaining_secs: 720 }), "pm-task", at(7, 10)))
            .toEqual({ taskId: "pm-task", start: at(7, 10), end: at(7, 10, 12) });
        expect(activeWorkFromTimer(timer({ paused: true, paused_remaining_secs: 0 }), "pm-task", at(7, 10)))
            .toBeUndefined();
    });

    it("ignores a break timer and keeps the span of a timer with no PM Task", () => {
        expect(activeWorkFromTimer(timer({ kind: "ShortBreak" }), "pm-task", at(7, 9))).toBeUndefined();
        expect(activeWorkFromTimer(timer(), null, at(7, 9)))
            .toEqual({ taskId: "app-task", start: at(7, 9), end: at(7, 9, 25) });
    });

    it("keeps the remaining time of a paused timer with no PM Task", () => {
        expect(activeWorkFromTimer(timer({ paused: true, paused_remaining_secs: 720 }), null, at(7, 10)))
            .toEqual({ taskId: "app-task", start: at(7, 10), end: at(7, 10, 12) });
    });
});

describe("calendarStatusOf", () => {
    it("reports fresh reads and the oldest refresh time", () => {
        expect(calendarStatusOf([
            read({ refreshedAt: "2026-12-07T09:00:00.000Z" }),
            read({ refreshedAt: "2026-12-07T08:30:00.000Z" }),
        ])).toEqual({ calendarStatus: "fresh", refreshedAt: "2026-12-07T08:30:00.000Z" });
    });

    it("reports missing data, stale reads and a non-null error", () => {
        expect(calendarStatusOf([read({ data: null, refreshedAt: null })])).toEqual({ calendarStatus: "missing", refreshedAt: null });
        expect(calendarStatusOf([read({ status: "stale" })])).toMatchObject({ calendarStatus: "stale" });
        expect(calendarStatusOf([read({ error: new Error("offline") })])).toMatchObject({ calendarStatus: "stale" });
    });

    it("keeps stale when Busy time is partly cached and event titles have no cache", () => {
        const busy = read({
            data: { intervals: [{ start: "2026-12-07T10:00:00.000Z", end: "2026-12-07T11:00:00.000Z" }], sources: [] },
            status: "stale",
        });
        const events = read({ data: null, refreshedAt: null, status: "missing" });

        expect(calendarStatusOf([busy, events])).toEqual({ calendarStatus: "stale", refreshedAt: "2026-12-07T09:00:00.000Z" });
        expect(calendarStatusOf([busy, read({ data: null, refreshedAt: null, status: "missing" }), events]))
            .toMatchObject({ calendarStatus: "stale" });
    });

    it("reports missing when no read has usable Busy time", () => {
        const events = read({ data: { events: [], sources: [] }, status: "fresh" });
        expect(calendarStatusOf([read({ data: null, refreshedAt: null, status: "missing" }), events]))
            .toMatchObject({ calendarStatus: "missing" });
    });

    it("reports not-connected for a missing Google Calendar configuration", () => {
        const error = new GoogleCalendarIntegrationError("GOOGLE_CALENDAR_NOT_CONFIGURED", "Not connected.");
        expect(calendarStatusOf([read({ data: null, refreshedAt: null, status: "missing", error })]))
            .toMatchObject({ calendarStatus: "not-connected" });
    });
});

describe("computeDayTotals", () => {
    it("subtracts anchors and planned work and break blocks from Working hours", () => {
        const plan = planWith({
            [TUE]: [
                block("a", at(8, 9), at(8, 9, 25)),
                { taskId: "a", start: at(8, 9, 25), end: at(8, 9, 30), kind: "break", workPeriodIndex: 0 },
                block("a", at(8, 9, 30), at(8, 9, 55), { workPeriodIndex: 1 }),
            ],
        });
        const totals = computeDayTotals({
            plan,
            weekStartKey: MON,
            now: at(7, 8),
            startOfDay: "09:00",
            endOfDay: "17:00",
            workMinutes: 25,
            anchors: [{ start: at(8, 10), end: at(8, 11) }],
        });

        expect(Object.keys(totals)).toHaveLength(7);
        expect(totals[MON]).toEqual({ workPeriods: 0, freeMinutes: 480 });
        expect(totals[TUE]).toEqual({ workPeriods: 2, freeMinutes: 365 });
    });

    it("counts today from now and gives past days no free time", () => {
        const totals = computeDayTotals({
            plan: planWith({}),
            weekStartKey: MON,
            now: at(9, 10),
            startOfDay: "09:00",
            endOfDay: "17:00",
            workMinutes: 25,
            anchors: [],
        });

        expect(totals[MON].freeMinutes).toBe(0);
        expect(totals[TUE].freeMinutes).toBe(0);
        expect(totals["2026-12-09"].freeMinutes).toBe(420);
        expect(totals["2026-12-10"].freeMinutes).toBe(480);
    });

    it("counts Working hours ending at 00:00 until midnight", () => {
        const totals = computeDayTotals({
            plan: planWith({}),
            weekStartKey: MON,
            now: at(7, 8),
            startOfDay: "09:00",
            endOfDay: "00:00",
            workMinutes: 25,
            anchors: [{ start: at(7, 23), end: at(8, 1) }],
        });

        expect(totals[MON].freeMinutes).toBe(14 * 60);
        expect(totals[TUE].freeMinutes).toBe(15 * 60);
    });

    it.each([
        ["17:00", "09:00"],
        ["09:00", "09:00"],
    ])("falls back to 09:00-17:00 for Working hours %s-%s", (startOfDay, endOfDay) => {
        const totals = computeDayTotals({
            plan: planWith({}),
            weekStartKey: MON,
            now: at(7, 8),
            startOfDay,
            endOfDay,
            workMinutes: 25,
            anchors: [],
        });

        expect(totals[MON].freeMinutes).toBe(480);
        expect(totals[TUE].freeMinutes).toBe(480);
    });

    it("counts a reserved break before a meeting as not free", () => {
        const meeting = { start: at(7, 9, 30), end: at(7, 10) };
        const plan = buildWeekPlan(input({ tasks: [task("a")], busyIntervals: [meeting] }));
        const totals = computeDayTotals({
            plan,
            weekStartKey: MON,
            now: at(7, 9),
            startOfDay: "09:00",
            endOfDay: "17:00",
            workMinutes: 25,
            anchors: [meeting],
        });

        // 480 minutes less 25 of work, 5 of break and 30 of meeting.
        expect(totals[MON].freeMinutes).toBe(420);
    });
});

describe("summarizeWeekPlan", () => {
    it("sums the week's Work periods, distinct late Tasks and the Unplaced tray", () => {
        const plan = planWith({
            [MON]: [
                block("a", at(7, 9), at(7, 9, 25), { late: true }),
                block("a", at(7, 9, 30), at(7, 9, 55), { workPeriodIndex: 1, late: true }),
            ],
            [TUE]: [
                block("a", at(8, 9), at(8, 9, 25), { workPeriodIndex: 2 }),
                block("b", at(8, 10), at(8, 10, 10), { late: true }),
            ],
            "2026-12-14": [block("outside", at(14, 9), at(14, 11))],
        }, { unplaced: [{ taskId: "x", reason: "blocked" }, { taskId: "y", reason: "waiting" }] });

        expect(summarizeWeekPlan(plan, MON, 25)).toEqual({ planned: 3.4, late: 2, unplaced: 2 });
    });
});

describe("#259 regression", () => {
    it("does not stack thirty overdue Tasks beyond one day's Working hours", () => {
        const tasks = Array.from({ length: 30 }, (_, index) => task(`overdue-${index}`, {
            estimatePomos: 1,
            dueDate: "2026-12-01",
        }));
        const plan = buildWeekPlan(input({ tasks }));
        const mondayWorkMinutes = (plan.blocksByDay[MON] ?? [])
            .filter((entry) => entry.kind === "work")
            .reduce((total, entry) => total + (entry.end.getTime() - entry.start.getTime()) / 60_000, 0);

        expect(mondayWorkMinutes).toBeLessThanOrEqual(480);
        expect((plan.blocksByDay[TUE] ?? []).some((entry) => entry.kind === "work")).toBe(true);
    });
});
