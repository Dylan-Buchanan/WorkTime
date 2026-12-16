import { emptyPMRecords } from "./types";
import { defaultAppState } from "../../engine";
import { pendingRecordKeys, withoutReeditedSuperseded } from "../sync/merge";
import {
    STAGING_SCHEMA_VERSION,
    MAX_PENDING_COMPLETIONS,
    StagingStorageError,
    parseStagedOwnerRecord,
    type StagedOwnerRecord,
} from "./types";

/** Minimal storage interface compatible with `window.localStorage`. */
export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

/** Storage key prefix for the per-owner staging records. */
export const STAGING_STORAGE_PREFIX = "worktime:staging:v1:";

export function stagingKey(ownerId: string): string {
    return `${STAGING_STORAGE_PREFIX}${ownerId}`;
}

/**
 * Maps a storage key to the owner it belongs to, or `null` when the key is not
 * a staging record. Lets storage-event wiring filter `worktime:staging:v1:*`
 * keys without touching GoTrue `sb-...-auth-token` or `pm_state_v1` keys.
 */
export function stagingOwnerId(key: string): string | null {
    return key.startsWith(STAGING_STORAGE_PREFIX) ? key.slice(STAGING_STORAGE_PREFIX.length) : null;
}

/** Fresh, uninitialized record for an owner that has no persisted record. */
function freshRecord(ownerId: string): StagedOwnerRecord {
    return {
        schemaVersion: STAGING_SCHEMA_VERSION,
        ownerId,
        revision: 0,
        initialized: false,
        state: defaultAppState(),
        ...emptyPMRecords(),
        taskUpdatedAt: {},
        settingsUpdatedAt: null,
        timerUpdatedAt: null,
        timerCompleted: false,
        taskTombstones: {},
        logTombstones: {},
        fullWipe: null,
        pendingCompletions: [],
        unbootstrapped: false,
        lastSynced: null,
        lastPulledAt: null,
        supersededChanges: {},
        habits: {},
        habitCompletions: {},
        habitUpdatedAt: {},
        habitTombstones: {},
        habitCompletionTombstones: {},
        todos: {},
        todoUpdatedAt: {},
        todoTombstones: {},
        todoCompletions: {},
        todoCompletionTombstones: {},
        goalTrackers: {},
        goalTrackerUpdatedAt: {},
        goalTrackerTombstones: {},
        goals: {},
        goalUpdatedAt: {},
        goalTombstones: {},
        goalCheckIns: {},
        goalCheckInUpdatedAt: {},
        goalCheckInTombstones: {},
        goalCadenceEdits: {},
        goalCadenceReviews: {},
        petActivityRecords: {},
        petActivityUpdatedAt: {},
        petActivityTombstones: {},
        petProfile: null,
        petProfileUpdatedAt: null,
        petProfileTombstone: null,
        petScheduleItems: {},
        petScheduleUpdatedAt: {},
        petScheduleTombstones: {},
        petReminderMarks: {},
        petNapRecords: {},
        petNapUpdatedAt: {},
        petNapTombstones: {},
        energyEntries: {}, energyUpdatedAt: {},
        petWeightEntries: {},
        petWeightUpdatedAt: {},
        petWeightTombstones: {},
        petTrainingSkills: {},
        petTrainingSkillUpdatedAt: {},
        petTrainingSkillTombstones: {},
        petFixations: {},
        petFixationUpdatedAt: {},
        petFixationTombstones: {},
        petNotableEvents: {},
        petNotableEventUpdatedAt: {},
        petNotableEventTombstones: {},
    };
}

/**
 * True when a record that has never synced carries staged local rows. Before
 * the first pull there is no baseline, so any staged goal or pet row would be
 * lost by a refresh; `unbootstrapped` covers the rest of the domains.
 */
