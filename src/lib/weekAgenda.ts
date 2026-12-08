import type { GoogleCalendarEvent } from "./data/GoogleCalendarDataAccess";
import type { PlannedBlock, WeekPlan } from "./engine/weekPlan";
import type { ScheduleItemBlock } from "./pets";
import type { PetActivityType } from "../state/types";
import { dateKey, weekStartDate } from "./calendar/calendarWeek";
import { resolveWorkingWindow } from "./workingHours";

const MINUTE_MS = 60_000;
const DAYS_PER_WEEK = 7;
const MIN_FREE_MINUTES = 30;
const DEFAULT_WORKING_HOURS = { startOfDay: "09:00", endOfDay: "17:00" } as const;

export type AgendaEntry =
    | { kind: "work"; id: string; taskId: string; start: Date; end: Date; workPeriods: number; late: boolean; pinned: boolean; running: boolean; past: boolean }
    | { kind: "break"; id: string; start: Date; end: Date; past: boolean }
    | { kind: "event"; id: string; title: string; start: Date; end: Date; past: boolean }
    | { kind: "schedule"; id: string; label: string; activityType: PetActivityType; start: Date; end: Date; past: boolean }
    | { kind: "tick"; id: string; label: string; activityType: PetActivityType; start: Date; past: boolean }
    | { kind: "free"; id: string; start: Date; end: Date; minutes: number; past: false };

export type AgendaItem = AgendaEntry | { kind: "overlap"; id: string; layout: "side-by-side" | "stacked"; entries: AgendaEntry[]; past: boolean };

export interface AgendaDay { dateKey: string; allDayEvents: GoogleCalendarEvent[]; items: AgendaItem[]; nowIndex: number | null }

export interface BuildWeekAgendaInput {
    weekStartKey: string;
    now: Date;
    plan: WeekPlan;
    /** Events of the viewed week, including events pushed for a Task. */
    events: readonly GoogleCalendarEvent[];
    /** The Busy time the plan was built from; Free rows are what it, the plan and Schedule items leave open. */
    busyIntervals: readonly { start: string | Date; end: string | Date }[];
    scheduleItemBlocks: readonly ScheduleItemBlock[];
    scheduleItemMarkers: readonly { itemId: string; label: string; activityType: PetActivityType; start: Date }[];
    activeWork?: { taskId: string; start: Date; end: Date };
    workMinutes: number;
    startOfDay: string;
    endOfDay: string;
}

interface Span {
    start: number;
    end: number;
}

const KIND_ORDER: Record<AgendaEntry["kind"], number> = {
    event: 0,
    schedule: 1,
    tick: 2,
    work: 3,
    break: 4,
    free: 5,
};

function roundOneDecimal(value: number): number {
    return Math.round(value * 10) / 10;
}

function addLocalDays(day: Date, count: number): Date {
    const next = new Date(day);
    next.setDate(next.getDate() + count);
    next.setHours(0, 0, 0, 0);
    return next;
}

function toSpan(value: { start: string | Date; end: string | Date }): Span | null {
    const start = new Date(value.start).getTime();
    const end = new Date(value.end).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    return { start, end };
}

/** The part of `span` inside one local day, or null when it misses the day. */
function clipToDay(span: Span, dayStartMs: number, dayEndMs: number): Span | null {
    const start = Math.max(span.start, dayStartMs);
    const end = Math.min(span.end, dayEndMs);
    return end > start ? { start, end } : null;
}

function entryEndMs(entry: AgendaEntry): number {
    return entry.kind === "tick" ? entry.start.getTime() : entry.end.getTime();
}

function itemStartMs(item: AgendaItem): number {
    return item.kind === "overlap" ? item.entries[0].start.getTime() : item.start.getTime();
}

