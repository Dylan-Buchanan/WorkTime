import { elapsedTimerSecs } from "./engine/core";
import { ActiveTimer, PMTask, Project, Task } from "../state/types";
import { isProjectWorkableOnDate, type ProjectSchedule } from "./projectSchedule";

export const EPSILON = 1e-3;

export function formatMs(ms: number): string {
    const total = Math.floor(ms / 1000);
    const m = Math.floor(total / 60)
        .toString()
        .padStart(2, "0");
    const s = (total % 60).toString().padStart(2, "0");
    return `${m}:${s}`;
}

export function toLocalDateKey(date: Date): string {
    const offset = date.getTimezoneOffset();
    const adjusted = new Date(date.getTime() - offset * 60000);
    return adjusted.toISOString().slice(0, 10);
}

export function parseDueDateKey(raw?: string | null): string | null {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return toLocalDateKey(parsed);
}

export interface LocalWeekWindow {
    startKey: string;
    endKey: string;
}

/** Returns the local Monday-through-Sunday window containing `reference`. */
export function getLocalWeekWindow(reference: Date): LocalWeekWindow {
    const start = new Date(reference);
    start.setHours(0, 0, 0, 0);
    const daysSinceMonday = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - daysSinceMonday);
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    return { startKey: toLocalDateKey(start), endKey: toLocalDateKey(end) };
}

export interface ProjectionBacklogTask {
    dueDate?: string | null;
    remainingPomodoros: number;
    projectId: string | null;
}

export type DueScope = "due" | "unscheduled" | "thisWeek" | "future";

export interface ProjectionEligibilityInput {
    pmTasks: readonly PMTask[];
    backendTasks: Readonly<Record<string, Task>>;
    projects: Readonly<Record<string, Project>>;
    /** Backend task id of the work timer currently running, if any. */
    activeWorkTaskId?: string | null;
    /** Fraction (0-1) of the running work timer already elapsed. */
    activeWorkFraction?: number;
}

export interface EligibleProjectionTask {
    task: PMTask;
    dueDate: string | null;
    dueKey: string | null;
    projectId: string | null;
    estimatePomos: number;
    workedPomos: number;
    remainingPomodoros: number;
    isActive: boolean;
}

/**
 * Computes eligible remaining work before applying the daily and weekly scopes.
 */
export function collectEligibleProjectionTasks(input: ProjectionEligibilityInput): EligibleProjectionTask[] {
    const activeFractionRaw = input.activeWorkFraction;
    const activeFraction = typeof activeFractionRaw === "number" && Number.isFinite(activeFractionRaw)
        ? Math.min(1, Math.max(0, activeFractionRaw))
        : 0;
    const eligible: EligibleProjectionTask[] = [];

    for (const pmTask of input.pmTasks) {
        if (pmTask.isArchived) continue;
        if (pmTask.status === "Done") continue;

        const backendTask = pmTask.appTaskId ? input.backendTasks[pmTask.appTaskId] : undefined;
        if (backendTask?.completed_at) continue;
        const estimate = typeof pmTask.estimatePomos === "number" ? pmTask.estimatePomos : (backendTask?.target_pomodoros ?? 0);
        if (!Number.isFinite(estimate) || estimate <= EPSILON) continue;

        let worked = backendTask?.completed_pomodoros ?? 0;
        if (pmTask.workedPomos !== undefined) {
            worked = Math.max(worked, pmTask.workedPomos);
        }

        const isActive = Boolean(pmTask.appTaskId) && pmTask.appTaskId === input.activeWorkTaskId;
        if (isActive) {
            worked = Math.max(worked, (backendTask?.completed_pomodoros ?? 0) + activeFraction);
        }

        const estimatedRemaining = estimate - worked;
        const remaining = estimatedRemaining > EPSILON ? estimatedRemaining : 1;
        const projectId = pmTask.projectId && input.projects[pmTask.projectId] ? pmTask.projectId : null;
        eligible.push({
            task: pmTask,
            dueDate: pmTask.dueDate ?? null,
            dueKey: parseDueDateKey(pmTask.dueDate),
            projectId,
            estimatePomos: estimate,
            workedPomos: worked,
            remainingPomodoros: remaining,
            isActive,
        });
    }

    return eligible;
}

function dueScopeFor(dueKey: string | null, todayKey: string, weekEndKey: string): DueScope {
    if (!dueKey) return "unscheduled";
    if (dueKey <= todayKey) return "due";
    if (dueKey <= weekEndKey) return "thisWeek";
    return "future";
}

/** Classify a due date into the same buckets `buildProjectionBacklogs` uses. */
export function classifyDueScope(dueDate: string | null | undefined, reference: Date): DueScope {
    return dueScopeFor(
        parseDueDateKey(dueDate),
        toLocalDateKey(reference),
        getLocalWeekWindow(reference).endKey,
    );
}

/** Today and the daily projection use the same due-date and project schedule rules. */
export function getDailyProjectionScope(
    scope: DueScope,
    project: Partial<ProjectSchedule> | undefined,
    reference: Date,
): "due" | "unscheduled" | null {
    if (scope !== "due" && scope !== "unscheduled") return null;
    if (project && !isProjectWorkableOnDate(project, reference)) return null;
    return scope;
}

export interface ProjectionBacklog {
    totalPomodoros: number;
    dueTodayOrOverduePomodoros: number;
    unscheduledPomodoros: number;
    dueThisWeekPomodoros: number;
    excludedFuturePomodoros: number;
    remainingByProject: Map<string | null, number>;
}

export interface ProjectionBacklogs {
    daily: ProjectionBacklog;
    weekly: ProjectionBacklog;
}

