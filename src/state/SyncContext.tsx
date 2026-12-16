import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { useData } from "./DataContext";
import {
    DataAccessAuthError,
    DataAccessNetworkError,
    isSurfaceBehind,
    type DataAccess,
    type DataAccessNetworkErrorKind,
    type SupersededResolution,
    type SyncOptions,
    type SyncReason,
    type SyncResult,
} from "../lib/data/DataAccess";
import type { UnsyncedItem } from "../lib/data/sync/unsyncedLabels";
import type { SupersededChange } from "../lib/data/staging/types";
import { stagingOwnerId } from "../lib/data/staging/LocalStagingStore";
import type { StoreChangeOrigin } from "../lib/data/staging/LocalStagingStore";
import { useTauriClose, type CloseSyncHandler } from "./TauriCloseContext";

export interface SyncContextValue {
    /**
     * "offline" is a state, not a failure: the browser reported no connection,
     * so the bar shows the muted offline sentence instead of "Sync failed".
     */
    status: "idle" | "syncing" | "success" | "error" | "offline";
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
    /** Pre-bootstrap-safe unsynced check. */
    hasUnsyncedWork: boolean;
    revision: number;
    /**
     * The Pending items list, read on demand (never cached or recomputed on
     * every revision). Empty before the first sync.
     */
    pendingItems(): string[];
    /** Named records the last successful sync could not send; empty when clean. */
    unsynced: UnsyncedItem[];
    showUnsyncedBanner: boolean;
    sync(options?: Partial<SyncOptions>): Promise<SyncResult>;
    dismissUnsyncedBanner(): void;
    /**
     * True while the mount, focus or visibility check knows this **Surface** is
     * **Behind**: the account changed after its last pull. Cleared by the next
     * successful sync.
     */
    isBehind: boolean;
    /** The last pull time the Behind check compared, for the relative-time line. */
    behindSince: string | null;
    /** True while the single-row marker read runs, before the full sync starts. */
    preflightPending: boolean;
    /**
     * True only while a Behind Surface pulls: synced-data editing is
     * unavailable until the pull lands. Ordinary Auto-sync never sets it.
     */
    lockActive: boolean;
    /** The Behind pull failed: the lock lifted and the Surface may be behind. */
    mayBeBehind: boolean;
    /** Staged changes the account had already superseded, newest first. */
    supersededChanges: SupersededChange[];
    /** True when the journal is non-empty and its notice was not dismissed. */
    showSupersededNotice: boolean;
    /** Hides the notice for the current entries; restores and discards nothing. */
    dismissSupersededNotice(): void;
    /**
     * Takes the account source of truth: discards every Staged change and its
     * superseded journal, then runs one ordinary manual sync to pull fresh.
     */
    takeAccountSourceOfTruth(): Promise<void>;
    /** Resolves one superseded record from the Review dialog. */
    resolveSupersededChange(key: string, resolution: SupersededResolution): Promise<void>;
}

const SyncContext = createContext<SyncContextValue | undefined>(undefined);
const SYNC_WATCHDOG_MS = 60_000;
/** Wait after the last local write before an automatic edit sync. */
const EDIT_SYNC_DELAY_MS = 30_000;
/** Longest an unbroken run of local edits can defer a sync. */
const EDIT_SYNC_CEILING_MS = 2 * 60_000;
/** Periodic automatic sync while the page is visible. */
const VISIBLE_SYNC_INTERVAL_MS = 10 * 60_000;
/**
 * Backoff for a brief Auto-sync failure: the wait after each failed attempt is
 * about 5 s, then 30 s, then 2 min. Only one chain runs at a time.
 */
const RETRY_DELAYS_MS = [5_000, 30_000, 2 * 60_000] as const;
/**
 * Longest run of back-to-back follow-ups. A follow-up that itself sees a
 * mid-sync local write counts as consecutive; past this the after-edit wait
 * takes over so a write caused by a sync cannot spin forever.
 */
