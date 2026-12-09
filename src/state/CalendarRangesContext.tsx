import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type {
    GoogleCalendarDataAccess,
    GoogleCalendarEvent,
    GoogleCalendarSource,
} from "../lib/data/GoogleCalendarDataAccess";
import { GoogleCalendarIntegrationError } from "../lib/data/GoogleCalendarDataAccess";
import {
    calendarCacheEpoch,
    clearCalendarCache,
    compareBusyRequestOrder,
    readCalendarCache,
    writeBusyRange,
    writeEventWeek,
} from "../lib/calendar/calendarCache";
import { nextWeekStart, weekStartDate } from "../lib/calendar/calendarWeek";

/** The slice of the calendar data access the shared cached source needs. */
export type CalendarDataAccess = Pick<GoogleCalendarDataAccess, "fetchBusyIntervals">
    & Partial<Pick<GoogleCalendarDataAccess, "fetchEvents">>;

/** A cached range counts as fresh for this long after the fetch that produced it. */
export const CALENDAR_STALE_MS = 600_000;

export type CalendarReadStatus = "fresh" | "stale" | "missing";

export interface CalendarRead<T> {
    data: T | null;
    refreshedAt: string | null;
    status: CalendarReadStatus;
    error: unknown | null;
}

export interface CalendarBusyData {
    intervals: ReadonlyArray<{ start: string; end: string }>;
    /** Sources of the last fetch in this session; empty when served only from storage. */
    sources: GoogleCalendarSource[];
}

export interface CalendarEventsData {
    events: GoogleCalendarEvent[];
    sources: GoogleCalendarSource[];
}

export interface CalendarRangeSource {
    getBusy(rangeStart: Date, rangeEnd: Date): CalendarRead<CalendarBusyData>;
    getBusy(rangeStart: Date, rangeEnd: Date, options: { force: true }): Promise<CalendarRead<CalendarBusyData>>;
    getEvents(weekStartKey: string): CalendarRead<CalendarEventsData>;
    getEvents(weekStartKey: string, options: { force: true }): Promise<CalendarRead<CalendarEventsData>>;
    /** Clears this account's cached busy time and events (memory and storage). */
    clear(): void;
}

const MISSING_BUSY_READ: CalendarRead<CalendarBusyData> = { data: null, refreshedAt: null, status: "missing", error: null };
const MISSING_EVENTS_READ: CalendarRead<CalendarEventsData> = { data: null, refreshedAt: null, status: "missing", error: null };

const noop = () => undefined;

const MISSING_SOURCE: CalendarRangeSource = {
    getBusy: ((_start: Date, _end: Date, options?: { force: true }) => options?.force
        ? Promise.resolve(MISSING_BUSY_READ)
        : MISSING_BUSY_READ) as CalendarRangeSource["getBusy"],
    getEvents: ((_weekStart: string, options?: { force: true }) => options?.force
        ? Promise.resolve(MISSING_EVENTS_READ)
        : MISSING_EVENTS_READ) as CalendarRangeSource["getEvents"],
    clear: noop,
};

interface BusyEntry {
    start: number;
    end: number;
    data: CalendarBusyData;
    /** Server `refreshedAt` of the successful fetch; null for an entry that only records a failure. */
    refreshedAt: string | null;
    /** Local time of the successful fetch, used for staleness. */
    fetchedAt: number;
    /** Set only on an entry that records a failure; such entries carry no data. */
    error: unknown | null;
    lastAttemptAt: number;
    /**
     * Request order of the fetch that produced this entry; higher is newer.
     * Positive for this session's fetches, numbered as each request starts.
     * Negative for entries loaded from storage, numbered by their stored
     * request time and then storage position (see `recordBusySuccess`), so
     * every loaded entry ranks below this session.
     */
    sequence: number;
    dataByRange: Map<string, CalendarBusyData>;
}

interface EventEntry {
    weekStartKey: string;
    data: CalendarEventsData | null;
    refreshedAt: string | null;
    fetchedAt: number;
    error: unknown | null;
    lastAttemptAt: number;
}

interface BusyFlight {
    start: number;
    end: number;
    promise: Promise<CalendarRead<CalendarBusyData>>;
}

export interface RangeStore {
    subscribe(listener: () => void): () => void;
    getVersion(): number;
    setDataAccess(access: CalendarDataAccess | undefined): void;
    readBusy(start: Date, end: Date): CalendarRead<CalendarBusyData>;
    peekBusy(start: Date, end: Date): CalendarRead<CalendarBusyData>;
    forceBusy(start: Date, end: Date): Promise<CalendarRead<CalendarBusyData>>;
    /** Always starts a new fetch; the today snapshot keeps its own request sequencing. */
    refreshBusy(start: Date, end: Date): Promise<CalendarRead<CalendarBusyData>>;
    readEvents(weekStartKey: string): CalendarRead<CalendarEventsData>;
    forceEvents(weekStartKey: string): Promise<CalendarRead<CalendarEventsData>>;
    clear(): void;
}

