import { pmDocument, stagePM } from "./sync/pmRecords";
import { findDuplicateGroups, resolveDuplicateGroup } from "../pm/duplicates";
import { getResumeNotes, saveResumeNote, type ResumeNote } from "../resume";
import type { EnergyEntry, EnergyRatingPatch } from "../../state/types";
import { applyEnergyRating } from "../energy";
import { isGoalTracker, isGoal, isGoalCheckIn } from "../goals/factories";
import { archiveDeferredTask, finalizeDeferredTask } from "../engine/pendingFinalize";
import type { GoalTracker, Goal, GoalCheckIn } from "../../state/types";
import type { EngineResult } from "../engine";
import {
    archiveTask,
    cloneAppState,
    completeTaskKeepingWindow,
    completeTimer as engineCompleteTimer,
    createTask,
    deleteTask,
    finalizeTask,
    getState,
    pauseTimer,
    resetAppState,
    resumeTimer,
    setActiveTask,
    setTaskTarget,
    skipBreak,
    startBreakTimer,
    startWorkTimer,
    stopWorkTimer,
    updateSettings,
} from "../engine";
import { EngineError } from "../engine";
import type {
    ActiveTimer,
    AppStateData,
    Habit,
    HabitCompletion,
    PetActivityRecord,
    PetFixation,
    PetNapRecord,
    PetNotableEvent,
    PetProfile,
    PetReminderMark,
    PetScheduleItem,
    PetTrainingSkill,
    PetWeightEntry,
    Settings,
    Task,
} from "../../state/types";
import type { Todo, TodoCompletion } from "../todos";
import { applyChildRecordChanges, applyRecordChanges, goalRowStamp } from "./recordChanges";
import { cadenceEditChanges } from "./goalCadenceEdits";
import type { RecordChanges } from "./recordChanges";
import type { LocalStagingStore } from "./staging/LocalStagingStore";
import type { StoreChangeEvent } from "./staging/LocalStagingStore";
import { deepValuesEqual } from "./staging/serialization";
import type { PendingTimerCompletion, StagedOwnerRecord, SupersededChange } from "./staging/types";
import { timerGenerationKey } from "./sync/timerCompletions";
import {
    canonicalizeTimestampFields,
    compareTimestamps,
    nowTimestamp,
    tryCanonicalTimestamp,
    VALUE_TIMESTAMP_FIELDS,
} from "./sync/timestamps";
import { describeUnsynced } from "./sync/unsyncedLabels";
import type { UnsyncedItem } from "./sync/unsyncedLabels";
import { pendingRecordKeys, resolveSupersededChange } from "./sync/merge";
import type { AcknowledgedEntity, UnsyncedRecord } from "./sync/types";
import type {
    CompleteTimerResult,
    DataAccess,
    FetchStateResult,
    GoalCadenceEdit,
    GoalCadenceReview,
    GoalChanges,
    HabitChanges,
    PetCollectionKind,
    PetCollectionRecord,
    PetCollectionRecords,
    SyncExecutor,
    SyncOptions,
    SupersededResolution,
    SyncResult,
    SyncedPMState,
    TodoChanges,
} from "./DataAccess";

function clone<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function equal(a: unknown, b: unknown): boolean {
    // Key-order-insensitive so a server-normalized baseline never looks
    // different from a local timer/task value.
    return deepValuesEqual(a, b);
}

function timerSliceOf(state: AppStateData) {
    return {
        active_task: state.active_task,
        current_cycle_pomodoros: state.current_cycle_pomodoros,
        timer: state.timer,
    };
}

/**
 * Canonicalizes every timestamp field inside an app state's task and log
 * values at the staging write boundary. Timer JSONB and settings carry no
 * synchronized timestamp fields and are never touched.
 */
function canonicalizeStateTimestamps(state: AppStateData): void {
    for (const [id, task] of Object.entries(state.tasks)) {
        state.tasks[id] = canonicalizeTimestampFields(task, VALUE_TIMESTAMP_FIELDS.task);
    }
    for (let index = 0; index < state.logs.length; index += 1) {
        state.logs[index] = canonicalizeTimestampFields(state.logs[index], VALUE_TIMESTAMP_FIELDS.log);
    }
}

