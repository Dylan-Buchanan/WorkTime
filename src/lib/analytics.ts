import { PomodoroLogEntry } from "../state/types";
import { toLocalDateKey } from "./timer";
import { countWorkWindows, finishedMs, groupWorkWindows, safeMinutes, workWindowKey, type WorkWindow } from "./workWindows";

/**
 * Pure aggregation for the Analytics page.
 *
 * Conventions (stated on the page as well):
 * - Days are local calendar days (midnight to midnight, `toLocalDateKey`),
 *   the same convention as the Today page and to-dos.
 * - Rows are placed in time by their `finished_at`.
 * - A pomodoro is a work window (`work_window_id`); rows without one stand
 *   alone. Minutes are always summed per row (slice), so every minute total
 *   on the page reconciles with "Focused Minutes".
 * - A window is completed when all of its slices (regardless of filters) add
 *   up to at least 95% of the planned work length; otherwise it was
 *   interrupted. The live window of the running timer is in progress.
 */

export interface AnalyticsFilters {
    from: Date;
    to: Date;
    projectIds: string[];
    includeBreaks: boolean;
    workHoursOnly: boolean;
    deepOnly: boolean;
    tags: string[];
    statuses: string[];
}

export interface TaskMeta {
    tags: string[];
    status: string;
    projectId: string | null;
}

export const COMPLETION_THRESHOLD = 0.95;
export const STREAK_MIN_POMODOROS = 4;
export const DEEP_WORK_MAX_GAP_MINUTES = 10;
export const WORK_HOURS = { start: 8, end: 18 } as const;
export const NO_PROJECT_ID = "__no_project__";

// ---------------------------------------------------------------------------
// Local day keys

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Local noon of a `YYYY-MM-DD` key (noon keeps day stepping DST-safe), or null when malformed. */
export function localNoonFromKey(key: string): Date | null {
    const match = DATE_KEY.exec(key);
    if (!match) return null;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0);
    return Number.isNaN(date.getTime()) ? null : date;
}

export function addDaysToKey(key: string, delta: number): string {
    const noon = localNoonFromKey(key);
    if (!noon) return key;
    noon.setDate(noon.getDate() + delta);
    return toLocalDateKey(noon);
}

/** Every local day key from `fromKey` to `toKey` inclusive (empty when reversed or malformed). */
export function eachDayKey(fromKey: string, toKey: string): string[] {
    const keys: string[] = [];
    if (!localNoonFromKey(fromKey) || !localNoonFromKey(toKey) || fromKey > toKey) return keys;
    for (let key = fromKey; key <= toKey; key = addDaysToKey(key, 1)) keys.push(key);
    return keys;
}

/**
 * Inclusive instant bounds for a pair of local day keys: local midnight of
 * the earlier key to the last millisecond of the later key.
 */
export function rangeBoundsFromKeys(fromKey: string, toKey: string): { from: Date; to: Date } {
    const [lo, hi] = fromKey <= toKey ? [fromKey, toKey] : [toKey, fromKey];
    const from = localNoonFromKey(lo) ?? new Date();
    const to = localNoonFromKey(hi) ?? new Date();
    from.setHours(0, 0, 0, 0);
    to.setHours(23, 59, 59, 999);
    return { from, to };
}

function dayKeyOfMs(ms: number): string {
    return toLocalDateKey(new Date(ms));
}

// ---------------------------------------------------------------------------
// Filters

/**
 * Apply the Analytics page filters to a log list. Rows with an unparseable
 * `finished_at` are dropped. An active project filter keeps only rows whose
 * task maps to a selected project (tasks without a project are excluded); an
 * active tag/status filter keeps only rows whose task has matching metadata.
 * Filters act per row (slice): a window split across projects contributes
 * only its matching slices' minutes. `deepOnly` is applied by `applyDeepOnly`.
 */
export function filterLogs(
    logs: readonly PomodoroLogEntry[] | undefined,
    filters: AnalyticsFilters,
    projectByAppTask: Record<string, string | null>,
    taskMetaByAppTask: Record<string, TaskMeta>
): PomodoroLogEntry[] {
    if (!logs) return [];
    const fromMs = filters.from.getTime();
    const toMs = filters.to.getTime();
    return logs.filter((l) => {
        const finished = finishedMs(l);
        if (Number.isNaN(finished)) return false;
        if (finished < fromMs || finished > toMs) return false;
        if (!filters.includeBreaks && l.was_break) return false;
        if (filters.workHoursOnly) {
            const h = new Date(finished).getHours();
            if (h < WORK_HOURS.start || h > WORK_HOURS.end) return false;
        }
        if (filters.projectIds.length > 0) {
            const proj = projectByAppTask[l.task_id];
            if (!proj || !filters.projectIds.includes(proj)) return false;
        }
        if (filters.tags.length > 0 || filters.statuses.length > 0) {
            const meta = taskMetaByAppTask[l.task_id];
            if (!meta) return false;
            if (filters.tags.length > 0 && !meta.tags.some((t) => filters.tags.includes(t))) return false;
            if (filters.statuses.length > 0 && !filters.statuses.includes(meta.status)) return false;
        }
        return true;
    });
}

