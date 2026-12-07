import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type {
    GoogleCalendarDataAccess,
    GoogleCalendarEvent,
    GoogleCalendarSource,
} from "../lib/data/GoogleCalendarDataAccess";
import { GoogleCalendarIntegrationError, SupabaseGoogleCalendarDataAccess } from "../lib/data/GoogleCalendarDataAccess";
import { clearCalendarCache, readCalendarCache, writeBusyRange, writeEventWeek } from "../lib/calendar/calendarCache";
import { nextWeekStart, weekStartDate } from "../lib/calendar/calendarWeek";
import { resolvePetScheduleDay } from "../lib/pets/schedule";
import { useAppState } from "./AppStateContext";

export type CalendarBusyStatus = "loading" | "ok" | "empty" | "unavailable";

export interface CalendarBusySnapshot {
    /** Raw busy intervals (ISO strings) returned for [dayStart, dayEnd]; never persisted. */
    intervals: ReadonlyArray<{ start: string; end: string }>;
    /** refreshedAt of the last SUCCESSFUL fetch, or null if none yet. */
    refreshedAt: string | null;
    status: CalendarBusyStatus;
    /** Resolved schedule-day window of the request that produced `intervals`. */
    dayStart: Date;
    dayEnd: Date;
}

export interface CalendarBusyContextValue {
    snapshot: CalendarBusySnapshot;
    /** Manual refresh; the deck's refresh control calls this. Stable identity. */
    refresh(): void;
}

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

const ROLLOVER_CHECK_MS = 30_000;

const LOADING_SNAPSHOT: CalendarBusySnapshot = {
    intervals: [],
    refreshedAt: null,
    status: "loading",
    dayStart: new Date(0),
    dayEnd: new Date(0),
};

const DEFAULT_SNAPSHOT: CalendarBusySnapshot = {
    intervals: [],
    refreshedAt: null,
    status: "empty",
    dayStart: new Date(0),
    dayEnd: new Date(0),
};

const noop = () => undefined;
const DEFAULT_VALUE: CalendarBusyContextValue = { snapshot: DEFAULT_SNAPSHOT, refresh: noop };

const CalendarBusyContext = createContext<CalendarBusyContextValue | undefined>(undefined);

const MISSING_BUSY_READ: CalendarRead<CalendarBusyData> = { data: null, refreshedAt: null, status: "missing", error: null };
const MISSING_EVENTS_READ: CalendarRead<CalendarEventsData> = { data: null, refreshedAt: null, status: "missing", error: null };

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

