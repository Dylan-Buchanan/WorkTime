import { useEffect, useMemo, useState } from "react";
import type { GoogleCalendarDataAccess, GoogleCalendarEvent, GoogleCalendarTaskLink } from "../../lib/data/GoogleCalendarDataAccess";
import { CALENDAR_STALE_MS, useCalendarAutoRefresh, useCalendarRanges } from "../../state/CalendarBusyContext";
import { nextWeekStart, weekStartDate, weekStartKey } from "../../lib/calendar/calendarWeek";
import { buildWeekPlan } from "../../lib/engine/weekPlan";
import type { WeekPlan, WeekPlanActiveWork, WeekPlanSettings } from "../../lib/engine/weekPlan";
import { buildPetSchedule, projectScheduleItemBlocks } from "../../lib/pets";
import type { ScheduleItemBlock } from "../../lib/pets";
import type { PetActivityType, PetScheduleItem } from "../../state/types";
import { usePM } from "../../state/ProjectManagerContext";
import { useAppState } from "../../state/AppStateContext";
import { useOptionalPets } from "../../state/PetContext";
import { useOptionalPetActivity } from "../../state/PetActivityContext";
import { useOptionalTodos } from "../../state/TodoContext";
import { findPMTaskByAppTaskId } from "../../lib/pm/workStart";
import { DEFAULT_WORKING_HOURS } from "../../lib/workingHours";
import {
    activeWorkFromTimer,
    busyChunkRanges,
    calendarStatusOf,
    computeDayTotals,
    taskLinksToPins,
} from "./weekPlanView";

export interface WeekPlanView {
    plan: WeekPlan;
    /** Events of the viewed week, including events pushed for a Task. */
    eventsForWeek: GoogleCalendarEvent[];
    /** The Busy time the plan was built from. */
    busyIntervals: { start: string | Date; end: string | Date }[];
    calendarStatus: "fresh" | "stale" | "missing" | "not-connected";
    dayTotals: Record<string, { workPeriods: number; freeMinutes: number }>;
    refreshedAt: string | null;
    /** The clock value the plan was built from: read each minute and on data changes. */
    now: Date;
    settings: WeekPlanSettings;
    /** Full Schedule item blocks, including the item and label the agenda needs. */
    scheduleItemBlocks: ScheduleItemBlock[];
    /** Duration-less Schedule item occurrences in the viewed week, as agenda markers. */
    scheduleItemMarkers: { itemId: string; label: string; activityType: PetActivityType; start: Date }[];
    activeWork?: WeekPlanActiveWork;
}

export interface UseWeekPlanOptions {
    /** Loads all Google Calendar task links; omit for no pins. */
    taskLinks?: Pick<GoogleCalendarDataAccess, "loadTaskLinks">;
    /** Test clock; defaults to the real clock, re-read every minute and when plan data changes. */
    now?: Date;
}

const MINUTE_MS = 60_000;

/** A counter that moves once a minute while the page is visible, so a live plan moves with time. */
function useMinuteTick(): number {
    const [minute, setMinute] = useState(0);
    useEffect(() => {
        const isVisible = () => typeof document === "undefined" || document.visibilityState === "visible";
        const tick = () => {
            if (!isVisible()) return;
            setMinute((value) => value + 1);
        };
        const id = setInterval(tick, MINUTE_MS);
        // A hidden document does not tick; on return, one bump catches the clock up.
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", tick);
        return () => {
            clearInterval(id);
            if (typeof document !== "undefined") document.removeEventListener("visibilitychange", tick);
        };
    }, []);
    return minute;
}

/** A duration-less Schedule item stands in as a one-minute item to find its occurrence starts. */
const MARKER_PROBE_MINUTES = 1;

function useTaskLinks(source: Pick<GoogleCalendarDataAccess, "loadTaskLinks"> | undefined): GoogleCalendarTaskLink[] {
    const [links, setLinks] = useState<GoogleCalendarTaskLink[]>([]);
    useEffect(() => {
        if (!source) {
            setLinks([]);
            return;
        }
        let cancelled = false;
        const load = () => {
            void source.loadTaskLinks().then(
                (rows) => { if (!cancelled) setLinks(rows); },
                () => undefined,
            );
        };
        load();
        const id = setInterval(() => {
            if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
            load();
        }, CALENDAR_STALE_MS);
        return () => {
            cancelled = true;
            clearInterval(id);
        };
    }, [source]);
    return links;
}

/**
 * Gathers Tasks, Projects, settings, cached calendar Busy time and events, pins,
 * Schedule item blocks and the running Work period, then builds the live Week
 * plan for the selected week.
 */
