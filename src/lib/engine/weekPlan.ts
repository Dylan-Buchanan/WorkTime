import type { PMTask, Project } from "../../state/types";
import { waitingOf } from "../pm/waiting";
import { isWallClockTime, normalizeProjectSchedule } from "../projectSchedule";
import { remainingWorkPeriods, sortTasksForWeek } from "../taskOrder";
import { getLocalWeekWindow, toLocalDateKey } from "../timer";
import { mergeBusyIntervals } from "./busyIntervals";

export interface WeekPlanSettings {
    workMinutes: number;
    shortBreakMinutes: number;
    longBreakMinutes: number;
    segmentLength: number;
    startOfDay: string; // Working hours, "HH:mm"
    endOfDay: string;
}

export interface WeekPlanInput {
    now: Date;
    tasks: readonly PMTask[];
    projects: Readonly<Record<string, Project>>;
    settings: WeekPlanSettings;
    busyIntervals: readonly { start: string | Date; end: string | Date }[];
    scheduleItemBlocks: readonly { start: Date; end: Date }[];
}

export interface PlannedBlock {
    taskId: string;
    start: Date;
    end: Date;
    kind: "work" | "break";
    workPeriodIndex: number;
}

export interface WeekPlan {
    blocksByDay: Record<string, PlannedBlock[]>; // local date key -> blocks sorted by start
    horizonWeekStartKey: string;
    cutOff: { taskId: string; remainingWorkPeriods: number }[];
}

const MINUTE_MS = 60_000;
const PLAN_START_STEP_MINUTES = 5;
const MIN_PIECE_MS = 10 * MINUTE_MS;
/** The current week plus the 13 weeks after it. */
const HORIZON_WEEKS = 14;
const DEFAULT_START_OF_DAY = "09:00";
const DEFAULT_END_OF_DAY = "17:00";
const NO_PROJECT_WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5];

/** A half-open span of time in epoch milliseconds. */
interface Span {
    start: number;
    end: number;
}

interface AnchorEntry extends Span {
    kind: "anchor";
}

interface WorkEntry extends Span {
    kind: "work";
    taskId: string;
    workPeriodIndex: number;
    /** True on the piece that places the last minutes of its Work period. */
    completesPeriod: boolean;
}

interface BreakEntry extends Span {
    kind: "break";
    taskId: string;
    workPeriodIndex: number;
    isLong: boolean;
}

type Occupancy = AnchorEntry | WorkEntry | BreakEntry;

interface PlanDay {
    date: Date; // local start of day
    startMs: number;
    endMs: number;
    /** Anchors and placed blocks, sorted by start and never overlapping. */
    occupied: Occupancy[];
}

/** The time a Task may be planned on a day, or null when it has none. */
type AllowedWindow = (day: PlanDay) => Span | null;

interface Piece extends Span {
    day: PlanDay;
    window: Span;
}

function roundUpToPlanStart(now: Date): number {
    const step = PLAN_START_STEP_MINUTES * MINUTE_MS;
    const past = (now.getMinutes() % PLAN_START_STEP_MINUTES) * MINUTE_MS
        + now.getSeconds() * 1000
        + now.getMilliseconds();
    return past === 0 ? now.getTime() : now.getTime() - past + step;
}

function startOfLocalDay(reference: Date): Date {
    const day = new Date(reference);
    day.setHours(0, 0, 0, 0);
    return day;
}

function addLocalDays(day: Date, count: number): Date {
    const next = new Date(day);
    next.setDate(next.getDate() + count);
    next.setHours(0, 0, 0, 0);
    return next;
}

/** Exclusive end of planning: local Monday of the current week plus 14 weeks. */
function horizonEndOf(now: Date): Date {
    const today = startOfLocalDay(now);
    const monday = addLocalDays(today, -((today.getDay() + 6) % 7));
    return addLocalDays(monday, HORIZON_WEEKS * 7);
}

/** The days from the plan start to the horizon, each seeded with its anchors. */
function createPlanDays(planStartMs: number, horizonEnd: Date, anchors: readonly { start: Date; end: Date }[]): PlanDay[] {
    const days: PlanDay[] = [];
    let firstAnchor = 0;
    for (let date = startOfLocalDay(new Date(planStartMs)); date < horizonEnd; date = addLocalDays(date, 1)) {
        const startMs = date.getTime();
        const endMs = addLocalDays(date, 1).getTime();
        while (firstAnchor < anchors.length && anchors[firstAnchor].end.getTime() <= startMs) firstAnchor += 1;
        const occupied: Occupancy[] = [];
        for (let index = firstAnchor; index < anchors.length && anchors[index].start.getTime() < endMs; index += 1) {
            occupied.push({
                kind: "anchor",
                start: Math.max(startMs, anchors[index].start.getTime()),
                end: Math.min(endMs, anchors[index].end.getTime()),
            });
        }
        days.push({ date, startMs, endMs, occupied });
    }
    return days;
}