function hasUninitializedStagedEdits(record: StagedOwnerRecord): boolean {
    return (
        Object.keys(record.goalTrackers).length > 0 ||
        Object.keys(record.goalTrackerTombstones).length > 0 ||
        Object.keys(record.goals).length > 0 ||
        Object.keys(record.goalTombstones).length > 0 ||
        Object.keys(record.goalCheckIns).length > 0 ||
        Object.keys(record.goalCheckInTombstones).length > 0 ||
        Object.keys(record.petActivityRecords).length > 0 ||
        Object.keys(record.petActivityTombstones).length > 0 ||
        Object.keys(record.petScheduleItems).length > 0 ||
        Object.keys(record.petScheduleTombstones).length > 0 ||
        Object.keys(record.petNapRecords).length > 0 ||
        Object.keys(record.petNapTombstones).length > 0 ||
        Object.keys(record.energyEntries).length > 0 ||
        Object.keys(record.petWeightEntries).length > 0 ||
        Object.keys(record.petWeightTombstones).length > 0 ||
        Object.keys(record.petTrainingSkills).length > 0 ||
        Object.keys(record.petTrainingSkillTombstones).length > 0 ||
        Object.keys(record.petFixations).length > 0 ||
        Object.keys(record.petFixationTombstones).length > 0 ||
        Object.keys(record.petNotableEvents).length > 0 ||
        Object.keys(record.petNotableEventTombstones).length > 0 ||
        record.petProfile !== null ||
        record.petProfileTombstone !== null
    );
}

/**
 * Who wrote a staged record: the sync coordinator's own bookkeeping (`"sync"`),
 * a local command in this tab (`"local"`, the default), or another Surface's
 * write observed through a storage refresh (`"external"`). The sync bar uses it
 * to hold its pending badge steady while a sync runs.
 */
export type StoreChangeOrigin = "sync" | "local" | "external";

export interface StoreChangeEvent {
    origin: StoreChangeOrigin;
}

export interface StoreUpdateOptions {
    origin?: StoreChangeOrigin;
}

type Listener = (event: StoreChangeEvent) => void;

/**
 * Per-owner localStorage staging store. The persisted record is the only source
 * of truth; nothing is cached, so `localStorage.clear()` and other-tab writes
 * are observed on every read. This class does not listen for browser `storage`
 * events — React lifecycle wiring owns that event and calls
 * `replaceFromExternal`/notifies views.
 */
export class LocalStagingStore {
    private readonly storage: StorageLike;
    private readonly listeners = new Map<string, Set<Listener>>();

    constructor(storage: StorageLike, _options?: { now?: () => Date }) {
        this.storage = storage;
    }

    /** Reads the current persisted record (or a fresh uninitialized default). */
    read(ownerId: string): StagedOwnerRecord {
        const raw = this.storage.getItem(stagingKey(ownerId));
        if (raw === null) return freshRecord(ownerId);
        return parseStagedOwnerRecord(raw, ownerId);
    }

    /**
     * Re-reads the latest record immediately before applying the mutation,
     * increments `revision`, persists, then notifies same-tab subscribers with
     * the write's origin. Write failures surface as `StagingStorageError` and
     * never notify.
     *
     * The per-owner record is shared by every PWA tab, so the whole
     * read-modify-write runs inside a cross-context lock scoped to the owner.
     * Tabs serialize on the lock and each re-reads the record inside it, so a
     * concurrent tab can never overwrite a newer record with a stale snapshot.
     * When the Web Locks API is unavailable (older webviews, tests) the write
     * falls back to the single-context path.
     *
     * `origin` defaults to `"local"`; the sync coordinator passes `"sync"` for
     * its own merge/commit writes so the pending badge can ignore them. A
     * mutation that returns the identical `current` record is a no-op: nothing
     * is persisted and no subscriber is notified.
     */
    async update(
        ownerId: string,
        mutate: (current: StagedOwnerRecord) => StagedOwnerRecord,
        options?: StoreUpdateOptions,
    ): Promise<StagedOwnerRecord> {
        const outcome = await this.withOwnerLock(ownerId, () => {
            const current = this.read(ownerId);
            const next = mutate(current);
            if (next.ownerId !== ownerId) {
                throw new StagingStorageError(`Staged update produced a different owner than "${ownerId}"`);
            }
            if (next.schemaVersion !== STAGING_SCHEMA_VERSION) {
                throw new StagingStorageError(
                    `Staged update produced an unsupported schema version for owner "${ownerId}"`,
                );
            }
            if (!Array.isArray(next.pendingCompletions) || next.pendingCompletions.length > MAX_PENDING_COMPLETIONS) {
                throw new StagingStorageError(
                    `Staging record for owner "${ownerId}" exceeds the maximum of ${MAX_PENDING_COMPLETIONS} pending completions`,
                );
            }
            // An identity result is a no-op: the plan that produced it became
            // empty after the caller's out-of-lock pre-check, so writing would
            // bump `revision` and notify subscribers for nothing.
            if (next === current) return { record: current, wrote: false };
            // Editing a record again settles its superseded entry: the new
            // edit is now the Surface's intent for that record.
            const edited = (options?.origin ?? "local") === "sync" ? next : withoutReeditedSuperseded(current, next);
            const stored: StagedOwnerRecord = {
                ...edited,
                ownerId,
                schemaVersion: STAGING_SCHEMA_VERSION,
                revision: current.revision + 1,
                unbootstrapped: next.initialized ? false : current.unbootstrapped || next !== current,
            };
            try {
                this.storage.setItem(stagingKey(ownerId), JSON.stringify(stored));
            } catch (error) {
                throw new StagingStorageError(
                    `Unable to persist staging record for owner "${ownerId}": ${
                        error instanceof Error ? error.message : String(error)
                    }`,
                );
            }
            return { record: stored, wrote: true };
        });
        if (outcome.wrote) this.notify(ownerId, options?.origin ?? "local");
        return outcome.record;
    }

