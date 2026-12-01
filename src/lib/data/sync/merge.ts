import type {
    ActiveTimer, AppStateData, Habit, HabitCompletion, PetActivityRecord, PetFixation,
    PetNapRecord, PetNotableEvent, PetProfile, PetScheduleItem, PetTrainingSkill,
    PetWeightEntry, PomodoroLogEntry, Settings, Task,
} from "../../../state/types";
import type { SyncedPMState } from "../DataAccess";
import { defaultAppState } from "../../engine";
import { creditValuesEqual, deepValuesEqual, isCreditValueKey } from "../staging/serialization";
import type { StagedOwnerRecord, SyncSnapshot, TimerStateSlice, VersionedValue, HabitCompletionTombstone, TodoCompletionTombstone } from "../staging/types";
import type { AcknowledgedChanges, AcknowledgedEntity, MergeResult, PushOutcome, PushPlan, UnsyncedRecord } from "./types";
import { UNREADABLE_SERVER_EDIT_TIME } from "./unsyncedLabels";
import { completionMask } from "./timerCompletions";
import { canonicalTimestamp, canonicalizeTimestampFields, compareTimestamps, nowTimestamp, sameTimestamp, strictlyAfter, VALUE_TIMESTAMP_FIELDS } from "./timestamps";
import type { Todo, TodoCompletion } from "../../todos";

/**
 * Pure three-way merge, push-plan construction, and post-push commit for the
 * per-owner staging record. No code here may access `Date.now`, localStorage,
 * Supabase, or UUID generation; the clock is injected and all inputs are
 * serializable values.
 */

/**
 * Blocking error for bootstrap violations and for a timestamp that cannot be
 * ordered safely. A missing or unreadable LOCAL **Edit time** is not an error:
 * the record keeps its local value and takes a recovered Edit time (ADR-0002).
 */
export class MergeError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MergeError";
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

/** Baseline used for the first pull, when no server state has been observed yet. */
const EMPTY_SNAPSHOT: SyncSnapshot = {
    goalTrackers: {},
    goalTrackerUpdatedAt: {},
    goalTrackerTombstones: {},
    goals: {},
    goalUpdatedAt: {},
    goalTombstones: {},
    goalCheckIns: {},
    goalCheckInUpdatedAt: {},
    goalCheckInTombstones: {},
    tasks: {},
    logs: {},
    habits: {},
    habitCompletions: {},
    todos: {},
    todoCompletions: {},
    settings: { value: null, updatedAt: null },
    timerState: { value: null, updatedAt: null, completed: false },
    pmState: { value: null, updatedAt: null },
    petActivityRecords: {},
    petProfile: { value: null, updatedAt: null },
    petScheduleItems: {},
    petNapRecords: {},
    energyEntries: {},
    petWeightEntries: {},
    petTrainingSkills: {},
    petFixations: {},
    petNotableEvents: {},
};

const TASK_FIELDS: ReadonlyArray<keyof Task> = [
    "name",
    "target_pomodoros",
    "completed_pomodoros",
    "created_at",
    "completed_at",
    "break_skips",
    "archived",
];

/**
 * Persisted habit fields used for the field-level three-way merge. `id` is the
 * identity key and `updatedAt` is derived from the merged row timestamp, so
 * neither participates in the per-field decisions.
 */
const HABIT_FIELDS: ReadonlyArray<keyof Habit> = [
    "name",
    "description",
    "color",
    "frequency",
    "position",
    "isArchived",
    "createdAt",
];

const TODO_FIELDS: ReadonlyArray<keyof Todo> = [
    "title",
    "description",
    "rule",
    "dueDate",
    "estimate",
    "currentTaskId",
    "position",
    "isArchived",
    "createdAt",
];

function valuesEqual(a: unknown, b: unknown): boolean {
    // Key-order-insensitive: pulled snapshots carry server-normalized JSONB key
    // ordering, so a live local value must not report a spurious difference.
    return deepValuesEqual(a, b);
}

/**
 * Compares two entity values while treating each of that entity's timestamp
 * fields as a moment, never as text. A legacy writer's 3-digit `Z` copy and the
 * canonical form of the same moment must not look like a difference; nothing
 * stored is changed.
 */
function valuesEqualByMoment<T>(
    entity: keyof typeof VALUE_TIMESTAMP_FIELDS,
    a: T,
    b: T,
): boolean {
    const fields = VALUE_TIMESTAMP_FIELDS[entity];
    return valuesEqual(canonicalizeTimestampFields(a, fields), canonicalizeTimestampFields(b, fields));
}

/**
 * Per-field task comparison. Fractional Work period credit compares at single
 * precision so a row that the retired `real` column already rounded does not
 * look locally or remotely edited (ADR-0001); every other field keeps exact
 * equality.
 */
function taskFieldEqual(field: keyof Task, a: unknown, b: unknown): boolean {
    return isCreditValueKey(field) ? creditValuesEqual(a, b) : a === b;
}

/**
 * Same change-detection contract as `LocalStagingStore`: a non-null local stamp
 * wins (the record stamps every write); a null stamp falls back to a defensive
 * value comparison so an unstamped edit is still detected.
 */
function versionedChanged(
    localStamp: string | null,
    baseStamp: string | null,
    localValue: unknown,
    baseValue: unknown,
): boolean {
    if (localStamp !== null) return !sameTimestamp(localStamp, baseStamp);
    return baseValue !== null && !deepValuesEqual(localValue, baseValue);
}

function timerSliceOf(state: AppStateData): TimerStateSlice {
    return {
        active_task: state.active_task,
        current_cycle_pomodoros: state.current_cycle_pomodoros,
        timer: state.timer,
    };
}

function pmDiffers(record: StagedOwnerRecord, base: SyncSnapshot): boolean {
    return versionedChanged(record.pmUpdatedAt, base.pmState.updatedAt, record.pmState, base.pmState.value);
}

/**
 * Returns `value` in canonical form when it reads as a timestamp and
 * `undefined` otherwise. Apply this to LOCAL **Edit times** only: an unreadable
 * local stamp is treated as missing so ADR-0002 recovery applies instead of the
 * merge failing. An unreadable server stamp keeps its own safety handling.
 */
export function readableStamp(value: string | undefined): string | undefined {
    if (value === undefined) return undefined;
    try {
        return canonicalTimestamp(value);
    } catch {
        return undefined;
    }
}

/**
 * The **Edit time** used for a changed record whose local stamp is missing or
 * unreadable: its readable local stamp (canonical) when it has one, otherwise
 * the later of the sync's own time and one microsecond after the
 * **Last-synced copy**'s Edit time. Taking the later value keeps a device clock
 * that is behind the server from producing a stamp the server rejects as older
 * (ADR-0002). The recovery is applied to the push plan and its acknowledgement
 * only; the stored value keeps its own local value untouched.
 */
export function recoveredEditTime(
    localStamp: string | undefined,
    baselineUpdatedAt: string | undefined,
    now: Date,
): string {
    const readable = readableStamp(localStamp);
    if (readable !== undefined) return readable;
    const nowStamp = nowTimestamp(now);
    const baseline = readableStamp(baselineUpdatedAt);
    if (baseline === undefined) return nowStamp;
    const bumped = strictlyAfter(baseline);
    return compareTimestamps(bumped, nowStamp) > 0 ? bumped : nowStamp;
}

/** The later of two stamps that can be read; unreadable values are ignored. */
function laterReadableStamp(a: string | undefined, b: string | undefined): string | undefined {
    const readableA = readableStamp(a);
    const readableB = readableStamp(b);
    if (readableA === undefined) return readableB;
    if (readableB === undefined) return readableA;
    return compareTimestamps(readableB, readableA) >= 0 ? readableB : readableA;
}

/**
 * True when the timer is currently running: present, not paused, and not yet
 * past `ends_at`. Paused and expired timers are not protected. An invalid
 * `ends_at` fails safe by treating the timer as not live.
 */
export function isLiveTimer(timer: ActiveTimer | null, now: Date): boolean {
    return !!timer && !timer.paused && Date.parse(timer.ends_at) > now.getTime();
}

/**
 * Field-level three-way merge for a task present on both branches. For each
 * persisted field, a field changed on only one branch is kept from that branch;
 * when both changed it, the row with the later `updated_at` wins and the remote
 * value wins an exact tie. Returns the merged row and its merged timestamp
 * `max(localUpdatedAt, remoteUpdatedAt)`.
 *
 * A merged row that differs from the pulled remote row must be re-pushed, but
 * the RPC LWW gate rejects an equal (or older) stamp as a no-op the client would
 * otherwise acknowledge as successful. When the merged stamp is not strictly
 * later than the remote timestamp, it is bumped deterministically, mirroring
 * `mergeHabitRow`.
 */
function mergeTaskRow(
    localTask: Task,
    localStamp: string | undefined,
    remoteRow: { value: Task; updatedAt: string },
    baseRow: { value: Task; updatedAt: string } | undefined,
    now: Date,
): { value: Task; updatedAt: string } {
    const base = baseRow?.value;
    const localTs = readableStamp(localStamp) ?? baseRow?.updatedAt;
    const remoteTs = remoteRow.updatedAt;

    // Task fields have mixed types, so build the merged row through a loose
    // record and cast back once all field decisions have been applied.
    const comparingLocal = canonicalizeTimestampFields(localTask, VALUE_TIMESTAMP_FIELDS.task);
    const comparingBase = base === undefined ? undefined : canonicalizeTimestampFields(base, VALUE_TIMESTAMP_FIELDS.task);
    const comparingRemote = canonicalizeTimestampFields(remoteRow.value, VALUE_TIMESTAMP_FIELDS.task);
    const merged: Record<string, unknown> = { ...localTask };
    for (const field of TASK_FIELDS) {
        const localChanged = comparingBase === undefined || !taskFieldEqual(field, comparingLocal[field], comparingBase[field]);
        const remoteChanged = comparingBase === undefined || !taskFieldEqual(field, comparingRemote[field], comparingBase[field]);
        if (remoteChanged && localChanged) {
            // Both branches changed this field: later updated_at wins, remote wins ties.
            if (remoteTs !== undefined && (localTs === undefined || compareTimestamps(remoteTs, localTs) >= 0)) {
                merged[field] = remoteRow.value[field];
            }
        } else if (remoteChanged) {
            merged[field] = remoteRow.value[field];
        }
        // Local-only or no change keeps the local (== baseline) value.
    }

    const mergedTask = merged as unknown as Task;
    const updatedAt =
        localTs !== undefined && remoteTs !== undefined
            ? compareTimestamps(localTs, remoteTs) >= 0
                ? localTs
                : remoteTs
            : (localTs ?? remoteTs ?? nowTimestamp(now));
    if (!valuesEqualByMoment("task", mergedTask, comparingRemote) && compareTimestamps(updatedAt, remoteTs) <= 0) {
        return { value: mergedTask, updatedAt: strictlyAfter(remoteTs) };
    }
    return { value: mergedTask, updatedAt };
}

interface MergedTasks {
    tasks: Record<string, Task>;
    stamps: Record<string, string>;
    tombstones: Record<string, { id: string; deletedAt: string }>;
}

/**
 * Merges every task id in the union of baseline/local/remote/tombstones.
 * Remote absence relative to a baseline row is a remote deletion; a locally
 * created task (never in the baseline) survives it. A local tombstone competes
 * with a remote row by `deletedAt` versus `updatedAt`: the newer deletion wins
 * and stays pending, a newer remote update revives the task and clears the
 * tombstone, and a remote that already lacks the row clears the tombstone.
 */