function emptyProjectionBacklog(): ProjectionBacklog {
    return {
        totalPomodoros: 0,
        dueTodayOrOverduePomodoros: 0,
        unscheduledPomodoros: 0,
        dueThisWeekPomodoros: 0,
        excludedFuturePomodoros: 0,
        remainingByProject: new Map(),
    };
}

function addToBacklog(backlog: ProjectionBacklog, task: ProjectionBacklogTask, category: "due" | "unscheduled" | "thisWeek") {
    backlog.totalPomodoros += task.remainingPomodoros;
    if (category === "due") backlog.dueTodayOrOverduePomodoros += task.remainingPomodoros;
    if (category === "unscheduled") backlog.unscheduledPomodoros += task.remainingPomodoros;
    if (category === "thisWeek") backlog.dueThisWeekPomodoros += task.remainingPomodoros;
    backlog.remainingByProject.set(task.projectId, (backlog.remainingByProject.get(task.projectId) ?? 0) + task.remainingPomodoros);
}

/**
 * Builds daily and ISO-week projection backlogs from already-eligible task work.
 * The caller supplies the reference date so the computation has no wall-clock dependency.
 */
export function buildProjectionBacklogs(
    tasks: readonly ProjectionBacklogTask[],
    reference: Date,
    projects: Readonly<Record<string, Partial<ProjectSchedule>>>,
): ProjectionBacklogs {
    const daily = emptyProjectionBacklog();
    const weekly = emptyProjectionBacklog();
    const todayKey = toLocalDateKey(reference);
    const { endKey: weekEndKey } = getLocalWeekWindow(reference);

    for (const task of tasks) {
        if (!Number.isFinite(task.remainingPomodoros) || task.remainingPomodoros <= EPSILON) continue;
        const scope = dueScopeFor(parseDueDateKey(task.dueDate), todayKey, weekEndKey);
        const project = task.projectId ? projects[task.projectId] : undefined;
        const dailyScope = getDailyProjectionScope(scope, project, reference);
        if (dailyScope) {
            addToBacklog(daily, task, dailyScope);
        }
        if (scope === "thisWeek" || scope === "future") {
            daily.excludedFuturePomodoros += task.remainingPomodoros;
        }
        if (scope === "future") {
            weekly.excludedFuturePomodoros += task.remainingPomodoros;
        } else {
            addToBacklog(weekly, task, scope);
        }
    }

    return { daily, weekly };
}

export function formatPomodoroCount(value: number): string {
    if (!Number.isFinite(value) || value <= EPSILON) return "0p";
    if (Math.abs(value - Math.round(value)) < 0.05) {
        return `${Math.round(value)}p`;
    }
    return `${value.toFixed(1)}p`;
}

/** Whole Work periods as UI copy: 1 → "1 work period", 2.4 → "3 work periods". */
export function formatWorkPeriodCount(value: number): string {
    const whole = Number.isFinite(value) && value > EPSILON ? Math.ceil(value) : 0;
    return `${whole} ${whole === 1 ? "work period" : "work periods"}`;
}

/** "2 of 5 work periods left", for rows that show remaining work against an estimate. */
export function formatWorkPeriodProgress(remaining: number, estimate: number): string {
    const left = Number.isFinite(remaining) && remaining > EPSILON
        ? (Math.abs(remaining - Math.round(remaining)) < 0.05 ? `${Math.round(remaining)}` : remaining.toFixed(1))
        : "0";
    const total = Number.isFinite(estimate) && estimate > EPSILON ? Math.ceil(estimate) : 0;
    return `${left} of ${total} ${total === 1 ? "work period" : "work periods"} left`;
}

export function formatDurationMinutes(totalMinutes: number): string {
    if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return "0m";
    const rounded = Math.max(1, Math.round(totalMinutes));
    const hours = Math.floor(rounded / 60);
    const minutes = rounded % 60;
    if (hours > 0) {
        return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
    }
    return `${minutes}m`;
}

/** Milliseconds remaining on a timer at a given wall-clock time. */
export function computeRemainingMs(timer: ActiveTimer | null | undefined, nowMs: number): number {
    if (!timer) return 0;
    if (timer.paused) {
        return (timer.paused_remaining_secs || 0) * 1000;
    }
    const end = new Date(timer.ends_at).getTime();
    return Math.max(0, end - nowMs);
}

/** Total planned seconds for a timer (falls back to end-start span). */
export function computePlannedSecs(timer: ActiveTimer | null | undefined): number {
    if (!timer) return 0;
    return timer.planned_secs || (new Date(timer.ends_at).getTime() - new Date(timer.started_at).getTime()) / 1000;
}

/**
 * Active elapsed seconds, honoring pause/resume `accumulated_secs` semantics.
 * When paused, the current run segment is frozen and only accumulated time counts.
 */
export function computeElapsedSecs(timer: ActiveTimer | null | undefined, nowMs: number, plannedSecs: number): number {
    if (!timer) return 0;
    const accumulated = timer.accumulated_secs || 0;
    if (timer.paused) {
        return accumulated;
    }
    const start = new Date(timer.started_at).getTime();
    return Math.min(plannedSecs, accumulated + Math.max(0, nowMs - start) / 1000);
}

export function computeActiveFractionComplete(timer: ActiveTimer | null | undefined, nowMs: number, workMinutesSetting: number): number {
    if (!timer || timer.kind !== "Work") return 0;
    const workSecs = workMinutesSetting * 60;
    if (workSecs <= 0) return 0;
    // Outgoing segments are already banked on a switch. Only this occupant's
    // elapsed segment belongs in task progress and remaining-work projections.
    return Math.min(1, Math.max(0, elapsedTimerSecs(timer, new Date(nowMs)) / workSecs));
}
