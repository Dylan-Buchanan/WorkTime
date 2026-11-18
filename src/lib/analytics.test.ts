import { describe, it, expect } from "vitest";
import {
    AnalyticsFilters,
    applyDeepOnly,
    buildDailyTrend,
    buildProjectPareto,
    computeCapacityForecast,
    computeDeepWorkSessions,
    computeMetrics,
    eachDayKey,
    filterLogs,
    rangeBoundsFromKeys,
} from "./analytics";
import { buildTodayPomodoros } from "./today";
import { toLocalDateKey } from "./timer";
import { PomodoroLogEntry } from "../state/types";

// All fixtures are built from LOCAL wall-clock times so the suite is timezone-independent.
const at = (month: number, day: number, hour: number, minute = 0) =>
    new Date(2026, month - 1, day, hour, minute, 0, 0);
const iso = (month: number, day: number, hour: number, minute = 0) => at(month, day, hour, minute).toISOString();

let seq = 0;
function log(finishedAt: string, overrides: Partial<PomodoroLogEntry> = {}): PomodoroLogEntry {
    seq += 1;
    return {
        id: `log-${seq}`,
        task_id: "t1",
        duration_minutes: 25,
        finished_at: finishedAt,
        was_break: false,
        break_skipped: false,
        ...overrides,
    };
}

/** A window started at `start` whose slices last `slices` minutes each, optionally on different tasks. */
function windowLogs(start: Date, slices: number[], tasks: string[] = []): PomodoroLogEntry[] {
    const windowId = start.toISOString();
    let cursor = start.getTime();
    return slices.map((minutes, i) => {
        cursor += minutes * 60000;
        return log(new Date(cursor).toISOString(), {
            duration_minutes: minutes,
            task_id: tasks[i] ?? "t1",
            work_window_id: windowId,
        });
    });
}

function filters(overrides: Partial<AnalyticsFilters> = {}): AnalyticsFilters {
    return {
        from: at(7, 1, 0),
        to: new Date(2026, 6, 31, 23, 59, 59, 999),
        projectIds: [],
        includeBreaks: false,
        workHoursOnly: false,
        deepOnly: false,
        tags: [],
        statuses: [],
        ...overrides,
    };
}

const settings = { work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20 };
const JULY = { from: at(7, 1, 0), to: new Date(2026, 6, 31, 23, 59, 59, 999) };

