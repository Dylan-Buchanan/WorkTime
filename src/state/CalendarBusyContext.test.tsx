import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    GoogleCalendarIntegrationError,
    type GoogleCalendarBusyResult,
    type GoogleCalendarDataAccess,
} from "../lib/data/GoogleCalendarDataAccess";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import { readCalendarCache, writeBusyRange } from "../lib/calendar/calendarCache";
import { resolvePetScheduleDay } from "../lib/pets/schedule";
import { makeAppState } from "../test/mockTauri";
import { AppStateProvider } from "./AppStateContext";
import {
    CalendarBusyProvider,
    useCalendarBusy,
    useCalendarRanges,
    type CalendarBusyContextValue,
    type CalendarBusyData,
    type CalendarRead,
} from "./CalendarBusyContext";
import { DataProvider } from "./DataContext";
import { SyncProvider } from "./SyncContext";
import { TauriCloseProvider } from "./TauriCloseContext";

vi.mock("../lib/supabase", () => ({ supabase: {} }));

const OWNER = "owner-1";
const NOW = new Date(2026, 8, 17, 12, 0, 0, 0);
const REFRESHED_AT = new Date(NOW.getTime() + 60_000).toISOString();
const BUSY = { start: new Date(NOW.getTime() + 3_600_000).toISOString(), end: new Date(NOW.getTime() + 5_400_000).toISOString() };

type BusyAccess = Pick<GoogleCalendarDataAccess, "fetchBusyIntervals">;

function busyResult(overrides: Partial<GoogleCalendarBusyResult> = {}): GoogleCalendarBusyResult {
    return {
        intervals: [BUSY],
        refreshedAt: REFRESHED_AT,
        sources: [{ connectionId: "connection-1", accountEmail: null, calendarCount: 1, busyMinutes: 30, errorCode: null }],
        ...overrides,
    };
}