export function useWeekPlan(viewedWeekStartKey: string, options?: UseWeekPlanOptions): WeekPlanView {
    const minute = useMinuteTick();
    const fixedNow = options?.now;
    const { state: pmState } = usePM();
    const app = useAppState();
    const settings = app.state?.settings;
    const timer = app.state?.timer ?? null;
    const ranges = useCalendarRanges();
    const pets = useOptionalPets();
    const petActivity = useOptionalPetActivity();
    const todos = useOptionalTodos();
    const links = useTaskLinks(options?.taskLinks);

    const tasks = useMemo(() => Object.values(pmState.tasks), [pmState.tasks]);
    const projects = pmState.projects;
    const scheduleItems = useMemo(
        () => (pets ? Object.values(pets.state.scheduleItems) : []),
        [pets],
    );
    const naps = useMemo(
        () => (pets ? Object.values(pets.state.naps) : []),
        [pets],
    );
    const activityRecords = useMemo(
        () => (petActivity ? Object.values(petActivity.state.records) : []),
        [petActivity],
    );

    // The PM Task the running or paused Work period belongs to. It is resolved
    // before the clock, because a backend Task or To-do change can reassign it.
    const pmTaskId = useMemo(() => {
        if (!timer || timer.kind !== "Work") return null;
        const appTaskId = timer.task_id;
        const linked = findPMTaskByAppTaskId(pmState.tasks, appTaskId);
        if (linked) return linked.id;
        const appTask = app.state?.tasks[appTaskId];
        if (!appTask?.name || appTask.archived) return null;
        const isTodoTask = Object.values(todos?.state.todos ?? {})
            .some((todo) => todo.currentTaskId === appTaskId);
        if (isTodoTask) return null;
        const normalized = appTask.name.trim().toLowerCase();
        return tasks.find((task) => task.title.trim().toLowerCase() === normalized)?.id ?? null;
    }, [timer, pmState.tasks, app.state?.tasks, todos?.state.todos, tasks]);

    // The clock is read again whenever data the plan depends on changes, so an
    // Activity record, timer, or Task association change is never judged
    // against a stale minute.
    // Calendar reads arrive through the range source's identity: it moves with
    // the cache version, covering Busy time and event reads without depending on
    // the week chunks this clock itself resolves.
    const now = useMemo(() => {
        void minute;
        void pmState.tasks;
        void projects;
        void settings;
        void timer;
        void ranges;
        void scheduleItems;
        void naps;
        void activityRecords;
        void links;
        void pmTaskId;
        return fixedNow ? new Date(fixedNow) : new Date();
    }, [fixedNow, minute, pmState.tasks, projects, settings, timer, ranges, scheduleItems, naps, activityRecords, links, pmTaskId]);
    const nowMs = now.getTime();

    const planSettings = useMemo(() => ({
        workMinutes: settings?.work_minutes ?? 25,
        shortBreakMinutes: settings?.short_break_minutes ?? 5,
        longBreakMinutes: settings?.long_break_minutes ?? 15,
        segmentLength: settings?.segment_length ?? 4,
        startOfDay: settings?.start_of_day ?? DEFAULT_WORKING_HOURS.startOfDay,
        endOfDay: settings?.end_of_day ?? DEFAULT_WORKING_HOURS.endOfDay,
    }), [settings]);

    const currentWeekStartKey = weekStartKey(now);
    const [horizonWeekStartKey, setHorizonWeekStartKey] = useState(currentWeekStartKey);

    useEffect(() => {
        setHorizonWeekStartKey((current) => current < currentWeekStartKey ? currentWeekStartKey : current);
    }, [currentWeekStartKey]);

    // Busy time covers both the plan's horizon and the week on screen.
    const coveredWeekStartKey = horizonWeekStartKey > viewedWeekStartKey ? horizonWeekStartKey : viewedWeekStartKey;
    const chunks = useMemo(
        () => busyChunkRanges(currentWeekStartKey, coveredWeekStartKey),
        [currentWeekStartKey, coveredWeekStartKey],
    );
    const chunksKey = chunks.map((chunk) => `${chunk.start.getTime()}:${chunk.end.getTime()}`).join("|");

    const busyReads = useMemo(() => {
        void chunksKey;
        return chunks.map((chunk) => ranges.getBusy(chunk.start, chunk.end));
    }, [ranges, chunksKey]);
    const eventsRead = useMemo(() => ranges.getEvents(viewedWeekStartKey), [ranges, viewedWeekStartKey]);

    const calendar = useMemo(
        () => calendarStatusOf([...busyReads, eventsRead]),
        [busyReads, eventsRead],
    );
    // With no calendar connected, whatever the cache still holds is ignored.
    const notConnected = calendar.calendarStatus === "not-connected";

    const busyIntervals = useMemo(
        () => (notConnected ? [] : busyReads.flatMap((read) => read.data?.intervals ?? [])),
        [busyReads, notConnected],
    );

    const scheduleItemBlocks = useMemo(() => {
        if (!pets) return [];
        const lastChunk = chunks[chunks.length - 1];
        const rangeStart = new Date(nowMs);
        const rangeEnd = lastChunk ? new Date(lastChunk.end) : new Date(nowMs);
        return projectScheduleItemBlocks({
            now: rangeStart,
            scheduleItems,
            activityRecords,
            naps,
            busyIntervals,
            startOfDay: planSettings.startOfDay,
            endOfDay: planSettings.endOfDay,
            rangeStart,
            rangeEnd,
        });
    }, [pets, scheduleItems, activityRecords, naps, busyIntervals, planSettings.startOfDay, planSettings.endOfDay, nowMs, chunksKey]);

    // Block-only shape for the plan; the full blocks are exposed for the agenda.
    const planScheduleItemBlocks = useMemo(
        () => scheduleItemBlocks.map((block) => ({ start: block.start, end: block.end })),
        [scheduleItemBlocks],
    );

    const scheduleItemMarkers = useMemo(() => {
        if (!pets) return [];
        const markerIds = new Set(scheduleItems
            .filter((item) => item.durationMinutes === undefined)
            .map((item) => item.id));
        if (markerIds.size === 0) return [];
        const viewedStartMs = weekStartDate(viewedWeekStartKey).getTime();
        const viewedEnd = nextWeekStart(viewedWeekStartKey);
        const inViewedWeek = (start: Date) => start.getTime() >= viewedStartMs && start.getTime() < viewedEnd.getTime();
        const schedule = buildPetSchedule({
            now: new Date(nowMs),
            scheduleItems,
            activityRecords,
            naps,
            busyIntervals,
            startOfDay: planSettings.startOfDay,
            endOfDay: planSettings.endOfDay,
        });
        // Today's markers come from the Pet page schedule, so naps and Activity
        // records shift them the same way.
        const today = schedule.entries
            .filter((entry) => !entry.paused && markerIds.has(entry.itemId))
            .map((entry) => ({
                itemId: entry.itemId,
                label: entry.label,
                activityType: entry.activityType,
                start: entry.start,
            }));

        // Later days use the block projection's recurrence: each duration-less
        // item is probed as a one-minute item and only its start is kept.
        const laterDaysFrom = schedule.dayEnd.getTime();
        const later = viewedEnd.getTime() <= laterDaysFrom
            ? []
            : projectScheduleItemBlocks({
                now: new Date(nowMs),
                scheduleItems: scheduleItems.map((item): PetScheduleItem => (
                    markerIds.has(item.id) ? { ...item, durationMinutes: MARKER_PROBE_MINUTES } : item
                )),
                activityRecords,
                naps,
                busyIntervals,
                startOfDay: planSettings.startOfDay,
                endOfDay: planSettings.endOfDay,
                rangeStart: new Date(Math.max(nowMs, viewedStartMs)),
                rangeEnd: viewedEnd,
            })
                .filter((block) => markerIds.has(block.itemId) && block.start.getTime() >= laterDaysFrom)
                .map((block) => ({
                    itemId: block.itemId,
                    label: block.label,
                    activityType: block.activityType,
                    start: block.start,
                }));

        return [...today, ...later].filter((marker) => inViewedWeek(marker.start));
    }, [pets, nowMs, viewedWeekStartKey, scheduleItems, activityRecords, naps, busyIntervals, planSettings.startOfDay, planSettings.endOfDay]);

    const pins = useMemo(() => taskLinksToPins(links), [links]);

    const activeWork = useMemo(
        () => activeWorkFromTimer(timer, pmTaskId, new Date(nowMs)),
        [timer, pmTaskId, nowMs],
    );

    const plan = useMemo(() => buildWeekPlan({
        now: new Date(nowMs),
        tasks,
        projects,
        settings: planSettings,
        busyIntervals,
        scheduleItemBlocks: planScheduleItemBlocks,
        activeWork,
        pins,
    }), [nowMs, tasks, projects, planSettings, busyIntervals, planScheduleItemBlocks, activeWork, pins]);

    useEffect(() => {
        if (plan.horizonWeekStartKey > horizonWeekStartKey) {
            setHorizonWeekStartKey(plan.horizonWeekStartKey);
        }
    }, [plan.horizonWeekStartKey, horizonWeekStartKey]);

    const eventsForWeek = useMemo(
        // Events pushed for a Task stay: the agenda hides one only behind its pinned Work block.
        () => (notConnected ? [] : (eventsRead.data?.events ?? [])),
        [eventsRead, notConnected],
    );

    const dayTotals = useMemo(() => computeDayTotals({
        plan,
        weekStartKey: viewedWeekStartKey,
        now: new Date(nowMs),
        startOfDay: planSettings.startOfDay,
        endOfDay: planSettings.endOfDay,
        workMinutes: planSettings.workMinutes,
        // The running Work period takes time even when the plan has no block for it.
        anchors: [...busyIntervals, ...planScheduleItemBlocks, ...(activeWork ? [activeWork] : [])],
    }), [plan, viewedWeekStartKey, nowMs, planSettings, busyIntervals, planScheduleItemBlocks, activeWork]);

    useCalendarAutoRefresh({
        busyRanges: chunks,
        eventWeekStartKeys: [viewedWeekStartKey],
    });

    return {
        plan,
        eventsForWeek,
        busyIntervals,
        calendarStatus: calendar.calendarStatus,
        dayTotals,
        refreshedAt: calendar.refreshedAt,
        now,
        settings: planSettings,
        scheduleItemBlocks,
        scheduleItemMarkers,
        activeWork,
    };
}
