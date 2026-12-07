import type { GoogleCalendarEvent } from "../data/GoogleCalendarDataAccess";
import { startOfWeek, weekStartKey } from "./calendarWeek";

/**
 * Surface-local cache of the Google Calendar busy time and event lists this
 * Surface has actually read. One localStorage item holds an entry per account
 * so a reload can show the last good data before (or without) a network read.
 *
 * It never enters sync, `Settings`, or the staging store. A write replaces the
 * entry with the same range (busy) or week (events) and prunes anything that
 * ended before the current week's Monday. Corrupt or unexpected stored data is
 * treated as empty, and storage failures are swallowed.
 */
export const CALENDAR_CACHE_KEY = "worktime:calendar-cache:v1";

export interface CachedBusyRange {
    start: string;
    end: string;
    intervals: { start: string; end: string }[];
    refreshedAt: string;
}

export interface CachedEventWeek {
    weekStartKey: string;
    events: GoogleCalendarEvent[];
    fetchedAt: string;
}

type CalendarCacheStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

interface OwnerCache {
    busy: CachedBusyRange[];
    events: CachedEventWeek[];
}

const RESERVED_OWNER_IDS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Bumped whenever an account's cache is dropped. A fetch that started under an
 * older epoch must not repopulate memory or storage, even when the store was
 * not the one that cleared it (sign-out clears storage directly).
 */
const ownerEpochs = new Map<string, number>();

/** The current cache epoch for one account; starts at 0 and changes on `clearCalendarCache`. */
export function calendarCacheEpoch(ownerId: string): number {
    return ownerEpochs.get(ownerId) ?? 0;
}

