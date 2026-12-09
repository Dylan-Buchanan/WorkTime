import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveTimer, PMTask, PetScheduleItem } from "../../state/types";
import type { CalendarRead } from "../../state/CalendarRangesContext";
import type { GoogleCalendarDataAccess, GoogleCalendarEvent, GoogleCalendarTaskLink } from "../../lib/data/GoogleCalendarDataAccess";
import { GoogleCalendarIntegrationError } from "../../lib/data/GoogleCalendarDataAccess";
import { dateKey } from "../../lib/calendar/calendarWeek";
import { useWeekPlan } from "./useWeekPlan";

const harness = vi.hoisted(() => {
    const busy = vi.fn();
    const events = vi.fn();
    const ranges = { getBusy: busy, getEvents: events, clear: () => undefined };
    return {
        pm: { tasks: {} as Record<string, unknown>, projects: {} as Record<string, unknown> },
        app: { state: null as unknown },
        busy,
        events,
        ranges,
        autoRefresh: vi.fn(),
        pets: null as unknown,
        petActivity: null as unknown,
        todos: undefined as unknown,
        projection: vi.fn(),
        petSchedule: vi.fn(),
        planInputs: [] as unknown[],
        planOverride: null as unknown,
    };
});

vi.mock("../../lib/engine/weekPlan", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../lib/engine/weekPlan")>();
    return {
        ...actual,
        buildWeekPlan: (input: Parameters<typeof actual.buildWeekPlan>[0]) => {
            harness.planInputs.push(input);
            return harness.planOverride ?? actual.buildWeekPlan(input);
        },
    };
});
vi.mock("../../lib/pets", () => ({
    projectScheduleItemBlocks: harness.projection,
    buildPetSchedule: harness.petSchedule,
}));

vi.mock("../../state/ProjectManagerContext", () => ({
    usePM: () => ({ state: harness.pm }),
}));
vi.mock("../../state/AppStateContext", () => ({
    useAppState: () => ({ state: harness.app.state }),
}));
vi.mock("../../state/PetContext", () => ({
    useOptionalPets: () => harness.pets,
}));
vi.mock("../../state/PetActivityContext", () => ({
    useOptionalPetActivity: () => harness.petActivity,
}));
vi.mock("../../state/TodoContext", () => ({
    useOptionalTodos: () => harness.todos,
}));
vi.mock("../../state/CalendarBusyContext", () => ({
    CALENDAR_STALE_MS: 600_000,
    useCalendarRanges: () => harness.ranges,
    useCalendarAutoRefresh: harness.autoRefresh,
}));

const MON = "2026-12-07";

function at(day: number, hours: number, minutes = 0): Date {
    return new Date(2026, 11, day, hours, minutes);
}

function task(id: string, overrides: Partial<PMTask> = {}): PMTask {
    return {
        id,
        title: id,
        projectId: null,
        status: "Next",
        priority: "Medium",
        estimatePomos: 1,
        timeSpentMinutes: 0,
        tags: [],
        links: [],
        checklist: [],
        sortOrder: 0,
        isArchived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        relatedTo: [],
        ...overrides,
    };
}

function tasksRecord(...items: PMTask[]): Record<string, PMTask> {
    return Object.fromEntries(items.map((item) => [item.id, item]));
}

function busyRead(intervals: { start: string; end: string }[] = []): CalendarRead<{ intervals: { start: string; end: string }[]; sources: never[] }> {
    return {
        data: { intervals, sources: [] },
        refreshedAt: "2026-12-07T08:00:00.000Z",
        status: "fresh",
        error: null,
    };
}

function eventsRead(events: GoogleCalendarEvent[] = []): CalendarRead<{ events: GoogleCalendarEvent[]; sources: never[] }> {
    return {
        data: { events, sources: [] },
        refreshedAt: "2026-12-07T08:00:00.000Z",
        status: "fresh",
        error: null,
    };
}

