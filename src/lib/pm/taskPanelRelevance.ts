import type { PMTask, Project } from "../../state/types";
import { isProjectWorkableNow } from "../projectSchedule";
import { compareManualOrder, projectPriorityOf, weekStatusRank } from "../taskOrder";
import { waitingOf } from "./waiting";

export interface RelevanceRow {
    readonly pmTask: PMTask | undefined;
    readonly index: number;
}

export interface RelevanceGroupContext {
    readonly projects: Readonly<Record<string, Project>>;
    readonly remainingWorkByProject: ReadonlyMap<string, number>;
    readonly reference: Date;
}

function relevanceBucket(pmTask: PMTask | undefined): number {
    if (!pmTask) return 4;
    if (pmTask.status === "Done") return 6;
    if (pmTask.status === "Blocked") return 5;
    if (waitingOf(pmTask) !== null) return 0;
    if (pmTask.status === "In Progress") return 1;
    if (pmTask.status === "Next") return 2;
    return 3;
}

export function compareRelevanceRows(a: RelevanceRow, b: RelevanceRow): number {
    const bucketDelta = relevanceBucket(a.pmTask) - relevanceBucket(b.pmTask);
    if (bucketDelta !== 0) return bucketDelta;

    if (a.pmTask && b.pmTask) {
        const statusDelta = weekStatusRank(a.pmTask) - weekStatusRank(b.pmTask);
        if (statusDelta !== 0) return statusDelta;
        const manualDelta = compareManualOrder(a.pmTask, b.pmTask);
        if (manualDelta !== 0) return manualDelta;
    }

    return a.index - b.index;
}

/** Orders real Project groups; `key` is the Project id. "No project" is placed by applyTaskPanelProjectOrder. */
export function compareRelevanceGroups(
    a: { key: string },
    b: { key: string },
    context: RelevanceGroupContext,
): number {
    const projectA = context.projects[a.key];
    const projectB = context.projects[b.key];
    const workableA = projectA ? isProjectWorkableNow(projectA, context.reference) : true;
    const workableB = projectB ? isProjectWorkableNow(projectB, context.reference) : true;
    if (workableA !== workableB) return workableA ? -1 : 1;

    const priorityA = projectPriorityOf({ projectId: a.key }, context.projects);
    const priorityB = projectPriorityOf({ projectId: b.key }, context.projects);
    if (priorityA !== priorityB) {
        if (priorityA === undefined) return 1;
        if (priorityB === undefined) return -1;
        return priorityA - priorityB;
    }

    const remainingA = context.remainingWorkByProject.get(a.key) ?? 0;
    const remainingB = context.remainingWorkByProject.get(b.key) ?? 0;
    if (remainingA !== remainingB) return remainingA - remainingB;

    if (a.key === b.key) return 0;
    return a.key < b.key ? -1 : 1;
}
