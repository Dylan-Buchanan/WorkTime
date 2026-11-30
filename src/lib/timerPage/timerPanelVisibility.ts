/**
 * Surface-local, unsynced visibility of the timer page's projected-finish card
 * and Today work view.
 *
 * This key lives only in the current browser/Tauri profile. Every owner who
 * signs in on the same profile shares it (in parity with the other scoped
 * surface-local keys), and it never enters the staging store, Supabase, or
 * `Settings`.
 */
export const TIMER_PANEL_VISIBILITY_STORAGE_KEY = "worktime:timer-panels:v1";

/** `true` keeps a block on the timer page; `false` hides it entirely. */
export interface TimerPanelVisibility {
    readonly projections: boolean;
    readonly today: boolean;
}

export const DEFAULT_TIMER_PANEL_VISIBILITY: TimerPanelVisibility = Object.freeze({
    projections: true,
    today: true,
});

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type TimerPanelVisibilityListener = (visibility: TimerPanelVisibility) => void;

export interface TimerPanelVisibilityStore {
    get(): TimerPanelVisibility;
    set(visibility: TimerPanelVisibility): TimerPanelVisibility;
    clear(): TimerPanelVisibility;
    subscribe(listener: TimerPanelVisibilityListener): () => void;
}

function defaultStorage(): StorageLike | undefined {
    try {
        return typeof localStorage === "undefined" ? undefined : localStorage;
    } catch {
        return undefined;
    }
}

function isTimerPanelVisibility(value: unknown): value is TimerPanelVisibility {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const keys = Object.keys(value);
    if (keys.length !== 2 || !keys.includes("projections") || !keys.includes("today")) return false;

    const { projections, today } = value as Partial<TimerPanelVisibility>;
    return typeof projections === "boolean" && typeof today === "boolean";
}

function snapshot({ projections, today }: TimerPanelVisibility): TimerPanelVisibility {
    return Object.freeze({ projections, today });
}

function readVisibility(storage: StorageLike | undefined): TimerPanelVisibility {
    try {
        const stored = storage?.getItem(TIMER_PANEL_VISIBILITY_STORAGE_KEY);
        if (stored) {
            const visibility: unknown = JSON.parse(stored);
            if (isTimerPanelVisibility(visibility)) return snapshot(visibility);
        }
    } catch {
        // Malformed JSON and unavailable storage both fall back to the default.
    }
    return DEFAULT_TIMER_PANEL_VISIBILITY;
}

export function createTimerPanelVisibilityStore(storage: StorageLike | undefined): TimerPanelVisibilityStore {
    let visibility = readVisibility(storage);
    const listeners = new Set<TimerPanelVisibilityListener>();

    function publish(next: TimerPanelVisibility): TimerPanelVisibility {
        visibility = next;
        listeners.forEach((listener) => listener(next));
        return next;
    }

    return {
        get: () => visibility,
        set(next) {
            if (!isTimerPanelVisibility(next)) throw new Error("Unsupported timer panel visibility");
            const saved = snapshot(next);
            try {
                storage?.setItem(TIMER_PANEL_VISIBILITY_STORAGE_KEY, JSON.stringify(saved));
            } catch {
                // The current surface can still hide or show the panels in memory.
            }
            return publish(saved);
        },
        clear() {
            try {
                storage?.removeItem(TIMER_PANEL_VISIBILITY_STORAGE_KEY);
            } catch {
                // Reset the in-memory visibility even if storage is unavailable.
            }
            return publish(DEFAULT_TIMER_PANEL_VISIBILITY);
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

let surfaceStore: TimerPanelVisibilityStore | undefined;

function getSurfaceStore(): TimerPanelVisibilityStore {
    // Read once so a failed write cannot replace the active layout with stale storage.
    return surfaceStore ??= createTimerPanelVisibilityStore(defaultStorage());
}

export function getTimerPanelVisibility(): TimerPanelVisibility {
    return getSurfaceStore().get();
}

export function setTimerPanelVisibility(next: TimerPanelVisibility): TimerPanelVisibility {
    return getSurfaceStore().set(next);
}

export function clearTimerPanelVisibility(): TimerPanelVisibility {
    return getSurfaceStore().clear();
}

export function subscribeToTimerPanelVisibility(listener: TimerPanelVisibilityListener): () => void {
    return getSurfaceStore().subscribe(listener);
}