function notConnectedRead<T>(): CalendarRead<T> {
    return {
        data: null,
        refreshedAt: null,
        status: "missing",
        error: new GoogleCalendarIntegrationError("GOOGLE_CALENDAR_NOT_CONFIGURED", "Google Calendar is not connected."),
    };
}

function busyChunkCalls(): [string, string][] {
    return harness.busy.mock.calls.map(([start, end]) => [dateKey(start as Date), dateKey(end as Date)]);
}

beforeEach(() => {
    harness.pm.tasks = {};
    harness.pm.projects = {};
    harness.app.state = {
        tasks: {},
        timer: null,
        settings: {
            work_minutes: 25,
            short_break_minutes: 5,
            long_break_minutes: 15,
            segment_length: 4,
            start_of_day: "09:00",
            end_of_day: "17:00",
        },
    };
    harness.busy.mockReset();
    harness.events.mockReset();
    harness.ranges = { getBusy: harness.busy, getEvents: harness.events, clear: () => undefined };
    harness.autoRefresh.mockReset();
    harness.projection.mockReset();
    harness.projection.mockReturnValue([]);
    harness.petSchedule.mockReset();
    harness.petSchedule.mockReturnValue({ entries: [] });
    harness.pets = null;
    harness.petActivity = null;
    harness.todos = undefined;
    harness.planInputs.length = 0;
    harness.planOverride = null;
    harness.busy.mockImplementation(() => busyRead());
    harness.events.mockImplementation(() => eventsRead());
});

afterEach(() => {
    vi.useRealTimers();
});

