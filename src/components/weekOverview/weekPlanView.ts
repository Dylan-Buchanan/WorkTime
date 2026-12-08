import type { ActiveTimer } from "../../state/types";
import type { GoogleCalendarTaskLink } from "../../lib/data/GoogleCalendarDataAccess";
import { GoogleCalendarIntegrationError } from "../../lib/data/GoogleCalendarDataAccess";
import type { CalendarRead } from "../../state/CalendarRangesContext";
import type { WeekPlan, WeekPlanActiveWork, WeekPlanPin } from "../../lib/engine/weekPlan";
import { dateKey, weekStartDate } from "../../lib/calendar/calendarWeek";
import { resolveWorkingWindow } from "../../lib/workingHours";

export interface WeekPlanDayTotals {
    workPeriods: number;
    freeMinutes: number;
}

export interface WeekPlanSummary {
    planned: number;
    late: number;
    unplaced: number;
}

export interface CalendarStatusResult {
    calendarStatus: "fresh" | "stale" | "missing" | "not-connected";
    refreshedAt: string | null;
}

const MINUTE_MS = 60_000;
const DAYS_PER_WEEK = 7;
const CHUNK_WEEKS = 4;
const MAX_CHUNKS = 4;
const HORIZON_WEEKS = 14;
const DEFAULT_WORKING_HOURS = { startOfDay: "09:00", endOfDay: "17:00" } as const;

interface Span {
    start: number;
    end: number;
}

function addDays(date: Date, days: number): Date {
    const next = new Date(date);
    next.setDate(next.getDate() + days);
    return next;
}

function addWeeks(date: Date, weeks: number): Date {
    return addDays(date, weeks * DAYS_PER_WEEK);
}

function roundOneDecimal(value: number): number {
    return Math.round(value * 10) / 10;
}

/**
 * Busy-time chunks from the current Monday until the plan's horizon is covered.
 * Chunk k covers four weeks, and the last chunk stops at 14 weeks.
 */
export function busyChunkRanges(
    currentWeekStartKey: string,
    horizonWeekStartKey: string,
): { start: Date; end: Date }[] {
    const current = weekStartDate(currentWeekStartKey);
    const horizon = weekStartDate(horizonWeekStartKey);
    let weeks = 0;
    const cursor = new Date(current);
    while (cursor.getTime() < horizon.getTime()) {
        cursor.setDate(cursor.getDate() + DAYS_PER_WEEK);
        weeks += 1;
    }
    const lastChunk = Math.min(MAX_CHUNKS - 1, Math.max(0, Math.floor(weeks / CHUNK_WEEKS)));
    return Array.from({ length: lastChunk + 1 }, (_, index) => ({
        start: addWeeks(current, index * CHUNK_WEEKS),
        end: addWeeks(current, Math.min((index + 1) * CHUNK_WEEKS, HORIZON_WEEKS)),
    }));
}

/** Google Calendar task links as fixed Week plan pins. */
export function taskLinksToPins(links: readonly GoogleCalendarTaskLink[]): WeekPlanPin[] {
    const pins: WeekPlanPin[] = [];
    for (const link of links) {
        const start = new Date(link.scheduledStart);
        const end = new Date(link.scheduledEnd);
        if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) continue;
        pins.push({ taskId: link.taskId, start, end });
    }
    return pins;
}

/**
 * The running Work period as fixed plan work, or undefined for a break. Without
 * a PM Task it carries the app Task id, so its time still counts as occupied.
 */
export function activeWorkFromTimer(
    timer: ActiveTimer | null | undefined,
    pmTaskId: string | null,
    now: Date,
): WeekPlanActiveWork | undefined {
    if (!timer || timer.kind !== "Work") return undefined;
    const taskId = pmTaskId ?? timer.task_id;
    if (timer.paused) {
        const remainingMs = (timer.paused_remaining_secs ?? 0) * 1000;
        if (remainingMs <= 0) return undefined;
        return { taskId, start: new Date(now), end: new Date(now.getTime() + remainingMs) };
    }
    return { taskId, start: new Date(timer.started_at), end: new Date(timer.ends_at) };
}

function isNotConfigured(error: unknown): boolean {
    return error instanceof GoogleCalendarIntegrationError && error.code === "GOOGLE_CALENDAR_NOT_CONFIGURED";
}

/** True for a read that carries Busy intervals, even when they only cover part of its range. */
function hasBusyData(read: CalendarRead<unknown>): boolean {
    const data = read.data as { intervals?: unknown } | null;
    return data !== null && typeof data === "object" && Array.isArray(data.intervals);
}

/**
 * Combines every calendar read the page makes into one status and an oldest
 * refresh time. A read with no data makes the status `missing` only when no
 * read has usable Busy time: the plan still avoids the cached Busy time, so a
 * partly cached range, or event titles with no cache, report `stale`.
 */