/** Index of the first occupied entry that ends after `time`. */
function firstEndingAfter(occupied: readonly Occupancy[], time: number): number {
    let low = 0;
    let high = occupied.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (occupied[middle].end > time) high = middle;
        else low = middle + 1;
    }
    return low;
}

function occupy(day: PlanDay, entry: Occupancy): void {
    day.occupied.splice(firstEndingAfter(day.occupied, entry.start), 0, entry);
}

/** The free gaps of a day inside [from, to), in time order. */
function freeGaps(day: PlanDay, from: number, to: number): Span[] {
    const gaps: Span[] = [];
    let cursor = from;
    for (let index = firstEndingAfter(day.occupied, from); index < day.occupied.length && cursor < to; index += 1) {
        const taken = day.occupied[index];
        if (taken.start >= to) break;
        if (taken.start > cursor) gaps.push({ start: cursor, end: taken.start });
        cursor = taken.end;
    }
    if (cursor < to) gaps.push({ start: cursor, end: to });
    return gaps;
}

function wallClockMs(day: Date, time: string): number {
    const [hours, minutes] = time.split(":").map(Number);
    const moment = new Date(day);
    moment.setHours(hours, minutes, 0, 0);
    return moment.getTime();
}

/** Working hours intersected with the Task's Project hours on its workable days. */
function allowedWindowFor(
    task: PMTask,
    projects: Readonly<Record<string, Project>>,
    settings: WeekPlanSettings,
): AllowedWindow {
    const startOfDay = isWallClockTime(settings.startOfDay) ? settings.startOfDay : DEFAULT_START_OF_DAY;
    const endOfDay = isWallClockTime(settings.endOfDay) ? settings.endOfDay : DEFAULT_END_OF_DAY;
    const project = task.projectId ? projects[task.projectId] : undefined;
    const schedule = project
        ? normalizeProjectSchedule(project)
        : { workableStart: startOfDay, workableEnd: endOfDay, workableDays: NO_PROJECT_WEEKDAYS };
    const weekdays: readonly number[] = schedule.workableDays;

    return (day) => {
        if (!weekdays.includes(day.date.getDay())) return null;
        const start = Math.max(wallClockMs(day.date, startOfDay), wallClockMs(day.date, schedule.workableStart));
        const end = Math.min(wallClockMs(day.date, endOfDay), wallClockMs(day.date, schedule.workableEnd));
        return end > start ? { start, end } : null;
    };
}

/**
 * The earliest pieces that hold one Work period from `from` on, or null when it
 * cannot be completed before the horizon. A split piece, and what it leaves to
 * place, are both at least the minimum piece. Occupies nothing.
 */
function findPieces(days: readonly PlanDay[], allowed: AllowedWindow, from: number, duration: number): Piece[] | null {
    const pieces: Piece[] = [];
    let needed = duration;
    for (const day of days) {
        if (day.endMs <= from) continue;
        const window = allowed(day);
        if (!window) continue;
        for (const gap of freeGaps(day, Math.max(window.start, from), window.end)) {
            const length = gap.end - gap.start;
            if (length >= needed) {
                pieces.push({ day, window, start: gap.start, end: gap.start + needed });
                return pieces;
            }
            if (length >= MIN_PIECE_MS && needed - length >= MIN_PIECE_MS) {
                pieces.push({ day, window, start: gap.start, end: gap.end });
                needed -= length;
            }
        }
    }
    return null;
}

/**
 * Completed Work periods in the run that ends with the work block starting at
 * `workStart`, counted back to the run's start or its last long break. A run
 * stays on one day and breaks off at any gap of at least a long break.
 */
function completedBefore(day: PlanDay, workStart: number, longBreakMs: number): number {
    let completed = 0;
    let nextStart = workStart;
    for (let index = firstEndingAfter(day.occupied, workStart) - 1; index >= 0; index -= 1) {
        const entry = day.occupied[index];
        if (entry.kind === "anchor") continue;
        if (nextStart - entry.end >= longBreakMs) break;
        if (entry.kind === "break" && entry.isLong) break;
        if (entry.kind === "work" && entry.completesPeriod) completed += 1;
        nextStart = entry.start;
    }
    return completed;
}