function mergeTasks(
    localState: AppStateData,
    taskUpdatedAt: Record<string, string>,
    taskTombstones: Record<string, { id: string; deletedAt: string }>,
    base: SyncSnapshot,
    remote: SyncSnapshot,
    now: Date,
): MergedTasks {
    const tasks: Record<string, Task> = {};
    const stamps: Record<string, string> = {};
    const tombstones: Record<string, { id: string; deletedAt: string }> = {};

    const ids = new Set<string>([
        ...Object.keys(base.tasks),
        ...Object.keys(localState.tasks),
        ...Object.keys(taskTombstones),
        ...Object.keys(remote.tasks),
    ]);

    for (const id of ids) {
        const baseRow = base.tasks[id];
        const localTask = localState.tasks[id];
        const localTombstone = taskTombstones[id];
        const remoteRow = remote.tasks[id];

        if (localTombstone) {
            // An unreadable `deletedAt` is replaced with the sync time because
            // the server casts `deleted_at` to timestamptz; an unreadable value
            // would fail the whole push.
            const deletedAt = readableStamp(localTombstone.deletedAt) ?? nowTimestamp(now);
            if (remoteRow && compareTimestamps(remoteRow.updatedAt, deletedAt) > 0) {
                // A newer remote update revives the task and clears the tombstone.
                tasks[id] = { ...remoteRow.value };
            } else if (remoteRow) {
                // The newer deletion wins and remains pending against the pull.
                tombstones[id] = { ...localTombstone, deletedAt };
            }
            // No remote row: the remote already deleted it (or never had it),
            // so the tombstone is no longer pending work.
            continue;
        }

        if (!localTask) {
            if (remoteRow) {
                // Remote created/updated the row; adopt it. This also covers the
                // anomalous "local absent without a tombstone" state.
                tasks[id] = { ...remoteRow.value };
            }
            continue;
        }

        if (!remoteRow) {
            if (!baseRow) {
                // Locally created after the baseline; remote never had it. A
                // missing or unreadable local Edit time recovers with the
                // merge's own time instead of failing the merge (ADR-0002).
                tasks[id] = { ...localTask };
                stamps[id] = readableStamp(taskUpdatedAt[id]) ?? nowTimestamp(now);
            } else {
                // A remote deletion only wins over the unchanged baseline. If
                // this device edited the task after that baseline, preserve the
                // newer local value and re-send it as an upsert.
                const localStamp = readableStamp(taskUpdatedAt[id]);
                if (
                    localStamp !== undefined &&
                    compareTimestamps(localStamp, baseRow.updatedAt) > 0 &&
                    !valuesEqual(localTask, baseRow.value)
                ) {
                    tasks[id] = { ...localTask };
                    stamps[id] = localStamp;
                }
            }
            // Remote absence of a baseline row is a remote deletion; adopt it.
            continue;
        }

        // Both branches present: field-level three-way merge.
        const merged = mergeTaskRow(localTask, taskUpdatedAt[id], remoteRow, baseRow, now);
        tasks[id] = merged.value;
        if (!valuesEqual(merged.value, remoteRow.value)) {
            stamps[id] = merged.updatedAt;
        }
    }

    return { tasks, stamps, tombstones };
}

interface MergedLogs {
    logs: PomodoroLogEntry[];
    tombstones: Record<string, { id: string; deletedAt: string }>;
}

/**
 * Logs are an immutable union by client UUID, always materialized sorted by
 * `finished_at` then `id`. A local tombstone stays pending only while the pulled
 * baseline still carries the log; a brand-new remote log is retained unless the
 * same immutable ID is explicitly tombstoned.
 */
function mergeLogs(
    localLogs: PomodoroLogEntry[],
    logTombstones: Record<string, { id: string; deletedAt: string }>,
    remote: SyncSnapshot,
): MergedLogs {
    const mergedLogs = new Map<string, PomodoroLogEntry>();
    for (const log of localLogs) {
        if (!logTombstones[log.id]) mergedLogs.set(log.id, log);
    }
    for (const [id, log] of Object.entries(remote.logs)) {
        if (!logTombstones[id]) mergedLogs.set(id, log);
    }

    const tombstones: Record<string, { id: string; deletedAt: string }> = {};
    for (const [id, tombstone] of Object.entries(logTombstones)) {
        if (remote.logs[id]) tombstones[id] = { id, deletedAt: tombstone.deletedAt };
    }

    const logs = [...mergedLogs.values()].sort((a, b) => {
        const readableA = readableStamp(a.finished_at);
        const readableB = readableStamp(b.finished_at);
        const byFinished = readableA !== undefined && readableB !== undefined
            ? compareTimestamps(readableA, readableB)
            : a.finished_at.localeCompare(b.finished_at);
        return byFinished !== 0 ? byFinished : a.id.localeCompare(b.id);
    });
    return { logs, tombstones };
}

interface MergedHabits {
    habits: Record<string, Habit>;
    stamps: Record<string, string>;
    tombstones: Record<string, { id: string; deletedAt: string }>;
}

/**
 * Field-level three-way merge for a habit present on both branches, parallel to
 * `mergeTaskRow`. For each persisted field a change on only one branch is kept
 * from that branch; when both changed it, the row with the later timestamp wins
 * and the remote value wins an exact tie. `Habit.updatedAt` is domain data that
 * mirrors the transport LWW stamp, so the merged value carries the authored
 * timestamp while the caller records the same value as the pending push stamp.
 *
 * A synthesized row that differs from the pulled remote row must be re-pushed,
 * but the RPC LWW gate rejects an equal (or older) stamp as a no-op the client
 * would otherwise acknowledge as successful. When the merged stamp is not
 * strictly later than the remote timestamp, it is bumped deterministically so
 * the re-push is accepted and the next pull observes a converged row.
 */
function mergeHabitRow(
    localHabit: Habit,
    localStamp: string | undefined,
    remoteRow: { value: Habit; updatedAt: string },
    baseRow: { value: Habit; updatedAt: string } | undefined,
    now: Date,
): { value: Habit; updatedAt: string } {
    const base = baseRow?.value;
    const localTs = readableStamp(localStamp) ?? baseRow?.updatedAt;
    const remoteTs = remoteRow.updatedAt;

    const merged: Record<string, unknown> = { ...localHabit };
    const comparingLocal = canonicalizeTimestampFields(localHabit, VALUE_TIMESTAMP_FIELDS.habit);
    const comparingBase = base === undefined ? undefined : canonicalizeTimestampFields(base, VALUE_TIMESTAMP_FIELDS.habit);
    const comparingRemote = canonicalizeTimestampFields(remoteRow.value, VALUE_TIMESTAMP_FIELDS.habit);
    for (const field of HABIT_FIELDS) {
        const localChanged = comparingBase === undefined || comparingLocal[field] !== comparingBase[field];
        const remoteChanged = comparingBase === undefined || comparingRemote[field] !== comparingBase[field];
        if (remoteChanged && localChanged) {
            // Both branches changed this field: later updated_at wins, remote wins ties.
            if (remoteTs !== undefined && (localTs === undefined || compareTimestamps(remoteTs, localTs) >= 0)) {
                merged[field] = remoteRow.value[field];
            }
        } else if (remoteChanged) {
            merged[field] = remoteRow.value[field];
        }
        // Local-only or no change keeps the local (== baseline) value.
    }

    let updatedAt =
        localTs !== undefined && remoteTs !== undefined
            ? compareTimestamps(localTs, remoteTs) >= 0
                ? localTs
                : remoteTs
            : (localTs ?? remoteTs ?? nowTimestamp(now));
    merged.updatedAt = updatedAt;
    const mergedHabit = merged as unknown as Habit;

    // Compare against the remote row while `mergedHabit.updatedAt` still equals
    // the un-bumped value so only genuine field divergence re-pushes.
    if (!valuesEqualByMoment("habit", mergedHabit, comparingRemote) && compareTimestamps(updatedAt, remoteTs) <= 0) {
        updatedAt = strictlyAfter(remoteTs);
        mergedHabit.updatedAt = updatedAt;
    }
    return { value: mergedHabit, updatedAt };
}

/**
 * Merges every habit id in the union of baseline/local/remote/tombstones using
 * the same rules as tasks: remote absence of a baseline row is a remote
 * deletion, a locally created habit (never in the baseline) survives it, and a
 * local tombstone competes with a remote row by `deletedAt` versus `updatedAt`
 * so a newer remote update revives the habit while the remote already lacking
 * the row clears the tombstone.
 */
function mergeHabits(
    localHabits: Record<string, Habit>,
    habitUpdatedAt: Record<string, string>,
    habitTombstones: Record<string, { id: string; deletedAt: string }>,
    base: SyncSnapshot,
    remote: SyncSnapshot,
    now: Date,
): MergedHabits {
    const habits: Record<string, Habit> = {};
    const stamps: Record<string, string> = {};
    const tombstones: Record<string, { id: string; deletedAt: string }> = {};

    const ids = new Set<string>([
        ...Object.keys(base.habits),
        ...Object.keys(localHabits),
        ...Object.keys(habitTombstones),
        ...Object.keys(remote.habits),
    ]);

    for (const id of ids) {
        const baseRow = base.habits[id];
        const localHabit = localHabits[id];
        const localTombstone = habitTombstones[id];
        const remoteRow = remote.habits[id];

        if (localTombstone) {
            // Same unreadable-`deletedAt` fallback as `mergeTasks`.
            const deletedAt = readableStamp(localTombstone.deletedAt) ?? nowTimestamp(now);
            if (remoteRow && compareTimestamps(remoteRow.updatedAt, deletedAt) > 0) {
                // A newer remote update revives the habit and clears the tombstone.
                habits[id] = { ...remoteRow.value };
            } else if (remoteRow) {
                // The newer deletion wins and remains pending against the pull.
                tombstones[id] = { ...localTombstone, deletedAt };
            }
            // No remote row: the remote already deleted it (or never had it),
            // so the tombstone is no longer pending work.
            continue;
        }

        if (!localHabit) {
            if (remoteRow) {
                habits[id] = { ...remoteRow.value };
            }
            continue;
        }

        if (!remoteRow) {
            if (!baseRow) {
                // Locally created after the baseline; remote never had it. A
                // missing or unreadable local Edit time recovers with the
                // merge's own time instead of failing the merge (ADR-0002).
                habits[id] = { ...localHabit };
                stamps[id] = readableStamp(habitUpdatedAt[id]) ?? nowTimestamp(now);
            } else {
                // A remote deletion only wins over the unchanged baseline. If
                // this device edited the habit after that baseline, preserve the
                // newer local value and re-send it as an upsert.
                const localStamp = readableStamp(habitUpdatedAt[id]);
                if (
                    localStamp !== undefined &&
                    compareTimestamps(localStamp, baseRow.updatedAt) > 0 &&
                    !valuesEqual(localHabit, baseRow.value)
                ) {
                    habits[id] = { ...localHabit };
                    stamps[id] = localStamp;
                }
            }
            // Remote absence of a baseline row is a remote deletion; adopt it.
            continue;
        }

        // Both branches present: field-level three-way merge.
        const merged = mergeHabitRow(localHabit, habitUpdatedAt[id], remoteRow, baseRow, now);
        habits[id] = merged.value;
        if (!valuesEqual(merged.value, remoteRow.value)) {
            stamps[id] = merged.updatedAt;
        }
    }

    return { habits, stamps, tombstones };
}

interface MergedTodos {
    todos: Record<string, Todo>;
    stamps: Record<string, string>;
    tombstones: Record<string, { id: string; deletedAt: string }>;
}

function mergeTodoRow(
    localTodo: Todo,
    localStamp: string | undefined,
    remoteRow: { value: Todo; updatedAt: string },
    baseRow: { value: Todo; updatedAt: string } | undefined,
    now: Date,
): { value: Todo; updatedAt: string } {
    const base = baseRow?.value;
    const localTs = readableStamp(localStamp) ?? baseRow?.updatedAt;
    const remoteTs = remoteRow.updatedAt;
    const merged: Record<string, unknown> = { ...localTodo };
    const comparingLocal = canonicalizeTimestampFields(localTodo, VALUE_TIMESTAMP_FIELDS.todo);
    const comparingBase = base === undefined ? undefined : canonicalizeTimestampFields(base, VALUE_TIMESTAMP_FIELDS.todo);
    const comparingRemote = canonicalizeTimestampFields(remoteRow.value, VALUE_TIMESTAMP_FIELDS.todo);
    for (const field of TODO_FIELDS) {
        const localChanged = comparingBase === undefined || !valuesEqual(comparingLocal[field], comparingBase[field]);
        const remoteChanged = comparingBase === undefined || !valuesEqual(comparingRemote[field], comparingBase[field]);
        if (remoteChanged && localChanged) {
            if (localTs === undefined || compareTimestamps(remoteTs, localTs) >= 0) merged[field] = remoteRow.value[field];
        } else if (remoteChanged) {
            merged[field] = remoteRow.value[field];
        }
    }
    let updatedAt =
        localTs !== undefined && compareTimestamps(localTs, remoteTs) >= 0 ? localTs : (remoteTs ?? nowTimestamp(now));
    merged.updatedAt = updatedAt;
    const mergedTodo = merged as unknown as Todo;
    if (!valuesEqualByMoment("todo", mergedTodo, comparingRemote) && compareTimestamps(updatedAt, remoteTs) <= 0) {
        updatedAt = strictlyAfter(remoteTs);
        mergedTodo.updatedAt = updatedAt;
    }
    return { value: mergedTodo, updatedAt };
}

