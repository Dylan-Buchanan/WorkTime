import type { PMTask, PomodoroLogEntry, Project, Task } from "../../state/types";
import type { Todo } from "../todos";
import type { ResumeNote } from "../resume";
import { compareTimestamps } from "../data/sync/timestamps";

export interface DuplicateState {
    tasks: Record<string, Task>;
    pmTasks: Record<string, PMTask>;
    projects: Record<string, Project>;
    logs: readonly PomodoroLogEntry[];
    todos: Record<string, Todo>;
    resumeNotes?: Record<string, ResumeNote>;
}

export interface DuplicateMember {
    pmTaskId: string;
    appTaskId: string | null;
    title: string;
    projectName: string | null;
    workedPomos: number;
    timeSpentMinutes: number;
    lastWorkedAt: string | null;
    createdAt: string;
    estimatePomos: number | null;
    hasResumeNote: boolean;
    isDone: boolean;
}

export interface DuplicateGroup {
    key: string;
    members: DuplicateMember[];
}

function normalizeTitle(title: string): string {
    return (title ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function utcDay(value: string): string | null {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function noteKey(task: PMTask) {
    return task.appTaskId ?? task.id;
}

export function findDuplicateGroups(state: DuplicateState): DuplicateGroup[] {
    const buckets = new Map<string, PMTask[]>();
    for (const task of Object.values(state.pmTasks)) {
        if (task.isArchived) continue;
        let key: string;
        if (task.appTaskId != null) {
            if (state.tasks[task.appTaskId]?.archived) continue;
            key = JSON.stringify([task.appTaskId]);
        } else {
            const day = utcDay(task.createdAt);
            if (!day) continue;
            key = JSON.stringify([task.projectId, normalizeTitle(task.title), day]);
        }
        const bucket = buckets.get(key);
        if (bucket) bucket.push(task);
        else buckets.set(key, [task]);
    }

    const groups: DuplicateGroup[] = [];
    for (const [identity, tasks] of buckets) {
        if (tasks.length < 2) continue;
        // A new member arriving during review must never be archived unseen.
        const key = JSON.stringify([identity, tasks.map(task => task.id).sort()]);
        const members = tasks.map(task => ({
            pmTaskId: task.id,
            appTaskId: task.appTaskId ?? null,
            title: task.title,
            projectName: task.projectId ? state.projects[task.projectId]?.name ?? null : null,
            workedPomos: task.workedPomos ?? 0,
            timeSpentMinutes: task.timeSpentMinutes,
            lastWorkedAt: task.lastWorkedAt ?? null,
            createdAt: task.createdAt,
            estimatePomos: task.estimatePomos ?? null,
            hasResumeNote: !!state.resumeNotes?.[noteKey(task)],
            isDone: task.status === "Done",
        }));
        groups.push({ key, members });
    }
    return groups;
}

export function resolveDuplicateGroup(state: DuplicateState, groupKey: string, keeperId: string) {
    const group = findDuplicateGroups(state).find(group => group.key === groupKey);
    if (!group?.members.some(member => member.pmTaskId === keeperId)) {
        throw new Error("These Tasks changed. Review the possible duplicates again.");
    }
    const pmTasks = { ...state.pmTasks };
    const keeper = { ...pmTasks[keeperId] };
    pmTasks[keeperId] = keeper;
    const resumeNotes = { ...state.resumeNotes };
    const key = noteKey(keeper);
    for (const { pmTaskId } of group.members) {
        if (pmTaskId === keeperId) continue;
        const other = pmTasks[pmTaskId];
        pmTasks[pmTaskId] = { ...other, isArchived: true };
        // Linked members already reflect the same Work periods and share all timer references.
        if (keeper.appTaskId == null) {
            keeper.workedPomos = (keeper.workedPomos ?? 0) + (other.workedPomos ?? 0);
            keeper.timeSpentMinutes += other.timeSpentMinutes;
        }
        if (other.lastWorkedAt && (!keeper.lastWorkedAt || compareTimestamps(other.lastWorkedAt, keeper.lastWorkedAt) > 0)) {
            keeper.lastWorkedAt = other.lastWorkedAt;
        }
        if (keeper.status !== "Done" && other.status === "Done") {
            keeper.status = "Done";
            keeper.completedAt = other.completedAt;
        }
        if (!keeper.estimatePomos && other.estimatePomos) keeper.estimatePomos = other.estimatePomos;
        const note = resumeNotes[noteKey(other)];
        if (!resumeNotes[key] && note) resumeNotes[key] = { ...note };
    }
    return { ...state, pmTasks, resumeNotes };
}
