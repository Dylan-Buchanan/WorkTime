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
    /** An Archived Project Manager Task is never a link claimant or candidate. */
    isArchived?: boolean;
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

/**
 * Narrow match rule between a Project Manager Task and a timer Task: same
 * normalised title, same UTC creation day, and the same Project when the timer
 * Task carries a Project hint. An Archived Project Manager Task never matches.
 * It ignores links and other claimants, and never mutates its input.
 */
export function matchesTaskLink(pmTask: TaskLinkPMTask, task: TaskLinkTimerTask): boolean {
    if (pmTask.isArchived) return false;
    const day = utcDay(task.created_at);
    if (!day || utcDay(pmTask.createdAt) !== day) return false;
    if (normalizeTitle(pmTask.title) !== normalizeTitle(task.name)) return false;
    if (Object.prototype.hasOwnProperty.call(task, "projectId")) {
        return (task.projectId ?? null) === (pmTask.projectId ?? null);
    }
    return true;
}

/**
 * Whether a timer Task can be the counterpart of `pmTask` by Project. A timer
 * Task already linked to another Project Manager Task never matches, even
 * when that Project Manager Task is Archived. A timer Task with a
 * Project hint matches only that Project. An unknown Project is not a
 * wildcard: the timer Task matches only when `pmTask` is the one active,
 * unlinked Project Manager Task (in any Project, or Project-less) with the
 * same normalised title and UTC creation day that claims it; two or more
 * claimants leave it unlinked.
 */
function sameProject(
    task: TaskLinkTimerTask,
    pmTask: TaskLinkPMTask,
    tasks: Readonly<Record<string, TaskLinkTimerTask>>,
    pmTasks?: Readonly<Record<string, TaskLinkPMTask>>,
): boolean {
    const allTasks = Object.values(pmTasks ?? {});
    if (allTasks.some((other) => other.id !== pmTask.id && other.appTaskId === task.id)) return false;
    if (Object.prototype.hasOwnProperty.call(task, "projectId")) {
        return (task.projectId ?? null) === (pmTask.projectId ?? null);
    }
    const otherClaimant = allTasks.some((other) =>
        other.id !== pmTask.id
        && !(other.appTaskId && findTimerTask(tasks, other.appTaskId))
        && matchesTaskLink(other, task));
    return !otherClaimant;
}

/**
 * Pure resolver for the link between a Project Manager Task and its timer Task.
 * It checks an existing appTaskId first (including an Archived timer Task),
 * then matches the same Project, the normalised title, and the UTC creation
 * day. An Archived Project Manager Task is never a candidate or a claimant. A
 * timer Task with no known Project matches only when this is the one active,
 * unlinked Project Manager Task claiming it, and a timer Task linked to
 * another Project Manager Task never matches, even if that Task is Archived.
 * It never mutates input.
 */
export function resolveTaskLink(input: {
    pmTask: TaskLinkPMTask;
    tasks: Readonly<Record<string, TaskLinkTimerTask>>;
    /** Optional PM records: other claimants and links decide whether a timer Task with no Project matches. */
    pmTasks?: Readonly<Record<string, TaskLinkPMTask>>;
}): TaskLinkMatch {
    const { pmTask, tasks, pmTasks } = input;
    if (pmTask.appTaskId) {
        const linkedTask = findTimerTask(tasks, pmTask.appTaskId);
        if (linkedTask) return { kind: "linked", appTaskId: linkedTask.id };
    }

    const candidates = Object.values(tasks)
        .filter((task) => !task.archived)
        .filter((task) => matchesTaskLink(pmTask, task))
        .filter((task) => sameProject(task, pmTask, tasks, pmTasks))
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
    /** Creates a timer Task with the supplied id (the deterministic id for the Project Manager Task). */
    createTimerTask: (title: string, targetPomodoros: number, id: string) => Promise<{ id: string }>;
    writeLink: (appTaskId: string) => void | Promise<void>;
}

/**
 * Fixed UUID namespace for timer Task ids derived from a Project Manager Task
 * id. Changing it would let two Surfaces on different versions create twins.
 */
