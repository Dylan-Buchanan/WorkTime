import { windowStartedAt } from "../engine/core";
import type { ActiveTimer, PMTask } from "../../state/types";

export function applyWorkStart(task: PMTask, nowIso: string): PMTask {
    const status = task.status === "Backlog" || task.status === "Next" ? "In Progress" : task.status;
    if (status === task.status && task.waiting == null) return task;
    return { ...task, status, waiting: null, updatedAt: nowIso };
}

export function findPMTaskByAppTaskId(tasks: Readonly<Record<string, PMTask>>, appTaskId: string): PMTask | null {
    const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
    return Object.values(tasks)
        .filter((task) => task.appTaskId === appTaskId)
        .sort((a, b) =>
            Number(a.isArchived) - Number(b.isArchived) ||
            a.sortOrder - b.sortOrder ||
            compareText(a.createdAt, b.createdAt) ||
            compareText(a.id, b.id)
        )[0] ?? null;
}

/** Project Manager Tasks whose appTaskId points at no existing timer Task. */
export function findPMTasksWithMissingAppTask(
    pmTasks: Readonly<Record<string, PMTask>>,
    timerTasks: Readonly<Record<string, { id: string }>>,
): PMTask[] {
    const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
    return Object.values(pmTasks)
        .filter((task) => !!task.appTaskId && !timerTasks[task.appTaskId] && !Object.values(timerTasks).some((candidate) => candidate.id === task.appTaskId))
        .sort((a, b) => compareText(a.id, b.id));
}

let syncBridgeMounts = 0;

/** Tracks mounted StateSyncBridge instances so the handoff sheet can tell whether load repair is active. */
export function registerSyncBridgeMount(): () => void {
    syncBridgeMounts += 1;
    return () => { syncBridgeMounts = Math.max(0, syncBridgeMounts - 1); };
}

export function isSyncBridgeMounted(): boolean {
    return syncBridgeMounts > 0;
}

export function workOccupantKey(timer: ActiveTimer | null): string | null {
    return timer?.kind === "Work" ? `${timer.task_id}|${windowStartedAt(timer)}` : null;
}