const MAX_CONSECUTIVE_FOLLOWUPS = 3;

/** Muted status while the browser reports no connection; never an error. */
export const OFFLINE_STATUS_TEXT = "Offline — will sync when reconnected";

/** Spinner text while a Behind Surface pulls with editing locked. */
export const UPDATING_TO_ACCOUNT_TEXT = "Updating to the account source of truth…";

/** Shown when the pull a Behind Surface needed did not land. */
export const MAY_BE_BEHIND_TEXT = "This Surface may be behind.";

/** Identifies the current journal so a dismissed notice returns only for new entries. */
function journalSignature(changes: SupersededChange[]): string {
    return changes.map((change) => `${change.key}@${change.supersededAt}`).sort().join("|");
}

/** Shown when the upload succeeded but the timer-completion step still failed. */
export const PARTIAL_SUCCESS_NOTICE =
    "Synced. A finished Work period couldn't be confirmed yet and will retry.";

/**
 * One waiting quiet retry chain. `nextIndex` is the index into
 * RETRY_DELAYS_MS of the retry to schedule next; `reason` is the automatic
 * reason of the failing attempt, reused for every retry so the coordinator sees
 * the same automatic semantics.
 */
interface RetryChain {
    nextIndex: number;
    reason: SyncReason;
}

/** Reads the transport kind off a classified network failure, if it is one. */
function networkFailureKind(err: unknown): DataAccessNetworkErrorKind | null {
    if (err instanceof DataAccessNetworkError) return err.kind;
    if (err instanceof Error && err.name === "DataAccessNetworkError") {
        const kind = (err as { kind?: unknown }).kind;
        return kind === "offline" || kind === "network" || kind === "timeout" ? kind : "network";
    }
    return null;
}

