import type { GoogleCalendarEvent } from "./data/GoogleCalendarDataAccess";
import type { PlannedBlock, WeekPlan } from "./engine/weekPlan";
import type { ScheduleItemBlock } from "./pets";
import type { PetActivityType } from "../state/types";
import { dateKey, weekStartDate } from "./calendar/calendarWeek";

const MINUTE_MS = 60_000;
const DAYS_PER_WEEK = 7;
const MIN_FREE_MINUTES = 30;
const DEFAULT_START_OF_DAY = "09:00";
const DEFAULT_END_OF_DAY = "17:00";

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
    events: readonly GoogleCalendarEvent[];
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

function wallClockMs(day: Date, time: string, fallback: string): number {
    const value = /^\d{1,2}:\d{2}$/.test(time) ? time : fallback;
    const [hours, minutes] = value.split(":").map(Number);
    const moment = new Date(day);
    moment.setHours(hours, minutes, 0, 0);
    return moment.getTime();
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

function allDayKey(event: GoogleCalendarEvent): string | null {
    const datePrefix = /^\d{4}-\d{2}-\d{2}/.exec(event.start);
    if (datePrefix) return datePrefix[0];
    const start = new Date(event.start);
    return Number.isNaN(start.getTime()) ? null : dateKey(start);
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
    const allDayByKey = new Map<string, GoogleCalendarEvent[]>();
    for (const event of allDayEvents) {
        const key = allDayKey(event);
        if (key === null) continue;
        const list = allDayByKey.get(key);
        if (list) list.push(event);
        else allDayByKey.set(key, [event]);
    }

    for (let offset = 0; offset < DAYS_PER_WEEK; offset += 1) {
        const dayStart = addLocalDays(weekStart, offset);
        const dayKey = dateKey(dayStart);
        const entries = mergePlanBlocks(
            input.plan.blocksByDay[dayKey] ?? [],
            input.workMinutes,
            input.activeWork,
        );

        for (const event of input.events) {
            if (event.allDay || event.taskId) continue;
            const start = new Date(event.start);
            const end = new Date(event.end);
            if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) continue;
            if (dateKey(start) !== dayKey) continue;
            entries.push({
                kind: "event",
                id: `event:${event.id}`,
                title: event.title,
                start,
                end,
                past: false,
            });
        }

        for (const block of input.scheduleItemBlocks) {
            const start = new Date(block.start);
            const end = new Date(block.end);
            if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) continue;
            if (dateKey(start) !== dayKey) continue;
            entries.push({
                kind: "schedule",
                id: `schedule:${block.itemId}:${start.getTime()}`,
                label: block.label,
                activityType: block.activityType,
                start,
                end,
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
            const windowStart = wallClockMs(dayStart, input.startOfDay, DEFAULT_START_OF_DAY);
            const windowEnd = wallClockMs(dayStart, input.endOfDay, DEFAULT_END_OF_DAY);
            const from = dayKey === todayKey ? Math.max(windowStart, nowMs) : windowStart;
            if (from < windowEnd) {
                const occupied: Span[] = [];
                const tickTimes: number[] = [];
                for (const entry of entries) {
                    if (entry.kind === "tick") tickTimes.push(entry.start.getTime());
                    else occupied.push({ start: entry.start.getTime(), end: entry.end.getTime() });
                }
                if (input.activeWork) {
                    occupied.push({ start: input.activeWork.start.getTime(), end: input.activeWork.end.getTime() });
                }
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

        const dayAllDayEvents = (allDayByKey.get(dayKey) ?? [])
            .slice()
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
