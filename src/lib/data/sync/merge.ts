import type {
    ActiveTimer, AppStateData, Habit, HabitCompletion, PetActivityRecord, PetFixation,
    PetNapRecord, PetNotableEvent, PetScheduleItem, PetTrainingSkill,
    GoalTracker, PetWeightEntry, PomodoroLogEntry, Settings, Task,
} from "../../../state/types";
import { emptyPMRecords, type PMRecords } from "../staging/types";
import { committedPM, mergePM, pmItemSide, projects, tasks, tasks as pmTasksOf, type Collection } from "./pmRecords";
import { defaultAppState } from "../../engine";
import { creditValuesEqual, deepValuesEqual, isCreditValueKey } from "../staging/serialization";
import type { StagedOwnerRecord, SupersededChange, SupersededSide, SyncSnapshot, TimerStateSlice, VersionedValue, HabitCompletionTombstone, TodoCompletionTombstone } from "../staging/types";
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
    ...emptyPMRecords(),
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

function metaRow(pm: PMRecords) {
    return { value: pm.pmMeta, updatedAt: pm.pmMetaUpdatedAt };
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
 * Whole-row three-way merge for settings/timer/Project Manager metadata singleton rows. An unchanged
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

function mergeGoalPatch(record: StagedOwnerRecord, base: SyncSnapshot, remote: SyncSnapshot, now: Date): Partial<StagedOwnerRecord> {
    const goalTrackers = mergeVersionedCollection(record.goalTrackers, record.goalTrackerUpdatedAt, record.goalTrackerTombstones, base.goalTrackers, remote.goalTrackers, now);
    const goals = mergeVersionedCollection(record.goals, record.goalUpdatedAt, record.goalTombstones, base.goals, remote.goals, now);
    const goalCheckIns = mergeVersionedCollection(record.goalCheckIns, record.goalCheckInUpdatedAt, record.goalCheckInTombstones, base.goalCheckIns, remote.goalCheckIns, now);
    const sameGrid = (left: GoalTracker, right: GoalTracker) =>
        valuesEqual(left.cadence, right.cadence) && left.cadenceAnchorAt === right.cadenceAnchorAt;
    for (const [id, merged] of Object.entries(goalTrackers.values)) {
        const localRow = record.goalTrackers[id];
        const remoteRow = remote.goalTrackers[id]?.value;
        const baseRow = base.goalTrackers[id]?.value;
        let tracker = merged;
        let regridded = false;
        // A Cadence change on another Surface wins over a local edit that left
        // the Cadence alone, together with that grid's Built period (F-006).
        if (localRow && remoteRow && baseRow && sameGrid(localRow, baseRow) && !sameGrid(remoteRow, baseRow) && !sameGrid(tracker, remoteRow)) {
            tracker = { ...tracker, cadence: remoteRow.cadence, cadenceAnchorAt: remoteRow.cadenceAnchorAt, lastBuiltPeriodStart: remoteRow.lastBuiltPeriodStart };
            goalTrackers.values[id] = tracker;
            regridded = true;
            if (valuesEqual({ ...tracker, updatedAt: "" }, { ...remoteRow, updatedAt: "" })) {
                // Nothing local is left to send once the remote grid is adopted.
                goalTrackers.values[id] = { ...remoteRow };
                delete goalTrackers.stamps[id];
                continue;
            }
        }
        // A Built period belongs to the Cadence and anchor it was built on. A
        // copy on another grid (before or after a Cadence change) never wins.
        const localKey = localRow && sameGrid(localRow, tracker) ? localRow.lastBuiltPeriodStart : null;
        const remoteKey = remoteRow && sameGrid(remoteRow, tracker) ? remoteRow.lastBuiltPeriodStart : null;
        let latest = tracker.lastBuiltPeriodStart;
        for (const key of [localKey, remoteKey]) if (key && (!latest || key > latest)) latest = key;
        if (latest !== tracker.lastBuiltPeriodStart || regridded) {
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
 * `sanitizeRemoteRows` for one Project Manager collection, whose pulled rows
 * and stored deletions each carry an Edit time. A skipped row or deletion falls
 * back to its Last-synced row or deletion. Without one, a pending local
 * deletion keeps the pulled row at that deletion's readable time; otherwise
 * the item is dropped. Returns `remote` itself when every time reads.
 */
function sanitizeRemotePM<T>(
    upsertEntity: AcknowledgedEntity,
    tombstoneEntity: AcknowledgedEntity,
    remote: Collection<T>,
    base: Collection<T>,
    localTombstones: Record<string, { id: string; deletedAt: string }>,
    skipped: UnsyncedRecord[],
    now: Date,
): Collection<T> {
    const unreadable = (stamp: string | undefined) => stamp !== undefined && !stampIsReadable(stamp);
    const badRows = Object.keys(remote.values).filter(id => unreadable(remote.stamps[id]));
    const badTombstones = Object.keys(remote.tombstones).filter(id => unreadable(remote.tombstones[id].deletedAt));
    if (badRows.length === 0 && badTombstones.length === 0) return remote;
    const next: Collection<T> = {
        values: { ...remote.values }, stamps: { ...remote.stamps }, tombstones: { ...remote.tombstones },
    };
    const fallBack = (id: string, value: T | undefined) => {
        delete next.values[id];
        delete next.stamps[id];
        delete next.tombstones[id];
        const tombstone = localTombstones[id];
        if (base.values[id] !== undefined) {
            next.values[id] = base.values[id];
            if (base.stamps[id] !== undefined) next.stamps[id] = base.stamps[id];
        } else if (base.tombstones[id]) {
            next.tombstones[id] = base.tombstones[id];
        } else if (tombstone && value !== undefined) {
            next.values[id] = value;
            next.stamps[id] = readableStamp(tombstone.deletedAt) ?? nowTimestamp(now);
        }
    };
    for (const id of badRows) {
        skipped.push({ entity: upsertEntity, id, reason: UNREADABLE_SERVER_EDIT_TIME });
        fallBack(id, remote.values[id]);
    }
    for (const id of badTombstones) {
        skipped.push({ entity: tombstoneEntity, id, reason: UNREADABLE_SERVER_EDIT_TIME });
        fallBack(id, undefined);
    }
    return next;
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
    const meta = sanitizeRemoteSingleton("pmMeta", metaRow(remote), metaRow(base), skipped);
    const pmProjects = sanitizeRemotePM("pmProjectUpserts", "pmProjectTombstones",
        projects(remote), projects(base), record.pmProjectTombstones, skipped, now);
    const pmTasks = sanitizeRemotePM("pmTaskUpserts", "pmTaskTombstones",
        pmTasksOf(remote), pmTasksOf(base), record.pmTaskTombstones, skipped, now);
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
            pmMeta: meta.value, pmMetaUpdatedAt: meta.updatedAt,
            pmProjects: pmProjects.values, pmProjectUpdatedAt: pmProjects.stamps, pmProjectTombstones: pmProjects.tombstones,
            pmTasks: pmTasks.values, pmTaskUpdatedAt: pmTasks.stamps, pmTaskTombstones: pmTasks.tombstones,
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
    const result = mergeRecord(record, pulledRemote, now);
    const supersededChanges = journalSuperseded(record, result.record, result.remoteBaseline, now);
    if (supersededChanges === result.record.supersededChanges) return result;
    return { ...result, record: { ...result.record, supersededChanges } };
}

function mergeRecord(record: StagedOwnerRecord, pulledRemote: SyncSnapshot, now: Date): MergeResult {
    const { remote, skipped } = sanitizeRemoteSnapshot(record, pulledRemote, now);
    const base = record.lastSynced ?? EMPTY_SNAPSHOT;

    const pm = mergePM(record, base, remote, now);
    // A newer metadata write can repeat the baseline value. The RPC still
    // rejects a competing edit at or before that Edit time.
    const localMetaTime = readableStamp(record.pmMetaUpdatedAt ?? undefined);
    const remoteMetaTime = readableStamp(remote.pmMetaUpdatedAt ?? undefined);
    const meta = localMetaTime && remoteMetaTime && compareTimestamps(localMetaTime, remoteMetaTime) <= 0
        ? { value: remote.pmMeta, stamp: null }
        : mergeSingletonValue(record.pmMeta, record.pmMetaUpdatedAt, metaRow(remote), metaRow(base), now);
    pm.pmMeta = meta.value;
    pm.pmMetaUpdatedAt = meta.stamp;

    if (record.fullWipe) {
        // A scoped full wipe overrides remote tasks/logs/settings/timer with
        // engine defaults, retains the wipe marker, and merges PM normally.
        // Habits and completions are outside the wipe scope and merge against
        // base and remote exactly like an ordinary pull.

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
            ...pm,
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
        return { record: merged, remoteBaseline: remote, skipped };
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
        ...pm,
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

    return { record: merged, remoteBaseline: remote, skipped };
}

/** Mutable collections `buildPushPlan` fills; every list exists. */
interface PlanParts {
    taskUpserts: NonNullable<PushPlan["taskUpserts"]>;
    taskTombstones: NonNullable<PushPlan["taskTombstones"]>;
    logUpserts: NonNullable<PushPlan["logUpserts"]>;
    logTombstones: NonNullable<PushPlan["logTombstones"]>;
    habitUpserts: NonNullable<PushPlan["habitUpserts"]>;
    habitTombstones: NonNullable<PushPlan["habitTombstones"]>;
    habitCompletionUpserts: NonNullable<PushPlan["habitCompletionUpserts"]>;
    habitCompletionTombstones: NonNullable<PushPlan["habitCompletionTombstones"]>;
    todoUpserts: NonNullable<PushPlan["todoUpserts"]>;
    todoTombstones: NonNullable<PushPlan["todoTombstones"]>;
    todoCompletionUpserts: NonNullable<PushPlan["todoCompletionUpserts"]>;
    todoCompletionTombstones: NonNullable<PushPlan["todoCompletionTombstones"]>;
    petActivityUpserts: NonNullable<PushPlan["petActivityUpserts"]>;
    petActivityTombstones: NonNullable<PushPlan["petActivityTombstones"]>;
    petProfile: NonNullable<PushPlan["petProfile"]> | null;
    petProfileTombstone: NonNullable<PushPlan["petProfileTombstone"]> | null;
    petScheduleUpserts: NonNullable<PushPlan["petScheduleUpserts"]>;
    petScheduleTombstones: NonNullable<PushPlan["petScheduleTombstones"]>;
    petNapUpserts: NonNullable<PushPlan["petNapUpserts"]>;
    petNapTombstones: NonNullable<PushPlan["petNapTombstones"]>;
    energyUpserts: NonNullable<PushPlan["energyUpserts"]>;
    petWeightUpserts: NonNullable<PushPlan["petWeightUpserts"]>;
    petWeightTombstones: NonNullable<PushPlan["petWeightTombstones"]>;
    petTrainingSkillUpserts: NonNullable<PushPlan["petTrainingSkillUpserts"]>;
    petTrainingSkillTombstones: NonNullable<PushPlan["petTrainingSkillTombstones"]>;
    petFixationUpserts: NonNullable<PushPlan["petFixationUpserts"]>;
    petFixationTombstones: NonNullable<PushPlan["petFixationTombstones"]>;
    petNotableEventUpserts: NonNullable<PushPlan["petNotableEventUpserts"]>;
    petNotableEventTombstones: NonNullable<PushPlan["petNotableEventTombstones"]>;
    goalTrackerUpserts: NonNullable<PushPlan["goalTrackerUpserts"]>;
    goalTrackerTombstones: NonNullable<PushPlan["goalTrackerTombstones"]>;
    goalUpserts: NonNullable<PushPlan["goalUpserts"]>;
    goalTombstones: NonNullable<PushPlan["goalTombstones"]>;
    goalCheckInUpserts: NonNullable<PushPlan["goalCheckInUpserts"]>;
    goalCheckInTombstones: NonNullable<PushPlan["goalCheckInTombstones"]>;
    settings: PushPlan["settings"];
    timerState: PushPlan["timerState"];
    pmProjectUpserts: PushPlan["pmProjectUpserts"];
    pmProjectTombstones: PushPlan["pmProjectTombstones"];
    pmTaskUpserts: PushPlan["pmTaskUpserts"];
    pmTaskTombstones: PushPlan["pmTaskTombstones"];
    pmMeta: PushPlan["pmMeta"];
    fullWipe: boolean;
    acknowledged: Required<AcknowledgedChanges>;
}

/** Empty plan scaffolding; the acknowledged maps exist so entries can fill them. */
function emptyPlanParts(): PlanParts {
    return {
        taskUpserts: [], taskTombstones: [], logUpserts: [], logTombstones: [],
        habitUpserts: [], habitTombstones: [], habitCompletionUpserts: [], habitCompletionTombstones: [],
        todoUpserts: [], todoTombstones: [], todoCompletionUpserts: [], todoCompletionTombstones: [],
        petActivityUpserts: [], petActivityTombstones: [], petProfile: null, petProfileTombstone: null,
        petScheduleUpserts: [], petScheduleTombstones: [], petNapUpserts: [], petNapTombstones: [],
        energyUpserts: [],
        petWeightUpserts: [], petWeightTombstones: [],
        petTrainingSkillUpserts: [], petTrainingSkillTombstones: [],
        petFixationUpserts: [], petFixationTombstones: [],
        petNotableEventUpserts: [], petNotableEventTombstones: [],
        goalTrackerUpserts: [], goalTrackerTombstones: [], goalUpserts: [], goalTombstones: [],
        goalCheckInUpserts: [], goalCheckInTombstones: [],
        settings: null,
        timerState: null,
        pmProjectUpserts: [], pmProjectTombstones: [], pmTaskUpserts: [], pmTaskTombstones: [],
        pmMeta: null,
        fullWipe: false,
        acknowledged: {
            taskUpserts: {}, taskTombstones: {}, logUpserts: {}, logTombstones: {},
            habitUpserts: {}, habitTombstones: {}, habitCompletionUpserts: {}, habitCompletionTombstones: {},
            todoUpserts: {}, todoTombstones: {}, todoCompletionUpserts: {}, todoCompletionTombstones: {},
            petActivityUpserts: {}, petActivityTombstones: {}, petProfile: null, petProfileTombstone: null,
            petScheduleUpserts: {}, petScheduleTombstones: {}, petNapUpserts: {}, petNapTombstones: {},
            energyUpserts: {},
            petWeightUpserts: {}, petWeightTombstones: {},
            petTrainingSkillUpserts: {}, petTrainingSkillTombstones: {},
            petFixationUpserts: {}, petFixationTombstones: {},
            petNotableEventUpserts: {}, petNotableEventTombstones: {},
            goalTrackerUpserts: {}, goalTrackerTombstones: {},
            goalUpserts: {}, goalTombstones: {},
            goalCheckInUpserts: {}, goalCheckInTombstones: {},
            pmProjectUpserts: {}, pmProjectTombstones: {}, pmTaskUpserts: {}, pmTaskTombstones: {},
            settings: null, timerState: null, pmMeta: null, fullWipe: null,
        },
    };
}

/**
 * One record the next sync would send: the identity the badge counts and the
 * writer that puts its payload and acknowledgement into the plan. The presence
 * decision lives here only, so `pendingRecordKeys` and `buildPushPlan` can never
 * disagree; `write` is the only part that needs the sync's clock.
 */
interface PlanEntry {
    key: string;
    write(now: Date): void;
}

/**
 * Pending habit upserts/tombstones. An upsert is emitted only when the current
 * value differs from the baseline row, whatever its Edit time. A changed habit
 * with a missing or unreadable `habitUpdatedAt` stamp keeps its local value and
 * takes a recovered **Edit time** for the push and its acknowledgement only
 * (ADR-0002). Tombstones are emitted only while the baseline still carries the
 * habit. These deltas are independent of `completionMask` and of any full-wipe
 * scope.
 */
function habitEntries(record: StagedOwnerRecord, base: SyncSnapshot, parts: PlanParts): PlanEntry[] {
    const entries: PlanEntry[] = [];
    const habitIds = new Set<string>([...Object.keys(record.habits), ...Object.keys(base.habits)]);
    for (const id of habitIds) {
        const current = record.habits[id];
        if (!current) continue;
        const baseline = base.habits[id];
        if (baseline !== undefined && valuesEqualByMoment("habit", current, baseline.value)) continue;
        entries.push({
            key: `habit:${id}`,
            write(now) {
                const row = {
                    value: { ...current },
                    updatedAt: recoveredEditTime(record.habitUpdatedAt[id], baseline?.updatedAt, now),
                };
                parts.habitUpserts.push(row);
                // The acknowledged row is an independent copy so a later
                // mutation of the sent row cannot rewrite the acknowledgement.
                parts.acknowledged.habitUpserts[id] = { ...row };
            },
        });
    }

    for (const [id, tombstone] of Object.entries(record.habitTombstones)) {
        if (!base.habits[id]) continue; // redundant tombstone: nothing to delete on the server
        entries.push({
            key: `habitTombstone:${id}`,
            write() {
                parts.habitTombstones.push({ id, deletedAt: tombstone.deletedAt });
                parts.acknowledged.habitTombstones[id] = { deletedAt: tombstone.deletedAt };
            },
        });
    }
    return entries;
}

function todoEntries(record: StagedOwnerRecord, base: SyncSnapshot, parts: PlanParts): PlanEntry[] {
    const entries: PlanEntry[] = [];
    for (const [id, current] of Object.entries(record.todos)) {
        const baseline = base.todos[id];
        if (baseline && valuesEqualByMoment("todo", current, baseline.value)) continue;
        entries.push({
            key: `todo:${id}`,
            write(now) {
                // A missing or unreadable local Edit time recovers with the sync's
                // time (or just past the Last-synced copy's) instead of failing the
                // plan (ADR-0002).
                const row = {
                    value: { ...current },
                    updatedAt: recoveredEditTime(record.todoUpdatedAt[id], baseline?.updatedAt, now),
                };
                parts.todoUpserts.push(row);
                // Independent copies: see the habit upsert above.
                parts.acknowledged.todoUpserts[id] = { ...row };
            },
        });
    }
    for (const [id, tombstone] of Object.entries(record.todoTombstones)) {
        if (!base.todos[id]) continue;
        entries.push({
            key: `todoTombstone:${id}`,
            write() {
                parts.todoTombstones.push({ id, deletedAt: tombstone.deletedAt });
                parts.acknowledged.todoTombstones[id] = { deletedAt: tombstone.deletedAt };
            },
        });
    }
    return entries;
}

/**
 * Habit completion deltas relative to `base`. An upsert is emitted when the
 * current completion differs from its baseline row; the exact row is
 * acknowledged. Tombstones are emitted only while the baseline still carries
 * the completion id. These deltas are independent of `completionMask` and of
 * any full-wipe scope.
 */
function habitCompletionEntries(record: StagedOwnerRecord, base: SyncSnapshot, parts: PlanParts): PlanEntry[] {
    const entries: PlanEntry[] = [];
    for (const [id, completion] of Object.entries(record.habitCompletions)) {
        const baseline = base.habitCompletions[id];
        if (baseline !== undefined && valuesEqual(completion, baseline)) continue;
        entries.push({
            key: `habitCompletion:${id}`,
            write() {
                parts.habitCompletionUpserts.push({ ...completion });
                parts.acknowledged.habitCompletionUpserts[id] = { ...completion };
            },
        });
    }

    for (const [id, tombstone] of Object.entries(record.habitCompletionTombstones)) {
        if (!base.habitCompletions[id]) continue;
        entries.push({
            key: `habitCompletionTombstone:${id}`,
            write() {
                parts.habitCompletionTombstones.push({ ...tombstone });
                parts.acknowledged.habitCompletionTombstones[id] =
                    tombstone.habitId === undefined
                        ? { deletedAt: tombstone.deletedAt }
                        : { deletedAt: tombstone.deletedAt, habitId: tombstone.habitId };
            },
        });
    }
    return entries;
}

function todoCompletionEntries(record: StagedOwnerRecord, base: SyncSnapshot, parts: PlanParts): PlanEntry[] {
    const entries: PlanEntry[] = [];
    for (const [id, completion] of Object.entries(record.todoCompletions)) {
        if (base.todoCompletions[id] && valuesEqual(completion, base.todoCompletions[id])) continue;
        entries.push({
            key: `todoCompletion:${id}`,
            write() {
                parts.todoCompletionUpserts.push({ ...completion });
                parts.acknowledged.todoCompletionUpserts[id] = { ...completion };
            },
        });
    }
    for (const [id, tombstone] of Object.entries(record.todoCompletionTombstones)) {
        if (!base.todoCompletions[id]) continue;
        entries.push({
            key: `todoCompletionTombstone:${id}`,
            write() {
                parts.todoCompletionTombstones.push({ ...tombstone });
                parts.acknowledged.todoCompletionTombstones[id] =
                    tombstone.todoId === undefined
                        ? { deletedAt: tombstone.deletedAt }
                        : { deletedAt: tombstone.deletedAt, todoId: tombstone.todoId };
            },
        });
    }
    return entries;
}

/**
 * Pending whole-row deltas for one versioned collection. An upsert is emitted
 * only when the current value differs from the baseline row; its Edit time is
 * recovered at write time (ADR-0002). Tombstones are emitted only while the
 * baseline still carries the row.
 */
function versionedCollectionEntries<T extends object>(
    entityKey: string,
    local: Record<string, T>,
    stamps: Record<string, string>,
    tombstonesById: Record<string, { id: string; deletedAt: string }>,
    base: Record<string, { value: T; updatedAt: string }>,
    upserts: Array<{ value: T; updatedAt: string }>,
    upsertAcks: Record<string, { value: T; updatedAt: string }>,
    tombstones: Array<{ id: string; deletedAt: string }>,
    tombstoneAcks: Record<string, { deletedAt: string }>,
): PlanEntry[] {
    const entries: PlanEntry[] = [];
    for (const [id, value] of Object.entries(local)) {
        const baseline = base[id];
        if (baseline && valuesEqual(value, baseline.value)) continue;
        entries.push({
            key: `${entityKey}:${id}`,
            write(now) {
                const row = {
                    value: { ...value },
                    updatedAt: recoveredEditTime(stamps[id], baseline?.updatedAt, now),
                };
                upserts.push(row);
                // Independent copies: the sent row and the acknowledgement must
                // never share identity (#246 review).
                upsertAcks[id] = { ...row };
            },
        });
    }
    for (const [id, tombstone] of Object.entries(tombstonesById)) {
        if (!base[id]) continue;
        entries.push({
            key: `${entityKey}Tombstone:${id}`,
            write() {
                tombstones.push({ ...tombstone });
                tombstoneAcks[id] = { deletedAt: tombstone.deletedAt };
            },
        });
    }
    return entries;
}

function goalEntries(record: StagedOwnerRecord, base: SyncSnapshot, parts: PlanParts): PlanEntry[] {
    return [
        ...versionedCollectionEntries(
            "goalTracker", record.goalTrackers, record.goalTrackerUpdatedAt, record.goalTrackerTombstones,
            base.goalTrackers, parts.goalTrackerUpserts, parts.acknowledged.goalTrackerUpserts,
            parts.goalTrackerTombstones, parts.acknowledged.goalTrackerTombstones,
        ),
        ...versionedCollectionEntries(
            "goal", record.goals, record.goalUpdatedAt, record.goalTombstones,
            base.goals, parts.goalUpserts, parts.acknowledged.goalUpserts,
            parts.goalTombstones, parts.acknowledged.goalTombstones,
        ),
        ...versionedCollectionEntries(
            "goalCheckIn", record.goalCheckIns, record.goalCheckInUpdatedAt, record.goalCheckInTombstones,
            base.goalCheckIns, parts.goalCheckInUpserts, parts.acknowledged.goalCheckInUpserts,
            parts.goalCheckInTombstones, parts.acknowledged.goalCheckInTombstones,
        ),
    ];
}

function petEntries(record: StagedOwnerRecord, base: SyncSnapshot, parts: PlanParts): PlanEntry[] {
    const entries: PlanEntry[] = [
        ...versionedCollectionEntries(
            "petActivity", record.petActivityRecords, record.petActivityUpdatedAt, record.petActivityTombstones,
            base.petActivityRecords, parts.petActivityUpserts, parts.acknowledged.petActivityUpserts,
            parts.petActivityTombstones, parts.acknowledged.petActivityTombstones,
        ),
        ...versionedCollectionEntries(
            "petSchedule", record.petScheduleItems, record.petScheduleUpdatedAt, record.petScheduleTombstones,
            base.petScheduleItems, parts.petScheduleUpserts, parts.acknowledged.petScheduleUpserts,
            parts.petScheduleTombstones, parts.acknowledged.petScheduleTombstones,
        ),
        ...versionedCollectionEntries(
            "petNap", record.petNapRecords, record.petNapUpdatedAt, record.petNapTombstones,
            base.petNapRecords, parts.petNapUpserts, parts.acknowledged.petNapUpserts,
            parts.petNapTombstones, parts.acknowledged.petNapTombstones,
        ),
        ...versionedCollectionEntries(
            "energy", record.energyEntries, record.energyUpdatedAt, {},
            base.energyEntries, parts.energyUpserts, parts.acknowledged.energyUpserts,
            [], {},
        ),
        ...versionedCollectionEntries(
            "petWeight", record.petWeightEntries, record.petWeightUpdatedAt, record.petWeightTombstones,
            base.petWeightEntries, parts.petWeightUpserts, parts.acknowledged.petWeightUpserts,
            parts.petWeightTombstones, parts.acknowledged.petWeightTombstones,
        ),
        ...versionedCollectionEntries(
            "petTrainingSkill", record.petTrainingSkills, record.petTrainingSkillUpdatedAt, record.petTrainingSkillTombstones,
            base.petTrainingSkills, parts.petTrainingSkillUpserts, parts.acknowledged.petTrainingSkillUpserts,
            parts.petTrainingSkillTombstones, parts.acknowledged.petTrainingSkillTombstones,
        ),
        ...versionedCollectionEntries(
            "petFixation", record.petFixations, record.petFixationUpdatedAt, record.petFixationTombstones,
            base.petFixations, parts.petFixationUpserts, parts.acknowledged.petFixationUpserts,
            parts.petFixationTombstones, parts.acknowledged.petFixationTombstones,
        ),
        ...versionedCollectionEntries(
            "petNotableEvent", record.petNotableEvents, record.petNotableEventUpdatedAt, record.petNotableEventTombstones,
            base.petNotableEvents, parts.petNotableEventUpserts, parts.acknowledged.petNotableEventUpserts,
            parts.petNotableEventTombstones, parts.acknowledged.petNotableEventTombstones,
        ),
    ];

    const profile = record.petProfile;
    if (profile && !valuesEqual(profile, base.petProfile.value)) {
        entries.push({
            key: "petProfile",
            write(now) {
                const row = {
                    value: { ...profile },
                    updatedAt: recoveredEditTime(
                        record.petProfileUpdatedAt ?? undefined,
                        base.petProfile.updatedAt ?? undefined,
                        now,
                    ),
                };
                parts.petProfile = row;
                parts.acknowledged.petProfile = { ...row };
            },
        });
    }
    const profileTombstone = record.petProfileTombstone;
    if (profileTombstone && base.petProfile.value) {
        entries.push({
            key: "petProfileTombstone",
            write() {
                parts.petProfileTombstone = { ...profileTombstone };
                parts.acknowledged.petProfileTombstone = { deletedAt: profileTombstone.deletedAt };
            },
        });
    }
    return entries;
}

function pmEntries(record: StagedOwnerRecord, base: SyncSnapshot, parts: PlanParts): PlanEntry[] {
    const entries: PlanEntry[] = [];
    type Row<T> = { value: T; updatedAt: string };
    function add<T>(prefix: string, local: Collection<T>, baseline: Collection<T>,
        upserts: Row<T>[], deletes: PushPlan["pmTaskTombstones"],
        ack: Record<string, Row<T>>, removed: AcknowledgedChanges["pmTaskTombstones"]) {
        for (const [id, value] of Object.entries(local.values)) {
            if (valuesEqual(value, baseline.values[id])) continue;
            entries.push({ key: `${prefix}:${id}`, write(now) {
                const updatedAt = recoveredEditTime(local.stamps[id], laterReadableStamp(baseline.stamps[id], baseline.tombstones[id]?.deletedAt), now);
                ack[id] = { value, updatedAt };
                upserts.push(ack[id]);
            } });
        }
        for (const [id, { deletedAt }] of Object.entries(local.tombstones)) {
            if (sameTimestamp(deletedAt, baseline.tombstones[id]?.deletedAt)) continue;
            entries.push({ key: `${prefix}:${id}`, write(now) {
                const sent = recoveredEditTime(deletedAt, laterReadableStamp(baseline.stamps[id], baseline.tombstones[id]?.deletedAt), now);
                deletes.push({ id, deletedAt: sent });
                removed[id] = { deletedAt: sent };
            } });
        }
    }
    const ack = parts.acknowledged;
    add("pm_project", projects(record), projects(base), parts.pmProjectUpserts, parts.pmProjectTombstones,
        ack.pmProjectUpserts, ack.pmProjectTombstones);
    add("pm_task", tasks(record), tasks(base), parts.pmTaskUpserts, parts.pmTaskTombstones,
        ack.pmTaskUpserts, ack.pmTaskTombstones);
    if (record.pmMeta && versionedChanged(record.pmMetaUpdatedAt, base.pmMetaUpdatedAt, record.pmMeta, base.pmMeta)) {
        entries.push({ key: "pmMeta", write(now) {
            parts.pmMeta = {
                value: record.pmMeta,
                updatedAt: record.fullWipe
                    ? readableStamp(record.pmMetaUpdatedAt ?? undefined) ?? record.fullWipe.createdAt
                    : recoveredEditTime(record.pmMetaUpdatedAt ?? undefined, base.pmMetaUpdatedAt ?? undefined, now),
            };
            ack.pmMeta = { ...parts.pmMeta };
        } });
    }
    return entries;
}

/**
 * The one pending rule: every record the next sync would send, in plan order.
 * Each entry decides presence here and materializes itself through `write`, so
 * the keys and the upload cannot drift apart. Completion-masked task/log/timer
 * rows are omitted; their journal entries are added by `pendingRecordKeys`.
 */
function planEntries(record: StagedOwnerRecord, parts: PlanParts): PlanEntry[] {
    if (!record.initialized || record.lastSynced === null) return [];
    const base = record.lastSynced;
    const mask = completionMask(record);
    const entries: PlanEntry[] = [];

    if (record.fullWipe) {
        const createdAt = record.fullWipe.createdAt;
        entries.push({
            key: "fullWipe",
            write() {
                // The transactional RPC requires default singleton payloads even
                // though the remote rows are deleted by the wipe.
                const defaults = defaultAppState();
                const settings: VersionedValue<Settings> = {
                    value: { ...defaults.settings },
                    updatedAt: createdAt,
                };
                const timerState: VersionedValue<TimerStateSlice> & { newGeneration: boolean } = {
                    value: timerSliceOf(defaults),
                    updatedAt: createdAt,
                    newGeneration: true,
                };
                parts.fullWipe = true;
                parts.settings = settings;
                parts.timerState = timerState;
                parts.acknowledged.settings = { ...settings };
                parts.acknowledged.timerState = { ...timerState };
                parts.acknowledged.fullWipe = { createdAt };
            },
        });
        entries.push(...pmEntries(record, base, parts));
        // Habit/completion deltas are outside the wipe scope and still ride the
        // wipe request so durable habit work is never dropped by a reset.
        entries.push(
            ...habitEntries(record, base, parts),
            ...habitCompletionEntries(record, base, parts),
            ...todoEntries(record, base, parts),
            ...todoCompletionEntries(record, base, parts),
            ...petEntries(record, base, parts),
            ...goalEntries(record, base, parts),
        );
        return entries;
    }

    const taskIds = new Set<string>([...Object.keys(record.state.tasks), ...Object.keys(base.tasks)]);
    for (const id of taskIds) {
        const current = record.state.tasks[id];
        if (!current) continue;
        // Completion-derived task values reach Supabase through complete_timer
        // only, so they are not ordinary pending records.
        if (mask.taskIds.has(id)) continue;
        const baseline = base.tasks[id];
        if (baseline !== undefined && valuesEqualByMoment("task", current, baseline.value)) continue;
        entries.push({
            key: `task:${id}`,
            write(now) {
                const row = {
                    value: { ...current },
                    updatedAt: recoveredEditTime(record.taskUpdatedAt[id], baseline?.updatedAt, now),
                };
                parts.taskUpserts.push(row);
                // Independent copies: see the habit upsert above.
                parts.acknowledged.taskUpserts[id] = { ...row };
            },
        });
    }
    for (const [id, tombstone] of Object.entries(record.taskTombstones)) {
        if (!base.tasks[id]) continue; // redundant tombstone: nothing to delete on the server
        entries.push({
            key: `taskTombstone:${id}`,
            write() {
                parts.taskTombstones.push({ id, deletedAt: tombstone.deletedAt });
                parts.acknowledged.taskTombstones[id] = { deletedAt: tombstone.deletedAt };
            },
        });
    }

    for (const log of record.state.logs) {
        if (mask.logIds.has(log.id)) continue;
        const baseline = base.logs[log.id];
        if (baseline !== undefined && valuesEqual(log, baseline)) continue;
        entries.push({
            key: `log:${log.id}`,
            write() {
                parts.logUpserts.push({ ...log });
                parts.acknowledged.logUpserts[log.id] = { ...log };
            },
        });
    }
    for (const [id, tombstone] of Object.entries(record.logTombstones)) {
        if (!base.logs[id]) continue;
        entries.push({
            key: `logTombstone:${id}`,
            write() {
                parts.logTombstones.push({ id, deletedAt: tombstone.deletedAt });
                parts.acknowledged.logTombstones[id] = { deletedAt: tombstone.deletedAt };
            },
        });
    }

    if (versionedChanged(record.settingsUpdatedAt, base.settings.updatedAt, record.state.settings, base.settings.value)) {
        entries.push({
            key: "settings",
            write(now) {
                const row = {
                    value: { ...record.state.settings },
                    updatedAt: recoveredEditTime(
                        record.settingsUpdatedAt ?? undefined,
                        base.settings.updatedAt ?? undefined,
                        now,
                    ),
                };
                parts.settings = row;
                parts.acknowledged.settings = { ...row };
            },
        });
    }

    if (
        !mask.maskTimer &&
        versionedChanged(
            record.timerUpdatedAt,
            base.timerState.updatedAt,
            timerSliceOf(record.state),
            base.timerState.value,
        )
    ) {
        entries.push({
            key: "timer",
            write(now) {
                const row = {
                    value: timerSliceOf(record.state),
                    updatedAt: recoveredEditTime(
                        record.timerUpdatedAt ?? undefined,
                        base.timerState.updatedAt ?? undefined,
                        now,
                    ),
                    newGeneration: !record.timerCompleted,
                };
                parts.timerState = row;
                parts.acknowledged.timerState = { ...row };
            },
        });
    }

    entries.push(...pmEntries(record, base, parts));

    // Habit/completion deltas never depend on the completion mask, so they are
    // built outside the masked task/log/timer section.
    entries.push(
        ...habitEntries(record, base, parts),
        ...habitCompletionEntries(record, base, parts),
        ...todoEntries(record, base, parts),
        ...todoCompletionEntries(record, base, parts),
        ...petEntries(record, base, parts),
        ...goalEntries(record, base, parts),
    );
    return entries;
}

/**
 * Exactly the records the next sync would send, one key each, plus one key per
 * unresolved timer-completion journal entry (its task/log/timer rows travel
 * through the timer RPCs, so they are not counted separately). The set is empty
 * before the first sync: there is no baseline to diff against and
 * `buildPushPlan` refuses to run. Pure, clock-free and non-throwing.
 */
export function pendingRecordKeys(record: StagedOwnerRecord): Set<string> {
    const keys = new Set(planEntries(record, emptyPlanParts()).map((entry) => entry.key));
    if (record.initialized && record.lastSynced !== null) {
        for (const entry of record.pendingCompletions) {
            keys.add(`completion:${entry.generationKey}:${entry.sequence}`);
        }
    }
    return keys;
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
    const parts = emptyPlanParts();
    for (const entry of planEntries(record, parts)) entry.write(now);
    return { baseRevision: record.revision, ...parts };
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
    "settings", "timerState", "pmMeta", "petProfile", "petProfileTombstone", "fullWipe",
]);

/**
 * Returns `plan` with every record the server rejected as older or failed
 * removed from `plan.acknowledged`, so `pushedSnapshotFromPlan` and
 * `commitAcknowledgedPush` record only accepted records as uploaded. An
 * excluded record keeps its old Last-synced copy and its Edit time (or
 * tombstone), so it stays a Pending item and is retried on the next sync. A
 * singleton (settings, timer, Project Manager metadata, pet profile) is excluded as a whole. The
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

// ---------------------------------------------------------------------------
// Superseded-changes journal. A merge records every Staged change that lost to
// a newer account value, one entry per record key; the latest loss wins. The
// journal stays on this Surface: it is never part of the snapshot, the push or
// the Pending item count.
// ---------------------------------------------------------------------------

type JournalMap = Record<string, unknown>;

interface JournalCollection {
    local(record: StagedOwnerRecord): JournalMap;
    deleted(record: StagedOwnerRecord): Record<string, { deletedAt: string }>;
    account(snapshot: SyncSnapshot): JournalMap;
    /** True when the snapshot rows are `{ value, updatedAt }` rather than plain values. */
    versioned: boolean;
}

function logsById(logs: PomodoroLogEntry[]): JournalMap {
    return Object.fromEntries(logs.map((log) => [log.id, log]));
}

const JOURNAL_COLLECTIONS: Readonly<Record<string, JournalCollection>> = {
    task: { local: r => r.state.tasks, deleted: r => r.taskTombstones, account: s => s.tasks, versioned: true },
    log: { local: r => logsById(r.state.logs), deleted: r => r.logTombstones, account: s => s.logs, versioned: false },
    habit: { local: r => r.habits, deleted: r => r.habitTombstones, account: s => s.habits, versioned: true },
    habitCompletion: { local: r => r.habitCompletions, deleted: r => r.habitCompletionTombstones, account: s => s.habitCompletions, versioned: false },
    todo: { local: r => r.todos, deleted: r => r.todoTombstones, account: s => s.todos, versioned: true },
    todoCompletion: { local: r => r.todoCompletions, deleted: r => r.todoCompletionTombstones, account: s => s.todoCompletions, versioned: false },
    goalTracker: { local: r => r.goalTrackers, deleted: r => r.goalTrackerTombstones, account: s => s.goalTrackers, versioned: true },
    goal: { local: r => r.goals, deleted: r => r.goalTombstones, account: s => s.goals, versioned: true },
    goalCheckIn: { local: r => r.goalCheckIns, deleted: r => r.goalCheckInTombstones, account: s => s.goalCheckIns, versioned: true },
    petActivity: { local: r => r.petActivityRecords, deleted: r => r.petActivityTombstones, account: s => s.petActivityRecords, versioned: true },
    petSchedule: { local: r => r.petScheduleItems, deleted: r => r.petScheduleTombstones, account: s => s.petScheduleItems, versioned: true },
    petNap: { local: r => r.petNapRecords, deleted: r => r.petNapTombstones, account: s => s.petNapRecords, versioned: true },
    energy: { local: r => r.energyEntries, deleted: () => ({}), account: s => s.energyEntries, versioned: true },
    petWeight: { local: r => r.petWeightEntries, deleted: r => r.petWeightTombstones, account: s => s.petWeightEntries, versioned: true },
    petTrainingSkill: { local: r => r.petTrainingSkills, deleted: r => r.petTrainingSkillTombstones, account: s => s.petTrainingSkills, versioned: true },
    petFixation: { local: r => r.petFixations, deleted: r => r.petFixationTombstones, account: s => s.petFixations, versioned: true },
    petNotableEvent: { local: r => r.petNotableEvents, deleted: r => r.petNotableEventTombstones, account: s => s.petNotableEvents, versioned: true },
};

/** Field-merged entities: the local side loses only the fields it changed. */
const FIELD_MERGED: Readonly<Record<string, { entity: keyof typeof VALUE_TIMESTAMP_FIELDS; fields: readonly string[] }>> = {
    task: { entity: "task", fields: TASK_FIELDS as readonly string[] },
    habit: { entity: "habit", fields: (HABIT_FIELDS as readonly string[]).filter((field) => field !== "updatedAt") },
    todo: { entity: "todo", fields: (TODO_FIELDS as readonly string[]).filter((field) => field !== "updatedAt") },
};

function splitJournalKey(key: string): { entity: string; id: string | null } {
    const at = key.indexOf(":");
    return at < 0 ? { entity: key, id: null } : { entity: key.slice(0, at), id: key.slice(at + 1) };
}

/** The journal key for a pending record key, or null when it names no single record. */
function journalKeyOf(pendingKey: string): string | null {
    const { entity, id } = splitJournalKey(pendingKey);
    if (entity === "fullWipe" || entity === "completion") return null;
    const base = entity.endsWith("Tombstone") ? entity.slice(0, -"Tombstone".length) : entity;
    return id === null ? base : `${base}:${id}`;
}

function sideOf(value: unknown, deleted: { deletedAt: string } | undefined): SupersededSide | null {
    if (value !== undefined) return { kind: "value", value };
    return deleted ? { kind: "deleted", deletedAt: deleted.deletedAt } : null;
}

/** The record named by `key` as this Surface holds it, or null when it holds none. */
function localSide(record: StagedOwnerRecord, key: string): SupersededSide | null {
    const { entity, id } = splitJournalKey(key);
    if (id === null) {
        switch (entity) {
            case "settings": return { kind: "value", value: record.state.settings };
            case "timer": return { kind: "value", value: timerSliceOf(record.state) };
            case "pmMeta": return record.pmMeta === null ? null : { kind: "value", value: record.pmMeta };
            case "petProfile": return sideOf(record.petProfile ?? undefined, record.petProfileTombstone ?? undefined);
            default: return null;
        }
    }
    if (entity === "pm_project" || entity === "pm_task") return pmItemSide(record, entity, id);
    const collection = JOURNAL_COLLECTIONS[entity];
    if (!collection) return null;
    return sideOf(collection.local(record)[id], collection.deleted(record)[id]);
}

/** The record named by `key` as the pulled account holds it; absence is a deletion. */
function accountSide(snapshot: SyncSnapshot, key: string): SupersededSide {
    const gone: SupersededSide = { kind: "deleted", deletedAt: null };
    const { entity, id } = splitJournalKey(key);
    if (id === null) {
        const value = entity === "settings" ? snapshot.settings.value
            : entity === "timer" ? snapshot.timerState.value
                : entity === "pmMeta" ? snapshot.pmMeta
                    : entity === "petProfile" ? snapshot.petProfile.value : null;
        return value === null ? gone : { kind: "value", value };
    }
    if (entity === "pm_project" || entity === "pm_task") return pmItemSide(snapshot, entity, id) ?? gone;
    const collection = JOURNAL_COLLECTIONS[entity];
    const row = collection?.account(snapshot)[id];
    if (row === undefined) return gone;
    return { kind: "value", value: collection.versioned ? (row as { value: unknown }).value : row };
}

/** Review shows the same Last-synced copy that Use the account's applies. */
function refreshAccountValues(
    journal: Record<string, SupersededChange>,
    snapshot: SyncSnapshot,
): Record<string, SupersededChange> {
    let next = journal;
    for (const [key, entry] of Object.entries(journal)) {
        const accountValue = accountSide(snapshot, key);
        if (deepValuesEqual(entry.accountValue, accountValue)) continue;
        if (next === journal) next = { ...journal };
        next[key] = { ...entry, accountValue };
    }
    return next;
}

function baseValueOf(snapshot: SyncSnapshot, key: string): unknown {
    const side = accountSide(snapshot, key);
    return side.kind === "value" ? side.value : undefined;
}

/**
 * True when the merge dropped any part of the local Staged change: a revived
 * local deletion, a local value the account deleted or replaced, or, for the
 * field-merged entities, a field this Surface changed that now holds another
 * value. Fields only the account changed are not a loss.
 *
 * One narrow exception: a timer Task that this Surface and the account both
 * created under the same id with no Last-synced row (two Surfaces starting the
 * same Project Manager Task, whose timer Task id is derived from it) is one
 * creation, not a conflict, so its differing `created_at` is not a loss.
 */
function localLost(
    key: string,
    before: SupersededSide,
    after: SupersededSide | null,
    base: SyncSnapshot,
    remote: SyncSnapshot,
): boolean {
    if (before.kind === "deleted") return after?.kind === "value";
    if (after === null || after.kind === "deleted") return true;
    const fieldMerged = FIELD_MERGED[splitJournalKey(key).entity];
    if (!fieldMerged) return !valuesEqual(after.value, before.value);
    const timestamps = VALUE_TIMESTAMP_FIELDS[fieldMerged.entity];
    const local = canonicalizeTimestampFields(before.value as object, timestamps) as Record<string, unknown>;
    const merged = canonicalizeTimestampFields(after.value as object, timestamps) as Record<string, unknown>;
    const baseValue = baseValueOf(base, key);
    const baseline = baseValue === undefined
        ? undefined
        : canonicalizeTimestampFields(baseValue as object, timestamps) as Record<string, unknown>;
    const sameIdCreation = fieldMerged.entity === "task" && baseline === undefined
        && accountSide(remote, key).kind === "value";
    return fieldMerged.fields.some((field) => {
        if (sameIdCreation && field === "created_at") return false;
        const changedLocally = baseline === undefined || !deepValuesEqual(local[field], baseline[field]);
        return changedLocally && !deepValuesEqual(merged[field], local[field]);
    });
}

/**
 * Journals each Staged change of `before` that the merge into `after` did not
 * keep, against the account value it lost to. Earlier entries for other
 * records stay; an entry for the same record is replaced by the latest loss.
 */
function journalSuperseded(
    before: StagedOwnerRecord,
    after: StagedOwnerRecord,
    remote: SyncSnapshot,
    now: Date,
): Record<string, SupersededChange> {
    const journal = refreshAccountValues(before.supersededChanges ?? {}, remote);
    if (!before.initialized || before.lastSynced === null) return journal;
    const base = before.lastSynced;
    const supersededAt = nowTimestamp(now);
    let next: Record<string, SupersededChange> | null = null;
    for (const pendingKey of pendingRecordKeys(before)) {
        const key = journalKeyOf(pendingKey);
        if (key === null) continue;
        const local = localSide(before, key);
        if (local === null || !localLost(key, local, localSide(after, key), base, remote)) continue;
        const { entity, id } = splitJournalKey(key);
        next ??= { ...journal };
        next[key] = { key, entity, id, localValue: local, accountValue: accountSide(remote, key), supersededAt };
    }
    return next ?? journal;
}

interface WorkingCollectionStorage {
    values: string;
    stamps?: string;
    tombstones?: string;
}

const WORKING_COLLECTION_STORAGE: Readonly<Record<string, WorkingCollectionStorage>> = {
    task: { values: "state.tasks", stamps: "taskUpdatedAt", tombstones: "taskTombstones" },
    habit: { values: "habits", stamps: "habitUpdatedAt", tombstones: "habitTombstones" },
    habitCompletion: { values: "habitCompletions", tombstones: "habitCompletionTombstones" },
    todo: { values: "todos", stamps: "todoUpdatedAt", tombstones: "todoTombstones" },
    todoCompletion: { values: "todoCompletions", tombstones: "todoCompletionTombstones" },
    goalTracker: { values: "goalTrackers", stamps: "goalTrackerUpdatedAt", tombstones: "goalTrackerTombstones" },
    goal: { values: "goals", stamps: "goalUpdatedAt", tombstones: "goalTombstones" },
    goalCheckIn: { values: "goalCheckIns", stamps: "goalCheckInUpdatedAt", tombstones: "goalCheckInTombstones" },
    petActivity: { values: "petActivityRecords", stamps: "petActivityUpdatedAt", tombstones: "petActivityTombstones" },
    petSchedule: { values: "petScheduleItems", stamps: "petScheduleUpdatedAt", tombstones: "petScheduleTombstones" },
    petNap: { values: "petNapRecords", stamps: "petNapUpdatedAt", tombstones: "petNapTombstones" },
    energy: { values: "energyEntries", stamps: "energyUpdatedAt" },
    petWeight: { values: "petWeightEntries", stamps: "petWeightUpdatedAt", tombstones: "petWeightTombstones" },
    petTrainingSkill: { values: "petTrainingSkills", stamps: "petTrainingSkillUpdatedAt", tombstones: "petTrainingSkillTombstones" },
    petFixation: { values: "petFixations", stamps: "petFixationUpdatedAt", tombstones: "petFixationTombstones" },
    petNotableEvent: { values: "petNotableEvents", stamps: "petNotableEventUpdatedAt", tombstones: "petNotableEventTombstones" },
    pm_project: { values: "pmProjects", stamps: "pmProjectUpdatedAt", tombstones: "pmProjectTombstones" },
    pm_task: { values: "pmTasks", stamps: "pmTaskUpdatedAt", tombstones: "pmTaskTombstones" },
};

function readWorkingMap(record: StagedOwnerRecord, field: string): Record<string, unknown> {
    if (field === "state.tasks") return record.state.tasks as unknown as Record<string, unknown>;
    return ((record as unknown as Record<string, unknown>)[field] ?? {}) as Record<string, unknown>;
}

function writeWorkingMap(
    record: StagedOwnerRecord,
    field: string,
    map: Record<string, unknown>,
): StagedOwnerRecord {
    if (field === "state.tasks") {
        return { ...record, state: { ...record.state, tasks: map as unknown as StagedOwnerRecord["state"]["tasks"] } };
    }
    return { ...record, [field]: map } as StagedOwnerRecord;
}

function omitMapKey<T>(map: Record<string, T>, id: string): Record<string, T> {
    const copy = { ...map };
    delete copy[id];
    return copy;
}

function setWorkingCollectionSide(
    record: StagedOwnerRecord,
    entity: string,
    id: string,
    side: SupersededSide,
    stamp: string | null,
    deletedAt: string | null,
): StagedOwnerRecord {
    if (entity === "log") {
        let next = record;
        if (side.kind === "value") {
            const logs = [...record.state.logs];
            const index = logs.findIndex((log) => log.id === id);
            const value = side.value as PomodoroLogEntry;
            if (index === -1) logs.push(value);
            else logs[index] = value;
            next = { ...next, state: { ...next.state, logs } };
            next = { ...next, logTombstones: omitMapKey(next.logTombstones, id) };
        } else {
            next = {
                ...next,
                state: { ...next.state, logs: next.state.logs.filter((log) => log.id !== id) },
            };
            const tombstones = { ...next.logTombstones };
            if (deletedAt === null) delete tombstones[id];
            else tombstones[id] = { id, deletedAt };
            next = { ...next, logTombstones: tombstones };
        }
        return next;
    }

    const storage = WORKING_COLLECTION_STORAGE[entity];
    if (!storage) return record;
    let next = record;
    const values = { ...readWorkingMap(next, storage.values) };
    if (side.kind === "value") {
        values[id] = side.value;
        next = writeWorkingMap(next, storage.values, values);
        if (storage.tombstones) {
            next = writeWorkingMap(next, storage.tombstones, omitMapKey(readWorkingMap(next, storage.tombstones), id));
        }
        if (storage.stamps) {
            const stamps = { ...readWorkingMap(next, storage.stamps) };
            if (stamp === null) delete stamps[id];
            else stamps[id] = stamp;
            next = writeWorkingMap(next, storage.stamps, stamps);
        }
        return next;
    }

    delete values[id];
    next = writeWorkingMap(next, storage.values, values);
    if (storage.stamps) {
        next = writeWorkingMap(next, storage.stamps, omitMapKey(readWorkingMap(next, storage.stamps), id));
    }
    if (storage.tombstones) {
        const tombstones = { ...readWorkingMap(next, storage.tombstones) };
        if (deletedAt === null) delete tombstones[id];
        else tombstones[id] = { id, deletedAt };
        next = writeWorkingMap(next, storage.tombstones, tombstones);
    }
    return next;
}

function setWorkingSingletonSide(
    record: StagedOwnerRecord,
    entity: string,
    side: SupersededSide,
    stamp: string | null,
    deletedAt: string | null,
): StagedOwnerRecord {
    if (entity === "settings") {
        if (side.kind === "value") {
            return {
                ...record,
                state: { ...record.state, settings: side.value as Settings },
                settingsUpdatedAt: stamp,
            };
        }
        return {
            ...record,
            state: { ...record.state, settings: defaultAppState().settings },
            settingsUpdatedAt: null,
        };
    }
    if (entity === "timer") {
        if (side.kind === "value") {
            const slice = side.value as TimerStateSlice;
            return {
                ...record,
                state: {
                    ...record.state,
                    active_task: slice.active_task,
                    current_cycle_pomodoros: slice.current_cycle_pomodoros,
                    timer: slice.timer,
                },
                timerUpdatedAt: stamp,
            };
        }
        const defaults = defaultAppState();
        return {
            ...record,
            state: {
                ...record.state,
                active_task: defaults.active_task,
                current_cycle_pomodoros: defaults.current_cycle_pomodoros,
                timer: defaults.timer,
            },
            timerUpdatedAt: null,
        };
    }
    if (entity === "pmMeta") {
        if (side.kind === "value") {
            return {
                ...record,
                pmMeta: side.value as StagedOwnerRecord["pmMeta"],
                pmMetaUpdatedAt: stamp,
            };
        }
        return { ...record, pmMeta: null, pmMetaUpdatedAt: deletedAt };
    }
    if (entity === "petProfile") {
        if (side.kind === "value") {
            return {
                ...record,
                petProfile: side.value as StagedOwnerRecord["petProfile"],
                petProfileUpdatedAt: stamp,
                petProfileTombstone: null,
            };
        }
        if (deletedAt === null) {
            return { ...record, petProfile: null, petProfileUpdatedAt: null, petProfileTombstone: null };
        }
        const id = record.petProfileTombstone?.id
            ?? record.petProfile?.id
            ?? record.lastSynced?.petProfile.value?.id
            ?? "petProfile";
        return {
            ...record,
            petProfile: null,
            petProfileUpdatedAt: null,
            petProfileTombstone: { id, deletedAt },
        };
    }
    return record;
}

function applyWorkingSide(
    record: StagedOwnerRecord,
    key: string,
    side: SupersededSide,
    stamp: string | null,
    deletedAt: string | null,
): StagedOwnerRecord {
    const { entity, id } = splitJournalKey(key);
    if (id === null) return setWorkingSingletonSide(record, entity, side, stamp, deletedAt);
    return setWorkingCollectionSide(record, entity, id, side, stamp, deletedAt);
}

function withoutSupersededKey(record: StagedOwnerRecord, key: string): StagedOwnerRecord {
    if (!record.supersededChanges || !(key in record.supersededChanges)) return record;
    const next = { ...record.supersededChanges };
    delete next[key];
    return { ...record, supersededChanges: next };
}

/** The account side's current Edit time for `entry`'s record, from lastSynced. */
function accountEditTimeForJournal(record: StagedOwnerRecord, entry: SupersededChange): string {
    const snapshot = record.lastSynced;
    if (snapshot === null) return entry.supersededAt;
    const { entity, id } = splitJournalKey(entry.key);
    if (id === null) {
        if (entity === "settings") return snapshot.settings.updatedAt ?? entry.supersededAt;
        if (entity === "timer") return snapshot.timerState.updatedAt ?? entry.supersededAt;
        if (entity === "pmMeta") return snapshot.pmMetaUpdatedAt ?? entry.supersededAt;
        if (entity === "petProfile") return snapshot.petProfile.updatedAt ?? entry.supersededAt;
        return entry.supersededAt;
    }
    if (entity === "pm_project" || entity === "pm_task") {
        const collection = entity === "pm_project" ? projects(snapshot) : tasks(snapshot);
        if (collection.values[id] !== undefined) return collection.stamps[id] ?? entry.supersededAt;
        return collection.tombstones[id]?.deletedAt ?? entry.supersededAt;
    }
    const collection = JOURNAL_COLLECTIONS[entity];
    if (!collection) return entry.supersededAt;
    const row = collection.account(snapshot)[id];
    if (row === undefined) return entry.supersededAt;
    if (collection.versioned) {
        const stamp = (row as { updatedAt?: string }).updatedAt;
        if (typeof stamp === "string") return stamp;
    }
    return entry.supersededAt;
}

function keptEditTime(record: StagedOwnerRecord, entry: SupersededChange): string {
    const accountTime = accountEditTimeForJournal(record, entry);
    const floor = readableStamp(accountTime) ?? readableStamp(entry.supersededAt);
    if (floor === undefined) return accountTime;
    return strictlyAfter(floor);
}

/**
 * "Use the account's" for one superseded journal entry: replaces that record's
 * working value with the account side from the current Last-synced copy,
 * clears that record's pending stamp/tombstone, and removes only its journal
 * entry. No new Staged change is created.
 */
export function useAccountSupersededChange(record: StagedOwnerRecord, key: string): StagedOwnerRecord {
    const entry = record.supersededChanges?.[key];
    if (!entry) return record;
    const side = record.lastSynced === null ? entry.accountValue : accountSide(record.lastSynced, key);
    const next = applyWorkingSide(record, key, side, null, null);
    return withoutSupersededKey(next, key);
}

/**
 * "Keep mine" for one superseded journal entry: writes its local value (or
 * deletion) back as a Staged change with an Edit time strictly after the
 * account's, derived from the current Last-synced stamp, and removes only its
 * journal entry.
 */
export function keepSupersededChange(record: StagedOwnerRecord, key: string): StagedOwnerRecord {
    const entry = record.supersededChanges?.[key];
    if (!entry) return record;
    const stamp = keptEditTime(record, entry);
    const next = applyWorkingSide(
        record,
        key,
        entry.localValue,
        entry.localValue.kind === "value" ? stamp : null,
        entry.localValue.kind === "deleted" ? stamp : null,
    );
    return withoutSupersededKey(next, key);
}

/** Resolves one superseded journal entry by either keeping it or taking the account's. */
export function resolveSupersededChange(
    record: StagedOwnerRecord,
    key: string,
    resolution: "use-account" | "keep-mine",
): StagedOwnerRecord {
    return resolution === "use-account" ? useAccountSupersededChange(record, key) : keepSupersededChange(record, key);
}

/**
 * Drops the superseded entry of every record a local write changed: editing a
 * record again replaces the change that lost. Returns `next` unchanged when no
 * entry is affected.
 */
export function withoutReeditedSuperseded(current: StagedOwnerRecord, next: StagedOwnerRecord): StagedOwnerRecord {
    const journal = next.supersededChanges ?? {};
    const keys = Object.keys(journal);
    if (keys.length === 0) return next;
    const edited = keys.filter((key) => !valuesEqual(localSide(current, key), localSide(next, key)));
    if (edited.length === 0) return next;
    const kept = { ...journal };
    for (const key of edited) delete kept[key];
    return { ...next, supersededChanges: kept };
}

/** The journal key of an acknowledged entity's record, or null for none. */
function acknowledgedJournalEntity(entity: AcknowledgedEntity): string | null {
    switch (entity) {
        case "fullWipe": return null;
        case "timerState": return "timer";
        case "petProfileTombstone": return "petProfile";
        case "pmProjectUpserts": case "pmProjectTombstones": return "pm_project";
        case "pmTaskUpserts": case "pmTaskTombstones": return "pm_task";
        default: return entity.replace(/(Upserts|Tombstones)$/, "");
    }
}

/**
 * Drops the superseded entry of every record the account just confirmed,
 * except `retain`: entries this same sync recorded stay until a later sync
 * confirms them.
 */
function withoutAcknowledgedSuperseded(
    journal: Record<string, SupersededChange>,
    ack: AcknowledgedChanges,
    retain: ReadonlySet<string>,
): Record<string, SupersededChange> {
    if (Object.keys(journal).length === 0) return journal;
    let next: Record<string, SupersededChange> | null = null;
    const drop = (key: string) => {
        if (!journal[key] || retain.has(key)) return;
        next ??= { ...journal };
        delete next[key];
    };
    for (const [entity, value] of Object.entries(ack) as Array<[AcknowledgedEntity, unknown]>) {
        const journalEntity = acknowledgedJournalEntity(entity);
        if (journalEntity === null || value === null || value === undefined) continue;
        if (SINGLE_ACKNOWLEDGEMENTS.has(entity)) drop(journalEntity);
        else for (const id of Object.keys(value as Record<string, unknown>)) drop(`${journalEntity}:${id}`);
    }
    return next ?? journal;
}

/**
 * Advances the baseline to the pushed snapshot and clears each acknowledged
 * item only when the current stored value/tombstone still equals the value
 * acknowledged by the plan. Edits made after the plan was built (or by another
 * tab) leave their pending markers intact against the new baseline. A Project
 * or Task keeps its Edit time instead: one still equal to what was sent takes
 * the accepted Edit time or deletion time. The account's confirmation also
 * settles each acknowledged record's superseded entry, except the keys in
 * `retainSuperseded`, which this same sync journaled.
 */
export function commitAcknowledgedPush(
    record: StagedOwnerRecord,
    plan: PushPlan,
    pushed: SyncSnapshot,
    retainSuperseded: ReadonlySet<string> = new Set(),
): StagedOwnerRecord {
    const ack = plan.acknowledged;
    let next: StagedOwnerRecord = {
        ...record,
        lastSynced: pushed,
        initialized: true,
        supersededChanges: refreshAccountValues(
            withoutAcknowledgedSuperseded(record.supersededChanges ?? {}, ack, retainSuperseded),
            pushed,
        ),
    };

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

    next = { ...next, ...committedPM(next, ack), pmMeta: next.pmMeta, pmMetaUpdatedAt: next.pmMetaUpdatedAt };

    if (ack.pmMeta) {
        if (
            valuesEqual(next.pmMeta, ack.pmMeta.value) &&
            (sameTimestamp(next.pmMetaUpdatedAt, ack.pmMeta.updatedAt) ||
                readableStamp(next.pmMetaUpdatedAt ?? undefined) === undefined)
        ) {
            next = { ...next, pmMetaUpdatedAt: null };
        }
    }

    if (ack.fullWipe && next.fullWipe && sameTimestamp(next.fullWipe.createdAt, ack.fullWipe.createdAt)) {
        next = { ...next, fullWipe: null };
    }

    return next;
}
