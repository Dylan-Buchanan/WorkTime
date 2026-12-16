import { acknowledgedPM, pmDocument } from "./pmRecords";
import { DataAccessAuthError, DataAccessJwtTimingError, DataAccessNetworkError } from "../DataAccess";
import type { SyncExecutor, SyncOptions, SyncResult } from "../DataAccess";
import type { LocalStagingStore } from "../staging/LocalStagingStore";
import type { PendingTimerCompletion, StagedOwnerRecord, SyncSnapshot } from "../staging/types";
import type { PushPlan, SyncRemote, UnsyncedRecord } from "./types";
import { buildPushPlan, commitAcknowledgedPush, mergePulledSnapshot, withoutRejected } from "./merge";
import { compareTimestamps, nowTimestamp } from "./timestamps";
import { applyCompletionLoser, applyCompletionWinner } from "./timerCompletions";
import { cadenceEditRequest, commitCadenceEdit, dropCadenceEdit, returnCadenceEditForReview } from "./cadenceEdits";
import type { GoalCadenceEditOutcome } from "./types";

function clone<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

const JWT_TIMING_RETRY_DELAYS_MS = [2_000, 5_000] as const;
/** Longest a bootstrap sync waits for another tab's lock before giving up. */
const BOOTSTRAP_LOCK_TIMEOUT_MS = 90_000;
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Cross-tab sync lock. Distinct from the staging store's `<staging key>:lock`,
 * which `store.update` takes inside this sync; sharing it would deadlock.
 */
const SYNC_LOCK_PREFIX = "worktime:sync:";