function validRange(start: Date, end: Date): boolean {
    return Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()) && end.getTime() > start.getTime();
}

function overlaps(intervals: ReadonlyArray<{ start: string; end: string }>, startMs: number, endMs: number): { start: string; end: string }[] {
    return intervals.filter((interval) => {
        const start = Date.parse(interval.start);
        const end = Date.parse(interval.end);
        if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
        return start < endMs && end > startMs;
    });
}

/** Intervals overlapping [startMs, endMs), cut down to that range. */
function clipped(intervals: ReadonlyArray<{ start: string; end: string }>, startMs: number, endMs: number): { start: string; end: string }[] {
    return overlaps(intervals, startMs, endMs).map((interval) => ({
        start: Date.parse(interval.start) < startMs ? new Date(startMs).toISOString() : interval.start,
        end: Date.parse(interval.end) > endMs ? new Date(endMs).toISOString() : interval.end,
    }));
}

/** The parts of an interval outside every `newer` range, keeping its own text where an edge is unchanged. */
function outsideNewer(
    interval: { start: string; end: string },
    newer: ReadonlyArray<{ start: number; end: number }>,
): { start: string; end: string }[] {
    if (newer.length === 0) return [interval];
    const start = Date.parse(interval.start);
    const end = Date.parse(interval.end);
    return subtractRanges([{ start, end }], newer).map((piece) => ({
        start: piece.start === start ? interval.start : new Date(piece.start).toISOString(),
        end: piece.end === end ? interval.end : new Date(piece.end).toISOString(),
    }));
}

/** The parts of `base` not covered by any of `remove`, in order. */
function subtractRanges(
    base: ReadonlyArray<{ start: number; end: number }>,
    remove: ReadonlyArray<{ start: number; end: number }>,
): { start: number; end: number }[] {
    let segments = base.map((segment) => ({ ...segment }));
    for (const range of remove) {
        const next: { start: number; end: number }[] = [];
        for (const segment of segments) {
            if (range.end <= segment.start || range.start >= segment.end) {
                next.push(segment);
                continue;
            }
            if (range.start > segment.start) next.push({ start: segment.start, end: range.start });
            if (range.end < segment.end) next.push({ start: range.end, end: segment.end });
        }
        segments = next;
    }
    return segments;
}

/** Disjoint ranges in start order, joining ranges that overlap or touch. */
function mergeRanges(ranges: ReadonlyArray<{ start: number; end: number }>): { start: number; end: number }[] {
    const merged: { start: number; end: number }[] = [];
    for (const range of ranges.slice().sort((left, right) => left.start - right.start)) {
        const last = merged[merged.length - 1];
        if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
        else merged.push({ ...range });
    }
    return merged;
}

function clipBusyRead(read: CalendarRead<CalendarBusyData>, startMs: number, endMs: number): CalendarRead<CalendarBusyData> {
    if (!read.data) return { ...read, status: "fresh" };
    return {
        data: { intervals: clipped(read.data.intervals, startMs, endMs), sources: read.data.sources },
        refreshedAt: read.refreshedAt,
        status: "fresh",
        error: null,
    };
}

function combineBusyReads(reads: ReadonlyArray<CalendarRead<CalendarBusyData>>): CalendarRead<CalendarBusyData> {
    const intervals: { start: string; end: string }[] = [];
    const seenIntervals = new Set<string>();
    const sources: GoogleCalendarSource[] = [];
    const seenSources = new Set<string>();
    let refreshedAt: string | null = null;
    for (const read of reads) {
        if (!read.data) return { data: null, refreshedAt, status: "missing", error: read.error };
        for (const interval of read.data.intervals) {
            const key = `${interval.start}|${interval.end}`;
            if (seenIntervals.has(key)) continue;
            seenIntervals.add(key);
            intervals.push(interval);
        }
        for (const source of read.data.sources) {
            if (seenSources.has(source.connectionId)) continue;
            seenSources.add(source.connectionId);
            sources.push(source);
        }
        if (read.refreshedAt !== null && (refreshedAt === null || Date.parse(read.refreshedAt) < Date.parse(refreshedAt))) {
            refreshedAt = read.refreshedAt;
        }
    }
    return { data: { intervals, sources }, refreshedAt, status: "fresh", error: null };
}

function isFresh(fetchedAt: number, now: number): boolean {
    return now - fetchedAt < CALENDAR_STALE_MS;
}

/** No connected Google Calendar means "all time free", never stale data to plan with. */
function isNotConfigured(error: unknown): boolean {
    return error instanceof GoogleCalendarIntegrationError && error.code === "GOOGLE_CALENDAR_NOT_CONFIGURED";
}

/**
 * One cached, Surface-local source of Google Calendar busy time and event
 * lists. A provider creates one store per owner id; without an owner id it
 * stays in memory so tests never touch storage.
 */