function mergeTodos(
    localTodos: Record<string, Todo>,
    todoUpdatedAt: Record<string, string>,
    todoTombstones: Record<string, { id: string; deletedAt: string }>,
    base: SyncSnapshot,
    remote: SyncSnapshot,
    now: Date,
): MergedTodos {
    const todos: Record<string, Todo> = {};
    const stamps: Record<string, string> = {};
    const tombstones: Record<string, { id: string; deletedAt: string }> = {};
    const ids = new Set([
        ...Object.keys(base.todos), ...Object.keys(localTodos), ...Object.keys(todoTombstones), ...Object.keys(remote.todos),
    ]);
    for (const id of ids) {
        const baseRow = base.todos[id];
        const local = localTodos[id];
        const tombstone = todoTombstones[id];
        const remoteRow = remote.todos[id];
        if (tombstone) {
            // Same unreadable-`deletedAt` fallback as `mergeTasks`.
            const deletedAt = readableStamp(tombstone.deletedAt) ?? nowTimestamp(now);
            if (remoteRow && compareTimestamps(remoteRow.updatedAt, deletedAt) > 0) todos[id] = { ...remoteRow.value };
            else if (remoteRow) tombstones[id] = { ...tombstone, deletedAt };
            continue;
        }
        if (!local) {
            if (remoteRow) todos[id] = { ...remoteRow.value };
            continue;
        }
        if (!remoteRow) {
            if (!baseRow) {
                // A missing or unreadable local Edit time recovers with the
                // merge's own time instead of failing the merge (ADR-0002).
                todos[id] = { ...local };
                stamps[id] = readableStamp(todoUpdatedAt[id]) ?? nowTimestamp(now);
            } else {
                const stamp = readableStamp(todoUpdatedAt[id]);
                if (stamp !== undefined && compareTimestamps(stamp, baseRow.updatedAt) > 0 && !valuesEqual(local, baseRow.value)) {
                    todos[id] = { ...local };
                    stamps[id] = stamp;
                }
            }
            continue;
        }
        const merged = mergeTodoRow(local, todoUpdatedAt[id], remoteRow, baseRow, now);
        todos[id] = merged.value;
        if (!valuesEqual(merged.value, remoteRow.value)) stamps[id] = merged.updatedAt;
    }
    return { todos, stamps, tombstones };
}

interface MergedHabitCompletions {
    habitCompletions: Record<string, HabitCompletion>;
    tombstones: Record<string, HabitCompletionTombstone>;
}

/**
 * Habit completions merge by the database idempotency key as well as by row
 * id. A completion present on both branches with the same id collapses to one
 * (the remote value wins). A local completion whose `(habitId, bucket)` is
 * already occupied by a different remote completion id is dropped in favor of
 * the pulled/server row, because the RPC replays a second id for that bucket
 * as a no-op through the `(habit_id, bucket)` unique constraint; keeping the
 * local id would leave a permanent ghost upsert that can never converge. A
 * tombstoned id is excluded, and a tombstone remains pending only while the
 * pulled remote snapshot still carries that completion id.
 *
 * Cascaded completion tombstones carry the parent habit id as provenance and
 * are suppressed when that habit survived the merge: a newer remote habit
 * update that revives the parent means the hard-delete intent lost, so the
 * completion history must survive instead of being pushed as an identity
 * delete. Unprovenanced tombstones (individual unchecks) keep the plain
 * identity-delete rule regardless of the habit's fate.
 */
function mergeHabitCompletions(
    localCompletions: Record<string, HabitCompletion>,
    habitCompletionTombstones: Record<string, HabitCompletionTombstone>,
    remote: SyncSnapshot,
    mergedHabits: Record<string, Habit>,
): MergedHabitCompletions {
    // Compute the effective tombstone set once so both the merged union and the
    // pending-tombstone output agree about which completions are deleted.
    const effective: Record<string, HabitCompletionTombstone> = {};
    for (const [id, tombstone] of Object.entries(habitCompletionTombstones)) {
        if (tombstone.habitId !== undefined && mergedHabits[tombstone.habitId]) continue;
        effective[id] = tombstone;
    }

    const merged = new Map<string, HabitCompletion>();
    for (const [id, completion] of Object.entries(localCompletions)) {
        if (!effective[id]) merged.set(id, completion);
    }

    // Track which id owns each (habitId, bucket) in the running merged set so a
    // conflicting local id can be dropped when the server's row claims the key.
    const bucketOwner = new Map<string, string>();
    for (const [id, completion] of merged) {
        bucketOwner.set(`${completion.habitId}\u0000${completion.bucket}`, id);
    }

    for (const [id, completion] of Object.entries(remote.habitCompletions)) {
        if (effective[id]) continue;
        const key = `${completion.habitId}\u0000${completion.bucket}`;
        if (merged.has(id)) {
            // Same id on both branches: the pulled row wins the value.
            merged.set(id, completion);
            continue;
        }
        const occupant = bucketOwner.get(key);
        if (occupant !== undefined && occupant !== id) {
            // This bucket is already held by a local id the database could
            // never insert; prefer the pulled/server completion and drop the
            // local ghost entirely so pending state can converge.
            merged.delete(occupant);
        }
        merged.set(id, completion);
        bucketOwner.set(key, id);
    }

    const tombstones: Record<string, HabitCompletionTombstone> = {};
    for (const [id, tombstone] of Object.entries(effective)) {
        if (remote.habitCompletions[id]) tombstones[id] = { ...tombstone };
    }

    return { habitCompletions: Object.fromEntries(merged), tombstones };
}

function mergeTodoCompletions(
    localCompletions: Record<string, TodoCompletion>,
    completionTombstones: Record<string, TodoCompletionTombstone>,
    remote: SyncSnapshot,
    mergedTodos: Record<string, Todo>,
): { todoCompletions: Record<string, TodoCompletion>; tombstones: Record<string, TodoCompletionTombstone> } {
    const effective: Record<string, TodoCompletionTombstone> = {};
    for (const [id, tombstone] of Object.entries(completionTombstones)) {
        if (tombstone.todoId !== undefined && mergedTodos[tombstone.todoId]) continue;
        effective[id] = tombstone;
    }
    const merged = new Map<string, TodoCompletion>();
    for (const [id, completion] of Object.entries(localCompletions)) if (!effective[id]) merged.set(id, completion);
    const bucketOwner = new Map<string, string>();
    for (const [id, completion] of merged) bucketOwner.set(`${completion.todoId}\u0000${completion.bucket}`, id);
    for (const [id, completion] of Object.entries(remote.todoCompletions)) {
        if (effective[id]) continue;
        const key = `${completion.todoId}\u0000${completion.bucket}`;
        if (merged.has(id)) merged.set(id, completion);
        else {
            const occupant = bucketOwner.get(key);
            if (occupant !== undefined && occupant !== id) merged.delete(occupant);
            merged.set(id, completion);
            bucketOwner.set(key, id);
        }
    }
    const tombstones: Record<string, TodoCompletionTombstone> = {};
    for (const [id, tombstone] of Object.entries(effective)) {
        if (remote.todoCompletions[id]) tombstones[id] = { ...tombstone };
    }
    return { todoCompletions: Object.fromEntries(merged), tombstones };
}

/**
 * Whole-row three-way merge for settings/timer/PM singleton rows. An unchanged
 * branch yields to the changed branch; a true conflict uses `updatedAt` with
 * the remote value winning ties. `forceLocal` keeps the complete local value
 * regardless of timestamps (live-timer protection). `changed` is true only when
 * the local branch authored the merged value and it must be pushed.
 */
function mergeSingletonValue<T>(
    localValue: T | null,
    localStamp: string | null,
    remote: VersionedValue<T>,
    base: VersionedValue<T>,
    now: Date,
    forceLocal = false,
): { value: T | null; stamp: string | null; changed: boolean } {
    // A local Edit time that cannot be read is treated as missing so ADR-0002
    // recovery applies; the raw stamp still marks the local branch as changed.
    const readableLocal = readableStamp(localStamp ?? undefined) ?? null;
    if (forceLocal) {
        // A live timer is protected from a remote pull, but an unstamped timer
        // that is semantically equal to the baseline is not local pending work.
        // Only synthesize a stamp for a genuinely divergent unstamped value.
        if (readableLocal === null) {
            const changed = base.value !== null && !valuesEqual(localValue, base.value);
            return { value: localValue, stamp: changed ? nowTimestamp(now) : null, changed };
        }
        return { value: localValue, stamp: readableLocal, changed: true };
    }

    const baseValue = base.value ?? null;
    const baseStamp = base.updatedAt;
    const localChanged =
        localStamp !== null
            ? !sameTimestamp(localStamp, baseStamp)
            : (baseStamp !== null || baseValue !== null) && !valuesEqual(localValue, baseValue);
    const remoteChanged = !valuesEqual(remote.value ?? null, baseValue);

    if (localChanged && remoteChanged) {
        // True conflict: later updated_at wins, remote wins exact ties.
        const remoteReadable = readableStamp(remote.updatedAt ?? undefined);
        const localWins = readableLocal !== null &&
            (remoteReadable === undefined || compareTimestamps(readableLocal, remoteReadable) > 0);
        if (localWins) {
            return { value: localValue, stamp: readableLocal ?? nowTimestamp(now), changed: true };
        }
        return { value: remote.value ?? null, stamp: null, changed: false };
    }
    if (localChanged) {
        return { value: localValue, stamp: readableLocal ?? nowTimestamp(now), changed: true };
    }
    if (remoteChanged) {
        return { value: remote.value ?? null, stamp: null, changed: false };
    }
    return { value: localValue, stamp: null, changed: false };
}

interface MergedVersionedCollection<T> {
    values: Record<string, T>;
    stamps: Record<string, string>;
    tombstones: Record<string, { id: string; deletedAt: string }>;
}

/** Whole-row LWW merge used by the pet collections. */
function mergeVersionedCollection<T>(
    local: Record<string, T>,
    localStamps: Record<string, string>,
    localTombstones: Record<string, { id: string; deletedAt: string }>,
    base: Record<string, { value: T; updatedAt: string }>,
    remote: Record<string, { value: T; updatedAt: string }>,
    now: Date,
): MergedVersionedCollection<T> {
    const values: Record<string, T> = {};
    const stamps: Record<string, string> = {};
    const tombstones: Record<string, { id: string; deletedAt: string }> = {};
    const ids = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(localTombstones), ...Object.keys(remote)]);
    for (const id of ids) {
        const localValue = local[id];
        // A missing or unreadable local Edit time is treated as missing so
        // ADR-0002 recovery applies instead of failing the merge.
        const localStamp = readableStamp(localStamps[id]);
        const tombstone = localTombstones[id];
        const baseRow = base[id];
        const remoteRow = remote[id];
        if (tombstone) {
            // Same unreadable-`deletedAt` fallback as `mergeTasks`.
            const deletedAt = readableStamp(tombstone.deletedAt) ?? nowTimestamp(now);
            if (remoteRow && compareTimestamps(remoteRow.updatedAt, deletedAt) > 0) {
                values[id] = { ...remoteRow.value };
            } else if (remoteRow) {
                tombstones[id] = { ...tombstone, deletedAt };
            }
            continue;
        }
        if (!localValue) {
            if (remoteRow) values[id] = { ...remoteRow.value };
            continue;
        }
        // A changed row (or a locally created one) with a missing or unreadable
        // local Edit time is a Staged change from sync's own bookkeeping: keep
        // the local value and recover the Edit time against the later pulled
        // copy, then run the ordinary ordering (ADR-0002).
        const localChanged = baseRow === undefined || !valuesEqual(localValue, baseRow.value);
        const editTime = localStamp ??
            (localChanged
                ? recoveredEditTime(localStamps[id], laterReadableStamp(baseRow?.updatedAt, remoteRow?.updatedAt), now)
                : undefined);
        if (!remoteRow) {
            if (!baseRow) {
                values[id] = { ...localValue };
                stamps[id] = editTime ?? nowTimestamp(now);
            } else if (
                editTime && compareTimestamps(editTime, baseRow.updatedAt) > 0 &&
                !valuesEqual(localValue, baseRow.value)
            ) {
                values[id] = { ...localValue };
                stamps[id] = editTime;
            }
            continue;
        }
        if (editTime && compareTimestamps(editTime, remoteRow.updatedAt) > 0 && !valuesEqual(localValue, remoteRow.value)) {
            values[id] = { ...localValue };
            stamps[id] = editTime;
        } else {
            values[id] = { ...remoteRow.value };
        }
    }
    return { values, stamps, tombstones };
}