/**
 * Deep work: runs of at least two back-to-back work windows where each window
 * starts within 10 minutes of the previous one ending. Returns the ids of every
 * focus row belonging to such a run.
 */
export function computeDeepWorkSessions(workSessions: readonly PomodoroLogEntry[]): Set<string> {
    const windows = groupWorkWindows(workSessions).sort((a, b) => a.startMs - b.startMs);
    const deep = new Set<string>();
    let run: WorkWindow[] = [];
    const flush = () => {
        if (run.length >= 2) run.forEach((w) => w.logs.forEach((l) => deep.add(l.id)));
    };
    for (const window of windows) {
        const prev = run[run.length - 1];
        if (prev && (window.startMs - prev.endMs) / 60000 <= DEEP_WORK_MAX_GAP_MINUTES) {
            run.push(window);
        } else {
            flush();
            run = [window];
        }
    }
    flush();
    return deep;
}

/** Narrow to deep-work focus rows; break rows are kept or dropped exactly as the input already decided. */
export function applyDeepOnly(filtered: readonly PomodoroLogEntry[]): PomodoroLogEntry[] {
    const deep = computeDeepWorkSessions(filtered.filter((l) => !l.was_break));
    return filtered.filter((l) => l.was_break || deep.has(l.id));
}

// ---------------------------------------------------------------------------
// Metrics

export type WindowStatus = "completed" | "interrupted" | "in-progress";

export interface AnalyticsMetrics {
    /** Distinct work windows among the filtered focus rows. */
    periodCount: number;
    /** Sum of filtered focus row minutes. */
    periodMinutes: number;
    /** True when the local day of `now` falls inside the selected range. */
    rangeIncludesToday: boolean;
    todayCount: number;
    todayMinutes: number;
    completed: number;
    interrupted: number;
    inProgress: number;
    /** completed / (completed + interrupted); 0 when nothing finished. */
    completionRate: number;
    /** interrupted / (completed + interrupted); 0 when nothing finished. */
    interruptionRate: number;
    /** Focused minutes per pomodoro (periodMinutes / periodCount). */
    avgFocusLength: number;
    /** Consecutive days with ≥4 completed pomodoros ending at the range end (or yesterday when that day is today and does not qualify yet). */
    streak: number;
    /** Longest run of qualifying days inside the range. */
    longestStreak: number;
    /** Share of completed windows immediately followed by a taken break of the expected length (±20%). */
    breakDiscipline: number;
}

export interface MetricsSettings {
    work_minutes: number;
    short_break_minutes: number;
    long_break_minutes: number;
}

export interface MetricsContext {
    /** Every log, unfiltered: used for whole-window completion and the break that follows a window. Defaults to `filtered`. */
    allLogs?: readonly PomodoroLogEntry[];
    /** `work_window_id` of the running Work timer, if any; that window is in progress. */
    activeWindowId?: string | null;
    /** Selected range; anchors the streak. Defaults to "up to now". */
    range?: { from: Date; to: Date };
}

export function classifyWindow(
    wholeMinutes: number,
    windowId: string | null,
    plannedMinutes: number,
    activeWindowId?: string | null
): WindowStatus {
    if (windowId && activeWindowId && windowId === activeWindowId) return "in-progress";
    return wholeMinutes >= plannedMinutes * COMPLETION_THRESHOLD ? "completed" : "interrupted";
}