export function createRangeStore(options: { dataAccess?: CalendarDataAccess; ownerId?: string }): RangeStore {
    let access = options.dataAccess;
    const ownerId = options.ownerId;
    let version = 0;
    let generation = 0;
    const listeners = new Set<() => void>();
    const busyEntries: BusyEntry[] = [];
    const eventEntries = new Map<string, EventEntry>();
    const busyFlights: BusyFlight[] = [];
    let busySequence = 0;
    /** Start time of this store's latest busy request; kept rising so stored request times follow `sequence`. */
    let lastRequestedAt = 0;
    /** Settled busy fetches by range, used to drop results that arrive out of order. */
    let settledBusy: { start: number; end: number; sequence: number; succeeded: boolean }[] = [];
    const eventFlights = new Map<string, Promise<CalendarRead<CalendarEventsData>>>();

    const emit = () => {
        version += 1;
        for (const listener of listeners) listener();
    };

    // A sign-out clears storage behind the store's back. The epoch lets an
    // in-flight fetch notice that its owner's cache was dropped and refuse to
    // repopulate either memory or storage.
    const cacheUnchanged = (epoch: number): boolean => ownerId === undefined || calendarCacheEpoch(ownerId) === epoch;

    if (ownerId) {
        const cached = readCalendarCache(ownerId);
        // Another store sharing this account's cache may have written an older
        // request's range after a newer one, so stored request time ranks
        // first; ranges without one keep storage order below the rest. The
        // sort is stable, so equal request times keep storage order too.
        const ranked = cached.busy.slice().sort(compareBusyRequestOrder);
        ranked.forEach((range, index) => {
            const start = Date.parse(range.start);
            const end = Date.parse(range.end);
            if (!Number.isFinite(start) || !Number.isFinite(end)) return;
            const fetchedAt = Date.parse(range.refreshedAt);
            busyEntries.push({
                start,
                end,
                data: { intervals: range.intervals, sources: [] },
                refreshedAt: range.refreshedAt,
                fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : 0,
                error: null,
                lastAttemptAt: 0,
                sequence: index - ranked.length,
                dataByRange: new Map(),
            });
        });
        for (const week of cached.events) {
            const fetchedAt = Date.parse(week.fetchedAt);
            eventEntries.set(week.weekStartKey, {
                weekStartKey: week.weekStartKey,
                data: { events: week.events, sources: [] },
                refreshedAt: week.fetchedAt,
                fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : 0,
                error: null,
                lastAttemptAt: 0,
            });
        }
    }

    /**
     * Newest request first. Request order, not response arrival, decides which
     * slice wins where slices overlap: an older request that answers late must
     * not restore Busy time a newer request already cleared.
     */
    function newestFirst(entries: ReadonlyArray<BusyEntry>): BusyEntry[] {
        return entries.slice().sort((left, right) => right.sequence - left.sequence
            || (left.end - left.start) - (right.end - right.start));
    }

    /** The newest cached slice with data that covers the whole request. */
    function findBusyEntry(startMs: number, endMs: number): BusyEntry | undefined {
        return newestFirst(busyEntries.filter((entry) =>
            entry.refreshedAt !== null && entry.start <= startMs && entry.end >= endMs))[0];
    }

    function busyDataFor(entry: BusyEntry, startMs: number, endMs: number): CalendarBusyData {
        if (entry.start === startMs && entry.end === endMs) return entry.data;
        const key = `${startMs}:${endMs}`;
        const cached = entry.dataByRange.get(key);
        if (cached) return cached;
        const data: CalendarBusyData = { intervals: overlaps(entry.data.intervals, startMs, endMs), sources: entry.data.sources };
        entry.dataByRange.set(key, data);
        return data;
    }

    /** Cached entries with data that overlap the request. */
    function dataBusyEntries(startMs: number, endMs: number): BusyEntry[] {
        return busyEntries.filter((entry) =>
            entry.refreshedAt !== null && entry.start < endMs && entry.end > startMs);
    }

    /** The most recent error recorded for a failed slice overlapping the request. */
    function failureEntryError(startMs: number, endMs: number): unknown {
        let latest: BusyEntry | undefined;
        for (const entry of busyEntries) {
            if (entry.refreshedAt !== null || entry.error === null) continue;
            if (entry.start >= endMs || entry.end <= startMs) continue;
            if (!latest || entry.lastAttemptAt > latest.lastAttemptAt) latest = entry;
        }
        return latest?.error ?? null;
    }

    /**
     * Reads every cached slice overlapping the request, newest first, and
     * combines the parts each slice newly covers. Where a newer slice covers
     * time, an older slice's Busy time is cut away there, so a refresh that
     * cleared a meeting wins. A range covered only in pieces is still usable;
     * the gaps stay uncovered for the caller to fetch.
     */
    function readBusyFromCache(startMs: number, endMs: number): CalendarRead<CalendarBusyData> {
        const candidates = newestFirst(dataBusyEntries(startMs, endMs));
        if (candidates.length === 0) {
            return { data: null, refreshedAt: null, status: "missing", error: failureEntryError(startMs, endMs) };
        }

        const now = Date.now();
        const covered: { start: number; end: number }[] = [];
        const intervals: { start: string; end: string }[] = [];
        const seenIntervals = new Set<string>();
        const sources: GoogleCalendarSource[] = [];
        const seenSources = new Set<string>();
        let refreshedAt: string | null = null;
        let allFresh = true;
        const newer: { start: number; end: number }[] = [];
        for (const entry of candidates) {
            const contribution = subtractRanges(
                [{ start: Math.max(entry.start, startMs), end: Math.min(entry.end, endMs) }],
                covered,
            );
            const entryRange = { start: entry.start, end: entry.end };
            if (contribution.length === 0) {
                newer.push(entryRange);
                continue;
            }
            covered.push(...contribution);
            for (const interval of overlaps(entry.data.intervals, startMs, endMs)) {
                for (const piece of outsideNewer(interval, newer)) {
                    const pieceStart = Date.parse(piece.start);
                    const pieceEnd = Date.parse(piece.end);
                    if (!contribution.some((segment) => pieceStart < segment.end && pieceEnd > segment.start)) continue;
                    const key = `${piece.start}|${piece.end}`;
                    if (seenIntervals.has(key)) continue;
                    if (intervals.some((kept) => Date.parse(kept.start) <= pieceStart && Date.parse(kept.end) >= pieceEnd)) continue;
                    seenIntervals.add(key);
                    intervals.push(piece);
                }
            }
            newer.push(entryRange);
            for (const source of entry.data.sources) {
                if (seenSources.has(source.connectionId)) continue;
                seenSources.add(source.connectionId);
                sources.push(source);
            }
            if (entry.refreshedAt !== null
                && (refreshedAt === null || Date.parse(entry.refreshedAt) < Date.parse(refreshedAt))) {
                refreshedAt = entry.refreshedAt;
            }
            if (!isFresh(entry.fetchedAt, now)) allFresh = false;
        }

        const uncovered = subtractRanges([{ start: startMs, end: endMs }], covered);
        const error = failureEntryError(startMs, endMs);
        // A partly cached range keeps its cached data and reports stale, not
        // missing: something is cached, but the range is not fully known yet.
        const status: CalendarReadStatus = isNotConfigured(error)
            ? "missing"
            : uncovered.length > 0 || !allFresh
                ? "stale"
                : "fresh";
        return { data: { intervals, sources }, refreshedAt, status, error };
    }

    /**
     * Records a successful response only over the parts no newer request's
     * success already covers, and returns those parts with their Busy time.
     *
     * Each stored range carries its request's start time (`requestedAt`),
     * which a reload ranks first, so a late write from another store's older
     * request cannot outrank this store's newer one. Within this store,
     * cutting a late, older response down to the parts newer successes leave
     * open also means two stored ranges overlap only when the later-written
     * one came from the newer request, so storage position (the fallback for
     * equal or missing request times) agrees with request order too.
     */
    function recordBusySuccess(
        startMs: number,
        endMs: number,
        intervals: { start: string; end: string }[],
        sources: GoogleCalendarSource[],
        refreshedAt: string,
        fetchedAt: number,
        sequence: number,
    ): { start: number; end: number; intervals: { start: string; end: string }[] }[] {
        const newerSuccesses = busyEntries
            .filter((entry) => entry.refreshedAt !== null && entry.sequence > sequence)
            .map((entry) => ({ start: entry.start, end: entry.end }));
        const pieces = subtractRanges([{ start: startMs, end: endMs }], newerSuccesses);
        const whole = pieces.length === 1 && pieces[0].start === startMs && pieces[0].end === endMs;
        const recorded = pieces.map((piece) => ({
            ...piece,
            // A cut piece holds only the Busy time inside it, so it never claims
            // time a newer slice answers for.
            intervals: whole ? intervals : clipped(intervals, piece.start, piece.end),
        }));
        for (const piece of recorded) {
            const index = busyEntries.findIndex((entry) =>
                entry.refreshedAt !== null && entry.start === piece.start && entry.end === piece.end);
            const entry: BusyEntry = {
                start: piece.start,
                end: piece.end,
                data: { intervals: piece.intervals, sources },
                refreshedAt,
                fetchedAt,
                error: null,
                lastAttemptAt: 0,
                sequence,
                dataByRange: new Map(),
            };
            if (index >= 0) busyEntries[index] = entry;
            else busyEntries.push(entry);
        }
        // This refresh supersedes the failures of requests that started before it.
        trimFailures({ start: startMs, end: endMs }, (failure) => failure.sequence < sequence);
        return recorded;
    }

    /** Cuts `range` out of the failure entries `matches` selects, dropping any left empty. */
    function trimFailures(range: { start: number; end: number }, matches: (failure: BusyEntry) => boolean): void {
        for (let index = busyEntries.length - 1; index >= 0; index -= 1) {
            const failure = busyEntries[index];
            if (failure.refreshedAt !== null || !matches(failure)) continue;
            if (failure.start >= range.end || failure.end <= range.start) continue;
            const pieces = subtractRanges([failure], [range]).map((piece) => ({
                ...failure,
                start: piece.start,
                end: piece.end,
                dataByRange: new Map<string, CalendarBusyData>(),
            }));
            busyEntries.splice(index, 1, ...pieces);
        }
    }

    /**
     * Records a failed request only over the parts no newer successful refresh
     * covers, so a later slice refresh is never reported as failed.
     */
    function recordBusyFailure(startMs: number, endMs: number, error: unknown, sequence: number): void {
        const attemptedAt = Date.now();
        const newerSuccesses = busyEntries
            .filter((entry) => entry.refreshedAt !== null && entry.sequence > sequence)
            .map((entry) => ({ start: entry.start, end: entry.end }));
        for (const piece of subtractRanges([{ start: startMs, end: endMs }], newerSuccesses)) {
            trimFailures(piece, () => true);
            busyEntries.push({
                start: piece.start,
                end: piece.end,
                data: { intervals: [], sources: [] },
                refreshedAt: null,
                fetchedAt: 0,
                error,
                lastAttemptAt: attemptedAt,
                sequence,
                dataByRange: new Map(),
            });
        }
    }

    /** Ranges whose request failed in the last `CALENDAR_STALE_MS`; a background read waits before retrying them. */
    function recentFailures(now: number): { start: number; end: number }[] {
        return busyEntries
            .filter((entry) => entry.refreshedAt === null
                && entry.lastAttemptAt > 0
                && now - entry.lastAttemptAt < CALENDAR_STALE_MS)
            .map((entry) => ({ start: entry.start, end: entry.end }));
    }

    /**
     * Records that a busy fetch settled. False when a newer fetch covering the
     * same range settled first and outranks this result, so it must not touch
     * the cache: a newer success outranks anything older, a newer failure only
     * an older failure. An older success still answers for the time a newer
     * request failed to read.
     */
    function claimBusySettle(startMs: number, endMs: number, sequence: number, succeeded: boolean): boolean {
        const outranks = (newer: { succeeded: boolean }, older: { succeeded: boolean }) => newer.succeeded || !older.succeeded;
        const superseded = settledBusy.some((settled) =>
            settled.sequence > sequence && settled.start <= startMs && settled.end >= endMs
            && outranks(settled, { succeeded }));
        if (superseded) return false;
        settledBusy = settledBusy.filter((settled) =>
            settled.sequence > sequence || settled.start < startMs || settled.end > endMs
            || !outranks({ succeeded }, settled));
        settledBusy.push({ start: startMs, end: endMs, sequence, succeeded });
        return true;
    }

    async function runBusyFetch(
        startMs: number,
        endMs: number,
        flightGeneration: number,
        flightEpoch: number,
        sequence: number,
        requestedAt: string,
    ): Promise<CalendarRead<CalendarBusyData>> {
        const current = () => flightGeneration === generation && cacheUnchanged(flightEpoch);
        const mayRecord = (succeeded: boolean) => current() && claimBusySettle(startMs, endMs, sequence, succeeded);
        const currentAccess = access;
        if (!currentAccess) {
            const error = new GoogleCalendarIntegrationError("GOOGLE_CALENDAR_NOT_CONFIGURED", "Google Calendar is not connected.");
            if (mayRecord(false)) {
                recordBusyFailure(startMs, endMs, error, sequence);
                emit();
            }
            throw error;
        }
        try {
            const result = await currentAccess.fetchBusyIntervals({
                timeMin: new Date(startMs).toISOString(),
                timeMax: new Date(endMs).toISOString(),
            });
            const fetchedAt = Date.now();
            const sources = result.sources ?? [];
            const fallback: CalendarRead<CalendarBusyData> = {
                data: { intervals: result.intervals, sources },
                refreshedAt: result.refreshedAt,
                status: "fresh",
                error: null,
            };
            /** What every later read gets for this range, with the refresh time of the slices it comes from. */
            const winning = (): CalendarRead<CalendarBusyData> => {
                const cached = readBusyFromCache(startMs, endMs);
                return cached.data
                    ? { data: cached.data, refreshedAt: cached.refreshedAt ?? result.refreshedAt, status: "fresh", error: null }
                    : fallback;
            };
            if (mayRecord(true)) {
                const recorded = recordBusySuccess(startMs, endMs, result.intervals, sources, result.refreshedAt, fetchedAt, sequence);
                if (ownerId) {
                    for (const piece of recorded) {
                        writeBusyRange(ownerId, {
                            start: new Date(piece.start).toISOString(),
                            end: new Date(piece.end).toISOString(),
                            intervals: piece.intervals.map((interval) => ({ start: interval.start, end: interval.end })),
                            refreshedAt: result.refreshedAt,
                            requestedAt,
                        }, new Date(fetchedAt));
                    }
                }
                emit();
                // When newer slices answered for part of the range, the caller
                // gets their Busy time there, as every later read will.
                const entry = findBusyEntry(startMs, endMs);
                if (entry?.sequence === sequence) return { ...fallback, data: busyDataFor(entry, startMs, endMs) };
                return winning();
            }
            // A newer successful request covering this range settled first, so
            // its slices win: the caller gets what every later read will, with
            // their refresh time, not this response's own Busy time. After a
            // clear there is no cache to answer from, so the response stands
            // on its own.
            return current() ? winning() : fallback;
        } catch (error) {
            if (mayRecord(false)) {
                recordBusyFailure(startMs, endMs, error, sequence);
                emit();
            }
            throw error;
        }
    }

    function beginBusyFlight(startMs: number, endMs: number): Promise<CalendarRead<CalendarBusyData>> {
        const flightGeneration = generation;
        const flightEpoch = ownerId ? calendarCacheEpoch(ownerId) : 0;
        const sequence = ++busySequence;
        lastRequestedAt = Math.max(Date.now(), lastRequestedAt);
        const requestedAt = new Date(lastRequestedAt).toISOString();
        let resolve!: (read: CalendarRead<CalendarBusyData>) => void;
        let reject!: (reason: unknown) => void;
        const promise = new Promise<CalendarRead<CalendarBusyData>>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        const flight: BusyFlight = { start: startMs, end: endMs, promise };
        busyFlights.push(flight);
        const settle = (read: CalendarRead<CalendarBusyData>) => {
            const index = busyFlights.indexOf(flight);
            if (index >= 0) busyFlights.splice(index, 1);
            resolve(read);
        };
        const fail = (error: unknown) => {
            const index = busyFlights.indexOf(flight);
            if (index >= 0) busyFlights.splice(index, 1);
            reject(error);
        };
        Promise.resolve().then(() => runBusyFetch(startMs, endMs, flightGeneration, flightEpoch, sequence, requestedAt).then(settle, fail));
        return promise;
    }

    /**
     * Refreshes in the background what a read needs: the uncovered parts when
     * there are any, otherwise the parts a stale slice still answers for. Time
     * a newer slice shadows never triggers a fetch for the older slice. The
     * wanted parts are merged into disjoint segments, and each is fetched
     * around the requests in flight at the moment it starts, so one refresh
     * never starts overlapping requests.
     */
    function queueBusyRefresh(startMs: number, endMs: number): void {
        const now = Date.now();
        const covered: { start: number; end: number }[] = [];
        const stale: { start: number; end: number }[] = [];
        for (const entry of newestFirst(dataBusyEntries(startMs, endMs))) {
            const contribution = subtractRanges(
                [{ start: Math.max(entry.start, startMs), end: Math.min(entry.end, endMs) }],
                covered,
            );
            covered.push(...contribution);
            if (!isFresh(entry.fetchedAt, now)) stale.push(...contribution);
        }
        const uncovered = subtractRanges([{ start: startMs, end: endMs }], covered);
        // The retry cooldown applies before merging, so a recently failed part
        // never rides along with an eligible neighbour it touches.
        const eligible = subtractRanges(uncovered.length > 0 ? uncovered : stale, recentFailures(now));
        for (const segment of mergeRanges(eligible)) {
            const flights = busyFlights.map((flight) => ({ start: flight.start, end: flight.end }));
            for (const piece of subtractRanges([segment], flights)) {
                void beginBusyFlight(piece.start, piece.end).catch(() => undefined);
            }
        }
    }

    function readBusy(start: Date, end: Date): CalendarRead<CalendarBusyData> {
        if (!validRange(start, end)) return MISSING_BUSY_READ;
        const startMs = start.getTime();
        const endMs = end.getTime();
        const read = readBusyFromCache(startMs, endMs);
        queueBusyRefresh(startMs, endMs);
        return read;
    }

    function peekBusy(start: Date, end: Date): CalendarRead<CalendarBusyData> {
        if (!validRange(start, end)) return MISSING_BUSY_READ;
        return readBusyFromCache(start.getTime(), end.getTime());
    }

    function forceBusy(start: Date, end: Date): Promise<CalendarRead<CalendarBusyData>> {
        if (!validRange(start, end)) return Promise.reject(new Error("Invalid calendar range."));
        const startMs = start.getTime();
        const endMs = end.getTime();
        // Join every overlapping in-flight read for its part of the request and
        // fetch only the parts no in-flight request covers, so overlap never
        // duplicates a network call.
        const overlapping = busyFlights.filter((flight) => flight.start < endMs && flight.end > startMs);
        if (overlapping.length === 0) return beginBusyFlight(startMs, endMs);

        const reads: Promise<CalendarRead<CalendarBusyData>>[] = overlapping.map((flight) =>
            flight.promise.then((read) => clipBusyRead(
                read,
                Math.max(startMs, flight.start),
                Math.min(endMs, flight.end),
            )));
        const remaining = subtractRanges(
            [{ start: startMs, end: endMs }],
            overlapping.map((flight) => ({ start: flight.start, end: flight.end })),
        );
        for (const segment of remaining) {
            reads.push(beginBusyFlight(segment.start, segment.end));
        }
        const joinedGeneration = generation;
        const joinedEpoch = ownerId ? calendarCacheEpoch(ownerId) : 0;
        // Each response is a snapshot from when it settled; combining them
        // could restore Busy time a newer joined request cleared. Once all
        // settle, the cache holds the slices that won by request order, so
        // the read comes from there whenever the cache covers the range.
        return Promise.all(reads).then((settled) => {
            const snapshot = combineBusyReads(settled);
            if (joinedGeneration !== generation || !cacheUnchanged(joinedEpoch)) return snapshot;
            const gaps = subtractRanges(
                [{ start: startMs, end: endMs }],
                dataBusyEntries(startMs, endMs).map((entry) => ({ start: entry.start, end: entry.end })),
            );
            if (gaps.length > 0) return snapshot;
            const cached = readBusyFromCache(startMs, endMs);
            if (!cached.data) return snapshot;
            // Clipped like the joined snapshots, since the joined requests may be
            // wider, and in time order like them rather than slice order.
            const intervals = cached.data.intervals.slice()
                .sort((left, right) => Date.parse(left.start) - Date.parse(right.start));
            return clipBusyRead(
                { ...cached, data: { ...cached.data, intervals }, refreshedAt: cached.refreshedAt ?? snapshot.refreshedAt },
                startMs,
                endMs,
            );
        });
    }

    function refreshBusy(start: Date, end: Date): Promise<CalendarRead<CalendarBusyData>> {
        if (!validRange(start, end)) return Promise.reject(new Error("Invalid calendar range."));
        return beginBusyFlight(start.getTime(), end.getTime());
    }

    function readEvents(weekStartKey: string): CalendarRead<CalendarEventsData> {
        const entry = eventEntries.get(weekStartKey);
        if (!entry || !entry.data || entry.refreshedAt === null) {
            queueEventsRefresh(weekStartKey, entry);
            return { data: null, refreshedAt: null, status: "missing", error: entry?.error ?? null };
        }
        if (isNotConfigured(entry.error)) {
            return { data: entry.data, refreshedAt: entry.refreshedAt, status: "missing", error: entry.error };
        }
        const now = Date.now();
        const status = isFresh(entry.fetchedAt, now) ? "fresh" : "stale";
        if (status !== "fresh") queueEventsRefresh(weekStartKey, entry);
        return { data: entry.data, refreshedAt: entry.refreshedAt, status, error: entry.error };
    }

    function queueEventsRefresh(key: string, entry: EventEntry | undefined): void {
        if (eventFlights.has(key)) return;
        const now = Date.now();
        if (entry) {
            if (entry.data !== null && entry.refreshedAt !== null && isFresh(entry.fetchedAt, now) && entry.error === null) return;
            if (entry.lastAttemptAt > 0 && now - entry.lastAttemptAt < CALENDAR_STALE_MS) return;
        }
        void beginEventsFlight(key, false).catch(() => undefined);
    }

    function recordEventFailure(key: string, error: unknown): void {
        const attemptedAt = Date.now();
        const existing = eventEntries.get(key);
        if (existing) {
            existing.error = error;
            existing.lastAttemptAt = attemptedAt;
            return;
        }
        eventEntries.set(key, {
            weekStartKey: key,
            data: null,
            refreshedAt: null,
            fetchedAt: 0,
            error,
            lastAttemptAt: attemptedAt,
        });
    }

    async function runEventsFetch(
        key: string,
        flightGeneration: number,
        flightEpoch: number,
    ): Promise<CalendarRead<CalendarEventsData>> {
        const currentAccess = access;
        if (!currentAccess?.fetchEvents) {
            const error = new Error("Google Calendar events are unavailable.");
            if (flightGeneration === generation && cacheUnchanged(flightEpoch)) {
                recordEventFailure(key, error);
                emit();
            }
            throw error;
        }
        try {
            const start = weekStartDate(key);
            const end = nextWeekStart(key);
            const result = await currentAccess.fetchEvents({ timeMin: start.toISOString(), timeMax: end.toISOString() });
            const fetchedAt = Date.now();
            const refreshedAt = new Date(fetchedAt).toISOString();
            const data: CalendarEventsData = { events: result.events, sources: result.sources };
            if (flightGeneration === generation && cacheUnchanged(flightEpoch)) {
                eventEntries.set(key, { weekStartKey: key, data, refreshedAt, fetchedAt, error: null, lastAttemptAt: 0 });
                if (ownerId) {
                    writeEventWeek(ownerId, { weekStartKey: key, events: result.events, fetchedAt: refreshedAt }, new Date(fetchedAt));
                }
                emit();
            }
            return { data, refreshedAt, status: "fresh", error: null };
        } catch (error) {
            if (flightGeneration === generation && cacheUnchanged(flightEpoch)) {
                recordEventFailure(key, error);
                emit();
            }
            throw error;
        }
    }

    function beginEventsFlight(key: string, join: boolean): Promise<CalendarRead<CalendarEventsData>> {
        if (join) {
            const existing = eventFlights.get(key);
            if (existing) return existing;
        }
        const flightGeneration = generation;
        const flightEpoch = ownerId ? calendarCacheEpoch(ownerId) : 0;
        const promise = Promise.resolve().then(() => runEventsFetch(key, flightGeneration, flightEpoch));
        eventFlights.set(key, promise);
        const cleanup = () => {
            if (eventFlights.get(key) === promise) eventFlights.delete(key);
        };
        promise.then(cleanup, cleanup);
        return promise;
    }

    function forceEvents(key: string): Promise<CalendarRead<CalendarEventsData>> {
        return beginEventsFlight(key, true);
    }

    function clear(): void {
        generation += 1;
        busyEntries.length = 0;
        eventEntries.clear();
        busyFlights.length = 0;
        eventFlights.clear();
        if (ownerId) clearCalendarCache(ownerId);
        emit();
    }

    return {
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        getVersion: () => version,
        setDataAccess(next) { access = next; },
        readBusy,
        peekBusy,
        forceBusy,
        refreshBusy,
        readEvents,
        forceEvents,
        clear,
    };
}

