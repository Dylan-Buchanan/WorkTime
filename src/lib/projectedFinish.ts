import { EPSILON } from "./timer";
import { DEFAULT_WORKING_HOURS, resolveWorkingWindow } from "./workingHours";
import { mergeBusyIntervals, type BusyIntervalInput } from "./engine/busyIntervals";
import { normalizeProjectSchedule, isProjectWorkableOnDate, type ProjectSchedule } from "./projectSchedule";

/** A split Work period never leaves a piece shorter than this; the Week calendar uses the same limit. */
export const MIN_PIECE_MINUTES = 10;

export interface ProjectedFinishWork {
    /** Work periods left; can be fractional. */
    remainingWorkPeriods: number;
    /** True for due today and overdue; false for flexible (no due date). */
    due: boolean;
    /** The Project's schedule, or null when the Task has no Project. */
    projectSchedule: Partial<ProjectSchedule> | null;
}

export interface ProjectedFinishInput {
    now: Date;
    work: readonly ProjectedFinishWork[];
    settings: {
        workMinutes: number;
        shortBreakMinutes: number;
        longBreakMinutes: number;
        segmentLength: number;
        startOfDay: string;
        endOfDay: string;
    };
    busyIntervals: readonly BusyIntervalInput[];
    scheduleItemBlocks: readonly { start: Date; end: Date }[];
    /** Work periods already completed toward the next Long break. */
    completedInCycle: number;
    /** Time left on a running or paused break, otherwise 0. */
    runningBreakMs: number;
}

export interface ProjectedFinish {
    dayEnd: Date;
    dayEnded: boolean;
    finish: Date | null;
    focusMinutes: number;
    breakMinutes: number;
    meetingMinutes: number;
    leftoverDueWorkPeriods: number;
}

const MINUTE = 60_000;
const MIN_PIECE_MS = MIN_PIECE_MINUTES * MINUTE;

interface Group {
    due: boolean;
    open: number;
    close: number;
    remainingMs: number;
    unitMs: number;
}

function rankedGroups(input: ProjectedFinishInput, start: number, end: number, workMs: number) {
    const groups = new Map<string, Group>();
    for (const { due, projectSchedule, remainingWorkPeriods } of input.work) {
        if (!Number.isFinite(remainingWorkPeriods) || remainingWorkPeriods <= EPSILON) continue;

        let open = start;
        let close = end;
        if (projectSchedule) {
            const schedule = normalizeProjectSchedule(projectSchedule);
            const hours = resolveWorkingWindow(input.now, schedule.workableStart, schedule.workableEnd, DEFAULT_WORKING_HOURS);
            open = Math.max(start, hours.start);
            close = Math.min(end, hours.end);
            // Keep entries without hours for the leftover count only.
            if (!isProjectWorkableOnDate(schedule, input.now) || open >= close) open = close = start;
        }

        const key = [due, open, close].join("/");
        const group = groups.get(key) ?? { due, open, close, remainingMs: 0, unitMs: 0 };
        group.remainingMs += remainingWorkPeriods * workMs;
        groups.set(key, group);
    }

    for (const group of groups.values()) {
        group.remainingMs = Math.round(group.remainingMs);
        group.unitMs = Math.min(workMs, group.remainingMs);
    }
    return [...groups.values()].sort((a, b) =>
        Number(b.due) - Number(a.due) || a.close - b.close || a.open - b.open);
}

function nextPiece(groups: Group[], cursor: number, freeEnd: number) {
    let boundary = freeEnd;
    for (const group of groups) {
        if (!group.remainingMs || group.close <= cursor) continue;
        if (group.open > cursor) {
            // Lower-ranked work must yield when this group opens.
            boundary = Math.min(boundary, group.open);
            continue;
        }
        const available = Math.min(boundary, group.close) - cursor;
        if (group.unitMs <= available) return { group, duration: group.unitMs };
        if (available >= MIN_PIECE_MS && group.unitMs - available >= MIN_PIECE_MS) {
            return { group, duration: available };
        }
    }
    return { group: null, duration: boundary - cursor };
}

