import React from "react";
import { weekStartDate, weekStartKey } from "../../lib/calendar/calendarWeek";
import type { AgendaDay } from "../../lib/weekAgenda";
import type { WeekPlanView } from "./useWeekPlan";
import { AgendaItemView } from "./AgendaEntryView";
import { AgendaTooltip, useAgendaTooltip } from "./AgendaTooltip";
import { useOpenTaskInProjects } from "./useOpenTaskInProjects";
import { dayParts, formatFreeMinutes, formatWorkPeriods } from "./agendaStyles";

export interface WeekCalendarProps {
    days: AgendaDay[];
    dayTotals: WeekPlanView["dayTotals"];
    todayKey?: string;
    /** Extra day-level chips (F-011) rendered after the all-day event chips. */
    renderDayChips?: (day: AgendaDay) => React.ReactNode;
}

const NowLine: React.FC = () => (
    <div role="separator" aria-label="Current time" className="flex items-center gap-1.5 py-0.5">
        <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
        <span aria-hidden="true" className="h-px flex-1 bg-red-500" />
        <span className="shrink-0 rounded-sm bg-red-600 px-1 text-[8px] font-semibold leading-[13px] text-white">
            Now
        </span>
    </div>
);

/**
 * Seven Mon–Sun agenda columns. Every column shows its header totals, its chip
 * row and the entries of the day's agenda model, with the now line and past
 * entries dimmed where the model says so.
 */
export const WeekCalendar: React.FC<WeekCalendarProps> = ({ days, dayTotals, todayKey, renderDayChips }) => {
    const openTask = useOpenTaskInProjects();
    const { tooltip, bind } = useAgendaTooltip();
    const viewedWeekStart = days[0] ? weekStartKey(weekStartDate(days[0].dateKey)) : null;
    const isCurrentWeek = todayKey !== undefined && viewedWeekStart === weekStartKey(weekStartDate(todayKey));

    return (
        <div className="overflow-x-auto">
            <div className="grid min-w-[900px] grid-cols-7 gap-1.5" role="group" aria-label="Week calendar">
                {days.map((day) => {
                    const totals = dayTotals[day.dateKey] ?? { workPeriods: 0, freeMinutes: 0 };
                    const { weekday, day: dayNumber } = dayParts(day.dateKey);
                    const isToday = day.dateKey === todayKey;
                    const isPast = isCurrentWeek && todayKey !== undefined && day.dateKey < todayKey;

                    return (
                        <section
                            key={day.dateKey}
                            aria-label={`${weekday} ${dayNumber}`}
                            className={`rounded-lg border p-1.5 ${
                                isToday
                                    ? "border-indigo-500/60 bg-indigo-500/[0.07]"
                                    : "border-neutral-800 bg-neutral-900/40"
                            }${isPast ? " opacity-50" : ""}`}
                        >
                            <header className="mb-1 px-0.5">
                                <div className="flex items-baseline gap-1.5">
                                    <h2 className={`text-[11px] font-semibold ${isToday ? "text-indigo-300" : "text-neutral-200"}`}>
                                        {weekday}
                                    </h2>
                                    <span className="text-[10px] text-neutral-500">{dayNumber}</span>
                                    {isToday && (
                                        <span className="rounded bg-indigo-500/20 px-1 text-[8px] font-medium text-indigo-200">
                                            Today
                                        </span>
                                    )}
                                </div>
                                <p className="text-[9px] text-neutral-500">
                                    {formatWorkPeriods(totals.workPeriods)} WP · {formatFreeMinutes(totals.freeMinutes)} free
                                </p>
                            </header>

                            <div
                                role="group"
                                aria-label={`${weekday} chips`}
                                className="mb-1 flex min-h-[18px] flex-wrap items-center gap-1 px-0.5"
                            >
                                {day.allDayEvents.map((event) => (
                                    <span
                                        key={event.id}
                                        className="max-w-full truncate rounded-sm bg-neutral-700 px-1.5 text-[9px] leading-4 text-neutral-100"
                                        title={event.title}
                                    >
                                        {event.title}
                                    </span>
                                ))}
                                {renderDayChips?.(day)}
                            </div>

                            <div className="space-y-1">
                                {day.items.map((item, index) => (
                                    <React.Fragment key={item.id}>
                                        {day.nowIndex === index && <NowLine />}
                                        <AgendaItemView item={item} bindTooltip={bind} onOpenTask={openTask} />
                                    </React.Fragment>
                                ))}
                                {day.nowIndex !== null && day.nowIndex >= day.items.length && <NowLine />}
                            </div>
                        </section>
                    );
                })}
            </div>
            <AgendaTooltip tooltip={tooltip} />
        </div>
    );
};