describe("useWeekPlan", () => {
    it("requests a second busy chunk once the horizon passes the first four weeks", async () => {
        harness.pm.tasks = tasksRecord(task("big", { estimatePomos: 400 }));
        const { result } = renderHook(() => useWeekPlan(MON, { now: at(7, 9) }));

        await waitFor(() => expect(result.current.plan.horizonWeekStartKey > MON).toBe(true));
        await waitFor(() => expect(busyChunkCalls()).toContainEqual(["2027-01-04", "2027-02-01"]));
    });

    it("never asks for more than four busy chunks", async () => {
        harness.pm.tasks = tasksRecord(task("huge", { estimatePomos: 5_000 }));
        const { result } = renderHook(() => useWeekPlan(MON, { now: at(7, 9) }));

        await waitFor(() => expect(new Set(busyChunkCalls().map(([start]) => start)).size).toBe(4));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(new Set(busyChunkCalls().map(([start]) => start)).size).toBe(4);
        expect(result.current.plan.horizonWeekStartKey > MON).toBe(true);
    });

    it("turns Google task links into pins passed to the plan", async () => {
        harness.pm.tasks = tasksRecord(task("pm-a"));
        const link: GoogleCalendarTaskLink = {
            taskId: "pm-a",
            calendarId: "calendar-1",
            eventId: "event-1",
            scheduledStart: at(7, 14).toISOString(),
            scheduledEnd: at(7, 14, 50).toISOString(),
            estimatePomos: 1,
            workMinutes: 25,
            updatedAt: "2026-12-01T00:00:00.000Z",
        };
        const taskLinks = { loadTaskLinks: vi.fn().mockResolvedValue([link]) };
        const { result } = renderHook(() => useWeekPlan(MON, { now: at(7, 9), taskLinks }));

        await waitFor(() => expect(result.current.plan.blocksByDay[MON] ?? []).toContainEqual(
            expect.objectContaining({ taskId: "pm-a", pinned: true, start: at(7, 14) }),
        ));
    });

    it("maps a running Work timer to the plan's fixed active work", async () => {
        harness.pm.tasks = tasksRecord(task("pm-a", { appTaskId: "app-a" }));
        const timer: ActiveTimer = {
            task_id: "app-a",
            started_at: at(7, 8, 50).toISOString(),
            ends_at: at(7, 9, 15).toISOString(),
            kind: "Work",
        };
        harness.app.state = {
            tasks: { "app-a": { id: "app-a", name: "pm-a", archived: false } },
            timer,
            settings: (harness.app.state as { settings: unknown }).settings,
        };
        const { result } = renderHook(() => useWeekPlan(MON, { now: at(7, 9) }));

        expect(result.current.plan.blocksByDay[MON] ?? []).toContainEqual(
            expect.objectContaining({ taskId: "pm-a", kind: "work", start: at(7, 9), end: at(7, 9, 15) }),
        );
    });

    it("keeps taskId-marked events in the viewed week for the agenda to match against pins", () => {
        const pushed: GoogleCalendarEvent = {
            id: "pushed", title: "Focus", start: at(7, 13).toISOString(), end: at(7, 13, 25).toISOString(), allDay: false, taskId: "pm-a",
        };
        const plain: GoogleCalendarEvent = {
            id: "plain", title: "Team planning", start: at(7, 15).toISOString(), end: at(7, 16).toISOString(), allDay: false,
        };
        harness.events.mockImplementation(() => eventsRead([pushed, plain]));
        const { result } = renderHook(() => useWeekPlan(MON, { now: at(7, 9) }));

        expect(result.current.eventsForWeek.map((event) => event.id)).toEqual(["pushed", "plain"]);
    });

    it("exposes the Busy time the plan was built from", () => {
        const meeting = { start: at(8, 10).toISOString(), end: at(8, 11).toISOString() };
        harness.busy.mockImplementation(() => busyRead([meeting]));
        const { result } = renderHook(() => useWeekPlan(MON, { now: at(7, 9) }));

        expect(result.current.busyIntervals).toEqual([meeting]);
        expect(harness.planInputs.at(-1)).toMatchObject({ busyIntervals: [meeting] });
    });

    it("reports not-connected and still places work when no calendar is connected", () => {
        harness.pm.tasks = tasksRecord(task("pm-a"));
        harness.busy.mockImplementation(() => notConnectedRead());
        harness.events.mockImplementation(() => notConnectedRead());
        const { result } = renderHook(() => useWeekPlan(MON, { now: at(7, 9) }));

        expect(result.current.calendarStatus).toBe("not-connected");
        expect(result.current.plan.blocksByDay[MON] ?? []).toContainEqual(
            expect.objectContaining({ taskId: "pm-a", kind: "work" }),
        );
    });

    it("drops cached calendar data once the calendar is not connected", () => {
        harness.pm.tasks = tasksRecord(task("pm-a"));
        harness.pets = { state: { scheduleItems: {}, naps: {} } };
        const error = notConnectedRead().error;
        const meeting = { start: at(7, 9).toISOString(), end: at(7, 17).toISOString() };
        harness.busy.mockImplementation(() => ({ ...busyRead([meeting]), status: "missing", error }));
        harness.events.mockImplementation(() => ({
            ...eventsRead([{ id: "cached", title: "Cached", ...meeting, allDay: false }]),
            status: "missing",
            error,
        }));
        const { result } = renderHook(() => useWeekPlan(MON, { now: at(7, 9) }));

        expect(result.current.calendarStatus).toBe("not-connected");
        expect(result.current.eventsForWeek).toEqual([]);
        expect(harness.planInputs.at(-1)).toMatchObject({ busyIntervals: [] });
        expect(harness.projection.mock.lastCall?.[0]).toMatchObject({ busyIntervals: [] });
        expect(result.current.plan.blocksByDay[MON] ?? []).toContainEqual(
            expect.objectContaining({ taskId: "pm-a", start: at(7, 9) }),
        );
        expect(result.current.dayTotals["2026-12-08"].freeMinutes).toBe(480);
    });

    it("keeps cached calendar data after an ordinary refresh failure", () => {
        const meeting = { start: at(8, 10).toISOString(), end: at(8, 11).toISOString() };
        const error = new GoogleCalendarIntegrationError("NETWORK_ERROR", "offline");
        harness.busy.mockImplementation(() => ({ ...busyRead([meeting]), error }));
        harness.events.mockImplementation(() => ({
            ...eventsRead([{ id: "cached", title: "Cached", ...meeting, allDay: false }]),
            error,
        }));
        const { result } = renderHook(() => useWeekPlan(MON, { now: at(7, 9) }));

        expect(result.current.calendarStatus).toBe("stale");
        expect(result.current.eventsForWeek.map((event) => event.id)).toEqual(["cached"]);
        expect(result.current.dayTotals["2026-12-08"].freeMinutes).toBe(420);
    });

    it("requests busy time up to a viewed week beyond the plan's horizon", () => {
        const meeting = {
            start: new Date(2027, 0, 18, 10).toISOString(),
            end: new Date(2027, 0, 18, 11).toISOString(),
        };
        harness.pets = { state: { scheduleItems: {}, naps: {} } };
        harness.busy.mockImplementation((start: Date) => busyRead(dateKey(start) === "2027-01-04" ? [meeting] : []));
        const { result } = renderHook(() => useWeekPlan("2027-01-18", { now: at(7, 9) }));

        expect(new Set(busyChunkCalls().map(([start]) => start))).toEqual(new Set([MON, "2027-01-04"]));
        expect(harness.autoRefresh.mock.lastCall?.[0].busyRanges).toHaveLength(2);
        expect(dateKey(harness.projection.mock.lastCall?.[0].rangeEnd)).toBe("2027-02-01");
        expect(result.current.dayTotals["2027-01-18"].freeMinutes).toBe(420);
    });

    it("reserves the time of a running Work timer that has no PM Task", () => {
        harness.app.state = {
            tasks: { "app-x": { id: "app-x", name: "Inbox chore", archived: false } },
            timer: {
                task_id: "app-x",
                started_at: at(7, 8, 50).toISOString(),
                ends_at: at(7, 9, 25).toISOString(),
                kind: "Work",
            } satisfies ActiveTimer,
            settings: (harness.app.state as { settings: unknown }).settings,
        };
        // No block for the running span: free time must exclude it anyway.
        harness.planOverride = { blocksByDay: {}, horizonWeekStartKey: MON, cutOff: [], unplaced: [], lateTaskIds: [] };
        const { result } = renderHook(() => useWeekPlan(MON, { now: at(7, 9) }));

        expect(harness.planInputs.at(-1)).toMatchObject({
            activeWork: { taskId: "app-x", start: at(7, 8, 50), end: at(7, 9, 25) },
        });
        expect(result.current.dayTotals[MON].freeMinutes).toBe(455);
    });

    it("exposes full Schedule item blocks and duration-less markers for the agenda", () => {
        harness.pets = {
            state: {
                scheduleItems: {
                    marker: { id: "marker", activityType: "potty", label: "Potty" },
                    timed: { id: "timed", activityType: "feeding", label: "Feed", durationMinutes: 15 },
                },
                naps: {},
            },
        };
        const fullBlock = {
            itemId: "timed",
            activityType: "feeding" as const,
            label: "Feed",
            start: at(7, 9),
            end: at(7, 9, 15),
        };
        harness.projection.mockReturnValue([fullBlock]);
        harness.petSchedule.mockReturnValue({
            dayStart: at(7, 9),
            dayEnd: at(7, 17),
            entries: [
                { itemId: "marker", paused: false, label: "Potty", activityType: "potty", start: at(7, 10) },
                { itemId: "timed", paused: false, label: "Feed", activityType: "feeding", start: at(7, 11) },
                { itemId: "marker", paused: true, label: "Potty", activityType: "potty", start: at(7, 12) },
            ],
        });

        const { result } = renderHook(() => useWeekPlan(MON, { now: at(7, 9) }));

        expect(result.current.now).toEqual(at(7, 9));
        expect(result.current.settings.startOfDay).toBe("09:00");
        expect(result.current.scheduleItemBlocks).toEqual([fullBlock]);
        expect(result.current.scheduleItemMarkers).toEqual([
            { itemId: "marker", label: "Potty", activityType: "potty", start: at(7, 10) },
        ]);
        expect(harness.planInputs.at(-1)).toMatchObject({
            scheduleItemBlocks: [{ start: at(7, 9), end: at(7, 9, 15) }],
        });
    });

    it("advances now every minute while visible and catches up once when visible again", () => {
        vi.useFakeTimers();
        vi.setSystemTime(at(7, 9));
        const documentWithVisibility = document as unknown as { visibilityState?: DocumentVisibilityState };
        const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
        const setVisibility = (value: DocumentVisibilityState) => {
            Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
        };

        try {
            const { result } = renderHook(() => useWeekPlan(MON));
            expect(result.current.now).toEqual(at(7, 9));

            act(() => {
                vi.advanceTimersByTime(60_000);
            });
            expect(result.current.now).toEqual(at(7, 9, 1));

            setVisibility("hidden");
            act(() => {
                vi.advanceTimersByTime(120_000);
            });
            expect(result.current.now).toEqual(at(7, 9, 1));

            setVisibility("visible");
            act(() => {
                document.dispatchEvent(new Event("visibilitychange"));
            });
            expect(result.current.now).toEqual(at(7, 9, 3));
        } finally {
            if (originalVisibility) Object.defineProperty(documentWithVisibility, "visibilityState", originalVisibility);
            else delete documentWithVisibility.visibilityState;
        }
    });

    it("gives duration-less Schedule items a marker on every later day of the viewed week", async () => {
        const actual = await vi.importActual<typeof import("../../lib/pets")>("../../lib/pets");
        harness.projection.mockImplementation(actual.projectScheduleItemBlocks);
        harness.petSchedule.mockImplementation(actual.buildPetSchedule);
        const item = (id: string, overrides: Partial<PetScheduleItem>): PetScheduleItem => ({
            id,
            activityType: "potty",
            label: id,
            flexibility: "fixed",
            priority: 0,
            recurrence: { mode: "fixed-time", time: "12:00", startMinutes: 720, endMinutes: 750 },
            isActive: true,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            ...overrides,
        });
        harness.pets = {
            state: {
                scheduleItems: {
                    lunch: item("lunch", { label: "Lunch potty" }),
                    paused: item("paused", { isActive: false }),
                    walk: item("walk", { activityType: "playtime", durationMinutes: 20 }),
                },
                naps: {},
            },
        };

        const { result } = renderHook(() => useWeekPlan(MON, { now: at(8, 9) }));

        const markers = result.current.scheduleItemMarkers;
        expect(markers.map((marker) => [marker.itemId, dateKey(marker.start), marker.start.getHours()])).toEqual(
            ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]
                .map((key) => ["lunch", key, 12]),
        );
        expect(markers[1]).toEqual({ itemId: "lunch", label: "Lunch potty", activityType: "potty", start: at(9, 12) });
        // Duration items stay blocks, not markers.
        expect(result.current.scheduleItemBlocks.every((block) => block.itemId === "walk")).toBe(true);
    });

    it("gives a future viewed week its duration-less Schedule item markers", async () => {
        const actual = await vi.importActual<typeof import("../../lib/pets")>("../../lib/pets");
        harness.projection.mockImplementation(actual.projectScheduleItemBlocks);
        harness.petSchedule.mockImplementation(actual.buildPetSchedule);
        harness.pets = {
            state: {
                scheduleItems: {
                    lunch: {
                        id: "lunch",
                        activityType: "potty",
                        label: "Lunch potty",
                        flexibility: "fixed",
                        priority: 0,
                        recurrence: { mode: "fixed-time", time: "12:00", startMinutes: 720, endMinutes: 750 },
                        isActive: true,
                        createdAt: "2026-12-01T00:00:00.000Z",
                        updatedAt: "2026-12-01T00:00:00.000Z",
                    } satisfies PetScheduleItem,
                },
                naps: {},
            },
        };

        const { result } = renderHook(() => useWeekPlan("2026-12-14", { now: at(8, 9) }));

        expect(result.current.scheduleItemMarkers.map((marker) => dateKey(marker.start))).toEqual(
            ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"],
        );
    });

    it("reads a fresh now when Pet activity records change between minute ticks", () => {
        vi.useFakeTimers();
        vi.setSystemTime(at(7, 9));
        harness.pets = {
            state: {
                scheduleItems: { walk: { id: "walk", activityType: "playtime", label: "Walk", durationMinutes: 20 } },
                naps: {},
            },
        };
        harness.petActivity = { state: { records: {} } };
        const { result, rerender } = renderHook(() => useWeekPlan(MON));
        expect(harness.projection.mock.lastCall?.[0].now).toEqual(at(7, 9));

        // The record lands 40 s after the last minute tick, with no tick between.
        vi.setSystemTime(new Date(at(7, 9).getTime() + 40_000));
        harness.petActivity = { state: { records: { r1: { id: "r1", activityType: "playtime", occurredAt: new Date().toISOString() } } } };
        rerender();

        const fresh = new Date(at(7, 9).getTime() + 40_000);
        expect(harness.projection.mock.lastCall?.[0].now).toEqual(fresh);
        expect(harness.planInputs.at(-1)).toMatchObject({ now: fresh });
        expect(result.current.now).toEqual(fresh);
    });

    it("reads a fresh now when the timer changes between minute ticks", () => {
        vi.useFakeTimers();
        vi.setSystemTime(at(7, 9));
        const { result, rerender } = renderHook(() => useWeekPlan(MON));

        vi.setSystemTime(new Date(at(7, 9).getTime() + 30_000));
        harness.app.state = {
            ...(harness.app.state as object),
            timer: { task_id: "app-x", started_at: new Date().toISOString(), ends_at: at(7, 9, 25).toISOString(), kind: "Work" },
        };
        rerender();

        expect(result.current.now).toEqual(new Date(at(7, 9).getTime() + 30_000));
    });

    it("reads a fresh now when the calendar cache changes between minute ticks", () => {
        vi.useFakeTimers();
        vi.setSystemTime(at(7, 9));
        const { result, rerender } = renderHook(() => useWeekPlan(MON));
        expect(result.current.now).toEqual(at(7, 9));

        vi.setSystemTime(new Date(at(7, 9).getTime() + 40_000));
        // A cache write hands out a new range source, as the store version does.
        harness.ranges = { ...harness.ranges };
        rerender();

        const fresh = new Date(at(7, 9).getTime() + 40_000);
        expect(result.current.now).toEqual(fresh);
        expect(harness.planInputs.at(-1)).toMatchObject({ now: fresh });
    });

    it("reads a fresh now when a Project or Settings change lands between minute ticks", () => {
        vi.useFakeTimers();
        vi.setSystemTime(at(7, 9));
        const { result, rerender } = renderHook(() => useWeekPlan(MON));
        const settings = (harness.app.state as { settings: Record<string, unknown> }).settings;

        vi.setSystemTime(new Date(at(7, 9).getTime() + 20_000));
        harness.pm.projects = {};
        rerender();
        expect(result.current.now).toEqual(new Date(at(7, 9).getTime() + 20_000));

        vi.setSystemTime(new Date(at(7, 9).getTime() + 50_000));
        harness.app.state = { ...(harness.app.state as object), settings: { ...settings, work_minutes: 30 } };
        rerender();
        expect(result.current.now).toEqual(new Date(at(7, 9).getTime() + 50_000));
        expect(result.current.settings.workMinutes).toBe(30);
    });

    it("reads a fresh now when pins load between minute ticks", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(at(7, 9));
        harness.pm.tasks = tasksRecord(task("pm-a"));
        type LinkSource = Pick<GoogleCalendarDataAccess, "loadTaskLinks">;
        const { result, rerender } = renderHook(
            ({ taskLinks }: { taskLinks?: LinkSource }) => useWeekPlan(MON, { taskLinks }),
            { initialProps: {} as { taskLinks?: LinkSource } },
        );
        expect(result.current.now).toEqual(at(7, 9));

        vi.setSystemTime(new Date(at(7, 9).getTime() + 40_000));
        const link: GoogleCalendarTaskLink = {
            taskId: "pm-a",
            calendarId: "calendar-1",
            eventId: "event-1",
            scheduledStart: at(7, 14).toISOString(),
            scheduledEnd: at(7, 14, 50).toISOString(),
            estimatePomos: 1,
            workMinutes: 25,
            updatedAt: "2026-12-01T00:00:00.000Z",
        };
        rerender({ taskLinks: { loadTaskLinks: vi.fn().mockResolvedValue([link]) } });
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });

        const fresh = new Date(at(7, 9).getTime() + 40_000);
        expect(harness.planInputs.at(-1)).toMatchObject({ pins: [expect.objectContaining({ taskId: "pm-a" })] });
        expect(result.current.now).toEqual(fresh);
    });

    it("reads a fresh now when a backend Task rename reassigns the paused Work period", () => {
        vi.useFakeTimers();
        vi.setSystemTime(at(7, 9));
        harness.pm.tasks = tasksRecord(task("pm-a", { title: "Write report" }));
        const timer: ActiveTimer = {
            task_id: "app-x",
            started_at: at(7, 8, 50).toISOString(),
            ends_at: at(7, 9, 15).toISOString(),
            kind: "Work",
            paused: true,
            paused_remaining_secs: 600,
        };
        harness.app.state = {
            ...(harness.app.state as object),
            tasks: { "app-x": { id: "app-x", name: "Draft", archived: false } },
            timer,
        };
        const { result, rerender } = renderHook(() => useWeekPlan(MON));
        expect(result.current.activeWork?.taskId).toBe("app-x");

        // The rename lands 40 s after the last minute tick; the timer and PM Tasks are unchanged.
        vi.setSystemTime(new Date(at(7, 9).getTime() + 40_000));
        harness.app.state = {
            ...(harness.app.state as object),
            tasks: { "app-x": { id: "app-x", name: "Write report", archived: false } },
        };
        rerender();

        const fresh = new Date(at(7, 9).getTime() + 40_000);
        expect(result.current.now).toEqual(fresh);
        // A paused Work period runs from now, so its span moves with the fresh clock.
        expect(result.current.activeWork).toEqual({ taskId: "pm-a", start: fresh, end: new Date(fresh.getTime() + 600_000) });
        expect(harness.planInputs.at(-1)).toMatchObject({ now: fresh, activeWork: { taskId: "pm-a", start: fresh } });
    });

    it("reads a fresh now when a To-do change drops the running Work period's Task association", () => {
        vi.useFakeTimers();
        vi.setSystemTime(at(7, 9));
        harness.pm.tasks = tasksRecord(task("pm-a", { title: "Write report" }));
        harness.app.state = {
            ...(harness.app.state as object),
            tasks: { "app-x": { id: "app-x", name: "Write report", archived: false } },
            timer: {
                task_id: "app-x",
                started_at: at(7, 9).toISOString(),
                ends_at: at(7, 9, 25).toISOString(),
                kind: "Work",
            } satisfies ActiveTimer,
        };
        harness.todos = { state: { todos: {} } };
        const { result, rerender } = renderHook(() => useWeekPlan(MON));
        expect(result.current.activeWork?.taskId).toBe("pm-a");

        // A To-do now owns the running backend Task, so it no longer matches the PM Task by title.
        vi.setSystemTime(new Date(at(7, 9).getTime() + 40_000));
        harness.todos = { state: { todos: { t1: { id: "t1", currentTaskId: "app-x" } } } };
        rerender();

        const fresh = new Date(at(7, 9).getTime() + 40_000);
        expect(result.current.activeWork?.taskId).toBe("app-x");
        expect(result.current.now).toEqual(fresh);
        expect(harness.planInputs.at(-1)).toMatchObject({ now: fresh });
    });

    it("keeps the injected test clock when data changes", () => {
        harness.petActivity = { state: { records: {} } };
        const { result, rerender } = renderHook(() => useWeekPlan(MON, { now: at(7, 9) }));
        harness.petActivity = { state: { records: { r1: { id: "r1" } } } };
        rerender();

        expect(result.current.now).toEqual(at(7, 9));
    });
});
