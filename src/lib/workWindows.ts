import type { PomodoroLogEntry } from "../state/types";

/**
 * Work-window grouping shared by the Today summary and the Analytics page.
 *
 * A Work pomodoro is one wall-clock window: every focus row written for it
 * (task switches, stop, completion) carries the same `work_window_id`. Rows
 * without one (historical rows written before window ids existed, or an
 * empty-string id) stand alone as their own window.
 */

/** Grouping key for a focus row: its window id, or a per-row key when un-windowed. */
export function workWindowKey(log: Pick<PomodoroLogEntry, "id" | "work_window_id">): string {
    return log.work_window_id ? `w:${log.work_window_id}` : `row:${log.id}`;
}

export interface WorkWindow {
    key: string;
    /** The shared `work_window_id`, or null for a standalone legacy row. */
    windowId: string | null;
    logs: PomodoroLogEntry[];
    /** Sum of slice minutes (non-negative, non-finite treated as 0). */
    minutes: number;
    /** Latest slice finish instant (ms). */
    endMs: number;
    /** Window start instant (ms): the window id instant, or finish − duration for legacy rows. */
    startMs: number;
}

export function safeMinutes(log: Pick<PomodoroLogEntry, "duration_minutes">): number {
    return Number.isFinite(log.duration_minutes) ? Math.max(0, log.duration_minutes) : 0;
}

/** Finish instant in ms, or NaN when `finished_at` is unparseable. */
export function finishedMs(log: Pick<PomodoroLogEntry, "finished_at">): number {
    return new Date(log.finished_at).getTime();
}

/**
 * Group focus rows into windows. Break rows and rows with an invalid
 * `finished_at` are ignored. Output is sorted by window end.
 */
export function groupWorkWindows(logs: readonly PomodoroLogEntry[]): WorkWindow[] {
    const byKey = new Map<string, WorkWindow>();
    for (const log of logs) {
        if (log.was_break) continue;
        const end = finishedMs(log);
        if (Number.isNaN(end)) continue;
        const key = workWindowKey(log);
        const minutes = safeMinutes(log);
        let window = byKey.get(key);
        if (!window) {
            const idStart = log.work_window_id ? Date.parse(log.work_window_id) : NaN;
            window = {
                key,
                windowId: log.work_window_id || null,
                logs: [],
                minutes: 0,
                endMs: end,
                startMs: Number.isNaN(idStart) ? end - minutes * 60000 : idStart,
            };
            byKey.set(key, window);
        }
        window.logs.push(log);
        window.minutes += minutes;
        if (end > window.endMs) window.endMs = end;
        if (!window.windowId) window.startMs = Math.min(window.startMs, end - minutes * 60000);
    }
    return [...byKey.values()].sort((a, b) => a.endMs - b.endMs);
}

/** Count pomodoros as windows: rows sharing a `work_window_id` are one; un-windowed rows stand alone. */
export function countWorkWindows(logs: readonly PomodoroLogEntry[]): number {
    const keys = new Set<string>();
    for (const log of logs) {
        if (log.was_break) continue;
        keys.add(workWindowKey(log));
    }
    return keys.size;
}
