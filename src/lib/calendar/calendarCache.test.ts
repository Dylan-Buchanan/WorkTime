import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    CALENDAR_CACHE_KEY,
    calendarCacheEpoch,
    clearCalendarCache,
    readCalendarCache,
    writeBusyRange,
    writeEventWeek,
    type CachedBusyRange,
    type CachedEventWeek,
} from "./calendarCache";

const NOW = new Date(2026, 11, 9, 12, 0, 0, 0); // Wednesday 2026-12-09 12:00 local.
const NOW_ISO = NOW.toISOString();

function busyRange(start: Date, end: Date, refreshedAt = NOW_ISO): CachedBusyRange {
    return {
        start: start.toISOString(),
        end: end.toISOString(),
        intervals: [{ start: start.toISOString(), end: end.toISOString() }],
        refreshedAt,
    };
}

function eventWeek(weekStart: string): CachedEventWeek {
    return {
        weekStartKey: weekStart,
        events: [{ id: `event-${weekStart}`, title: "Standup", start: `${weekStart}T09:00:00.000Z`, end: `${weekStart}T09:30:00.000Z`, allDay: false }],
        fetchedAt: NOW_ISO,
    };
}

describe("calendarCache", () => {
    beforeEach(() => {
        localStorage.clear();
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("round-trips busy ranges and event weeks per account", () => {
        const range = busyRange(new Date(2026, 11, 7, 7, 0), new Date(2026, 11, 7, 22, 0));
        writeBusyRange("owner-a", range, NOW);
        writeEventWeek("owner-a", eventWeek("2026-12-07"), NOW);
        writeEventWeek("owner-b", eventWeek("2026-12-14"), NOW);

        const a = readCalendarCache("owner-a");
        expect(a.busy).toEqual([range]);
        expect(a.events).toEqual([eventWeek("2026-12-07")]);
        expect(readCalendarCache("owner-b").busy).toEqual([]);
        expect(readCalendarCache("owner-b").events).toEqual([eventWeek("2026-12-14")]);
    });

    it("replaces an entry with the same range or week instead of duplicating it", () => {
        const start = new Date(2026, 11, 7, 7, 0);
        const end = new Date(2026, 11, 7, 22, 0);
        writeBusyRange("owner", busyRange(start, end, NOW_ISO), NOW);
        const replacement = busyRange(start, end, "2026-12-09T11:00:00.000Z");
        replacement.intervals = [];
        writeBusyRange("owner", replacement, NOW);
        writeEventWeek("owner", eventWeek("2026-12-07"), NOW);
        writeEventWeek("owner", eventWeek("2026-12-07"), NOW);

        expect(readCalendarCache("owner").busy).toEqual([replacement]);
        expect(readCalendarCache("owner").events).toHaveLength(1);
    });

    it("keeps a busy range's request time and still loads ranges stored without one", () => {
        const start = new Date(2026, 11, 7, 7, 0);
        const end = new Date(2026, 11, 7, 22, 0);
        const old = busyRange(start, end);
        const ordered = { ...busyRange(new Date(2026, 11, 8, 7, 0), new Date(2026, 11, 8, 22, 0)), requestedAt: NOW_ISO };
        const invalid = { ...busyRange(new Date(2026, 11, 9, 7, 0), new Date(2026, 11, 9, 22, 0)), requestedAt: "not a time" };
        localStorage.setItem(CALENDAR_CACHE_KEY, JSON.stringify({ owner: { busy: [old, ordered, invalid], events: [] } }));

        const loaded = readCalendarCache("owner").busy;
        expect(loaded).toEqual([old, ordered, busyRange(new Date(2026, 11, 9, 7, 0), new Date(2026, 11, 9, 22, 0))]);
        expect(loaded[0]).not.toHaveProperty("requestedAt");
        expect(loaded[2]).not.toHaveProperty("requestedAt");
    });

    it("does not let an older request's write replace a newer request's range", () => {
        const start = new Date(2026, 11, 7, 7, 0);
        const end = new Date(2026, 11, 7, 22, 0);
        const newer = { ...busyRange(start, end), intervals: [], requestedAt: "2026-12-09T11:00:00.000Z" };
        writeBusyRange("owner", newer, NOW);
        writeBusyRange("owner", { ...busyRange(start, end), requestedAt: "2026-12-09T10:00:00.000Z" }, NOW);
        writeBusyRange("owner", busyRange(start, end), NOW);
        expect(readCalendarCache("owner").busy).toEqual([newer]);

        const newest = { ...busyRange(start, end), requestedAt: "2026-12-09T11:30:00.000Z" };
        writeBusyRange("owner", newest, NOW);
        expect(readCalendarCache("owner").busy).toEqual([newest]);
    });

    it("prunes busy ranges ending before the current week's Monday", () => {
        writeBusyRange("owner", busyRange(new Date(2026, 11, 5, 8, 0), new Date(2026, 11, 6, 23, 0)), NOW);
        writeBusyRange("owner", busyRange(new Date(2026, 11, 6, 23, 30), new Date(2026, 11, 7, 0, 30)), NOW);

        const ends = readCalendarCache("owner").busy.map((range) => range.end);
        expect(ends).toEqual([new Date(2026, 11, 7, 0, 30).toISOString()]);
    });

    it("prunes event weeks before the current week's Monday", () => {
        writeEventWeek("owner", eventWeek("2026-11-30"), NOW);
        writeEventWeek("owner", eventWeek("2026-12-07"), NOW);
        writeEventWeek("owner", eventWeek("2026-12-14"), NOW);

        expect(readCalendarCache("owner").events.map((week) => week.weekStartKey)).toEqual(["2026-12-07", "2026-12-14"]);
    });

    it("prunes past ranges on every write, including writes of the other list", () => {
        writeBusyRange("owner", busyRange(new Date(2026, 11, 5, 8, 0), new Date(2026, 11, 6, 9, 0)), NOW);
        writeEventWeek("owner", eventWeek("2026-11-30"), NOW);
        // Move the clock a week forward; the next write prunes the older data.
        const nextWeek = new Date(2026, 11, 16, 12, 0, 0, 0);
        writeBusyRange("owner", busyRange(new Date(2026, 11, 16, 8, 0), new Date(2026, 11, 16, 9, 0)), nextWeek);

        const cache = readCalendarCache("owner");
        expect(cache.busy).toHaveLength(1);
        expect(cache.events).toHaveLength(0);
    });

    it("keeps a pushed task id when it is a string", () => {
        const week = eventWeek("2026-12-07");
        week.events = [{ ...week.events[0], taskId: "task-42" }];
        writeEventWeek("owner", week, NOW);

        const events = readCalendarCache("owner").events[0].events;
        expect(events[0].taskId).toBe("task-42");
    });

    it("treats prototype-named owners as plain storage keys", () => {
        const range = busyRange(new Date(2026, 11, 7, 8, 0), new Date(2026, 11, 7, 9, 0));
        writeBusyRange("toString", range, NOW);

        expect(readCalendarCache("toString")).toEqual({ busy: [range], events: [] });
        expect(readCalendarCache("hasOwnProperty")).toEqual({ busy: [], events: [] });
        expect(readCalendarCache("__proto__")).toEqual({ busy: [], events: [] });

        clearCalendarCache("toString");
        expect(readCalendarCache("toString")).toEqual({ busy: [], events: [] });
    });

    it("changes the owner epoch when the cache is cleared", () => {
        const before = calendarCacheEpoch("epoch-owner");
        clearCalendarCache("epoch-owner");
        expect(calendarCacheEpoch("epoch-owner")).toBe(before + 1);
        expect(calendarCacheEpoch("other-epoch-owner")).toBe(0);
    });

    it("treats corrupt JSON as empty", () => {
        localStorage.setItem(CALENDAR_CACHE_KEY, "not json");

        expect(readCalendarCache("owner")).toEqual({ busy: [], events: [] });
    });

    it("treats unexpected stored shapes as empty", () => {
        localStorage.setItem(CALENDAR_CACHE_KEY, JSON.stringify({
            owner: { busy: "nope", events: [{ weekStartKey: 5, events: [] }] },
            other: [],
        }));

        expect(readCalendarCache("owner")).toEqual({ busy: [], events: [] });
        expect(readCalendarCache("other")).toEqual({ busy: [], events: [] });
    });

    it("clears one account without touching another", () => {
        writeBusyRange("a", busyRange(new Date(2026, 11, 7, 8, 0), new Date(2026, 11, 7, 9, 0)), NOW);
        writeBusyRange("b", busyRange(new Date(2026, 11, 7, 8, 0), new Date(2026, 11, 7, 9, 0)), NOW);

        clearCalendarCache("a");

        expect(readCalendarCache("a")).toEqual({ busy: [], events: [] });
        expect(readCalendarCache("b").busy).toHaveLength(1);
    });

    it("never throws when storage is unavailable", () => {
        const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
        const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
        try {
            expect(() => writeBusyRange("owner", busyRange(NOW, new Date(NOW.getTime() + 3_600_000)), NOW)).not.toThrow();
            expect(readCalendarCache("owner")).toEqual({ busy: [], events: [] });
            expect(() => clearCalendarCache("owner")).not.toThrow();
        } finally {
            getItem.mockRestore();
            setItem.mockRestore();
        }
    });
});