function createAccess() {
    return { fetchBusyIntervals: vi.fn<BusyAccess["fetchBusyIntervals"]>() };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

let captured: CalendarBusyContextValue | null = null;

function Probe() {
    const value = useCalendarBusy();
    captured = value;
    return <div data-testid="status">{value.snapshot.status}</div>;
}

function wrap(data: InMemoryDataAccess, access: BusyAccess) {
    return (
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId={OWNER}>
                    <AppStateProvider>
                        <CalendarBusyProvider dataAccess={access}><Probe /></CalendarBusyProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>
    );
}

function wrapWithOwner(data: InMemoryDataAccess, access: BusyAccess, ownerId: string) {
    return (
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId={OWNER}>
                    <AppStateProvider>
                        <CalendarBusyProvider dataAccess={access} ownerId={ownerId}><Probe /></CalendarBusyProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>
    );
}

function wrapRangeProbe(data: InMemoryDataAccess, access: BusyAccess, ownerId: string | undefined, children: React.ReactNode) {
    return (
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId={OWNER}>
                    <AppStateProvider>
                        <CalendarBusyProvider dataAccess={access} ownerId={ownerId}>{children}</CalendarBusyProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>
    );
}

async function advance(ms: number): Promise<void> {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function withSettings(startOfDay: string, endOfDay: string): Promise<InMemoryDataAccess> {
    const data = new InMemoryDataAccess(makeAppState());
    await data.updateSettings({ ...makeAppState().settings, start_of_day: startOfDay, end_of_day: endOfDay });
    return data;
}

describe("CalendarBusyProvider", () => {
    beforeEach(() => {
        localStorage.clear();
        captured = null;
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("fetches exactly once on mount for non-default day edges", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult());
        render(wrap(data, access));

        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1));
        const expected = resolvePetScheduleDay(new Date(), "07:00", "22:00");
        expect(access.fetchBusyIntervals).toHaveBeenCalledWith({
            timeMin: expected.dayStart.toISOString(),
            timeMax: expected.dayEnd.toISOString(),
        });
        expect(expected.dayStart.getHours()).toBe(7);
        expect(expected.dayEnd.getHours()).toBe(22);
    });

    it("uses the default day edge pair when stored hours end before they start and fetches once on mount", async () => {
        vi.setSystemTime(new Date(2026, 8, 17, 23, 0, 0, 0));
        const data = await withSettings("20:00", "08:00");
        const access = createAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult());
        render(wrap(data, access));

        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1));
        const expected = resolvePetScheduleDay(new Date(), "20:00", "08:00");
        expect(access.fetchBusyIntervals).toHaveBeenCalledWith({
            timeMin: expected.dayStart.toISOString(),
            timeMax: expected.dayEnd.toISOString(),
        });
        expect(expected.dayStart.getDate()).toBe(17);
        expect(expected.dayStart.getHours()).toBe(9);
        expect(expected.dayEnd.getDate()).toBe(17);
        expect(expected.dayEnd.getHours()).toBe(17);
    });

    it("does not fetch from the one-second app tick or re-renders", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult());
        render(wrap(data, access));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ok"));

        await advance(5_000);
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);
    });

    it("refetches once on window focus and once on manual refresh", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult());
        render(wrap(data, access));
        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1));

        await act(async () => { window.dispatchEvent(new Event("focus")); });
        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(2));

        await act(async () => { captured!.refresh(); });
        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(3));
    });

    it("refetches once with the new range when an app-settings edge changes", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult());
        render(wrap(data, access));
        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1));

        await act(async () => {
            await data.updateSettings({ ...makeAppState().settings, start_of_day: "07:00", end_of_day: "21:00" });
        });
        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(2));

        const expected = resolvePetScheduleDay(new Date(), "07:00", "21:00");
        expect(access.fetchBusyIntervals).toHaveBeenLastCalledWith({
            timeMin: expected.dayStart.toISOString(),
            timeMax: expected.dayEnd.toISOString(),
        });
        expect(expected.dayEnd.getHours()).toBe(21);
    });

    it("refetches exactly once across the schedule-day rollover", async () => {
        vi.setSystemTime(new Date(2026, 8, 17, 6, 30, 0, 0));
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult());
        render(wrap(data, access));
        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1));

        vi.setSystemTime(new Date(2026, 8, 17, 7, 0, 10, 0));
        await advance(60_000);
        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(2));

        const expected = resolvePetScheduleDay(new Date(), "07:00", "22:00");
        expect(access.fetchBusyIntervals).toHaveBeenLastCalledWith({
            timeMin: expected.dayStart.toISOString(),
            timeMax: expected.dayEnd.toISOString(),
        });

        await advance(60_000);
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(2);
    });

    it("keeps the last good intervals on failure and exposes unavailable with no reconnect action", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        access.fetchBusyIntervals
            .mockResolvedValueOnce(busyResult())
            .mockRejectedValueOnce(new GoogleCalendarIntegrationError("GOOGLE_TOKEN_INVALID", "token expired"));
        render(wrap(data, access));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ok"));
        expect(captured!.snapshot.intervals).toEqual([BUSY]);
        expect(captured!.snapshot.refreshedAt).toBe(REFRESHED_AT);

        await act(async () => { captured!.refresh(); });
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unavailable"));
        expect(captured!.snapshot.intervals).toEqual([BUSY]);
        expect(captured!.snapshot.refreshedAt).toBe(REFRESHED_AT);
        expect(screen.queryByRole("button")).toBeNull();
        expect(screen.queryByRole("link")).toBeNull();
    });

    it("reports empty when Google Calendar is not configured", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        access.fetchBusyIntervals.mockRejectedValue(new GoogleCalendarIntegrationError("GOOGLE_CALENDAR_NOT_CONFIGURED", "not connected"));
        render(wrap(data, access));

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("empty"));
        expect(captured!.snapshot.intervals).toEqual([]);
    });

    it("reports empty when every consulted source has no selected calendars", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult({
            intervals: [],
            sources: [{ connectionId: "connection-1", accountEmail: null, calendarCount: 0, busyMinutes: 0, errorCode: null }],
        }));
        render(wrap(data, access));

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("empty"));
        expect(captured!.snapshot.intervals).toEqual([]);
    });

    it("keeps a partial source failure as ok with the returned intervals", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult({
            sources: [
                { connectionId: "connection-1", accountEmail: null, calendarCount: 2, busyMinutes: 0, errorCode: "GOOGLE_TOKEN_INVALID" },
                { connectionId: "connection-2", accountEmail: null, calendarCount: 1, busyMinutes: 30, errorCode: null },
            ],
        }));
        render(wrap(data, access));

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ok"));
        expect(captured!.snapshot.intervals).toEqual([BUSY]);
    });

    it("applies only the newest request when a slow response settles after a newer one", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        const slow = deferred<GoogleCalendarBusyResult>();
        const fast = deferred<GoogleCalendarBusyResult>();
        access.fetchBusyIntervals.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
        render(wrap(data, access));
        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1));

        await act(async () => { captured!.refresh(); });
        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(2));

        const newer = busyResult({
            intervals: [{ start: "2026-09-17T14:00:00.000Z", end: "2026-09-17T14:30:00.000Z" }],
            refreshedAt: "2026-09-17T12:00:02.000Z",
        });
        await act(async () => { fast.resolve(newer); await fast.promise; });
        await waitFor(() => expect(captured!.snapshot.refreshedAt).toBe(newer.refreshedAt));

        await act(async () => {
            slow.resolve(busyResult({
                intervals: [{ start: "2026-09-17T09:00:00.000Z", end: "2026-09-17T09:30:00.000Z" }],
                refreshedAt: "2026-09-17T12:00:01.000Z",
            }));
            await slow.promise;
        });

        expect(captured!.snapshot.intervals).toEqual(newer.intervals);
        expect(captured!.snapshot.refreshedAt).toBe(newer.refreshedAt);
        expect(captured!.snapshot.status).toBe("ok");
    });

    it("ignores a stale rejection after a newer success", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        const slow = deferred<GoogleCalendarBusyResult>();
        const fast = deferred<GoogleCalendarBusyResult>();
        access.fetchBusyIntervals.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
        render(wrap(data, access));
        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1));

        await act(async () => { captured!.refresh(); });
        await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(2));

        const newer = busyResult({
            intervals: [{ start: "2026-09-17T15:00:00.000Z", end: "2026-09-17T15:30:00.000Z" }],
            refreshedAt: "2026-09-17T12:00:03.000Z",
        });
        await act(async () => { fast.resolve(newer); await fast.promise; });
        await waitFor(() => expect(captured!.snapshot.refreshedAt).toBe(newer.refreshedAt));

        await act(async () => {
            slow.reject(new GoogleCalendarIntegrationError("GOOGLE_TOKEN_INVALID", "stale failure"));
            await Promise.resolve();
        });

        expect(captured!.snapshot.status).toBe("ok");
        expect(captured!.snapshot.intervals).toEqual(newer.intervals);
        expect(captured!.snapshot.refreshedAt).toBe(newer.refreshedAt);
    });

    it("keeps snapshot and refresh identity stable across a parent re-render", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult());
        const view = render(wrap(data, access));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ok"));

        const firstSnapshot = captured!.snapshot;
        const firstRefresh = captured!.refresh;
        view.rerender(wrap(data, access));

        expect(captured!.snapshot).toBe(firstSnapshot);
        expect(captured!.refresh).toBe(firstRefresh);
        expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);
    });

    it("starts over for a new owner and never shows the previous owner's busy time", async () => {
        const data = await withSettings("07:00", "22:00");
        const accessA = createAccess();
        const pendingA = deferred<GoogleCalendarBusyResult>();
        accessA.fetchBusyIntervals.mockResolvedValueOnce(busyResult()).mockReturnValueOnce(pendingA.promise);
        const accessB = createAccess();
        const pendingB = deferred<GoogleCalendarBusyResult>();
        accessB.fetchBusyIntervals.mockReturnValue(pendingB.promise);
        const view = render(wrapWithOwner(data, accessA, "owner-a"));
        await waitFor(() => expect(captured!.snapshot.intervals).toEqual([BUSY]));
        await act(async () => { captured!.refresh(); });
        await waitFor(() => expect(accessA.fetchBusyIntervals).toHaveBeenCalledTimes(2));

        view.rerender(wrapWithOwner(data, accessB, "owner-b"));
        expect(captured!.snapshot.status).toBe("loading");
        expect(captured!.snapshot.intervals).toEqual([]);
        await waitFor(() => expect(accessB.fetchBusyIntervals).toHaveBeenCalledTimes(1));

        await act(async () => { pendingA.resolve(busyResult()); await pendingA.promise; });
        await advance(0);
        expect(captured!.snapshot.intervals).toEqual([]);

        const busyB = { start: "2026-09-17T14:00:00.000Z", end: "2026-09-17T14:30:00.000Z" };
        await act(async () => { pendingB.resolve(busyResult({ intervals: [busyB] })); await pendingB.promise; });
        await waitFor(() => expect(captured!.snapshot.intervals).toEqual([busyB]));
    });

    it("returns the documented default outside any provider without throwing", () => {
        render(<Probe />);

        expect(captured!.snapshot.status).toBe("empty");
        expect(captured!.snapshot.intervals).toEqual([]);
        expect(captured!.snapshot.refreshedAt).toBeNull();
        expect(captured!.snapshot.dayStart.getTime()).toBe(0);
        expect(captured!.snapshot.dayEnd.getTime()).toBe(0);
        expect(() => captured!.refresh()).not.toThrow();
    });
});

