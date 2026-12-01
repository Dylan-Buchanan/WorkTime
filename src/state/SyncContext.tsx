import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { useData } from "./DataContext";
import { DataAccessAuthError, type DataAccess, type SyncOptions, type SyncResult } from "../lib/data/DataAccess";
import type { UnsyncedItem } from "../lib/data/sync/unsyncedLabels";
import { stagingOwnerId } from "../lib/data/staging/LocalStagingStore";
import type { StoreChangeOrigin } from "../lib/data/staging/LocalStagingStore";
import { useTauriClose, type CloseSyncHandler } from "./TauriCloseContext";

export interface SyncContextValue {
    status: "idle" | "syncing" | "success" | "error";
    error: string | null;
    errorKind: "auth" | "sync" | null;
    /**
     * Amber partial-success sentence: the upload succeeded but a finished Work
     * period could not be confirmed. Null when the last result had no
     * completionPending flag.
     */
    notice: string | null;
    pendingCount: number;
    initialized: boolean;
    /** Pre-bootstrap-safe unsynced check; drives Delete Changes availability. */
    hasUnsyncedWork: boolean;
    revision: number;
    /**
     * The Delete Changes list, read on demand (never cached or recomputed on
     * every revision). Empty before the first sync.
     */
    pendingItems(): string[];
    /** Named records the last successful sync could not send; empty when clean. */
    unsynced: UnsyncedItem[];
    showUnsyncedBanner: boolean;
    sync(options?: Partial<SyncOptions>): Promise<SyncResult>;
    discardPendingChanges(): Promise<void>;
    dismissUnsyncedBanner(): void;
}

const SyncContext = createContext<SyncContextValue | undefined>(undefined);
const SYNC_WATCHDOG_MS = 60_000;

/** Shown when the upload succeeded but the timer-completion step still failed. */
export const PARTIAL_SUCCESS_NOTICE =
    "Synced. A finished Work period couldn't be confirmed yet and will retry.";

/**
 * The in-flight sync's steady-badge bookkeeping. `baseKeys` is K0, the pending
 * keys captured when the sync started; `extraKeys` holds keys that appeared from
 * local edits since. `depth` counts overlapping `sync()` calls that share the
 * coordinator's one attempt, so the badge settles only when the last one ends.
 */
interface SyncRun {
    baseKeys: ReadonlySet<string>;
    extraKeys: Set<string>;
    depth: number;
    /** The data layer the sync started on; an owner change replaces it. */
    data: DataAccess;
}

/**
 * Authenticated sync state provider. Mounted directly inside `DataProvider` and
 * outside `AppStateProvider`/`ProjectManagerProvider` so it owns the single
 * sync action, the browser lifecycle triggers, and the per-owner cross-tab
 * storage listener. `ownerId` is the current user id and scopes the `storage`
 * event listener to this owner's exported staging key.
 *
 * `revision` increments on every same-tab or cross-tab local write so consumer
 * contexts can reread their staged views. `status`/`error` coalesce around the
 * underlying coordinator promise: automatic triggers update the UI state but
 * never create unhandled promise rejections.
 */
