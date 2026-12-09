import type { PMTask, Project } from "../../state/types";
import { waitingOf } from "../pm/waiting";
import { normalizeProjectSchedule } from "../projectSchedule";
import { remainingWorkPeriods, sortTasksForWeek } from "../taskOrder";
import { getLocalWeekWindow, parseDueDateKey, toLocalDateKey } from "../timer";
import { DEFAULT_WORKING_HOURS, resolveWorkingWindow } from "../workingHours";
import { mergeBusyIntervals } from "./busyIntervals";

export interface WeekPlanSettings {
    workMinutes: number;
    shortBreakMinutes: number;
    longBreakMinutes: number;
    segmentLength: number;
    startOfDay: string; // Working hours, "HH:mm"
    endOfDay: string;
}

export interface WeekPlanActiveWork {
    taskId: string;
    start: Date;
    end: Date;
}

export interface WeekPlanPin {
    taskId: string;
    start: Date;
    end: Date;
}

export type WeekPlanUnplacedReason = "blocked" | "waiting" | "prerequisite";

export interface WeekPlanInput {
    now: Date;
    tasks: readonly PMTask[];
    projects: Readonly<Record<string, Project>>;
    settings: WeekPlanSettings;
    busyIntervals: readonly { start: string | Date; end: string | Date }[];
    scheduleItemBlocks: readonly { start: Date; end: Date }[];
    activeWork?: WeekPlanActiveWork;
    pins?: readonly WeekPlanPin[];
}

export interface PlannedBlock {
    taskId: string;
    start: Date;
    end: Date;
    kind: "work" | "break";
    workPeriodIndex: number;
    late?: boolean;
    pinned?: boolean;
}

export interface WeekPlan {
    blocksByDay: Record<string, PlannedBlock[]>; // local date key -> blocks sorted by start
    horizonWeekStartKey: string;
    cutOff: { taskId: string; remainingWorkPeriods: number }[];
    unplaced: { taskId: string; reason: WeekPlanUnplacedReason }[];
    lateTaskIds: string[];
    /**
     * Time held by pins that do not count as Work (D2): a pin that starts before
     * its Task's Prerequisites are finished, or a pin of a Task waiting on a
     * Blocked or Waiting Prerequisite. Merged and sorted; occupied like Busy time.
     */
    heldBusy?: { start: Date; end: Date }[];
}

const MINUTE_MS = 60_000;
const PLAN_START_STEP_MS = 5 * MINUTE_MS;
const MIN_PIECE_MS = 10 * MINUTE_MS;
/** The current week plus the 13 weeks after it. */
const HORIZON_WEEKS = 14;
const NO_PROJECT_WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5];
const EPSILON = 1e-9;
/** Planning passes tried for held-back pin conflicts before falling back to the first. */
const MAX_PIN_PASSES = 4;

/** A half-open span of time in epoch milliseconds. */
interface Span {
    start: number;
    end: number;
}

interface AnchorEntry extends Span {
    kind: "anchor";
    /** Set while the time is held for a pin whose credit is not decided yet. */
    reservation?: object;
}