let capturedRangeRead: CalendarRead<CalendarBusyData> | null = null;
let forcedRangeRead: CalendarRead<CalendarBusyData> | null = null;
let forcedRangeError: unknown = null;

function RangeProbe({ start, end }: { start: Date; end: Date }) {
    const ranges = useCalendarRanges();
    capturedRangeRead = ranges.getBusy(start, end);
    return <div data-testid="range-status">{capturedRangeRead.status}</div>;
}

function ForcedProbe({ start, end }: { start: Date; end: Date }) {
    const ranges = useCalendarRanges();
    return <button type="button" onClick={() => {
        void ranges.getBusy(start, end, { force: true }).then(
            (read) => { forcedRangeRead = read; },
            (error: unknown) => { forcedRangeError = error; },
        );
    }}>force busy</button>;
}

function MergeProbe({ start, end }: { start: Date; end: Date }) {
    const ranges = useCalendarRanges();
    const done = React.useRef(false);
    React.useEffect(() => {
        if (done.current) return;
        done.current = true;
        void ranges.getBusy(start, end);
        void ranges.getBusy(start, end);
    }, [ranges, start, end]);
    return null;
}

function busyAccessForRange() {
    const access = createAccess();
    access.fetchBusyIntervals.mockImplementation(async ({ timeMin, timeMax }) => ({
        intervals: [{ start: timeMin, end: timeMax }],
        refreshedAt: new Date().toISOString(),
    }));
    return access;
}