export const SyncProvider: React.FC<{ ownerId: string; children: React.ReactNode }> = ({ ownerId, children }) => {
    const data = useData();
    const [status, setStatus] = useState<SyncContextValue["status"]>("idle");
    const [error, setError] = useState<string | null>(null);
    const [errorKind, setErrorKind] = useState<SyncContextValue["errorKind"]>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [pendingCount, setPendingCount] = useState(() => data.pendingCount());
    const [initialized, setInitialized] = useState(() => data.isInitialized());
    const [hasUnsyncedWork, setHasUnsyncedWork] = useState(() => data.hasUnsyncedWork());
    const [revision, setRevision] = useState(0);
    const [unsynced, setUnsynced] = useState<UnsyncedItem[]>([]);
    const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const syncRunRef = useRef<SyncRun | null>(null);
    // Latest data layer, readable from callbacks that outlive their render so a
    // sync finishing after an owner change can compare against the current one.
    const dataRef = useRef(data);
    dataRef.current = data;
    // Captured once at mount: pending work from a previous visit is the backstop
    // banner; edits made during the current visit only drive the button badge.
    // The banner uses the pre-bootstrap-safe check, so a Surface that never
    // synced still warns about staged local edits.
    const [showUnsyncedBanner, setShowUnsyncedBanner] = useState(() => data.hasUnsyncedWork());

    /**
     * Recounts the badge from `current`. A staging read that fails mid-sync must
     * not strand the badge or mask the sync outcome, so the previous count
     * survives until the next notification retries it.
     */
    const recountPending = useCallback((current: DataAccess) => {
        let keys: ReadonlySet<string> | null = null;
        try {
            keys = current.pendingKeys();
        } catch {
            keys = null;
        }
        if (keys !== null) {
            setPendingCount(keys.size);
            setHasUnsyncedWork(keys.size > 0 || current.hasUnsyncedWork());
        }
        setInitialized(current.isInitialized());
    }, []);

    /**
     * Settles the steady badge when the last overlapping sync ends: the badge
     * shows the real pending count again, whatever the outcome was. A run that
     * started on a previous data layer publishes nothing; the owner-change
     * effect has already recounted from the new one.
     */
    const endSyncRun = useCallback(() => {
        const run = syncRunRef.current;
        if (run) {
            run.depth -= 1;
            if (run.depth > 0) return;
            syncRunRef.current = null;
            if (run.data !== dataRef.current) return;
        }
        recountPending(dataRef.current);
    }, [recountPending]);

    const sync = useCallback(async (options?: Partial<SyncOptions>): Promise<SyncResult> => {
        const opts: SyncOptions = {
            reason: options?.reason ?? "manual",
            ...(options?.bestEffort !== undefined ? { bestEffort: options.bestEffort } : {}),
        };
        setStatus("syncing");
        if (watchdogRef.current !== null) clearTimeout(watchdogRef.current);
        const watchdog = setTimeout(() => {
            setError("Sync timed out. You can retry; your local changes are safe.");
            setErrorKind("sync");
            setNotice(null);
            setStatus("error");
        }, SYNC_WATCHDOG_MS);
        watchdogRef.current = watchdog;
        try {
            // Capture K0 before the sync can write anything: the badge holds
            // those records plus any local edit made while the sync runs. The
            // read stays inside the try so a failure settles through the normal
            // error path instead of stranding "syncing" with a counted run.
            const inFlight = syncRunRef.current;
            if (inFlight) {
                inFlight.depth += 1;
            } else {
                const baseKeys = data.pendingKeys();
                syncRunRef.current = { baseKeys, extraKeys: new Set(), depth: 1, data };
                setPendingCount(baseKeys.size);
            }
            const result = await data.sync(opts);
            endSyncRun();
            setInitialized(result.initialized);
            // The result's count includes the unresolved completion, so the
            // badge shows the same Pending items the notice leaves behind. A
            // sync that started on a previous owner's data layer stays silent.
            if (dataRef.current === data) setPendingCount(result.pendingCount);
            // Every successful result replaces the warning; a clean one clears it.
            setUnsynced(data.describeUnsynced(result.unsynced));
            // A successful clean sync retires the previous-visit backstop banner.
            if (!data.hasUnsyncedWork()) setShowUnsyncedBanner(false);
            setError(null);
            setErrorKind(null);
            setNotice(dataRef.current === data && result.completionPending ? PARTIAL_SUCCESS_NOTICE : null);
            setStatus("success");
            return result;
        } catch (err) {
            // A failed sync leaves the real pending work in place; the steady
            // badge settles on that count.
            endSyncRun();
            const authFailure =
                err instanceof DataAccessAuthError ||
                (err instanceof Error && err.name === "DataAccessAuthError");
            setErrorKind(authFailure ? "auth" : "sync");
            setError(err instanceof Error ? err.message : String(err));
            // A thrown sync produces no result, so the previous warning no
            // longer describes it; the next successful sync reports again.
            setUnsynced([]);
            setNotice(null);
            setStatus("error");
            throw err;
        } finally {
            if (watchdogRef.current === watchdog) {
                clearTimeout(watchdog);
                watchdogRef.current = null;
            }
        }
    }, [data, endSyncRun]);

    useEffect(() => () => {
        if (watchdogRef.current !== null) clearTimeout(watchdogRef.current);
    }, []);

    // Owner changes swap the data layer. Drop the in-flight bookkeeping and
    // recount from the new layer so the previous owner's keys and count can
    // never reach the badge; the bootstrap effect below then starts its sync.
    useEffect(() => {
        dataRef.current = data;
        syncRunRef.current = null;
        setNotice(null);
        recountPending(data);
    }, [data, recountPending]);

    // Bootstrap once on authenticated mount. StrictMode effect replay shares the
    // coordinator's in-flight promise, so this never produces overlapping pushes.
    useEffect(() => {
        void sync({ reason: "bootstrap" }).catch(() => undefined);
    }, [sync]);

    // Centralized focus/visibility triggers. A visible tab always syncs, even
    // with no local changes, because the attempt also pulls remote changes.
    useEffect(() => {
        const onFocus = () => {
            void sync({ reason: "focus" }).catch(() => undefined);
        };
        const onVisibility = () => {
            if (document.visibilityState === "visible") {
                void sync({ reason: "visibility" }).catch(() => undefined);
            }
        };
        window.addEventListener("focus", onFocus);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            window.removeEventListener("focus", onFocus);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [sync]);

    // Web-only best-effort pagehide. No service workers, Background Sync,
    // beforeunload blocking, or delivery guarantee; the persisted pending state
    // and the next-visit banner are the recovery path.
    useEffect(() => {
        if (isTauri()) return;
        const onPageHide = () => {
            void sync({ reason: "pagehide", bestEffort: true }).catch(() => undefined);
        };
        window.addEventListener("pagehide", onPageHide);
        return () => {
            window.removeEventListener("pagehide", onPageHide);
        };
    }, [sync]);

    // Tauri close handshake: while authenticated, expose the pending-count and
    // close-sync capability to the root close provider. Unregister on sign-out
    // so a close action can never touch the previous owner's store. The close
    // sync returns the resulting pending count so the provider can prove the
    // exit is actually clean (edits made while the sync ran stay pending).
    const tauriClose = useTauriClose();
    useEffect(() => {
        const handler: CloseSyncHandler = {
            hasUnsyncedWork: () => data.hasUnsyncedWork(),
            pendingCount: () => data.pendingCount(),
            syncForClose: async () => {
                const result = await sync({ reason: "close" });
                return result.pendingCount;
            },
        };
        tauriClose.registerCloseSyncHandler(handler);
        return () => {
            tauriClose.unregisterCloseSyncHandler();
        };
    }, [tauriClose, data, sync]);

    // Cross-tab refresh only: another tab writing this owner's staging key
    // reloads the local view and bumps the revision but never auto-syncs.
    // `localStorage.clear()` (event.key === null) reloads only the current
    // local view as uninitialized; PM UI and GoTrue auth keys are ignored.
    useEffect(() => {
        const onStorage = (event: StorageEvent) => {
            if (event.key === null) {
                data.reloadFromStorage();
                return;
            }
            const eventOwner = stagingOwnerId(event.key);
            if (eventOwner === null || eventOwner !== ownerId) return;
            data.reloadFromStorage();
        };
        window.addEventListener("storage", onStorage);
        return () => {
            window.removeEventListener("storage", onStorage);
        };
    }, [data, ownerId]);

    // Same-tab local writes refresh pending/initialized state, bump the
    // revision for consumer contexts, and let a new edit supersede a stale
    // success display while retaining the new pending count.
    //
    // While a sync runs the badge is steady: it shows the keys captured when the
    // sync started plus keys added by local edits since, and ignores the sync's
    // own writes. `revision` still bumps on every write so consumer contexts
    // reread their views, and only a local edit moves the status back to idle.
    useEffect(() => {
        return data.subscribe((event) => {
            const origin: StoreChangeOrigin = event?.origin ?? "local";
            const run = syncRunRef.current;
            if (run) {
                if (origin === "sync") {
                    setRevision((value) => value + 1);
                    return;
                }
                const keys = data.pendingKeys();
                if (origin === "local") {
                    let added = false;
                    for (const key of keys) {
                        if (run.baseKeys.has(key) || run.extraKeys.has(key)) continue;
                        run.extraKeys.add(key);
                        added = true;
                    }
                    if (added) setPendingCount(run.baseKeys.size + run.extraKeys.size);
                    setStatus((prev) => (prev === "success" ? "idle" : prev));
                } else {
                    // Another Surface's write may recount mid-sync (R-4); the
                    // badge settles when this sync ends.
                    setPendingCount(keys.size);
                }
                setInitialized(data.isInitialized());
                setHasUnsyncedWork(keys.size > 0 || data.hasUnsyncedWork());
                setRevision((value) => value + 1);
                return;
            }
            const keys = data.pendingKeys();
            setPendingCount(keys.size);
            setInitialized(data.isInitialized());
            setHasUnsyncedWork(keys.size > 0 || data.hasUnsyncedWork());
            setRevision((value) => value + 1);
            setStatus((prev) => (prev === "success" && origin === "local" ? "idle" : prev));
        });
    }, [data]);

    const dismissUnsyncedBanner = useCallback(() => setShowUnsyncedBanner(false), []);

    /** Reads the current Pending items only when a caller asks (dialog open). */
    const pendingItems = useCallback((): string[] => data.pendingItems(), [data]);

    const discardPendingChanges = useCallback(async (): Promise<void> => {
        await data.discardPendingChanges();
        setShowUnsyncedBanner(false);
        // Discarded records are no longer pending, so their warning is stale.
        setUnsynced([]);
        setError(null);
        setErrorKind(null);
        setNotice(null);
        setStatus("idle");
    }, [data]);

    const value: SyncContextValue = {
        status,
        error,
        errorKind,
        notice,
        pendingCount,
        initialized,
        hasUnsyncedWork,
        revision,
        unsynced,
        showUnsyncedBanner,
        pendingItems,
        sync,
        discardPendingChanges,
        dismissUnsyncedBanner,
    };

    return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
};

export function useSync(): SyncContextValue {
    const ctx = useContext(SyncContext);
    if (!ctx) throw new Error("useSync must be inside SyncProvider");
    return ctx;
}