    /**
     * Internal discard step of Take the account source of truth: replaces the
     * local view with the Last-synced copy and removes every pending marker
     * and superseded entry. Before the first successful pull there is no
     * baseline to restore, so discarding returns the owner to a fresh
     * uninitialized record. The last pull time survives a discard: the Surface
     * still records what it last pulled, and the following sync pulls the
     * account source of truth fresh.
     */
    async discardPendingChanges(ownerId: string): Promise<StagedOwnerRecord> {
        const persisted = await this.withOwnerLock(ownerId, () => {
            const current = this.read(ownerId);
            const baseline = current.lastSynced;
            const defaults = defaultAppState();
            const timer = baseline?.timerState.value ?? {
                active_task: defaults.active_task,
                current_cycle_pomodoros: defaults.current_cycle_pomodoros,
                timer: defaults.timer,
            };
            const next: StagedOwnerRecord = baseline === null
                ? freshRecord(ownerId)
                : {
                    ...freshRecord(ownerId),
                    ownerId,
                    initialized: true,
                    state: {
                        tasks: Object.fromEntries(
                            Object.entries(baseline.tasks).map(([id, row]) => [id, row.value]),
                        ),
                        logs: Object.values(baseline.logs),
                        settings: baseline.settings.value ?? defaults.settings,
                        active_task: timer.active_task,
                        current_cycle_pomodoros: timer.current_cycle_pomodoros,
                        timer: timer.timer,
                    },
                    pmProjects: baseline.pmProjects,
                    pmTasks: baseline.pmTasks,
                    pmMeta: baseline.pmMeta,
                    pmProjectUpdatedAt: baseline.pmProjectUpdatedAt,
                    pmTaskUpdatedAt: baseline.pmTaskUpdatedAt,
                    pmProjectTombstones: baseline.pmProjectTombstones,
                    pmTaskTombstones: baseline.pmTaskTombstones,
                    timerCompleted: baseline.timerState.completed,
                    lastSynced: baseline,
                    lastPulledAt: current.lastPulledAt,
                    habits: Object.fromEntries(
                        Object.entries(baseline.habits).map(([id, row]) => [id, row.value]),
                    ),
                    habitCompletions: { ...baseline.habitCompletions },
                    todos: Object.fromEntries(
                        Object.entries(baseline.todos).map(([id, row]) => [id, row.value]),
                    ),
                    todoCompletions: { ...baseline.todoCompletions },
                    goalTrackers: Object.fromEntries(Object.entries(baseline.goalTrackers).map(([id, row]) => [id, row.value])),
                    goalTrackerUpdatedAt: {}, goalTrackerTombstones: {},
                    goals: Object.fromEntries(Object.entries(baseline.goals).map(([id, row]) => [id, row.value])),
                    goalUpdatedAt: {}, goalTombstones: {},
                    goalCheckIns: Object.fromEntries(Object.entries(baseline.goalCheckIns).map(([id, row]) => [id, row.value])),
                    goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
                    petActivityRecords: Object.fromEntries(Object.entries(baseline.petActivityRecords).map(([id, row]) => [id, row.value])),
                    petActivityUpdatedAt: {},
                    petActivityTombstones: {},
                    petProfile: baseline.petProfile.value,
                    petProfileUpdatedAt: null,
                    petProfileTombstone: null,
                    petScheduleItems: Object.fromEntries(Object.entries(baseline.petScheduleItems).map(([id, row]) => [id, row.value])),
                    petScheduleUpdatedAt: {},
                    petScheduleTombstones: {},
                    petReminderMarks: { ...current.petReminderMarks },
                    petNapRecords: Object.fromEntries(Object.entries(baseline.petNapRecords).map(([id, row]) => [id, row.value])),
                    petNapUpdatedAt: {}, petNapTombstones: {},
                    energyEntries: Object.fromEntries(Object.entries(baseline.energyEntries).map(([id, row]) => [id, row.value])),
                    energyUpdatedAt: {},
                    petWeightEntries: Object.fromEntries(Object.entries(baseline.petWeightEntries).map(([id, row]) => [id, row.value])),
                    petWeightUpdatedAt: {}, petWeightTombstones: {},
                    petTrainingSkills: Object.fromEntries(Object.entries(baseline.petTrainingSkills).map(([id, row]) => [id, row.value])),
                    petTrainingSkillUpdatedAt: {}, petTrainingSkillTombstones: {},
                    petFixations: Object.fromEntries(Object.entries(baseline.petFixations).map(([id, row]) => [id, row.value])),
                    petFixationUpdatedAt: {}, petFixationTombstones: {},
                    petNotableEvents: Object.fromEntries(Object.entries(baseline.petNotableEvents).map(([id, row]) => [id, row.value])),
                    petNotableEventUpdatedAt: {}, petNotableEventTombstones: {},
                };
            const stored = { ...next, revision: current.revision + 1 };
            try {
                this.storage.setItem(stagingKey(ownerId), JSON.stringify(stored));
            } catch (error) {
                throw new StagingStorageError(
                    `Unable to discard pending changes for owner "${ownerId}": ${
                        error instanceof Error ? error.message : String(error)
                    }`,
                );
            }
            return stored;
        });
        this.notify(ownerId, "local");
        return persisted;
    }

