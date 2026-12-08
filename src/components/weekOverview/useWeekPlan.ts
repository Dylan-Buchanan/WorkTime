import { useEffect, useMemo, useState } from "react";
import type { GoogleCalendarDataAccess, GoogleCalendarEvent, GoogleCalendarTaskLink } from "../../lib/data/GoogleCalendarDataAccess";
import { CALENDAR_STALE_MS, useCalendarAutoRefresh, useCalendarRanges } from "../../state/CalendarBusyContext";
import { weekStartKey } from "../../lib/calendar/calendarWeek";
import { buildWeekPlan } from "../../lib/engine/weekPlan";
import type { WeekPlan, WeekPlanActiveWork, WeekPlanSettings } from "../../lib/engine/weekPlan";
import { buildPetSchedule, projectScheduleItemBlocks } from "../../lib/pets";
import type { ScheduleItemBlock } from "../../lib/pets";
import type { PetActivityType } from "../../state/types";
import { usePM } from "../../state/ProjectManagerContext";
import { useAppState } from "../../state/AppStateContext";
import { useOptionalPets } from "../../state/PetContext";
import { useOptionalPetActivity } from "../../state/PetActivityContext";
import { useOptionalTodos } from "../../state/TodoContext";
import { findPMTaskByAppTaskId } from "../../lib/pm/workStart";
import {
    activeWorkFromTimer,
    busyChunkRanges,
    calendarStatusOf,
    computeDayTotals,
    taskLinksToPins,
} from "./weekPlanView";

export interface WeekPlanView {
    plan: WeekPlan;
    /** Events of the viewed week, without events pushed for a Task. */
    eventsForWeek: GoogleCalendarEvent[];
    calendarStatus: "fresh" | "stale" | "missing" | "not-connected";
    dayTotals: Record<string, { workPeriods: number; freeMinutes: number }>;
    refreshedAt: string | null;
    /** The minute clock value the plan was built from. */
    now: Date;
    settings: WeekPlanSettings;
    /** Full Schedule item blocks, including the item and label the agenda needs. */
    scheduleItemBlocks: ScheduleItemBlock[];
    /** Duration-less Schedule items due today, as agenda markers. */
    scheduleItemMarkers: { itemId: string; label: string; activityType: PetActivityType; start: Date }[];
    activeWork?: WeekPlanActiveWork;
}

export interface UseWeekPlanOptions {
    /** Loads all Google Calendar task links; omit for no pins. */
    taskLinks?: Pick<GoogleCalendarDataAccess, "loadTaskLinks">;
    /** Test clock; defaults to the real clock, re-read every minute. */
    now?: Date;
}

const MINUTE_MS = 60_000;

/** The current moment, refreshed once a minute so a live plan moves with time. */
function useMinuteClock(fixed?: Date): Date {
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
    return useMemo(() => (fixed ? new Date(fixed) : new Date()), [fixed, minute]);
}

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
    const now = useMinuteClock(options?.now);
    const nowMs = now.getTime();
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

    const planSettings = useMemo(() => ({
        workMinutes: settings?.work_minutes ?? 25,
        shortBreakMinutes: settings?.short_break_minutes ?? 5,
        longBreakMinutes: settings?.long_break_minutes ?? 15,
        segmentLength: settings?.segment_length ?? 4,
        startOfDay: settings?.start_of_day ?? "09:00",
        endOfDay: settings?.end_of_day ?? "17:00",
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
        const schedule = buildPetSchedule({
            now: new Date(nowMs),
            scheduleItems,
            activityRecords,
            naps,
            busyIntervals,
            startOfDay: planSettings.startOfDay,
            endOfDay: planSettings.endOfDay,
        });
        const itemById = new Map(scheduleItems.map((item) => [item.id, item]));
        // Only today carries markers: later days have no marker logic, like the block projection.
        return schedule.entries
            .filter((entry) => {
                const item = itemById.get(entry.itemId);
                return !entry.paused && item !== undefined && item.durationMinutes === undefined;
            })
            .map((entry) => ({
                itemId: entry.itemId,
                label: entry.label,
                activityType: entry.activityType,
                start: entry.start,
            }));
    }, [pets, nowMs, scheduleItems, activityRecords, naps, busyIntervals, planSettings.startOfDay, planSettings.endOfDay]);

    const pins = useMemo(() => taskLinksToPins(links), [links]);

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
        () => (notConnected ? [] : (eventsRead.data?.events ?? []).filter((event) => !event.taskId)),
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