interface WorkEntry extends Span {
    kind: "work";
    taskId: string;
    workPeriodIndex: number;
    /** True on the piece that places the last minutes of its Work period. */
    completesPeriod: boolean;
    /** True on a pinned Work block from a pushed Google Calendar event. */
    pinned?: boolean;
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

interface PlacementResult {
    unplaced: number;
    lastWorkEnd: number | null;
}

/** The Work periods still to place for a Task, after the time already credited. */
interface RemainingWork {
    /** Index of the first Work period to place. */
    startIndex: number;
    /** Milliseconds to place for each Work period; only the first and last can be partial. */
    durations: number[];
}

/** A pin of a Task with open Prerequisites, held until they are placed. */
interface DeferredPin {
    /** The pin's index in start order, stable across planning passes. */
    order: number;
    start: number;
    spans: Span[];
    reservation: object;
}

/**
 * A pin that may hold its time as Busy (D2) in a planning pass: a pin of a
 * Task waiting on a Blocked or Waiting Prerequisite, or a held-back pin.
 */
interface HoldingPin {
    order: number;
    /** The pin's time from now, without the running Work period. */
    time: Span[];
    /** "held" stays Busy, "deferred" is not decided yet, "credited" counts as Work. */
    status: "held" | "deferred" | "credited";
    deferred?: DeferredPin;
}

/** A held-back pin's outcome: its credited spans, or null when it stays Busy time (D2). */
type DeferredOutcome = Span[] | null;

/** The pinned time a planning pass assumes each held-back pin will credit, by pin order. */
type DeferredPrediction = ReadonlyMap<number, readonly Span[]>;

interface PlanPass {
    plan: WeekPlan;
    outcomes: Map<number, DeferredOutcome>;
}

interface TaskState {
    /** Milliseconds of work credited to this Task's placed pins. */
    pinnedMs: number;
    /** End of the Task's last placed Work block, including pins and the running block. */
    lastWorkEnd: number | null;
    /** Work periods that did not fit before the horizon. */
    cutOff: number;
    /** True when this Task or any effective Prerequisite has Work periods cut off. */
    blockedByCutOff: boolean;
}

interface PrerequisiteLoops {
    componentOf: ReadonlyMap<string, number>;
    componentSize: ReadonlyMap<number, number>;
}

/**
 * Rounds the instant up to the next 5-minute boundary. Every real time-zone
 * offset is a multiple of 5 minutes, so this is the next local 5-minute
 * boundary, and it is never before now, even in a repeated DST hour.
 */
function roundUpToPlanStart(now: Date): number {
    return Math.ceil(now.getTime() / PLAN_START_STEP_MS) * PLAN_START_STEP_MS;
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

/**
 * The days from today to the horizon, each seeded with its anchors. Today is
 * included even when the plan start rounds past midnight, so fixed blocks that
 * start today keep their today pieces.
 */
function createPlanDays(now: Date, horizonEnd: Date, anchors: readonly { start: Date; end: Date }[]): PlanDay[] {
    const days: PlanDay[] = [];
    let firstAnchor = 0;
    for (let date = startOfLocalDay(now); date < horizonEnd; date = addLocalDays(date, 1)) {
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

/** The plan day that contains `timeMs`, or undefined outside the horizon. */
function dayContaining(days: readonly PlanDay[], timeMs: number): PlanDay | undefined {
    let low = 0;
    let high = days.length - 1;
    while (low <= high) {
        const middle = (low + high) >> 1;
        const day = days[middle];
        if (timeMs < day.startMs) high = middle - 1;
        else if (timeMs >= day.endMs) low = middle + 1;
        else return day;
    }
    return undefined;
}

/** Splits a span at local midnight boundaries, keeping each piece on one day. */
function splitByLocalDay(startMs: number, endMs: number): Span[] {
    const pieces: Span[] = [];
    let cursor = startMs;
    while (cursor < endMs) {
        const dayStart = startOfLocalDay(new Date(cursor));
        const nextDay = addLocalDays(dayStart, 1).getTime();
        const pieceEnd = Math.min(endMs, nextDay);
        pieces.push({ start: cursor, end: pieceEnd });
        cursor = pieceEnd;
    }
    return pieces;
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

/**
 * Removes or trims the anchors a fixed block covers, so `occupied` stays sorted
 * and non-overlapping while the fixed block itself is output in full.
 */
function carveAnchors(day: PlanDay, startMs: number, endMs: number): void {
    const kept: Occupancy[] = [];
    for (const entry of day.occupied) {
        if (entry.kind !== "anchor" || entry.end <= startMs || entry.start >= endMs) {
            kept.push(entry);
            continue;
        }
        // Trimmed pieces keep their reservation, so releasing it still frees them.
        if (entry.start < startMs) kept.push({ ...entry, end: startMs });
        if (entry.end > endMs) kept.push({ ...entry, start: endMs });
    }
    day.occupied = kept;
}

function occupyFixed(day: PlanDay, entry: Occupancy): void {
    carveAnchors(day, entry.start, entry.end);
    occupy(day, entry);
}

/** Removes or trims the time other held-back pins reserve inside [startMs, endMs). */
function carveReservations(day: PlanDay, startMs: number, endMs: number): void {
    const kept: Occupancy[] = [];
    for (const entry of day.occupied) {
        if (entry.kind !== "anchor" || !entry.reservation || entry.end <= startMs || entry.start >= endMs) {
            kept.push(entry);
            continue;
        }
        if (entry.start < startMs) kept.push({ ...entry, end: startMs });
        if (entry.end > endMs) kept.push({ ...entry, start: endMs });
    }
    day.occupied = kept;
}

/** Merges spans into a sorted, non-overlapping run. */
function mergeSpans(spans: readonly Span[]): Span[] {
    const sorted = spans
        .slice()
        .sort((left, right) => left.start - right.start || left.end - right.end);
    const merged: Span[] = [];
    for (const span of sorted) {
        const last = merged[merged.length - 1];
        if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
        else merged.push({ start: span.start, end: span.end });
    }
    return merged;
}

/** The parts of [startMs, endMs) that `taken` leaves free, in time order. */
function subtractSpans(startMs: number, endMs: number, taken: readonly Span[]): Span[] {
    const pieces: Span[] = [];
    let cursor = startMs;
    for (const span of taken) {
        if (span.end <= cursor) continue;
        if (span.start >= endMs) break;
        if (span.start > cursor) pieces.push({ start: cursor, end: span.start });
        cursor = Math.max(cursor, span.end);
        if (cursor >= endMs) break;
    }
    if (cursor < endMs) pieces.push({ start: cursor, end: endMs });
    return pieces;
}

/** The parts of `left` that `right` also covers, in time order. */
function intersectSpans(left: readonly Span[], right: readonly Span[]): Span[] {
    const pieces: Span[] = [];
    for (const span of mergeSpans(left)) {
        for (const other of mergeSpans(right)) {
            const start = Math.max(span.start, other.start);
            const end = Math.min(span.end, other.end);
            if (end > start) pieces.push({ start, end });
        }
    }
    return mergeSpans(pieces);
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
    const project = task.projectId ? projects[task.projectId] : undefined;
    const schedule = project ? normalizeProjectSchedule(project) : null;
    const weekdays: readonly number[] = schedule ? schedule.workableDays : NO_PROJECT_WEEKDAYS;

    return (day) => {
        if (!weekdays.includes(day.date.getDay())) return null;
        const working = resolveWorkingWindow(day.date, settings.startOfDay, settings.endOfDay, DEFAULT_WORKING_HOURS);
        if (!schedule) return working.end > working.start ? working : null;
        const start = Math.max(working.start, wallClockMs(day.date, schedule.workableStart));
        const end = Math.min(working.end, wallClockMs(day.date, schedule.workableEnd));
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
 * stays on one day and breaks off at any gap of at least a long break. Pins are
 * skipped like anchors: they neither count nor keep a break.
 */
function completedBefore(day: PlanDay, workStart: number, longBreakMs: number): number {
    let completed = 0;
    let nextStart = workStart;
    for (let index = firstEndingAfter(day.occupied, workStart) - 1; index >= 0; index -= 1) {
        const entry = day.occupied[index];
        if (entry.kind === "anchor") continue;
        if (entry.kind === "work" && entry.pinned) continue;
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

/**
 * Places a Task's remaining Work periods in order, starting at `from`, and
 * returns how many did not fit. Breaks placed here hold time while later Tasks
 * are placed; `reconcileBreaks` re-times them once every Work block is known.
 */
function placeTask(
    days: readonly PlanDay[],
    task: PMTask,
    allowed: AllowedWindow,
    from: number,
    remaining: RemainingWork,
    settings: WeekPlanSettings,
): PlacementResult {
    let cursor = from;
    let lastWorkEnd: number | null = null;
    const count = remaining.durations.length;
    for (let offset = 0; offset < count; offset += 1) {
        const workPeriodIndex = remaining.startIndex + offset;
        const pieces = findPieces(days, allowed, cursor, remaining.durations[offset]);
        if (!pieces) return { unplaced: count - offset, lastWorkEnd };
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
        cursor = last.end;
        lastWorkEnd = last.end;
    }
    return { unplaced: 0, lastWorkEnd };
}

/** Places a fixed block, split at local midnight, and returns the placed pieces. */
function placeFixedWork(
    days: readonly PlanDay[],
    taskId: string,
    startMs: number,
    endMs: number,
    workPeriodIndex: number,
    pinned: boolean,
): { day: PlanDay; start: number; end: number }[] {
    const pieces = splitByLocalDay(startMs, endMs)
        .flatMap((piece) => {
            const day = dayContaining(days, piece.start);
            return day ? [{ day, start: piece.start, end: piece.end }] : [];
        });
    pieces.forEach((piece, index) => {
        occupyFixed(piece.day, {
            kind: "work",
            start: piece.start,
            end: piece.end,
            taskId,
            workPeriodIndex,
            completesPeriod: index === pieces.length - 1,
            ...(pinned ? { pinned: true } : {}),
        });
    });
    return pieces;
}

/** Strongly connected components of the open Prerequisite graph, by Task id. */
function prerequisiteLoops(openTasks: readonly PMTask[], taskById: ReadonlyMap<string, PMTask>): PrerequisiteLoops {
    const adjacency = new Map<string, string[]>();
    for (const task of openTasks) {
        const edges: string[] = [];
        for (const relatedId of task.relatedTo ?? []) {
            const prerequisite = taskById.get(relatedId);
            if (!prerequisite || prerequisite.id === task.id) continue;
            if (prerequisite.isArchived || prerequisite.status === "Done") continue;
            edges.push(prerequisite.id);
        }
        adjacency.set(task.id, edges);
    }

    const indices = new Map<string, number>();
    const lowLinks = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const componentOf = new Map<string, number>();
    const componentSize = new Map<number, number>();
    let nextIndex = 0;
    let nextComponent = 0;

    const strongConnect = (id: string): void => {
        indices.set(id, nextIndex);
        lowLinks.set(id, nextIndex);
        nextIndex += 1;
        stack.push(id);
        onStack.add(id);

        for (const nextId of adjacency.get(id) ?? []) {
            if (!indices.has(nextId)) {
                strongConnect(nextId);
                lowLinks.set(id, Math.min(lowLinks.get(id)!, lowLinks.get(nextId)!));
            } else if (onStack.has(nextId)) {
                lowLinks.set(id, Math.min(lowLinks.get(id)!, indices.get(nextId)!));
            }
        }

        if (lowLinks.get(id) !== indices.get(id)) return;
        const component = nextComponent;
        nextComponent += 1;
        let size = 0;
        while (true) {
            const member = stack.pop()!;
            onStack.delete(member);
            componentOf.set(member, component);
            size += 1;
            if (member === id) break;
        }
        componentSize.set(component, size);
    };

    for (const task of openTasks) {
        if (!indices.has(task.id)) strongConnect(task.id);
    }
    return { componentOf, componentSize };
}

/** Local midnight at the start of the day after the Task's due date. */
function dueEndMsOf(task: PMTask): number | null {
    const key = parseDueDateKey(task.dueDate);
    if (!key) return null;
    const [year, month, day] = key.split("-").map(Number);
    const dueEnd = new Date(year, month - 1, day);
    dueEnd.setDate(dueEnd.getDate() + 1);
    dueEnd.setHours(0, 0, 0, 0);
    return dueEnd.getTime();
}

function toPlannedBlock(entry: WorkEntry | BreakEntry, dueEndByTask: ReadonlyMap<string, number | null>): PlannedBlock {
    const block: PlannedBlock = {
        taskId: entry.taskId,
        start: new Date(entry.start),
        end: new Date(entry.end),
        kind: entry.kind,
        workPeriodIndex: entry.workPeriodIndex,
    };
    if (entry.kind === "work") {
        const dueEnd = dueEndByTask.get(entry.taskId);
        if (dueEnd !== null && dueEnd !== undefined && entry.end > dueEnd) block.late = true;
        if (entry.pinned) block.pinned = true;
    }
    return block;
}

/**
 * Re-takes a day's breaks in time order once every Work block is placed, so the
 * short and long break rhythm follows the day's actual order of Work periods
 * even where a lower-ranked Task backfilled earlier time. Work blocks keep
 * their time: a break is clipped at the next occupied time, as when placed.
 */
function reconcileBreaks(
    day: PlanDay,
    windowOf: (taskId: string, day: PlanDay) => Span | null,
    settings: WeekPlanSettings,
): void {
    day.occupied = day.occupied.filter((entry) => entry.kind !== "break");
    const completed = day.occupied.filter((entry): entry is WorkEntry =>
        entry.kind === "work" && entry.completesPeriod && !entry.pinned);
    for (const entry of completed) {
        const window = windowOf(entry.taskId, day);
        if (window) placeBreak({ day, window, start: entry.start, end: entry.end }, entry.taskId, entry.workPeriodIndex, settings);
    }
}

/**
 * A day's blocks without trailing breaks: a break stays only when another
 * item (a Work block, a pin, or an anchor such as a meeting) starts within a
 * long break of its end. Pins are output but, like anchors, neither count as
 * work for the rhythm nor keep a break.
 */
function dayBlocks(
    day: PlanDay,
    longBreakMs: number,
    dueEndByTask: ReadonlyMap<string, number | null>,
): PlannedBlock[] {
    const blocks: PlannedBlock[] = [];
    let nextItemStart = Number.POSITIVE_INFINITY;
    for (let index = day.occupied.length - 1; index >= 0; index -= 1) {
        const entry = day.occupied[index];
        if (entry.kind === "anchor") {
            nextItemStart = entry.start;
            continue;
        }
        if (entry.kind === "work") nextItemStart = entry.start;
        else if (nextItemStart - entry.end > longBreakMs) continue;
        blocks.push(toPlannedBlock(entry, dueEndByTask));
    }
    return blocks.reverse();
}

/**
 * What is left of a Task's workload after `creditedMs` of work, as Work
 * periods. A partly credited Work period continues with only its missing
 * minutes, so credited and planned time add up to the workload. A remainder
 * under a minute is treated as done.
 */
function sameSpans(left: readonly Span[], right: readonly Span[]): boolean {
    return left.length === right.length
        && left.every((span, index) => span.start === right[index].start && span.end === right[index].end);
}

function remainingWorkOf(totalMs: number, creditedMs: number, workMs: number): RemainingWork {
    const durations: number[] = [];
    if (workMs <= 0) return { startIndex: 0, durations };
    let remainingMs = totalMs - creditedMs;
    if (remainingMs < MINUTE_MS) return { startIndex: 0, durations };
    let startIndex = Math.floor(creditedMs / workMs + EPSILON);
    let periodLeft = (startIndex + 1) * workMs - creditedMs;
    if (periodLeft < MINUTE_MS) {
        startIndex += 1;
        periodLeft = workMs;
    }
    while (remainingMs >= MINUTE_MS) {
        const duration = Math.min(periodLeft, remainingMs);
        durations.push(duration);
        remainingMs -= duration;
        periodLeft = workMs;
    }
    return { startIndex, durations };
}

/**
 * Plans each unfinished Task's remaining Work periods as Work blocks, in Week
 * order, into the earliest free time its Project allows. Busy time and Schedule
 * item blocks are fixed anchors and are not part of the output. Pins and the
 * running Work period are fixed: they keep their time and are placed first.
 */
export function buildWeekPlan(input: WeekPlanInput): WeekPlan {
    const { now, projects, settings } = input;
    const nowMs = now.getTime();
    const planStartMs = roundUpToPlanStart(now);
    const horizonEnd = horizonEndOf(now);
    const anchors = mergeBusyIntervals(
        [...input.busyIntervals, ...input.scheduleItemBlocks],
        new Date(planStartMs),
        horizonEnd,
    );
    const taskById = new Map(input.tasks.map((task) => [task.id, task]));
    const open = input.tasks.filter((task) => !task.isArchived && task.status !== "Done");
    const sortedOpen = sortTasksForWeek(open, projects);
    const sortedIndex = new Map(sortedOpen.map((task, index) => [task.id, index]));

    const loops = prerequisiteLoops(open, taskById);
    const effectivePrerequisitesOf = (task: PMTask): PMTask[] => {
        const component = loops.componentOf.get(task.id);
        const inLoop = component !== undefined && (loops.componentSize.get(component) ?? 0) >= 2;
        const seen = new Set<string>();
        const prerequisites: PMTask[] = [];
        for (const relatedId of task.relatedTo ?? []) {
            const prerequisite = taskById.get(relatedId);
            if (!prerequisite || prerequisite.id === task.id || seen.has(prerequisite.id)) continue;
            if (prerequisite.isArchived || prerequisite.status === "Done") continue;
            if (inLoop && loops.componentOf.get(prerequisite.id) === component) continue;
            seen.add(prerequisite.id);
            prerequisites.push(prerequisite);
        }
        return prerequisites;
    };

    const unplacedReasonCache = new Map<string, WeekPlanUnplacedReason | null>();
    const unplacedReasonOf = (task: PMTask): WeekPlanUnplacedReason | null => {
        const cached = unplacedReasonCache.get(task.id);
        if (cached !== undefined) return cached;
        // Effective edges form a DAG once edges inside a loop are ignored.
        unplacedReasonCache.set(task.id, null);
        let reason: WeekPlanUnplacedReason | null = null;
        if (task.status === "Blocked") reason = "blocked";
        else if (waitingOf(task) !== null) reason = "waiting";
        else if (effectivePrerequisitesOf(task).some((prerequisite) => unplacedReasonOf(prerequisite) !== null)) {
            reason = "prerequisite";
        }
        unplacedReasonCache.set(task.id, reason);
        return reason;
    };

    const unplaced: WeekPlan["unplaced"] = [];
    for (const task of sortedOpen) {
        const reason = unplacedReasonOf(task);
        if (reason !== null) unplaced.push({ taskId: task.id, reason });
    }

    const dueEndByTask = new Map<string, number | null>();
    for (const task of input.tasks) dueEndByTask.set(task.id, dueEndMsOf(task));

    const workMs = settings.workMinutes * MINUTE_MS;
    const workloadMsOf = (task: PMTask): number => remainingWorkPeriods(task) * workMs;

    const sortedPrerequisitesOf = (task: PMTask): PMTask[] => effectivePrerequisitesOf(task)
        .slice()
        .sort((left, right) => (sortedIndex.get(left.id) ?? 0) - (sortedIndex.get(right.id) ?? 0));

    const allowedByTask = new Map<string, AllowedWindow>();
    const allowedOf = (task: PMTask): AllowedWindow => {
        let allowed = allowedByTask.get(task.id);
        if (!allowed) {
            allowed = allowedWindowFor(task, projects, settings);
            allowedByTask.set(task.id, allowed);
        }
        return allowed;
    };

    // The running Work period's span is known first: pins must not overlap it.
    const activeWork = input.activeWork;
    let runningSpan: Span | null = null;
    if (activeWork && activeWork.end.getTime() > nowMs) {
        const runningStart = Math.max(activeWork.start.getTime(), nowMs);
        const runningEnd = activeWork.end.getTime();
        if (runningEnd > runningStart) runningSpan = { start: runningStart, end: runningEnd };
    }
    const runningTask = activeWork && runningSpan ? taskById.get(activeWork.taskId) : undefined;
    const runningPlaceable = runningTask !== undefined
        && !runningTask.isArchived
        && runningTask.status !== "Done"
        && unplacedReasonOf(runningTask) === null;
    /** Work the running Work period already credits to a Task: one whole Work period. */
    const runningCreditMsOf = (task: PMTask): number =>
        (runningPlaceable && runningTask?.id === task.id ? workMs : 0);

    // Pins only count as Work once their Task's Prerequisites are finished, so
    // the pins of a Task with open Prerequisites hold their time until those
    // are placed, and a Task waiting on a Blocked or Waiting Prerequisite keeps
    // its pins as Busy time (D2).
    const pinEntries = (input.pins ?? [])
        .map((pin, inputOrder) => ({ pin, start: pin.start.getTime(), end: pin.end.getTime(), inputOrder }))
        .filter(({ pin, end }) => {
            if (end <= nowMs) return false;
            const task = taskById.get(pin.taskId);
            if (!task || task.isArchived || task.status === "Done") return false;
            const reason = unplacedReasonOf(task);
            return reason === null || reason === "prerequisite";
        })
        .sort((left, right) =>
            left.start - right.start
            || left.end - right.end
            || (left.pin.taskId === right.pin.taskId ? 0 : left.pin.taskId < right.pin.taskId ? -1 : 1)
            || left.inputOrder - right.inputOrder);

    /** Whether two pins overlap from now, so one can change the other's outcome. */
    const pinsOverlap = (left: { start: number; end: number }, right: { start: number; end: number }): boolean =>
        Math.max(right.start, nowMs) < left.end && right.end > Math.max(left.start, nowMs);

    /**
     * Whether another pin overlaps the pin at `order`, so its outcome can change
     * that pin: a later pin gives up its claim, and an earlier held-back pin
     * credits or holds only what its claim leaves.
     */
    const overlapsOtherPin = (order: number): boolean =>
        pinEntries.some((other, otherOrder) => otherOrder !== order && pinsOverlap(pinEntries[order], other));

    /**
     * One planning pass. A held-back pin's credit is only known once its
     * Prerequisites are placed, but later pins are applied before that, so
     * the pass takes a prediction of what each held-back pin will credit:
     * later pins give up only the predicted credited spans of a held-back pin,
     * or its whole time when the prediction says it stays Busy (no entry). The
     * held-back pin claims the same time, so when it is decided it gives up
     * what later pins claimed, whether it is credited or stays Busy.
     */
    const planPass = (predicted: DeferredPrediction): PlanPass => {
        const days = createPlanDays(now, horizonEnd, anchors);
        const outcomes = new Map<number, DeferredOutcome>();
        const held: Span[] = [];

        const placementStates = new Map<string, TaskState>();
        const stateOf = (taskId: string): TaskState => {
            let state = placementStates.get(taskId);
            if (!state) {
                state = { pinnedMs: 0, lastWorkEnd: null, cutOff: 0, blockedByCutOff: false };
                placementStates.set(taskId, state);
            }
            return state;
        };

        /**
         * Holds the spans as anchors, tagged when the hold may be released. The
         * spans already exclude every earlier pin's claim, so any reservation of
         * a held-back pin inside them is time that pin is predicted not to credit.
         */
        const reserve = (spans: readonly Span[], reservation?: object): void => {
            for (const span of spans) {
                for (const piece of splitByLocalDay(span.start, span.end)) {
                    const day = dayContaining(days, piece.start);
                    if (!day) continue;
                    carveReservations(day, piece.start, piece.end);
                    for (const gap of freeGaps(day, piece.start, piece.end)) {
                        occupy(day, { kind: "anchor", start: gap.start, end: gap.end, ...(reservation ? { reservation } : {}) });
                    }
                }
            }
        };

        const release = (spans: readonly Span[], reservation: object): void => {
            const touched = new Set<PlanDay>();
            for (const span of spans) {
                for (const piece of splitByLocalDay(span.start, span.end)) {
                    const day = dayContaining(days, piece.start);
                    if (day) touched.add(day);
                }
            }
            for (const day of touched) {
                day.occupied = day.occupied.filter((entry) => entry.kind !== "anchor" || entry.reservation !== reservation);
            }
        };

        /** Work a Task's pins may still be credited, after the running Work period and earlier pins. */
        const pinCreditLeftMs = (task: PMTask): number =>
            workloadMsOf(task) - runningCreditMsOf(task) - stateOf(task.id).pinnedMs;

        /**
         * Credits a pin's free spans to its Task as pinned Work blocks, up to the
         * Task's remaining work, and returns the placed pieces.
         */
        const creditPin = (task: PMTask, available: readonly Span[]): Span[] => {
            const state = stateOf(task.id);
            let remainingMs = pinCreditLeftMs(task);
            if (remainingMs <= 0) return [];
            const capped: Span[] = [];
            for (const piece of available) {
                if (remainingMs <= 0) break;
                const length = Math.min(piece.end - piece.start, remainingMs);
                if (length <= 0) continue;
                capped.push({ start: piece.start, end: piece.start + length });
                remainingMs -= length;
            }
            if (capped.length === 0) return [];

            const creditedMs = runningCreditMsOf(task) + state.pinnedMs;
            const workPeriodIndex = workMs > 0 ? Math.floor(creditedMs / workMs + EPSILON) : 0;
            const placed = capped.flatMap((piece) =>
                placeFixedWork(days, task.id, piece.start, piece.end, workPeriodIndex, true));
            const placedMs = placed.reduce((total, piece) => total + (piece.end - piece.start), 0);
            if (placedMs <= 0) return [];

            state.pinnedMs += placedMs;
            const lastEnd = Math.max(...placed.map((piece) => piece.end));
            state.lastWorkEnd = state.lastWorkEnd === null ? lastEnd : Math.max(state.lastWorkEnd, lastEnd);
            return placed.map((piece) => ({ start: piece.start, end: piece.end }));
        };

        // (a) Pins. They are fixed, so they may overlap anchors and Working hours.
        // Each pin gives up the running Work period and the time taken by earlier
        // pins, so every pin's output and the occupancy list stay non-overlapping.
        const deferredPins = new Map<string, DeferredPin[]>();
        /** Pins that may hold their time as Busy (D2), in pin order. */
        const holdingPins: HoldingPin[] = [];
        /**
         * The time each pin claims, by pin order, so a held-back pin credits or
         * holds none of another's. A pin claims its credited spans or the time it
         * holds as Busy; an undecided held-back pin claims its predicted outcome,
         * and a decided one its actual outcome, so claims never overlap.
         */
        const claims: { order: number; span: Span }[] = [];
        const claim = (order: number, spans: readonly Span[]): void => {
            claims.push(...spans.map((span) => ({ order, span })));
        };

        /** Holds the spans for a pin as Busy time (D2). */
        const hold = (order: number, spans: readonly Span[]): void => {
            reserve(spans);
            held.push(...spans);
            claim(order, spans);
        };

        /** Adds the spans to an undecided held-back pin, which claims its predicted part. */
        const defer = (pin: DeferredPin, spans: readonly Span[]): void => {
            reserve(spans, pin.reservation);
            pin.spans = mergeSpans([...pin.spans, ...spans]);
            const prediction = predicted.get(pin.order);
            claim(pin.order, prediction ? intersectSpans(prediction, spans) : spans);
        };

        /**
         * Gives time a decided held-back pin does not credit to the first pins, in
         * pin order, that may still hold it, so a D2 hold never depends on what
         * another pin was predicted to claim. Time no such pin covers stays free.
         */
        const handOver = (from: number, freed: readonly Span[]): void => {
            let rest = mergeSpans(freed);
            for (const pin of holdingPins) {
                if (rest.length === 0) return;
                if (pin.order === from || pin.status === "credited") continue;
                const piece = intersectSpans(rest, pin.time);
                if (piece.length === 0) continue;
                if (pin.status === "held") hold(pin.order, piece);
                else defer(pin.deferred!, piece);
                rest = rest.flatMap((span) => subtractSpans(span.start, span.end, piece));
            }
        };

        pinEntries.forEach(({ pin, start, end }, order) => {
            const task = taskById.get(pin.taskId)!;
            const waitsOnPrerequisite = unplacedReasonOf(task) === "prerequisite";
            const hasOpenPrerequisites = effectivePrerequisitesOf(task).length > 0;
            // A held-back pin is kept even with no Work credit left: it may still
            // start before its Prerequisites finish and hold its time (D2).
            if (!waitsOnPrerequisite && !hasOpenPrerequisites && pinCreditLeftMs(task) <= 0) return;
            const blockStart = Math.max(start, nowMs);
            if (end <= blockStart) return;
            const time = subtractSpans(blockStart, end, runningSpan ? [runningSpan] : []);
            const taken = mergeSpans([...claims.map((entry) => entry.span), ...(runningSpan ? [runningSpan] : [])]);
            const available = subtractSpans(blockStart, end, taken);

            // Pins that may hold time are kept even when earlier pins take all of
            // it for now: time those pins give up later is handed over to them.
            if (waitsOnPrerequisite) {
                holdingPins.push({ order, time, status: "held" });
                hold(order, available);
                return;
            }
            if (hasOpenPrerequisites) {
                const deferred: DeferredPin = { order, start: blockStart, spans: [], reservation: {} };
                holdingPins.push({ order, time, status: "deferred", deferred });
                defer(deferred, available);
                const pending = deferredPins.get(task.id) ?? [];
                pending.push(deferred);
                deferredPins.set(task.id, pending);
                return;
            }
            if (available.length === 0) return;
            claim(order, creditPin(task, available));
        });
        const holdingPinByOrder = new Map(holdingPins.map((pin) => [pin.order, pin]));

        /**
         * Decides the held pins of a Task once its Prerequisites are placed. A pin
         * that starts at or after `finishedAt` is credited as Work, up to the
         * Task's remaining work and except for time another pin claimed, and the
         * rest of its time is handed over; an earlier pin, or every pin when a
         * Prerequisite is cut off, stays Busy time, again except for time another
         * pin claimed.
         */
        const resolveDeferredPins = (task: PMTask, finishedAt: number | null): void => {
            const pending = deferredPins.get(task.id);
            if (!pending) return;
            deferredPins.delete(task.id);
            for (const pin of pending) {
                const holdingPin = holdingPinByOrder.get(pin.order)!;
                // A pin that never had time of its own gets no outcome.
                const hasTime = pin.spans.length > 0;
                const otherClaims = claims.filter((entry) => entry.order !== pin.order);
                claims.length = 0;
                claims.push(...otherClaims);
                const others = mergeSpans(otherClaims.map((entry) => entry.span));
                const own = pin.spans.flatMap((span) => subtractSpans(span.start, span.end, others));
                if (finishedAt === null || pin.start < finishedAt) {
                    holdingPin.status = "held";
                    hold(pin.order, own);
                    if (hasTime) outcomes.set(pin.order, null);
                    continue;
                }
                holdingPin.status = "credited";
                release(pin.spans, pin.reservation);
                const credited = creditPin(task, own);
                claim(pin.order, credited);
                if (hasTime) outcomes.set(pin.order, credited);
                const creditedSpans = mergeSpans(credited);
                handOver(pin.order, own.flatMap((span) => subtractSpans(span.start, span.end, creditedSpans)));
            }
        };

        const cutOff: WeekPlan["cutOff"] = [];
        const placedTaskIds = new Set<string>();

        const recordPlacement = (task: PMTask, result: PlacementResult): void => {
            const state = stateOf(task.id);
            if (result.lastWorkEnd !== null) {
                state.lastWorkEnd = state.lastWorkEnd === null
                    ? result.lastWorkEnd
                    : Math.max(state.lastWorkEnd, result.lastWorkEnd);
            }
            if (result.unplaced > 0) {
                state.cutOff += result.unplaced;
                state.blockedByCutOff = true;
                cutOff.push({ taskId: task.id, remainingWorkPeriods: result.unplaced });
            }
        };

        const cutOffAll = (task: PMTask, count: number): void => {
            const state = stateOf(task.id);
            state.blockedByCutOff = true;
            state.cutOff += count;
            if (count > 0) cutOff.push({ taskId: task.id, remainingWorkPeriods: count });
        };

        /**
         * After a Task's Prerequisites are placed: the earliest time its ordinary
         * Work periods may start, or null when a Prerequisite is blocked by cut-off.
         */
        const prerequisiteGate = (prerequisites: readonly PMTask[], floor: number): number | null => {
            let gate = floor;
            for (const prerequisite of prerequisites) {
                const prerequisiteState = stateOf(prerequisite.id);
                if (prerequisiteState.cutOff > 0 || prerequisiteState.blockedByCutOff) return null;
                if (prerequisiteState.lastWorkEnd !== null) gate = Math.max(gate, prerequisiteState.lastWorkEnd);
            }
            return gate;
        };

        // The sorted queue places each Task's Prerequisites first.
        const placeInQueue = (task: PMTask): void => {
            if (placedTaskIds.has(task.id) || unplacedReasonOf(task) !== null) return;
            const prerequisites = sortedPrerequisitesOf(task);
            for (const prerequisite of prerequisites) placeInQueue(prerequisite);
            if (placedTaskIds.has(task.id)) return;
            placedTaskIds.add(task.id);
            resolveDeferredPins(task, prerequisiteGate(prerequisites, Number.NEGATIVE_INFINITY));

            const state = stateOf(task.id);
            const remaining = remainingWorkOf(workloadMsOf(task), state.pinnedMs, workMs);
            const ownFloor = state.lastWorkEnd === null ? planStartMs : Math.max(planStartMs, state.lastWorkEnd);
            const from = prerequisiteGate(prerequisites, ownFloor);
            if (from === null) {
                cutOffAll(task, remaining.durations.length);
                return;
            }

            const result = placeTask(days, task, allowedOf(task), from, remaining, settings);
            recordPlacement(task, result);
        };

        // (b) The running Work period, then (c) its Task's continuation.
        if (activeWork && runningSpan) {
            const task = runningTask;
            const startMs = runningSpan.start;
            const endMs = runningSpan.end;

            if (!task || !runningPlaceable) {
                // Time that cannot be credited stays occupied but is not output.
                for (const piece of splitByLocalDay(startMs, endMs)) {
                    const day = dayContaining(days, piece.start);
                    if (day) occupyFixed(day, { kind: "anchor", start: piece.start, end: piece.end });
                }
            } else {
                placedTaskIds.add(task.id);
                const pieces = placeFixedWork(days, task.id, startMs, endMs, 0, false);
                const last = pieces[pieces.length - 1];
                if (last) {
                    const window = allowedOf(task)(last.day);
                    if (window) placeBreak({ day: last.day, window, start: last.start, end: last.end }, task.id, 0, settings);
                }
                const state = stateOf(task.id);
                state.lastWorkEnd = state.lastWorkEnd === null ? endMs : Math.max(state.lastWorkEnd, endMs);

                const prerequisites = sortedPrerequisitesOf(task);
                for (const prerequisite of prerequisites) placeInQueue(prerequisite);
                resolveDeferredPins(task, prerequisiteGate(prerequisites, Number.NEGATIVE_INFINITY));

                // The running Work period counts as one whole Work period.
                const remaining = remainingWorkOf(workloadMsOf(task), runningCreditMsOf(task) + state.pinnedMs, workMs);
                const from = prerequisiteGate(prerequisites, Math.max(endMs, state.lastWorkEnd));
                if (from === null) {
                    cutOffAll(task, remaining.durations.length);
                } else {
                    recordPlacement(task, placeTask(days, task, allowedOf(task), from, remaining, settings));
                }
            }
        }

        for (const task of sortedOpen) placeInQueue(task);

        const windowOf = (taskId: string, day: PlanDay): Span | null => {
            const task = taskById.get(taskId);
            return task ? allowedOf(task)(day) : null;
        };

        const blocksByDay: WeekPlan["blocksByDay"] = {};
        const lateTaskIds: string[] = [];
        const lateSeen = new Set<string>();
        let horizonWeekStartKey = getLocalWeekWindow(now).startKey;
        for (const day of days) {
            reconcileBreaks(day, windowOf, settings);
            const blocks = dayBlocks(day, settings.longBreakMinutes * MINUTE_MS, dueEndByTask);
            if (blocks.length === 0) continue;
            blocksByDay[toLocalDateKey(day.date)] = blocks;
            for (const block of blocks) {
                if (block.late && !lateSeen.has(block.taskId)) {
                    lateSeen.add(block.taskId);
                    lateTaskIds.push(block.taskId);
                }
            }
            horizonWeekStartKey = getLocalWeekWindow(day.date).startKey;
        }
        const heldBusy = mergeSpans(held).map((span) => ({ start: new Date(span.start), end: new Date(span.end) }));
        return {
            plan: { blocksByDay, horizonWeekStartKey, cutOff, unplaced, lateTaskIds, heldBusy },
            outcomes,
        };
    };

    /** Whether a pin's outcome matches the prediction made for it. */
    const outcomeMatchesPrediction = (
        order: number,
        outcome: DeferredOutcome | undefined,
        predicted: DeferredPrediction,
    ): boolean => {
        const prediction = predicted.get(order);
        if (outcome === null || outcome === undefined) return prediction === undefined;
        return prediction !== undefined && sameSpans(prediction, outcome);
    };

    /** Whether every held-back pin that overlaps another pin ended as predicted. */
    const settled = (predicted: DeferredPrediction, outcomes: ReadonlyMap<number, DeferredOutcome>): boolean => {
        for (const [order, outcome] of outcomes) {
            if (!outcomeMatchesPrediction(order, outcome, predicted) && overlapsOtherPin(order)) return false;
        }
        return true;
    };

    /** Splits pin orders into overlap groups: connected components of the overlap graph. */
    const overlapGroups = (): number[][] => {
        const groups: number[][] = [];
        const grouped = new Set<number>();
        for (let order = 0; order < pinEntries.length; order += 1) {
            if (grouped.has(order)) continue;
            const group: number[] = [];
            const pending = [order];
            grouped.add(order);
            while (pending.length > 0) {
                const member = pending.pop()!;
                group.push(member);
                pinEntries.forEach((other, otherOrder) => {
                    if (otherOrder === member || grouped.has(otherOrder)) return;
                    if (pinsOverlap(pinEntries[member], other)) {
                        grouped.add(otherOrder);
                        pending.push(otherOrder);
                    }
                });
            }
            groups.push(group);
        }
        return groups;
    };

    // Held-back pin conflicts. The first pass predicts that every held-back
    // pin stays Busy, so later pins avoid all of its time. When a held-back pin
    // is credited instead and another pin overlaps it, the plan is rebuilt
    // with each held-back pin's actual credited spans as the prediction, so
    // other pins are kept out only by credited spans and time that stays Busy
    // (D2). Rebuilding stops once every held-back pin that overlaps another
    // pin ends as predicted. Placement can move a Prerequisite and flip an
    // outcome back, so after a few passes without agreement the fallback
    // applies per overlap group: a group whose outcomes match the prediction
    // keeps its predicted credit, and an unsettled group adds no prediction,
    // so its held-back pins stay Busy as in the first pass. If no group
    // settled, the whole first pass is used. Every pass keeps all D2 holds
    // whatever its prediction, because a held-back pin hands the time it does
    // not credit to the pins that may hold it.
    const first = planPass(new Map());
    let current = first;
    let predicted: DeferredPrediction = new Map();
    for (let pass = 1; pass < MAX_PIN_PASSES; pass += 1) {
        if (settled(predicted, current.outcomes)) return current.plan;
        const next = new Map<number, Span[]>();
        for (const [order, outcome] of current.outcomes) {
            if (outcome !== null) next.set(order, outcome);
        }
        predicted = next;
        current = planPass(predicted);
    }
    if (settled(predicted, current.outcomes)) return current.plan;
    const mixed = new Map<number, Span[]>();
    let matchedGroups = 0;
    for (const group of overlapGroups()) {
        const matches = group.every((order) =>
            outcomeMatchesPrediction(order, current.outcomes.get(order), predicted));
        if (!matches) continue;
        matchedGroups += 1;
        for (const order of group) {
            const prediction = predicted.get(order);
            if (prediction) mixed.set(order, [...prediction]);
        }
    }
    return matchedGroups === 0 ? first.plan : planPass(mixed).plan;
}
