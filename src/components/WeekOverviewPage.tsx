import React, { useEffect, useMemo, useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { SupabaseGoogleCalendarDataAccess } from "../lib/data/GoogleCalendarDataAccess";
import { supabase } from "../lib/supabase";
import { dateKey, nextWeekStart, weekStartDate, weekStartKey } from "../lib/calendar/calendarWeek";
import { useAppState } from "../state/AppStateContext";
import { usePM } from "../state/ProjectManagerContext";
import { useTodos } from "../state/TodoContext";
import { useWeekPlan, type WeekPlanView } from "./weekOverview/useWeekPlan";
import { summarizeWeekPlan } from "./weekOverview/weekPlanView";
import { WeekNav } from "./weekOverview/WeekNav";
import { UnplacedTray } from "./weekOverview/UnplacedTray";
import { CalendarStatusNotice } from "./weekOverview/CalendarStatusNotice";
import { useOpenTaskInProjects } from "./weekOverview/useOpenTaskInProjects";
import { WeekCalendar } from "./weekOverview/WeekCalendar";
import { DayChips } from "./weekOverview/DayChips";
import { buildWeekAgenda } from "../lib/weekAgenda";
import { buildWeekDayChips } from "../lib/weekDayChips";
import type { WeekPlan } from "../lib/engine/weekPlan";

function dateFromKey(key: string): Date {
    return new Date(`${key}T12:00:00`);
}

function addDays(date: Date, days: number): Date {
    const next = new Date(date);
    next.setDate(next.getDate() + days);
    return next;
}

function formatWeekRange(startKey: string, endKey: string): string {
    const start = dateFromKey(startKey);
    const end = dateFromKey(endKey);
    const startLabel = start.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const endLabel = end.toLocaleDateString(undefined, {
        month: start.getMonth() === end.getMonth() ? undefined : "short",
        day: "numeric",
        year: "numeric",
    });
    return `${startLabel} – ${endLabel}`;
}

function formatWorkPeriods(value: number): string {
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function workPeriodsPlaced(plan: WeekPlan, weekStartKeyValue: string, workMinutes: number, dayCount: number): number {
    if (workMinutes <= 0) return 0;
    const start = weekStartDate(weekStartKeyValue);
    let workMs = 0;
    for (let index = 0; index < dayCount; index += 1) {
        const key = dateKey(addDays(start, index));
        for (const block of plan.blocksByDay[key] ?? []) {
            if (block.kind === "work") workMs += block.end.getTime() - block.start.getTime();
        }
    }
    return Math.round((workMs / 60_000 / workMinutes) * 10) / 10;
}

/** The viewed week kept within [current week, horizon week]; the current week wins if they cross. */
function clampViewedWeek(key: string, currentWeekKey: string, horizonWeekKey: string): string {
    if (key > horizonWeekKey) return horizonWeekKey > currentWeekKey ? horizonWeekKey : currentWeekKey;
    return key < currentWeekKey ? currentWeekKey : key;
}

export const WeekOverviewPage: React.FC<{ viewedWeekStartKey?: string }> = ({ viewedWeekStartKey: initialWeekStartKey }) => {
    const { session } = useAuth();
    const taskLinks = useMemo(
        () => (session ? new SupabaseGoogleCalendarDataAccess(supabase, session.user.id) : undefined),
        [session?.user.id],
    );
    const [viewedWeekStartKey, setViewedWeekStartKey] = useState(
        () => initialWeekStartKey ?? weekStartKey(new Date()),
    );
    const view = useWeekPlan(viewedWeekStartKey, { taskLinks });
    const currentWeekKey = weekStartKey(view.now);
    const horizonWeekKey = view.plan.horizonWeekStartKey;
    // Replanning can pull the horizon in, and the Monday rollover moves the
    // current week on; either way the viewed week stays between them.
    useEffect(() => {
        setViewedWeekStartKey((key) => clampViewedWeek(key, currentWeekKey, horizonWeekKey));
    }, [currentWeekKey, horizonWeekKey]);
    const workMinutes = useAppState().state?.settings.work_minutes ?? 0;
    const openTaskInProjects = useOpenTaskInProjects();
    return (
        <WeekOverviewContent
            view={view}
            viewedWeekStartKey={viewedWeekStartKey}
            now={view.now}
            workMinutes={workMinutes}
            onViewWeek={setViewedWeekStartKey}
            onOpenTask={openTaskInProjects}
        />
    );
};

export const WeekOverviewContent: React.FC<{
    view: WeekPlanView;
    viewedWeekStartKey: string;
    now: Date;
    workMinutes: number;
    onViewWeek?: (weekStartKey: string) => void;
    onOpenTask?: (taskId: string) => void;
}> = ({ view, viewedWeekStartKey, now, workMinutes, onViewWeek, onOpenTask }) => {
    const summary = useMemo(
        () => summarizeWeekPlan(view.plan, viewedWeekStartKey, workMinutes),
        [view.plan, viewedWeekStartKey, workMinutes],
    );
    const { state: todoState } = useTodos();
    const { state: pmState } = usePM();
    const backendTasks = useAppState().state?.tasks;
    const currentWeekKey = weekStartKey(now);
    const isCurrentWeek = viewedWeekStartKey === currentWeekKey;
    const endKey = dateKey(addDays(nextWeekStart(viewedWeekStartKey), -1));
    const elapsedDays = ((now.getDay() + 6) % 7) + 1;
    const calendarProgress = Math.round((elapsedDays / 7) * 100);
    const plannedThroughToday = workPeriodsPlaced(view.plan, viewedWeekStartKey, workMinutes, elapsedDays);
    const viewWeek = onViewWeek ?? (() => undefined);
    const openTask = onOpenTask ?? (() => undefined);

    const agenda = useMemo(
        () => buildWeekAgenda({
            weekStartKey: viewedWeekStartKey,
            now: view.now,
            plan: view.plan,
            events: view.eventsForWeek,
            busyIntervals: view.busyIntervals,
            scheduleItemBlocks: view.scheduleItemBlocks,
            scheduleItemMarkers: view.scheduleItemMarkers,
            activeWork: view.activeWork,
            workMinutes: view.settings.workMinutes,
            startOfDay: view.settings.startOfDay,
            endOfDay: view.settings.endOfDay,
        }),
        [
            viewedWeekStartKey,
            view.now,
            view.plan,
            view.eventsForWeek,
            view.busyIntervals,
            view.scheduleItemBlocks,
            view.scheduleItemMarkers,
            view.activeWork,
            view.settings.workMinutes,
            view.settings.startOfDay,
            view.settings.endOfDay,
        ],
    );

    const chipsByDay = useMemo(
        () => buildWeekDayChips({
            weekStartKey: viewedWeekStartKey,
            now,
            todos: Object.values(todoState.todos),
            todoCompletions: Object.values(todoState.completions),
            pmTasks: Object.values(pmState.tasks),
            backendTasks: backendTasks ?? {},
        }),
        [todoState.todos, todoState.completions, pmState.tasks, backendTasks, viewedWeekStartKey, now],
    );

    return (
        <div className="flex h-full min-h-0 flex-col">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-800 bg-neutral-950/80 px-4 py-3 backdrop-blur">
                <div>
                    <h1 className="text-base font-semibold">Week overview</h1>
                    <p className="text-[10px] text-neutral-500">{formatWeekRange(viewedWeekStartKey, endKey)} · Work periods</p>
                </div>
                <div className="flex flex-col items-end gap-1">
                    <WeekNav
                        viewedWeekStartKey={viewedWeekStartKey}
                        currentWeekStartKey={currentWeekKey}
                        horizonWeekStartKey={view.plan.horizonWeekStartKey}
                        onViewWeek={viewWeek}
                    />
                    {view.calendarStatus === "stale" && (
                        <CalendarStatusNotice status="stale" refreshedAt={view.refreshedAt} />
                    )}
                </div>
            </header>

            <main className="app-scrollbar min-h-0 flex-1 overflow-y-auto p-4">
                <div className="mx-auto max-w-6xl space-y-4">
                    {(view.calendarStatus === "missing" || view.calendarStatus === "not-connected") && (
                        <CalendarStatusNotice status={view.calendarStatus} refreshedAt={view.refreshedAt} />
                    )}

                    <section className="grid gap-3 sm:grid-cols-3" aria-label="Week totals">
                        <SummaryCard label="Planned" value={formatWorkPeriods(summary.planned)} detail="Work periods placed" />
                        <SummaryCard label="Late" value={summary.late} detail="Tasks with a late Work block" />
                        <SummaryCard label="Unplaced" value={summary.unplaced} detail="Tasks in the Unplaced tray" />
                    </section>

                    {isCurrentWeek && (
                        <section className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-3" aria-labelledby="week-progress-title">
                            <div className="flex items-end justify-between gap-3">
                                <div>
                                    <h2 id="week-progress-title" className="text-xs font-semibold">Week progress</h2>
                                    <p className="mt-0.5 text-[10px] text-neutral-500">
                                        {formatWorkPeriods(plannedThroughToday)} of {formatWorkPeriods(summary.planned)} Work periods placed this week fall on days through today.
                                    </p>
                                </div>
                                <div className="text-right">
                                    <span className="text-[11px] font-medium text-indigo-300">{calendarProgress}%</span>
                                    <p className="text-[10px] uppercase tracking-wide text-neutral-500">Day {elapsedDays} of 7</p>
                                </div>
                            </div>
                            <div
                                className="mt-2 h-1.5 overflow-hidden rounded-full bg-neutral-800"
                                role="progressbar"
                                aria-label="Calendar week progress"
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={calendarProgress}
                            >
                                <div className="h-full rounded-full bg-indigo-500" style={{ width: `${calendarProgress}%` }} />
                            </div>
                        </section>
                    )}

                    <WeekCalendar
                        days={agenda}
                        dayTotals={view.dayTotals}
                        todayKey={dateKey(view.now)}
                        renderDayChips={(day) => (
                            <DayChips
                                key={`${viewedWeekStartKey}:${day.dateKey}`}
                                chips={chipsByDay[day.dateKey] ?? []}
                                weekStartKey={viewedWeekStartKey}
                            />
                        )}
                    />

                    <UnplacedTray
                        unplaced={view.plan.unplaced}
                        cutOff={view.plan.cutOff}
                        currentWeekStartKey={currentWeekKey}
                        onOpenTask={openTask}
                    />
                </div>
            </main>
        </div>
    );
};

const SummaryCard: React.FC<{ label: string; value: React.ReactNode; detail: string }> = ({ label, value, detail }) => (
    <article className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-3">
        <p className="text-[10px] uppercase tracking-wide text-neutral-500">{label}</p>
        <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
        <p className="text-[10px] text-neutral-500">{detail}</p>
    </article>
);