function mergePetProfile(record: StagedOwnerRecord, base: SyncSnapshot, remote: SyncSnapshot, now: Date) {
    const tombstone = record.petProfileTombstone;
    if (tombstone) {
        // Same unreadable-`deletedAt` fallback as `mergeTasks`.
        const deletedAt = readableStamp(tombstone.deletedAt) ?? nowTimestamp(now);
        if (remote.petProfile.value && remote.petProfile.updatedAt &&
            compareTimestamps(remote.petProfile.updatedAt, deletedAt) > 0) {
            return { value: remote.petProfile.value, stamp: null, tombstone: null };
        }
        if (remote.petProfile.value) return { value: null, stamp: null, tombstone: { ...tombstone, deletedAt } };
        return { value: null, stamp: null, tombstone: null };
    }
    const merged = mergeSingletonValue(record.petProfile, record.petProfileUpdatedAt, remote.petProfile, base.petProfile, now);
    return { value: merged.value, stamp: merged.stamp, tombstone: null };
}

function countVersionedDeltas<T>(
    local: Record<string, T>, stamps: Record<string, string>,
    tombstones: Record<string, { id: string; deletedAt: string }>,
    base: Record<string, { value: T; updatedAt: string }>,
): number {
    let count = 0;
    for (const [id, value] of Object.entries(local)) {
        const baseline = base[id];
        if (!baseline || !valuesEqual(value, baseline.value) || (stamps[id] !== undefined && !sameTimestamp(stamps[id], baseline.updatedAt))) count += 1;
    }
    for (const id of Object.keys(tombstones)) if (base[id]) count += 1;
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

function mergeGoalPatch(record: StagedOwnerRecord, base: SyncSnapshot, remote: SyncSnapshot, now: Date): Partial<StagedOwnerRecord> {
    const goalTrackers = mergeVersionedCollection(record.goalTrackers, record.goalTrackerUpdatedAt, record.goalTrackerTombstones, base.goalTrackers, remote.goalTrackers, now);
    const goals = mergeVersionedCollection(record.goals, record.goalUpdatedAt, record.goalTombstones, base.goals, remote.goals, now);
    const goalCheckIns = mergeVersionedCollection(record.goalCheckIns, record.goalCheckInUpdatedAt, record.goalCheckInTombstones, base.goalCheckIns, remote.goalCheckIns, now);
    for (const [id, tracker] of Object.entries(goalTrackers.values)) {
        const localKey = record.goalTrackers[id]?.lastBuiltPeriodStart;
        const remoteKey = remote.goalTrackers[id]?.value.lastBuiltPeriodStart;
        let latest = tracker.lastBuiltPeriodStart;
        for (const key of [localKey, remoteKey]) if (key && (!latest || key > latest)) latest = key;
        if (latest !== tracker.lastBuiltPeriodStart) {
            goalTrackers.values[id] = { ...tracker, lastBuiltPeriodStart: latest };
            let stamp = nowTimestamp(now);
            try {
                const bumped = strictlyAfter(remote.goalTrackers[id]?.updatedAt ?? tracker.updatedAt);
                if (compareTimestamps(bumped, stamp) > 0) stamp = bumped;
            } catch {
                // An unreadable remote stamp cannot order; the local/now choice stands.
            }
            const localStamp = readableStamp(record.goalTrackerUpdatedAt[id]) ?? readableStamp(tracker.updatedAt);
            if (localStamp !== undefined && compareTimestamps(localStamp, stamp) > 0) stamp = localStamp;
            goalTrackers.stamps[id] = stamp;
        }
    }
    // A server id owns the natural key, regardless of the losing local row's stamp.
    const periodOwner = new Map<string, string>();
    for (const [id, row] of Object.entries(remote.goalCheckIns)) periodOwner.set(JSON.stringify([row.value.goalId, row.value.periodStart]), id);
    for (const id of Object.keys(goalCheckIns.values).sort()) {
        const row = goalCheckIns.values[id]; const key = JSON.stringify([row.goalId, row.periodStart]);
        const owner = periodOwner.get(key);
        if (owner && owner !== id) {
            delete goalCheckIns.values[id]; delete goalCheckIns.stamps[id]; delete goalCheckIns.tombstones[id];
        } else periodOwner.set(key, id);
    }
    return {
        goalTrackers: goalTrackers.values, goalTrackerUpdatedAt: goalTrackers.stamps, goalTrackerTombstones: goalTrackers.tombstones,
        goals: goals.values, goalUpdatedAt: goals.stamps, goalTombstones: goals.tombstones,
        goalCheckIns: goalCheckIns.values, goalCheckInUpdatedAt: goalCheckIns.stamps, goalCheckInTombstones: goalCheckIns.tombstones,
    };
}

function mergePetPatch(record: StagedOwnerRecord, base: SyncSnapshot, remote: SyncSnapshot, now: Date): Partial<StagedOwnerRecord> {
    const activity = mergeVersionedCollection(record.petActivityRecords, record.petActivityUpdatedAt, record.petActivityTombstones, base.petActivityRecords, remote.petActivityRecords, now);
    const schedule = mergeVersionedCollection(record.petScheduleItems, record.petScheduleUpdatedAt, record.petScheduleTombstones, base.petScheduleItems, remote.petScheduleItems, now);
    const naps = mergeVersionedCollection(record.petNapRecords, record.petNapUpdatedAt, record.petNapTombstones, base.petNapRecords, remote.petNapRecords, now);
    const energy = mergeVersionedCollection(record.energyEntries, record.energyUpdatedAt, {}, base.energyEntries, remote.energyEntries, now);
    const weights = mergeVersionedCollection(record.petWeightEntries, record.petWeightUpdatedAt, record.petWeightTombstones, base.petWeightEntries, remote.petWeightEntries, now);
    const skills = mergeVersionedCollection(record.petTrainingSkills, record.petTrainingSkillUpdatedAt, record.petTrainingSkillTombstones, base.petTrainingSkills, remote.petTrainingSkills, now);
    const fixations = mergeVersionedCollection(record.petFixations, record.petFixationUpdatedAt, record.petFixationTombstones, base.petFixations, remote.petFixations, now);
    const events = mergeVersionedCollection(record.petNotableEvents, record.petNotableEventUpdatedAt, record.petNotableEventTombstones, base.petNotableEvents, remote.petNotableEvents, now);
    const profile = mergePetProfile(record, base, remote, now);
    return {
        petActivityRecords: activity.values as Record<string, PetActivityRecord>, petActivityUpdatedAt: activity.stamps, petActivityTombstones: activity.tombstones,
        petProfile: profile.value, petProfileUpdatedAt: profile.stamp, petProfileTombstone: profile.tombstone,
        petScheduleItems: schedule.values as Record<string, PetScheduleItem>, petScheduleUpdatedAt: schedule.stamps, petScheduleTombstones: schedule.tombstones,
        petNapRecords: naps.values as Record<string, PetNapRecord>, petNapUpdatedAt: naps.stamps, petNapTombstones: naps.tombstones,
        energyEntries: energy.values, energyUpdatedAt: energy.stamps,
        petWeightEntries: weights.values as Record<string, PetWeightEntry>, petWeightUpdatedAt: weights.stamps, petWeightTombstones: weights.tombstones,
        petTrainingSkills: skills.values as Record<string, PetTrainingSkill>, petTrainingSkillUpdatedAt: skills.stamps, petTrainingSkillTombstones: skills.tombstones,
        petFixations: fixations.values as Record<string, PetFixation>, petFixationUpdatedAt: fixations.stamps, petFixationTombstones: fixations.tombstones,
        petNotableEvents: events.values as Record<string, PetNotableEvent>, petNotableEventUpdatedAt: events.stamps, petNotableEventTombstones: events.tombstones,
    };
}

/**
 * Habit deltas relative to the baseline, mirroring the staging store's counter:
 * each current habit that differs from `base.habits` and carries a new/different
 * `habitUpdatedAt` stamp counts as one item; each habit tombstone counts only
 * while the baseline still carries that habit.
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
        const valueUnchanged = baseline !== undefined && valuesEqualByMoment("habit", current, baseline.value);
        const neverTouchedLocally = baseline !== undefined && localStamp === undefined;
        const stampUnchanged = baseline !== undefined && sameTimestamp(localStamp, baselineStamp);
        if (valueUnchanged && (neverTouchedLocally || stampUnchanged)) continue;
        count += 1;
    }
    for (const id of Object.keys(record.habitTombstones)) {
        if (base.habits[id]) count += 1;
    }
    return count;
}

/**
 * Habit completion deltas relative to the baseline, mirroring the staging
 * store's counter: each current completion whose value differs from
 * `base.habitCompletions[id]` counts as one item; each completion tombstone
 * counts only while the baseline still carries it.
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
    const ids = new Set([...Object.keys(record.todos), ...Object.keys(base.todos)]);
    for (const id of ids) {
        const current = record.todos[id];
        if (!current) continue;
        const baseline = base.todos[id];
        const stamp = record.todoUpdatedAt[id];
        if (baseline && valuesEqualByMoment("todo", current, baseline.value) && (stamp === undefined || sameTimestamp(stamp, baseline.updatedAt))) continue;
        count += 1;
    }
    for (const id of Object.keys(record.todoTombstones)) if (base.todos[id]) count += 1;
    return count;
}

function countTodoCompletionDeltas(record: StagedOwnerRecord, base: SyncSnapshot): number {
    let count = 0;
    const ids = new Set([...Object.keys(record.todoCompletions), ...Object.keys(base.todoCompletions)]);
    for (const id of ids) {
        const current = record.todoCompletions[id];
        if (!current) continue;
        if (base.todoCompletions[id] && valuesEqual(current, base.todoCompletions[id])) continue;
        count += 1;
    }
    for (const id of Object.keys(record.todoCompletionTombstones)) if (base.todoCompletions[id]) count += 1;
    return count;
}

/**
 * Pending work in a record relative to `base`, mirroring the staging store's
 * entity-based counting so `MergeResult.pendingCount` matches the persisted
 * record's `pendingCount()`. A full wipe counts as one scoped change plus one
 * more for PM when it differs plus every habit/completion delta, instead of
 * counting every removed row.
 */
function countPending(record: StagedOwnerRecord, base: SyncSnapshot): number {
    if (!record.initialized) return 0;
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

    const taskIds = new Set<string>([...Object.keys(record.state.tasks), ...Object.keys(base.tasks)]);
    for (const id of taskIds) {
        const current = record.state.tasks[id];
        if (!current) continue;
        const baseline = base.tasks[id];
        const localStamp = record.taskUpdatedAt[id];
        const baselineStamp = baseline?.updatedAt;
        const valueUnchanged = baseline !== undefined && valuesEqualByMoment("task", current, baseline.value);
        const neverTouchedLocally = baseline !== undefined && localStamp === undefined;
        const stampUnchanged = baseline !== undefined && sameTimestamp(localStamp, baselineStamp);
        if (valueUnchanged && (neverTouchedLocally || stampUnchanged)) continue;
        count += 1;
    }
    for (const id of Object.keys(record.taskTombstones)) {
        if (base.tasks[id]) count += 1;
    }

    const currentLogs = new Map(record.state.logs.map((log) => [log.id, log] as const));
    const logIds = new Set<string>([...currentLogs.keys(), ...Object.keys(base.logs)]);
    for (const id of logIds) {
        const current = currentLogs.get(id);
        if (!current) continue;
        const baseline = base.logs[id] ?? null;
        if (baseline !== null && deepValuesEqual(current, baseline)) continue;
        count += 1;
    }
    for (const id of Object.keys(record.logTombstones)) {
        if (base.logs[id]) count += 1;
    }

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

/**
 * True when a stored timestamp string can be ordered. Used only to inspect
 * server **Edit times** before the merge touches them.
 */
function stampIsReadable(stamp: string): boolean {
    return readableStamp(stamp) !== undefined;
}

interface SanitizedRemote {
    remote: SyncSnapshot;
    skipped: UnsyncedRecord[];
}

/**
 * Copies one versioned collection with every row whose server **Edit time**
 * cannot be parsed removed before any ordering by that stamp. The row's
 * **Last-synced copy** replaces it when one exists, so the merge sees an
 * unchanged record instead of a deletion. When no copy exists the row is
 * dropped, unless this Surface holds a pending tombstone for it: that tombstone
 * must stay pending, so the row is kept with the tombstone's readable
 * (deletedAt or sync) time as its ordering stamp. The original map is returned
 * untouched when every stamp is readable.
 */
function sanitizeRemoteRows<T>(
    entity: AcknowledgedEntity,
    rows: Record<string, { value: T; updatedAt: string }>,
    lastSynced: Record<string, { value: T; updatedAt: string }>,
    tombstones: Record<string, { id: string; deletedAt: string }>,
    skipped: UnsyncedRecord[],
    now: Date,
): Record<string, { value: T; updatedAt: string }> {
    let next = rows;
    for (const [id, row] of Object.entries(rows)) {
        if (stampIsReadable(row.updatedAt)) continue;
        if (next === rows) next = { ...rows };
        skipped.push({ entity, id, reason: UNREADABLE_SERVER_EDIT_TIME });
        const prior = lastSynced[id];
        const tombstone = tombstones[id];
        if (prior) next[id] = prior;
        else if (tombstone) {
            next[id] = {
                value: row.value,
                updatedAt: readableStamp(tombstone.deletedAt) ?? nowTimestamp(now),
            };
        } else delete next[id];
    }
    return next;
}

/** The singleton equivalent of `sanitizeRemoteRows`; `id` is the entity key. */
function sanitizeRemoteSingleton<T>(
    entity: AcknowledgedEntity,
    remote: VersionedValue<T>,
    lastSynced: VersionedValue<T>,
    skipped: UnsyncedRecord[],
): VersionedValue<T> {
    if (remote.updatedAt === null || stampIsReadable(remote.updatedAt)) return remote;
    skipped.push({ entity, id: entity, reason: UNREADABLE_SERVER_EDIT_TIME });
    return lastSynced;
}

/** `sanitizeRemoteSingleton` for the timer slice, whose row also carries `completed`. */
function sanitizeRemoteTimer(
    remote: SyncSnapshot["timerState"],
    lastSynced: SyncSnapshot["timerState"],
    skipped: UnsyncedRecord[],
): SyncSnapshot["timerState"] {
    if (remote.updatedAt === null || stampIsReadable(remote.updatedAt)) return remote;
    skipped.push({ entity: "timerState", id: "timerState", reason: UNREADABLE_SERVER_EDIT_TIME });
    return lastSynced;
}

/**
 * Rewrites a pulled snapshot so no unreadable server **Edit time** ever reaches
 * an ordering decision. Every skipped row keeps its local value, local stamp,
 * local tombstone and its **Last-synced copy**: the merge treats the record as
 * unchanged and `lastSynced` never records the bad row. A skipped row with no
 * Last-synced copy but a pending local tombstone keeps that row's value at the
 * tombstone's readable time so the delete stays pending instead of being
 * silently cleared. Returns the same snapshot object when nothing is skipped.
 */
function sanitizeRemoteSnapshot(record: StagedOwnerRecord, remote: SyncSnapshot, now: Date): SanitizedRemote {
    const base = record.lastSynced ?? EMPTY_SNAPSHOT;
    const skipped: UnsyncedRecord[] = [];
    const tasks = sanitizeRemoteRows("taskUpserts", remote.tasks, base.tasks, record.taskTombstones, skipped, now);
    const habits = sanitizeRemoteRows("habitUpserts", remote.habits, base.habits, record.habitTombstones, skipped, now);
    const todos = sanitizeRemoteRows("todoUpserts", remote.todos, base.todos, record.todoTombstones, skipped, now);
    const goalTrackers = sanitizeRemoteRows(
        "goalTrackerUpserts", remote.goalTrackers, base.goalTrackers, record.goalTrackerTombstones, skipped, now,
    );
    const goals = sanitizeRemoteRows("goalUpserts", remote.goals, base.goals, record.goalTombstones, skipped, now);
    const goalCheckIns = sanitizeRemoteRows(
        "goalCheckInUpserts", remote.goalCheckIns, base.goalCheckIns, record.goalCheckInTombstones, skipped, now,
    );
    const petActivityRecords = sanitizeRemoteRows(
        "petActivityUpserts", remote.petActivityRecords, base.petActivityRecords, record.petActivityTombstones, skipped, now,
    );
    const petScheduleItems = sanitizeRemoteRows(
        "petScheduleUpserts", remote.petScheduleItems, base.petScheduleItems, record.petScheduleTombstones, skipped, now,
    );
    const petNapRecords = sanitizeRemoteRows(
        "petNapUpserts", remote.petNapRecords, base.petNapRecords, record.petNapTombstones, skipped, now,
    );
    const energyEntries = sanitizeRemoteRows(
        "energyUpserts", remote.energyEntries, base.energyEntries, {}, skipped, now,
    );
    const petWeightEntries = sanitizeRemoteRows(
        "petWeightUpserts", remote.petWeightEntries, base.petWeightEntries, record.petWeightTombstones, skipped, now,
    );
    const petTrainingSkills = sanitizeRemoteRows(
        "petTrainingSkillUpserts", remote.petTrainingSkills, base.petTrainingSkills, record.petTrainingSkillTombstones, skipped, now,
    );
    const petFixations = sanitizeRemoteRows(
        "petFixationUpserts", remote.petFixations, base.petFixations, record.petFixationTombstones, skipped, now,
    );
    const petNotableEvents = sanitizeRemoteRows(
        "petNotableEventUpserts", remote.petNotableEvents, base.petNotableEvents, record.petNotableEventTombstones, skipped, now,
    );
    const settings = sanitizeRemoteSingleton("settings", remote.settings, base.settings, skipped);
    const timerState = sanitizeRemoteTimer(remote.timerState, base.timerState, skipped);
    const pmState = sanitizeRemoteSingleton("pmState", remote.pmState, base.pmState, skipped);
    const petProfile = sanitizeRemoteSingleton("petProfile", remote.petProfile, base.petProfile, skipped);

    if (skipped.length === 0) return { remote, skipped };
    return {
        remote: {
            ...remote,
            tasks,
            habits,
            todos,
            goalTrackers,
            goals,
            goalCheckIns,
            petActivityRecords,
            petScheduleItems,
            petNapRecords,
            energyEntries,
            petWeightEntries,
            petTrainingSkills,
            petFixations,
            petNotableEvents,
            settings,
            timerState,
            pmState,
            petProfile,
        },
        skipped,
    };
}

/**
 * Pulls a remote snapshot into the latest staging record and returns the merged
 * record plus the count of changes still pending against that snapshot. The
 * merged record is always `initialized` with `lastSynced` advanced to the pull,
 * so a subsequent `buildPushPlan` yields only the delta that still differs from
 * the remote. Server rows whose **Edit time** cannot be parsed are skipped
 * before any ordering and reported in `skipped`.
 */
export function mergePulledSnapshot(record: StagedOwnerRecord, pulledRemote: SyncSnapshot, now: Date): MergeResult {
    const { remote, skipped } = sanitizeRemoteSnapshot(record, pulledRemote, now);
    const base = record.lastSynced ?? EMPTY_SNAPSHOT;

    if (record.fullWipe) {
        // A scoped full wipe overrides remote tasks/logs/settings/timer with
        // engine defaults, retains the wipe marker, and merges PM normally.
        // Habits and completions are outside the wipe scope and merge against
        // base and remote exactly like an ordinary pull.
        const pm = mergeSingletonValue(record.pmState, record.pmUpdatedAt, remote.pmState, base.pmState, now);
        const habits = mergeHabits(record.habits, record.habitUpdatedAt, record.habitTombstones, base, remote, now);
        const completions = mergeHabitCompletions(
            record.habitCompletions,
            record.habitCompletionTombstones,
            remote,
            habits.habits,
        );
        const todos = mergeTodos(record.todos, record.todoUpdatedAt, record.todoTombstones, base, remote, now);
        const todoCompletions = mergeTodoCompletions(record.todoCompletions, record.todoCompletionTombstones, remote, todos.todos);
        const pets = mergePetPatch(record, base, remote, now);
        const merged: StagedOwnerRecord = {
            ...record,
            initialized: true,
            lastSynced: remote,
            state: defaultAppState(),
            taskUpdatedAt: {},
            taskTombstones: {},
            logTombstones: {},
            settingsUpdatedAt: record.fullWipe.createdAt,
            timerUpdatedAt: record.fullWipe.createdAt,
            pmState: pm.value,
            pmUpdatedAt: pm.stamp,
            habits: habits.habits,
            habitCompletions: completions.habitCompletions,
            habitUpdatedAt: habits.stamps,
            habitTombstones: habits.tombstones,
            habitCompletionTombstones: completions.tombstones,
            todos: todos.todos,
            todoUpdatedAt: todos.stamps,
            todoTombstones: todos.tombstones,
            todoCompletions: todoCompletions.todoCompletions,
            todoCompletionTombstones: todoCompletions.tombstones,
            ...pets,
            ...mergeGoalPatch(record, base, remote, now),
            unbootstrapped: false,
        };
        return { record: merged, remoteBaseline: remote, pendingCount: countPending(merged, remote), skipped };
    }

    const tasks = mergeTasks(record.state, record.taskUpdatedAt, record.taskTombstones, base, remote, now);
    const logs = mergeLogs(record.state.logs, record.logTombstones, remote);
    const habits = mergeHabits(record.habits, record.habitUpdatedAt, record.habitTombstones, base, remote, now);
    const completions = mergeHabitCompletions(
        record.habitCompletions,
        record.habitCompletionTombstones,
        remote,
        habits.habits,
    );
    const todos = mergeTodos(record.todos, record.todoUpdatedAt, record.todoTombstones, base, remote, now);
    const todoCompletions = mergeTodoCompletions(record.todoCompletions, record.todoCompletionTombstones, remote, todos.todos);
    const settings = mergeSingletonValue<Settings>(
        record.state.settings,
        record.settingsUpdatedAt,
        remote.settings,
        base.settings,
        now,
    );
    const liveTimer = isLiveTimer(record.state.timer, now);
    const timer = mergeSingletonValue<TimerStateSlice>(
        timerSliceOf(record.state),
        record.timerUpdatedAt,
        remote.timerState,
        base.timerState,
        now,
        liveTimer,
    );
    const pm = mergeSingletonValue<SyncedPMState>(record.pmState, record.pmUpdatedAt, remote.pmState, base.pmState, now);
    const pets = mergePetPatch(record, base, remote, now);

    // An absent remote timer row represents the default empty timer slice. Do
    // not pair a retained local timer with the remote completion guard.
    const settingsValue = settings.value ?? record.state.settings;
    const timerValue = timer.value ?? { active_task: null, current_cycle_pomodoros: 0, timer: null };
    const timerCompleted = timer.changed ? record.timerCompleted : remote.timerState.completed;

    const mergedState: AppStateData = {
        ...record.state,
        tasks: tasks.tasks,
        logs: logs.logs,
        settings: settingsValue,
        active_task: timerValue.active_task,
        current_cycle_pomodoros: timerValue.current_cycle_pomodoros,
        timer: timerValue.timer,
    };

    const merged: StagedOwnerRecord = {
        ...record,
        initialized: true,
        lastSynced: remote,
        state: mergedState,
        taskUpdatedAt: tasks.stamps,
        taskTombstones: tasks.tombstones,
        logTombstones: logs.tombstones,
        settingsUpdatedAt: settings.stamp,
        timerUpdatedAt: timer.stamp,
        timerCompleted,
        pmState: pm.value,
        pmUpdatedAt: pm.stamp,
        habits: habits.habits,
        habitCompletions: completions.habitCompletions,
        habitUpdatedAt: habits.stamps,
        habitTombstones: habits.tombstones,
        habitCompletionTombstones: completions.tombstones,
        todos: todos.todos,
        todoUpdatedAt: todos.stamps,
        todoTombstones: todos.tombstones,
        todoCompletions: todoCompletions.todoCompletions,
        todoCompletionTombstones: todoCompletions.tombstones,
        ...pets,
        ...mergeGoalPatch(record, base, remote, now),
        unbootstrapped: false,
    };

    return { record: merged, remoteBaseline: remote, pendingCount: countPending(merged, remote), skipped };
}

interface HabitDeltas {
    upserts: PushPlan["habitUpserts"];
    upsertAcks: AcknowledgedChanges["habitUpserts"];
    tombstones: PushPlan["habitTombstones"];
    tombstoneAcks: AcknowledgedChanges["habitTombstones"];
}

/**
 * Habit deltas relative to `base`. An upsert is emitted only when the current
 * value differs from the baseline row. A changed habit with a missing or
 * unreadable `habitUpdatedAt` stamp is a **Staged change** from sync's own
 * bookkeeping, not a corruption error: it keeps its local value and takes a
 * recovered **Edit time** for the push and its acknowledgement only (ADR-0002).
 * Tombstones are emitted only while the baseline still carries the habit. These
 * deltas are independent of `completionMask` and of any full-wipe scope.
 */
function habitDeltasOf(record: StagedOwnerRecord, base: SyncSnapshot, now: Date): HabitDeltas {
    const upserts: PushPlan["habitUpserts"] = [];
    const upsertAcks: AcknowledgedChanges["habitUpserts"] = {};
    const habitIds = new Set<string>([...Object.keys(record.habits), ...Object.keys(base.habits)]);
    for (const id of habitIds) {
        const current = record.habits[id];
        if (!current) continue;
        const baseline = base.habits[id];
        if (baseline !== undefined && valuesEqualByMoment("habit", current, baseline.value)) continue;
        const updatedAt = recoveredEditTime(record.habitUpdatedAt[id], baseline?.updatedAt, now);
        upserts.push({ value: { ...current }, updatedAt });
        upsertAcks[id] = { value: { ...current }, updatedAt };
    }

    const tombstones: PushPlan["habitTombstones"] = [];
    const tombstoneAcks: AcknowledgedChanges["habitTombstones"] = {};
    for (const [id, tombstone] of Object.entries(record.habitTombstones)) {
        if (!base.habits[id]) continue; // redundant tombstone: nothing to delete on the server
        tombstones.push({ id, deletedAt: tombstone.deletedAt });
        tombstoneAcks[id] = { deletedAt: tombstone.deletedAt };
    }

    return { upserts, upsertAcks, tombstones, tombstoneAcks };
}

interface TodoDeltas {
    upserts: PushPlan["todoUpserts"];
    upsertAcks: AcknowledgedChanges["todoUpserts"];
    tombstones: PushPlan["todoTombstones"];
    tombstoneAcks: AcknowledgedChanges["todoTombstones"];
}

function todoDeltasOf(record: StagedOwnerRecord, base: SyncSnapshot, now: Date): TodoDeltas {
    const upserts: PushPlan["todoUpserts"] = [];
    const upsertAcks: AcknowledgedChanges["todoUpserts"] = {};
    for (const [id, current] of Object.entries(record.todos)) {
        const baseline = base.todos[id];
        if (baseline && valuesEqualByMoment("todo", current, baseline.value)) continue;
        // A missing or unreadable local Edit time recovers with the sync's time
        // (or just past the Last-synced copy's) instead of failing the plan
        // (ADR-0002).
        const updatedAt = recoveredEditTime(record.todoUpdatedAt[id], baseline?.updatedAt, now);
        upserts.push({ value: { ...current }, updatedAt });
        upsertAcks[id] = { value: { ...current }, updatedAt };
    }
    const tombstones: PushPlan["todoTombstones"] = [];
    const tombstoneAcks: AcknowledgedChanges["todoTombstones"] = {};
    for (const [id, tombstone] of Object.entries(record.todoTombstones)) {
        if (!base.todos[id]) continue;
        tombstones.push({ id, deletedAt: tombstone.deletedAt });
        tombstoneAcks[id] = { deletedAt: tombstone.deletedAt };
    }
    return { upserts, upsertAcks, tombstones, tombstoneAcks };
}

interface CompletionDeltas {
    upserts: PushPlan["habitCompletionUpserts"];
    upsertAcks: AcknowledgedChanges["habitCompletionUpserts"];
    tombstones: PushPlan["habitCompletionTombstones"];
    tombstoneAcks: AcknowledgedChanges["habitCompletionTombstones"];
}

/**
 * Habit completion deltas relative to `base`. An upsert is emitted when the
 * current completion differs from its baseline row; the exact row is
 * acknowledged. Tombstones are emitted only while the baseline still carries
 * the completion id. These deltas are independent of `completionMask` and of
 * any full-wipe scope.
 */
function completionDeltasOf(record: StagedOwnerRecord, base: SyncSnapshot): CompletionDeltas {
    const upserts: PushPlan["habitCompletionUpserts"] = [];
    const upsertAcks: AcknowledgedChanges["habitCompletionUpserts"] = {};
    for (const [id, completion] of Object.entries(record.habitCompletions)) {
        const baseline = base.habitCompletions[id];
        if (baseline !== undefined && valuesEqual(completion, baseline)) continue;
        upserts.push({ ...completion });
        upsertAcks[id] = { ...completion };
    }

    const tombstones: PushPlan["habitCompletionTombstones"] = [];
    const tombstoneAcks: AcknowledgedChanges["habitCompletionTombstones"] = {};
    for (const [id, tombstone] of Object.entries(record.habitCompletionTombstones)) {
        if (!base.habitCompletions[id]) continue;
        tombstones.push({ ...tombstone });
        tombstoneAcks[id] =
            tombstone.habitId === undefined
                ? { deletedAt: tombstone.deletedAt }
                : { deletedAt: tombstone.deletedAt, habitId: tombstone.habitId };
    }

    return { upserts, upsertAcks, tombstones, tombstoneAcks };
}

function todoCompletionDeltasOf(record: StagedOwnerRecord, base: SyncSnapshot) {
    const upserts: PushPlan["todoCompletionUpserts"] = [];
    const upsertAcks: AcknowledgedChanges["todoCompletionUpserts"] = {};
    for (const [id, completion] of Object.entries(record.todoCompletions)) {
        if (base.todoCompletions[id] && valuesEqual(completion, base.todoCompletions[id])) continue;
        upserts.push({ ...completion });
        upsertAcks[id] = { ...completion };
    }
    const tombstones: PushPlan["todoCompletionTombstones"] = [];
    const tombstoneAcks: AcknowledgedChanges["todoCompletionTombstones"] = {};
    for (const [id, tombstone] of Object.entries(record.todoCompletionTombstones)) {
        if (!base.todoCompletions[id]) continue;
        tombstones.push({ ...tombstone });
        tombstoneAcks[id] = tombstone.todoId === undefined
            ? { deletedAt: tombstone.deletedAt }
            : { deletedAt: tombstone.deletedAt, todoId: tombstone.todoId };
    }
    return { upserts, upsertAcks, tombstones, tombstoneAcks };
}

function versionedCollectionDeltas<T>(
    local: Record<string, T>,
    stamps: Record<string, string>,
    tombstonesById: Record<string, { id: string; deletedAt: string }>,
    base: Record<string, { value: T; updatedAt: string }>,
    now: Date,
) {
    const upserts: Array<{ value: T; updatedAt: string }> = [];
    const upsertAcks: Record<string, { value: T; updatedAt: string }> = {};
    for (const [id, value] of Object.entries(local)) {
        const baseline = base[id];
        if (baseline && valuesEqual(value, baseline.value)) continue;
        // A missing or unreadable local Edit time recovers with the sync's time
        // (or just past the Last-synced copy's) instead of failing the plan
        // (ADR-0002).
        const updatedAt = recoveredEditTime(stamps[id], baseline?.updatedAt, now);
        upserts.push({ value: { ...value }, updatedAt });
        upsertAcks[id] = { value: { ...value }, updatedAt };
    }
    const tombstones: Array<{ id: string; deletedAt: string }> = [];
    const tombstoneAcks: Record<string, { deletedAt: string }> = {};
    for (const [id, tombstone] of Object.entries(tombstonesById)) {
        if (!base[id]) continue;
        tombstones.push({ ...tombstone });
        tombstoneAcks[id] = { deletedAt: tombstone.deletedAt };
    }
    return { upserts, upsertAcks, tombstones, tombstoneAcks };
}

function goalDeltasOf(record: StagedOwnerRecord, base: SyncSnapshot, now: Date) {
    const goalTrackers = versionedCollectionDeltas(record.goalTrackers, record.goalTrackerUpdatedAt, record.goalTrackerTombstones, base.goalTrackers, now);
    const goals = versionedCollectionDeltas(record.goals, record.goalUpdatedAt, record.goalTombstones, base.goals, now);
    const goalCheckIns = versionedCollectionDeltas(record.goalCheckIns, record.goalCheckInUpdatedAt, record.goalCheckInTombstones, base.goalCheckIns, now);
    return { goalTrackers, goals, goalCheckIns };
}

function goalPlanFields(goals: ReturnType<typeof goalDeltasOf>) {
    return {
        goalTrackerUpserts: goals.goalTrackers.upserts, goalTrackerTombstones: goals.goalTrackers.tombstones,
        goalUpserts: goals.goals.upserts, goalTombstones: goals.goals.tombstones,
        goalCheckInUpserts: goals.goalCheckIns.upserts, goalCheckInTombstones: goals.goalCheckIns.tombstones,
    };
}

function goalAckFields(goals: ReturnType<typeof goalDeltasOf>) {
    return {
        goalTrackerUpserts: goals.goalTrackers.upsertAcks, goalTrackerTombstones: goals.goalTrackers.tombstoneAcks,
        goalUpserts: goals.goals.upsertAcks, goalTombstones: goals.goals.tombstoneAcks,
        goalCheckInUpserts: goals.goalCheckIns.upsertAcks, goalCheckInTombstones: goals.goalCheckIns.tombstoneAcks,
    };
}

function petDeltasOf(record: StagedOwnerRecord, base: SyncSnapshot, now: Date) {
    const activity = versionedCollectionDeltas(record.petActivityRecords, record.petActivityUpdatedAt, record.petActivityTombstones, base.petActivityRecords, now);
    const schedule = versionedCollectionDeltas(record.petScheduleItems, record.petScheduleUpdatedAt, record.petScheduleTombstones, base.petScheduleItems, now);
    const naps = versionedCollectionDeltas(record.petNapRecords, record.petNapUpdatedAt, record.petNapTombstones, base.petNapRecords, now);
    const energy = versionedCollectionDeltas(record.energyEntries, record.energyUpdatedAt, {}, base.energyEntries, now);
    const weights = versionedCollectionDeltas(record.petWeightEntries, record.petWeightUpdatedAt, record.petWeightTombstones, base.petWeightEntries, now);
    const skills = versionedCollectionDeltas(record.petTrainingSkills, record.petTrainingSkillUpdatedAt, record.petTrainingSkillTombstones, base.petTrainingSkills, now);
    const fixations = versionedCollectionDeltas(record.petFixations, record.petFixationUpdatedAt, record.petFixationTombstones, base.petFixations, now);
    const events = versionedCollectionDeltas(record.petNotableEvents, record.petNotableEventUpdatedAt, record.petNotableEventTombstones, base.petNotableEvents, now);
    let profile: { value: PetProfile; updatedAt: string } | null = null;
    let profileAck: { value: PetProfile; updatedAt: string } | null = null;
    if (record.petProfile && !valuesEqual(record.petProfile, base.petProfile.value)) {
        const updatedAt = recoveredEditTime(
            record.petProfileUpdatedAt ?? undefined,
            base.petProfile.updatedAt ?? undefined,
            now,
        );
        profile = { value: { ...record.petProfile }, updatedAt };
        profileAck = profile;
    }
    const profileTombstone = record.petProfileTombstone && base.petProfile.value
        ? { ...record.petProfileTombstone }
        : null;
    const profileTombstoneAck = profileTombstone ? { deletedAt: profileTombstone.deletedAt } : null;
    return { activity, schedule, naps, energy, weights, skills, fixations, events, profile, profileAck, profileTombstone, profileTombstoneAck };
}

function petPlanFields(pets: ReturnType<typeof petDeltasOf>) {
    return {
        petActivityUpserts: pets.activity.upserts, petActivityTombstones: pets.activity.tombstones,
        petProfile: pets.profile, petProfileTombstone: pets.profileTombstone,
        petScheduleUpserts: pets.schedule.upserts, petScheduleTombstones: pets.schedule.tombstones,
        petNapUpserts: pets.naps.upserts, petNapTombstones: pets.naps.tombstones,
        energyUpserts: pets.energy.upserts,
        petWeightUpserts: pets.weights.upserts, petWeightTombstones: pets.weights.tombstones,
        petTrainingSkillUpserts: pets.skills.upserts, petTrainingSkillTombstones: pets.skills.tombstones,
        petFixationUpserts: pets.fixations.upserts, petFixationTombstones: pets.fixations.tombstones,
        petNotableEventUpserts: pets.events.upserts, petNotableEventTombstones: pets.events.tombstones,
    };
}

function petAckFields(pets: ReturnType<typeof petDeltasOf>) {
    return {
        petActivityUpserts: pets.activity.upsertAcks, petActivityTombstones: pets.activity.tombstoneAcks,
        petProfile: pets.profileAck, petProfileTombstone: pets.profileTombstoneAck,
        petScheduleUpserts: pets.schedule.upsertAcks, petScheduleTombstones: pets.schedule.tombstoneAcks,
        petNapUpserts: pets.naps.upsertAcks, petNapTombstones: pets.naps.tombstoneAcks,
        energyUpserts: pets.energy.upsertAcks,
        petWeightUpserts: pets.weights.upsertAcks, petWeightTombstones: pets.weights.tombstoneAcks,
        petTrainingSkillUpserts: pets.skills.upsertAcks, petTrainingSkillTombstones: pets.skills.tombstoneAcks,
        petFixationUpserts: pets.fixations.upsertAcks, petFixationTombstones: pets.fixations.tombstoneAcks,
        petNotableEventUpserts: pets.events.upsertAcks, petNotableEventTombstones: pets.events.tombstoneAcks,
    };
}

/**
 * Builds the idempotent push delta for the current staging record against its
 * baseline. Throws a bootstrap error before the first successful pull. A changed
 * record with a missing or unreadable local Edit time is sent with a recovered
 * Edit time instead of failing the whole sync (ADR-0002). The acknowledged map
 * captures the exact values/tombstone timestamps being pushed so the commit step
 * can prove nothing changed before clearing them.
 */
export function buildPushPlan(record: StagedOwnerRecord, now: Date): PushPlan {
    if (!record.initialized || record.lastSynced === null) {
        throw new MergeError(
            "Cannot build a push plan before the staging record has synced at least once (bootstrap guard)",
        );
    }
    const base = record.lastSynced;

    // Completion-derived task/log/timer values may reach Supabase only through
    // persist_transition (local generation install) and complete_timer (CAS),
    // never through the ordinary staged-sync push. Exclude them while their
    // journal entries are unresolved; each winner/loser resolution rebuilds this
    // plan so resolved generations resume ordinary merge/push handling.
    const mask = completionMask(record);

    const acknowledged: AcknowledgedChanges = {
        taskUpserts: {},
        taskTombstones: {},
        logUpserts: {},
        logTombstones: {},
        habitUpserts: {},
        habitTombstones: {},
        habitCompletionUpserts: {},
        habitCompletionTombstones: {},
        todoUpserts: {},
        todoTombstones: {},
        todoCompletionUpserts: {},
        todoCompletionTombstones: {},
        petActivityUpserts: {}, petActivityTombstones: {}, petProfile: null, petProfileTombstone: null,
        petScheduleUpserts: {}, petScheduleTombstones: {}, petNapUpserts: {}, petNapTombstones: {},
        petWeightUpserts: {}, petWeightTombstones: {}, petTrainingSkillUpserts: {}, petTrainingSkillTombstones: {},
        petFixationUpserts: {}, petFixationTombstones: {}, petNotableEventUpserts: {}, petNotableEventTombstones: {},
        settings: null,
        timerState: null,
        pmState: null,
        fullWipe: null,
    };

    if (record.fullWipe) {
        // The transactional RPC requires default singleton payloads even though
        // the remote rows are deleted by the wipe.
        const defaults = defaultAppState();
        const settings: VersionedValue<Settings> = {
            value: { ...defaults.settings },
            updatedAt: record.fullWipe.createdAt,
        };
        const timerState: VersionedValue<TimerStateSlice> & { newGeneration: boolean } = {
            value: timerSliceOf(defaults),
            updatedAt: record.fullWipe.createdAt,
            newGeneration: true,
        };
        let pmState: VersionedValue<SyncedPMState> | null = null;
        if (record.pmState !== null && pmDiffers(record, base)) {
            // An unreadable local PM stamp falls back like a missing one.
            pmState = {
                value: record.pmState,
                updatedAt: readableStamp(record.pmUpdatedAt ?? undefined) ?? record.fullWipe.createdAt,
            };
        }
        // Habit/completion deltas are outside the wipe scope and still ride the
        // wipe request so durable habit work is never dropped by a reset.
        const habits = habitDeltasOf(record, base, now);
        const completions = completionDeltasOf(record, base);
        const todos = todoDeltasOf(record, base, now);
        const todoCompletions = todoCompletionDeltasOf(record, base);
        const pets = petDeltasOf(record, base, now);
        const goals = goalDeltasOf(record, base, now);
        return {
            baseRevision: record.revision,
            taskUpserts: [],
            taskTombstones: [],
            logUpserts: [],
            logTombstones: [],
            habitUpserts: habits.upserts,
            habitTombstones: habits.tombstones,
            habitCompletionUpserts: completions.upserts,
            habitCompletionTombstones: completions.tombstones,
            todoUpserts: todos.upserts,
            todoTombstones: todos.tombstones,
            todoCompletionUpserts: todoCompletions.upserts,
            todoCompletionTombstones: todoCompletions.tombstones,
            ...petPlanFields(pets),
            ...goalPlanFields(goals),
            settings,
            timerState,
            pmState,
            fullWipe: true,
            acknowledged: {
                ...acknowledged,
                habitUpserts: habits.upsertAcks,
                habitTombstones: habits.tombstoneAcks,
                habitCompletionUpserts: completions.upsertAcks,
                habitCompletionTombstones: completions.tombstoneAcks,
                todoUpserts: todos.upsertAcks,
                todoTombstones: todos.tombstoneAcks,
                todoCompletionUpserts: todoCompletions.upsertAcks,
                todoCompletionTombstones: todoCompletions.tombstoneAcks,
                ...petAckFields(pets),
                ...goalAckFields(goals),
                settings,
                timerState,
                pmState,
                fullWipe: { createdAt: record.fullWipe.createdAt },
            },
        };
    }

    const taskUpserts: PushPlan["taskUpserts"] = [];
    const taskUpsertAcks: AcknowledgedChanges["taskUpserts"] = {};
    const taskIds = new Set<string>([...Object.keys(record.state.tasks), ...Object.keys(base.tasks)]);
    for (const id of taskIds) {
        const current = record.state.tasks[id];
        if (!current) continue;
        if (mask.taskIds.has(id)) continue;
        const baseline = base.tasks[id];
        if (baseline !== undefined && valuesEqualByMoment("task", current, baseline.value)) continue;
        const updatedAt = recoveredEditTime(record.taskUpdatedAt[id], baseline?.updatedAt, now);
        taskUpserts.push({ value: { ...current }, updatedAt });
        taskUpsertAcks[id] = { value: { ...current }, updatedAt };
    }

    const taskTombstones: PushPlan["taskTombstones"] = [];
    const taskTombstoneAcks: AcknowledgedChanges["taskTombstones"] = {};
    for (const [id, tombstone] of Object.entries(record.taskTombstones)) {
        if (!base.tasks[id]) continue; // redundant tombstone: nothing to delete on the server
        taskTombstones.push({ id, deletedAt: tombstone.deletedAt });
        taskTombstoneAcks[id] = { deletedAt: tombstone.deletedAt };
    }

    const logUpserts: PushPlan["logUpserts"] = [];
    const logUpsertAcks: AcknowledgedChanges["logUpserts"] = {};
    for (const log of record.state.logs) {
        if (mask.logIds.has(log.id)) continue;
        const baseline = base.logs[log.id];
        if (baseline !== undefined && valuesEqual(log, baseline)) continue;
        logUpserts.push({ ...log });
        logUpsertAcks[log.id] = { ...log };
    }

    const logTombstones: PushPlan["logTombstones"] = [];
    const logTombstoneAcks: AcknowledgedChanges["logTombstones"] = {};
    for (const [id, tombstone] of Object.entries(record.logTombstones)) {
        if (!base.logs[id]) continue;
        logTombstones.push({ id, deletedAt: tombstone.deletedAt });
        logTombstoneAcks[id] = { deletedAt: tombstone.deletedAt };
    }

    let settings: VersionedValue<Settings> | null = null;
    if (versionedChanged(record.settingsUpdatedAt, base.settings.updatedAt, record.state.settings, base.settings.value)) {
        const updatedAt = recoveredEditTime(
            record.settingsUpdatedAt ?? undefined,
            base.settings.updatedAt ?? undefined,
            now,
        );
        settings = { value: { ...record.state.settings }, updatedAt };
        acknowledged.settings = settings;
    }

    let timerState: (VersionedValue<TimerStateSlice> & { newGeneration: boolean }) | null = null;
    if (
        !mask.maskTimer &&
        versionedChanged(
            record.timerUpdatedAt,
            base.timerState.updatedAt,
            timerSliceOf(record.state),
            base.timerState.value,
        )
    ) {
        const updatedAt = recoveredEditTime(
            record.timerUpdatedAt ?? undefined,
            base.timerState.updatedAt ?? undefined,
            now,
        );
        timerState = { value: timerSliceOf(record.state), updatedAt, newGeneration: !record.timerCompleted };
        acknowledged.timerState = timerState;
    }

    let pmState: VersionedValue<SyncedPMState> | null = null;
    if (record.pmState !== null && pmDiffers(record, base)) {
        const updatedAt = recoveredEditTime(
            record.pmUpdatedAt ?? undefined,
            base.pmState.updatedAt ?? undefined,
            now,
        );
        pmState = { value: record.pmState, updatedAt };
        acknowledged.pmState = pmState;
    }

    // Habit/completion deltas never depend on the completion mask, so they are
    // built outside the masked task/log/timer section and always travel with the
    // ordinary plan.
    const habits = habitDeltasOf(record, base, now);
    const completions = completionDeltasOf(record, base);
    const todos = todoDeltasOf(record, base, now);
    const todoCompletions = todoCompletionDeltasOf(record, base);
    const pets = petDeltasOf(record, base, now);
    const goals = goalDeltasOf(record, base, now);

    return {
        baseRevision: record.revision,
        taskUpserts,
        taskTombstones,
        logUpserts,
        logTombstones,
        habitUpserts: habits.upserts,
        habitTombstones: habits.tombstones,
        habitCompletionUpserts: completions.upserts,
        habitCompletionTombstones: completions.tombstones,
        todoUpserts: todos.upserts,
        todoTombstones: todos.tombstones,
        todoCompletionUpserts: todoCompletions.upserts,
        todoCompletionTombstones: todoCompletions.tombstones,
        ...petPlanFields(pets),
        ...goalPlanFields(goals),
        settings,
        timerState,
        pmState,
        fullWipe: false,
        acknowledged: {
            ...acknowledged,
            taskUpserts: taskUpsertAcks,
            taskTombstones: taskTombstoneAcks,
            logUpserts: logUpsertAcks,
            logTombstones: logTombstoneAcks,
            habitUpserts: habits.upsertAcks,
            habitTombstones: habits.tombstoneAcks,
            habitCompletionUpserts: completions.upsertAcks,
            habitCompletionTombstones: completions.tombstoneAcks,
            todoUpserts: todos.upsertAcks,
            todoTombstones: todos.tombstoneAcks,
            todoCompletionUpserts: todoCompletions.upsertAcks,
            todoCompletionTombstones: todoCompletions.tombstoneAcks,
            ...petAckFields(pets),
            ...goalAckFields(goals),
        },
    };
}

function omitStamp(record: Record<string, string>, key: string): Record<string, string> {
    const copy = { ...record };
    delete copy[key];
    return copy;
}

function omitTombstone(
    record: Record<string, { id: string; deletedAt: string }>,
    key: string,
): Record<string, { id: string; deletedAt: string }> {
    const copy = { ...record };
    delete copy[key];
    return copy;
}

function clearAcknowledgedCollection<T>(
    values: Record<string, T>,
    stamps: Record<string, string>,
    tombstones: Record<string, { id: string; deletedAt: string }>,
    upserts: Record<string, { value: T; updatedAt: string }> = {},
    deleted: Record<string, { deletedAt: string }> = {},
) {
    let nextStamps = stamps;
    let nextTombstones = tombstones;
    for (const [id, acknowledged] of Object.entries(upserts)) {
        const stamp = nextStamps[id];
        if (values[id] && valuesEqual(values[id], acknowledged.value) &&
            (sameTimestamp(stamp, acknowledged.updatedAt) || readableStamp(stamp) === undefined)) {
            nextStamps = omitStamp(nextStamps, id);
        }
    }
    for (const [id, acknowledged] of Object.entries(deleted)) {
        if (sameTimestamp(nextTombstones[id]?.deletedAt, acknowledged.deletedAt)) nextTombstones = omitTombstone(nextTombstones, id);
    }
    return { stamps: nextStamps, tombstones: nextTombstones };
}

/** `AcknowledgedChanges` keys that hold one value rather than a map by id. */
const SINGLE_ACKNOWLEDGEMENTS: ReadonlySet<AcknowledgedEntity> = new Set<AcknowledgedEntity>([
    "settings", "timerState", "pmState", "petProfile", "petProfileTombstone", "fullWipe",
]);

/**
 * Returns `plan` with every record the server rejected as older or failed
 * removed from `plan.acknowledged`, so `pushedSnapshotFromPlan` and
 * `commitAcknowledgedPush` record only accepted records as uploaded. An
 * excluded record keeps its old Last-synced copy and its Edit time (or
 * tombstone), so it stays a Pending item and is retried on the next sync. A
 * singleton (settings, timer, PM, pet profile) is excluded as a whole. The
 * sent lists themselves are left unchanged: they describe what was sent.
 */
export function withoutRejected(plan: PushPlan, outcome: PushOutcome): PushPlan {
    const excluded = [...outcome.rejectedOlder, ...outcome.failed];
    if (excluded.length === 0) return plan;
    const acknowledged = { ...plan.acknowledged } as Record<AcknowledgedEntity, unknown>;
    const copied = new Set<AcknowledgedEntity>();
    for (const { entity, id } of excluded) {
        if (SINGLE_ACKNOWLEDGEMENTS.has(entity)) {
            acknowledged[entity] = null;
            continue;
        }
        const current = acknowledged[entity] as Record<string, unknown> | undefined;
        if (!current || !Object.prototype.hasOwnProperty.call(current, id)) continue;
        if (!copied.has(entity)) {
            acknowledged[entity] = { ...current };
            copied.add(entity);
        }
        delete (acknowledged[entity] as Record<string, unknown>)[id];
    }
    return { ...plan, acknowledged: acknowledged as unknown as AcknowledgedChanges };
}

/**
 * Advances the baseline to the pushed snapshot and clears each acknowledged
 * item only when the current stored value/tombstone still equals the value
 * acknowledged by the plan. Edits made after the plan was built (or by another
 * tab) leave their pending markers intact against the new baseline.
 */
export function commitAcknowledgedPush(record: StagedOwnerRecord, plan: PushPlan, pushed: SyncSnapshot): StagedOwnerRecord {
    let next: StagedOwnerRecord = { ...record, lastSynced: pushed, initialized: true };
    const ack = plan.acknowledged;

    let taskUpdatedAt = next.taskUpdatedAt;
    for (const [id, acknowledged] of Object.entries(ack.taskUpserts)) {
        const current = next.state.tasks[id];
        const stamp = taskUpdatedAt[id];
        if (current && valuesEqual(current, acknowledged.value) &&
            (sameTimestamp(stamp, acknowledged.updatedAt) || readableStamp(stamp) === undefined)) {
            taskUpdatedAt = omitStamp(taskUpdatedAt, id);
        }
    }
    next = { ...next, taskUpdatedAt };

    let taskTombstones = next.taskTombstones;
    for (const [id, acknowledged] of Object.entries(ack.taskTombstones)) {
        const current = taskTombstones[id];
        if (current && sameTimestamp(current.deletedAt, acknowledged.deletedAt)) {
            taskTombstones = omitTombstone(taskTombstones, id);
        }
    }
    next = { ...next, taskTombstones };

    let logTombstones = next.logTombstones;
    for (const [id, acknowledged] of Object.entries(ack.logTombstones)) {
        const current = logTombstones[id];
        if (current && sameTimestamp(current.deletedAt, acknowledged.deletedAt)) {
            logTombstones = omitTombstone(logTombstones, id);
        }
    }
    next = { ...next, logTombstones };

    let habitUpdatedAt = next.habitUpdatedAt;
    for (const [id, acknowledged] of Object.entries(ack.habitUpserts)) {
        const current = next.habits[id];
        const stamp = habitUpdatedAt[id];
        if (current && valuesEqual(current, acknowledged.value) &&
            (sameTimestamp(stamp, acknowledged.updatedAt) || readableStamp(stamp) === undefined)) {
            habitUpdatedAt = omitStamp(habitUpdatedAt, id);
        }
    }
    next = { ...next, habitUpdatedAt };

    let habitTombstones = next.habitTombstones;
    for (const [id, acknowledged] of Object.entries(ack.habitTombstones)) {
        const current = habitTombstones[id];
        if (current && sameTimestamp(current.deletedAt, acknowledged.deletedAt)) {
            habitTombstones = omitTombstone(habitTombstones, id);
        }
    }
    next = { ...next, habitTombstones };

    let habitCompletionTombstones = next.habitCompletionTombstones;
    for (const [id, acknowledged] of Object.entries(ack.habitCompletionTombstones)) {
        const current = habitCompletionTombstones[id];
        if (current && sameTimestamp(current.deletedAt, acknowledged.deletedAt)) {
            habitCompletionTombstones = omitTombstone(habitCompletionTombstones, id);
        }
    }
    next = { ...next, habitCompletionTombstones };

    let todoUpdatedAt = next.todoUpdatedAt;
    for (const [id, acknowledged] of Object.entries(ack.todoUpserts)) {
        const current = next.todos[id];
        const stamp = todoUpdatedAt[id];
        if (current && valuesEqual(current, acknowledged.value) &&
            (sameTimestamp(stamp, acknowledged.updatedAt) || readableStamp(stamp) === undefined)) {
            todoUpdatedAt = omitStamp(todoUpdatedAt, id);
        }
    }
    next = { ...next, todoUpdatedAt };

    let todoTombstones = next.todoTombstones;
    for (const [id, acknowledged] of Object.entries(ack.todoTombstones)) {
        const current = todoTombstones[id];
        if (current && sameTimestamp(current.deletedAt, acknowledged.deletedAt)) todoTombstones = omitTombstone(todoTombstones, id);
    }
    next = { ...next, todoTombstones };

    let todoCompletionTombstones = next.todoCompletionTombstones;
    for (const [id, acknowledged] of Object.entries(ack.todoCompletionTombstones)) {
        const current = todoCompletionTombstones[id];
        if (current && sameTimestamp(current.deletedAt, acknowledged.deletedAt)) {
            todoCompletionTombstones = omitTombstone(todoCompletionTombstones, id);
        }
    }
    next = { ...next, todoCompletionTombstones };

    const goalTrackers = clearAcknowledgedCollection(next.goalTrackers, next.goalTrackerUpdatedAt, next.goalTrackerTombstones, ack.goalTrackerUpserts, ack.goalTrackerTombstones);
    const goals = clearAcknowledgedCollection(next.goals, next.goalUpdatedAt, next.goalTombstones, ack.goalUpserts, ack.goalTombstones);
    const goalCheckIns = clearAcknowledgedCollection(next.goalCheckIns, next.goalCheckInUpdatedAt, next.goalCheckInTombstones, ack.goalCheckInUpserts, ack.goalCheckInTombstones);
    const petActivity = clearAcknowledgedCollection(next.petActivityRecords, next.petActivityUpdatedAt, next.petActivityTombstones, ack.petActivityUpserts, ack.petActivityTombstones);
    const petSchedule = clearAcknowledgedCollection(next.petScheduleItems, next.petScheduleUpdatedAt, next.petScheduleTombstones, ack.petScheduleUpserts, ack.petScheduleTombstones);
    const petNaps = clearAcknowledgedCollection(next.petNapRecords, next.petNapUpdatedAt, next.petNapTombstones, ack.petNapUpserts, ack.petNapTombstones);
    const energy = clearAcknowledgedCollection(next.energyEntries, next.energyUpdatedAt, {}, ack.energyUpserts, {});
    const petWeights = clearAcknowledgedCollection(next.petWeightEntries, next.petWeightUpdatedAt, next.petWeightTombstones, ack.petWeightUpserts, ack.petWeightTombstones);
    const petSkills = clearAcknowledgedCollection(next.petTrainingSkills, next.petTrainingSkillUpdatedAt, next.petTrainingSkillTombstones, ack.petTrainingSkillUpserts, ack.petTrainingSkillTombstones);
    const petFixations = clearAcknowledgedCollection(next.petFixations, next.petFixationUpdatedAt, next.petFixationTombstones, ack.petFixationUpserts, ack.petFixationTombstones);
    const petEvents = clearAcknowledgedCollection(next.petNotableEvents, next.petNotableEventUpdatedAt, next.petNotableEventTombstones, ack.petNotableEventUpserts, ack.petNotableEventTombstones);
    next = {
        ...next,
        goalTrackerUpdatedAt: goalTrackers.stamps, goalTrackerTombstones: goalTrackers.tombstones,
        goalUpdatedAt: goals.stamps, goalTombstones: goals.tombstones,
        goalCheckInUpdatedAt: goalCheckIns.stamps, goalCheckInTombstones: goalCheckIns.tombstones,
        petActivityUpdatedAt: petActivity.stamps, petActivityTombstones: petActivity.tombstones,
        petScheduleUpdatedAt: petSchedule.stamps, petScheduleTombstones: petSchedule.tombstones,
        petNapUpdatedAt: petNaps.stamps, petNapTombstones: petNaps.tombstones,
        energyUpdatedAt: energy.stamps,
        petWeightUpdatedAt: petWeights.stamps, petWeightTombstones: petWeights.tombstones,
        petTrainingSkillUpdatedAt: petSkills.stamps, petTrainingSkillTombstones: petSkills.tombstones,
        petFixationUpdatedAt: petFixations.stamps, petFixationTombstones: petFixations.tombstones,
        petNotableEventUpdatedAt: petEvents.stamps, petNotableEventTombstones: petEvents.tombstones,
    };
    if (ack.petProfile && next.petProfile && valuesEqual(next.petProfile, ack.petProfile.value) &&
        (sameTimestamp(next.petProfileUpdatedAt, ack.petProfile.updatedAt) ||
            readableStamp(next.petProfileUpdatedAt ?? undefined) === undefined)) {
        next = { ...next, petProfileUpdatedAt: null };
    }
    if (ack.petProfileTombstone && sameTimestamp(next.petProfileTombstone?.deletedAt, ack.petProfileTombstone.deletedAt)) {
        next = { ...next, petProfileTombstone: null };
    }

    // Log upserts and immutable completion upserts have no marker to clear; once
    // `pushed` contains them the entity-based pending detection stops counting
    // them.

    if (ack.settings) {
        if (
            valuesEqual(next.state.settings, ack.settings.value) &&
            (sameTimestamp(next.settingsUpdatedAt, ack.settings.updatedAt) ||
                readableStamp(next.settingsUpdatedAt ?? undefined) === undefined)
        ) {
            next = { ...next, settingsUpdatedAt: null };
        }
    }

    if (ack.timerState) {
        if (
            valuesEqual(timerSliceOf(next.state), ack.timerState.value) &&
            (sameTimestamp(next.timerUpdatedAt, ack.timerState.updatedAt) ||
                readableStamp(next.timerUpdatedAt ?? undefined) === undefined)
        ) {
            next = { ...next, timerUpdatedAt: null };
        }
    }

    if (ack.pmState) {
        if (
            valuesEqual(next.pmState, ack.pmState.value) &&
            (sameTimestamp(next.pmUpdatedAt, ack.pmState.updatedAt) ||
                readableStamp(next.pmUpdatedAt ?? undefined) === undefined)
        ) {
            next = { ...next, pmUpdatedAt: null };
        }
    }

    if (ack.fullWipe && next.fullWipe && sameTimestamp(next.fullWipe.createdAt, ack.fullWipe.createdAt)) {
        next = { ...next, fullWipe: null };
    }

    return next;
}
