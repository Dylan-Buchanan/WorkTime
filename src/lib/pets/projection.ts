import type { PetActivityType, PetScheduleItem } from "../../state/types";
import { DEFAULT_END_OF_DAY, DEFAULT_START_OF_DAY } from "../settings";
import {
    buildPetSchedule,
    parsePetScheduleTime,
    resolveFixedTimeInScheduleDay,
    resolvePetScheduleDay,
} from "./schedule";
import type { BuildPetScheduleInput, PetDaySchedule } from "./types";

const MS_PER_MINUTE = 60_000;

/** One blocked stretch of a Schedule item occurrence, derived and never stored. */
export interface ScheduleItemBlock {
    itemId: string;
    activityType: PetActivityType;
    label: string;
    start: Date;
    end: Date;
}

export interface ProjectScheduleItemBlocksInput extends BuildPetScheduleInput {
    /** Inclusive start of the span the caller asks about. */
    rangeStart: Date;
    /** Exclusive end of the span the caller asks about. */
    rangeEnd: Date;
}

interface DurationItem {
    item: PetScheduleItem;
    durationMinutes: number;
}

function assertValidDate(date: Date, label: string): Date {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) throw new RangeError(`Invalid ${label}`);
    return date;
}

/** Only active items with a finite positive duration block time. */
function collectDurationItems(scheduleItems: readonly PetScheduleItem[]): Map<string, DurationItem> {
    const items = new Map<string, DurationItem>();
    for (const item of scheduleItems) {
        const durationMinutes = item.durationMinutes;
        if (!item.isActive || durationMinutes === undefined || !Number.isFinite(durationMinutes) || durationMinutes <= 0) continue;
        items.set(item.id, { item, durationMinutes });
    }
    return items;
}

function blockEnd(start: Date, durationMinutes: number, dayEnd: Date): Date {
    const end = start.getTime() + durationMinutes * MS_PER_MINUTE;
    return new Date(Math.min(end, dayEnd.getTime()));
}

/** Keeps every occurrence overlapping the range; the block itself is left unclipped. */
function addBlock(
    target: ScheduleItemBlock[],
    durationItem: DurationItem,
    start: Date,
    dayEnd: Date,
    input: ProjectScheduleItemBlocksInput,
): void {
    const end = blockEnd(start, durationItem.durationMinutes, dayEnd);
    if (end.getTime() <= start.getTime()) return;
    if (end.getTime() <= input.rangeStart.getTime() || start.getTime() >= input.rangeEnd.getTime()) return;
    target.push({
        itemId: durationItem.item.id,
        activityType: durationItem.item.activityType,
        label: durationItem.item.label,
        start,
        end,
    });
}

/**
 * Today's first occurrence comes from the Pet page schedule, so nap, post-wake
 * and busy shifts agree with it. A fulfilled entry blocks nothing; an overdue
 * unfulfilled one blocks from `now`. Interval items then chain by their minimum
 * interval from the start each occurrence used.
 */
function collectTodayBlocks(
    target: ScheduleItemBlock[],
    items: ReadonlyMap<string, DurationItem>,
    schedule: PetDaySchedule,
    input: ProjectScheduleItemBlocksInput,
): void {
    const nowMs = input.now.getTime();
    const rangeEndMs = input.rangeEnd.getTime();
    const dayEnd = schedule.dayEnd;
    for (const entry of schedule.entries) {
        const durationItem = items.get(entry.itemId);
        if (!durationItem) continue;

        const overdue = !entry.fulfilled && entry.start.getTime() < nowMs;
        const firstStart = overdue ? input.now : entry.start;
        // An occurrence at or past the day's Working hours end blocks nothing.
        if (firstStart.getTime() >= dayEnd.getTime()) continue;
        if (!entry.fulfilled) addBlock(target, durationItem, firstStart, dayEnd, input);

        const recurrence = durationItem.item.recurrence;
        if (entry.mode !== "interval" || recurrence.mode !== "interval" || recurrence.minMinutes <= 0) continue;
        const stepMs = recurrence.minMinutes * MS_PER_MINUTE;
        for (let startMs = firstStart.getTime() + stepMs; startMs < dayEnd.getTime() && startMs < rangeEndMs; startMs += stepMs) {
            addBlock(target, durationItem, new Date(startMs), dayEnd, input);
        }
    }
}