export const CalendarRangesContext = createContext<RangeStore | undefined>(undefined);

const NOOP_SUBSCRIBE = () => () => undefined;
const ZERO_VERSION = () => 0;

/**
 * Range reads on top of the shared cached source. Inside `CalendarBusyProvider`
 * it uses that provider's store; outside one it falls back to an in-memory
 * source over `fallbackDataAccess`, and without either it returns empty reads.
 */
export function useCalendarRanges(fallbackDataAccess?: CalendarDataAccess): CalendarRangeSource {
    const providerStore = useContext(CalendarRangesContext);
    const fallbackStoreRef = useRef<RangeStore | null>(null);
    if (!providerStore && fallbackDataAccess && !fallbackStoreRef.current) {
        fallbackStoreRef.current = createRangeStore({ dataAccess: fallbackDataAccess });
    }
    const store = providerStore ?? fallbackStoreRef.current ?? null;
    if (!providerStore && store) store.setDataAccess(fallbackDataAccess);

    const subscribe = store ? store.subscribe : NOOP_SUBSCRIBE;
    const getVersion = store ? store.getVersion : ZERO_VERSION;
    const version = useSyncExternalStore(subscribe, getVersion, getVersion);

    return useMemo<CalendarRangeSource>(() => {
        if (!store) return MISSING_SOURCE;
        void version;
        return {
            getBusy: ((
                start: Date,
                end: Date,
                options?: { force: true },
            ) => options?.force ? store.forceBusy(start, end) : store.readBusy(start, end)) as CalendarRangeSource["getBusy"],
            getEvents: ((
                weekStart: string,
                options?: { force: true },
            ) => options?.force ? store.forceEvents(weekStart) : store.readEvents(weekStart)) as CalendarRangeSource["getEvents"],
            clear: () => store.clear(),
        };
    }, [store, version]);
}