describe("CalendarBusy range reads", () => {
    beforeEach(() => {
        localStorage.clear();
        capturedRangeRead = null;
        forcedRangeRead = null;
        forcedRangeError = null;
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("serves a cached range immediately and refreshes it in the background", async () => {
        const data = await withSettings("07:00", "22:00");
        const start = new Date(2026, 8, 24, 10, 0);
        const end = new Date(2026, 8, 24, 14, 0);
        const cachedInterval = { start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString() };
        const cachedRefreshedAt = new Date(NOW.getTime() - 20 * 60_000).toISOString();
        writeBusyRange(OWNER, {
            start: start.toISOString(),
            end: end.toISOString(),
            intervals: [cachedInterval],
            refreshedAt: cachedRefreshedAt,
        }, new Date(NOW));

        const access = busyAccessForRange();
        render(wrapRangeProbe(data, access, OWNER, <RangeProbe start={start} end={end} />));

        expect(capturedRangeRead!.status).toBe("stale");
        expect(capturedRangeRead!.refreshedAt).toBe(cachedRefreshedAt);
        expect(capturedRangeRead!.data!.intervals).toEqual([cachedInterval]);

        await waitFor(() => expect(capturedRangeRead!.status).toBe("fresh"));
        expect(capturedRangeRead!.data!.intervals).toEqual([{ start: start.toISOString(), end: end.toISOString() }]);
        expect(access.fetchBusyIntervals.mock.calls.filter(([input]) => input.timeMin === start.toISOString())).toHaveLength(1);
    });

    it("keeps cached data and reports the error when a background refresh fails", async () => {
        const data = await withSettings("07:00", "22:00");
        const start = new Date(2026, 8, 24, 16, 0);
        const end = new Date(2026, 8, 24, 18, 0);
        const cachedInterval = { start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString() };
        writeBusyRange(OWNER, {
            start: start.toISOString(),
            end: end.toISOString(),
            intervals: [cachedInterval],
            refreshedAt: new Date(NOW.getTime() - 20 * 60_000).toISOString(),
        }, new Date(NOW));

        const access = createAccess();
        const failure = new GoogleCalendarIntegrationError("NETWORK_ERROR", "offline");
        access.fetchBusyIntervals.mockRejectedValue(failure);
        render(wrapRangeProbe(data, access, OWNER, <RangeProbe start={start} end={end} />));

        await waitFor(() => expect(capturedRangeRead!.error).toBe(failure));
        expect(capturedRangeRead!.status).toBe("stale");
        expect(capturedRangeRead!.data!.intervals).toEqual([cachedInterval]);
    });

    it("forced reads wait for a fresh fetch and reject with its error", async () => {
        const data = await withSettings("07:00", "22:00");
        const start = new Date(2026, 8, 25, 9, 0);
        const end = new Date(2026, 8, 25, 11, 0);
        const access = busyAccessForRange();
        render(wrapRangeProbe(data, access, undefined, <ForcedProbe start={start} end={end} />));

        fireEvent.click(screen.getByRole("button", { name: "force busy" }));
        await waitFor(() => expect(forcedRangeRead?.status).toBe("fresh"));
        expect(forcedRangeRead!.data!.intervals).toEqual([{ start: start.toISOString(), end: end.toISOString() }]);

        const failure = new GoogleCalendarIntegrationError("GOOGLE_TOKEN_INVALID", "token expired");
        access.fetchBusyIntervals.mockRejectedValue(failure);
        fireEvent.click(screen.getByRole("button", { name: "force busy" }));
        await waitFor(() => expect(forcedRangeError).toBe(failure));
    });

    it("merges identical concurrent reads into one fetch", async () => {
        const data = await withSettings("07:00", "22:00");
        const start = new Date(2026, 8, 26, 9, 0);
        const end = new Date(2026, 8, 26, 11, 0);
        const access = busyAccessForRange();
        render(wrapRangeProbe(data, access, undefined, <MergeProbe start={start} end={end} />));

        const requests = () => access.fetchBusyIntervals.mock.calls.filter(([input]) => input.timeMin === start.toISOString());
        await waitFor(() => expect(requests()).toHaveLength(1));
        await act(async () => { await vi.advanceTimersByTimeAsync(50); });
        expect(requests()).toHaveLength(1);
    });

    it("reports a missing read when Google Calendar is not configured", async () => {
        const data = await withSettings("07:00", "22:00");
        const start = new Date(2026, 8, 25, 15, 0);
        const end = new Date(2026, 8, 25, 17, 0);
        const access = createAccess();
        access.fetchBusyIntervals.mockRejectedValue(new GoogleCalendarIntegrationError("GOOGLE_CALENDAR_NOT_CONFIGURED", "not connected"));
        render(wrapRangeProbe(data, access, undefined, <RangeProbe start={start} end={end} />));

        await waitFor(() => expect(capturedRangeRead!.error).toBeInstanceOf(GoogleCalendarIntegrationError));
        expect(capturedRangeRead!.status).toBe("missing");
        expect(capturedRangeRead!.data).toBeNull();
    });

    it("returns empty reads outside a provider and without a fallback access", () => {
        render(<RangeProbe start={new Date(2026, 8, 26, 9, 0)} end={new Date(2026, 8, 26, 11, 0)} />);

        expect(capturedRangeRead).toEqual({ data: null, refreshedAt: null, status: "missing", error: null });
    });

    it("falls back to the cached interval when today's fetch fails", async () => {
        const data = await withSettings("07:00", "22:00");
        const window = resolvePetScheduleDay(new Date(), "07:00", "22:00");
        const cachedInterval = {
            start: new Date(NOW.getTime() + 3_600_000).toISOString(),
            end: new Date(NOW.getTime() + 7_200_000).toISOString(),
        };
        const cachedRefreshedAt = new Date(NOW.getTime() - 30 * 60_000).toISOString();
        writeBusyRange(OWNER, {
            start: window.dayStart.toISOString(),
            end: window.dayEnd.toISOString(),
            intervals: [cachedInterval],
            refreshedAt: cachedRefreshedAt,
        }, new Date(NOW));

        const access = createAccess();
        access.fetchBusyIntervals.mockRejectedValue(new GoogleCalendarIntegrationError("NETWORK_ERROR", "offline"));
        render(wrapWithOwner(data, access, OWNER));

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unavailable"));
        expect(captured!.snapshot.intervals).toEqual([cachedInterval]);
        expect(captured!.snapshot.refreshedAt).toBe(cachedRefreshedAt);
        expect(captured!.snapshot.dayStart.getTime()).toBe(window.dayStart.getTime());
        expect(captured!.snapshot.dayEnd.getTime()).toBe(window.dayEnd.getTime());
    });

    it("writes a successful today fetch to the cache", async () => {
        const data = await withSettings("07:00", "22:00");
        const access = createAccess();
        access.fetchBusyIntervals.mockResolvedValue(busyResult());
        render(wrapWithOwner(data, access, OWNER));

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ok"));
        const window = resolvePetScheduleDay(new Date(), "07:00", "22:00");
        const cached = readCalendarCache(OWNER);
        expect(cached.busy).toHaveLength(1);
        expect(cached.busy[0].start).toBe(window.dayStart.toISOString());
        expect(cached.busy[0].end).toBe(window.dayEnd.toISOString());
        expect(cached.busy[0].intervals).toEqual([BUSY]);
        expect(cached.busy[0].refreshedAt).toBe(REFRESHED_AT);
    });
});