export function calendarStatusOf(reads: readonly CalendarRead<unknown>[]): CalendarStatusResult {
    let refreshedAt: string | null = null;
    for (const read of reads) {
        if (read.refreshedAt === null) continue;
        if (refreshedAt === null || Date.parse(read.refreshedAt) < Date.parse(refreshedAt)) {
            refreshedAt = read.refreshedAt;
        }
    }

    if (reads.some((read) => isNotConfigured(read.error))) {
        return { calendarStatus: "not-connected", refreshedAt };
    }
    if (reads.some((read) => read.data === null)) {
        return { calendarStatus: reads.some(hasBusyData) ? "stale" : "missing", refreshedAt };
    }
    if (reads.some((read) => read.status === "stale" || read.error !== null)) {
        return { calendarStatus: "stale", refreshedAt };
    }
    return { calendarStatus: "fresh", refreshedAt };
}

function toSpan(value: { start: Date | string; end: Date | string }): Span | null {
    const start = new Date(value.start).getTime();
    const end = new Date(value.end).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    return { start, end };
}

function mergedLength(spans: readonly Span[], from: number, to: number): number {
    const clipped = spans
        .map((span) => ({ start: Math.max(span.start, from), end: Math.min(span.end, to) }))
        .filter((span) => span.end > span.start)
        .sort((left, right) => left.start - right.start || left.end - right.end);
    let total = 0;
    let cursor = from;
    for (const span of clipped) {
        if (span.end <= cursor) continue;
        total += span.end - Math.max(span.start, cursor);
        cursor = span.end;
    }
    return total;
}

/**
 * Planned Work periods and open Working-hours time for each day of the viewed
 * week. Work blocks, the breaks the plan reserves, and pins the plan holds as
 * Busy time all count as taken.
 */
export function computeDayTotals(input: {
    plan: WeekPlan;
    weekStartKey: string;
    now: Date;
    startOfDay: string;
    endOfDay: string;
    workMinutes: number;
    anchors: readonly { start: Date | string; end: Date | string }[];
}): Record<string, WeekPlanDayTotals> {
    const weekStart = weekStartDate(input.weekStartKey);
    const todayKey = dateKey(input.now);
    const totals: Record<string, WeekPlanDayTotals> = {};

    for (let index = 0; index < DAYS_PER_WEEK; index += 1) {
        const day = addDays(weekStart, index);
        const key = dateKey(day);
        const blocks = input.plan.blocksByDay[key] ?? [];
        const workMs = blocks
            .filter((block) => block.kind === "work")
            .reduce((total, block) => total + (block.end.getTime() - block.start.getTime()), 0);
        const workPeriods = input.workMinutes > 0 ? roundOneDecimal(workMs / MINUTE_MS / input.workMinutes) : 0;

        if (key < todayKey) {
            totals[key] = { workPeriods, freeMinutes: 0 };
            continue;
        }

        const { start: windowStart, end: windowEnd } = resolveWorkingWindow(
            day,
            input.startOfDay,
            input.endOfDay,
            DEFAULT_WORKING_HOURS,
        );
        const from = key === todayKey ? Math.max(windowStart, input.now.getTime()) : windowStart;
        if (from >= windowEnd) {
            totals[key] = { workPeriods, freeMinutes: 0 };
            continue;
        }

        const occupied: Span[] = [];
        // Pins held as Busy time under D2 are occupied like any anchor.
        for (const anchor of [...input.anchors, ...(input.plan.heldBusy ?? [])]) {
            const span = toSpan(anchor);
            if (span) occupied.push(span);
        }
        for (const block of blocks) {
            occupied.push({ start: block.start.getTime(), end: block.end.getTime() });
        }
        const freeMs = (windowEnd - from) - mergedLength(occupied, from, windowEnd);
        totals[key] = {
            workPeriods,
            freeMinutes: Math.max(0, Math.floor(freeMs / MINUTE_MS)),
        };
    }

    return totals;
}

function weekBlockKeys(weekStartKey: string): string[] {
    const weekStart = weekStartDate(weekStartKey);
    return Array.from({ length: DAYS_PER_WEEK }, (_, index) => dateKey(addDays(weekStart, index)));
}

/** The top-card totals for one viewed week. */
export function summarizeWeekPlan(plan: WeekPlan, weekStartKey: string, workMinutes: number): WeekPlanSummary {
    const keys = weekBlockKeys(weekStartKey);
    let workMs = 0;
    const lateTaskIds = new Set<string>();
    for (const key of keys) {
        for (const block of plan.blocksByDay[key] ?? []) {
            if (block.kind === "work") {
                workMs += block.end.getTime() - block.start.getTime();
                if (block.late) lateTaskIds.add(block.taskId);
            }
        }
    }
    return {
        planned: workMinutes > 0 ? roundOneDecimal(workMs / MINUTE_MS / workMinutes) : 0,
        late: lateTaskIds.size,
        unplaced: plan.unplaced.length,
    };
}