export const TIMER_TASK_ID_NAMESPACE = "8d3f6b2e-41a7-5c19-9e60-2b7c4d1a9f35";

function uuidBytes(uuid: string): Uint8Array {
    const hex = uuid.replace(/-/g, "");
    const bytes = new Uint8Array(16);
    for (let i = 0; i < 16; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return bytes;
}

/**
 * Deterministic UUIDv5 timer Task id for a Project Manager Task, computed with
 * Web Crypto SHA-1. Every Surface derives the same id, so two Surfaces that
 * start the same unlinked Project Manager Task before syncing create one
 * timer Task, not two.
 */
export function timerTaskIdForPMTask(pmTaskId: string): Promise<string> {
    // Ids are pure functions of the Project Manager Task id, so each is hashed
    // once per JavaScript context and later starts reuse the settled result.
    let id = derivedTimerTaskIds.get(pmTaskId);
    if (!id) {
        id = deriveTimerTaskId(pmTaskId);
        derivedTimerTaskIds.set(pmTaskId, id);
        id.catch(() => derivedTimerTaskIds.delete(pmTaskId));
    }
    return id;
}

const derivedTimerTaskIds = new Map<string, Promise<string>>();

async function deriveTimerTaskId(pmTaskId: string): Promise<string> {
    const name = new TextEncoder().encode(pmTaskId);
    const input = new Uint8Array(16 + name.length);
    input.set(uuidBytes(TIMER_TASK_ID_NAMESPACE), 0);
    input.set(name, 16);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-1", input));
    const bytes = hash.slice(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const inFlightStarts = new Map<string, Promise<{ appTaskId: string; created: boolean }>>();

// Timer Task ids a Start is creating whose Project Manager Task link is not yet written.
const pendingLinkTimerTaskIds = new Set<string>();

/**
 * True while a Start is creating this timer Task and has not yet written its
 * Project Manager Task link, so metadata repair must not give it another
 * Project Manager Task in the meantime.
 */
export function isTimerTaskLinkPending(appTaskId: string): boolean {
    return pendingLinkTimerTaskIds.has(appTaskId);
}

function timerTaskTarget(estimatePomos: number | undefined): number {
    if (typeof estimatePomos !== "number" || !Number.isFinite(estimatePomos) || estimatePomos <= 0) return 1;
    return Math.max(1, Math.floor(estimatePomos));
}

/**
 * Shared Start path: resolve the counterpart timer Task before creating one.
 * Concurrent starts of the same Project Manager Task in this JavaScript
 * context share one creation; across Surfaces the deterministic timer Task id
 * makes the creation idempotent.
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
        const id = await timerTaskIdForPMTask(latestPMTask.id);
        const existingTask = findTimerTask(input.tasks, id);
        if (existingTask) {
            // Another Surface (or an earlier start) already created this
            // Project Manager Task's timer Task, possibly Archived: link it.
            await input.writeLink(existingTask.id);
            return { appTaskId: existingTask.id, created: false };
        }
        if (match.kind === "unique") {
            await input.writeLink(match.appTaskId);
            return { appTaskId: match.appTaskId, created: false };
        }
        if (match.kind === "ambiguous") {
            throw new Error("This Task matches several timer Tasks. Resolve the duplicate before starting.");
        }
        pendingLinkTimerTaskIds.add(id);
        try {
            const created = await input.createTimerTask(
                latestPMTask.title || "Untitled",
                timerTaskTarget(latestPMTask.estimatePomos),
                id,
            );
            pendingLinkTimerTaskIds.add(created.id);
            try {
                await input.writeLink(created.id);
            } finally {
                pendingLinkTimerTaskIds.delete(created.id);
            }
            return { appTaskId: created.id, created: true };
        } finally {
            pendingLinkTimerTaskIds.delete(id);
        }
    })();
    const tracked = run.finally(() => {
        if (inFlightStarts.get(key) === tracked) inFlightStarts.delete(key);
    });
    inFlightStarts.set(key, tracked);
    return tracked;
}