export function computeMetrics(
    filtered: readonly PomodoroLogEntry[],
    settings: MetricsSettings,
    now: Date,
    context: MetricsContext = {}
): AnalyticsMetrics {
    const planned = settings.work_minutes || 25;
    const allLogs = context.allLogs ?? filtered;
    const workRows = filtered.filter((l) => !l.was_break && !Number.isNaN(finishedMs(l)));
    const windows = groupWorkWindows(workRows);

    const wholeMinutes = new Map<string, number>();
    for (const w of groupWorkWindows(allLogs)) wholeMinutes.set(w.key, w.minutes);

    const periodMinutes = workRows.reduce((sum, l) => sum + safeMinutes(l), 0);
    const periodCount = windows.length;

    const todayKey = toLocalDateKey(now);
    const range = context.range;
    const rangeIncludesToday = range
        ? toLocalDateKey(range.from) <= todayKey && todayKey <= toLocalDateKey(range.to)
        : true;
    const todayRows = workRows.filter((l) => toLocalDateKey(new Date(l.finished_at)) === todayKey);
    const todayCount = countWorkWindows(todayRows);
    const todayMinutes = todayRows.reduce((sum, l) => sum + safeMinutes(l), 0);

    let completed = 0;
    let interrupted = 0;
    let inProgress = 0;
    const completedWindows: WorkWindow[] = [];
    const completedByDay = new Map<string, number>();
    for (const w of windows) {
        const status = classifyWindow(wholeMinutes.get(w.key) ?? w.minutes, w.windowId, planned, context.activeWindowId);
        if (status === "in-progress") inProgress++;
        else if (status === "interrupted") interrupted++;
        else {
            completed++;
            completedWindows.push(w);
            const day = dayKeyOfMs(w.endMs);
            completedByDay.set(day, (completedByDay.get(day) ?? 0) + 1);
        }
    }
    const finished = completed + interrupted;
    const completionRate = finished ? completed / finished : 0;
    const interruptionRate = finished ? interrupted / finished : 0;
    const avgFocusLength = periodCount ? periodMinutes / periodCount : 0;

    // Streaks over days with ≥ STREAK_MIN_POMODOROS completed windows.
    const qualifies = (key: string) => (completedByDay.get(key) ?? 0) >= STREAK_MIN_POMODOROS;
    const rangeEndKey = range ? toLocalDateKey(range.to) : todayKey;
    const anchorKey = rangeEndKey < todayKey ? rangeEndKey : todayKey;
    let cursor = anchorKey;
    if (!qualifies(cursor) && cursor === todayKey) cursor = addDaysToKey(cursor, -1);
    let streak = 0;
    while (qualifies(cursor)) {
        streak++;
        cursor = addDaysToKey(cursor, -1);
    }
    let longestStreak = 0;
    for (const key of [...completedByDay.keys()].filter(qualifies).sort()) {
        if (qualifies(addDaysToKey(key, -1))) continue; // not the start of a run
        let length = 0;
        for (let k = key; qualifies(k); k = addDaysToKey(k, 1)) length++;
        longestStreak = Math.max(longestStreak, length);
    }

    // Break discipline: does a taken break of the expected length follow each completed window?
    const sorted = [...allLogs]
        .filter((l) => !Number.isNaN(finishedMs(l)))
        .sort((a, b) => finishedMs(a) - finishedMs(b) || Number(a.was_break) - Number(b.was_break));
    const indexById = new Map<string, number>();
    sorted.forEach((l, i) => indexById.set(l.id, i));
    const short = settings.short_break_minutes || 5;
    const long = settings.long_break_minutes || 15;
    const tol = 0.2;
    let goodBreaks = 0;
    for (const w of completedWindows) {
        const last = Math.max(...w.logs.map((l) => indexById.get(l.id) ?? -1));
        // The window's own later slices (outside the filter) still belong to it; skip past them.
        let i = last + 1;
        while (i < sorted.length && !sorted[i].was_break && workWindowKey(sorted[i]) === w.key) i++;
        const next = sorted[i];
        if (!next || !next.was_break || next.break_skipped) continue;
        const mins = safeMinutes(next);
        if (Math.abs(mins - short) <= short * tol || Math.abs(mins - long) <= long * tol) goodBreaks++;
    }
    const breakDiscipline = completedWindows.length ? goodBreaks / completedWindows.length : 0;

    return {
        periodCount,
        periodMinutes,
        rangeIncludesToday,
        todayCount,
        todayMinutes,
        completed,
        interrupted,
        inProgress,
        completionRate,
        interruptionRate,
        avgFocusLength,
        streak,
        longestStreak,
        breakDiscipline,
    };
}

// ---------------------------------------------------------------------------
// Sections

export interface DailyTrendPoint {
    key: string;
    date: string;
    focusMins: number;
    breakMins: number;
    pomodoros: number;
    todoCompletions: number;
}

/**
 * One point per local day of the range. A day's pomodoros are the distinct
 * windows with a focus row finishing that day (as on the Today page).
 */