/** Keeps the first occurrence of each `entity`/`id` pair. */
function dedupeUnsynced(records: UnsyncedRecord[]): UnsyncedRecord[] {
    const seen = new Set<string>();
    const unique: UnsyncedRecord[] = [];
    for (const record of records) {
        const key = `${record.entity}\u0000${record.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(record);
    }
    return unique;
}

/** True when a push plan carries at least one entity/marker to apply. */
export function isPlanNonEmpty(plan: PushPlan): boolean {
    return (
        plan.taskUpserts.length > 0 ||
        plan.taskTombstones.length > 0 ||
        plan.logUpserts.length > 0 ||
        plan.logTombstones.length > 0 ||
        plan.habitUpserts.length > 0 ||
        plan.habitTombstones.length > 0 ||
        plan.habitCompletionUpserts.length > 0 ||
        plan.habitCompletionTombstones.length > 0 ||
        plan.todoUpserts.length > 0 ||
        plan.todoTombstones.length > 0 ||
        plan.todoCompletionUpserts.length > 0 ||
        plan.todoCompletionTombstones.length > 0 ||
        (plan.petActivityUpserts?.length ?? 0) > 0 ||
        (plan.petActivityTombstones?.length ?? 0) > 0 ||
        plan.petProfile != null || plan.petProfileTombstone != null ||
        (plan.petScheduleUpserts?.length ?? 0) > 0 || (plan.petScheduleTombstones?.length ?? 0) > 0 ||
        (plan.petNapUpserts?.length ?? 0) > 0 || (plan.petNapTombstones?.length ?? 0) > 0 ||
        (plan.energyUpserts?.length ?? 0) > 0 ||
        (plan.petWeightUpserts?.length ?? 0) > 0 || (plan.petWeightTombstones?.length ?? 0) > 0 ||
        (plan.petTrainingSkillUpserts?.length ?? 0) > 0 || (plan.petTrainingSkillTombstones?.length ?? 0) > 0 ||
        (plan.petFixationUpserts?.length ?? 0) > 0 || (plan.petFixationTombstones?.length ?? 0) > 0 ||
        (plan.petNotableEventUpserts?.length ?? 0) > 0 || (plan.petNotableEventTombstones?.length ?? 0) > 0 ||
        (plan.goalTrackerUpserts?.length ?? 0) > 0 || (plan.goalTrackerTombstones?.length ?? 0) > 0 ||
        (plan.goalUpserts?.length ?? 0) > 0 || (plan.goalTombstones?.length ?? 0) > 0 ||
        (plan.goalCheckInUpserts?.length ?? 0) > 0 || (plan.goalCheckInTombstones?.length ?? 0) > 0 ||
        plan.settings !== null ||
        plan.timerState !== null ||
        plan.pmProjectUpserts.length > 0 || plan.pmTaskUpserts.length > 0 ||
        plan.pmProjectTombstones.length > 0 || plan.pmTaskTombstones.length > 0 ||
        plan.pmMeta !== null ||
        plan.fullWipe === true
    );
}

/**
 * Builds the snapshot the server holds after a successful push: the current
 * baseline advanced by exactly the values/tombstones the plan acknowledged. The
 * timer `completed` guard is derived from the plan's `newGeneration` flag.
 */
export function pushedSnapshotFromPlan(record: StagedOwnerRecord, plan: PushPlan): SyncSnapshot {
    const base = record.lastSynced;
    if (!base) {
        throw new Error("Cannot build the pushed snapshot without a lastSynced baseline");
    }
    const pushed: SyncSnapshot = {
        goalTrackers: { ...base.goalTrackers },
        goalTrackerUpdatedAt: { ...base.goalTrackerUpdatedAt },
        goalTrackerTombstones: { ...base.goalTrackerTombstones },
        goals: { ...base.goals },
        goalUpdatedAt: { ...base.goalUpdatedAt },
        goalTombstones: { ...base.goalTombstones },
        goalCheckIns: { ...base.goalCheckIns },
        goalCheckInUpdatedAt: { ...base.goalCheckInUpdatedAt },
        goalCheckInTombstones: { ...base.goalCheckInTombstones },
        tasks: { ...base.tasks },
        logs: { ...base.logs },
        habits: { ...base.habits },
        habitCompletions: { ...base.habitCompletions },
        todos: { ...base.todos },
        todoCompletions: { ...base.todoCompletions },
        settings: { ...base.settings },
        timerState: { ...base.timerState },
        ...acknowledgedPM(base, plan.acknowledged),
        petActivityRecords: { ...base.petActivityRecords },
        petProfile: { ...base.petProfile },
        petScheduleItems: { ...base.petScheduleItems },
        petNapRecords: { ...base.petNapRecords },
        energyEntries: { ...base.energyEntries },
        petWeightEntries: { ...base.petWeightEntries },
        petTrainingSkills: { ...base.petTrainingSkills },
        petFixations: { ...base.petFixations },
        petNotableEvents: { ...base.petNotableEvents },
    };
    const ack = plan.acknowledged;

    for (const [id, value] of Object.entries(ack.taskUpserts)) {
        pushed.tasks[id] = { value: clone(value.value), updatedAt: value.updatedAt };
    }
    for (const id of Object.keys(ack.taskTombstones)) {
        delete pushed.tasks[id];
    }
    for (const [id, log] of Object.entries(ack.logUpserts)) {
        pushed.logs[id] = clone(log);
    }
    for (const id of Object.keys(ack.logTombstones)) {
        delete pushed.logs[id];
    }
    for (const [id, value] of Object.entries(ack.habitUpserts)) {
        pushed.habits[id] = { value: clone(value.value), updatedAt: value.updatedAt };
    }
    for (const id of Object.keys(ack.habitTombstones)) {
        delete pushed.habits[id];
    }
    for (const [id, completion] of Object.entries(ack.habitCompletionUpserts)) {
        pushed.habitCompletions[id] = clone(completion);
    }
    for (const id of Object.keys(ack.habitCompletionTombstones)) {
        delete pushed.habitCompletions[id];
    }
    for (const [id, value] of Object.entries(ack.todoUpserts)) {
        pushed.todos[id] = { value: clone(value.value), updatedAt: value.updatedAt };
    }
    for (const id of Object.keys(ack.todoTombstones)) {
        delete pushed.todos[id];
    }
    for (const [id, completion] of Object.entries(ack.todoCompletionUpserts)) {
        pushed.todoCompletions[id] = clone(completion);
    }
    for (const id of Object.keys(ack.todoCompletionTombstones)) {
        delete pushed.todoCompletions[id];
    }
    const applyPetCollection = <T>(
        target: Record<string, { value: T; updatedAt: string }>,
        upserts: Record<string, { value: T; updatedAt: string }> = {},
        tombstones: Record<string, { deletedAt: string }> = {},
    ) => {
        for (const [id, row] of Object.entries(upserts)) target[id] = clone(row);
        for (const id of Object.keys(tombstones)) delete target[id];
    };
    applyPetCollection(pushed.petActivityRecords, ack.petActivityUpserts, ack.petActivityTombstones);
    applyPetCollection(pushed.petScheduleItems, ack.petScheduleUpserts, ack.petScheduleTombstones);
    applyPetCollection(pushed.petNapRecords, ack.petNapUpserts, ack.petNapTombstones);
    applyPetCollection(pushed.energyEntries, ack.energyUpserts);
    applyPetCollection(pushed.petWeightEntries, ack.petWeightUpserts, ack.petWeightTombstones);
    applyPetCollection(pushed.petTrainingSkills, ack.petTrainingSkillUpserts, ack.petTrainingSkillTombstones);
    applyPetCollection(pushed.petFixations, ack.petFixationUpserts, ack.petFixationTombstones);
    applyPetCollection(pushed.petNotableEvents, ack.petNotableEventUpserts, ack.petNotableEventTombstones);
    applyPetCollection(pushed.goalTrackers, ack.goalTrackerUpserts, ack.goalTrackerTombstones);
    applyPetCollection(pushed.goals, ack.goalUpserts, ack.goalTombstones);
    applyPetCollection(pushed.goalCheckIns, ack.goalCheckInUpserts, ack.goalCheckInTombstones);
    if (ack.petProfile) pushed.petProfile = clone(ack.petProfile);
    if (ack.petProfileTombstone) pushed.petProfile = { value: null, updatedAt: null };
    if (ack.settings) pushed.settings = clone(ack.settings);
    if (ack.timerState) {
        pushed.timerState = {
            value: clone(ack.timerState.value),
            updatedAt: ack.timerState.updatedAt,
            completed: !plan.timerState?.newGeneration,
        };
    }
    if (ack.fullWipe) {
        // A successful wipe leaves only the default settings/timer rows and no
        // tasks or logs; PM, habits, and habit completions survive the wipe and
        // are never synthesized.
        pushed.tasks = {};
        pushed.logs = {};
        if (plan.settings) pushed.settings = clone(plan.settings);
        if (plan.timerState) {
            pushed.timerState = {
                value: clone(plan.timerState.value),
                updatedAt: plan.timerState.updatedAt,
                completed: false,
            };
        }
    }
    return pushed;
}

/**
 * Serialized pull -> merge -> completion CAS -> push coordinator for one owner.
 *
 * Focus, visibility, manual, bridge, close, and pagehide triggers that arrive
 * while a sync is running share the one in-flight promise instead of executing
 * overlapping pull/push cycles in one tab. `bestEffort` changes error
 * presentation/caller behavior only: it never skips a data-safety step.
 *
 * The attempt never pushes before a successful pull, is idempotent against an
 * unchanged server, and commits only the exact values/tombstones the push
 * acknowledged against the latest stored revision, so edits made while a sync
 * is in flight stay pending.
 */
export class SyncCoordinator implements SyncExecutor {
    private readonly ownerId: string;
    private readonly store: LocalStagingStore;
    private readonly remote: SyncRemote;
    private readonly now: () => Date;
    private readonly delay: (ms: number) => Promise<void>;
    private inFlight: Promise<SyncResult> | null = null;

    constructor(
        ownerId: string,
        store: LocalStagingStore,
        remote: SyncRemote,
        options?: { now?: () => Date; delay?: (ms: number) => Promise<void> },
    ) {
        this.ownerId = ownerId;
        this.store = store;
        this.remote = remote;
        this.now = options?.now ?? (() => new Date());
        this.delay = options?.delay ?? wait;
    }

    /** One read of the account's last-change marker; nothing is pulled or written. */
    fetchAccountLastChangedAt(): Promise<string | null> {
        return this.remote.fetchAccountLastChangedAt(this.ownerId);
    }

    sync(options: SyncOptions): Promise<SyncResult> {
        if (this.inFlight) {
            const shared = this.inFlight;
            if (options.bestEffort) {
                return shared.catch(() => this.skippedResult());
            }
            return shared;
        }

        const attempt = this.runWithSyncLock(options);
        this.inFlight = attempt;
        attempt.then(
            () => {
                if (this.inFlight === attempt) this.inFlight = null;
            },
            () => {
                if (this.inFlight === attempt) this.inFlight = null;
            },
        );
        if (options.bestEffort) {
            return attempt.catch(() => this.skippedResult());
        }
        return attempt;
    }

    /**
     * Cross-tab serialization around the pull/merge/push cycle. Same-tab calls
     * already share `inFlight`, so this lock only coordinates tabs. Automatic
     * triggers skip when another tab holds it and report the current staged
     * result without a network call; manual and close trigger wait. Bootstrap
     * waits too, but only up to a bound so a stuck other tab cannot wedge this
     * one forever. Without a lock manager the attempt runs unlocked, like the
     * staging store.
     */
    private async runWithSyncLock(options: SyncOptions): Promise<SyncResult> {
        const manager = typeof navigator !== "undefined" ? navigator.locks : undefined;
        if (!manager || typeof manager.request !== "function") return this.performSync(options);
        const name = `${SYNC_LOCK_PREFIX}${this.ownerId}`;
        if (options.reason === "manual" || options.reason === "close") {
            return manager.request(name, async () => this.performSync(options));
        }
        if (options.reason === "bootstrap") {
            // Bootstrap has nothing to flush yet and must not leave the tab
            // waiting on a lock it may never get. On timeout report a skipped
            // result (no network call); later triggers and the 30 s edit wait
            // carry the work.
            let started = false;
            let timedOut = false;
            const controller = new AbortController();
            const timer = setTimeout(() => {
                timedOut = true;
                controller.abort();
            }, BOOTSTRAP_LOCK_TIMEOUT_MS);
            try {
                return await manager.request(name, { signal: controller.signal }, async () => {
                    started = true;
                    clearTimeout(timer);
                    return this.performSync(options);
                });
            } catch (error) {
                if (timedOut && !started) return this.skippedResult();
                throw error;
            } finally {
                clearTimeout(timer);
            }
        }
        // The Web Locks spec always invokes the callback, handing it `null`
        // when the lock is unavailable. Another tab is then syncing and shares
        // the same staging store, so its attempt carries these changes: skip
        // this one without a network call and report the current staged result.
        return manager.request(name, { ifAvailable: true }, async (lock) => {
            if (lock === null) return this.skippedResult();
            return this.performSync(options);
        });
    }

    /**
     * Refreshes once for auth failures. A narrowly identified JWT clock error
     * gets two delayed retries for ordinary automatic triggers. Every retry
     * starts from persisted staging; exit paths and manual sync never wait.
     */
    private async performSync(options: SyncOptions): Promise<SyncResult> {
        const retryTiming = options.reason === "bootstrap" || options.reason === "focus" ||
            options.reason === "visibility" || options.reason === "bridge";
        let refreshed = false;
        let timingRetries = 0;
        for (;;) {
            try {
                return await this.syncOnce();
            } catch (error) {
                if (error instanceof DataAccessAuthError && !refreshed) {
                    refreshed = true;
                    await this.remote.refreshSession(this.ownerId);
                    continue;
                }
                if (retryTiming && error instanceof DataAccessJwtTimingError &&
                    timingRetries < JWT_TIMING_RETRY_DELAYS_MS.length) {
                    await this.delay(JWT_TIMING_RETRY_DELAYS_MS[timingRetries++]);
                    continue;
                }
                throw error;
            }
        }
    }

    private async syncOnce(): Promise<SyncResult> {
        // Records whose server Edit time cannot be parsed are skipped by every
        // merge in this sync; the final result reports them once each.
        const skipped: UnsyncedRecord[] = [];
        // 0. Staged Cadence changes go first, each as one operation against the
        //    Check-ins the user reviewed. A change the server refuses comes back
        //    for review and the rest of the sync continues (F-006).
        await this.applyCadenceEdits(skipped);
        // Superseded entries recorded by this sync's merges stay until a later
        // sync confirms their records.
        const journalAtStart = this.store.read(this.ownerId).supersededChanges;

        // 1. Pull first. A failed initial pull leaves `initialized` untouched and
        //    no remote write method is ever reached. The account's marker is
        //    read just before, so the pull holds every change up to it.
        const markerBeforePull = await this.readAccountMarker();
        const pulled = await this.remote.pull(this.ownerId);

        // 2. Merge the pull into the latest stored revision and persist the real
        //    baseline. The merge always advances `initialized` to true.
        await this.store.update(this.ownerId, (current) => {
            const merged = mergePulledSnapshot(current, pulled, this.now());
            skipped.push(...merged.skipped);
            return merged.record;
        }, { origin: "sync" });

        // 3. Resolve pending completion entries chronologically. Each entry may
        //    install a local-only generation only when the local timer LWW wins,
        //    then replays the CAS and pulls again before winner/loser
        //    reconciliation.
        const entries = [...this.store.read(this.ownerId).pendingCompletions].sort(
            (a, b) => a.sequence - b.sequence,
        );
        let completionError: unknown = null;
        for (const entry of entries) {
            try {
                await this.resolveCompletion(entry, skipped);
            } catch (error) {
                // Auth failures still need the outer refresh/retry path. Other
                // completion failures leave the journal entry intact, but must
                // not block unrelated staged changes from being pushed below.
                if (error instanceof DataAccessAuthError) throw error;
                completionError ??= error;
            }
        }

        // 4. Re-read the latest staging record and push any non-empty ordinary
        //    delta. completionMask excludes unresolved completion-owned
        //    entities from this plan, so unrelated settings/PM/task changes can
        //    safely move forward while a completion journal entry is retried.
        //    The server saves each record on its own; only the records it
        //    accepted are recorded as uploaded. Records rejected as older or
        //    failed keep their Last-synced copy and Edit time, so they stay
        //    Pending items and are retried (and field-merged) next sync.
        const latest = this.store.read(this.ownerId);
        const plan = buildPushPlan(latest, this.now());
        let pushFailed: UnsyncedRecord[] = [];
        let markerAfterPush: string | null = null;
        if (isPlanNonEmpty(plan)) {
            const outcome = await this.remote.push(this.ownerId, plan);
            const accepted = withoutRejected(plan, outcome);
            pushFailed = outcome.failed.map(({ entity, id, reason }) => ({ entity, id, reason }));
            await this.store.update(this.ownerId, (current) => {
                // A storage clear during the push replaces the record; the
                // fresh record has no baseline and must never be treated as
                // the acknowledged owner of this push.
                if (current.lastSynced === null) return current;
                const journaledNow = new Set(Object.entries(current.supersededChanges)
                    .filter(([key, entry]) => journalAtStart[key]?.supersededAt !== entry.supersededAt)
                    .map(([key]) => key));
                return commitAcknowledgedPush(current, accepted, pushedSnapshotFromPlan(current, accepted), journaledNow);
            }, { origin: "sync" });
            // The push itself moved the marker; this Surface wrote it, so it
            // must not read as Behind afterwards.
            markerAfterPush = await this.readAccountMarker();
        }

        // 5. Record the end of this successful sync as the Surface's last pull
        //    time: after the push, so the last writer is never Behind. A failed
        //    sync throws before reaching here and leaves it unchanged.
        const pulledAt = [markerBeforePull, markerAfterPush]
            .reduce<string>((latest, candidate) =>
                candidate !== null && compareTimestamps(candidate, latest) > 0 ? candidate : latest, nowTimestamp(this.now()));
        await this.store.update(this.ownerId, (current) => {
            if (current.lastSynced === null) return current;
            if (current.lastPulledAt !== null && compareTimestamps(current.lastPulledAt, pulledAt) >= 0) return current;
            return { ...current, lastPulledAt: pulledAt };
        }, { origin: "sync" });

        // 6. Return the final local state, PM slice, pending count, and
        //    initialized flag plus every record the sync could not send.
        const final = this.store.read(this.ownerId);
        const result = {
            state: clone(final.state),
            pmState: clone(pmDocument(final)),
            pendingCount: this.store.pendingCount(this.ownerId),
            initialized: final.initialized,
            unsynced: dedupeUnsynced([...skipped, ...pushFailed]),
            // A non-auth completion failure leaves the journal entry pending,
            // but the rest of the sync (including the push) still succeeded.
            // Only an auth failure propagates to the refresh/retry path.
            completionPending: completionError !== null,
        };
        return result;
    }

    /**
     * Best-effort marker read inside a sync. The marker only keeps this
     * Surface's last pull time in the account's clock; a failed read never
     * fails the sync, which then falls back to this device's clock.
     */
    private async readAccountMarker(): Promise<string | null> {
        try {
            return await this.remote.fetchAccountLastChangedAt(this.ownerId);
        } catch {
            return null;
        }
    }

    private async applyCadenceEdits(skipped: UnsyncedRecord[]): Promise<void> {
        const initial = this.store.read(this.ownerId);
        if (!initial.initialized || initial.lastSynced === null) return;
        for (const trackerId of Object.keys(initial.goalCadenceEdits ?? {}).sort()) {
            const record = this.store.read(this.ownerId);
            const marker = record.goalCadenceEdits?.[trackerId];
            if (!marker || record.lastSynced === null) continue;
            const request = cadenceEditRequest(record, trackerId);
            if (request === null) {
                await this.store.update(this.ownerId, (current) => dropCadenceEdit(current, trackerId), { origin: "sync" });
                continue;
            }
            let outcome: GoalCadenceEditOutcome | null;
            try {
                outcome = await this.remote.applyGoalCadenceEdit(this.ownerId, request);
            } catch (error) {
                // Brief network, timing and login problems keep the change staged
                // for the next sync; any other refusal returns it for review.
                if (error instanceof DataAccessAuthError || error instanceof DataAccessJwtTimingError ||
                    error instanceof DataAccessNetworkError) throw error;
                console.warn("[Sync] Cadence change could not be applied", error);
                outcome = null;
                skipped.push({ entity: "goalTrackerUpserts", id: trackerId, reason: "cadence_change_failed" });
            }
            await this.store.update(this.ownerId, (current) => {
                if (current.lastSynced === null) return current;
                if (outcome?.status === "applied") {
                    const committed = commitCadenceEdit(current, request, outcome.trackerUpdatedAt);
                    // A newer Cadence change made while this one was in flight
                    // stays staged on top of the new Last-synced copies.
                    const newer = current.goalCadenceEdits?.[trackerId];
                    return newer && newer.editedAt !== marker.editedAt
                        ? { ...committed, goalCadenceEdits: { ...committed.goalCadenceEdits, [trackerId]: newer } }
                        : committed;
                }
                return returnCadenceEditForReview(current, trackerId, outcome ? "changed-elsewhere" : "failed", this.now());
            }, { origin: "sync" });
        }
    }

    private async resolveCompletion(entry: PendingTimerCompletion, skipped: UnsyncedRecord[]): Promise<void> {
        if (entry.localOnlyGeneration && this.localTimerLwwWins(entry)) {
            // The install decision may rest on an empty timer baseline (the last
            // pull observed no timer row). A concurrent tab could have started a
            // timer since that pull; re-pull in that window so a newer remote row
            // blocks the install instead of being overwritten by it.
            const baselineTimerUpdatedAt = this.store.read(this.ownerId).lastSynced?.timerState.updatedAt ?? null;
            if (baselineTimerUpdatedAt === null) {
                const now = this.now();
                const recheck = await this.remote.pull(this.ownerId);
                await this.store.update(this.ownerId, (current) => {
                    const merged = mergePulledSnapshot(current, recheck, now);
                    skipped.push(...merged.skipped);
                    return merged.record;
                }, { origin: "sync" });
            }
            if (this.localTimerLwwWins(entry)) {
                await this.remote.installTimerGeneration(this.ownerId, entry);
            }
        }

        const applied = await this.remote.completeTimer(this.ownerId, entry);

        // Pull again before applying the winner/loser reconciliation so the
        // reconciliation observes the server state produced by the CAS attempt.
        // Capture the sanitized snapshot the merge actually used: an unreadable
        // server Edit time must never be copied into the baseline.
        const now = this.now();
        const freshPull = await this.remote.pull(this.ownerId);
        let completionBaseline = freshPull;
        await this.store.update(this.ownerId, (current) => {
            const merged = mergePulledSnapshot(current, freshPull, now);
            skipped.push(...merged.skipped);
            completionBaseline = merged.remoteBaseline;
            return merged.record;
        }, { origin: "sync" });
        await this.store.update(this.ownerId, (current) =>
            applied
                ? applyCompletionWinner(current, entry, completionBaseline)
                : applyCompletionLoser(current, entry, completionBaseline, now),
            { origin: "sync" },
        );
    }

    /**
     * True when a local-only generation's completion is newer than the remote
     * timer row, so its generation may be installed on the server before the CAS
     * replay. A missing remote timer row means the local generation wins; an
     * exact timestamp tie follows the merge convention and goes to the remote.
     */
    private localTimerLwwWins(entry: PendingTimerCompletion): boolean {
        const remoteUpdatedAt = this.store.read(this.ownerId).lastSynced?.timerState.updatedAt ?? null;
        if (remoteUpdatedAt === null) return true;
        return compareTimestamps(entry.completedAt, remoteUpdatedAt) > 0;
    }

    /** Reads the persisted record so a best-effort failure never rejects. */
    private currentBestEffortResult(): SyncResult {
        const record = this.store.read(this.ownerId);
        return {
            state: clone(record.state),
            pmState: clone(pmDocument(record)),
            pendingCount: this.store.pendingCount(this.ownerId),
            initialized: record.initialized,
            // A failed attempt reports no per-record outcome.
            unsynced: [],
            // Whatever is still journaled could not be resolved by this attempt.
            completionPending: record.pendingCompletions.length > 0,
        };
    }

    /**
     * The best-effort result for a call that made no server visit (another tab
     * held the lock, or the bootstrap wait timed out). `skipped` keeps the
     * consumer from treating it as a successful sync.
     */
    private skippedResult(): SyncResult {
        return { ...this.currentBestEffortResult(), skipped: true };
    }
}