/** Canonicalizes the value an engine command returned alongside its state. */
function canonicalizeEngineValue(value: unknown): void {
    if (value === null || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (record.tasks !== undefined && Array.isArray(record.logs)) {
        canonicalizeStateTimestamps(value as AppStateData);
    } else if (typeof record.created_at === "string" && typeof record.id === "string") {
        // `createTask` returns its Task value as a copy separate from the state.
        Object.assign(record, canonicalizeTimestampFields(record, VALUE_TIMESTAMP_FIELDS.task));
    } else if (typeof record.finished_at === "string") {
        Object.assign(record, canonicalizeTimestampFields(record, VALUE_TIMESTAMP_FIELDS.log));
    }
}

/** Storage maps for each pet collection written by `applyPetCollectionChanges`. */
const PET_COLLECTION_CONFIG = {
    schedule: {
        recordsKey: "petScheduleItems",
        updatedAtKey: "petScheduleUpdatedAt",
        tombstonesKey: "petScheduleTombstones",
        timestampFields: VALUE_TIMESTAMP_FIELDS.petSchedule,
    },
    nap: {
        recordsKey: "petNapRecords",
        updatedAtKey: "petNapUpdatedAt",
        tombstonesKey: "petNapTombstones",
        timestampFields: VALUE_TIMESTAMP_FIELDS.petNap,
    },
    weight: {
        recordsKey: "petWeightEntries",
        updatedAtKey: "petWeightUpdatedAt",
        tombstonesKey: "petWeightTombstones",
        timestampFields: VALUE_TIMESTAMP_FIELDS.petWeight,
    },
    trainingSkill: {
        recordsKey: "petTrainingSkills",
        updatedAtKey: "petTrainingSkillUpdatedAt",
        tombstonesKey: "petTrainingSkillTombstones",
        timestampFields: VALUE_TIMESTAMP_FIELDS.petTrainingSkill,
    },
    fixation: {
        recordsKey: "petFixations",
        updatedAtKey: "petFixationUpdatedAt",
        tombstonesKey: "petFixationTombstones",
        timestampFields: VALUE_TIMESTAMP_FIELDS.petFixation,
    },
    notableEvent: {
        recordsKey: "petNotableEvents",
        updatedAtKey: "petNotableEventUpdatedAt",
        tombstonesKey: "petNotableEventTombstones",
        timestampFields: VALUE_TIMESTAMP_FIELDS.petNotableEvent,
    },
} as const;

/**
 * One removed habit completion's tombstone. Leaving the parent habit in the
 * resulting set keeps an uncheck an unconditional identity delete; a removal
 * because the habit is gone records `habitId` provenance so a newer remote
 * habit update can retain the history.
 */
function removedHabitCompletionTombstone(
    id: string,
    removed: HabitCompletion,
    stamp: string,
    habits: Record<string, Habit>,
): { id: string; deletedAt: string; habitId?: string } {
    const habitId = habits[removed.habitId] ? undefined : removed.habitId;
    return habitId === undefined ? { id, deletedAt: stamp } : { id, deletedAt: stamp, habitId };
}

/** The to-do completion counterpart of `removedHabitCompletionTombstone`. */
function removedTodoCompletionTombstone(
    id: string,
    removed: TodoCompletion,
    stamp: string,
    todos: Record<string, Todo>,
): { id: string; deletedAt: string; todoId?: string } {
    const todoId = todos[removed.todoId] ? undefined : removed.todoId;
    return todoId === undefined ? { id, deletedAt: stamp } : { id, deletedAt: stamp, todoId };
}

/**
 * Writes the per-record stamp for each changed id and a tombstone for each
 * deleted one, clearing the opposite marker. Changed records clear their
 * tombstone; deleted records lose their stamp because the tombstone owns the
 * pending state.
 */
function stampAndTombstone(
    stamps: Record<string, string>,
    tombstones: Record<string, { id: string; deletedAt: string }>,
    changed: ReadonlyMap<string, string>,
    deleted: ReadonlySet<string>,
    stamp: string,
): { stamps: Record<string, string>; tombstones: Record<string, { id: string; deletedAt: string }> } {
    const nextStamps = { ...stamps };
    const nextTombstones = { ...tombstones };
    for (const [id, rowStamp] of changed) {
        nextStamps[id] = rowStamp;
        delete nextTombstones[id];
    }
    for (const id of deleted) {
        delete nextStamps[id];
        nextTombstones[id] = { id, deletedAt: stamp };
    }
    return { stamps: nextStamps, tombstones: nextTombstones };
}

/**
 * Plans one habit/completion batch against the latest stored record, or
 * `null` when nothing in it changes. Creates and patches touch only their own
 * ids; deleting a habit also tombstones its completions with `habitId`
 * provenance. Completion creates without a parent in the resulting set are
 * dropped.
 */
function planHabitChanges(
    current: StagedOwnerRecord,
    changes: HabitChanges,
    stamp: string,
): StagedOwnerRecord | null {
    const habits = applyRecordChanges(current.habits, changes.habits ?? {}, stamp, {
        canonicalize: (habit) => canonicalizeTimestampFields(habit, VALUE_TIMESTAMP_FIELDS.habit),
    });
    const completions = applyChildRecordChanges(current.habitCompletions, changes.completions ?? {}, stamp, {
        parents: habits,
        parentOf: (completion) => completion.habitId,
        canonicalize: (completion) =>
            canonicalizeTimestampFields(completion, VALUE_TIMESTAMP_FIELDS.habitCompletion),
    });

    if (
        habits.changed.size === 0 && habits.deleted.size === 0 &&
        completions.changed.size === 0 && completions.deleted.size === 0
    ) {
        return null;
    }

    const habitStamps = stampAndTombstone(
        current.habitUpdatedAt,
        current.habitTombstones,
        habits.changed,
        habits.deleted,
        stamp,
    );
    const habitCompletionTombstones = { ...current.habitCompletionTombstones };
    for (const id of completions.changed.keys()) delete habitCompletionTombstones[id];
    for (const id of completions.deleted) {
        habitCompletionTombstones[id] = removedHabitCompletionTombstone(
            id,
            completions.removed[id],
            stamp,
            habits.values,
        );
    }

    return {
        ...current,
        habits: habits.values,
        habitCompletions: completions.values,
        habitUpdatedAt: habitStamps.stamps,
        habitTombstones: habitStamps.tombstones,
        habitCompletionTombstones,
    };
}

/** The to-do counterpart of `planHabitChanges`. */
function planTodoChanges(
    current: StagedOwnerRecord,
    changes: TodoChanges,
    stamp: string,
): StagedOwnerRecord | null {
    const todos = applyRecordChanges(current.todos, changes.todos ?? {}, stamp, {
        canonicalize: (todo) => canonicalizeTimestampFields(todo, VALUE_TIMESTAMP_FIELDS.todo),
    });
    const completions = applyChildRecordChanges(current.todoCompletions, changes.completions ?? {}, stamp, {
        parents: todos,
        parentOf: (completion) => completion.todoId,
        canonicalize: (completion) =>
            canonicalizeTimestampFields(completion, VALUE_TIMESTAMP_FIELDS.todoCompletion),
    });

    if (
        todos.changed.size === 0 && todos.deleted.size === 0 &&
        completions.changed.size === 0 && completions.deleted.size === 0
    ) {
        return null;
    }

    const todoStamps = stampAndTombstone(
        current.todoUpdatedAt,
        current.todoTombstones,
        todos.changed,
        todos.deleted,
        stamp,
    );
    const todoCompletionTombstones = { ...current.todoCompletionTombstones };
    for (const id of completions.changed.keys()) delete todoCompletionTombstones[id];
    for (const id of completions.deleted) {
        todoCompletionTombstones[id] = removedTodoCompletionTombstone(
            id,
            completions.removed[id],
            stamp,
            todos.values,
        );
    }

    return {
        ...current,
        todos: todos.values,
        todoCompletions: completions.values,
        todoUpdatedAt: todoStamps.stamps,
        todoTombstones: todoStamps.tombstones,
        todoCompletionTombstones,
    };
}

/** Plans one pet activity batch; the activity value carries no `updatedAt`. */
function planPetActivityChanges(
    current: StagedOwnerRecord,
    changes: RecordChanges<PetActivityRecord>,
    stamp: string,
): StagedOwnerRecord | null {
    const records = applyRecordChanges(current.petActivityRecords, changes, stamp, {
        canonicalize: (record) => canonicalizeTimestampFields(record, VALUE_TIMESTAMP_FIELDS.petActivity),
    });
    if (records.changed.size === 0 && records.deleted.size === 0) return null;
    const petActivityStamps = stampAndTombstone(
        current.petActivityUpdatedAt,
        current.petActivityTombstones,
        records.changed,
        records.deleted,
        stamp,
    );
    return {
        ...current,
        petActivityRecords: records.values,
        petActivityUpdatedAt: petActivityStamps.stamps,
        petActivityTombstones: petActivityStamps.tombstones,
    };
}

/** Plans one pet collection batch (schedule, nap, weight, skill, fixation, event). */
function planPetCollectionChanges(
    current: StagedOwnerRecord,
    kind: PetCollectionKind,
    changes: RecordChanges<PetCollectionRecord>,
    stamp: string,
): StagedOwnerRecord | null {
    const config = PET_COLLECTION_CONFIG[kind];
    const records = applyRecordChanges(
        current[config.recordsKey] as unknown as Record<string, PetCollectionRecord>,
        changes,
        stamp,
        { canonicalize: (value) => canonicalizeTimestampFields(value, config.timestampFields) },
    );
    if (records.changed.size === 0 && records.deleted.size === 0) return null;
    const petRecords = stampAndTombstone(
        current[config.updatedAtKey],
        current[config.tombstonesKey],
        records.changed,
        records.deleted,
        stamp,
    );
    return {
        ...current,
        [config.recordsKey]: records.values,
        [config.updatedAtKey]: petRecords.stamps,
        [config.tombstonesKey]: petRecords.tombstones,
    };
}

/**
 * Plans one tracker/goal/check-in batch. Each changed row's stamp stays
 * strictly after its previous **Edit time** and **Last-synced copy**, and a
 * tracker's build key can never move backwards.
 */
function planGoalChanges(
    current: StagedOwnerRecord,
    changes: GoalChanges,
    stamp: string,
    resetBuiltFor?: string,
): StagedOwnerRecord | null {
    const trackers = applyRecordChanges(current.goalTrackers, changes.trackers ?? {}, stamp, {
        canonicalize: (tracker) => canonicalizeTimestampFields(tracker, VALUE_TIMESTAMP_FIELDS.goalTracker),
        stampFor: (id) => goalRowStamp(
            stamp,
            current.goalTrackerUpdatedAt[id],
            current.lastSynced?.goalTrackers[id]?.updatedAt,
        ),
    });
    const goals = applyRecordChanges(current.goals, changes.goals ?? {}, stamp, {
        canonicalize: (goal) => canonicalizeTimestampFields(goal, VALUE_TIMESTAMP_FIELDS.goal),
        stampFor: (id) => goalRowStamp(
            stamp,
            current.goalUpdatedAt[id],
            current.lastSynced?.goals[id]?.updatedAt,
        ),
    });
    const checkIns = applyRecordChanges(current.goalCheckIns, changes.checkIns ?? {}, stamp, {
        canonicalize: (checkIn) => canonicalizeTimestampFields(checkIn, VALUE_TIMESTAMP_FIELDS.goalCheckIn),
        stampFor: (id) => goalRowStamp(
            stamp,
            current.goalCheckInUpdatedAt[id],
            current.lastSynced?.goalCheckIns[id]?.updatedAt,
        ),
    });

    for (const id of trackers.changed.keys()) {
        const tracker = trackers.values[id];
        if (!isGoalTracker(tracker)) throw new RangeError("Invalid goals payload");
        const previous = current.goalTrackers[id]?.lastBuiltPeriodStart;
        // Only an explicit Cadence change clears the build key (F-006).
        if (id === resetBuiltFor) continue;
        if (previous && (!tracker.lastBuiltPeriodStart || tracker.lastBuiltPeriodStart < previous)) {
            throw new RangeError("lastBuiltPeriodStart cannot move backwards");
        }
    }
    for (const id of goals.changed.keys()) {
        if (!isGoal(goals.values[id])) throw new RangeError("Invalid goals payload");
    }
    for (const id of checkIns.changed.keys()) {
        if (!isGoalCheckIn(checkIns.values[id])) throw new RangeError("Invalid goals payload");
    }

    if (
        trackers.changed.size === 0 && trackers.deleted.size === 0 &&
        goals.changed.size === 0 && goals.deleted.size === 0 &&
        checkIns.changed.size === 0 && checkIns.deleted.size === 0
    ) {
        return null;
    }

    const trackerStamps = stampAndTombstone(
        current.goalTrackerUpdatedAt,
        current.goalTrackerTombstones,
        trackers.changed,
        trackers.deleted,
        stamp,
    );
    const goalStamps = stampAndTombstone(
        current.goalUpdatedAt,
        current.goalTombstones,
        goals.changed,
        goals.deleted,
        stamp,
    );
    const checkInStamps = stampAndTombstone(
        current.goalCheckInUpdatedAt,
        current.goalCheckInTombstones,
        checkIns.changed,
        checkIns.deleted,
        stamp,
    );
    return {
        ...current,
        goalTrackers: trackers.values,
        goalTrackerUpdatedAt: trackerStamps.stamps,
        goalTrackerTombstones: trackerStamps.tombstones,
        goals: goals.values,
        goalUpdatedAt: goalStamps.stamps,
        goalTombstones: goalStamps.tombstones,
        goalCheckIns: checkIns.values,
        goalCheckInUpdatedAt: checkInStamps.stamps,
        goalCheckInTombstones: checkInStamps.tombstones,
    };
}


/**
 * Compares the before/after app state produced by a local command and stamps
 * every changed task ID and changed settings/timer singleton with `now`. Logs
 * are immutable entities unioned by client UUID, so they need no stamp; pending
 * detection compares them to the baseline directly. Removed tasks drop their
 * stamp because their tombstone owns the pending state.
 */
function stampStagedChanges(
    next: StagedOwnerRecord,
    before: AppStateData,
    after: AppStateData,
    now: Date,
): StagedOwnerRecord {
    const stamp = nowTimestamp(now);
    const taskUpdatedAt = { ...next.taskUpdatedAt };
    const taskIds = new Set<string>([...Object.keys(before.tasks), ...Object.keys(after.tasks)]);
    for (const id of taskIds) {
        const current = after.tasks[id];
        if (!current) {
            delete taskUpdatedAt[id];
            continue;
        }
        const previous = before.tasks[id];
        if (previous === undefined || !equal(previous, current)) {
            taskUpdatedAt[id] = stamp;
        }
    }
    const settingsUpdatedAt = equal(before.settings, after.settings) ? next.settingsUpdatedAt : stamp;
    const timerUpdatedAt = equal(timerSliceOf(before), timerSliceOf(after)) ? next.timerUpdatedAt : stamp;
    return { ...next, taskUpdatedAt, settingsUpdatedAt, timerUpdatedAt };
}

function omitTaskStamp(record: Record<string, string>, taskId: string): Record<string, string> {
    const copy = { ...record };
    delete copy[taskId];
    return copy;
}

/**
 * The first task whose row changed during a completion, or `null` when no task
 * was touched (break completions). `taskBefore` is `null` only when the task was
 * created by the completion itself, which the engine never does.
 */
function changedTaskOf(before: AppStateData, after: AppStateData): { before: Task | null; after: Task } | null {
    for (const task of Object.values(after.tasks)) {
        const previous = before.tasks[task.id];
        if (previous === undefined || !equal(previous, task)) {
            return { before: previous ?? null, after: task };
        }
    }
    return null;
}

/** Compare normalized timer shapes without mutating persisted journal/CAS data. */
function hasCompletedGeneration(record: StagedOwnerRecord, timer: ActiveTimer): boolean {
    const key = timerGenerationKey(timer);
    return record.pendingCompletions.some(entry => entry.generationKey === key || timerGenerationKey(entry.expectedTimer) === key);
}

/** Monotonic per-owner journal sequence so replay order is stable. */
function nextCompletionSequence(entries: PendingTimerCompletion[]): number {
    return entries.reduce((max, entry) => Math.max(max, entry.sequence), 0) + 1;
}

/**
 * True when the expected timer is the exact timer row the server last
 * acknowledged (`lastSynced`). A mismatch means the local generation has not
 * been installed server-side yet and needs the preparatory `persist_transition`
 * call before `complete_timer` can claim it.
 */
function sameAsLastSyncedTimer(record: StagedOwnerRecord, timer: ActiveTimer): boolean {
    const baselineTimer = record.lastSynced?.timerState?.value?.timer ?? null;
    return baselineTimer !== null && equal(baselineTimer, timer);
}

export interface StagedDataAccessOptions {
    now?: () => Date;
    createTaskId?: () => string;
    createLogId?: () => string;
}

/**
 * The `AcknowledgedEntity` and display type each `pendingRecordKeys` prefix
 * names. Upsert and tombstone keys of one record kind share a type so their
 * labels sort together. A `completion` key is a journaled, unconfirmed
 * finished Work period; its log row travels through the timer completion.
 */
const PENDING_KEY_TYPES: Record<string, { entity: AcknowledgedEntity; type: string }> = {
    task: { entity: "taskUpserts", type: "task" },
    taskTombstone: { entity: "taskTombstones", type: "task" },
    log: { entity: "logUpserts", type: "log" },
    logTombstone: { entity: "logTombstones", type: "log" },
    completion: { entity: "logUpserts", type: "completion" },
    settings: { entity: "settings", type: "settings" },
    timer: { entity: "timerState", type: "timer" },
    pm_project: { entity: "pmProjectUpserts", type: "pm_project" },
    pm_task: { entity: "pmTaskUpserts", type: "pm_task" },
    pmMeta: { entity: "pmMeta", type: "pmMeta" },
    habit: { entity: "habitUpserts", type: "habit" },
    habitTombstone: { entity: "habitTombstones", type: "habit" },
    habitCompletion: { entity: "habitCompletionUpserts", type: "habitCompletion" },
    habitCompletionTombstone: { entity: "habitCompletionTombstones", type: "habitCompletion" },
    todo: { entity: "todoUpserts", type: "todo" },
    todoTombstone: { entity: "todoTombstones", type: "todo" },
    todoCompletion: { entity: "todoCompletionUpserts", type: "todoCompletion" },
    todoCompletionTombstone: { entity: "todoCompletionTombstones", type: "todoCompletion" },
    goalTracker: { entity: "goalTrackerUpserts", type: "goalTracker" },
    goalTrackerTombstone: { entity: "goalTrackerTombstones", type: "goalTracker" },
    goal: { entity: "goalUpserts", type: "goal" },
    goalTombstone: { entity: "goalTombstones", type: "goal" },
    goalCheckIn: { entity: "goalCheckInUpserts", type: "goalCheckIn" },
    goalCheckInTombstone: { entity: "goalCheckInTombstones", type: "goalCheckIn" },
    petActivity: { entity: "petActivityUpserts", type: "petActivity" },
    petActivityTombstone: { entity: "petActivityTombstones", type: "petActivity" },
    petProfile: { entity: "petProfile", type: "petProfile" },
    petProfileTombstone: { entity: "petProfileTombstone", type: "petProfile" },
    petSchedule: { entity: "petScheduleUpserts", type: "petSchedule" },
    petScheduleTombstone: { entity: "petScheduleTombstones", type: "petSchedule" },
    petNap: { entity: "petNapUpserts", type: "petNap" },
    petNapTombstone: { entity: "petNapTombstones", type: "petNap" },
    energy: { entity: "energyUpserts", type: "energy" },
    petWeight: { entity: "petWeightUpserts", type: "petWeight" },
    petWeightTombstone: { entity: "petWeightTombstones", type: "petWeight" },
    petTrainingSkill: { entity: "petTrainingSkillUpserts", type: "petTrainingSkill" },
    petTrainingSkillTombstone: { entity: "petTrainingSkillTombstones", type: "petTrainingSkill" },
    petFixation: { entity: "petFixationUpserts", type: "petFixation" },
    petFixationTombstone: { entity: "petFixationTombstones", type: "petFixation" },
    petNotableEvent: { entity: "petNotableEventUpserts", type: "petNotableEvent" },
    petNotableEventTombstone: { entity: "petNotableEventTombstones", type: "petNotableEvent" },
    fullWipe: { entity: "fullWipe", type: "fullWipe" },
};

/**
 * The Pending items grouping order: one rank per record type, following the
 * push plan's record order with the singleton rows last.
 */
const PENDING_TYPE_ORDER: readonly string[] = [
    "task", "log", "completion",
    "habit", "habitCompletion", "todo", "todoCompletion",
    "goalTracker", "goal", "goalCheckIn",
    "petActivity", "petProfile", "petSchedule", "petNap", "energy",
    "petWeight", "petTrainingSkill", "petFixation", "petNotableEvent",
    "pm_project", "pm_task", "settings", "timer", "pmMeta", "fullWipe",
];

/** One record type's place in the Pending items list. Unknown types sort last. */
function pendingTypeRank(type: string): number {
    const index = PENDING_TYPE_ORDER.indexOf(type);
    return index === -1 ? PENDING_TYPE_ORDER.length : index;
}

/**
 * The staging record as the label resolver should see it. A journaled
 * completion carries the only copy of its Work period log when `state.logs` has
 * not caught up, so the resolver still finds the row (and its `task_id`).
 */
function withJournalLog(
    record: StagedOwnerRecord,
    completion: PendingTimerCompletion | undefined,
): StagedOwnerRecord {
    if (completion === undefined) return record;
    if (record.state.logs.some((log) => log.id === completion.log.id)) return record;
    return { ...record, state: { ...record.state, logs: [...record.state.logs, completion.log] } };
}

/**
 * Local-only `DataAccess` implementation backed by the per-owner staging store.
 * Every command reads the latest persisted record, runs the pure engine command,
 * stamps changed rows, persists once, and returns cloned results. No command
 * touches the network; `sync` is the only method that calls the injected
 * `SyncExecutor`.
 */
export class StagedDataAccess implements DataAccess {
    private readonly ownerId: string;
    private readonly store: LocalStagingStore;
    private readonly syncExecutor: SyncExecutor;
    private readonly now: () => Date;
    private readonly createTaskId: () => string;
    private readonly createLogId: () => string;

    constructor(
        ownerId: string,
        store: LocalStagingStore,
        syncExecutor: SyncExecutor,
        options: StagedDataAccessOptions = {},
    ) {
        this.ownerId = ownerId;
        this.store = store;
        this.syncExecutor = syncExecutor;
        this.now = options.now ?? (() => new Date());
        this.createTaskId = options.createTaskId ?? randomId;
        this.createLogId = options.createLogId ?? randomId;
    }

    /**
     * Loads the latest record, runs the engine command, stamps changed rows,
     * persists once, and returns cloned results. Engine and storage errors
     * reject the command and leave the persisted record unchanged.
     */
    private async transition<T>(
        command: (state: AppStateData) => EngineResult<T>,
        extra?: (next: StagedOwnerRecord) => StagedOwnerRecord,
    ): Promise<EngineResult<T>> {
        let value!: T;
        const persisted = await this.store.update(this.ownerId, (current) => {
            const before = cloneAppState(current.state);
            const result = command(before);
            canonicalizeStateTimestamps(result.state);
            canonicalizeEngineValue(result.value);
            value = result.value;
            let next: StagedOwnerRecord = {
                ...current,
                state: result.state,
            };
            const now = this.now();
            next = stampStagedChanges(next, before, result.state, now);
            if (before.timer?.kind === "Work" && !result.state.timer &&
                result.state.current_cycle_pomodoros > before.current_cycle_pomodoros) {
                // The engine's expired switch/finalize branches completed this
                // generation. Journal the *completion* slice, before the later
                // selection/archive edit, exactly as completeTimer does. The
                // latter edits remain ordinary staged work after CAS resolves.
                const log = result.state.logs.find(log => !before.logs.some(old => old.id === log.id));
                if (!log) throw new EngineError("Timer completion must produce exactly one journaled log");
                const completion = engineCompleteTimer(before, new Date(log.finished_at), log.id);
                canonicalizeStateTimestamps(completion.state);
                const changed = changedTaskOf(before, completion.state);
                const entry: PendingTimerCompletion = {
                    generationKey: timerGenerationKey(before.timer),
                    sequence: nextCompletionSequence(current.pendingCompletions),
                    expectedTimer: clone(before.timer),
                    expectedTimerState: timerSliceOf(before),
                    resultTimerState: timerSliceOf(completion.state),
                    taskBefore: changed ? clone(changed.before) : null,
                    taskAfter: changed ? clone(changed.after) : null,
                    log: clone(log),
                    localOnlyGeneration: !sameAsLastSyncedTimer(current, before.timer),
                    completedAt: log.finished_at,
                };
                next = { ...next, timerCompleted: true, pendingCompletions: [...current.pendingCompletions, entry] };
            }
            if (extra) next = extra(next);
            return next;
        });
        return Promise.resolve({ state: cloneAppState(persisted.state), value: clone(value) });
    }

    /**
     * Plans a batch against the latest stored record and persists it in one
     * write. An empty batch (nothing created, patched or deleted after
     * filtering) performs no write and no notification.
     */
    private async applyPlanned(
        plan: (current: StagedOwnerRecord, stamp: string) => StagedOwnerRecord | null,
    ): Promise<void> {
        const stamp = nowTimestamp(this.now());
        if (plan(this.store.read(this.ownerId), stamp) === null) return;
        await this.store.update(this.ownerId, (current) => plan(current, stamp) ?? current);
    }

    async fetchState(): Promise<FetchStateResult> {
        let record = this.store.read(this.ownerId);

        // Run get_state maintenance locally and stage any maintenance changes.
        if (getState(record.state).value) {
            record = await this.store.update(this.ownerId, (current) => {
                const maintained = getState(current.state);
                if (!maintained.value) return current;
                return stampStagedChanges(
                    { ...current, state: maintained.state },
                    current.state,
                    maintained.state,
                    this.now(),
                );
            });
        }

        const timer = record.state.timer;
        if (timer && !timer.paused && new Date(timer.ends_at).getTime() <= this.now().getTime()) {
            // A completed generation may be restored by a stale sync snapshot.
            // Its guard or journal proves that replaying the engine would count
            // the same pomodoro twice. Clear only that stale timer, under the
            // store lock, so the caller can advance to the next timer.
            if (record.timerCompleted || hasCompletedGeneration(record, timer)) {
                let repaired = false;
                record = await this.store.update(this.ownerId, (current) => {
                    const currentTimer = current.state.timer;
                    if (!currentTimer || !equal(currentTimer, timer) ||
                        (!current.timerCompleted && !hasCompletedGeneration(current, currentTimer))) return current;
                    repaired = true;
                    const state = { ...current.state, timer: null };
                    return stampStagedChanges({ ...current, state, timerCompleted: true }, current.state, state, this.now());
                });
                return {
                    state: cloneAppState(record.state),
                    value: cloneAppState(record.state),
                    reconciledTimer: repaired ? { kind: timer.kind, taskId: timer.task_id, applied: false } : null,
                };
            }
            const completion = await this.completeTimer(timer);
            return {
                state: cloneAppState(completion.state),
                value: cloneAppState(completion.state),
                reconciledTimer: { kind: timer.kind, taskId: timer.task_id, applied: completion.applied },
            };
        }
        return { state: cloneAppState(record.state), value: cloneAppState(record.state), reconciledTimer: null };
    }

    async createTask(name: string, targetPomodoros: number, id?: string) {
        return this.transition((state) => {
            // A caller-supplied id makes creation idempotent: an existing
            // timer Task with that id (Archived included) is returned unchanged.
            const existing = id === undefined ? undefined : state.tasks[id];
            if (existing) return { state, value: { ...existing } };
            return createTask(state, name, targetPomodoros, this.now(), id ?? this.createTaskId());
        });
    }

    async setActiveTask(taskId: string) {
        return this.transition((state) =>
            setActiveTask(state, taskId, this.now(), this.createLogId()));
    }

    async startWorkTimer() {
        return this.transition(
            (state) => startWorkTimer(state, this.now()),
            (next) => ({ ...next, timerCompleted: false }),
        );
    }

    async startBreakTimer() {
        return this.transition(
            (state) => startBreakTimer(state, this.now()),
            (next) => ({ ...next, timerCompleted: false }),
        );
    }

    async completeTimer(expectedTimer?: ActiveTimer): Promise<CompleteTimerResult> {
        let record = this.store.read(this.ownerId);
        const captured = record.state.timer ? clone(record.state.timer) : null;
        if (expectedTimer && !equal(expectedTimer, captured)) {
            return { state: cloneAppState(record.state), value: cloneAppState(record.state), applied: false };
        }
        if (record.timerCompleted) {
            return { state: cloneAppState(record.state), value: cloneAppState(record.state), applied: false };
        }
        if (captured && hasCompletedGeneration(record, captured)) {
            return { state: cloneAppState(record.state), value: cloneAppState(record.state), applied: false };
        }

        let applied = false;
        const persisted = await this.store.update(this.ownerId, (current) => {
            // Re-verify against the latest stored revision so a concurrent
            // winner (or an already-journaled generation) is never double-applied.
            const latestTimer = current.state.timer ? clone(current.state.timer) : null;
            if (expectedTimer && !equal(expectedTimer, latestTimer)) return current;
            if (current.timerCompleted) return current;
            if (
                latestTimer &&
                hasCompletedGeneration(current, latestTimer)
            ) {
                return current;
            }

            // Run the engine once and capture the exact before/after task and
            // timer slices plus the one generated log for CAS replay later.
            const now = this.now();
            const before = cloneAppState(current.state);
            const result = engineCompleteTimer(before, now, this.createLogId());
            canonicalizeStateTimestamps(result.state);
            const changed = changedTaskOf(before, result.state);
            const newLog = result.state.logs.find((log) => !before.logs.some((existing) => existing.id === log.id));
            if (!newLog) throw new EngineError("Timer completion must produce exactly one journaled log");

            const entry: PendingTimerCompletion = {
                generationKey: timerGenerationKey(latestTimer!),
                sequence: nextCompletionSequence(current.pendingCompletions),
                expectedTimer: clone(latestTimer!),
                expectedTimerState: timerSliceOf(before),
                resultTimerState: timerSliceOf(result.state),
                taskBefore: changed ? clone(changed.before) : null,
                taskAfter: changed ? clone(changed.after) : null,
                log: clone(newLog),
                localOnlyGeneration: !sameAsLastSyncedTimer(current, latestTimer!),
                completedAt: nowTimestamp(now),
            };
            applied = true;

            let next: StagedOwnerRecord = {
                ...current,
                state: result.state,
                timerCompleted: true,
            };
            next = stampStagedChanges(next, current.state, result.state, now);
            next = { ...next, pendingCompletions: [...next.pendingCompletions, entry] };
            return next;
        });

        return {
            state: cloneAppState(persisted.state),
            value: cloneAppState(persisted.state),
            applied,
        };
    }

    async stopWorkTimer() {
        return this.transition((state) =>
            stopWorkTimer(state, this.now(), this.createLogId()));
    }

    async pauseTimer() {
        return this.transition((state) => pauseTimer(state, this.now()));
    }

    async resumeTimer() {
        return this.transition((state) => resumeTimer(state, this.now()));
    }

    async skipBreak() {
        return this.transition((state) => skipBreak(state, this.now(), this.createLogId()));
    }

    async updateSettings(settings: Settings) {
        return this.transition((state) => updateSettings(state, settings));
    }

    async finalizeTask(taskId: string) {
        return this.transition((state) => finalizeTask(state, taskId, this.now(), this.createLogId()));
    }

    async completeTaskKeepingWindow(taskId: string) {
        return this.transition((state) => completeTaskKeepingWindow(state, taskId, this.now()));
    }

    async finalizeDeferredTask(taskId: string) {
        return this.transition((state) => finalizeDeferredTask(state, taskId, this.now(), this.createLogId()));
    }

    async archiveTask(taskId: string) {
        return this.transition((state) => archiveTask(state, taskId));
    }

    async archiveDeferredTask(taskId: string) {
        return this.transition((state) => archiveDeferredTask(state, taskId));
    }

    async setTaskTarget(taskId: string, target: number) {
        return this.transition((state) => setTaskTarget(state, taskId, target));
    }

    async deleteTask(taskId: string): Promise<EngineResult<void>> {
        const now = this.now();
        return this.transition(
            (state) => deleteTask(state, taskId),
            (next) => ({
                ...next,
                taskUpdatedAt: omitTaskStamp(next.taskUpdatedAt, taskId),
                taskTombstones: { ...next.taskTombstones, [taskId]: { id: taskId, deletedAt: nowTimestamp(now) } },
            }),
        );
    }

    async deletePomodoroLog(logId: string): Promise<EngineResult<void>> {
        const now = this.now();
        return this.transition(
            (state) => {
                const next = cloneAppState(state);
                const index = next.logs.findIndex((log) => log.id === logId);
                if (index === -1) throw new EngineError("Log not found");
                next.logs.splice(index, 1);
                return { state: next, value: undefined };
            },
            (next) => ({
                ...next,
                logTombstones: { ...next.logTombstones, [logId]: { id: logId, deletedAt: nowTimestamp(now) } },
            }),
        );
    }

    async resetAppState(): Promise<EngineResult<AppStateData>> {
        const now = this.now();
        return this.transition(
            (state) => resetAppState(state),
            (next) => ({
                ...next,
                taskUpdatedAt: {},
                settingsUpdatedAt: null,
                timerUpdatedAt: null,
                taskTombstones: {},
                logTombstones: {},
                pendingCompletions: [],
                fullWipe: { createdAt: nowTimestamp(now) },
                timerCompleted: false,
            }),
        );
    }

    private duplicateState(record: StagedOwnerRecord) {
        return {
            tasks: record.state.tasks, pmTasks: record.pmTasks, projects: record.pmProjects,
            logs: record.state.logs, todos: record.todos, resumeNotes: getResumeNotes().notes,
        };
    }

    async loadDuplicateGroups() {
        return findDuplicateGroups(this.duplicateState(this.store.read(this.ownerId)));
    }

    async resolveTaskDuplicate(groupKey: string, keeperId: string): Promise<void> {
        let note: ResumeNote | undefined;
        await this.store.update(this.ownerId, current => {
            const state = this.duplicateState(current);
            const next = resolveDuplicateGroup(state, groupKey, keeperId);
            if (!state.resumeNotes[keeperId]) note = next.resumeNotes[keeperId];
            return stagePM(current, { ...pmDocument(current)!, tasks: next.pmTasks }, this.now());
        });
        // Surface-local notes live outside staging. Only copy after the board write succeeds.
        if (note && !saveResumeNote(keeperId, note).ok) {
            throw new Error("The other Tasks were archived, but the Resume note could not be copied.");
        }
    }

    async savePMState(state: SyncedPMState): Promise<void> {
        await this.store.update(this.ownerId, current => stagePM(current, clone(state), this.now()));
    }

    async loadPMState(): Promise<SyncedPMState | null> {
        return clone(pmDocument(this.store.read(this.ownerId)));
    }

    async loadHabits(): Promise<{ habits: Habit[]; completions: HabitCompletion[] }> {
        const record = this.store.read(this.ownerId);
        return {
            habits: Object.values(record.habits).map((habit) => clone(habit)),
            completions: Object.values(record.habitCompletions).map((completion) => clone(completion)),
        };
    }

    /** Applies one habit/completion batch against the latest stored record. */
    async applyHabitChanges(changes: HabitChanges): Promise<void> {
        await this.applyPlanned((current, stamp) => planHabitChanges(current, changes, stamp));
    }

    async sync(options: SyncOptions): Promise<SyncResult> {
        return this.syncExecutor.sync(options);
    }

    /** Resolves the last sync's unsent records against the current staging record. */
    describeUnsynced(records: UnsyncedRecord[]): UnsyncedItem[] {
        const record = this.store.read(this.ownerId);
        return records.map((item) => describeUnsynced(record, item));
    }

    async loadTodos(): Promise<{ todos: Todo[]; completions: TodoCompletion[] }> {
        const record = this.store.read(this.ownerId);
        return {
            todos: Object.values(record.todos).map((todo) => clone(todo)),
            completions: Object.values(record.todoCompletions).map((completion) => clone(completion)),
        };
    }

    /** Applies one to-do/completion batch against the latest stored record. */
    async applyTodoChanges(changes: TodoChanges): Promise<void> {
        await this.applyPlanned((current, stamp) => planTodoChanges(current, changes, stamp));
    }

    async loadPetActivityRecords(): Promise<PetActivityRecord[]> {
        const record = this.store.read(this.ownerId);
        return Object.values(record.petActivityRecords).map((entry) => clone(entry));
    }

    /** Applies one pet activity batch against the latest stored record. */
    async applyPetActivityChanges(changes: RecordChanges<PetActivityRecord>): Promise<void> {
        await this.applyPlanned((current, stamp) => planPetActivityChanges(current, changes, stamp));
    }

    /** Applies one pet collection batch against the latest stored record. */
    async applyPetCollectionChanges<K extends PetCollectionKind>(
        kind: K,
        changes: RecordChanges<PetCollectionRecords[K]>,
    ): Promise<void> {
        await this.applyPlanned((current, stamp) =>
            planPetCollectionChanges(current, kind, changes as RecordChanges<PetCollectionRecord>, stamp));
    }

    /**
     * Replaces the locally staged pet profile in one store write. The input is
     * the full desired value: an equal profile keeps its existing LWW stamp, a
     * changed profile receives a fresh one, and `null` records an LWW deletion
     * tombstone. Pure local persistence; never touches the network.
     */
    async savePetProfile(profile: PetProfile | null): Promise<void> {
        const stamp = nowTimestamp(this.now());
        await this.store.update(this.ownerId, (current) => {
            const petProfile = profile
                ? canonicalizeTimestampFields(clone(profile), VALUE_TIMESTAMP_FIELDS.petProfile)
                : null;
            if (equal(current.petProfile, petProfile)) return current;
            if (petProfile) {
                return {
                    ...current,
                    petProfile,
                    petProfileUpdatedAt: stamp,
                    petProfileTombstone: null,
                };
            }
            return {
                ...current,
                petProfile: null,
                petProfileUpdatedAt: null,
                petProfileTombstone: current.petProfile
                    ? { id: current.petProfile.id, deletedAt: stamp }
                    : current.petProfileTombstone,
            };
        });
    }

    async loadPetProfile(): Promise<PetProfile | null> {
        const record = this.store.read(this.ownerId);
        return record.petProfile ? clone(record.petProfile) : null;
    }

    async loadGoals(): Promise<{ trackers: GoalTracker[]; goals: Goal[]; checkIns: GoalCheckIn[] }> {
        const record = this.store.read(this.ownerId);
        return clone({ trackers: Object.values(record.goalTrackers), goals: Object.values(record.goals), checkIns: Object.values(record.goalCheckIns) });
    }

    /** Applies one tracker/goal/check-in batch against the latest stored record. */
    async applyGoalChanges(changes: GoalChanges): Promise<void> {
        await this.applyPlanned((current, stamp) => planGoalChanges(current, changes, stamp));
    }

    /**
     * Stages one reviewed Cadence change in a single write. A tracker the
     * server already holds is marked so Sync sends the change as one
     * operation against the reviewed Check-ins (F-006).
     */
    async applyGoalCadenceEdit(edit: GoalCadenceEdit): Promise<void> {
        await this.applyPlanned((current, stamp) => {
            const changes = cadenceEditChanges(edit, current.goalTrackers, current.goals, current.goalCheckIns);
            const planned = planGoalChanges(current, changes, stamp, edit.trackerId);
            if (planned === null) return null;
            const reviews = { ...(planned.goalCadenceReviews ?? {}) };
            delete reviews[edit.trackerId];
            const edits = { ...(planned.goalCadenceEdits ?? {}) };
            if (planned.lastSynced?.goalTrackers[edit.trackerId]) {
                edits[edit.trackerId] = { trackerId: edit.trackerId, editedAt: stamp };
            }
            return { ...planned, goalCadenceEdits: edits, goalCadenceReviews: reviews };
        });
    }

    async loadGoalCadenceReviews(): Promise<GoalCadenceReview[]> {
        return clone(Object.values(this.store.read(this.ownerId).goalCadenceReviews ?? {}));
    }

    async dismissGoalCadenceReview(trackerId: string): Promise<void> {
        if (!this.store.read(this.ownerId).goalCadenceReviews?.[trackerId]) return;
        await this.store.update(this.ownerId, (current) => {
            if (!current.goalCadenceReviews?.[trackerId]) return current;
            const reviews = { ...current.goalCadenceReviews };
            delete reviews[trackerId];
            return { ...current, goalCadenceReviews: reviews };
        });
    }

    async loadPetScheduleItems(): Promise<PetScheduleItem[]> {
        const record = this.store.read(this.ownerId);
        return Object.values(record.petScheduleItems).map((entry) => clone(entry));
    }

    async savePetReminderMarks(marks: PetReminderMark[]): Promise<void> {
        const additions = Object.fromEntries(marks.map((mark) => [mark.id, clone(mark)]));
        await this.store.update(this.ownerId, (current) => ({
            ...current,
            petReminderMarks: { ...current.petReminderMarks, ...additions },
        }));
    }

    async loadPetReminderMarks(): Promise<PetReminderMark[]> {
        const record = this.store.read(this.ownerId);
        return Object.values(record.petReminderMarks).map((mark) => clone(mark));
    }

    async loadPetNapRecords(): Promise<PetNapRecord[]> {
        const record = this.store.read(this.ownerId);
        return Object.values(record.petNapRecords).map((entry) => clone(entry));
    }

    async loadEnergyEntries(): Promise<EnergyEntry[]> {
        return clone(Object.values(this.store.read(this.ownerId).energyEntries));
    }

    async createEnergyEntry(entry: EnergyEntry): Promise<boolean> {
        if (this.store.read(this.ownerId).energyEntries[entry.work_window_id]) return false;
        const value = canonicalizeTimestampFields(clone(entry), VALUE_TIMESTAMP_FIELDS.energyEntry);
        let inserted = false;
        await this.store.update(this.ownerId, current => {
            if (current.energyEntries[entry.work_window_id]) return current;
            inserted = true;
            return { ...current, energyEntries: { ...current.energyEntries, [entry.work_window_id]: value },
                energyUpdatedAt: { ...current.energyUpdatedAt, [entry.work_window_id]: value.updated_at } };
        });
        return inserted;
    }

    async setEnergyRating(workWindowId: string, patch: EnergyRatingPatch, updatedAt: string): Promise<boolean> {
        if (Object.keys(patch).length === 0) return false;
        if (!this.store.read(this.ownerId).energyEntries[workWindowId]) return false;
        const stamp = tryCanonicalTimestamp(updatedAt);
        let written = false;
        await this.store.update(this.ownerId, current => {
            const entry = current.energyEntries[workWindowId];
            if (!entry) return current;
            written = true;
            return { ...current, energyEntries: { ...current.energyEntries,
                [workWindowId]: applyEnergyRating(entry, clone(patch), stamp) },
                energyUpdatedAt: { ...current.energyUpdatedAt, [workWindowId]: stamp } };
        });
        return written;
    }

    async loadPetWeightEntries(): Promise<PetWeightEntry[]> {
        const record = this.store.read(this.ownerId);
        return Object.values(record.petWeightEntries).map((entry) => clone(entry));
    }

    async loadPetTrainingSkills(): Promise<PetTrainingSkill[]> {
        const record = this.store.read(this.ownerId);
        return Object.values(record.petTrainingSkills).map((skill) => clone(skill));
    }

    async loadPetFixations(): Promise<PetFixation[]> {
        const record = this.store.read(this.ownerId);
        return Object.values(record.petFixations).map((fixation) => clone(fixation));
    }

    async loadPetNotableEvents(): Promise<PetNotableEvent[]> {
        const record = this.store.read(this.ownerId);
        return Object.values(record.petNotableEvents).map((event) => clone(event));
    }

    async discardPendingChanges(): Promise<void> {
        await this.store.discardPendingChanges(this.ownerId);
    }

    /** One read of the account's marker through the sync transport; no local write. */
    async fetchAccountLastChangedAt(): Promise<string | null> {
        return (await this.syncExecutor.fetchAccountLastChangedAt?.()) ?? null;
    }

    lastPulledAt(): string | null {
        return this.store.read(this.ownerId).lastPulledAt;
    }

    supersededChanges(): SupersededChange[] {
        return Object.values(this.store.read(this.ownerId).supersededChanges)
            .sort((a, b) => compareTimestamps(b.supersededAt, a.supersededAt) || a.key.localeCompare(b.key))
            .map((entry) => clone(entry));
    }

    /**
     * Resolves one superseded journal entry. Taking the account's side is sync
     * bookkeeping and must not arm auto-sync; keeping the local side is a local
     * edit and uses the ordinary origin so its next sync sends it.
     */
    async resolveSupersededChange(key: string, resolution: SupersededResolution): Promise<void> {
        const origin = resolution === "use-account" ? "sync" : "local";
        await this.store.update(
            this.ownerId,
            (current) => resolveSupersededChange(current, key, resolution),
            { origin },
        );
    }

    pendingCount(): number {
        return this.store.pendingCount(this.ownerId);
    }

    pendingKeys(): ReadonlySet<string> {
        return this.store.pendingKeys(this.ownerId);
    }

    /**
     * One display label per key `pendingRecordKeys` reports, grouped by record
     * type then sorted by label. Empty before the first sync, when the pending
     * rule has no baseline.
     */
    pendingItems(): string[] {
        const record = this.store.read(this.ownerId);
        const completions = new Map(
            record.pendingCompletions.map((entry) => [
                `completion:${entry.generationKey}:${entry.sequence}`,
                entry,
            ]),
        );
        const items = [...pendingRecordKeys(record)].map((key) => {
            const separator = key.indexOf(":");
            const prefix = separator === -1 ? key : key.slice(0, separator);
            const id = separator === -1 ? "" : key.slice(separator + 1);
            const kind = PENDING_KEY_TYPES[prefix];
            if (kind === undefined) {
                // Every plan key has a type; a future key still keeps its slot
                // in the count instead of disappearing from the list.
                return { rank: pendingTypeRank(prefix), label: "Pending item" };
            }
            const completion = prefix === "completion" ? completions.get(key) : undefined;
            return {
                rank: pendingTypeRank(kind.type),
                label: describeUnsynced(
                    // A journaled completion owns the only copy of its log when
                    // the staged log list has not caught up. Naming it from the
                    // journal entry keeps the task name off the unnamed fallback.
                    withJournalLog(record, completion),
                    { entity: prefix === "pm_project" && record.pmProjectTombstones[id] ? "pmProjectTombstones"
                        : prefix === "pm_task" && record.pmTaskTombstones[id] ? "pmTaskTombstones" : kind.entity, id: completion?.log.id ?? id, reason: "" },
                    { unconfirmedCompletion: completion !== undefined },
                ).label,
            };
        });
        return items
            .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label))
            .map((item) => item.label);
    }

    hasUnsyncedWork(): boolean {
        return this.store.hasUnsyncedWork(this.ownerId);
    }

    isInitialized(): boolean {
        return this.store.read(this.ownerId).initialized;
    }

    reloadFromStorage(): void {
        this.store.replaceFromExternal(this.ownerId);
    }

    subscribe(listener: (event: StoreChangeEvent) => void): () => void {
        return this.store.subscribe(this.ownerId, listener);
    }
}

function randomId(): string {
    try {
        const candidate = globalThis.crypto?.randomUUID;
        if (candidate) return candidate.call(globalThis.crypto);
    } catch {
        // Test/jsdom environments may not expose randomUUID.
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === "x" ? r : (r & 0x3) | 0x8;
        return v.toString(16);
    });
}