export function buildDailyTrend(
    filtered: readonly PomodoroLogEntry[],
    fromKey: string,
    toKey: string,
    todoCompletedAt: readonly string[] = []
): DailyTrendPoint[] {
    const days = eachDayKey(fromKey, toKey);
    const byDay = new Map<string, PomodoroLogEntry[]>();
    for (const l of filtered) {
        const ms = finishedMs(l);
        if (Number.isNaN(ms)) continue;
        const key = dayKeyOfMs(ms);
        const list = byDay.get(key);
        if (list) list.push(l);
        else byDay.set(key, [l]);
    }
    const todosByDay = new Map<string, number>();
    for (const createdAt of todoCompletedAt) {
        const ms = new Date(createdAt).getTime();
        if (Number.isNaN(ms)) continue;
        const key = dayKeyOfMs(ms);
        todosByDay.set(key, (todosByDay.get(key) ?? 0) + 1);
    }
    return days.map((key) => {
        const rows = byDay.get(key) ?? [];
        const focus = rows.filter((l) => !l.was_break);
        return {
            key,
            date: key.slice(5),
            focusMins: focus.reduce((sum, l) => sum + safeMinutes(l), 0),
            breakMins: rows.filter((l) => l.was_break).reduce((sum, l) => sum + safeMinutes(l), 0),
            pomodoros: countWorkWindows(focus),
            todoCompletions: todosByDay.get(key) ?? 0,
        };
    });
}

/** Focus minutes per local weekday (0 = Sunday) and finish hour, keyed `${day}-${hour}`. */
export function buildHourHeatmap(filtered: readonly PomodoroLogEntry[]): { matrix: Record<string, number>; max: number } {
    const matrix: Record<string, number> = {};
    for (const l of filtered) {
        if (l.was_break) continue;
        const ms = finishedMs(l);
        if (Number.isNaN(ms)) continue;
        const d = new Date(ms);
        const key = `${d.getDay()}-${d.getHours()}`;
        matrix[key] = (matrix[key] || 0) + safeMinutes(l);
    }
    const max = Object.values(matrix).reduce((a, b) => Math.max(a, b), 0) || 1;
    return { matrix, max };
}

export interface ParetoRow {
    id: string;
    project: string;
    mins: number;
    cumulativePct: number;
}

/**
 * Focus minutes per project. Rows whose task has no project are grouped under
 * "No project", so the total always equals the period's focused minutes.
 */
export function buildProjectPareto(
    filtered: readonly PomodoroLogEntry[],
    projectByAppTask: Record<string, string | null>,
    projectNames: Record<string, string | undefined>
): { rows: ParetoRow[]; total: number } {
    const per = new Map<string, number>();
    for (const l of filtered) {
        if (l.was_break || Number.isNaN(finishedMs(l))) continue;
        const id = projectByAppTask[l.task_id] || NO_PROJECT_ID;
        per.set(id, (per.get(id) ?? 0) + safeMinutes(l));
    }
    const entries = [...per.entries()].sort((a, b) => b[1] - a[1]);
    const total = entries.reduce((sum, [, mins]) => sum + mins, 0);
    let cumulative = 0;
    const rows = entries.map(([id, mins]) => {
        cumulative += mins;
        return {
            id,
            project: id === NO_PROJECT_ID ? "No project" : projectNames[id] ?? "Unknown project",
            mins,
            cumulativePct: total ? (cumulative / total) * 100 : 0,
        };
    });
    return { rows, total };
}

export interface CapacityForecast {
    /** Average focus minutes per date of each weekday (0 = Sunday) over the elapsed part of the range. */
    avgPerWeekday: number[];
    /** Sum of that average over the next `horizonDays` days falling on a workable weekday. */
    minutes: number;
    horizonDays: number;
}

/**
 * Capacity forecast: for each weekday, focus minutes in the range divided by
 * how many of that weekday's dates the range covers (up to today), summed over
 * the next `horizonDays` days (tomorrow onwards) that are workable.
 */
export function computeCapacityForecast(
    filtered: readonly PomodoroLogEntry[],
    fromKey: string,
    toKey: string,
    now: Date,
    workableDays: ReadonlySet<number>,
    horizonDays = 14
): CapacityForecast {
    const todayKey = toLocalDateKey(now);
    const lastKey = toKey < todayKey ? toKey : todayKey;
    const dayCounts = Array(7).fill(0) as number[];
    for (const key of eachDayKey(fromKey, lastKey)) dayCounts[localNoonFromKey(key)!.getDay()]++;
    const minutes = Array(7).fill(0) as number[];
    for (const l of filtered) {
        if (l.was_break) continue;
        const ms = finishedMs(l);
        if (Number.isNaN(ms)) continue;
        const key = dayKeyOfMs(ms);
        if (key < fromKey || key > lastKey) continue;
        minutes[new Date(ms).getDay()] += safeMinutes(l);
    }
    const avgPerWeekday = minutes.map((m, i) => (dayCounts[i] ? m / dayCounts[i] : 0));
    let total = 0;
    for (let i = 1; i <= horizonDays; i++) {
        const dow = localNoonFromKey(addDaysToKey(todayKey, i))!.getDay();
        if (workableDays.has(dow)) total += avgPerWeekday[dow];
    }
    return { avgPerWeekday, minutes: total, horizonDays };
}