export function projectFinish(input: ProjectedFinishInput): ProjectedFinish {
    const { now, settings, busyIntervals, scheduleItemBlocks } = input;
    const { start, end } = resolveWorkingWindow(now, settings.startOfDay, settings.endOfDay, DEFAULT_WORKING_HOURS);
    const placementStart = Math.max(now.getTime(), start);
    const dayEnd = new Date(end);
    const dayEnded = now.getTime() >= end;
    const workMs = settings.workMinutes * MINUTE;
    if (!(workMs > 0)) {
        const leftoverDueWorkPeriods = input.work.reduce((sum, { due, remainingWorkPeriods: left }) =>
            sum + (due && Number.isFinite(left) && left > EPSILON ? left : 0), 0);
        return { dayEnd, dayEnded, finish: null, focusMinutes: 0, breakMinutes: 0, meetingMinutes: 0, leftoverDueWorkPeriods };
    }
    const groups = rankedGroups(input, start, end, workMs);
    const unavailable = mergeBusyIntervals([...busyIntervals, ...scheduleItemBlocks], new Date(placementStart), dayEnd);
    const runningEnd = Math.min(end, now.getTime() + input.runningBreakMs);
    const longBreakMs = settings.longBreakMinutes * MINUTE;
    let completed = input.completedInCycle;
    let lastWorkEnd: number | null = null;
    // Time before Start of day counts toward the gap that resets the completed count.
    let lastActivityEnd = input.runningBreakMs > 0
        ? Math.min(now.getTime() + input.runningBreakMs, placementStart)
        : now.getTime();
    let focusMs = 0;
    let breakMs = 0;
    let pendingBreakMs = 0;

    let cursor = placementStart;
    for (const block of [...unavailable, { start: dayEnd, end: dayEnd }]) {
        const freeEnd = block.start.getTime();
        if (cursor < runningEnd) {
            const until = Math.min(runningEnd, freeEnd);
            pendingBreakMs += until - cursor;
            lastActivityEnd = until;
            cursor = until;
        }
        while (cursor < freeEnd) {
            const { group, duration } = nextPiece(groups, cursor, freeEnd);
            if (!group) {
                cursor += duration;
                continue;
            }

            if (cursor - lastActivityEnd >= longBreakMs) completed = 0;
            // A break counts only once there is work after it.
            breakMs += pendingBreakMs;
            pendingBreakMs = 0;
            cursor += duration;
            lastActivityEnd = lastWorkEnd = cursor;
            focusMs += duration;
            group.remainingMs -= duration;
            group.unitMs -= duration;
            if (group.unitMs > 0) continue;

            group.unitMs = Math.min(workMs, group.remainingMs);
            completed++;
            if (!groups.some(other => other.remainingMs > 0)) break;
            const long = completed % Math.max(1, settings.segmentLength) === 0;
            const length = long ? longBreakMs : settings.shortBreakMinutes * MINUTE;
            const breakLength = Math.min(length, freeEnd - cursor);
            if (breakLength <= 0 || (freeEnd === end && cursor + length > end)) continue;
            pendingBreakMs = breakLength;
            if (long && pendingBreakMs > 0) completed = 0;
            cursor += pendingBreakMs;
            lastActivityEnd = cursor;
        }
        cursor = block.end.getTime();
    }

    const overflow = groups.some(group => group.close === end && group.remainingMs > 0);
    const finish = lastWorkEnd === null ? null : overflow ? dayEnd : new Date(lastWorkEnd);
    const meetings = finish ? mergeBusyIntervals(busyIntervals, new Date(placementStart), finish) : [];
    return {
        dayEnd,
        dayEnded,
        finish,
        focusMinutes: focusMs / MINUTE,
        breakMinutes: breakMs / MINUTE,
        meetingMinutes: meetings.reduce((sum, meeting) => sum + meeting.end.getTime() - meeting.start.getTime(), 0) / MINUTE,
        leftoverDueWorkPeriods: groups.reduce((sum, group) => sum + (group.due ? group.remainingMs : 0), 0) / workMs,
    };
}