/** Manual and close syncs never wait on a retry; every other reason is Auto-sync. */
function isAutoSyncReason(reason: SyncReason): boolean {
    return reason !== "manual" && reason !== "close";
}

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
    const [isBehind, setIsBehind] = useState(false);
    const [behindSince, setBehindSince] = useState<string | null>(null);
    const [preflightPending, setPreflightPending] = useState(false);
    const [lockActive, setLockActive] = useState(false);
    const [mayBeBehind, setMayBeBehind] = useState(false);
    const [supersededChanges, setSupersededChanges] = useState<SupersededChange[]>(() => data.supersededChanges());
    const [dismissedJournal, setDismissedJournal] = useState<string | null>(null);
    const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const syncRunRef = useRef<SyncRun | null>(null);
    // Auto-sync scheduling. The edit timers are restarted only by a local
    // write; the ceiling timer is set by the first edit of a run and never
    // restarted. The interval runs only while the document is visible.
    const editTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const ceilingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const intervalTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
    // Overlapping same-tab `sync()` calls share one attempt; the follow-up flag
    // is set by a local write while any of them is in flight and consumed once
    // when the last one settles.
    const syncingCountRef = useRef(0);
    const followupPendingRef = useRef(false);
    // Consecutive follow-ups started without an intervening ordinary sync.
    const followupStreakRef = useRef(0);
    // The provider can unmount (sign-out) while a sync is still in flight; a
    // follow-up it would have started must not run against the old session.
    const mountedRef = useRef(true);
    const syncRef = useRef<((options?: Partial<SyncOptions>) => Promise<SyncResult>) | null>(null);
    const tauriClose = useTauriClose();
    const closeDialogOpenRef = useRef(tauriClose.closeDialogOpen);
    closeDialogOpenRef.current = tauriClose.closeDialogOpen;
    // Latest data layer, readable from callbacks that outlive their render so a
    // sync finishing after an owner change can compare against the current one.
    const dataRef = useRef(data);
    dataRef.current = data;
    // Quiet retry chain (#257): one waiting timer at a time, cleared with the
    // other lifecycle timers. Mirrors let callbacks that outlive their render
    // read the settled status, the displayed error, and any manual/close run.
    const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const retryChainRef = useRef<RetryChain | null>(null);
    const statusRef = useRef<SyncContextValue["status"]>(status);
    statusRef.current = status;
    const errorRef = useRef<string | null>(error);
    errorRef.current = error;
    // The settled status to restore while a retry waits (never "syncing").
    const priorStatusRef = useRef<SyncContextValue["status"]>("idle");
    // The last rejection another overlapping call already classified.
    const lastFailureRef = useRef<unknown>(null);
    // Manual/close calls never schedule a retry, even when they share the
    // in-flight automatic attempt that failed.
    const urgentSyncCountRef = useRef(0);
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

    /** Clears the after-edit wait and the run ceiling. */
    const clearEditTimers = useCallback(() => {
        if (editTimerRef.current !== null) {
            clearTimeout(editTimerRef.current);
            editTimerRef.current = null;
        }
        if (ceilingTimerRef.current !== null) {
            clearTimeout(ceilingTimerRef.current);
            ceilingTimerRef.current = null;
        }
    }, []);

    /** Drops the waiting quiet retry chain without touching the bar. */
    const clearRetryChain = useCallback(() => {
        retryChainRef.current = null;
        if (retryTimerRef.current !== null) {
            clearTimeout(retryTimerRef.current);
            retryTimerRef.current = null;
        }
    }, []);

    /**
     * Runs the retry that just came due. A connection that is gone by then ends
     * the chain without a sync call: the muted offline status takes over until
     * the #256 `online` trigger succeeds.
     */
    const runRetry = useCallback(() => {
        retryTimerRef.current = null;
        const chain = retryChainRef.current;
        if (!chain) return;
        if (closeDialogOpenRef.current) {
            clearRetryChain();
            return;
        }
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
            clearRetryChain();
            setError(null);
            setErrorKind(null);
            setStatus("offline");
            return;
        }
        const run = syncRef.current;
        if (run) void run({ reason: chain.reason }).catch(() => undefined);
    }, [clearRetryChain]);

    /**
     * Schedules the next quiet retry for a brief automatic failure and reports
     * whether the bar should stay quiet. Only one chain exists at a time, so a
     * second brief failure while a retry waits changes nothing. A failure that
     * arrives while "Sync failed" is already displayed reports false: that text
     * stays until the next successful sync (R-2).
     */
    const scheduleRetry = useCallback((failedReason: SyncReason): boolean => {
        const chain = retryChainRef.current;
        if (chain === null) {
            if (errorRef.current !== null) return false;
            retryChainRef.current = { nextIndex: 0, reason: failedReason };
        } else if (retryTimerRef.current !== null) {
            return true;
        }
        const current = retryChainRef.current;
        if (current === null || current.nextIndex >= RETRY_DELAYS_MS.length) return false;
        const delay = RETRY_DELAYS_MS[current.nextIndex];
        retryChainRef.current = { ...current, nextIndex: current.nextIndex + 1 };
        retryTimerRef.current = setTimeout(runRetry, delay);
        return true;
    }, [runRetry]);

    /** Called by either edit timer: both clear, then one edit sync runs. */
    const runEditSync = useCallback(() => {
        clearEditTimers();
        if (closeDialogOpenRef.current) return;
        const run = syncRef.current;
        if (run) void run({ reason: "edit" }).catch(() => undefined);
    }, [clearEditTimers]);

    /**
     * A local write restarts the 30 s wait. The first write of a run also arms
     * the 2 min ceiling, which later writes never restart.
     */
    const scheduleEditSync = useCallback(() => {
        if (closeDialogOpenRef.current) return;
        if (editTimerRef.current !== null) clearTimeout(editTimerRef.current);
        editTimerRef.current = setTimeout(runEditSync, EDIT_SYNC_DELAY_MS);
        if (ceilingTimerRef.current === null) {
            ceilingTimerRef.current = setTimeout(runEditSync, EDIT_SYNC_CEILING_MS);
        }
    }, [runEditSync]);

    const sync = useCallback(async (options?: Partial<SyncOptions>): Promise<SyncResult> => {
        const opts: SyncOptions = {
            reason: options?.reason ?? "manual",
            ...(options?.bestEffort !== undefined ? { bestEffort: options.bestEffort } : {}),
        };
        const autoSync = isAutoSyncReason(opts.reason);
        if (!autoSync) {
            // R-5: a manual or close sync cancels any waiting retry and runs now.
            clearRetryChain();
            urgentSyncCountRef.current += 1;
        }
        // Any ordinary sync ends a run of consecutive follow-ups.
        if (opts.reason !== "followup") followupStreakRef.current = 0;
        // Remember the settled status so a quiet retry can restore it instead of
        // leaving the bar on "Syncing…".
        if (statusRef.current !== "syncing") priorStatusRef.current = statusRef.current;
        // A new attempt classifies its own rejection; only overlapping calls
        // that share one coordinator failure dedupe on the error instance.
        lastFailureRef.current = null;
        syncingCountRef.current += 1;
        setStatus("syncing");
        if (watchdogRef.current !== null) clearTimeout(watchdogRef.current);
        const watchdog = setTimeout(() => {
            // R-6: while a retry waits, the quiet path owns the bar.
            if (retryTimerRef.current !== null) return;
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
            if (result.skipped) {
                // Another tab held the cross-tab lock, so this tab made no
                // server visit. Keep the settled status, displayed error,
                // notice, unsynced warning, and any waiting retry chain as
                // they were; only the badge/initialized may refresh.
                setInitialized(result.initialized);
                if (dataRef.current === data) setPendingCount(result.pendingCount);
                setStatus(priorStatusRef.current);
                // A skip is never a failure, so it starts no chain; but when it
                // is the chain's own retry the chain must keep moving instead
                // of stalling on a null timer.
                const chain = retryChainRef.current;
                if (chain !== null && retryTimerRef.current === null && !scheduleRetry(chain.reason)) {
                    clearRetryChain();
                }
                // The lock holder's attempt may have started before this tab's
                // last edit, so pending work still needs its own 30 s wait
                // rather than waiting for the 10-minute interval. An existing
                // timer (and the ceiling already running) is kept.
                if (result.pendingCount > 0) scheduleEditSync();
                return result;
            }
            // A success ends any chain; nothing is left to retry.
            clearRetryChain();
            // A successful attempt makes a pending after-edit/ceiling timer
            // redundant. A local write during the run is carried by the
            // follow-up, which clears the timers itself, so never drop it here.
            if (!followupPendingRef.current) clearEditTimers();
            lastFailureRef.current = null;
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
            // The pull landed: this Surface holds the account source of truth.
            if (dataRef.current === data) {
                setIsBehind(false);
                setMayBeBehind(false);
                setSupersededChanges(data.supersededChanges());
            }
            setStatus("success");
            return result;
        } catch (err) {
            // A failure that arrives after sign-out or an owner change belongs
            // to a session that is gone. Never arm a retry or publish a status
            // for the new bar; the settled state of the new owner stands.
            if (!mountedRef.current || dataRef.current !== data) throw err;
            // A failed sync leaves the real pending work in place; the steady
            // badge settles on that count.
            endSyncRun();
            // Overlapping calls share one coordinator attempt, so the same
            // rejection can arrive here more than once. The first handler
            // classified it; a later one must not start a retry behind a
            // manual or close run.
            if (lastFailureRef.current === err) throw err;
            lastFailureRef.current = err;
            // A thrown sync produces no result, so the previous warning no
            // longer describes it; the next successful sync reports again.
            setUnsynced([]);
            const message = err instanceof Error ? err.message : String(err);
            const authFailure =
                err instanceof DataAccessAuthError ||
                (err instanceof Error && err.name === "DataAccessAuthError");
            const networkKind = networkFailureKind(err);
            if (networkKind === "offline") {
                // R-3: offline is a state, never "Sync failed", and never
                // retried. The #256 online trigger syncs when it comes back.
                clearRetryChain();
                setError(null);
                setErrorKind(null);
                setNotice(null);
                setStatus("offline");
                throw err;
            }
            const brief = networkKind !== null && !authFailure;
            if (
                brief &&
                isAutoSyncReason(opts.reason) &&
                urgentSyncCountRef.current === 0 &&
                scheduleRetry(opts.reason)
            ) {
                // R-1: quiet. The bar keeps its normal text and no error is set
                // while the chain waits or retries.
                setStatus(priorStatusRef.current);
                throw err;
            }
            // Permanent and auth failures, a manual or close brief failure
            // (R-5), and Auto-sync retries that ran out (R-2) all show the
            // existing message immediately and end any waiting chain.
            clearRetryChain();
            setErrorKind(authFailure ? "auth" : "sync");
            setError(message);
            setNotice(null);
            setStatus("error");
            throw err;
        } finally {
            if (watchdogRef.current === watchdog) {
                clearTimeout(watchdog);
                watchdogRef.current = null;
            }
            syncingCountRef.current = Math.max(0, syncingCountRef.current - 1);
            if (!autoSync) urgentSyncCountRef.current = Math.max(0, urgentSyncCountRef.current - 1);
            // One follow-up carries every local edit made during the run. It
            // replaces the pending after-edit/ceiling timers rather than
            // waiting for them. A run that started on a previous owner's data
            // layer never starts a sync for the new owner, and an unmounted
            // provider never starts one for the old session. While the close
            // dialog is open the flag stays set so Cancel can run it later.
            // A follow-up that itself sees a mid-sync write counts as
            // consecutive; past the cap the 30 s after-edit wait takes over.
            if (
                mountedRef.current &&
                dataRef.current === data &&
                syncingCountRef.current === 0 &&
                followupPendingRef.current &&
                !closeDialogOpenRef.current
            ) {
                followupPendingRef.current = false;
                if (followupStreakRef.current < MAX_CONSECUTIVE_FOLLOWUPS) {
                    followupStreakRef.current += 1;
                    clearEditTimers();
                    const follow = syncRef.current;
                    if (follow) void follow({ reason: "followup" }).catch(() => undefined);
                } else {
                    scheduleEditSync();
                }
            } else if (
                opts.reason === "followup" &&
                syncingCountRef.current === 0 &&
                !followupPendingRef.current
            ) {
                // The chain ended cleanly, so the next run starts afresh.
                followupStreakRef.current = 0;
            }
        }
    }, [clearEditTimers, clearRetryChain, data, endSyncRun, scheduleEditSync, scheduleRetry]);
    syncRef.current = sync;

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            followupPendingRef.current = false;
            if (watchdogRef.current !== null) clearTimeout(watchdogRef.current);
            clearEditTimers();
            clearRetryChain();
        };
    }, [clearEditTimers, clearRetryChain]);

    // Owner changes swap the data layer. Drop the in-flight bookkeeping and
    // recount from the new layer so the previous owner's keys and count can
    // never reach the badge; the bootstrap effect below then starts its sync.
    // Any pending auto-sync belongs to the previous owner and is discarded.
    useEffect(() => {
        dataRef.current = data;
        syncRunRef.current = null;
        followupPendingRef.current = false;
        clearEditTimers();
        clearRetryChain();
        setNotice(null);
        setIsBehind(false);
        setBehindSince(null);
        setPreflightPending(false);
        setLockActive(false);
        setMayBeBehind(false);
        setSupersededChanges(data.supersededChanges());
        recountPending(data);
    }, [clearEditTimers, clearRetryChain, data, recountPending]);

    // The desktop close dialog owns the exit from here: clear any waiting
    // auto-sync so it can never race the close sync or keep a dead window alive.
    // A follow-up owed by a mid-sync local write stays pending while the dialog
    // is open: a real exit unmounts the provider, but Cancel must run it once.
    // Cancelling with edits that stayed pending starts the ordinary 30 s wait so
    // they are not deferred to the 10-minute interval.
    useEffect(() => {
        if (tauriClose.closeDialogOpen) {
            clearEditTimers();
            clearRetryChain();
            return;
        }
        if (syncingCountRef.current > 0) return;
        if (followupPendingRef.current) {
            followupPendingRef.current = false;
            clearEditTimers();
            const follow = syncRef.current;
            if (follow) void follow({ reason: "followup" }).catch(() => undefined);
            return;
        }
        if (dataRef.current.hasUnsyncedWork()) scheduleEditSync();
    }, [clearEditTimers, clearRetryChain, scheduleEditSync, tauriClose.closeDialogOpen]);

    /**
     * The Behind check for mount, focus and visibility return only: one read
     * of the account's marker, compared by moment with this Surface's last
     * pull time, before the full sync. A Behind Surface locks synced-data
     * editing while it pulls; the lock lifts when the pull lands, or at once
     * when it fails, leaving "may be behind". A Surface that never synced is
     * initializing, and a marker that cannot be read proves nothing: both run
     * the ordinary sync unlocked. Retries follow the ordinary Auto-sync rules.
     */
    const checkThenSync = useCallback(async (reason: SyncReason): Promise<void> => {
        const lastPulledAt = data.lastPulledAt();
        let behind = false;
        if (lastPulledAt !== null) {
            setPreflightPending(true);
            try {
                behind = isSurfaceBehind(await data.fetchAccountLastChangedAt(), lastPulledAt);
            } catch {
                behind = false;
            } finally {
                if (dataRef.current === data) setPreflightPending(false);
            }
        }
        if (!mountedRef.current || dataRef.current !== data) return;
        if (behind) {
            setIsBehind(true);
            setBehindSince(lastPulledAt);
            setMayBeBehind(false);
            setLockActive(true);
        }
        let landed = false;
        try {
            const result = await sync({ reason });
            landed = result.skipped !== true;
        } catch {
            landed = false;
        }
        if (!behind || !mountedRef.current || dataRef.current !== data) return;
        setLockActive(false);
        if (!landed) setMayBeBehind(true);
    }, [data, sync]);

    // Bootstrap once on authenticated mount, after the Behind check. StrictMode
    // effect replay shares the coordinator's in-flight promise, so this never
    // produces overlapping pushes.
    useEffect(() => {
        void checkThenSync("bootstrap");
    }, [checkThenSync]);

    // Centralized focus/visibility triggers. A visible tab always syncs, even
    // with no local changes, because the attempt also pulls remote changes.
    // Each first checks whether this Surface is Behind.
    useEffect(() => {
        const onFocus = () => {
            void checkThenSync("focus");
        };
        const onVisibility = () => {
            if (document.visibilityState === "visible") {
                void checkThenSync("visibility");
            }
        };
        window.addEventListener("focus", onFocus);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            window.removeEventListener("focus", onFocus);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [checkThenSync]);

    // Periodic sync every 10 min while the page is visible. Hiding stops the
    // interval; becoming visible restarts it, while the visibility trigger
    // above already performs the immediate sync for the return.
    useEffect(() => {
        const stop = () => {
            if (intervalTimerRef.current !== null) {
                clearInterval(intervalTimerRef.current);
                intervalTimerRef.current = null;
            }
        };
        const start = () => {
            if (intervalTimerRef.current !== null) return;
            if (document.visibilityState !== "visible") return;
            intervalTimerRef.current = setInterval(() => {
                if (closeDialogOpenRef.current) return;
                const run = syncRef.current;
                if (run) void run({ reason: "interval" }).catch(() => undefined);
            }, VISIBLE_SYNC_INTERVAL_MS);
        };
        const onVisibility = () => {
            if (document.visibilityState === "visible") start();
            else stop();
        };
        if (!tauriClose.closeDialogOpen) start();
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            stop();
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [data, tauriClose.closeDialogOpen]);

    // Reconnecting runs an automatic sync; #257 owns any retry/offline policy.
    useEffect(() => {
        const onOnline = () => {
            const run = syncRef.current;
            if (run) void run({ reason: "online" }).catch(() => undefined);
        };
        window.addEventListener("online", onOnline);
        return () => {
            window.removeEventListener("online", onOnline);
        };
    }, []);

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
    useEffect(() => {
        const handler: CloseSyncHandler = {
            hasUnsyncedWork: () => data.hasUnsyncedWork(),
            pendingCount: () => data.pendingCount(),
            syncForClose: async () => {
                const result = await sync({ reason: "close" });
                return result.pendingCount;
            },
        };
        // The registration effect depends on the stable functions only: the
        // whole context value changes with `closeDialogOpen`, and re-registering
        // then would unregister the live handler every time the dialog opens or
        // closes.
        tauriClose.registerCloseSyncHandler(handler);
        return () => {
            tauriClose.unregisterCloseSyncHandler();
        };
    }, [data, sync, tauriClose.registerCloseSyncHandler, tauriClose.unregisterCloseSyncHandler]);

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
            // Only a local write schedules an auto-sync. A write made while a
            // sync is running is carried by exactly one follow-up instead.
            if (origin === "local") {
                if (syncingCountRef.current > 0) followupPendingRef.current = true;
                scheduleEditSync();
            }
            // The journal changes with merges (sync writes) and re-edits (local).
            setSupersededChanges(data.supersededChanges());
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
    }, [data, scheduleEditSync]);

    const dismissUnsyncedBanner = useCallback(() => setShowUnsyncedBanner(false), []);

    const currentJournal = journalSignature(supersededChanges);
    const showSupersededNotice = supersededChanges.length > 0 && dismissedJournal !== currentJournal;
    const dismissSupersededNotice = useCallback(() => {
        setDismissedJournal(journalSignature(dataRef.current.supersededChanges()));
    }, []);

    /** Reads the current Pending items only when a caller asks (dialog open). */
    const pendingItems = useCallback((): string[] => data.pendingItems(), [data]);

    const takeAccountSourceOfTruth = useCallback(async (): Promise<void> => {
        try {
            await data.discardPendingChanges();
        } catch (err) {
            if (!mountedRef.current || dataRef.current !== data) return;
            setErrorKind("sync");
            setError(err instanceof Error ? err.message : String(err));
            setStatus("error");
            return;
        }
        // Discarding writes a local change notification; drop the after-edit
        // timers it armed so a discarded state never syncs 30 s later.
        clearEditTimers();
        setShowUnsyncedBanner(false);
        setUnsynced([]);
        if (dataRef.current === data) setSupersededChanges(data.supersededChanges());
        // One ordinary manual sync pulls fresh and never sets the Behind lock.
        await sync({ reason: "manual" });
    }, [clearEditTimers, data, sync]);

    const resolveSupersededChange = useCallback(async (
        key: string,
        resolution: SupersededResolution,
    ): Promise<void> => {
        await data.resolveSupersededChange(key, resolution);
        if (dataRef.current === data) setSupersededChanges(data.supersededChanges());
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
        dismissUnsyncedBanner,
        isBehind,
        behindSince,
        preflightPending,
        lockActive,
        mayBeBehind,
        supersededChanges,
        showSupersededNotice,
        dismissSupersededNotice,
        takeAccountSourceOfTruth,
        resolveSupersededChange,
    };

    return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
};

export function useSync(): SyncContextValue {
    const ctx = useContext(SyncContext);
    if (!ctx) throw new Error("useSync must be inside SyncProvider");
    return ctx;
}

/** Reads sync context when a provider is present, for optional-prop dialogs. */
export function useOptionalSync(): SyncContextValue | undefined {
    return useContext(SyncContext);
}
