import React, { useMemo } from "react";
import { useAuth } from "../auth/AuthContext";
import { SupabaseGoogleCalendarDataAccess } from "../lib/data/GoogleCalendarDataAccess";
import { supabase } from "../lib/supabase";
import { dateKey, nextWeekStart, weekStartDate, weekStartKey } from "../lib/calendar/calendarWeek";
import { useAppState } from "../state/AppStateContext";
import { useWeekPlan, type WeekPlanView } from "./weekOverview/useWeekPlan";
import { summarizeWeekPlan } from "./weekOverview/weekPlanView";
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

export const WeekOverviewPage: React.FC<{ viewedWeekStartKey?: string }> = ({ viewedWeekStartKey }) => {
    const { session } = useAuth();
    const taskLinks = useMemo(
        () => (session ? new SupabaseGoogleCalendarDataAccess(supabase, session.user.id) : undefined),
        [session?.user.id],
    );
    const viewedKey = viewedWeekStartKey ?? weekStartKey(new Date());
    const view = useWeekPlan(viewedKey, { taskLinks });
    const workMinutes = useAppState().state?.settings.work_minutes ?? 0;
    return (
        <WeekOverviewContent
            view={view}
            viewedWeekStartKey={viewedKey}
            now={new Date()}
            workMinutes={workMinutes}
        />
    );
};

export const WeekOverviewContent: React.FC<{
    view: WeekPlanView;
    viewedWeekStartKey: string;
    now: Date;
    workMinutes: number;
}> = ({ view, viewedWeekStartKey, now, workMinutes }) => {
    const summary = useMemo(
        () => summarizeWeekPlan(view.plan, viewedWeekStartKey, workMinutes),
        [view.plan, viewedWeekStartKey, workMinutes],
    );
    const currentWeekKey = weekStartKey(now);
    const isCurrentWeek = viewedWeekStartKey === currentWeekKey;
    const endKey = dateKey(addDays(nextWeekStart(viewedWeekStartKey), -1));
    const elapsedDays = ((now.getDay() + 6) % 7) + 1;
    const calendarProgress = Math.round((elapsedDays / 7) * 100);
    const plannedThroughToday = workPeriodsPlaced(view.plan, viewedWeekStartKey, workMinutes, elapsedDays);

    return (
        <div className="flex h-full min-h-0 flex-col">
            <header className="flex flex-wrap items-center gap-3 border-b border-neutral-800 bg-neutral-950/80 px-4 py-3 backdrop-blur">
                <div>
                    <h1 className="text-base font-semibold">Week overview</h1>
                    <p className="text-[10px] text-neutral-500">{formatWeekRange(viewedWeekStartKey, endKey)} · Work periods</p>
                </div>
            </header>

            <main className="app-scrollbar min-h-0 flex-1 overflow-y-auto p-4">
                <div className="mx-auto max-w-6xl space-y-4">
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
