import React from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
    GoogleCalendarBusyResult,
    GoogleCalendarDataAccess,
    GoogleCalendarEvent,
    GoogleCalendarEventList,
} from "../lib/data/GoogleCalendarDataAccess";
import { GoogleCalendarIntegrationError } from "../lib/data/GoogleCalendarDataAccess";
import { clearCalendarCache, readCalendarCache, writeEventWeek } from "../lib/calendar/calendarCache";
import {
    CALENDAR_STALE_MS,
    CalendarRangesContext,
    createRangeStore,
    useCalendarAutoRefresh,
    type RangeStore,
} from "./CalendarRangesContext";

const NOW = new Date(2026, 11, 9, 12, 0, 0, 0); // Wednesday 2026-12-09 12:00 local.
const NOW_ISO = NOW.toISOString();
const WEEK_KEY = "2026-12-07";
const OWNER = "range-owner";

const EVENT: GoogleCalendarEvent = {
    id: "event-1",
    title: "Standup",
    start: new Date(2026, 11, 7, 9, 0).toISOString(),
    end: new Date(2026, 11, 7, 9, 30).toISOString(),
    allDay: false,
};

function busyAccess() {
    return { fetchBusyIntervals: vi.fn<GoogleCalendarDataAccess["fetchBusyIntervals"]>() };
}

function eventsAccess() {
    return {
        fetchBusyIntervals: vi.fn<GoogleCalendarDataAccess["fetchBusyIntervals"]>(),
        fetchEvents: vi.fn<GoogleCalendarDataAccess["fetchEvents"]>(),
    };
}

function busyResult(intervals: { start: string; end: string }[] = []): GoogleCalendarBusyResult {
    return { intervals, refreshedAt: NOW_ISO };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

async function flush(turns = 3): Promise<void> {
    for (let index = 0; index < turns; index += 1) await vi.advanceTimersByTimeAsync(0);
}

describe("calendar range store", () => {
    beforeEach(() => {
        localStorage.clear();
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("serves a cached week and refreshes it in the background", async () => {
        const cachedEvent = { ...EVENT, title: "Cached standup" };
        writeEventWeek(OWNER, {
            weekStartKey: WEEK_KEY,
            events: [cachedEvent],
            fetchedAt: new Date(NOW.getTime() - 20 * 60_000).toISOString(),
        }, NOW);

        const freshEvent = { ...EVENT, title: "Fresh standup" };
        const access = eventsAccess();
        access.fetchEvents.mockResolvedValue({ events: [freshEvent], sources: [] });
        const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

        const first = store.readEvents(WEEK_KEY);
        expect(first.status).toBe("stale");
        expect(first.data?.events).toEqual([cachedEvent]);

        await flush();
        expect(access.fetchEvents).toHaveBeenCalledTimes(1);
        expect(access.fetchEvents).toHaveBeenCalledWith({ timeMin: expect.any(String), timeMax: expect.any(String) });

        const after = store.readEvents(WEEK_KEY);
        expect(after.status).toBe("fresh");
        expect(after.data?.events).toEqual([freshEvent]);
        expect(readCalendarCache(OWNER).events[0].events).toEqual([freshEvent]);
    });

    it("keeps a cached week and reports the error when a forced week read fails", async () => {
        const cachedEvent = { ...EVENT, title: "Cached planning" };
        writeEventWeek(OWNER, {
            weekStartKey: WEEK_KEY,
            events: [cachedEvent],
            fetchedAt: new Date(NOW.getTime() - 20 * 60_000).toISOString(),
        }, NOW);

        const failure = new GoogleCalendarIntegrationError("NETWORK_ERROR", "offline");
        const access = eventsAccess();
        access.fetchEvents.mockRejectedValue(failure);
        const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

        await expect(store.forceEvents(WEEK_KEY)).rejects.toBe(failure);

        const read = store.readEvents(WEEK_KEY);
        expect(read.data?.events).toEqual([cachedEvent]);
        expect(read.error).toBe(failure);
    });

    it("merges a background read contained in an in-flight range", async () => {
        const wideStart = new Date(2026, 11, 7, 8, 0);
        const wideEnd = new Date(2026, 11, 7, 18, 0);
        const narrowStart = new Date(2026, 11, 7, 10, 0);
        const narrowEnd = new Date(2026, 11, 7, 11, 0);
        const interval = { start: narrowStart.toISOString(), end: narrowEnd.toISOString() };

        const pending = deferred<GoogleCalendarBusyResult>();
        const access = busyAccess();
        access.fetchBusyIntervals.mockReturnValue(pending.promise);
        const store = createRangeStore({ dataAccess: access });

        const flight = store.forceBusy(wideStart, wideEnd);
        await flush();
        const early = store.readBusy(narrowStart, narrowEnd);
        expect(early.status).toBe("missing");
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);

        pending.resolve(busyResult([interval]));
        await flight;

        const after = store.readBusy(narrowStart, narrowEnd);
        expect(after.status).toBe("fresh");
        expect(after.data?.intervals).toEqual([interval]);
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);
    });

    it("lets a forced read join a covering in-flight request", async () => {
        const wideStart = new Date(2026, 11, 8, 8, 0);
        const wideEnd = new Date(2026, 11, 8, 18, 0);
        const narrowStart = new Date(2026, 11, 8, 10, 0);
        const narrowEnd = new Date(2026, 11, 8, 11, 0);
        const interval = { start: narrowStart.toISOString(), end: narrowEnd.toISOString() };

        const pending = deferred<GoogleCalendarBusyResult>();
        const access = busyAccess();
        access.fetchBusyIntervals.mockReturnValue(pending.promise);
        const store = createRangeStore({ dataAccess: access });

        const wideRead = store.forceBusy(wideStart, wideEnd);
        const narrowRead = store.forceBusy(narrowStart, narrowEnd);
        await flush();
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);

        pending.resolve(busyResult([interval]));
        const [wide, narrow] = await Promise.all([wideRead, narrowRead]);
        expect(wide.status).toBe("fresh");
        expect(narrow.status).toBe("fresh");
        expect(narrow.data?.intervals).toEqual([interval]);
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);
    });

    it("starts one fetch for two concurrent forced identical reads", async () => {
        const start = new Date(2026, 11, 10, 9, 0);
        const end = new Date(2026, 11, 10, 11, 0);
        const pending = deferred<GoogleCalendarBusyResult>();
        const access = busyAccess();
        access.fetchBusyIntervals.mockReturnValue(pending.promise);
        const store = createRangeStore({ dataAccess: access });

        const first = store.forceBusy(start, end);
        const second = store.forceBusy(start, end);
        await flush();
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);

        pending.resolve(busyResult([{ start: start.toISOString(), end: end.toISOString() }]));
        const reads = await Promise.all([first, second]);
        expect(reads.map((read) => read.status)).toEqual(["fresh", "fresh"]);
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);
    });

    it("does not repopulate memory or storage when an events fetch settles after clear", async () => {
        const pending = deferred<GoogleCalendarEventList>();
        const access = eventsAccess();
        access.fetchEvents
            .mockReturnValueOnce(pending.promise)
            .mockResolvedValue({ events: [], sources: [] });
        const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

        const flight = store.forceEvents(WEEK_KEY);
        store.clear();
        pending.resolve({ events: [EVENT], sources: [] });
        await flight;

        const read = store.readEvents(WEEK_KEY);
        expect(read.status).toBe("missing");
        expect(read.data).toBeNull();
        expect(readCalendarCache(OWNER).events).toEqual([]);
    });

    it("does not write storage when a busy fetch settles after the owner cache is cleared", async () => {
        const start = new Date(2026, 11, 11, 9, 0);
        const end = new Date(2026, 11, 11, 11, 0);
        const pending = deferred<GoogleCalendarBusyResult>();
        const access = busyAccess();
        access.fetchBusyIntervals
            .mockReturnValueOnce(pending.promise)
            .mockResolvedValue(busyResult());
        const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

        const flight = store.forceBusy(start, end);
        // Sign-out clears storage directly, behind the provider's back.
        clearCalendarCache(OWNER);
        pending.resolve(busyResult([{ start: start.toISOString(), end: end.toISOString() }]));
        await flight;

        expect(readCalendarCache(OWNER).busy).toEqual([]);
        expect(store.peekBusy(start, end).status).toBe("missing");
    });
});