function compareEntries(left: AgendaEntry, right: AgendaEntry): number {
    const byStart = left.start.getTime() - right.start.getTime();
    if (byStart !== 0) return byStart;
    const byKind = KIND_ORDER[left.kind] - KIND_ORDER[right.kind];
    if (byKind !== 0) return byKind;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function dateKeyOf(value: string): string | null {
    const datePrefix = /^\d{4}-\d{2}-\d{2}/.exec(value);
    if (datePrefix) return datePrefix[0];
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : dateKey(date);
}

/**
 * Whether an all-day event covers a local date: its dates run from the start
 * date up to, but not including, the end date. A missing or non-advancing end
 * keeps the event on its start date.
 */
function allDayCovers(event: GoogleCalendarEvent, dayKey: string): boolean {
    const startKey = dateKeyOf(event.start);
    if (startKey === null) return false;
    const endKey = dateKeyOf(event.end);
    if (endKey === null || endKey <= startKey) return dayKey === startKey;
    return dayKey >= startKey && dayKey < endKey;
}

function breakEntry(block: PlannedBlock): AgendaEntry {
    return {
        kind: "break",
        id: `break:${block.taskId}:${block.start.getTime()}`,
        start: new Date(block.start.getTime()),
        end: new Date(block.end.getTime()),
        past: false,
    };
}

function workEntry(
    taskId: string,
    startMs: number,
    endMs: number,
    pieces: readonly PlannedBlock[],
    workMinutes: number,
    activeWork: BuildWeekAgendaInput["activeWork"],
): AgendaEntry {
    const workMs = pieces.reduce((total, piece) => total + (piece.end.getTime() - piece.start.getTime()), 0);
    const running = activeWork !== undefined
        && activeWork.taskId === taskId
        && activeWork.start.getTime() < endMs
        && activeWork.end.getTime() > startMs;
    return {
        kind: "work",
        id: `work:${taskId}:${startMs}`,
        taskId,
        start: new Date(startMs),
        end: new Date(endMs),
        workPeriods: workMinutes > 0 ? roundOneDecimal(workMs / MINUTE_MS / workMinutes) : 0,
        late: pieces.some((piece) => piece.late === true),
        pinned: pieces.some((piece) => piece.pinned === true),
        running,
        past: false,
    };
}

/**
 * Merges back-to-back Work periods of one Task, along with the breaks between
 * them. A different Task, an anchor (a gap in the blocks), or a gap that is not
 * one of the Task's own breaks ends the run. A break only belongs to a run when
 * another Work period of the same Task follows it; otherwise it stands alone.
 */
function mergePlanBlocks(
    blocks: readonly PlannedBlock[],
    workMinutes: number,
    activeWork: BuildWeekAgendaInput["activeWork"],
): AgendaEntry[] {
    const entries: AgendaEntry[] = [];
    let index = 0;
    while (index < blocks.length) {
        const block = blocks[index];
        if (block.kind === "break") {
            entries.push(breakEntry(block));
            index += 1;
            continue;
        }

        const pieces: PlannedBlock[] = [block];
        let runEndMs = block.end.getTime();
        let cursor = index + 1;
        while (cursor < blocks.length) {
            const next = blocks[cursor];
            if (next.taskId !== block.taskId || next.start.getTime() !== runEndMs) break;

            if (next.kind === "work") {
                pieces.push(next);
                runEndMs = next.end.getTime();
                cursor += 1;
                continue;
            }

            const afterBreak = blocks[cursor + 1];
            const breakLeadsToWork = afterBreak !== undefined
                && afterBreak.kind === "work"
                && afterBreak.taskId === block.taskId
                && afterBreak.start.getTime() === next.end.getTime();
            if (!breakLeadsToWork) break;
            runEndMs = next.end.getTime();
            cursor += 1;
        }

        entries.push(workEntry(block.taskId, block.start.getTime(), runEndMs, pieces, workMinutes, activeWork));
        index = cursor;
    }
    return entries;
}

function mergeOccupied(spans: readonly Span[], from: number, to: number): Span[] {
    const clipped = spans
        .map((span) => ({ start: Math.max(span.start, from), end: Math.min(span.end, to) }))
        .filter((span) => span.end > span.start)
        .sort((left, right) => left.start - right.start || left.end - right.end);
    const merged: Span[] = [];
    for (const span of clipped) {
        const last = merged[merged.length - 1];
        if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
        else merged.push({ ...span });
    }
    return merged;
}

/** Free gaps inside [from, to), split at tick times so a marker never sits inside a Free row. */
function freeSpans(from: number, to: number, occupied: readonly Span[], tickTimes: readonly number[]): Span[] {
    const gaps: Span[] = [];
    let cursor = from;
    for (const span of mergeOccupied(occupied, from, to)) {
        if (span.start > cursor) gaps.push({ start: cursor, end: span.start });
        cursor = Math.max(cursor, span.end);
    }
    if (cursor < to) gaps.push({ start: cursor, end: to });

    const pieces: Span[] = [];
    for (const gap of gaps) {
        const splits = tickTimes.filter((time) => time > gap.start && time < gap.end).sort((left, right) => left - right);
        let pieceStart = gap.start;
        for (const split of splits) {
            if (split > pieceStart) pieces.push({ start: pieceStart, end: split });
            pieceStart = split;
        }
        if (pieceStart < gap.end) pieces.push({ start: pieceStart, end: gap.end });
    }
    return pieces;
}

function markPast(entry: AgendaEntry, dayKey: string, todayKey: string, nowMs: number): void {
    if (entry.kind === "free") return;
    entry.past = dayKey < todayKey || (dayKey === todayKey && entryEndMs(entry) <= nowMs);
}

function overlapsGroup(next: AgendaEntry, group: readonly AgendaEntry[], maxEnd: number): boolean {
    const nextStart = next.start.getTime();
    if (next.kind === "tick") {
        if (maxEnd > nextStart) return true;
        return group.some((member) => member.kind === "tick" && member.start.getTime() === nextStart);
    }
    if (maxEnd > nextStart) return true;
    return group.some((member) => member.kind === "tick"
        && member.start.getTime() >= nextStart
        && member.start.getTime() < next.end.getTime());
}

function groupItems(entries: readonly AgendaEntry[], dayKey: string): AgendaItem[] {
    const items: AgendaItem[] = [];
    let index = 0;
    while (index < entries.length) {
        const group: AgendaEntry[] = [entries[index]];
        let maxEnd = entryEndMs(entries[index]);
        index += 1;
        while (index < entries.length && overlapsGroup(entries[index], group, maxEnd)) {
            const next = entries[index];
            group.push(next);
            maxEnd = Math.max(maxEnd, entryEndMs(next));
            index += 1;
        }

        if (group.length === 1) {
            items.push(group[0]);
            continue;
        }
        items.push({
            kind: "overlap",
            id: `overlap:${dayKey}:${group[0].id}`,
            layout: group.length === 2 ? "side-by-side" : "stacked",
            entries: group,
            past: group.every((entry) => entry.past),
        });
    }
    return items;
}

/**
 * Builds the Week calendar's per-day agenda for the viewed week. Pure: `now`
 * and every input are supplied by the caller, and no input is changed.
 */
export function buildWeekAgenda(input: BuildWeekAgendaInput): AgendaDay[] {
    const weekStart = weekStartDate(input.weekStartKey);
    const todayKey = dateKey(input.now);
    const nowMs = input.now.getTime();
    const days: AgendaDay[] = [];

    const allDayEvents = input.events.filter((event) => event.allDay);
    const timedEvents = input.events.flatMap((event) => {
        if (event.allDay) return [];
        const span = toSpan(event);
        return span ? [{ event, span }] : [];
    });
    const scheduleBlocks = input.scheduleItemBlocks.flatMap((block) => {
        const span = toSpan(block);
        return span ? [{ block, span }] : [];
    });
    // Pins held as Busy time under D2 occupy time like Busy time: Google Busy
    // reads leave out the events pushed for them.
    const busySpans = [...input.busyIntervals, ...(input.plan.heldBusy ?? [])].flatMap((interval) => {
        const span = toSpan(interval);
        return span ? [span] : [];
    });
    const pinnedWork = Object.values(input.plan.blocksByDay)
        .flat()
        .filter((block) => block.kind === "work" && block.pinned === true);
    // A pushed event is shown by its Task's pinned Work block. When a pin is
    // held back (its Prerequisite isn't finished) there is no such block, so
    // the event stays visible to show the time it keeps.
    const shownByPin = (event: GoogleCalendarEvent, span: Span): boolean => pinnedWork.some((block) =>
        block.taskId === event.taskId
        && block.start.getTime() < span.end
        && block.end.getTime() > span.start);

    for (let offset = 0; offset < DAYS_PER_WEEK; offset += 1) {
        const dayStart = addLocalDays(weekStart, offset);
        const dayStartMs = dayStart.getTime();
        const dayEndMs = addLocalDays(weekStart, offset + 1).getTime();
        const dayKey = dateKey(dayStart);
        const dayBlocks = input.plan.blocksByDay[dayKey] ?? [];
        const entries = mergePlanBlocks(dayBlocks, input.workMinutes, input.activeWork);

        for (const { event, span } of timedEvents) {
            if (event.taskId && shownByPin(event, span)) continue;
            const piece = clipToDay(span, dayStartMs, dayEndMs);
            if (!piece) continue;
            entries.push({
                kind: "event",
                id: `event:${event.id}:${dayKey}`,
                title: event.title,
                start: new Date(piece.start),
                end: new Date(piece.end),
                past: false,
            });
        }

        for (const { block, span } of scheduleBlocks) {
            const piece = clipToDay(span, dayStartMs, dayEndMs);
            if (!piece) continue;
            entries.push({
                kind: "schedule",
                id: `schedule:${block.itemId}:${span.start}:${dayKey}`,
                label: block.label,
                activityType: block.activityType,
                start: new Date(piece.start),
                end: new Date(piece.end),
                past: false,
            });
        }

        for (const marker of input.scheduleItemMarkers) {
            const start = new Date(marker.start);
            if (Number.isNaN(start.getTime()) || dateKey(start) !== dayKey) continue;
            entries.push({
                kind: "tick",
                id: `tick:${marker.itemId}:${start.getTime()}`,
                label: marker.label,
                activityType: marker.activityType,
                start,
                past: false,
            });
        }

        if (dayKey >= todayKey) {
            const { start: windowStart, end: windowEnd } = resolveWorkingWindow(
                dayStart,
                input.startOfDay,
                input.endOfDay,
                DEFAULT_WORKING_HOURS,
            );
            const from = dayKey === todayKey ? Math.max(windowStart, nowMs) : windowStart;
            if (from < windowEnd) {
                // The same occupied time as the plan and the day totals: Busy
                // time, pins held as Busy time, Schedule item blocks, the day's
                // Work blocks and reserved breaks, and the running Work period.
                const occupied: Span[] = [
                    ...busySpans,
                    ...scheduleBlocks.map(({ span }) => span),
                    ...dayBlocks.map((block) => ({ start: block.start.getTime(), end: block.end.getTime() })),
                ];
                if (input.activeWork) {
                    const active = toSpan(input.activeWork);
                    if (active) occupied.push(active);
                }
                const tickTimes = entries.flatMap((entry) => (entry.kind === "tick" ? [entry.start.getTime()] : []));
                for (const gap of freeSpans(from, windowEnd, occupied, tickTimes)) {
                    if (gap.end - gap.start < MIN_FREE_MINUTES * MINUTE_MS) continue;
                    entries.push({
                        kind: "free",
                        id: `free:${dayKey}:${gap.start}`,
                        start: new Date(gap.start),
                        end: new Date(gap.end),
                        minutes: Math.floor((gap.end - gap.start) / MINUTE_MS),
                        past: false,
                    });
                }
            }
        }

        for (const entry of entries) markPast(entry, dayKey, todayKey, nowMs);
        entries.sort(compareEntries);
        const items = groupItems(entries, dayKey);

        let nowIndex: number | null = null;
        if (dayKey === todayKey) {
            nowIndex = items.filter((item) => itemStartMs(item) <= nowMs).length;
        }

        const dayAllDayEvents = allDayEvents
            .filter((event) => allDayCovers(event, dayKey))
            .sort((left, right) => left.start.localeCompare(right.start) || left.id.localeCompare(right.id));

        days.push({
            dateKey: dayKey,
            allDayEvents: dayAllDayEvents,
            items,
            nowIndex,
        });
    }

    return days;
}