/**
 * Every schedule day after today carries no nap, busy or activity-record logic:
 * fixed-time items occur at their window start and interval items chain from
 * day start plus their minimum interval. Day starts use calendar arithmetic so
 * daylight-saving shifts keep the configured wall-clock start.
 */
function collectFutureBlocks(
    target: ScheduleItemBlock[],
    items: ReadonlyMap<string, DurationItem>,
    schedule: PetDaySchedule,
    input: ProjectScheduleItemBlocksInput,
): void {
    const configuredStartMinute = parsePetScheduleTime(input.startOfDay, DEFAULT_START_OF_DAY);
    const configuredEndMinute = parsePetScheduleTime(input.endOfDay, DEFAULT_END_OF_DAY);
    const startHour = Math.floor(configuredStartMinute / 60);
    const startMinuteOfHour = configuredStartMinute % 60;
    const rangeEndMs = input.rangeEnd.getTime();
    const base = schedule.dayStart;
    for (let offset = 1; ; offset += 1) {
        // Each date is resolved from the configured wall-clock start, so a shift
        // that normalised today's start (a spring-forward gap) never carries over.
        const dayStart = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, startHour, startMinuteOfHour);
        if (Number.isNaN(dayStart.getTime())) return;
        if (dayStart.getTime() >= rangeEndMs) return;
        const { dayEnd } = resolvePetScheduleDay(dayStart, input.startOfDay, input.endOfDay);
        for (const durationItem of items.values()) {
            const recurrence = durationItem.item.recurrence;
            if (recurrence.mode === "fixed-time") {
                const start = resolveFixedTimeInScheduleDay(dayStart, recurrence.startMinutes, dayEnd, configuredStartMinute, configuredEndMinute);
                if (start) addBlock(target, durationItem, start, dayEnd, input);
                continue;
            }
            if (recurrence.minMinutes <= 0) continue;
            const stepMs = recurrence.minMinutes * MS_PER_MINUTE;
            for (let startMs = dayStart.getTime() + stepMs; startMs < dayEnd.getTime() && startMs < rangeEndMs; startMs += stepMs) {
                addBlock(target, durationItem, new Date(startMs), dayEnd, input);
            }
        }
    }
}

/**
 * Projects every occurrence of each active Schedule item with a duration as a
 * blocked time range over `[rangeStart, rangeEnd)`. Blocks are not merged or
 * de-overlapped; callers handle overlaps. Pure: `now` and all data are input.
 */
export function projectScheduleItemBlocks(input: ProjectScheduleItemBlocksInput): ScheduleItemBlock[] {
    assertValidDate(input.rangeStart, "pet schedule projection range start");
    assertValidDate(input.rangeEnd, "pet schedule projection range end");
    const items = collectDurationItems(input.scheduleItems);
    const blocks: ScheduleItemBlock[] = [];
    if (items.size === 0) return blocks;

    const schedule = buildPetSchedule({
        now: input.now,
        scheduleItems: input.scheduleItems,
        activityRecords: input.activityRecords,
        naps: input.naps,
        busyIntervals: input.busyIntervals,
        startOfDay: input.startOfDay,
        endOfDay: input.endOfDay,
    });
    collectTodayBlocks(blocks, items, schedule, input);
    collectFutureBlocks(blocks, items, schedule, input);
    blocks.sort((left, right) => left.start.getTime() - right.start.getTime() || left.itemId.localeCompare(right.itemId));
    return blocks;
}