function AutoRefreshHarness({ start, end }: { start: Date; end: Date }) {
    useCalendarAutoRefresh({ busyRanges: [{ start, end }], eventWeekStartKeys: [WEEK_KEY] });
    return null;
}

function renderWithStore(store: RangeStore, children: React.ReactNode) {
    return render(<CalendarRangesContext.Provider value={store}>{children}</CalendarRangesContext.Provider>);
}

describe("useCalendarAutoRefresh", () => {
    beforeEach(() => {
        localStorage.clear();
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
        delete (document as unknown as { visibilityState?: string }).visibilityState;
    });

    it("refreshes on mount and again after the stale interval", async () => {
        const access = eventsAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult());
        access.fetchEvents.mockResolvedValue({ events: [], sources: [] });
        const store = createRangeStore({ dataAccess: access });
        const start = new Date(2026, 11, 7, 8, 0);
        const end = new Date(2026, 11, 7, 18, 0);

        renderWithStore(store, <AutoRefreshHarness start={start} end={end} />);
        await act(async () => { await flush(); });
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);
        expect(access.fetchEvents).toHaveBeenCalledTimes(1);

        await act(async () => { await vi.advanceTimersByTimeAsync(CALENDAR_STALE_MS); });
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(2);
        expect(access.fetchEvents).toHaveBeenCalledTimes(2);
    });

    it("skips the interval refresh while the document is hidden", async () => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        const access = eventsAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult());
        access.fetchEvents.mockResolvedValue({ events: [], sources: [] });
        const store = createRangeStore({ dataAccess: access });
        const start = new Date(2026, 11, 8, 8, 0);
        const end = new Date(2026, 11, 8, 18, 0);

        renderWithStore(store, <AutoRefreshHarness start={start} end={end} />);
        await act(async () => { await flush(); });
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);

        await act(async () => { await vi.advanceTimersByTimeAsync(CALENDAR_STALE_MS); });
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);
        expect(access.fetchEvents).toHaveBeenCalledTimes(1);
    });
});
