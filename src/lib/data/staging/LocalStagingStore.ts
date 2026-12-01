import { defaultAppState } from "../../engine";
import type { AppStateData } from "../../../state/types";
import { canonicalTimestamp } from "../sync/timestamps";
import { deepValuesEqual } from "./serialization";
import {
    STAGING_SCHEMA_VERSION,
    MAX_PENDING_COMPLETIONS,
    StagingStorageError,
    parseStagedOwnerRecord,
    type StagedOwnerRecord,
    type SyncSnapshot,
    type TimerStateSlice,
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
        pmState: null,
        taskUpdatedAt: {},
        settingsUpdatedAt: null,
        timerUpdatedAt: null,
        pmUpdatedAt: null,
        timerCompleted: false,
        taskTombstones: {},
        logTombstones: {},
        fullWipe: null,
        pendingCompletions: [],
        unbootstrapped: false,
        lastSynced: null,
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

function timerSliceOf(state: AppStateData): TimerStateSlice {
    return {
        active_task: state.active_task,
        current_cycle_pomodoros: state.current_cycle_pomodoros,
        timer: state.timer,
    };
}

/**
 * True when a local singleton differs from its baseline. A non-null local stamp
 * wins (the record stamps every write); a null stamp falls back to a defensive
 * value comparison so an edit that was never stamped is still detected.
 */
function versionedChanged(
    localStamp: string | null,
    baselineStamp: string | null,
    localValue: unknown,
    baselineValue: unknown,
): boolean {
    if (localStamp !== null) return !sameStamp(localStamp, baselineStamp);
    return baselineValue !== null && !deepValuesEqual(localValue, baselineValue);
}

/** True when two Edit times name the same moment; unreadable ones compare by text. */
function sameStamp(a: string | null | undefined, b: string | null | undefined): boolean {
    if (a === null || a === undefined || b === null || b === undefined) return a === b;
    try {
        return canonicalTimestamp(a) === canonicalTimestamp(b);
    } catch {
        return a === b;
    }
}

function pmDiffers(record: StagedOwnerRecord, base: SyncSnapshot): boolean {
    return versionedChanged(record.pmUpdatedAt, base.pmState.updatedAt, record.pmState, base.pmState.value);
}

/**
 * Habit deltas relative to the baseline. Each current habit that differs from
 * `base.habits` and carries a new/different `habitUpdatedAt` stamp counts as
 * one item; each habit tombstone counts only while the baseline still carries
 * that habit, matching the task/task-tombstone comparison used for the plan.
 */
function countHabitDeltas(record: StagedOwnerRecord, base: SyncSnapshot): number {
    let count = 0;
    const habitIds = new Set<string>([...Object.keys(record.habits), ...Object.keys(base.habits)]);
    for (const id of habitIds) {
        const current = record.habits[id];
        if (!current) continue; // local removal is represented by its tombstone below.
        const baseline = base.habits[id];
        const localStamp = record.habitUpdatedAt[id];
        const baselineStamp = baseline?.updatedAt;
        const valueUnchanged = baseline !== undefined && deepValuesEqual(current, baseline.value);
        const neverTouchedLocally = baseline !== undefined && localStamp === undefined;
        const stampUnchanged = baseline !== undefined && sameStamp(localStamp, baselineStamp);
        if (valueUnchanged && (neverTouchedLocally || stampUnchanged)) continue;
        count += 1;
    }
    for (const id of Object.keys(record.habitTombstones)) {
        if (base.habits[id]) count += 1;
    }
    return count;
}

/**
 * Habit completion deltas relative to the baseline. Each current completion
 * whose value differs from `base.habitCompletions[id]` counts as one item; each
 * completion tombstone counts only while the baseline still carries it.
 */
function countHabitCompletionDeltas(record: StagedOwnerRecord, base: SyncSnapshot): number {
    let count = 0;
    const completionIds = new Set<string>([
        ...Object.keys(record.habitCompletions),
        ...Object.keys(base.habitCompletions),
    ]);
    for (const id of completionIds) {
        const current = record.habitCompletions[id];
        if (!current) continue;
        const baseline = base.habitCompletions[id] ?? null;
        if (baseline !== null && deepValuesEqual(current, baseline)) continue;
        count += 1;
    }
    for (const id of Object.keys(record.habitCompletionTombstones)) {
        if (base.habitCompletions[id]) count += 1;
    }
    return count;
}

function countTodoDeltas(record: StagedOwnerRecord, base: SyncSnapshot): number {
    let count = 0;
    const ids = new Set<string>([...Object.keys(record.todos), ...Object.keys(base.todos)]);
    for (const id of ids) {
        const current = record.todos[id];
        if (!current) continue;
        const baseline = base.todos[id];
        const localStamp = record.todoUpdatedAt[id];
        const valueUnchanged = baseline !== undefined && deepValuesEqual(current, baseline.value);
        if (valueUnchanged && (localStamp === undefined || sameStamp(localStamp, baseline.updatedAt))) continue;
        count += 1;
    }
    for (const id of Object.keys(record.todoTombstones)) {
        if (base.todos[id]) count += 1;
    }
    return count;
}

function countTodoCompletionDeltas(record: StagedOwnerRecord, base: SyncSnapshot): number {
    let count = 0;
    const ids = new Set([...Object.keys(record.todoCompletions), ...Object.keys(base.todoCompletions)]);
    for (const id of ids) {
        const current = record.todoCompletions[id];
        if (!current) continue;
        if (base.todoCompletions[id] && deepValuesEqual(current, base.todoCompletions[id])) continue;
        count += 1;
    }
    for (const id of Object.keys(record.todoCompletionTombstones)) {
        if (base.todoCompletions[id]) count += 1;
    }
    return count;
}

function countVersionedDeltas<T>(
    current: Record<string, T>, stamps: Record<string, string>,
    tombstones: Record<string, { id: string; deletedAt: string }>,
    baseline: Record<string, { value: T; updatedAt: string }>,
): number {
    let count = 0;
    for (const [id, value] of Object.entries(current)) {
        const row = baseline[id];
        if (!row || !deepValuesEqual(value, row.value) || (stamps[id] !== undefined && !sameStamp(stamps[id], row.updatedAt))) count += 1;
    }
    for (const id of Object.keys(tombstones)) if (baseline[id]) count += 1;
    return count;
}

function countGoalDeltas(record: StagedOwnerRecord, base: SyncSnapshot): number {
    let count = countVersionedDeltas(record.goalTrackers, record.goalTrackerUpdatedAt, record.goalTrackerTombstones, base.goalTrackers);
    count += countVersionedDeltas(record.goals, record.goalUpdatedAt, record.goalTombstones, base.goals);
    count += countVersionedDeltas(record.goalCheckIns, record.goalCheckInUpdatedAt, record.goalCheckInTombstones, base.goalCheckIns);
    return count;
}

function countPetDeltas(record: StagedOwnerRecord, base: SyncSnapshot): number {
    let count = countVersionedDeltas(record.petActivityRecords, record.petActivityUpdatedAt, record.petActivityTombstones, base.petActivityRecords);
    count += countVersionedDeltas(record.petScheduleItems, record.petScheduleUpdatedAt, record.petScheduleTombstones, base.petScheduleItems);
    count += countVersionedDeltas(record.petNapRecords, record.petNapUpdatedAt, record.petNapTombstones, base.petNapRecords);
    count += countVersionedDeltas(record.energyEntries, record.energyUpdatedAt, {}, base.energyEntries);
    count += countVersionedDeltas(record.petWeightEntries, record.petWeightUpdatedAt, record.petWeightTombstones, base.petWeightEntries);
    count += countVersionedDeltas(record.petTrainingSkills, record.petTrainingSkillUpdatedAt, record.petTrainingSkillTombstones, base.petTrainingSkills);
    count += countVersionedDeltas(record.petFixations, record.petFixationUpdatedAt, record.petFixationTombstones, base.petFixations);
    count += countVersionedDeltas(record.petNotableEvents, record.petNotableEventUpdatedAt, record.petNotableEventTombstones, base.petNotableEvents);
    if (record.petProfileTombstone ? base.petProfile.value !== null : versionedChanged(
        record.petProfileUpdatedAt, base.petProfile.updatedAt, record.petProfile, base.petProfile.value,
    )) count += 1;
    return count;
}

function countUninitializedGoalDeltas(record: StagedOwnerRecord): number {
    return Object.keys(record.goalTrackers).length + Object.keys(record.goalTrackerTombstones).length +
        Object.keys(record.goals).length + Object.keys(record.goalTombstones).length +
        Object.keys(record.goalCheckIns).length + Object.keys(record.goalCheckInTombstones).length;
}

function countUninitializedPetDeltas(record: StagedOwnerRecord): number {
    return Object.keys(record.petActivityRecords).length + Object.keys(record.petActivityTombstones).length +
        Object.keys(record.petScheduleItems).length + Object.keys(record.petScheduleTombstones).length +
        Object.keys(record.petNapRecords).length + Object.keys(record.petNapTombstones).length +
        Object.keys(record.energyEntries).length +
        Object.keys(record.petWeightEntries).length + Object.keys(record.petWeightTombstones).length +
        Object.keys(record.petTrainingSkills).length + Object.keys(record.petTrainingSkillTombstones).length +
        Object.keys(record.petFixations).length + Object.keys(record.petFixationTombstones).length +
        Object.keys(record.petNotableEvents).length + Object.keys(record.petNotableEventTombstones).length +
        (record.petProfile || record.petProfileTombstone ? 1 : 0);
}

/**
 * Entity-based pending work relative to `lastSynced`. Task upserts, task
 * tombstones, new/changed logs, log tombstones, habit upserts, habit
 * tombstones, new/changed habit completions, completion tombstones, and each
 * changed settings/timer/PM singleton count as one item. A full wipe counts as
 * one scoped change plus one more for PM when it differs plus every
 * habit/completion delta, instead of counting every removed row.
 * Completion-derived entities are part of those entity counts; journal entries
 * are never counted separately. Before the first successful bootstrap there is
 * no baseline to compare against, so any staged edit (`unbootstrapped`) counts
 * as one unsynced item instead of zero.
 */
function countPending(record: StagedOwnerRecord): number {
    if (!record.initialized || record.lastSynced === null) {
        const pets = countUninitializedPetDeltas(record) + countUninitializedGoalDeltas(record);
        return pets || (record.unbootstrapped ? 1 : 0);
    }
    const base = record.lastSynced;

    if (record.fullWipe) {
        let count = 1;
        if (pmDiffers(record, base)) count += 1;
        count += countHabitDeltas(record, base);
        count += countHabitCompletionDeltas(record, base);
        count += countTodoDeltas(record, base);
        count += countTodoCompletionDeltas(record, base);
        count += countPetDeltas(record, base);
        count += countGoalDeltas(record, base);
        return count;
    }

    let count = 0;

    // Task upserts: current tasks that differ from the baseline snapshot.
    const taskIds = new Set<string>([...Object.keys(record.state.tasks), ...Object.keys(base.tasks)]);
    for (const id of taskIds) {
        const current = record.state.tasks[id];
        const baseline = base.tasks[id];
        if (!current) continue; // local removal is represented by its tombstone below.
        const localStamp = record.taskUpdatedAt[id];
        const baselineStamp = baseline?.updatedAt;
        const valueUnchanged = baseline !== undefined && deepValuesEqual(current, baseline.value);
        const neverTouchedLocally = baseline !== undefined && localStamp === undefined;
        const stampUnchanged = baseline !== undefined && sameStamp(localStamp, baselineStamp);
        if (valueUnchanged && (neverTouchedLocally || stampUnchanged)) continue;
        count += 1;
    }

    // Task tombstones: pending while the baseline still carries the task.
    for (const id of Object.keys(record.taskTombstones)) {
        if (base.tasks[id]) count += 1;
    }

    // Logs: current logs that differ from the baseline log map. Removals are
    // represented only by logTombstones below, never double-counted here.
    const currentLogs = new Map(record.state.logs.map((log) => [log.id, log] as const));
    const logIds = new Set<string>([...currentLogs.keys(), ...Object.keys(base.logs)]);
    for (const id of logIds) {
        const current = currentLogs.get(id);
        if (!current) continue;
        const baseline = base.logs[id] ?? null;
        if (baseline !== null && deepValuesEqual(current, baseline)) continue;
        count += 1;
    }

    // Log tombstones: pending while the baseline still carries the log.
    for (const id of Object.keys(record.logTombstones)) {
        if (base.logs[id]) count += 1;
    }

    // Versioned singleton rows.
    if (versionedChanged(record.settingsUpdatedAt, base.settings.updatedAt, record.state.settings, base.settings.value)) {
        count += 1;
    }
    if (
        versionedChanged(
            record.timerUpdatedAt,
            base.timerState.updatedAt,
            timerSliceOf(record.state),
            base.timerState.value,
        )
    ) {
        count += 1;
    }
    if (pmDiffers(record, base)) count += 1;

    count += countHabitDeltas(record, base);
    count += countHabitCompletionDeltas(record, base);
    count += countTodoDeltas(record, base);
    count += countTodoCompletionDeltas(record, base);
    count += countPetDeltas(record, base);
    count += countGoalDeltas(record, base);

    return count;
}

type Listener = () => void;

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
     * increments `revision`, persists, then notifies same-tab subscribers.
     * Write failures surface as `StagingStorageError` and never notify.
     *
     * The per-owner record is shared by every PWA tab, so the whole
     * read-modify-write runs inside a cross-context lock scoped to the owner.
     * Tabs serialize on the lock and each re-reads the record inside it, so a
     * concurrent tab can never overwrite a newer record with a stale snapshot.
     * When the Web Locks API is unavailable (older webviews, tests) the write
     * falls back to the single-context path.
     */
    async update(ownerId: string, mutate: (current: StagedOwnerRecord) => StagedOwnerRecord): Promise<StagedOwnerRecord> {
        const persisted = await this.withOwnerLock(ownerId, () => {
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
            const stored: StagedOwnerRecord = {
                ...next,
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
            return stored;
        });
        this.notify(ownerId);
        return persisted;
    }

    /**
     * Replaces the local view with the last synced snapshot and removes every
     * pending marker. Before the first successful pull there is no baseline to
     * restore, so discarding returns the owner to a fresh uninitialized record.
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
                    pmState: baseline.pmState.value,
                    timerCompleted: baseline.timerState.completed,
                    lastSynced: baseline,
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
        this.notify(ownerId);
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
    private async withOwnerLock(ownerId: string, run: () => StagedOwnerRecord): Promise<StagedOwnerRecord> {
        const manager = typeof navigator !== "undefined" ? navigator.locks : undefined;
        if (!manager || typeof manager.request !== "function") return run();
        return manager.request(`${stagingKey(ownerId)}:lock`, async () => run());
    }

    /** Re-reads after an external change and refreshes same-tab subscribers. */
    replaceFromExternal(ownerId: string): StagedOwnerRecord {
        const record = this.read(ownerId);
        this.notify(ownerId);
        return record;
    }

    /** Subscribes a same-tab listener; returns an unsubscribe function. */
    subscribe(ownerId: string, listener: () => void): () => void {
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

    /** Number of staged entities that differ from the last synced baseline. */
    pendingCount(ownerId: string): number {
        return countPending(this.read(ownerId));
    }

    hasPending(ownerId: string): boolean {
        return this.pendingCount(ownerId) > 0;
    }

    private notify(ownerId: string): void {
        const set = this.listeners.get(ownerId);
        if (!set) return;
        for (const listener of [...set]) {
            try {
                listener();
            } catch {
                // A subscriber failure must not break persistence or other listeners.
            }
        }
    }
}
