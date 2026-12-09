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
import {
    clearCalendarCache,
    readCalendarCache,
    writeBusyRange,
    writeEventWeek,
} from "../lib/calendar/calendarCache";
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

    it("serves still-cached weeks after a Monday rollover and fetches only the uncovered tail", async () => {
        const rolloverNow = new Date(2026, 11, 7, 12, 0, 0, 0); // Monday 2026-12-07 12:00 local.
        vi.setSystemTime(rolloverNow);
        const cachedIntervals = [
            { start: new Date(2026, 11, 8, 9, 0).toISOString(), end: new Date(2026, 11, 8, 10, 0).toISOString() },
            { start: new Date(2026, 11, 15, 9, 0).toISOString(), end: new Date(2026, 11, 15, 10, 0).toISOString() },
            { start: new Date(2026, 11, 22, 9, 0).toISOString(), end: new Date(2026, 11, 22, 10, 0).toISOString() },
        ];
        writeBusyRange(OWNER, {
            start: new Date(2026, 10, 30).toISOString(),
            end: new Date(2026, 11, 28).toISOString(),
            intervals: cachedIntervals,
            refreshedAt: new Date(rolloverNow.getTime() - 20 * 60_000).toISOString(),
        }, rolloverNow);

        const failure = new GoogleCalendarIntegrationError("NETWORK_ERROR", "offline");
        const access = busyAccess();
        access.fetchBusyIntervals.mockRejectedValue(failure);
        const store = createRangeStore({ dataAccess: access, ownerId: OWNER });
        const requestStart = new Date(2026, 11, 7);
        const requestEnd = new Date(2027, 0, 4);

        const first = store.readBusy(requestStart, requestEnd);
        expect(first.data?.intervals).toEqual(cachedIntervals);
        expect(first.status).toBe("stale");

        await flush();
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);
        expect(access.fetchBusyIntervals).toHaveBeenCalledWith({
            timeMin: new Date(2026, 11, 28).toISOString(),
            timeMax: new Date(2027, 0, 4).toISOString(),
        });

        const after = store.peekBusy(requestStart, requestEnd);
        expect(after.data?.intervals).toEqual(cachedIntervals);
        expect(after.status).toBe("stale");
        expect(after.error).toBe(failure);
    });

    it("scrolls a partially overlapping forced read onto only its uncovered tail", async () => {
        const at = (hours: number, minutes = 0) => new Date(2026, 11, 8, hours, minutes);
        const firstPending = deferred<GoogleCalendarBusyResult>();
        const secondPending = deferred<GoogleCalendarBusyResult>();
        const access = busyAccess();
        access.fetchBusyIntervals
            .mockReturnValueOnce(firstPending.promise)
            .mockReturnValueOnce(secondPending.promise);
        const store = createRangeStore({ dataAccess: access });

        const first = store.forceBusy(at(8), at(12));
        const second = store.forceBusy(at(10), at(14));
        await flush();
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(2);
        expect(access.fetchBusyIntervals).toHaveBeenNthCalledWith(2, {
            timeMin: at(12).toISOString(),
            timeMax: at(14).toISOString(),
        });

        const overlap = { start: at(9).toISOString(), end: at(11).toISOString() };
        const tail = { start: at(12, 30).toISOString(), end: at(13).toISOString() };
        firstPending.resolve(busyResult([overlap]));
        secondPending.resolve(busyResult([tail]));
        const [wide, narrow] = await Promise.all([first, second]);
        expect(wide.data?.intervals).toEqual([overlap]);
        expect(narrow.data?.intervals).toEqual([
            { start: at(10).toISOString(), end: at(11).toISOString() },
            tail,
        ]);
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

    it("clips a forced read that joins a wider in-flight request", async () => {
        const at = (hours: number, minutes = 0) => new Date(2026, 11, 8, hours, minutes);
        const interval = { start: at(9).toISOString(), end: at(11).toISOString() };
        const pending = deferred<GoogleCalendarBusyResult>();
        const access = busyAccess();
        access.fetchBusyIntervals.mockReturnValue(pending.promise);
        const store = createRangeStore({ dataAccess: access });

        const wide = store.forceBusy(at(8), at(18));
        const narrow = store.forceBusy(at(10), at(10, 30));
        await flush();
        pending.resolve(busyResult([interval]));
        await wide;

        expect((await narrow).data?.intervals).toEqual([{ start: at(10).toISOString(), end: at(10, 30).toISOString() }]);
        expect(store.readBusy(at(10), at(10, 30)).data?.intervals).toEqual([interval]);
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);
    });

    it("lets a newer slice clear Busy time an older overlapping slice still holds", async () => {
        const at = (hours: number, minutes = 0) => new Date(2026, 11, 8, hours, minutes);
        const access = busyAccess();
        access.fetchBusyIntervals
            .mockResolvedValueOnce(busyResult([{ start: at(9).toISOString(), end: at(12).toISOString() }]))
            .mockResolvedValueOnce(busyResult([]));
        const store = createRangeStore({ dataAccess: access });

        await store.refreshBusy(at(8), at(12));
        vi.setSystemTime(NOW.getTime() + 60_000);
        await store.refreshBusy(at(10), at(14));

        const wide = store.peekBusy(at(8), at(14));
        expect(wide.data?.intervals).toEqual([{ start: at(9).toISOString(), end: at(10).toISOString() }]);
        expect(wide.status).toBe("fresh");
    });

    describe("overlapping slices that settle out of request order", () => {
        const at = (hours: number, minutes = 0) => new Date(2026, 11, 8, hours, minutes);
        const cleared = [{ start: at(9).toISOString(), end: at(10).toISOString() }];

        it("lets the newer request win over an older response that arrives later, also after a reload", async () => {
            const wide = deferred<GoogleCalendarBusyResult>();
            const access = busyAccess();
            access.fetchBusyIntervals
                .mockReturnValueOnce(wide.promise)
                .mockResolvedValueOnce(busyResult([]));
            const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

            const wideRead = store.refreshBusy(at(8), at(14));
            await flush();
            await store.refreshBusy(at(10), at(12));
            const later = new Date(NOW.getTime() + 60_000);
            vi.setSystemTime(later);
            wide.resolve({
                intervals: [{ start: at(9).toISOString(), end: at(12).toISOString() }],
                refreshedAt: later.toISOString(),
            });

            expect((await wideRead).data?.intervals).toEqual(cleared);
            const read = store.peekBusy(at(8), at(14));
            expect(read.data?.intervals).toEqual(cleared);
            expect(read.status).toBe("fresh");

            const reloaded = createRangeStore({ dataAccess: busyAccess(), ownerId: OWNER });
            expect(reloaded.peekBusy(at(8), at(14)).data?.intervals).toEqual(cleared);
        });

        it("orders reloaded slices by when they were stored, not by their server refresh time", () => {
            writeBusyRange(OWNER, {
                start: at(8).toISOString(),
                end: at(14).toISOString(),
                intervals: [{ start: at(9).toISOString(), end: at(12).toISOString() }],
                refreshedAt: NOW_ISO,
            }, NOW);
            writeBusyRange(OWNER, {
                start: at(10).toISOString(),
                end: at(12).toISOString(),
                intervals: [],
                refreshedAt: new Date(NOW.getTime() - 60_000).toISOString(),
            }, NOW);
            const store = createRangeStore({ dataAccess: busyAccess(), ownerId: OWNER });

            expect(store.peekBusy(at(8), at(14)).data?.intervals).toEqual(cleared);
        });

        it("keeps a newer request's cleared time after a reload when another store's older request writes later", async () => {
            const wide = deferred<GoogleCalendarBusyResult>();
            const olderAccess = busyAccess();
            olderAccess.fetchBusyIntervals.mockReturnValueOnce(wide.promise);
            const newerAccess = busyAccess();
            newerAccess.fetchBusyIntervals.mockResolvedValueOnce({
                intervals: [],
                refreshedAt: new Date(NOW.getTime() + 30_000).toISOString(),
            });
            const olderStore = createRangeStore({ dataAccess: olderAccess, ownerId: OWNER });
            const newerStore = createRangeStore({ dataAccess: newerAccess, ownerId: OWNER });

            const wideRead = olderStore.refreshBusy(at(8), at(14));
            await flush();
            vi.setSystemTime(NOW.getTime() + 30_000);
            await newerStore.refreshBusy(at(10), at(12));
            vi.setSystemTime(NOW.getTime() + 60_000);
            wide.resolve(busyResult([{ start: at(9).toISOString(), end: at(12).toISOString() }]));
            await wideRead;

            const reloaded = createRangeStore({ dataAccess: busyAccess(), ownerId: OWNER });
            const read = reloaded.peekBusy(at(8), at(14));
            expect(read.data?.intervals).toEqual(cleared);
            expect(read.status).toBe("fresh");
        });

        it("ranks a reloaded slice stored without a request time below one that has it", () => {
            writeBusyRange(OWNER, {
                start: at(10).toISOString(),
                end: at(12).toISOString(),
                intervals: [],
                refreshedAt: NOW_ISO,
                requestedAt: NOW_ISO,
            }, NOW);
            writeBusyRange(OWNER, {
                start: at(8).toISOString(),
                end: at(14).toISOString(),
                intervals: [{ start: at(9).toISOString(), end: at(12).toISOString() }],
                refreshedAt: NOW_ISO,
            }, NOW);
            const store = createRangeStore({ dataAccess: busyAccess(), ownerId: OWNER });

            const read = store.peekBusy(at(8), at(14));
            expect(read.data?.intervals).toEqual(cleared);
            expect(read.status).toBe("fresh");
        });

        it("composes a forced read that joins overlapping requests by request order, not response snapshots", async () => {
            const older = deferred<GoogleCalendarBusyResult>();
            const newer = deferred<GoogleCalendarBusyResult>();
            const access = busyAccess();
            access.fetchBusyIntervals
                .mockReturnValueOnce(older.promise)
                .mockReturnValueOnce(newer.promise);
            const store = createRangeStore({ dataAccess: access });

            const olderRead = store.forceBusy(at(8), at(12));
            const newerRead = store.refreshBusy(at(10), at(12));
            const joined = store.forceBusy(at(8), at(12));
            await flush();
            expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(2);

            older.resolve(busyResult([{ start: at(9).toISOString(), end: at(11).toISOString() }]));
            await olderRead;
            newer.resolve(busyResult([]));
            await newerRead;

            const read = await joined;
            expect(read.data?.intervals).toEqual(cleared);
            expect(read.status).toBe("fresh");
            expect(store.peekBusy(at(8), at(12)).data?.intervals).toEqual(cleared);
        });
    });

    describe("an automatic busy refresh", () => {
        const at = (hours: number, minutes = 0) => new Date(2026, 11, 8, hours, minutes);
        const staleAt = new Date(NOW.getTime() - 20 * 60_000).toISOString();
        const storeRange = (start: Date, end: Date, refreshedAt: string) => writeBusyRange(OWNER, {
            start: start.toISOString(),
            end: end.toISOString(),
            intervals: [],
            refreshedAt,
        }, NOW);

        it("fetches overlapping stale slices as one disjoint request", async () => {
            storeRange(at(8), at(12), staleAt);
            storeRange(at(10), at(14), staleAt);
            const access = busyAccess();
            access.fetchBusyIntervals.mockResolvedValue(busyResult([]));
            const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

            expect(store.readBusy(at(8), at(14)).status).toBe("stale");
            await flush();

            expect(access.fetchBusyIntervals.mock.calls.map(([range]) => range)).toEqual([
                { timeMin: at(8).toISOString(), timeMax: at(14).toISOString() },
            ]);
        });

        it("skips a stale slice that fresh slices fully shadow", async () => {
            storeRange(at(8), at(14), staleAt);
            storeRange(at(8), at(11), NOW_ISO);
            storeRange(at(11), at(14), NOW_ISO);
            const access = busyAccess();
            access.fetchBusyIntervals.mockResolvedValue(busyResult([]));
            const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

            expect(store.readBusy(at(8), at(14)).status).toBe("fresh");
            await flush();

            expect(access.fetchBusyIntervals).not.toHaveBeenCalled();
        });

        it("refreshes only the stale parts a fresh slice leaves visible", async () => {
            storeRange(at(8), at(14), staleAt);
            storeRange(at(10), at(12), NOW_ISO);
            const access = busyAccess();
            access.fetchBusyIntervals.mockResolvedValue(busyResult([]));
            const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

            store.readBusy(at(8), at(14));
            await flush();

            expect(access.fetchBusyIntervals.mock.calls.map(([range]) => range)).toEqual([
                { timeMin: at(8).toISOString(), timeMax: at(10).toISOString() },
                { timeMin: at(12).toISOString(), timeMax: at(14).toISOString() },
            ]);
        });

        it("does not retry a recently failed stale slice merged with an eligible neighbour", async () => {
            storeRange(at(8), at(10), staleAt);
            storeRange(at(10), at(12), staleAt);
            const failure = new GoogleCalendarIntegrationError("NETWORK_ERROR", "offline");
            const access = busyAccess();
            access.fetchBusyIntervals
                .mockRejectedValueOnce(failure)
                .mockResolvedValue(busyResult([]));
            const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

            await expect(store.refreshBusy(at(8), at(10))).rejects.toBe(failure);
            store.readBusy(at(8), at(12));
            await flush();

            expect(access.fetchBusyIntervals.mock.calls.map(([range]) => range)).toEqual([
                { timeMin: at(8).toISOString(), timeMax: at(10).toISOString() },
                { timeMin: at(10).toISOString(), timeMax: at(12).toISOString() },
            ]);
        });
    });

    describe("a failed wide busy request", () => {
        const at = (hours: number, minutes = 0) => new Date(2026, 11, 8, hours, minutes);
        const failure = new GoogleCalendarIntegrationError("NETWORK_ERROR", "offline");

        it("no longer reports its error once newer slice refreshes cover its range", async () => {
            const access = busyAccess();
            access.fetchBusyIntervals
                .mockRejectedValueOnce(failure)
                .mockResolvedValue(busyResult([]));
            const store = createRangeStore({ dataAccess: access });

            await expect(store.refreshBusy(at(8), at(14))).rejects.toBe(failure);
            await store.refreshBusy(at(8), at(11));
            await store.refreshBusy(at(11), at(14));

            const read = store.peekBusy(at(8), at(14));
            expect(read.error).toBeNull();
            expect(read.status).toBe("fresh");
        });

        it("does not apply its error over slices that started later and settled first", async () => {
            const wide = deferred<GoogleCalendarBusyResult>();
            const access = busyAccess();
            access.fetchBusyIntervals
                .mockReturnValueOnce(wide.promise)
                .mockResolvedValue(busyResult([]));
            const store = createRangeStore({ dataAccess: access });

            const wideRead = store.refreshBusy(at(8), at(14));
            await flush();
            await store.refreshBusy(at(8), at(11));
            await store.refreshBusy(at(11), at(14));
            wide.reject(failure);
            await expect(wideRead).rejects.toBe(failure);

            const read = store.peekBusy(at(8), at(14));
            expect(read.error).toBeNull();
            expect(read.status).toBe("fresh");
        });

        it("keeps its error only on the parts no newer refresh covers", async () => {
            const access = busyAccess();
            access.fetchBusyIntervals
                .mockRejectedValueOnce(failure)
                .mockResolvedValue(busyResult([]));
            const store = createRangeStore({ dataAccess: access });

            await expect(store.refreshBusy(at(8), at(14))).rejects.toBe(failure);
            await store.refreshBusy(at(8), at(11));

            expect(store.peekBusy(at(8), at(11)).error).toBeNull();
            expect(store.peekBusy(at(8), at(14)).error).toBe(failure);
        });
    });

    it("refreshes a stale cached range around a request already in flight", async () => {
        const at = (hours: number, minutes = 0) => new Date(2026, 11, 8, hours, minutes);
        writeBusyRange(OWNER, {
            start: at(8).toISOString(),
            end: at(14).toISOString(),
            intervals: [],
            refreshedAt: new Date(NOW.getTime() - 20 * 60_000).toISOString(),
        }, NOW);
        const pending = deferred<GoogleCalendarBusyResult>();
        const access = busyAccess();
        access.fetchBusyIntervals
            .mockReturnValueOnce(pending.promise)
            .mockResolvedValue(busyResult([]));
        const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

        const inFlight = store.forceBusy(at(10), at(12));
        await flush();
        expect(store.readBusy(at(8), at(14)).status).toBe("stale");
        await flush();

        expect(access.fetchBusyIntervals.mock.calls.map(([range]) => range)).toEqual([
            { timeMin: at(10).toISOString(), timeMax: at(12).toISOString() },
            { timeMin: at(8).toISOString(), timeMax: at(10).toISOString() },
            { timeMin: at(12).toISOString(), timeMax: at(14).toISOString() },
        ]);
        pending.resolve(busyResult([]));
        await inFlight;
    });

    describe("busy fetches that settle out of order", () => {
        const start = new Date(2026, 11, 10, 9, 0);
        const end = new Date(2026, 11, 10, 17, 0);
        const older = { start: new Date(2026, 11, 10, 10, 0).toISOString(), end: new Date(2026, 11, 10, 11, 0).toISOString() };
        const newer = { start: new Date(2026, 11, 10, 14, 0).toISOString(), end: new Date(2026, 11, 10, 15, 0).toISOString() };

        function slowThenFast() {
            const slow = deferred<GoogleCalendarBusyResult>();
            const access = busyAccess();
            access.fetchBusyIntervals
                .mockReturnValueOnce(slow.promise)
                .mockResolvedValue(busyResult([newer]));
            return { slow, store: createRangeStore({ dataAccess: access, ownerId: OWNER }) };
        }

        it("keeps the newer result when an older success arrives later", async () => {
            const { slow, store } = slowThenFast();
            const first = store.refreshBusy(start, end);
            await store.refreshBusy(start, end);
            slow.resolve(busyResult([older]));

            expect((await first).data?.intervals).toEqual([newer]);
            expect(store.peekBusy(start, end).data?.intervals).toEqual([newer]);
            expect(readCalendarCache(OWNER).busy.map((range) => range.intervals)).toEqual([[newer]]);
        });

        it("returns the winning slices' refresh time for a fully superseded read", async () => {
            const slow = deferred<GoogleCalendarBusyResult>();
            const newerRefreshedAt = new Date(NOW.getTime() + 30_000).toISOString();
            const access = busyAccess();
            access.fetchBusyIntervals
                .mockReturnValueOnce(slow.promise)
                .mockResolvedValueOnce({ intervals: [newer], refreshedAt: newerRefreshedAt });
            const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

            const first = store.refreshBusy(start, end);
            await store.refreshBusy(start, end);
            slow.resolve({ intervals: [older], refreshedAt: new Date(NOW.getTime() + 60_000).toISOString() });

            const read = await first;
            expect(read.data?.intervals).toEqual([newer]);
            expect(read.refreshedAt).toBe(newerRefreshedAt);
        });

        it("keeps an older success that a newer covering request's failure does not supersede", async () => {
            const at = (hours: number) => new Date(2026, 11, 10, hours, 0);
            const meeting = { start: at(11).toISOString(), end: at(12).toISOString() };
            writeBusyRange(OWNER, { start: at(8).toISOString(), end: at(10).toISOString(), intervals: [], refreshedAt: NOW_ISO }, NOW);
            const slow = deferred<GoogleCalendarBusyResult>();
            const failure = new GoogleCalendarIntegrationError("NETWORK_ERROR", "offline");
            const access = busyAccess();
            access.fetchBusyIntervals
                .mockReturnValueOnce(slow.promise)
                .mockRejectedValueOnce(failure);
            const store = createRangeStore({ dataAccess: access, ownerId: OWNER });

            const forced = store.forceBusy(at(8), at(12));
            await flush();
            await expect(store.refreshBusy(at(8), at(12))).rejects.toBe(failure);
            slow.resolve(busyResult([meeting]));

            const read = await forced;
            expect(read.data?.intervals).toEqual([meeting]);
            expect(read.status).toBe("fresh");
            expect(store.peekBusy(at(8), at(12)).data?.intervals).toEqual([meeting]);
            const reloaded = createRangeStore({ dataAccess: busyAccess(), ownerId: OWNER });
            expect(reloaded.peekBusy(at(8), at(12)).data?.intervals).toEqual([meeting]);
        });

        it("does not attach an older failure to the newer result", async () => {
            const { slow, store } = slowThenFast();
            const first = store.refreshBusy(start, end);
            await store.refreshBusy(start, end);
            const failure = new GoogleCalendarIntegrationError("NETWORK_ERROR", "offline");
            slow.reject(failure);
            await expect(first).rejects.toBe(failure);

            expect(store.peekBusy(start, end).error).toBeNull();
            expect(store.peekBusy(start, end).data?.intervals).toEqual([newer]);
        });

        it("drops an older narrow result once a newer covering range has settled", async () => {
            const { slow, store } = slowThenFast();
            const narrowEnd = new Date(2026, 11, 10, 12, 0);
            const first = store.refreshBusy(start, narrowEnd);
            await flush();
            await store.refreshBusy(start, end);
            slow.resolve(busyResult([older]));

            expect((await first).data?.intervals).toEqual([]);
            expect(store.peekBusy(start, narrowEnd).data?.intervals).toEqual([]);
            expect(readCalendarCache(OWNER).busy).toHaveLength(1);
        });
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

    it("refreshes only the added ranges and weeks when the request grows", async () => {
        const access = eventsAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult());
        access.fetchEvents.mockResolvedValue({ events: [], sources: [] });
        const store = createRangeStore({ dataAccess: access });
        const first = { start: new Date(2026, 11, 7), end: new Date(2027, 0, 4) };
        const second = { start: new Date(2027, 0, 4), end: new Date(2027, 1, 1) };
        function Harness({ busyRanges }: { busyRanges: { start: Date; end: Date }[] }) {
            useCalendarAutoRefresh({ busyRanges, eventWeekStartKeys: [WEEK_KEY] });
            return null;
        }

        const view = renderWithStore(store, <Harness busyRanges={[first]} />);
        await act(async () => { await flush(); });
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);

        view.rerender(
            <CalendarRangesContext.Provider value={store}><Harness busyRanges={[first, second]} /></CalendarRangesContext.Provider>,
        );
        await act(async () => { await flush(); });
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(2);
        expect(access.fetchBusyIntervals).toHaveBeenLastCalledWith({
            timeMin: second.start.toISOString(),
            timeMax: second.end.toISOString(),
        });
        expect(access.fetchEvents).toHaveBeenCalledTimes(1);

        await act(async () => { await vi.advanceTimersByTimeAsync(CALENDAR_STALE_MS); });
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(4);
        expect(access.fetchEvents).toHaveBeenCalledTimes(2);
    });
});