function defaultStorage(): CalendarCacheStorage | undefined {
    try {
        return typeof localStorage === "undefined" ? undefined : localStorage;
    } catch {
        return undefined;
    }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function isDateString(value: unknown): value is string {
    return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isWeekKey(value: unknown): value is string {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isValidOwnerId(ownerId: unknown): ownerId is string {
    return typeof ownerId === "string" && ownerId.length > 0 && !RESERVED_OWNER_IDS.has(ownerId);
}

function emptyOwner(): OwnerCache {
    return { busy: [], events: [] };
}

function parseInterval(value: unknown): { start: string; end: string } | null {
    if (!isPlainObject(value) || !isDateString(value.start) || !isDateString(value.end)) return null;
    return { start: value.start, end: value.end };
}

function parseBusyRange(value: unknown): CachedBusyRange | null {
    if (!isPlainObject(value)) return null;
    if (!isDateString(value.start) || !isDateString(value.end) || !isDateString(value.refreshedAt)) return null;
    if (!Array.isArray(value.intervals)) return null;
    return {
        start: value.start,
        end: value.end,
        intervals: value.intervals.map(parseInterval).filter((interval): interval is { start: string; end: string } => interval !== null),
        refreshedAt: value.refreshedAt,
    };
}

function parseEvent(value: unknown): GoogleCalendarEvent | null {
    if (!isPlainObject(value)) return null;
    if (typeof value.id !== "string" || typeof value.title !== "string") return null;
    if (!isDateString(value.start) || !isDateString(value.end) || typeof value.allDay !== "boolean") return null;
    return {
        id: value.id,
        title: value.title,
        start: value.start,
        end: value.end,
        allDay: value.allDay,
        ...(typeof value.connectionId === "string" ? { connectionId: value.connectionId } : {}),
        ...(typeof value.accountEmail === "string" || value.accountEmail === null ? { accountEmail: value.accountEmail } : {}),
        ...(typeof value.taskId === "string" ? { taskId: value.taskId } : {}),
    };
}

function parseEventWeek(value: unknown): CachedEventWeek | null {
    if (!isPlainObject(value)) return null;
    if (!isWeekKey(value.weekStartKey) || !isDateString(value.fetchedAt) || !Array.isArray(value.events)) return null;
    return {
        weekStartKey: value.weekStartKey,
        events: value.events.map(parseEvent).filter((event): event is GoogleCalendarEvent => event !== null),
        fetchedAt: value.fetchedAt,
    };
}

function parseList<T>(value: unknown, parse: (entry: unknown) => T | null): T[] {
    if (!Array.isArray(value)) return [];
    return value.map(parse).filter((entry): entry is T => entry !== null);
}

function readAll(storage: CalendarCacheStorage | undefined): Record<string, OwnerCache> {
    if (!storage) return {};
    let raw: string | null;
    try {
        raw = storage.getItem(CALENDAR_CACHE_KEY);
    } catch {
        return {};
    }
    if (raw === null) return {};

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return {};
    }
    if (!isPlainObject(parsed)) return {};

    const all: Record<string, OwnerCache> = Object.create(null) as Record<string, OwnerCache>;
    for (const [ownerId, value] of Object.entries(parsed)) {
        if (!isValidOwnerId(ownerId) || !isPlainObject(value)) continue;
        all[ownerId] = {
            busy: parseList(value.busy, parseBusyRange),
            events: parseList(value.events, parseEventWeek),
        };
    }
    return all;
}

function writeAll(storage: CalendarCacheStorage, all: Record<string, OwnerCache>): void {
    try {
        storage.setItem(CALENDAR_CACHE_KEY, JSON.stringify(Object.fromEntries(Object.entries(all))));
    } catch {
        // Quota or a blocked storage keeps the in-memory reads working.
    }
}

/** The cached busy ranges and event weeks for one account; empty when there is nothing readable. */
export function readCalendarCache(ownerId: string): { busy: CachedBusyRange[]; events: CachedEventWeek[] } {
    if (!isValidOwnerId(ownerId)) return emptyOwner();
    const all = readAll(defaultStorage());
    const entry = Object.prototype.hasOwnProperty.call(all, ownerId) ? all[ownerId] : undefined;
    return entry ? { busy: entry.busy, events: entry.events } : emptyOwner();
}

/** Prunes both of this owner's lists relative to the week containing `now`. */
function prune(entry: OwnerCache, now: Date): void {
    const monday = startOfWeek(now).getTime();
    const mondayKey = weekStartKey(now);
    entry.busy = entry.busy.filter((range) => Date.parse(range.end) >= monday);
    entry.events = entry.events.filter((week) => week.weekStartKey >= mondayKey);
}

function writeOwner(ownerId: string, update: (entry: OwnerCache, now: Date) => void, now: Date): void {
    const storage = defaultStorage();
    if (!storage || !isValidOwnerId(ownerId)) return;
    const all = readAll(storage);
    const entry = Object.prototype.hasOwnProperty.call(all, ownerId) ? all[ownerId] : emptyOwner();
    update(entry, now);
    prune(entry, now);
    all[ownerId] = entry;
    writeAll(storage, all);
}

/** Stores one busy range for an account, replacing a range with the same start and end. */
export function writeBusyRange(ownerId: string, range: CachedBusyRange, now: Date): void {
    writeOwner(ownerId, (entry) => {
        entry.busy = entry.busy.filter((value) => value.start !== range.start || value.end !== range.end);
        entry.busy.push(range);
    }, now);
}

/** Stores one event week for an account, replacing a week with the same start key. */
export function writeEventWeek(ownerId: string, week: CachedEventWeek, now: Date): void {
    writeOwner(ownerId, (entry) => {
        entry.events = entry.events.filter((value) => value.weekStartKey !== week.weekStartKey);
        entry.events.push(week);
    }, now);
}

/** Drops one account's cached busy time and events; other accounts keep theirs. */
export function clearCalendarCache(ownerId: string): void {
    ownerEpochs.set(ownerId, calendarCacheEpoch(ownerId) + 1);
    const storage = defaultStorage();
    if (!storage || !isValidOwnerId(ownerId)) return;
    const all = readAll(storage);
    if (!Object.prototype.hasOwnProperty.call(all, ownerId)) return;
    delete all[ownerId];
    writeAll(storage, all);
}
