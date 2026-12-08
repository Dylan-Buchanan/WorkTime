import type { CSSProperties } from "react";
import type { PetActivityType } from "../../state/types";
import { formatDurationMinutes } from "../../lib/timer";
import { weekStartDate } from "../../lib/calendar/calendarWeek";

/** Theme-relative neutral used when a Project or its colour is unknown. */
export const NEUTRAL_PROJECT_COLOUR = "var(--color-neutral-500)";

/** A Project's colour, or the theme-relative neutral fallback. */
export function projectAccentColour(color: string | null | undefined): string {
    return color && color.trim().length > 0 ? color : NEUTRAL_PROJECT_COLOUR;
}

/** Tinted fill and 3 px left edge for a Work block. */
export function workEntryStyle(color: string | null | undefined): CSSProperties {
    const accent = projectAccentColour(color);
    return {
        backgroundColor: `color-mix(in srgb, ${accent} 16%, transparent)`,
        borderLeft: `3px solid ${accent}`,
    };
}

/** The Task title colour of a Work block. */
export function workTitleStyle(color: string | null | undefined): CSSProperties {
    return { color: projectAccentColour(color) };
}

/** Red inset outline for a Late Work block. */
export const LATE_OUTLINE_STYLE: CSSProperties = {
    boxShadow: "inset 0 0 0 1.5px var(--color-red-500)",
};

export const WORK_ENTRY_CLASS =
    "relative block w-full min-w-0 overflow-hidden rounded-[5px] px-1.5 py-1 text-left transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-400";

export const NEUTRAL_ENTRY_CLASS =
    "block w-full min-w-0 rounded-[5px] border border-neutral-700 bg-neutral-800 px-1.5 py-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-400";

export const AMBER_ENTRY_CLASS =
    "block w-full min-w-0 rounded-[5px] border-l-[3px] border-amber-500 bg-amber-500/15 px-1.5 py-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-400";

export const PAST_ENTRY_CLASS = "opacity-50";

/** `HH:MM` in local wall-clock time. */
export function formatTime(date: Date): string {
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return `${hours}:${minutes}`;
}

export function formatTimeRange(start: Date, end: Date): string {
    return `${formatTime(start)}–${formatTime(end)}`;
}

/** Work periods always read to one decimal place, e.g. `3.0`. */
export function formatWorkPeriods(value: number): string {
    return (Number.isFinite(value) ? value : 0).toFixed(1);
}

export function formatFreeMinutes(minutes: number): string {
    return formatDurationMinutes(minutes);
}

/** Weekday and day number for a column header, e.g. `Mon` and `7`. */
export function dayParts(dateKey: string): { weekday: string; day: string } {
    const date = weekStartDate(dateKey);
    return {
        weekday: date.toLocaleDateString(undefined, { weekday: "short" }),
        day: String(date.getDate()),
    };
}

/** A Task due date for a tooltip row, or an em dash when it has none. */
export function formatDueDate(value: string | undefined): string {
    if (!value) return "—";
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (!match) return value;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** A Schedule item's Care activity, e.g. `potty` reads `Potty`. */
export function careActivityLabel(activityType: PetActivityType): string {
    return activityType.charAt(0).toUpperCase() + activityType.slice(1);
}
