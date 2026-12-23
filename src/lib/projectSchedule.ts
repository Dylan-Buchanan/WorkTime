import type { Project, WorkableWeekday } from "../state/types";
import { DEFAULT_WORKING_HOURS, resolveWorkingWindow } from "./workingHours";

export const DEFAULT_WORKABLE_START = "09:00";
export const DEFAULT_WORKABLE_END = "17:00";
export const DEFAULT_WORKABLE_DAYS: WorkableWeekday[] = [1, 2, 3, 4, 5];
export const MIN_WORKABLE_MINUTES = 10;

const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export type ProjectSchedule = Pick<Project, "workableStart" | "workableEnd" | "workableDays">;

export function isWallClockTime(value: unknown): value is string {
    return typeof value === "string" && TIME_PATTERN.test(value);
}

function minutes(value: string): number {
    const [hours, mins] = value.split(":").map(Number);
    return hours * 60 + mins;
}

export function normalizeProjectSchedule(value: Partial<ProjectSchedule> | null | undefined): ProjectSchedule {
    const proposedStart = isWallClockTime(value?.workableStart) ? value.workableStart : DEFAULT_WORKABLE_START;
    const proposedEnd = isWallClockTime(value?.workableEnd) ? value.workableEnd : DEFAULT_WORKABLE_END;
    const validWindow = minutes(proposedStart) < minutes(proposedEnd);
    const workableDays = Array.isArray(value?.workableDays)
        ? [...new Set(value.workableDays.filter((day): day is WorkableWeekday => Number.isInteger(day) && day >= 0 && day <= 6))].sort((a, b) => a - b)
        : [];

    return {
        workableStart: validWindow ? proposedStart : DEFAULT_WORKABLE_START,
        workableEnd: validWindow ? proposedEnd : DEFAULT_WORKABLE_END,
        workableDays: workableDays.length > 0 ? workableDays : [...DEFAULT_WORKABLE_DAYS],
    };
}

export function isProjectWorkableOnDate(project: Partial<ProjectSchedule>, reference: Date): boolean {
    return normalizeProjectSchedule(project).workableDays.includes(reference.getDay() as WorkableWeekday);
}

export function formatScheduleTime(value: string): string {
    const [hours, minutes] = value.split(":").map(Number);
    const period = hours >= 12 ? "PM" : "AM";
    const displayHours = hours % 12 || 12;
    return `${displayHours}:${String(minutes).padStart(2, "0")} ${period}`;
}

/** A Project is workable now on a workable day, at or after its start, and with at least 10 minutes before its end. */
export function isProjectWorkableNow(project: Partial<ProjectSchedule>, reference: Date): boolean {
    if (!isProjectWorkableOnDate(project, reference)) return false;
    const schedule = normalizeProjectSchedule(project);
    const window = resolveWorkingWindow(
        reference,
        schedule.workableStart,
        schedule.workableEnd,
        DEFAULT_WORKING_HOURS,
    );
    const refMs = reference.getTime();
    return refMs >= window.start && window.end - refMs >= MIN_WORKABLE_MINUTES * 60_000;
}