/**
 * Refreshes the given busy ranges and event weeks on mount and every
 * `CALENDAR_STALE_MS` while the page is visible. When the request changes, only
 * the ranges and weeks it adds are refreshed. Failures stay on each read's
 * `error`; this hook never throws.
 */
export function useCalendarAutoRefresh(request: {
    busyRanges: ReadonlyArray<{ start: Date; end: Date }>;
    eventWeekStartKeys: ReadonlyArray<string>;
}): void {
    const ranges = useCalendarRanges();
    const rangesRef = useRef(ranges);
    rangesRef.current = ranges;
    const busyRangesRef = useRef(request.busyRanges);
    busyRangesRef.current = request.busyRanges;
    const weekKeysRef = useRef(request.eventWeekStartKeys);
    weekKeysRef.current = request.eventWeekStartKeys;
    const previousRef = useRef({ busy: new Set<string>(), weeks: new Set<string>() });
    const rangeKey = (range: { start: Date; end: Date }) => `${range.start.getTime()}:${range.end.getTime()}`;
    const requestKey = `${request.busyRanges.map(rangeKey).join("|")}#${request.eventWeekStartKeys.join("|")}`;

    const refresh = (busyRanges: ReadonlyArray<{ start: Date; end: Date }>, weekKeys: ReadonlyArray<string>) => {
        const source = rangesRef.current;
        for (const range of busyRanges) {
            void source.getBusy(range.start, range.end, { force: true }).catch(() => undefined);
        }
        for (const key of weekKeys) {
            void source.getEvents(key, { force: true }).catch(() => undefined);
        }
    };

    // On mount nothing was requested before, so this refreshes everything.
    useEffect(() => {
        const previous = previousRef.current;
        previousRef.current = {
            busy: new Set(busyRangesRef.current.map(rangeKey)),
            weeks: new Set(weekKeysRef.current),
        };
        refresh(
            busyRangesRef.current.filter((range) => !previous.busy.has(rangeKey(range))),
            weekKeysRef.current.filter((key) => !previous.weeks.has(key)),
        );
    }, [requestKey]);

    // A separate timer, so a changing request never postpones the full refresh.
    useEffect(() => {
        const id = setInterval(() => {
            if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
            refresh(busyRangesRef.current, weekKeysRef.current);
        }, CALENDAR_STALE_MS);
        return () => clearInterval(id);
    }, []);
}
