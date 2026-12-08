import React from "react";
import type { WeekPlanView } from "./useWeekPlan";

function formatRefreshedAt(refreshedAt: string | null): string | null {
    if (!refreshedAt) return null;
    const date = new Date(refreshedAt);
    if (!Number.isFinite(date.getTime())) return null;
    const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
    const time = date.toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    });
    return `${weekday} ${time}`;
}

export interface CalendarStatusNoticeProps {
    status: WeekPlanView["calendarStatus"];
    refreshedAt: string | null;
}

/** Tells the user how fresh the calendar data behind the plan is. */
export const CalendarStatusNotice: React.FC<CalendarStatusNoticeProps> = ({ status, refreshedAt }) => {
    if (status === "stale") {
        return (
            <p className="text-[10px] text-neutral-500">
                Calendar as of {formatRefreshedAt(refreshedAt) ?? "unknown"}
            </p>
        );
    }
    if (status === "missing") {
        return (
            <div
                role="status"
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
            >
                Calendar events unavailable — plan may overlap meetings
            </div>
        );
    }
    if (status === "not-connected") {
        return (
            <p className="text-[11px] text-neutral-500">
                Connect Google Calendar in Integrations to plan around meetings
            </p>
        );
    }
    return null;
};
