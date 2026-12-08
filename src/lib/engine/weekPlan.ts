import type { PMTask, Project } from "../../state/types";
import { waitingOf } from "../pm/waiting";
import { isWallClockTime, normalizeProjectSchedule } from "../projectSchedule";
import { remainingWorkPeriods, sortTasksForWeek } from "../taskOrder";
import { getLocalWeekWindow, parseDueDateKey, toLocalDateKey } from "../timer";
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
}

const MINUTE_MS = 60_000;
const PLAN_START_STEP_MS = 5 * MINUTE_MS;
const MIN_PIECE_MS = 10 * MINUTE_MS;
/** The current week plus the 13 weeks after it. */
const HORIZON_WEEKS = 14;
const DEFAULT_START_OF_DAY = "09:00";
const DEFAULT_END_OF_DAY = "17:00";
const NO_PROJECT_WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5];
const EPSILON = 1e-9;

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

interface TaskState {
    /** Work periods covered by this Task's already placed pins. */
    coveredByPins: number;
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
        if (entry.start < startMs) kept.push({ kind: "anchor", start: entry.start, end: startMs });
        if (entry.end > endMs) kept.push({ kind: "anchor", start: endMs, end: entry.end });
    }
    day.occupied = kept;
}

function occupyFixed(day: PlanDay, entry: Occupancy): void {
    carveAnchors(day, entry.start, entry.end);
    occupy(day, entry);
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
 *
 * Known limitation: a break's length is decided when its Work period is placed.
 * A lower-ranked Task that later backfills earlier time does not re-label an
 * earlier break, because placed blocks never change.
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
 * Places `count` Work periods of a Task in order, starting at `from` and at
 * `startIndex`, and returns how many did not fit.
 *
 * Known limitation: break lengths are decided here, when each Work period is
 * placed. A lower-ranked Task that later backfills earlier time does not
 * re-label the breaks already placed, because placed blocks never change.
 */
function placeTask(
    days: readonly PlanDay[],
    task: PMTask,
    allowed: AllowedWindow,
    from: number,
    startIndex: number,
    count: number,
    settings: WeekPlanSettings,
): PlacementResult {
    let cursor = from;
    let lastWorkEnd: number | null = null;
    for (let offset = 0; offset < count; offset += 1) {
        const workPeriodIndex = startIndex + offset;
        const pieces = findPieces(days, allowed, cursor, settings.workMinutes * MINUTE_MS);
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
 * A day's blocks without trailing breaks: a break stays only when work starts
 * within a long break of its end. Pins are output but, like anchors, neither
 * count as work for the rhythm nor keep a break.
 */
function dayBlocks(
    day: PlanDay,
    longBreakMs: number,
    dueEndByTask: ReadonlyMap<string, number | null>,
): PlannedBlock[] {
    const blocks: PlannedBlock[] = [];
    let nextWorkStart = Number.POSITIVE_INFINITY;
    for (let index = day.occupied.length - 1; index >= 0; index -= 1) {
        const entry = day.occupied[index];
        if (entry.kind === "anchor") continue;
        if (entry.kind === "work" && entry.pinned) {
            blocks.push(toPlannedBlock(entry, dueEndByTask));
            continue;
        }
        if (entry.kind === "work") nextWorkStart = entry.start;
        else if (nextWorkStart - entry.end > longBreakMs) continue;
        blocks.push(toPlannedBlock(entry, dueEndByTask));
    }
    return blocks.reverse();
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
    const days = createPlanDays(now, horizonEnd, anchors);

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

    const placementStates = new Map<string, TaskState>();
    const stateOf = (taskId: string): TaskState => {
        let state = placementStates.get(taskId);
        if (!state) {
            state = { coveredByPins: 0, lastWorkEnd: null, cutOff: 0, blockedByCutOff: false };
            placementStates.set(taskId, state);
        }
        return state;
    };

    // The running Work period's span is known first: pins must not overlap it.
    const activeWork = input.activeWork;
    let runningSpan: Span | null = null;
    if (activeWork && activeWork.end.getTime() > nowMs) {
        const runningStart = Math.max(activeWork.start.getTime(), nowMs);
        const runningEnd = activeWork.end.getTime();
        if (runningEnd > runningStart) runningSpan = { start: runningStart, end: runningEnd };
    }

    // (a) Pins. They are fixed, so they may overlap anchors and Working hours.
    // Each pin gives up the running Work period and the time taken by earlier
    // pins, so every pin's output and the occupancy list stay non-overlapping.
    const pinEntries = (input.pins ?? [])
        .map((pin, order) => ({ pin, start: pin.start.getTime(), end: pin.end.getTime(), order }))
        .filter(({ pin, end }) => {
            if (end <= nowMs) return false;
            const task = taskById.get(pin.taskId);
            if (!task || task.isArchived || task.status === "Done") return false;
            return unplacedReasonOf(task) === null;
        })
        .sort((left, right) =>
            left.start - right.start
            || left.end - right.end
            || (left.pin.taskId === right.pin.taskId ? 0 : left.pin.taskId < right.pin.taskId ? -1 : 1)
            || left.order - right.order);

    const pinTaken: Span[] = [];
    for (const { pin, start, end } of pinEntries) {
        const task = taskById.get(pin.taskId)!;
        const state = stateOf(task.id);
        const left = remainingWorkPeriods(task) - state.coveredByPins;
        if (left <= EPSILON) continue;
        const blockStart = Math.max(start, nowMs);
        if (end <= blockStart) continue;
        const taken = mergeSpans(runningSpan ? [...pinTaken, runningSpan] : pinTaken);
        const available = subtractSpans(blockStart, end, taken);
        if (available.length === 0) continue;

        let remainingMs = left * settings.workMinutes * MINUTE_MS;
        const capped: Span[] = [];
        for (const piece of available) {
            if (remainingMs <= EPSILON) break;
            const length = Math.min(piece.end - piece.start, remainingMs);
            if (length <= 0) continue;
            capped.push({ start: piece.start, end: piece.start + length });
            remainingMs -= length;
        }
        if (capped.length === 0) continue;

        const workPeriodIndex = Math.floor(state.coveredByPins + EPSILON);
        const placed = capped.flatMap((piece) =>
            placeFixedWork(days, task.id, piece.start, piece.end, workPeriodIndex, true));
        const placedMs = placed.reduce((total, piece) => total + (piece.end - piece.start), 0);
        if (placedMs <= 0) continue;

        state.coveredByPins += placedMs / MINUTE_MS / settings.workMinutes;
        for (const piece of placed) pinTaken.push({ start: piece.start, end: piece.end });
        const lastEnd = Math.max(...placed.map((piece) => piece.end));
        state.lastWorkEnd = state.lastWorkEnd === null ? lastEnd : Math.max(state.lastWorkEnd, lastEnd);
    }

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

    const sortedPrerequisitesOf = (task: PMTask): PMTask[] => effectivePrerequisitesOf(task)
        .slice()
        .sort((left, right) => (sortedIndex.get(left.id) ?? 0) - (sortedIndex.get(right.id) ?? 0));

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

        const state = stateOf(task.id);
        const total = remainingWorkPeriods(task);
        const count = Math.max(0, Math.ceil(total - state.coveredByPins - EPSILON));
        const ownFloor = state.lastWorkEnd === null ? planStartMs : Math.max(planStartMs, state.lastWorkEnd);
        const from = prerequisiteGate(prerequisites, ownFloor);
        if (from === null) {
            cutOffAll(task, count);
            return;
        }

        const result = placeTask(
            days,
            task,
            allowedWindowFor(task, projects, settings),
            from,
            Math.max(0, Math.ceil(state.coveredByPins - EPSILON)),
            count,
            settings,
        );
        recordPlacement(task, result);
    };

    // (b) The running Work period, then (c) its Task's continuation.
    if (activeWork && runningSpan) {
        const task = taskById.get(activeWork.taskId);
        const startMs = runningSpan.start;
        const endMs = runningSpan.end;
        const placeable = task !== undefined
            && !task.isArchived
            && task.status !== "Done"
            && unplacedReasonOf(task) === null;

        if (!task || !placeable) {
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
                const window = allowedWindowFor(task, projects, settings)(last.day);
                if (window) placeBreak({ day: last.day, window, start: last.start, end: last.end }, task.id, 0, settings);
            }
            const state = stateOf(task.id);
            state.lastWorkEnd = state.lastWorkEnd === null ? endMs : Math.max(state.lastWorkEnd, endMs);

            const prerequisites = sortedPrerequisitesOf(task);
            for (const prerequisite of prerequisites) placeInQueue(prerequisite);

            const total = remainingWorkPeriods(task);
            const count = Math.max(0, Math.ceil(total - 1 - state.coveredByPins - EPSILON));
            const from = prerequisiteGate(prerequisites, Math.max(endMs, state.lastWorkEnd));
            if (from === null) {
                cutOffAll(task, count);
            } else {
                const result = placeTask(
                    days,
                    task,
                    allowedWindowFor(task, projects, settings),
                    from,
                    1,
                    count,
                    settings,
                );
                recordPlacement(task, result);
            }
        }
    }

    for (const task of sortedOpen) placeInQueue(task);

    const blocksByDay: WeekPlan["blocksByDay"] = {};
    const lateTaskIds: string[] = [];
    const lateSeen = new Set<string>();
    let horizonWeekStartKey = getLocalWeekWindow(now).startKey;
    for (const day of days) {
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
    return { blocksByDay, horizonWeekStartKey, cutOff, unplaced, lateTaskIds };
}