describe("range helpers", () => {
    it("builds inclusive local-day bounds and normalises reversed keys", () => {
        const { from, to } = rangeBoundsFromKeys("2026-09-23", "2026-11-18");
        expect(from).toEqual(new Date(2026, 8, 23, 0, 0, 0, 0));
        expect(to).toEqual(new Date(2026, 10, 18, 23, 59, 59, 999));
        expect(rangeBoundsFromKeys("2026-11-18", "2026-09-23")).toEqual({ from, to });
    });

    it("lists every local day across month ends", () => {
        expect(eachDayKey("2026-02-27", "2026-03-02")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
        expect(eachDayKey("2026-03-02", "2026-02-27")).toEqual([]);
    });
});

describe("filterLogs", () => {
    it("excludes logs outside the date range and with invalid timestamps", () => {
        const logs = [log(iso(6, 30, 23, 59)), log(iso(7, 10, 9)), log("not-a-date")];
        expect(filterLogs(logs, filters(), {}, {})).toHaveLength(1);
    });

    it("keeps both inclusive range endpoints", () => {
        const logs = [log(at(7, 1, 0).toISOString()), log(new Date(2026, 6, 31, 23, 59, 59, 999).toISOString())];
        expect(filterLogs(logs, filters(), {}, {})).toHaveLength(2);
    });

    it("excludes breaks unless includeBreaks", () => {
        const logs = [log(iso(7, 10, 9), { was_break: true })];
        expect(filterLogs(logs, filters(), {}, {})).toHaveLength(0);
        expect(filterLogs(logs, filters({ includeBreaks: true }), {}, {})).toHaveLength(1);
    });

    it("filters by project id", () => {
        const logs = [log(iso(7, 10, 9), { task_id: "a" }), log(iso(7, 10, 10), { task_id: "b" })];
        const result = filterLogs(logs, filters({ projectIds: ["p1"] }), { a: "p1", b: "p2" }, {});
        expect(result.map((l) => l.task_id)).toEqual(["a"]);
    });

    it("excludes tasks without a project while a project filter is active", () => {
        const logs = [log(iso(7, 10, 9), { task_id: "unmapped" }), log(iso(7, 10, 10), { task_id: "nullproj" })];
        const projectMap = { other: "p1", nullproj: null };
        expect(filterLogs(logs, filters({ projectIds: ["p1"] }), projectMap, {})).toHaveLength(0);
        expect(filterLogs(logs, filters(), projectMap, {})).toHaveLength(2);
    });

    it("filters by tag and status, excluding tasks with no metadata", () => {
        const logs = [
            log(iso(7, 10, 9), { task_id: "a" }),
            log(iso(7, 10, 10), { task_id: "b" }),
            log(iso(7, 10, 11), { task_id: "none" }),
        ];
        const meta = {
            a: { tags: ["urgent"], status: "In Progress", projectId: null },
            b: { tags: ["later"], status: "Backlog", projectId: null },
        };
        expect(filterLogs(logs, filters({ tags: ["urgent"] }), {}, meta).map((l) => l.task_id)).toEqual(["a"]);
        expect(filterLogs(logs, filters({ statuses: ["Backlog"] }), {}, meta).map((l) => l.task_id)).toEqual(["b"]);
    });

    it("filters by work hours (08:00-18:59 local finish)", () => {
        const logs = [log(iso(7, 10, 7, 59)), log(iso(7, 10, 8)), log(iso(7, 10, 18, 59)), log(iso(7, 10, 19))];
        expect(filterLogs(logs, filters({ workHoursOnly: true }), {}, {})).toHaveLength(2);
    });
});

describe("computeDeepWorkSessions", () => {
    it("marks back-to-back windows (next starts within 10m of previous end) as deep", () => {
        const first = windowLogs(at(7, 10, 9, 0), [25]); // 09:00-09:25
        const second = windowLogs(at(7, 10, 9, 30), [10, 15]); // 5m gap, split across two slices
        const lone = windowLogs(at(7, 10, 13, 0), [25]);
        const deep = computeDeepWorkSessions([...first, ...second, ...lone]);
        expect([...deep].sort()).toEqual([...first, ...second].map((l) => l.id).sort());
    });

    it("does not treat the slices of a single window as a deep run", () => {
        const split = windowLogs(at(7, 10, 9), [5, 5, 15]);
        expect(computeDeepWorkSessions(split).size).toBe(0);
    });

    it("applyDeepOnly keeps the break rows the caller already included", () => {
        const rows = [
            ...windowLogs(at(7, 10, 9, 0), [25]),
            log(iso(7, 10, 9, 30), { was_break: true, duration_minutes: 5 }),
            ...windowLogs(at(7, 10, 9, 30), [25]),
            ...windowLogs(at(7, 10, 15, 0), [25]),
        ];
        const result = applyDeepOnly(rows);
        expect(result).toHaveLength(3);
        expect(result.some((l) => l.was_break)).toBe(true);
    });
});

describe("computeMetrics", () => {
    const NOW = at(7, 31, 12);

    it("counts a window split across three tasks as one completed pomodoro", () => {
        const logs = windowLogs(at(7, 15, 9), [10, 8, 7], ["a", "b", "c"]);
        const m = computeMetrics(logs, settings, NOW, { range: JULY });
        expect(m.periodCount).toBe(1);
        expect(m.periodMinutes).toBe(25);
        expect(m.completed).toBe(1);
        expect(m.interrupted).toBe(0);
        expect(m.completionRate).toBe(1);
        expect(m.interruptionRate).toBe(0);
        expect(m.avgFocusLength).toBe(25);
    });

    it("counts a stopped window as interrupted", () => {
        const logs = [...windowLogs(at(7, 15, 9), [25]), ...windowLogs(at(7, 15, 10), [6, 4])];
        const m = computeMetrics(logs, settings, NOW, { range: JULY });
        expect(m.periodCount).toBe(2);
        expect(m.completed).toBe(1);
        expect(m.interrupted).toBe(1);
        expect(m.completionRate).toBeCloseTo(0.5);
        expect(m.interruptionRate).toBeCloseTo(0.5);
        expect(m.avgFocusLength).toBeCloseTo(17.5);
    });

    it("counts un-windowed (null, absent, empty-string) rows standalone, like the Today page", () => {
        const day = at(7, 15, 12);
        const logs = [
            ...windowLogs(at(7, 15, 8), [12, 13]),
            log(iso(7, 15, 10), { work_window_id: null }),
            log(iso(7, 15, 11)),
            log(iso(7, 15, 12), { work_window_id: "", duration_minutes: 10 }),
            log(iso(7, 15, 12, 5), { was_break: true, duration_minutes: 5 }),
        ];
        const m = computeMetrics(logs, settings, day, { range: JULY });
        expect(m.periodCount).toBe(4);
        expect(m.todayCount).toBe(buildTodayPomodoros({ logs, reference: day }).count);
        expect(m.completed).toBe(3);
        expect(m.interrupted).toBe(1);
    });

    it("judges completion on the whole window even when filters keep only one slice", () => {
        const all = windowLogs(at(7, 15, 9), [10, 15], ["a", "b"]);
        const filtered = filterLogs(all, filters({ projectIds: ["p1"] }), { a: "p1", b: "p2" }, {});
        const m = computeMetrics(filtered, settings, NOW, { allLogs: all, range: JULY });
        expect(m.periodCount).toBe(1);
        expect(m.periodMinutes).toBe(10);
        expect(m.completed).toBe(1);
        expect(m.interrupted).toBe(0);
    });

    it("leaves the live window in progress instead of interrupted", () => {
        const live = windowLogs(at(7, 31, 11, 50), [5]);
        const logs = [...windowLogs(at(7, 31, 9), [25]), ...live];
        const m = computeMetrics(logs, settings, NOW, { range: JULY, activeWindowId: live[0].work_window_id });
        expect(m.periodCount).toBe(2);
        expect(m.inProgress).toBe(1);
        expect(m.completed).toBe(1);
        expect(m.interrupted).toBe(0);
        expect(m.todayCount).toBe(2);
    });

    it("reports period totals regardless of the current date", () => {
        const logs = [...windowLogs(at(7, 3, 9), [25]), ...windowLogs(at(7, 20, 14), [20, 5])];
        const m = computeMetrics(logs, settings, at(11, 18, 12), { range: JULY });
        expect(m.periodCount).toBe(2);
        expect(m.periodMinutes).toBe(50);
        expect(m.rangeIncludesToday).toBe(false);
        expect(m.todayCount).toBe(0);
    });

    it("reports today as a separate figure when the range includes today", () => {
        const logs = [...windowLogs(at(7, 30, 9), [25]), ...windowLogs(at(7, 31, 9), [25])];
        const m = computeMetrics(logs, settings, NOW, { range: JULY });
        expect(m.rangeIncludesToday).toBe(true);
        expect(m.periodCount).toBe(2);
        expect(m.todayCount).toBe(1);
        expect(m.todayMinutes).toBe(25);
    });

    it("computes streak for days with >=4 completed pomodoros, allowing today to be unfinished", () => {
        const logs: PomodoroLogEntry[] = [];
        for (const day of [13, 14, 15]) {
            for (let i = 0; i < 4; i++) logs.push(...windowLogs(at(7, day, 8 + i), [25]));
        }
        // Today has only one pomodoro so far; the streak still counts the three previous days.
        logs.push(...windowLogs(at(7, 16, 9), [25]));
        const m = computeMetrics(logs, settings, at(7, 16, 12), { range: JULY });
        expect(m.streak).toBe(3);
        expect(m.longestStreak).toBe(3);
    });

    it("does not count split slices toward the four-pomodoro streak rule", () => {
        const logs: PomodoroLogEntry[] = [];
        // One window split over four slices: a single pomodoro, so the day doesn't qualify.
        logs.push(...windowLogs(at(7, 15, 9), [5, 5, 5, 10]));
        const m = computeMetrics(logs, settings, at(7, 15, 18), { range: JULY });
        expect(m.streak).toBe(0);
    });

    it("anchors the streak at the range end when the range is in the past", () => {
        const logs: PomodoroLogEntry[] = [];
        for (const day of [9, 10]) {
            for (let i = 0; i < 4; i++) logs.push(...windowLogs(at(7, day, 8 + i), [25]));
        }
        const range = { from: at(7, 1, 0), to: new Date(2026, 6, 10, 23, 59, 59, 999) };
        const m = computeMetrics(logs, settings, at(11, 18, 12), { range });
        expect(m.streak).toBe(2);
        const later = { from: at(7, 1, 0), to: new Date(2026, 6, 12, 23, 59, 59, 999) };
        const m2 = computeMetrics(logs, settings, at(11, 18, 12), { range: later });
        expect(m2.streak).toBe(0);
        expect(m2.longestStreak).toBe(2);
    });

    it("computes break discipline per completed window from all logs, even with breaks filtered out", () => {
        const all = [
            ...windowLogs(at(7, 15, 9), [10, 15]),
            log(iso(7, 15, 9, 30), { duration_minutes: 5, was_break: true }), // good short break
            ...windowLogs(at(7, 15, 10), [25]),
            log(iso(7, 15, 10, 45), { duration_minutes: 45, was_break: true }), // bad break
            ...windowLogs(at(7, 15, 11), [5]), // interrupted: not rated
            log(iso(7, 15, 11, 10), { duration_minutes: 5, was_break: true }),
        ];
        const filtered = filterLogs(all, filters(), {}, {});
        expect(filtered.some((l) => l.was_break)).toBe(false);
        const m = computeMetrics(filtered, settings, NOW, { allLogs: all, range: JULY });
        expect(m.breakDiscipline).toBeCloseTo(0.5, 5);
    });

    it("returns zeros for an empty period", () => {
        const m = computeMetrics([], settings, NOW, { range: JULY });
        expect(m).toMatchObject({ periodCount: 0, periodMinutes: 0, completionRate: 0, interruptionRate: 0, avgFocusLength: 0, streak: 0 });
    });
});

describe("day bucketing", () => {
    it("buckets slices by local finish day and counts a midnight-straddling window once in the period", () => {
        const straddle = windowLogs(at(7, 14, 23, 50), [5, 20]); // finishes 23:55 and 00:15 next day
        const trend = buildDailyTrend(straddle, "2026-07-14", "2026-07-15");
        expect(trend.map((p) => [p.key, p.focusMins, p.pomodoros])).toEqual([
            ["2026-07-14", 5, 1],
            ["2026-07-15", 20, 1],
        ]);
        const m = computeMetrics(straddle, settings, at(7, 31, 12), { range: JULY });
        expect(m.periodCount).toBe(1);
        expect(m.periodMinutes).toBe(trend.reduce((sum, p) => sum + p.focusMins, 0));
    });

    it("uses local calendar days, matching toLocalDateKey", () => {
        const late = log(new Date(2026, 6, 14, 23, 59, 30).toISOString());
        const early = log(new Date(2026, 6, 15, 0, 0, 30).toISOString());
        const trend = buildDailyTrend([late, early], "2026-07-14", "2026-07-15");
        expect(trend.map((p) => p.pomodoros)).toEqual([1, 1]);
        expect(toLocalDateKey(new Date(late.finished_at))).toBe("2026-07-14");
    });

    it("places to-do completions on their local day", () => {
        const trend = buildDailyTrend([], "2026-07-14", "2026-07-15", [iso(7, 15, 0, 5), iso(7, 14, 23, 55)]);
        expect(trend.map((p) => p.todoCompletions)).toEqual([1, 1]);
    });
});

describe("buildProjectPareto", () => {
    it("groups unmapped work under No project so the total equals focused minutes", () => {
        const logs = [
            log(iso(7, 15, 9), { task_id: "a", duration_minutes: 30 }),
            log(iso(7, 15, 10), { task_id: "b", duration_minutes: 10 }),
            log(iso(7, 15, 11), { task_id: "orphan", duration_minutes: 20 }),
            log(iso(7, 15, 12), { task_id: "gone", duration_minutes: 5 }),
            log(iso(7, 15, 13), { task_id: "a", duration_minutes: 5, was_break: true }),
        ];
        const pareto = buildProjectPareto(logs, { a: "p1", b: null, gone: "deleted" }, { p1: "Alpha" });
        const m = computeMetrics(logs, settings, at(7, 31, 12), { range: JULY });
        expect(pareto.total).toBe(m.periodMinutes);
        expect(pareto.rows.map((r) => [r.project, r.mins])).toEqual([
            ["Alpha", 30],
            ["No project", 30],
            ["Unknown project", 5],
        ]);
        expect(pareto.rows[pareto.rows.length - 1].cumulativePct).toBeCloseTo(100);
    });
});

describe("computeCapacityForecast", () => {
    it("averages focus minutes per weekday date in range and sums them over upcoming workable days", () => {
        // 2026-07-06 is a Monday. Range covers two Mondays; one has 100 mins, the other none.
        const logs = [log(iso(7, 6, 10), { duration_minutes: 100 })];
        const now = at(7, 19, 12); // Sunday
        const forecast = computeCapacityForecast(logs, "2026-07-06", "2026-07-19", now, new Set([1]));
        expect(forecast.avgPerWeekday[1]).toBe(50);
        // The next 14 days (07-20 .. 08-02) contain two Mondays.
        expect(forecast.minutes).toBe(100);
        expect(computeCapacityForecast(logs, "2026-07-06", "2026-07-19", now, new Set([2])).minutes).toBe(0);
    });

    it("ignores future dates of the range when averaging", () => {
        const logs = [log(iso(7, 6, 10), { duration_minutes: 60 })];
        const forecast = computeCapacityForecast(logs, "2026-07-06", "2026-07-31", at(7, 6, 18), new Set([1]));
        expect(forecast.avgPerWeekday[1]).toBe(60);
    });
});