interface RangeStore {
    subscribe(listener: () => void): () => void;
    getVersion(): number;
    setDataAccess(access: CalendarDataAccess | undefined): void;
    readBusy(start: Date, end: Date): CalendarRead<CalendarBusyData>;
    peekBusy(start: Date, end: Date): CalendarRead<CalendarBusyData>;
    forceBusy(start: Date, end: Date): Promise<CalendarRead<CalendarBusyData>>;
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
function createRangeStore(options: { dataAccess?: CalendarDataAccess; ownerId?: string }): RangeStore {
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

    async function runBusyFetch(startMs: number, endMs: number, flightGeneration: number): Promise<CalendarRead<CalendarBusyData>> {
        const currentAccess = access;
        if (!currentAccess) {
            const error = new GoogleCalendarIntegrationError("GOOGLE_CALENDAR_NOT_CONFIGURED", "Google Calendar is not connected.");
            if (flightGeneration === generation) {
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
            if (flightGeneration === generation) {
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
            if (flightGeneration === generation) {
                recordBusyFailure(startMs, endMs, error);
                emit();
            }
            throw error;
        }
    }

    function beginBusyFlight(startMs: number, endMs: number): Promise<CalendarRead<CalendarBusyData>> {
        const flightGeneration = generation;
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
        Promise.resolve().then(() => runBusyFetch(startMs, endMs, flightGeneration).then(settle, fail));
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

    async function runEventsFetch(key: string): Promise<CalendarRead<CalendarEventsData>> {
        const currentAccess = access;
        if (!currentAccess?.fetchEvents) {
            const error = new Error("Google Calendar events are unavailable.");
            recordEventFailure(key, error);
            emit();
            throw error;
        }
        try {
            const start = weekStartDate(key);
            const end = nextWeekStart(key);
            const result = await currentAccess.fetchEvents({ timeMin: start.toISOString(), timeMax: end.toISOString() });
            const fetchedAt = Date.now();
            const refreshedAt = new Date(fetchedAt).toISOString();
            const data: CalendarEventsData = { events: result.events, sources: result.sources };
            eventEntries.set(key, { weekStartKey: key, data, refreshedAt, fetchedAt, error: null, lastAttemptAt: 0 });
            if (ownerId) {
                writeEventWeek(ownerId, { weekStartKey: key, events: result.events, fetchedAt: refreshedAt }, new Date(fetchedAt));
            }
            emit();
            return { data, refreshedAt, status: "fresh", error: null };
        } catch (error) {
            recordEventFailure(key, error);
            emit();
            throw error;
        }
    }

    function beginEventsFlight(key: string, join: boolean): Promise<CalendarRead<CalendarEventsData>> {
        if (join) {
            const existing = eventFlights.get(key);
            if (existing) return existing;
        }
        const promise = Promise.resolve().then(() => runEventsFetch(key));
        eventFlights.set(key, promise);
        const cleanup = () => {
            if (eventFlights.get(key) === promise) eventFlights.delete(key);
        };
        promise.then(cleanup, cleanup);
        return promise;
    }

    function forceEvents(key: string): Promise<CalendarRead<CalendarEventsData>> {
        return beginEventsFlight(key, false);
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
        readEvents,
        forceEvents,
        clear,
    };
}

const CalendarRangesContext = createContext<RangeStore | undefined>(undefined);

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

/** No connection is silent; a connection with no selected calendars is silent too. */
function classifyResult(result: { sources?: GoogleCalendarSource[] }): CalendarBusyStatus {
    const sources = result.sources;
    if (!sources || sources.length === 0) return "ok";
    if (sources.every((source) => source.errorCode !== null)) return "unavailable";
    if (sources.every((source) => source.calendarCount === 0 && source.errorCode === null)) return "empty";
    return "ok";
}

const CalendarBusySnapshotProvider: React.FC<{
    children: React.ReactNode;
    dataAccess: CalendarDataAccess;
    ownerId?: string;
}> = ({ children, dataAccess, ownerId }) => {
    const app = useAppState();
    const ready = app.state !== null || app.error !== null;
    const [snapshot, setSnapshot] = useState<CalendarBusySnapshot>(LOADING_SNAPSHOT);
    const sequenceRef = useRef(0);
    const requestedWindowRef = useRef<{ dayStart: Date; dayEnd: Date } | null>(null);
    const lastEdgeKeyRef = useRef<string | null>(null);
    const mountedRef = useRef(true);
    const readyRef = useRef(ready);
    const settingsRef = useRef(app.state?.settings);
    const store = useMemo(() => createRangeStore({ dataAccess, ownerId }), [ownerId]);
    store.setDataAccess(dataAccess);
    readyRef.current = ready;
    settingsRef.current = app.state?.settings;

    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const applyResult = useCallback((
        result: { intervals: ReadonlyArray<{ start: string; end: string }>; refreshedAt: string; sources: GoogleCalendarSource[] },
        window: { dayStart: Date; dayEnd: Date },
    ) => {
        const status = classifyResult(result);
        setSnapshot((previous) => {
            if (status === "unavailable") return { ...previous, status };
            return {
                intervals: status === "empty" ? [] : result.intervals,
                refreshedAt: result.refreshedAt,
                status,
                dayStart: window.dayStart,
                dayEnd: window.dayEnd,
            };
        });
    }, []);

    const applyFailure = useCallback((error: unknown, window: { dayStart: Date; dayEnd: Date }) => {
        if (error instanceof GoogleCalendarIntegrationError && error.code === "GOOGLE_CALENDAR_NOT_CONFIGURED") {
            setSnapshot((previous) => previous.status === "empty" && previous.intervals.length === 0
                ? previous
                : { ...previous, intervals: [], status: "empty" });
            return;
        }
        // A failed read keeps the last good intervals, refreshedAt and window:
        // clearing on error would visibly un-shift the deck. A Surface with no
        // intervals for this window yet falls back to the cached range, which
        // is why a reload without network still shows today's busy time.
        const cached = store.peekBusy(window.dayStart, window.dayEnd);
        setSnapshot((previous) => {
            const sameWindow = previous.dayStart.getTime() === window.dayStart.getTime()
                && previous.dayEnd.getTime() === window.dayEnd.getTime();
            if ((previous.intervals.length === 0 || !sameWindow) && cached.data && cached.refreshedAt !== null) {
                return {
                    intervals: cached.data.intervals,
                    refreshedAt: cached.refreshedAt,
                    status: "unavailable",
                    dayStart: window.dayStart,
                    dayEnd: window.dayEnd,
                };
            }
            return previous.status === "unavailable" ? previous : { ...previous, status: "unavailable" };
        });
    }, [store]);

    const issueFetch = useCallback(() => {
        if (!readyRef.current) return;
        const window = resolvePetScheduleDay(
            new Date(),
            settingsRef.current?.start_of_day,
            settingsRef.current?.end_of_day,
        );
        const requestId = ++sequenceRef.current;
        requestedWindowRef.current = window;
        store.forceBusy(window.dayStart, window.dayEnd).then(
            (read) => {
                if (!mountedRef.current || requestId !== sequenceRef.current) return;
                if (!read.data || read.refreshedAt === null) {
                    applyFailure(read.error ?? new Error("Google Calendar returned no busy time."), window);
                    return;
                }
                applyResult({ intervals: read.data.intervals, refreshedAt: read.refreshedAt, sources: read.data.sources }, window);
            },
            (error: unknown) => {
                if (!mountedRef.current || requestId !== sequenceRef.current) return;
                applyFailure(error, window);
            },
        );
    }, [applyFailure, applyResult, store]);

    const edgeKey = `${app.state ? "state" : app.error ? "error" : "pending"}:${app.state?.settings.start_of_day ?? ""}:${app.state?.settings.end_of_day ?? ""}`;

    // Wait for settings (or their failure) before the one mount fetch, and treat
    // an edge change as a new request. The key also absorbs effect replays.
    useEffect(() => {
        if (!ready) return;
        if (lastEdgeKeyRef.current === edgeKey) return;
        lastEdgeKeyRef.current = edgeKey;
        issueFetch();
    }, [ready, edgeKey, issueFetch]);

    useEffect(() => {
        const onFocus = () => issueFetch();
        window.addEventListener("focus", onFocus);
        return () => window.removeEventListener("focus", onFocus);
    }, [issueFetch]);

    // Coarse rollover check: compare the resolved window only; never set state
    // from the check itself.
    useEffect(() => {
        if (!ready) return;
        const check = () => {
            const current = requestedWindowRef.current;
            if (!readyRef.current || !current) return;
            const next = resolvePetScheduleDay(
                new Date(),
                settingsRef.current?.start_of_day,
                settingsRef.current?.end_of_day,
            );
            if (next.dayStart.getTime() !== current.dayStart.getTime()
                || next.dayEnd.getTime() !== current.dayEnd.getTime()) {
                issueFetch();
            }
        };
        const id = setInterval(check, ROLLOVER_CHECK_MS);
        return () => clearInterval(id);
    }, [ready, issueFetch]);

    const refresh = useCallback(() => issueFetch(), [issueFetch]);
    const value = useMemo(() => ({ snapshot, refresh }), [snapshot, refresh]);

    return (
        <CalendarRangesContext.Provider value={store}>
            <CalendarBusyContext.Provider value={value}>{children}</CalendarBusyContext.Provider>
        </CalendarRangesContext.Provider>
    );
};

/**
 * The production path needs the signed-in session and the Supabase client.
 * Both live in modules that read the app environment at import time, and the
 * integration card (which only uses the range reads) must not pull them in.
 * Loading the session provider lazily keeps those imports off every other
 * consumer's module graph; App already loads both, so the chunk is warm.
 */
const LazySessionCalendarBusyProvider = React.lazy(async () => {
    try {
        const [{ useAuth }, { supabase }] = await Promise.all([
            import("../auth/AuthContext"),
            import("../lib/supabase"),
        ]);
        const SessionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
            const { session } = useAuth();
            const ownerId = session!.user.id;
            const dataAccess = useMemo(
                () => new SupabaseGoogleCalendarDataAccess(supabase, ownerId),
                [ownerId],
            );
            return <CalendarBusySnapshotProvider dataAccess={dataAccess} ownerId={ownerId}>{children}</CalendarBusySnapshotProvider>;
        };
        return { default: SessionProvider };
    } catch {
        // Without a configured Supabase client there is no session to read;
        // render the children with the documented empty calendar defaults.
        return { default: ({ children }: { children: React.ReactNode }) => <>{children}</> };
    }
});

/**
 * The production path needs the authenticated session; tests can supply their
 * own access without mounting AuthProvider. Without `ownerId` the cache stays
 * in memory and never touches localStorage.
 */
export const CalendarBusyProvider: React.FC<{
    children: React.ReactNode;
    /** Test seam. When omitted, the provider builds its own SupabaseGoogleCalendarDataAccess(supabase, session.user.id) via useAuth, memoised on the user id, exactly like ProjectManagerRoute. */
    dataAccess?: CalendarDataAccess;
    ownerId?: string;
}> = ({ children, dataAccess, ownerId }) => {
    if (dataAccess) {
        return <CalendarBusySnapshotProvider dataAccess={dataAccess} ownerId={ownerId}>{children}</CalendarBusySnapshotProvider>;
    }
    return (
        <React.Suspense fallback={null}>
            <LazySessionCalendarBusyProvider>{children}</LazySessionCalendarBusyProvider>
        </React.Suspense>
    );
};

/** Outside a provider returns a module-level constant: status "empty", intervals [], refreshedAt null, dayStart = dayEnd = new Date(0), refresh = no-op. Never throws. */
export function useCalendarBusy(): CalendarBusyContextValue {
    return useContext(CalendarBusyContext) ?? DEFAULT_VALUE;
}