    /**
     * Runs the read-modify-write inside the owner-scoped cross-context lock.
     * The lock name is derived from the staging key so unrelated owners never
     * serialize against each other. Any lock-API failure falls back to the
     * unlocked path so a broken lock manager can never block persistence; the
     * mutation itself runs exactly once because the fallback only applies when
     * the manager is absent, not when its callback rejects.
     */
    private async withOwnerLock<R>(ownerId: string, run: () => R): Promise<R> {
        const manager = typeof navigator !== "undefined" ? navigator.locks : undefined;
        if (!manager || typeof manager.request !== "function") return run();
        return manager.request(`${stagingKey(ownerId)}:lock`, async () => run());
    }

    /** Re-reads after an external change and refreshes same-tab subscribers. */
    replaceFromExternal(ownerId: string): StagedOwnerRecord {
        const record = this.read(ownerId);
        this.notify(ownerId, "external");
        return record;
    }

    /** Subscribes a same-tab listener; returns an unsubscribe function. */
    subscribe(ownerId: string, listener: Listener): () => void {
        let set = this.listeners.get(ownerId);
        if (!set) {
            set = new Set();
            this.listeners.set(ownerId, set);
        }
        set.add(listener);
        return () => {
            const current = this.listeners.get(ownerId);
            current?.delete(listener);
            if (current && current.size === 0) this.listeners.delete(ownerId);
        };
    }

    /**
     * The one pending rule's size: exactly the records the next sync would send.
     * Zero before the first sync by design; use `hasUnsyncedWork` for the
     * recovery banner and the native close warning there.
     */
    pendingCount(ownerId: string): number {
        return this.pendingKeys(ownerId).size;
    }

    /** The one pending rule's records, one key each (see `pendingCount`). */
    pendingKeys(ownerId: string): ReadonlySet<string> {
        return pendingRecordKeys(this.read(ownerId));
    }

    hasPending(ownerId: string): boolean {
        return this.pendingKeys(ownerId).size > 0;
    }

    /**
     * True when a refresh would lose staged local work: there are pending
     * records, or the record has never synced and carries staged edits (the
     * `unbootstrapped` flag or uninitialized goal/pet rows). Before the first
     * sync the pending rule is empty by construction, so it is never computed.
     */
    hasUnsyncedWork(ownerId: string): boolean {
        const record = this.read(ownerId);
        if (!record.initialized || record.lastSynced === null) {
            return record.unbootstrapped || hasUninitializedStagedEdits(record);
        }
        return pendingRecordKeys(record).size > 0;
    }

    private notify(ownerId: string, origin: StoreChangeOrigin): void {
        const set = this.listeners.get(ownerId);
        if (!set) return;
        const event: StoreChangeEvent = { origin };
        for (const listener of [...set]) {
            try {
                listener(event);
            } catch {
                // A subscriber failure must not break persistence or other listeners.
            }
        }
    }
}
