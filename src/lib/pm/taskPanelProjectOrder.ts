/**
 * Surface-local Timer page project-group order.
 *
 * This is a browser-only UI preference: the saved order of project groups in
 * the Timer page's left task panel. It lives only in the current browser/Tauri
 * profile (every owner who signs in on the same profile shares it), and it is
 * never written to the staging store, Supabase, or `Settings`.
 *
 * Keys are timer page group keys: a project id, or `"__no_project__"` for the
 * synthetic unassigned bucket. The synthetic bucket is always pinned last and
 * is never stored. Unknown/stale saved ids are ignored, and project ids absent
 * from the saved order keep their derived order after the saved ones.
 */
export const TASK_PANEL_PROJECT_ORDER_STORAGE_KEY = "worktime:task-panel-project-order:v1";

export const NO_PROJECT_GROUP_KEY = "__no_project__";

const RESERVED_GROUP_KEYS = new Set([NO_PROJECT_GROUP_KEY, "__proto__", "constructor", "prototype"]);

export type TaskPanelProjectOrderStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type TaskPanelProjectOrderListener = () => void;

const EMPTY_ORDER: readonly string[] = Object.freeze([]);

let cachedOrder: readonly string[] | null = null;
const listeners = new Set<TaskPanelProjectOrderListener>();

function defaultStorage(): TaskPanelProjectOrderStorage | undefined {
    try {
        return typeof localStorage === "undefined" ? undefined : localStorage;
    } catch {
        return undefined;
    }
}

function isValidGroupKey(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && !RESERVED_GROUP_KEYS.has(value);
}

/**
 * Parses a stored order. Returns `null` for malformed/legacy values (invalid
 * JSON, non-array, non-string entries, duplicates, or the reserved synthetic
 * key) so callers fall back to the derived order instead of throwing.
 */
export function parseTaskPanelProjectOrder(raw: string | null | undefined): readonly string[] | null {
    if (raw === null || raw === undefined || raw.trim() === "") return null;

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }

    if (!Array.isArray(parsed)) return null;

    const order: string[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
        if (!isValidGroupKey(entry) || seen.has(entry)) return null;
        seen.add(entry);
        order.push(entry);
    }
    return order;
}

function readStoredOrder(storage: TaskPanelProjectOrderStorage | undefined = defaultStorage()): readonly string[] {
    if (!storage) return EMPTY_ORDER;
    try {
        return parseTaskPanelProjectOrder(storage.getItem(TASK_PANEL_PROJECT_ORDER_STORAGE_KEY)) ?? EMPTY_ORDER;
    } catch {
        return EMPTY_ORDER;
    }
}

function publish(): void {
    listeners.forEach((listener) => listener());
}

/** Returns the cached saved order, loaded from localStorage on first use. */
export function getTaskPanelProjectOrder(): readonly string[] {
    if (cachedOrder === null) {
        cachedOrder = readStoredOrder();
    }
    return cachedOrder;
}

export function subscribeToTaskPanelProjectOrder(listener: TaskPanelProjectOrderListener): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/**
 * Persists the manual project order and publishes it. Writes are best-effort:
 * when localStorage is unavailable the in-memory order still updates so the
 * current session reorders.
 */
export function saveTaskPanelProjectOrder(order: readonly string[]): readonly string[] {
    const next: string[] = [];
    const seen = new Set<string>();
    for (const entry of order) {
        if (!isValidGroupKey(entry) || seen.has(entry)) continue;
        seen.add(entry);
        next.push(entry);
    }

    cachedOrder = next.length > 0 ? next : EMPTY_ORDER;
    try {
        defaultStorage()?.setItem(TASK_PANEL_PROJECT_ORDER_STORAGE_KEY, JSON.stringify(next));
    } catch {
        // local UI preference is best effort
    }
    publish();
    return cachedOrder;
}

/**
 * Applies a saved project order to the current rendered groups: saved ids that
 * still exist move to the front in saved order, unseen ids follow in their
 * derived order, and the synthetic "No project" bucket is always last.
 */
export function applyTaskPanelProjectOrder<T extends { key: string }>(
    groups: readonly T[],
    order: readonly string[],
): T[] {
    const realGroups: T[] = [];
    const noProjectGroups: T[] = [];
    groups.forEach((group) => {
        if (group.key === NO_PROJECT_GROUP_KEY) noProjectGroups.push(group);
        else realGroups.push(group);
    });

    const byKey = new Map(realGroups.map((group) => [group.key, group]));
    const orderedGroups: T[] = [];
    order.forEach((key) => {
        const group = byKey.get(key);
        if (!group) return;
        orderedGroups.push(group);
        byKey.delete(key);
    });
    realGroups.forEach((group) => {
        if (!byKey.has(group.key)) return;
        orderedGroups.push(group);
        byKey.delete(group.key);
    });

    return [...orderedGroups, ...noProjectGroups];
}

/** Clears the in-memory cache and the stored order, and publishes once. */
export function resetTaskPanelProjectOrder(): void {
    cachedOrder = null;
    try {
        defaultStorage()?.removeItem(TASK_PANEL_PROJECT_ORDER_STORAGE_KEY);
    } catch {
        // Storage can be blocked; clearing is best-effort and never throws.
    }
    publish();
}
