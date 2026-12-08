import React from "react";
import { dateKey, weekStartDate } from "../../lib/calendar/calendarWeek";

function shiftWeek(key: string, weeks: number): string {
    const date = weekStartDate(key);
    date.setDate(date.getDate() + weeks * 7);
    return dateKey(date);
}

function formatWeekStart(key: string): string {
    return weekStartDate(key).toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
    });
}

const arrowButtonClass = "inline-flex h-7 w-7 items-center justify-center rounded border border-neutral-700 text-sm text-neutral-300 transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40";

export interface WeekNavProps {
    viewedWeekStartKey: string;
    currentWeekStartKey: string;
    horizonWeekStartKey: string;
    onViewWeek: (weekStartKey: string) => void;
}

/** Steps the viewed week between the current week and the plan's horizon week. */
export const WeekNav: React.FC<WeekNavProps> = ({
    viewedWeekStartKey,
    currentWeekStartKey,
    horizonWeekStartKey,
    onViewWeek,
}) => {
    const isCurrentWeek = viewedWeekStartKey === currentWeekStartKey;
    const canGoBack = viewedWeekStartKey > currentWeekStartKey;
    const canGoForward = viewedWeekStartKey < horizonWeekStartKey;

    return (
        <nav aria-label="Week navigation" className="flex flex-wrap items-center justify-end gap-2">
            <button
                type="button"
                aria-label="Previous week"
                className={arrowButtonClass}
                disabled={!canGoBack}
                onClick={() => onViewWeek(shiftWeek(viewedWeekStartKey, -1))}
            >
                ‹
            </button>
            <span className="min-w-[8.5rem] text-center text-xs font-medium text-neutral-200">
                Week of {formatWeekStart(viewedWeekStartKey)}
            </span>
            <button
                type="button"
                aria-label="Next week"
                className={arrowButtonClass}
                disabled={!canGoForward}
                onClick={() => onViewWeek(shiftWeek(viewedWeekStartKey, 1))}
            >
                ›
            </button>
            {!isCurrentWeek && (
                <button
                    type="button"
                    className="rounded border border-neutral-700 px-2 py-1 text-[11px] text-neutral-300 transition hover:bg-neutral-800"
                    onClick={() => onViewWeek(currentWeekStartKey)}
                >
                    This week
                </button>
            )}
        </nav>
    );
};
