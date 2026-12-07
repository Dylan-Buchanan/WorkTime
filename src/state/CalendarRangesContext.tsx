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
    error: unknown | null;
    lastAttemptAt: number;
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
        for (const range of cached.busy) {
            const start = Date.parse(range.start);
            const end = Date.parse(range.end);
            if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
            const fetchedAt = Date.parse(range.refreshedAt);
            busyEntries.push({
                start,
                end,
                data: { intervals: range.intervals, sources: [] },
                refreshedAt: range.refreshedAt,
                fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : 0,
                error: null,
                lastAttemptAt: 0,
                dataByRange: new Map(),
            });
        }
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

    function findBusyEntry(startMs: number, endMs: number): BusyEntry | undefined {
        let best: BusyEntry | undefined;
        for (const entry of busyEntries) {
            if (entry.start > startMs || entry.end < endMs) continue;
            if (!best || entry.fetchedAt > best.fetchedAt || (entry.fetchedAt === best.fetchedAt && entry.end - entry.start < best.end - best.start)) {
                best = entry;
            }
        }
        return best;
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

    function readBusyEntry(entry: BusyEntry, startMs: number, endMs: number): CalendarRead<CalendarBusyData> {
        if (entry.refreshedAt === null) {
            return { data: null, refreshedAt: null, status: "missing", error: entry.error };
        }
        if (isNotConfigured(entry.error)) {
            return { data: busyDataFor(entry, startMs, endMs), refreshedAt: entry.refreshedAt, status: "missing", error: entry.error };
        }
        return {
            data: busyDataFor(entry, startMs, endMs),
            refreshedAt: entry.refreshedAt,
            status: isFresh(entry.fetchedAt, Date.now()) ? "fresh" : "stale",
            error: entry.error,
        };
    }

    function recordBusySuccess(
        startMs: number,
        endMs: number,
        intervals: { start: string; end: string }[],
        sources: GoogleCalendarSource[],
        refreshedAt: string,
        fetchedAt: number,
    ): void {
        const index = busyEntries.findIndex((entry) => entry.start === startMs && entry.end === endMs);
        const entry: BusyEntry = {
            start: startMs,
            end: endMs,
            data: { intervals, sources },
            refreshedAt,
            fetchedAt,
            error: null,
            lastAttemptAt: 0,
            dataByRange: new Map(),
        };
        if (index >= 0) busyEntries[index] = entry;
        else busyEntries.push(entry);
    }

    function recordBusyFailure(startMs: number, endMs: number, error: unknown): void {
        const attemptedAt = Date.now();
        const existing = findBusyEntry(startMs, endMs);
        if (existing) {
            existing.error = error;
            existing.lastAttemptAt = attemptedAt;
            return;
        }
        busyEntries.push({
            start: startMs,
            end: endMs,
            data: { intervals: [], sources: [] },
            refreshedAt: null,
            fetchedAt: 0,
            error,
            lastAttemptAt: attemptedAt,
            dataByRange: new Map(),
        });
    }

    async function runBusyFetch(
        startMs: number,
        endMs: number,
        flightGeneration: number,
        flightEpoch: number,
    ): Promise<CalendarRead<CalendarBusyData>> {
        const currentAccess = access;
        if (!currentAccess) {
            const error = new GoogleCalendarIntegrationError("GOOGLE_CALENDAR_NOT_CONFIGURED", "Google Calendar is not connected.");
            if (flightGeneration === generation && cacheUnchanged(flightEpoch)) {
                recordBusyFailure(startMs, endMs, error);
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
            if (flightGeneration === generation && cacheUnchanged(flightEpoch)) {
                recordBusySuccess(startMs, endMs, result.intervals, sources, result.refreshedAt, fetchedAt);
                if (ownerId) {
                    writeBusyRange(ownerId, {
                        start: new Date(startMs).toISOString(),
                        end: new Date(endMs).toISOString(),
                        intervals: result.intervals.map((interval) => ({ start: interval.start, end: interval.end })),
                        refreshedAt: result.refreshedAt,
                    }, new Date(fetchedAt));
                }
                emit();
                const entry = findBusyEntry(startMs, endMs);
                return {
                    data: entry ? busyDataFor(entry, startMs, endMs) : { intervals: result.intervals, sources },
                    refreshedAt: result.refreshedAt,
                    status: "fresh",
                    error: null,
                };
            }
            return { data: { intervals: result.intervals, sources }, refreshedAt: result.refreshedAt, status: "fresh", error: null };
        } catch (error) {
            if (flightGeneration === generation && cacheUnchanged(flightEpoch)) {
                recordBusyFailure(startMs, endMs, error);
                emit();
            }
            throw error;
        }
    }

    function beginBusyFlight(startMs: number, endMs: number): Promise<CalendarRead<CalendarBusyData>> {
        const flightGeneration = generation;
        const flightEpoch = ownerId ? calendarCacheEpoch(ownerId) : 0;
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
        Promise.resolve().then(() => runBusyFetch(startMs, endMs, flightGeneration, flightEpoch).then(settle, fail));
        return promise;
    }

    function queueBusyRefresh(startMs: number, endMs: number, entry: BusyEntry | undefined): void {
        // A request inside an in-flight range joins that fetch: the store emits
        // once it settles, and the cached read then covers this request.
        if (busyFlights.some((flight) => flight.start <= startMs && flight.end >= endMs)) return;
        const now = Date.now();
        if (entry) {
            if (entry.refreshedAt !== null && isFresh(entry.fetchedAt, now) && entry.error === null) return;
            if (entry.lastAttemptAt > 0 && now - entry.lastAttemptAt < CALENDAR_STALE_MS) return;
        }
        void beginBusyFlight(startMs, endMs).catch(() => undefined);
    }

    function readBusy(start: Date, end: Date): CalendarRead<CalendarBusyData> {
        if (!validRange(start, end)) return MISSING_BUSY_READ;
        const startMs = start.getTime();
        const endMs = end.getTime();
        const entry = findBusyEntry(startMs, endMs);
        const read = entry ? readBusyEntry(entry, startMs, endMs) : MISSING_BUSY_READ;
        queueBusyRefresh(startMs, endMs, entry);
        return read;
    }

    function peekBusy(start: Date, end: Date): CalendarRead<CalendarBusyData> {
        if (!validRange(start, end)) return MISSING_BUSY_READ;
        const startMs = start.getTime();
        const endMs = end.getTime();
        const entry = findBusyEntry(startMs, endMs);
        return entry ? readBusyEntry(entry, startMs, endMs) : MISSING_BUSY_READ;
    }

    function forceBusy(start: Date, end: Date): Promise<CalendarRead<CalendarBusyData>> {
        if (!validRange(start, end)) return Promise.reject(new Error("Invalid calendar range."));
        const startMs = start.getTime();
        const endMs = end.getTime();
        // A forced read whose range is contained in an in-flight request joins
        // it instead of starting another network call.
        const covering = busyFlights.find((flight) => flight.start <= startMs && flight.end >= endMs);
        if (covering) {
            return covering.promise.then((read) => read.data
                ? {
                    data: { intervals: overlaps(read.data.intervals, startMs, endMs), sources: read.data.sources },
                    refreshedAt: read.refreshedAt,
                    status: "fresh",
                    error: null,
                }
                : { ...read, status: "fresh" });
        }
        return beginBusyFlight(startMs, endMs);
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
 * Refreshes the given busy ranges and event weeks once on mount (and whenever
 * the request changes) and every `CALENDAR_STALE_MS` while the page is visible.
 * Failures stay on each read's `error`; this hook never throws.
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
    const requestKey = `${request.busyRanges.map((range) => `${range.start.getTime()}:${range.end.getTime()}`).join("|")}#${request.eventWeekStartKeys.join("|")}`;

    useEffect(() => {
        const refresh = () => {
            const source = rangesRef.current;
            for (const range of busyRangesRef.current) {
                void source.getBusy(range.start, range.end, { force: true }).catch(() => undefined);
            }
            for (const key of weekKeysRef.current) {
                void source.getEvents(key, { force: true }).catch(() => undefined);
            }
        };
        refresh();
        const id = setInterval(() => {
            if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
            refresh();
        }, CALENDAR_STALE_MS);
        return () => clearInterval(id);
    }, [requestKey]);
}