/**
 * Takes the break after a completed Work period. It is clipped at the next
 * occupied time, and dropped when that leaves nothing or when the end of the
 * allowed window would cut it.
 */
function placeBreak(last: Piece, taskId: string, workPeriodIndex: number, settings: WeekPlanSettings): void {
    const { day, window } = last;
    const completed = completedBefore(day, last.start, settings.longBreakMinutes * MINUTE_MS) + 1;
    const isLong = completed % settings.segmentLength === 0;
    const length = (isLong ? settings.longBreakMinutes : settings.shortBreakMinutes) * MINUTE_MS;
    const next = day.occupied[firstEndingAfter(day.occupied, last.end)];
    const end = Math.min(last.end + length, next ? next.start : Number.POSITIVE_INFINITY);
    if (end <= last.end || end > window.end) return;
    occupy(day, { kind: "break", start: last.end, end, taskId, workPeriodIndex, isLong });
}

/** Places a Task's Work periods in order and returns how many did not fit. */
function placeTask(
    days: readonly PlanDay[],
    task: PMTask,
    allowed: AllowedWindow,
    planStartMs: number,
    settings: WeekPlanSettings,
): number {
    const total = remainingWorkPeriods(task);
    let from = planStartMs;
    for (let workPeriodIndex = 0; workPeriodIndex < total; workPeriodIndex += 1) {
        const pieces = findPieces(days, allowed, from, settings.workMinutes * MINUTE_MS);
        if (!pieces) return total - workPeriodIndex;
        const last = pieces[pieces.length - 1];
        for (const piece of pieces) {
            occupy(piece.day, {
                kind: "work",
                start: piece.start,
                end: piece.end,
                taskId: task.id,
                workPeriodIndex,
                completesPeriod: piece === last,
            });
        }
        placeBreak(last, task.id, workPeriodIndex, settings);
        from = last.end;
    }
    return 0;
}

/**
 * A day's blocks without trailing breaks: a break stays only when work starts
 * within a long break of its end.
 */
function dayBlocks(day: PlanDay, longBreakMs: number): PlannedBlock[] {
    const blocks: PlannedBlock[] = [];
    let nextWorkStart = Number.POSITIVE_INFINITY;
    for (let index = day.occupied.length - 1; index >= 0; index -= 1) {
        const entry = day.occupied[index];
        if (entry.kind === "anchor") continue;
        if (entry.kind === "work") nextWorkStart = entry.start;
        else if (nextWorkStart - entry.end > longBreakMs) continue;
        blocks.push({
            taskId: entry.taskId,
            start: new Date(entry.start),
            end: new Date(entry.end),
            kind: entry.kind,
            workPeriodIndex: entry.workPeriodIndex,
        });
    }
    return blocks.reverse();
}

/**
 * Plans each unfinished Task's remaining Work periods as Work blocks, in Week
 * order, into the earliest free time its Project allows. Busy time and Schedule
 * item blocks are fixed anchors and are not part of the output.
 */
export function buildWeekPlan(input: WeekPlanInput): WeekPlan {
    const { now, projects, settings } = input;
    const planStartMs = roundUpToPlanStart(now);
    const horizonEnd = horizonEndOf(now);
    const anchors = mergeBusyIntervals(
        [...input.busyIntervals, ...input.scheduleItemBlocks],
        new Date(planStartMs),
        horizonEnd,
    );
    const days = createPlanDays(planStartMs, horizonEnd, anchors);

    const open = input.tasks.filter((task) =>
        !task.isArchived && task.status !== "Done" && task.status !== "Blocked" && waitingOf(task) === null);
    const cutOff: WeekPlan["cutOff"] = [];
    for (const task of sortTasksForWeek(open, projects)) {
        const unplaced = placeTask(days, task, allowedWindowFor(task, projects, settings), planStartMs, settings);
        if (unplaced > 0) cutOff.push({ taskId: task.id, remainingWorkPeriods: unplaced });
    }

    const blocksByDay: WeekPlan["blocksByDay"] = {};
    let horizonWeekStartKey = getLocalWeekWindow(now).startKey;
    for (const day of days) {
        const blocks = dayBlocks(day, settings.longBreakMinutes * MINUTE_MS);
        if (blocks.length === 0) continue;
        blocksByDay[toLocalDateKey(day.date)] = blocks;
        horizonWeekStartKey = getLocalWeekWindow(day.date).startKey;
    }
    return { blocksByDay, horizonWeekStartKey, cutOff };
}
