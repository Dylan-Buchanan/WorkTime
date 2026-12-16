/** A timer Task record as far as link resolution is concerned. */
export interface TaskLinkTimerTask {
    id: string;
    name: string;
    created_at: string;
    archived?: boolean;
    /** Optional Project hint for callers/tests that know it; real timer Tasks do not store a Project. */
    projectId?: string | null;
}

export interface TaskLinkPMTask {
    id: string;
    title: string;
    projectId: string | null;
    createdAt: string;
    appTaskId?: string | null;
}

export type TaskLinkMatch =
    | { kind: "linked"; appTaskId: string }
    | { kind: "unique"; appTaskId: string }
    | { kind: "none" }
    | { kind: "ambiguous"; candidates: string[] };

export type TodoTaskMatch =
    | { kind: "unique"; appTaskId: string }
    | { kind: "none" }
    | { kind: "ambiguous"; candidates: string[] };

function normalizeTitle(title: string | null | undefined): string {
    return (title ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function utcDay(value: string | Date | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function findTimerTask(
    tasks: Readonly<Record<string, TaskLinkTimerTask>>,
    id: string,
): TaskLinkTimerTask | undefined {
    return tasks[id] ?? Object.values(tasks).find((task) => task.id === id);
}

function knownTaskProject(
    task: TaskLinkTimerTask,
    pmTasks?: Readonly<Record<string, TaskLinkPMTask>>,
): { known: boolean; projectId: string | null; conflict: boolean } {
    if (Object.prototype.hasOwnProperty.call(task, "projectId")) {
        return { known: true, projectId: task.projectId ?? null, conflict: false };
    }
    if (!pmTasks) return { known: false, projectId: null, conflict: false };
    const linkedProjects = Object.values(pmTasks)
        .filter((pmTask) => pmTask.appTaskId === task.id)
        .map((pmTask) => pmTask.projectId ?? null);
    if (linkedProjects.length === 0) return { known: false, projectId: null, conflict: false };
    const first = linkedProjects[0];
    if (linkedProjects.some((projectId) => projectId !== first)) {
        return { known: true, projectId: null, conflict: true };
    }
    return { known: true, projectId: first, conflict: false };
}

/**
 * Pure resolver for the link between a Project Manager Task and its timer Task.
 * It checks an existing appTaskId first (including an Archived timer Task),
 * then matches the same Project (when the timer side's Project is known),
 * the normalised title, and the UTC creation day. It never mutates its input.
 */
export function resolveTaskLink(input: {
    pmTask: TaskLinkPMTask;
    tasks: Readonly<Record<string, TaskLinkTimerTask>>;
    /** Optional PM records used to infer a timer Task's Project when it is not stored on the timer Task. */
    pmTasks?: Readonly<Record<string, TaskLinkPMTask>>;
}): TaskLinkMatch {
    const { pmTask, tasks, pmTasks } = input;
    if (pmTask.appTaskId) {
        const linkedTask = findTimerTask(tasks, pmTask.appTaskId);
        if (linkedTask) return { kind: "linked", appTaskId: linkedTask.id };
    }

    const pmDay = utcDay(pmTask.createdAt);
    const pmTitle = normalizeTitle(pmTask.title);
    if (!pmDay) return { kind: "none" };

    const candidates = Object.values(tasks)
        .filter((task) => !task.archived)
        .filter((task) => normalizeTitle(task.name) === pmTitle)
        .filter((task) => utcDay(task.created_at) === pmDay)
        .filter((task) => {
            const project = knownTaskProject(task, pmTasks);
            if (project.conflict) return false;
            if (!project.known) return true;
            return project.projectId === (pmTask.projectId ?? null);
        })
        .map((task) => task.id)
        .sort();

    if (candidates.length === 0) return { kind: "none" };
    if (candidates.length === 1) return { kind: "unique", appTaskId: candidates[0] };
    return { kind: "ambiguous", candidates };
}

/**
 * Timer-only matcher for a To-do Occurrence whose pointer is missing or stale:
 * same normalised title, same UTC creation day as now, excluding Archived
 * timer Tasks. It never mutates its input.
 */
export function resolveTodoTaskLink(input: {
    title: string;
    now: Date | string;
    tasks: Readonly<Record<string, TaskLinkTimerTask>>;
}): TodoTaskMatch {
    const day = utcDay(input.now);
    const title = normalizeTitle(input.title);
    if (!day) return { kind: "none" };
    const candidates = Object.values(input.tasks)
        .filter((task) => !task.archived)
        .filter((task) => normalizeTitle(task.name) === title)
        .filter((task) => utcDay(task.created_at) === day)
        .map((task) => task.id)
        .sort();
    if (candidates.length === 0) return { kind: "none" };
    if (candidates.length === 1) return { kind: "unique", appTaskId: candidates[0] };
    return { kind: "ambiguous", candidates };
}

export interface EnsureLinkedTimerTaskInput {
    pmTask: TaskLinkPMTask & { estimatePomos?: number };
    pmTasks: Readonly<Record<string, TaskLinkPMTask & { estimatePomos?: number }>>;
    tasks: Readonly<Record<string, TaskLinkTimerTask>>;
    createTimerTask: (title: string, targetPomodoros: number) => Promise<{ id: string }>;
    writeLink: (appTaskId: string) => void | Promise<void>;
}

const inFlightStarts = new Map<string, Promise<{ appTaskId: string; created: boolean }>>();

function timerTaskTarget(estimatePomos: number | undefined): number {
    if (typeof estimatePomos !== "number" || !Number.isFinite(estimatePomos) || estimatePomos <= 0) return 1;
    return Math.max(1, Math.floor(estimatePomos));
}

/**
 * Shared Start path: resolve the counterpart timer Task before creating one.
 * Concurrent starts of the same Project Manager Task share one creation.
 */
export function ensureLinkedTimerTask(
    input: EnsureLinkedTimerTaskInput,
): Promise<{ appTaskId: string; created: boolean }> {
    const key = input.pmTask.id;
    const existing = inFlightStarts.get(key);
    if (existing) return existing;
    const run = (async () => {
        const latestPMTask = input.pmTasks[input.pmTask.id] ?? input.pmTask;
        const match = resolveTaskLink({ pmTask: latestPMTask, tasks: input.tasks, pmTasks: input.pmTasks });
        if (match.kind === "linked") return { appTaskId: match.appTaskId, created: false };
        if (match.kind === "unique") {
            await input.writeLink(match.appTaskId);
            return { appTaskId: match.appTaskId, created: false };
        }
        if (match.kind === "ambiguous") {
            throw new Error("This Task matches several timer Tasks. Resolve the duplicate before starting.");
        }
        const created = await input.createTimerTask(
            latestPMTask.title || "Untitled",
            timerTaskTarget(latestPMTask.estimatePomos),
        );
        await input.writeLink(created.id);
        return { appTaskId: created.id, created: true };
    })();
    const tracked = run.finally(() => {
        if (inFlightStarts.get(key) === tracked) inFlightStarts.delete(key);
    });
    inFlightStarts.set(key, tracked);
    return tracked;
}
