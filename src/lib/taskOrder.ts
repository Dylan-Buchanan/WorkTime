import type { PMTask, Project, TaskPriority, TaskStatus } from "../state/types";
import { waitingOf } from "./pm/waiting";
import { parseDueDateKey } from "./timer";

/** Shared High/Medium/Low order used by the task panel, What's next, and the Week calendar. */
export const TASK_PRIORITY_RANK: Readonly<Record<TaskPriority, number>> = {
    High: 0,
    Medium: 1,
    Low: 2,
};

export const MISSING_TASK_PRIORITY_RANK = 3;

export function taskPriorityRank(task: Pick<PMTask, "priority"> | undefined): number {
    if (!task) return MISSING_TASK_PRIORITY_RANK;
    return TASK_PRIORITY_RANK[task.priority] ?? MISSING_TASK_PRIORITY_RANK;
}

/**
 * Remaining Work periods of a Task: `ceil(estimate − worked)`, at least 1.
 * A missing or non-positive Estimate counts as 1, and a negative worked count
 * counts as 0. Mirrors `remainingPomodoros` in the Week overview.
 */
export function remainingWorkPeriods(task: PMTask): number {
    const estimate = typeof task.estimatePomos === "number" && Number.isFinite(task.estimatePomos) && task.estimatePomos > 0
        ? task.estimatePomos
        : 1;
    const worked = typeof task.workedPomos === "number" && Number.isFinite(task.workedPomos)
        ? Math.max(0, task.workedPomos)
        : 0;
    return Math.max(1, Math.ceil(estimate - worked));
}

/**
 * Sums `remainingWorkPeriods` per Project, ignoring Blocked, Waiting, Done, and
 * Archived Tasks. Returns a map of projectId to remaining Work periods, used as
 * the Week order tie-break within equal Project priority.
 */
export function projectRemainingWorkPeriods(tasks: readonly PMTask[]): Map<string, number> {
    const remaining = new Map<string, number>();
    for (const task of tasks) {
        if (!task.projectId) continue;
        if (task.isArchived || task.status === "Blocked" || task.status === "Done" || waitingOf(task) !== null) continue;
        remaining.set(task.projectId, (remaining.get(task.projectId) ?? 0) + remainingWorkPeriods(task));
    }
    return remaining;
}

/** Status order shared by the Week calendar and What's next: In Progress, Next, Backlog, Blocked, Done. */
const WEEK_STATUS_RANK: Readonly<Record<TaskStatus, number>> = {
    "In Progress": 0,
    Next: 1,
    Backlog: 2,
    Blocked: 3,
    Done: 4,
};

const MISSING_WEEK_STATUS_RANK = 5;

export function weekStatusRank(task: Pick<PMTask, "status">): number {
    return WEEK_STATUS_RANK[task.status] ?? MISSING_WEEK_STATUS_RANK;
}

/**
 * Per-sort inputs built once by `sortTasksForWeek`: the Projects record and each
 * Project's remaining Work periods for the Project-priority tie-break.
 */
export interface WeekTaskSortContext {
    readonly projects: Readonly<Record<string, Project>>;
    readonly remainingWorkByProject: ReadonlyMap<string, number>;
}

/**
 * The Project's priority when it is a live, prioritised Project; otherwise
 * undefined, which sorts after every prioritised Project.
 */
export function projectPriorityOf(task: Pick<PMTask, "projectId">, projects: Readonly<Record<string, Project>>): number | undefined {
    if (!task.projectId) return undefined;
    const project = projects[task.projectId];
    if (!project || project.isArchived) return undefined;
    return typeof project.priority === "number" ? project.priority : undefined;
}

function projectRemainingOf(task: PMTask, context: WeekTaskSortContext): number {
    if (!task.projectId) return 0;
    return context.remainingWorkByProject.get(task.projectId) ?? 0;
}

function compareWeekStatus(a: PMTask, b: PMTask): number {
    const delta = weekStatusRank(a) - weekStatusRank(b);
    return delta !== 0 ? delta : 0;
}

/** Project priority first, then the Project with fewer remaining Work periods. */
function compareProjectPriority(a: PMTask, b: PMTask, context: WeekTaskSortContext): number {
    const priorityA = projectPriorityOf(a, context.projects);
    const priorityB = projectPriorityOf(b, context.projects);
    if (priorityA === undefined && priorityB === undefined) {
        const remainingDelta = projectRemainingOf(a, context) - projectRemainingOf(b, context);
        return remainingDelta !== 0 ? remainingDelta : 0;
    }
    if (priorityA === undefined) return 1;
    if (priorityB === undefined) return -1;
    if (priorityA !== priorityB) return priorityA - priorityB;
    const remainingDelta = projectRemainingOf(a, context) - projectRemainingOf(b, context);
    return remainingDelta !== 0 ? remainingDelta : 0;
}

function compareDueDates(a: PMTask, b: PMTask): number {
    const keyA = parseDueDateKey(a.dueDate);
    const keyB = parseDueDateKey(b.dueDate);
    if (keyA === keyB) return 0;
    if (keyA === null) return 1;
    if (keyB === null) return -1;
    return keyA < keyB ? -1 : 1;
}

/** Manual order: position, then oldest, then id. */
export function compareManualOrder(a: PMTask, b: PMTask): number {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    if (a.id === b.id) return 0;
    return a.id < b.id ? -1 : 1;
}

/** The position that puts a Task at the bottom of a Status. */
export function bottomPosition(tasks: Readonly<Record<string, PMTask>>, status: TaskStatus, exceptId?: string): number {
    let highest: number | undefined;
    for (const task of Object.values(tasks)) {
        if (task.status !== status || task.id === exceptId) continue;
        if (highest === undefined || task.sortOrder > highest) highest = task.sortOrder;
    }
    return highest === undefined ? 0 : highest + 1;
}

function compareStableTiebreak(a: PMTask, b: PMTask): number {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const titleA = a.title.toLowerCase();
    const titleB = b.title.toLowerCase();
    if (titleA !== titleB) return titleA < titleB ? -1 : 1;
    if (a.id === b.id) return 0;
    return a.id < b.id ? -1 : 1;
}

/**
 * Week calendar Task order, the **Week order** from `GLOSSARY.md`: Project
 * priority, then the Project with fewer remaining Work periods, then Status,
 * Task priority, due date, then manual order, title, and id.
 */
export function compareWeekTasks(a: PMTask, b: PMTask, context: WeekTaskSortContext): number {
    const projectDelta = compareProjectPriority(a, b, context);
    if (projectDelta !== 0) return projectDelta;

    const statusDelta = compareWeekStatus(a, b);
    if (statusDelta !== 0) return statusDelta;

    const priorityDelta = taskPriorityRank(a) - taskPriorityRank(b);
    if (priorityDelta !== 0) return priorityDelta;

    const dueDelta = compareDueDates(a, b);
    if (dueDelta !== 0) return dueDelta;

    return compareStableTiebreak(a, b);
}

/** Returns a new Week-calendar Task order and leaves the input array untouched. */
export function sortTasksForWeek(tasks: readonly PMTask[], projects: Readonly<Record<string, Project>>): PMTask[] {
    const context: WeekTaskSortContext = {
        projects,
        remainingWorkByProject: projectRemainingWorkPeriods(tasks),
    };
    return [...tasks].sort((a, b) => compareWeekTasks(a, b, context));
}
