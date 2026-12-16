import { isEnergyRating } from "../../energy";
import { deepValuesEqual } from "./serialization";
import type { EnergyEntry } from "../../../state/types";
import { isGoalTracker, isGoal, isGoalCheckIn } from "../../goals/factories";
import type { GoalTracker, Goal, GoalCheckIn } from "../../../state/types";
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
    PomodoroLogEntry,
    Settings,
    Task,
} from "../../../state/types";
import type { GoalCadenceReview, SyncedPMState } from "../DataAccess";
import { isGoalCadenceReview } from "../goalCadenceEdits";
import { isValidRule } from "../../todos";
import type { Todo, TodoCompletion, TodoRule } from "../../todos";
import { isCompleteSettings, parsePersistedSettings } from "../../settings";
import {
    canonicalTimestamp,
    canonicalizeTimestampFields,
    compareTimestamps,
    strictlyAfter,
    tryCanonicalTimestamp,
    VALUE_TIMESTAMP_FIELDS,
} from "../sync/timestamps";

/**
 * The versioned, serializable schema persisted for each owner under
 * `worktime:staging:v1:<ownerId>` (the key prefix is intentionally stable
 * across schema versions; only the embedded `schemaVersion` advances). These
 * shapes are the localStorage boundary and intentionally stay separate from
 * in-memory React/UI state. Database transport metadata is excluded except for
 * the client-supplied log ID that is already part of `PomodoroLogEntry`.
 */

/** The timer-related fields persisted together as the `timer_state` row. */
export interface TimerStateSlice {
    active_task: string | null;
    current_cycle_pomodoros: number;
    timer: ActiveTimer | null;
}

/** A singleton JSONB row value plus its `updated_at` timestamp. */
export interface VersionedValue<T> {
    value: T | null;
    updatedAt: string | null;
}

export interface PMRecords {
    pmProjects: SyncedPMState["projects"];
    pmTasks: SyncedPMState["tasks"];
    pmMeta: SyncedPMState["meta"] | null;
    pmMetaUpdatedAt: string | null;
    pmProjectUpdatedAt: Record<string, string>;
    pmTaskUpdatedAt: Record<string, string>;
    pmProjectTombstones: Record<string, { id: string; deletedAt: string }>;
    pmTaskTombstones: Record<string, { id: string; deletedAt: string }>;
}

export function emptyPMRecords(): PMRecords {
    return {
        pmProjects: {}, pmProjectUpdatedAt: {}, pmProjectTombstones: {},
        pmTasks: {}, pmTaskUpdatedAt: {}, pmTaskTombstones: {},
        pmMeta: null, pmMetaUpdatedAt: null,
    };
}

/**
 * The last successfully pulled/acknowledged remote snapshot. Acts as the
 * three-way merge baseline. Absent singleton rows are `{ value: null,
 * updatedAt: null }` so "never existed on the server" stays distinct from
 * default application values.
 */
export interface SyncSnapshot extends PMRecords {
    energyEntries: Record<string, { value: EnergyEntry; updatedAt: string }>;
    goalTrackers: Record<string, { value: GoalTracker; updatedAt: string }>;
    goalTrackerUpdatedAt: Record<string, string>;
    goalTrackerTombstones: Record<string, { id: string; deletedAt: string }>;
    goals: Record<string, { value: Goal; updatedAt: string }>;
    goalUpdatedAt: Record<string, string>;
    goalTombstones: Record<string, { id: string; deletedAt: string }>;
    goalCheckIns: Record<string, { value: GoalCheckIn; updatedAt: string }>;
    goalCheckInUpdatedAt: Record<string, string>;
    goalCheckInTombstones: Record<string, { id: string; deletedAt: string }>;
    tasks: Record<string, { value: Task; updatedAt: string }>;
    logs: Record<string, PomodoroLogEntry>;
    habits: Record<string, { value: Habit; updatedAt: string }>;
    habitCompletions: Record<string, HabitCompletion>;
    todos: Record<string, { value: Todo; updatedAt: string }>;
    todoCompletions: Record<string, TodoCompletion>;
    settings: VersionedValue<Settings>;
    timerState: VersionedValue<TimerStateSlice> & { completed: boolean };
    petActivityRecords: Record<string, { value: PetActivityRecord; updatedAt: string }>;
    petProfile: VersionedValue<PetProfile>;
    petScheduleItems: Record<string, { value: PetScheduleItem; updatedAt: string }>;
    petNapRecords: Record<string, { value: PetNapRecord; updatedAt: string }>;
    petWeightEntries: Record<string, { value: PetWeightEntry; updatedAt: string }>;
    petTrainingSkills: Record<string, { value: PetTrainingSkill; updatedAt: string }>;
    petFixations: Record<string, { value: PetFixation; updatedAt: string }>;
    petNotableEvents: Record<string, { value: PetNotableEvent; updatedAt: string }>;
}

/**
 * One locally-completed timer generation awaiting CAS replay through
 * `complete_timer`. Recorded at local completion time so the exact expected
 * timer, the generated log, and the before/after task state can be replayed or
 * rolled back during sync without losing later unrelated local edits.
 */
export interface PendingTimerCompletion {
    generationKey: string;
    sequence: number;
    expectedTimer: ActiveTimer;
    expectedTimerState: TimerStateSlice;
    resultTimerState: TimerStateSlice;
    taskBefore: Task | null;
    taskAfter: Task | null;
    log: PomodoroLogEntry;
    localOnlyGeneration: boolean;
    completedAt: string;
}

/**
 * A tombstoned habit completion. `habitId` records deletion provenance: it is
 * set only when the completion was removed as part of a habit hard-delete
 * cascade, so a merge that revives the parent habit can also suppress the
 * completion tombstone instead of silently erasing the history. Individual
 * unchecks of a surviving habit carry no provenance and stay unconditional.
 */
export interface HabitCompletionTombstone {
    id: string;
    deletedAt: string;
    habitId?: string;
}

export interface TodoCompletionTombstone {
    id: string;
    deletedAt: string;
    todoId?: string;
}

/**
 * Marks a Goal tracker whose staged Cadence change must reach the server as one
 * operation (F-006). Sync derives the operation from the tracker, its Goals'
 * Check-ins and their Last-synced copies when it runs.
 */
export interface GoalCadenceEditMarker {
    trackerId: string;
    editedAt: string;
}

/**
 * One side of a superseded record: its live value, or its deletion. A deletion
 * the account holds without a time (the row is simply gone) has `deletedAt: null`.
 */
export type SupersededSide =
    | { kind: "value"; value: unknown }
    | { kind: "deleted"; deletedAt: string | null };

/**
 * A **Staged change** that lost to a newer account value during a merge. One
 * entry per record key (`"task:<id>"`, `"pm_task:<id>"`, `"settings"`, ...);
 * the latest loss wins. Kept only on this **Surface**: never synced, never part
 * of the push and never counted as a Pending item.
 */
export interface SupersededChange {
    key: string;
    entity: string;
    /** The record id, or null for a singleton such as settings. */
    id: string | null;
    localValue: SupersededSide;
    accountValue: SupersededSide;
    supersededAt: string;
}

/** The per-owner localStorage record for the staging store. */
export interface StagedOwnerRecord extends PMRecords {
    /**
     * When this **Surface** last finished a successful sync (after its push),
     * or null before the first one. Compared with the account's last change to
     * decide whether the Surface is **Behind**. Never synced and never a
     * Staged change.
     */
    lastPulledAt: string | null;
    /** Staged changes the account had already superseded, keyed by record key. */
    supersededChanges: Record<string, SupersededChange>;
    /** Staged Cadence changes, keyed by tracker id. Missing means none. */
    goalCadenceEdits?: Record<string, GoalCadenceEditMarker>;
    /** Cadence changes Sync sent back for review, keyed by tracker id. Missing means none. */
    goalCadenceReviews?: Record<string, GoalCadenceReview>;
    energyEntries: Record<string, EnergyEntry>;
    energyUpdatedAt: Record<string, string>;
    goalTrackers: Record<string, GoalTracker>;
    goalTrackerUpdatedAt: Record<string, string>;
    goalTrackerTombstones: Record<string, { id: string; deletedAt: string }>;
    goals: Record<string, Goal>;
    goalUpdatedAt: Record<string, string>;
    goalTombstones: Record<string, { id: string; deletedAt: string }>;
    goalCheckIns: Record<string, GoalCheckIn>;
    goalCheckInUpdatedAt: Record<string, string>;
    goalCheckInTombstones: Record<string, { id: string; deletedAt: string }>;
    schemaVersion: typeof STAGING_SCHEMA_VERSION;
    ownerId: string;
    revision: number;
    /** True only after at least one successful remote pull. Never pushes while false. */
    initialized: boolean;
    state: AppStateData;
    /** `updated_at` stamps per locally-changed task, keyed by task id. */
    taskUpdatedAt: Record<string, string>;
    settingsUpdatedAt: string | null;
    timerUpdatedAt: string | null;
    /** Local completion guard mirroring the server-side `timer_state.completed`. */
    timerCompleted: boolean;
    taskTombstones: Record<string, { id: string; deletedAt: string }>;
    logTombstones: Record<string, { id: string; deletedAt: string }>;
    /** Scoped full-wipe marker; replaces tasks/logs/settings/timer, preserves PM. */
    fullWipe: { createdAt: string } | null;
    pendingCompletions: PendingTimerCompletion[];
    /**
     * True when local edits were staged before the first successful bootstrap
     * pull. `hasUnsyncedWork` treats these as unsynced work so the recovery
     * banner and the native close dialog are visible even before a baseline
     * exists; `pendingCount` itself is zero until then, and the bootstrap merge
     * resets this to false.
     */
    unbootstrapped: boolean;
    /** `null` is valid only while the record is uninitialized. */
    lastSynced: SyncSnapshot | null;
    /** Current locally-staged habits, keyed by habit id. */
    habits: Record<string, Habit>;
    /** Current locally-staged habit completions, keyed by completion id. */
    habitCompletions: Record<string, HabitCompletion>;
    /** `updated_at` LWW transport stamps per locally-changed habit. */
    habitUpdatedAt: Record<string, string>;
    habitTombstones: Record<string, { id: string; deletedAt: string }>;
    habitCompletionTombstones: Record<string, HabitCompletionTombstone>;
    /** Current locally-staged to-dos, keyed by to-do id. */
    todos: Record<string, Todo>;
    /** `updated_at` LWW transport stamps per locally-changed to-do. */
    todoUpdatedAt: Record<string, string>;
    todoTombstones: Record<string, { id: string; deletedAt: string }>;
    todoCompletions: Record<string, TodoCompletion>;
    todoCompletionTombstones: Record<string, TodoCompletionTombstone>;
    /** Current locally-staged pet activity records, keyed by record id. */
    petActivityRecords: Record<string, PetActivityRecord>;
    /** `updated_at` LWW transport stamps per locally-changed activity record. */
    petActivityUpdatedAt: Record<string, string>;
    petActivityTombstones: Record<string, { id: string; deletedAt: string }>;
    /** Current locally-staged pet profile, or null before the first setup. */
    petProfile: PetProfile | null;
    petProfileUpdatedAt: string | null;
    petProfileTombstone: { id: string; deletedAt: string } | null;
    /** Current locally-staged pet schedule items, keyed by item id. */
    petScheduleItems: Record<string, PetScheduleItem>;
    petScheduleUpdatedAt: Record<string, string>;
    petScheduleTombstones: Record<string, { id: string; deletedAt: string }>;
    /** Owner-local reminder dedup state; remote transport is a separate follow-up. */
    petReminderMarks: Record<string, PetReminderMark>;
    /** Current locally-staged pet nap records, keyed by nap id. */
    petNapRecords: Record<string, PetNapRecord>;
    petNapUpdatedAt: Record<string, string>;
    petNapTombstones: Record<string, { id: string; deletedAt: string }>;
    /** Current locally-staged pet weight log entries, keyed by entry id. */
    petWeightEntries: Record<string, PetWeightEntry>;
    petWeightUpdatedAt: Record<string, string>;
    petWeightTombstones: Record<string, { id: string; deletedAt: string }>;
    /** Current locally-staged training skills, keyed by skill id. */
    petTrainingSkills: Record<string, PetTrainingSkill>;
    petTrainingSkillUpdatedAt: Record<string, string>;
    petTrainingSkillTombstones: Record<string, { id: string; deletedAt: string }>;
    /** Current locally-staged fixations, keyed by fixation id. */
    petFixations: Record<string, PetFixation>;
    petFixationUpdatedAt: Record<string, string>;
    petFixationTombstones: Record<string, { id: string; deletedAt: string }>;
    /** Current locally-staged notable timeline events, keyed by event id. */
    petNotableEvents: Record<string, PetNotableEvent>;
    petNotableEventUpdatedAt: Record<string, string>;
    petNotableEventTombstones: Record<string, { id: string; deletedAt: string }>;
}

export const STAGING_SCHEMA_VERSION = 15 as const;
/** Maximum journal size before persistence fails closed instead of exhausting localStorage. */
export const MAX_PENDING_COMPLETIONS = 1000;

/** Blocking error for corrupt, unsupported, or unwritable staging records. */
export class StagingStorageError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "StagingStorageError";
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

function isTask(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.name === "string" &&
        isFiniteNumber(value.target_pomodoros) &&
        isFiniteNumber(value.completed_pomodoros) &&
        typeof value.created_at === "string" &&
        (value.completed_at === null || typeof value.completed_at === "string") &&
        isFiniteNumber(value.break_skips) &&
        typeof value.archived === "boolean"
    );
}

function isLog(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.task_id === "string" &&
        isFiniteNumber(value.duration_minutes) &&
        typeof value.finished_at === "string" &&
        typeof value.was_break === "boolean" &&
        typeof value.break_skipped === "boolean" &&
        (value.work_window_id === undefined || value.work_window_id === null || typeof value.work_window_id === "string")
    );
}

function isTimer(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.task_id === "string" &&
        typeof value.started_at === "string" &&
        typeof value.ends_at === "string" &&
        (value.kind === "Work" || value.kind === "ShortBreak" || value.kind === "LongBreak") &&
        (value.paused === undefined || typeof value.paused === "boolean") &&
        (value.window_started_at === undefined || typeof value.window_started_at === "string")
    );
}

function isTimerSlice(value: unknown): boolean {
    return (
        isObject(value) &&
        (value.active_task === null || typeof value.active_task === "string") &&
        isFiniteNumber(value.current_cycle_pomodoros) &&
        (value.timer === null || isTimer(value.timer))
    );
}

function isSettings(value: unknown): boolean {
    return isCompleteSettings(value);
}

function isHabit(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.name === "string" &&
        typeof value.description === "string" &&
        typeof value.color === "string" &&
        (value.frequency === "daily" || value.frequency === "weekly" || value.frequency === "monthly") &&
        isFiniteNumber(value.position) &&
        typeof value.isArchived === "boolean" &&
        typeof value.createdAt === "string" &&
        typeof value.updatedAt === "string"
    );
}

function isHabitCompletion(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.habitId === "string" &&
        typeof value.bucket === "string" &&
        typeof value.createdAt === "string" &&
        typeof value.updatedAt === "string"
    );
}

function isTodo(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.title === "string" &&
        (value.description === undefined || typeof value.description === "string") &&
        (value.rule === null || isValidRule(value.rule as TodoRule)) &&
        (value.dueDate === null || typeof value.dueDate === "string") &&
        (value.estimate === undefined || (isFiniteNumber(value.estimate) && value.estimate >= 1)) &&
        (value.currentTaskId === undefined || value.currentTaskId === null || typeof value.currentTaskId === "string") &&
        isFiniteNumber(value.position) &&
        typeof value.isArchived === "boolean" &&
        typeof value.createdAt === "string" &&
        typeof value.updatedAt === "string"
    );
}

function isTodoCompletion(value: unknown): boolean {
    return (
        isObject(value) && typeof value.id === "string" && typeof value.todoId === "string" &&
        typeof value.bucket === "string" && typeof value.createdAt === "string" && typeof value.updatedAt === "string"
    );
}

function isPetActivityType(value: unknown): boolean {
    return value === "potty" || value === "training" || value === "playtime" || value === "feeding";
}

function isPetActivityRecord(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        isPetActivityType(value.activityType) &&
        typeof value.timestamp === "string" &&
        (value.durationMinutes === undefined || (isFiniteNumber(value.durationMinutes) && value.durationMinutes >= 0)) &&
        (value.skillIds === undefined || (Array.isArray(value.skillIds) && value.skillIds.every((id) => typeof id === "string"))) &&
        ((value.scheduleItemId === undefined && value.scheduleOccurrenceStart === undefined) ||
            (typeof value.scheduleItemId === "string" && value.scheduleItemId.length > 0 &&
                typeof value.scheduleOccurrenceStart === "string" && !Number.isNaN(Date.parse(value.scheduleOccurrenceStart)))) &&
        typeof value.createdAt === "string"
    );
}

function isPetFlexibility(value: unknown): boolean {
    return value === "fixed" || value === "flexible";
}

function isPetProfile(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.name === "string" &&
        typeof value.birthDate === "string" &&
        typeof value.createdAt === "string" &&
        typeof value.updatedAt === "string"
    );
}

function isPetFixedTimeRecurrence(value: unknown): boolean {
    return (
        isObject(value) &&
        value.mode === "fixed-time" &&
        typeof value.time === "string" &&
        isFiniteNumber(value.startMinutes) &&
        isFiniteNumber(value.endMinutes)
    );
}

function isPetIntervalRecurrence(value: unknown): boolean {
    return (
        isObject(value) &&
        value.mode === "interval" &&
        isFiniteNumber(value.minMinutes) &&
        isFiniteNumber(value.maxMinutes)
    );
}

function isPetScheduleItem(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        isPetActivityType(value.activityType) &&
        typeof value.label === "string" &&
        isPetFlexibility(value.flexibility) &&
        isFiniteNumber(value.priority) &&
        (isPetFixedTimeRecurrence(value.recurrence) || isPetIntervalRecurrence(value.recurrence)) &&
        typeof value.isActive === "boolean" &&
        typeof value.createdAt === "string" &&
        typeof value.updatedAt === "string" &&
        (value.durationMinutes === undefined ||
            (isFiniteNumber(value.durationMinutes) &&
                Number.isInteger(value.durationMinutes) &&
                value.durationMinutes >= 1 &&
                value.durationMinutes <= 240))
    );
}

function isPetNapRecord(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.start === "string" &&
        (value.end === null || typeof value.end === "string") &&
        typeof value.createdAt === "string" &&
        typeof value.updatedAt === "string"
    );
}

function isPetWeightEntry(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.timestamp === "string" &&
        isFiniteNumber(value.weight) &&
        typeof value.createdAt === "string" &&
        typeof value.updatedAt === "string"
    );
}

function isPetTrainingStatus(value: unknown): boolean {
    return value === "introduced" || value === "progressing" || value === "reliable";
}

function isPetTrainingSkill(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.label === "string" &&
        typeof value.notes === "string" &&
        isPetTrainingStatus(value.status) &&
        (value.resolvedAt === null || typeof value.resolvedAt === "string") &&
        typeof value.createdAt === "string" &&
        typeof value.updatedAt === "string"
    );
}

function isPetFixation(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.label === "string" &&
        typeof value.notes === "string" &&
        (value.resolvedAt === null || typeof value.resolvedAt === "string") &&
        typeof value.resolutionNote === "string" &&
        typeof value.createdAt === "string" &&
        typeof value.updatedAt === "string"
    );
}

function isPetNotableEvent(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.title === "string" &&
        typeof value.notes === "string" &&
        typeof value.timestamp === "string" &&
        typeof value.createdAt === "string" &&
        typeof value.updatedAt === "string"
    );
}

function isPetReminderMark(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.itemId === "string" &&
        typeof value.dueAt === "string" &&
        typeof value.remindedAt === "string"
    );
}

function isStringMap(value: unknown): boolean {
    return isObject(value) && Object.values(value).every((stamp) => typeof stamp === "string");
}

function isTombstone(value: unknown): boolean {
    return isObject(value) && typeof value.id === "string" && typeof value.deletedAt === "string";
}

function isTombstoneMap(value: unknown): boolean {
    return isObject(value) && Object.values(value).every(isTombstone);
}

/** A completion tombstone may carry an optional habitId provenance string. */
function isCompletionTombstone(value: unknown): boolean {
    if (!isObject(value) || typeof value.id !== "string" || typeof value.deletedAt !== "string") return false;
    return value.habitId === undefined || typeof value.habitId === "string";
}

function isCompletionTombstoneMap(value: unknown): boolean {
    return isObject(value) && Object.values(value).every(isCompletionTombstone);
}

function isTodoCompletionTombstone(value: unknown): boolean {
    if (!isObject(value) || typeof value.id !== "string" || typeof value.deletedAt !== "string") return false;
    return value.todoId === undefined || typeof value.todoId === "string";
}

function isTodoCompletionTombstoneMap(value: unknown): boolean {
    return isObject(value) && Object.values(value).every(isTodoCompletionTombstone);
}

function isAppState(value: unknown): boolean {
    return (
        isObject(value) &&
        isObject(value.tasks) &&
        Object.values(value.tasks).every(isTask) &&
        Array.isArray(value.logs) &&
        value.logs.every(isLog) &&
        isSettings(value.settings) &&
        (value.active_task === null || typeof value.active_task === "string") &&
        isFiniteNumber(value.current_cycle_pomodoros) &&
        (value.timer === null || isTimer(value.timer))
    );
}

function isVersionedValue(value: unknown, valueCheck: (candidate: unknown) => boolean): boolean {
    return (
        isObject(value) &&
        (value.value === null || valueCheck(value.value)) &&
        (value.updatedAt === null || typeof value.updatedAt === "string")
    );
}

function isVersionedEntityMap(value: unknown, valueCheck: (candidate: unknown) => boolean): boolean {
    return isObject(value) && Object.values(value).every(
        (row) => isObject(row) && valueCheck(row.value) && typeof row.updatedAt === "string",
    );
}

function isPetProfileSnapshot(value: unknown): boolean {
    return isObject(value) && (
        (value.value === null && value.updatedAt === null) ||
        (isPetProfile(value.value) && typeof value.updatedAt === "string")
    );
}

export function isSyncSnapshot(value: unknown): value is SyncSnapshot {
    if (!isObject(value) || !isObject(value.timerState)) return false;
    const timerState = value.timerState;
    return (
        isVersionedEntityMap(value.goalTrackers, isGoalTracker) &&
        isStringMap(value.goalTrackerUpdatedAt) && isTombstoneMap(value.goalTrackerTombstones) &&
        isVersionedEntityMap(value.goals, isGoal) &&
        isStringMap(value.goalUpdatedAt) && isTombstoneMap(value.goalTombstones) &&
        isVersionedEntityMap(value.goalCheckIns, isGoalCheckIn) &&
        isStringMap(value.goalCheckInUpdatedAt) && isTombstoneMap(value.goalCheckInTombstones) &&
        isObject(value.tasks) &&
        Object.values(value.tasks).every(
            (row) => isObject(row) && isTask(row.value) && typeof row.updatedAt === "string",
        ) &&
        isObject(value.logs) &&
        Object.values(value.logs).every(isLog) &&
        isObject(value.habits) &&
        Object.values(value.habits).every(
            (row) => isObject(row) && isHabit(row.value) && typeof row.updatedAt === "string",
        ) &&
        isObject(value.habitCompletions) &&
        Object.values(value.habitCompletions).every(isHabitCompletion) &&
        isObject(value.todos) &&
        Object.values(value.todos).every(
            (row) => isObject(row) && isTodo(row.value) && typeof row.updatedAt === "string",
        ) &&
        isObject(value.todoCompletions) &&
        Object.values(value.todoCompletions).every(isTodoCompletion) &&
        isVersionedValue(value.settings, isSettings) &&
        isVersionedValue(timerState, isTimerSlice) &&
        typeof timerState.completed === "boolean" &&
        PM_CHECKS.every(([field, check]) => check(value[field])) &&
        isVersionedEntityMap(value.petActivityRecords, isPetActivityRecord) &&
        isPetProfileSnapshot(value.petProfile) &&
        isVersionedEntityMap(value.petScheduleItems, isPetScheduleItem) &&
        isVersionedEntityMap(value.petNapRecords, isPetNapRecord) &&
        isVersionedEntityMap(value.energyEntries, isEnergyEntry) &&
        isVersionedEntityMap(value.petWeightEntries, isPetWeightEntry) &&
        isVersionedEntityMap(value.petTrainingSkills, isPetTrainingSkill) &&
        isVersionedEntityMap(value.petFixations, isPetFixation) &&
        isVersionedEntityMap(value.petNotableEvents, isPetNotableEvent)
    );
}

function isPendingCompletion(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.generationKey === "string" &&
        isFiniteNumber(value.sequence) &&
        isTimer(value.expectedTimer) &&
        isTimerSlice(value.expectedTimerState) &&
        isTimerSlice(value.resultTimerState) &&
        (value.taskBefore === null || isTask(value.taskBefore)) &&
        (value.taskAfter === null || isTask(value.taskAfter)) &&
        isLog(value.log) &&
        typeof value.localOnlyGeneration === "boolean" &&
        typeof value.completedAt === "string"
    );
}

function isEnergyEntry(value: unknown): value is EnergyEntry {
    return isObject(value) && typeof value.work_window_id === "string" && value.work_window_id.length > 0 &&
        isEnergyRating(value.energy) && isEnergyRating(value.clarity) && typeof value.caffeine === "boolean" &&
        typeof value.energy_carried === "boolean" && typeof value.clarity_carried === "boolean" &&
        typeof value.created_at === "string" && typeof value.updated_at === "string";
}

function isSupersededSide(value: unknown): value is SupersededSide {
    if (!isObject(value)) return false;
    if (value.kind === "value") return "value" in value;
    return value.kind === "deleted" && (value.deletedAt === null || typeof value.deletedAt === "string");
}

function isSupersededChange(value: unknown): value is SupersededChange {
    return isObject(value) && typeof value.key === "string" && typeof value.entity === "string" &&
        (value.id === null || typeof value.id === "string") && typeof value.supersededAt === "string" &&
        isSupersededSide(value.localValue) && isSupersededSide(value.accountValue);
}

/** The journal is row tolerant: a malformed entry is dropped, never the record. */
function normalizeSupersededChanges(rows: unknown): Record<string, SupersededChange> {
    if (!isObject(rows)) return {};
    return Object.fromEntries(Object.entries(rows).filter(
        (entry): entry is [string, SupersededChange] => isSupersededChange(entry[1]) && entry[1].key === entry[0],
    ));
}

function isGoalCadenceEditMarker(value: unknown): value is GoalCadenceEditMarker {
    return isObject(value) && typeof value.trackerId === "string" && value.trackerId.length > 0 && typeof value.editedAt === "string";
}

function normalizeKeyedRows<T extends { trackerId: string }>(rows: unknown, check: (value: unknown) => value is T): Record<string, T> {
    if (!isObject(rows)) return {};
    return Object.fromEntries(Object.entries(rows).filter((entry): entry is [string, T] => check(entry[1]) && entry[1].trackerId === entry[0]));
}

function normalizeEnergyMap(rows: unknown, versioned: boolean): unknown {
    if (!isObject(rows)) return rows;
    return Object.fromEntries(Object.entries(rows).flatMap(([key, raw]) => {
        const row = versioned && isObject(raw) ? raw.value : raw;
        if (!isObject(row)) return [];
        const value = { ...row, energy: row.energy ?? null, clarity: row.clarity ?? null,
            energy_carried: row.energy_carried === undefined ? false : row.energy_carried,
            clarity_carried: row.clarity_carried === undefined ? false : row.clarity_carried };
        if (!isEnergyEntry(value) || value.work_window_id !== key ||
            (versioned && (!isObject(raw) || typeof raw.updatedAt !== "string"))) return [];
        return [[key, versioned ? { ...raw as object, value } : value]];
    }));
}

const PM_CHECKS: Array<[string, (v: unknown) => boolean]> = [
    ["pmProjects", isObject], ["pmTasks", isObject],
    ["pmProjectUpdatedAt", isStringMap], ["pmTaskUpdatedAt", isStringMap],
    ["pmProjectTombstones", isTombstoneMap], ["pmTaskTombstones", isTombstoneMap],
    ["pmMeta", v => v === null || isObject(v)],
    ["pmMetaUpdatedAt", v => v === null || typeof v === "string"],
];

const REQUIRED_FIELD_CHECKS: ReadonlyArray<readonly [string, (value: unknown) => boolean]> = [
    ["goalTrackers", (v): boolean => isObject(v) && Object.values(v).every(isGoalTracker)],
    ["goalTrackerUpdatedAt", isStringMap],
    ["goalTrackerTombstones", isTombstoneMap],
    ["goals", (v): boolean => isObject(v) && Object.values(v).every(isGoal)],
    ["goalUpdatedAt", isStringMap],
    ["goalTombstones", isTombstoneMap],
    ["goalCheckIns", (v): boolean => isObject(v) && Object.values(v).every(isGoalCheckIn)],
    ["goalCheckInUpdatedAt", isStringMap],
    ["goalCheckInTombstones", isTombstoneMap],
    ["ownerId", (v): boolean => typeof v === "string"],
    ["revision", (v): boolean => typeof v === "number"],
    ["initialized", (v): boolean => typeof v === "boolean"],
    ["state", isObject],
    ...PM_CHECKS,
    ["taskUpdatedAt", isObject],
    ["settingsUpdatedAt", (v): boolean => v === null || typeof v === "string"],
    ["timerUpdatedAt", (v): boolean => v === null || typeof v === "string"],
    ["timerCompleted", (v): boolean => typeof v === "boolean"],
    ["taskTombstones", isObject],
    ["logTombstones", isObject],
    ["fullWipe", (v): boolean => v === null || isObject(v)],
    ["pendingCompletions", (v): boolean => Array.isArray(v)],
    ["lastSynced", (v): boolean => v === null || isObject(v)],
    ["habits", (v): boolean => isObject(v) && Object.values(v).every(isHabit)],
    ["habitCompletions", (v): boolean => isObject(v) && Object.values(v).every(isHabitCompletion)],
    ["habitUpdatedAt", (v): boolean => isObject(v) && Object.values(v).every((stamp) => typeof stamp === "string")],
    ["habitTombstones", isTombstoneMap],
    ["habitCompletionTombstones", isCompletionTombstoneMap],
    ["todos", (v): boolean => isObject(v) && Object.values(v).every(isTodo)],
    ["todoUpdatedAt", (v): boolean => isObject(v) && Object.values(v).every((stamp) => typeof stamp === "string")],
    ["todoTombstones", isTombstoneMap],
    ["todoCompletions", (v): boolean => isObject(v) && Object.values(v).every(isTodoCompletion)],
    ["todoCompletionTombstones", isTodoCompletionTombstoneMap],
    ["petActivityRecords", (v): boolean => isObject(v) && Object.values(v).every(isPetActivityRecord)],
    [
        "petActivityUpdatedAt",
        (v): boolean => isObject(v) && Object.values(v).every((stamp) => typeof stamp === "string"),
    ],
    ["petActivityTombstones", isTombstoneMap],
    ["petProfile", (v): boolean => v === null || isPetProfile(v)],
    ["petProfileUpdatedAt", (v): boolean => v === null || typeof v === "string"],
    ["petProfileTombstone", (v): boolean => v === null || isTombstone(v)],
    ["petScheduleItems", (v): boolean => isObject(v) && Object.values(v).every(isPetScheduleItem)],
    ["petScheduleUpdatedAt", isStringMap],
    ["petScheduleTombstones", isTombstoneMap],
    ["petReminderMarks", (v): boolean => isObject(v) && Object.values(v).every(isPetReminderMark)],
    ["petNapRecords", (v): boolean => isObject(v) && Object.values(v).every(isPetNapRecord)],
    ["petNapUpdatedAt", isStringMap],
    ["petNapTombstones", isTombstoneMap],
    ["energyEntries", (v): boolean => isObject(v) && Object.values(v).every(isEnergyEntry)],
    ["energyUpdatedAt", isStringMap],
    ["petWeightEntries", (v): boolean => isObject(v) && Object.values(v).every(isPetWeightEntry)],
    ["petWeightUpdatedAt", isStringMap],
    ["petWeightTombstones", isTombstoneMap],
    ["petTrainingSkills", (v): boolean => isObject(v) && Object.values(v).every(isPetTrainingSkill)],
    ["petTrainingSkillUpdatedAt", isStringMap],
    ["petTrainingSkillTombstones", isTombstoneMap],
    ["petFixations", (v): boolean => isObject(v) && Object.values(v).every(isPetFixation)],
    ["petFixationUpdatedAt", isStringMap],
    ["petFixationTombstones", isTombstoneMap],
    ["petNotableEvents", (v): boolean => isObject(v) && Object.values(v).every(isPetNotableEvent)],
    ["petNotableEventUpdatedAt", isStringMap],
    ["petNotableEventTombstones", isTombstoneMap],
];

function mapStoredRows(rows: unknown, upgrade: (row: unknown) => unknown): unknown {
    if (!isObject(rows)) return rows;
    return Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, upgrade(row)]));
}

function upgradeStoredGoalTracker(row: unknown): unknown {
    return isObject(row) ? { ...row, projectId: null } : row;
}

function upgradeStoredGoal(row: unknown): unknown {
    if (!isObject(row)) return row;
    const { projectId, ...rest } = row;
    return { ...rest, projectLink: projectId === null ? { mode: "inherit" } : { mode: "project", projectId } };
}

function upgradeVersionedGoalRows(rows: unknown, upgrade: (row: unknown) => unknown): unknown {
    return mapStoredRows(rows, row => isObject(row) ? { ...row, value: upgrade(row.value) } : row);
}

/** Stamp maps converted by the v12 -> v13 timestamp upgrade. */
const STAMP_MAP_KEYS = [
    "taskUpdatedAt",
    "habitUpdatedAt",
    "todoUpdatedAt",
    "goalTrackerUpdatedAt",
    "goalUpdatedAt",
    "goalCheckInUpdatedAt",
    "petActivityUpdatedAt",
    "petScheduleUpdatedAt",
    "petNapUpdatedAt",
    "energyUpdatedAt",
    "petWeightUpdatedAt",
    "petTrainingSkillUpdatedAt",
    "petFixationUpdatedAt",
    "petNotableEventUpdatedAt",
] as const;

/** Tombstone maps converted by the v12 -> v13 timestamp upgrade. */
const TOMBSTONE_MAP_KEYS = [
    "taskTombstones",
    "logTombstones",
    "habitTombstones",
    "habitCompletionTombstones",
    "todoTombstones",
    "todoCompletionTombstones",
    "goalTrackerTombstones",
    "goalTombstones",
    "goalCheckInTombstones",
    "petActivityTombstones",
    "petScheduleTombstones",
    "petNapTombstones",
    "petWeightTombstones",
    "petTrainingSkillTombstones",
    "petFixationTombstones",
    "petNotableEventTombstones",
] as const;

/** Canonicalizes every string stamp in a `Record<string, string>` map. */
function upgradeStampMap(rows: unknown): unknown {
    if (!isObject(rows)) return rows;
    return Object.fromEntries(Object.entries(rows).map(
        ([id, stamp]) => [id, typeof stamp === "string" ? tryCanonicalTimestamp(stamp) : stamp],
    ));
}

/** Canonicalizes one nullable Edit-time string. */
function upgradeStamp(value: unknown): unknown {
    return typeof value === "string" ? tryCanonicalTimestamp(value) : value;
}

/** Canonicalizes one tombstone row's `deletedAt`. */
function upgradeTombstoneRow(row: unknown): unknown {
    if (!isObject(row) || typeof row.deletedAt !== "string") return row;
    return { ...row, deletedAt: tryCanonicalTimestamp(row.deletedAt) };
}

/** Canonicalizes every tombstone `deletedAt` in a map. */
function upgradeTombstoneMap(rows: unknown): unknown {
    if (!isObject(rows)) return rows;
    return Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, upgradeTombstoneRow(row)]));
}

/** Canonicalizes the timestamp fields of every value in a keyed map. */
function upgradeValueMap(rows: unknown, fields: readonly string[]): unknown {
    if (!isObject(rows)) return rows;
    return Object.fromEntries(Object.entries(rows).map(
        ([id, value]) => [id, canonicalizeTimestampFields(value, fields)],
    ));
}

/** Canonicalizes a `{ value, updatedAt }` row map (task/habit/todo style). */
function upgradeVersionedRowMap(rows: unknown, fields: readonly string[]): unknown {
    if (!isObject(rows)) return rows;
    return Object.fromEntries(Object.entries(rows).map(([id, row]) => {
        if (!isObject(row)) return [id, row];
        return [id, {
            ...row,
            value: canonicalizeTimestampFields(row.value, fields),
            updatedAt: upgradeStamp(row.updatedAt),
        }];
    }));
}

/** Canonicalizes one singleton row's `updatedAt` and optional value fields. */
function upgradeSingletonRow(row: unknown, fields?: readonly string[]): unknown {
    if (!isObject(row)) return row;
    return {
        ...row,
        updatedAt: upgradeStamp(row.updatedAt),
        ...(fields ? { value: canonicalizeTimestampFields(row.value, fields) } : {}),
    };
}

/**
 * The v12 -> v13 timestamp upgrade. Converts every stored **Edit time** and
 * every timestamp field inside a synced value to the canonical form once, while
 * both the working copy and the Last-synced copy are converted with the same
 * field lists, so pending work does not appear or disappear. An unparseable
 * stamp is left as-is: F-001's skip/recovery handling owns it, and the upgrade
 * must never throw on one bad value.
 */
function upgradeTimestamps(record: Record<string, unknown>): Record<string, unknown> {
    const next: Record<string, unknown> = { ...record, schemaVersion: 13 };
    for (const key of STAMP_MAP_KEYS) next[key] = upgradeStampMap(next[key]);
    for (const key of TOMBSTONE_MAP_KEYS) next[key] = upgradeTombstoneMap(next[key]);

    next.settingsUpdatedAt = upgradeStamp(next.settingsUpdatedAt);
    next.timerUpdatedAt = upgradeStamp(next.timerUpdatedAt);
    next.pmUpdatedAt = upgradeStamp(next.pmUpdatedAt);
    next.petProfileUpdatedAt = upgradeStamp(next.petProfileUpdatedAt);
    next.petProfileTombstone = next.petProfileTombstone === null
        ? null
        : upgradeTombstoneRow(next.petProfileTombstone);
    next.fullWipe = isObject(next.fullWipe)
        ? { ...next.fullWipe, createdAt: upgradeStamp(next.fullWipe.createdAt) }
        : next.fullWipe;

    if (Array.isArray(next.pendingCompletions)) {
        next.pendingCompletions = next.pendingCompletions.map((entry) => {
            if (!isObject(entry)) return entry;
            return {
                ...entry,
                completedAt: upgradeStamp(entry.completedAt),
                log: canonicalizeTimestampFields(entry.log, VALUE_TIMESTAMP_FIELDS.log),
                taskBefore: canonicalizeTimestampFields(entry.taskBefore, VALUE_TIMESTAMP_FIELDS.task),
                taskAfter: canonicalizeTimestampFields(entry.taskAfter, VALUE_TIMESTAMP_FIELDS.task),
            };
        });
    }

    next.habits = upgradeValueMap(next.habits, VALUE_TIMESTAMP_FIELDS.habit);
    next.habitCompletions = upgradeValueMap(next.habitCompletions, VALUE_TIMESTAMP_FIELDS.habitCompletion);
    next.todos = upgradeValueMap(next.todos, VALUE_TIMESTAMP_FIELDS.todo);
    next.todoCompletions = upgradeValueMap(next.todoCompletions, VALUE_TIMESTAMP_FIELDS.todoCompletion);
    next.goalTrackers = upgradeValueMap(next.goalTrackers, VALUE_TIMESTAMP_FIELDS.goalTracker);
    next.goals = upgradeValueMap(next.goals, VALUE_TIMESTAMP_FIELDS.goal);
    next.goalCheckIns = upgradeValueMap(next.goalCheckIns, VALUE_TIMESTAMP_FIELDS.goalCheckIn);
    next.petActivityRecords = upgradeValueMap(next.petActivityRecords, VALUE_TIMESTAMP_FIELDS.petActivity);
    next.petScheduleItems = upgradeValueMap(next.petScheduleItems, VALUE_TIMESTAMP_FIELDS.petSchedule);
    next.petNapRecords = upgradeValueMap(next.petNapRecords, VALUE_TIMESTAMP_FIELDS.petNap);
    next.energyEntries = upgradeValueMap(next.energyEntries, VALUE_TIMESTAMP_FIELDS.energyEntry);
    next.petWeightEntries = upgradeValueMap(next.petWeightEntries, VALUE_TIMESTAMP_FIELDS.petWeight);
    next.petTrainingSkills = upgradeValueMap(next.petTrainingSkills, VALUE_TIMESTAMP_FIELDS.petTrainingSkill);
    next.petFixations = upgradeValueMap(next.petFixations, VALUE_TIMESTAMP_FIELDS.petFixation);
    next.petNotableEvents = upgradeValueMap(next.petNotableEvents, VALUE_TIMESTAMP_FIELDS.petNotableEvent);
    next.petProfile = canonicalizeTimestampFields(next.petProfile, VALUE_TIMESTAMP_FIELDS.petProfile);

    if (isObject(next.state)) {
        const state = next.state;
        next.state = {
            ...state,
            tasks: upgradeValueMap(state.tasks, VALUE_TIMESTAMP_FIELDS.task),
            logs: Array.isArray(state.logs)
                ? state.logs.map((log) => canonicalizeTimestampFields(log, VALUE_TIMESTAMP_FIELDS.log))
                : state.logs,
        };
    }

    if (isObject(next.lastSynced)) {
        const snapshot = next.lastSynced;
        next.lastSynced = {
            ...snapshot,
            tasks: upgradeVersionedRowMap(snapshot.tasks, VALUE_TIMESTAMP_FIELDS.task),
            logs: upgradeValueMap(snapshot.logs, VALUE_TIMESTAMP_FIELDS.log),
            habits: upgradeVersionedRowMap(snapshot.habits, VALUE_TIMESTAMP_FIELDS.habit),
            habitCompletions: upgradeValueMap(snapshot.habitCompletions, VALUE_TIMESTAMP_FIELDS.habitCompletion),
            todos: upgradeVersionedRowMap(snapshot.todos, VALUE_TIMESTAMP_FIELDS.todo),
            todoCompletions: upgradeValueMap(snapshot.todoCompletions, VALUE_TIMESTAMP_FIELDS.todoCompletion),
            goalTrackers: upgradeVersionedRowMap(snapshot.goalTrackers, VALUE_TIMESTAMP_FIELDS.goalTracker),
            goals: upgradeVersionedRowMap(snapshot.goals, VALUE_TIMESTAMP_FIELDS.goal),
            goalCheckIns: upgradeVersionedRowMap(snapshot.goalCheckIns, VALUE_TIMESTAMP_FIELDS.goalCheckIn),
            petActivityRecords: upgradeVersionedRowMap(snapshot.petActivityRecords, VALUE_TIMESTAMP_FIELDS.petActivity),
            petScheduleItems: upgradeVersionedRowMap(snapshot.petScheduleItems, VALUE_TIMESTAMP_FIELDS.petSchedule),
            petNapRecords: upgradeVersionedRowMap(snapshot.petNapRecords, VALUE_TIMESTAMP_FIELDS.petNap),
            energyEntries: upgradeVersionedRowMap(snapshot.energyEntries, VALUE_TIMESTAMP_FIELDS.energyEntry),
            petWeightEntries: upgradeVersionedRowMap(snapshot.petWeightEntries, VALUE_TIMESTAMP_FIELDS.petWeight),
            petTrainingSkills: upgradeVersionedRowMap(snapshot.petTrainingSkills, VALUE_TIMESTAMP_FIELDS.petTrainingSkill),
            petFixations: upgradeVersionedRowMap(snapshot.petFixations, VALUE_TIMESTAMP_FIELDS.petFixation),
            petNotableEvents: upgradeVersionedRowMap(snapshot.petNotableEvents, VALUE_TIMESTAMP_FIELDS.petNotableEvent),
            settings: upgradeSingletonRow(snapshot.settings),
            timerState: upgradeSingletonRow(snapshot.timerState),
            pmState: upgradeSingletonRow(snapshot.pmState),
            petProfile: upgradeSingletonRow(snapshot.petProfile, VALUE_TIMESTAMP_FIELDS.petProfile),
            goalTrackerUpdatedAt: upgradeStampMap(snapshot.goalTrackerUpdatedAt),
            goalUpdatedAt: upgradeStampMap(snapshot.goalUpdatedAt),
            goalCheckInUpdatedAt: upgradeStampMap(snapshot.goalCheckInUpdatedAt),
            goalTrackerTombstones: upgradeTombstoneMap(snapshot.goalTrackerTombstones),
            goalTombstones: upgradeTombstoneMap(snapshot.goalTombstones),
            goalCheckInTombstones: upgradeTombstoneMap(snapshot.goalCheckInTombstones),
        };
    }

    return next;
}

function readableTime(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    try {
        return canonicalTimestamp(value);
    } catch {
        return undefined;
    }
}

function laterTime(a: string | undefined, b: string | undefined): string | undefined {
    const first = readableTime(a);
    const second = readableTime(b);
    if (!first || !second) return first ?? second;
    return compareTimestamps(first, second) >= 0 ? first : second;
}

/** The first readable candidate strictly after `floor`, else just after `floor`. */
function firstAfter(candidates: Array<string | undefined>, floor: string | undefined): string | undefined {
    const after = readableTime(floor);
    const found = candidates.find(time => time && (!after || compareTimestamps(time, after) > 0));
    return found ?? (after ? strictlyAfter(after) : undefined);
}

/**
 * Split the v13 board on both sides, including locally removed records. Every
 * stored item time and deletion time is readable. A changed working item or a
 * removal gets an Edit time strictly after its Last-synced one.
 */
function upgradePM(source: Record<string, unknown>, baseline?: PMRecords): PMRecords {
    const result = emptyPMRecords();
    const row = source.pmState;
    const snapshot = baseline === undefined;
    const board = snapshot && isObject(row) ? row.value : row;
    if (board == null) return result;
    if (!isObject(board) || !isObject(board.projects) || !isObject(board.tasks) || !isObject(board.meta)) {
        throw new StagingStorageError("Invalid stored Project Manager document");
    }
    const stamp = snapshot && isObject(row) ? row.updatedAt : source.pmUpdatedAt;
    const edited = readableTime(stamp) ?? null;
    result.pmMeta = board.meta as SyncedPMState["meta"];
    result.pmMetaUpdatedAt = baseline && deepValuesEqual(board.meta, baseline.pmMeta)
        ? baseline.pmMetaUpdatedAt : edited;
    result.pmProjects = board.projects as SyncedPMState["projects"];
    result.pmTasks = board.tasks as SyncedPMState["tasks"];
    for (const kind of ["pmProject", "pmTask"] as const) {
        const items = result[`${kind}s`];
        const stamps = result[`${kind}UpdatedAt`];
        for (const [id, item] of Object.entries(items)) {
            const own = readableTime(item.updatedAt);
            let time: string | undefined;
            if (!baseline) {
                // Only the old account copy used the document time for missing item times.
                time = own ?? edited ?? undefined;
            } else if (deepValuesEqual(item, baseline[`${kind}s`][id])) {
                time = baseline[`${kind}UpdatedAt`][id];
            } else {
                // A Staged change can keep its old item time (a checklist
                // reorder, say). Its Edit time must still follow the Last-synced one.
                const floor = laterTime(baseline[`${kind}UpdatedAt`][id], baseline[`${kind}Tombstones`][id]?.deletedAt);
                time = firstAfter([own, edited ?? undefined], floor);
            }
            if (time) stamps[id] = time;
        }
        if (baseline) {
            for (const id of Object.keys(baseline[`${kind}s`])) {
                const deletedAt = items[id] ? undefined : firstAfter([edited ?? undefined], baseline[`${kind}UpdatedAt`][id]);
                if (deletedAt) result[`${kind}Tombstones`][id] = { id, deletedAt };
            }
        }
    }
    return result;
}

/**
 * Validate and parse a stored record. Only numeric literal schema versions `1`
 * through `15` are accepted; records at the unchanged v1 key migrate in memory
 * by adding the five habit/completion fields and injecting empty snapshot maps
 * before any v2 validation runs. Unknown/newer `schemaVersion` values and
 * records whose embedded `ownerId` differs from the storage key are rejected so
 * local data is never silently overwritten or read under the wrong owner.
 * `unbootstrapped` predates this schema revision and defaults to false when
 * absent so previously stored records keep loading. The v6 -> v7 migration
 * installs the pet domain and its remote mirrors atomically. The v7 -> v8
 * migration backfills start_of_day in both local state and the sync baseline.
 * The v8 -> v9 migration installs all nine goal fields in both shapes.
 * The v9 -> v10 migration retires the partial-progress map and identifies the live Work window.
 * The v10 -> v11 migration updates project links in goal rows and their sync baseline.
 * The v12 -> v13 migration converts every stored timestamp to the canonical
 * UTC `Z` microsecond form (see `upgradeTimestamps`).
 * The v14 -> v15 migration adds the Surface's last pull time (unknown, so the
 * next sync initializes it rather than reporting Behind) and an empty
 * superseded-changes journal.
 */
export function parseStagedOwnerRecord(raw: string, ownerId: string): StagedOwnerRecord {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new StagingStorageError(`Staging record for owner "${ownerId}" is not valid JSON`);
    }
    if (!isObject(parsed)) {
        throw new StagingStorageError(`Staging record for owner "${ownerId}" is not an object`);
    }
    if (
        parsed.schemaVersion !== 1 &&
        parsed.schemaVersion !== 2 &&
        parsed.schemaVersion !== 3 &&
        parsed.schemaVersion !== 4 &&
        parsed.schemaVersion !== 5 &&
        parsed.schemaVersion !== 6 &&
        parsed.schemaVersion !== 7 &&
        parsed.schemaVersion !== 8 &&
        parsed.schemaVersion !== 9 &&
        parsed.schemaVersion !== 10 &&
        parsed.schemaVersion !== 11 &&
        parsed.schemaVersion !== 12 &&
        parsed.schemaVersion !== 13 &&
        parsed.schemaVersion !== 14 &&
        parsed.schemaVersion !== STAGING_SCHEMA_VERSION
    ) {
        throw new StagingStorageError(
            `Unsupported staging schema version ${String(parsed.schemaVersion)} for owner "${ownerId}" (expected ${STAGING_SCHEMA_VERSION})`,
        );
    }
    // v1 records predate the habit fields, so inject the five empty values and
    // both empty snapshot maps before running v2 validation on the same shape
    // newer records are parsed with. The v1 key prefix is not a migration.
    let record: Record<string, unknown> =
        parsed.schemaVersion === 1
            ? {
                  ...parsed,
                  schemaVersion: 2,
                  habits: {},
                  habitCompletions: {},
                  habitUpdatedAt: {},
                  habitTombstones: {},
                  habitCompletionTombstones: {},
                  lastSynced:
                      parsed.lastSynced === null
                          ? null
                          : {
                                ...(parsed.lastSynced as Record<string, unknown>),
                                habits: {},
                                habitCompletions: {},
                            },
              }
            : parsed;
    // v2 records predate to-dos. Empty maps preserve every existing staged
    // domain while making the migration safe before the first remote pull.
    if (record.schemaVersion === 2) {
        record = {
            ...record,
            schemaVersion: 3,
            todos: {},
            todoUpdatedAt: {},
            todoTombstones: {},
            lastSynced:
                record.lastSynced === null
                    ? null
                    : { ...(record.lastSynced as Record<string, unknown>), todos: {} },
        };
    }
    if (record.schemaVersion === 3) {
        record = {
            ...record,
            schemaVersion: 4,
            todoCompletions: {},
            todoCompletionTombstones: {},
            lastSynced: record.lastSynced === null
                ? null
                : { ...(record.lastSynced as Record<string, unknown>), todoCompletions: {} },
        };
    }
    if (record.schemaVersion === 4) {
        const state = isObject(record.state)
            ? { ...record.state, settings: parsePersistedSettings(record.state.settings) ?? record.state.settings }
            : record.state;
        const lastSynced = isObject(record.lastSynced) && isObject(record.lastSynced.settings)
            ? {
                  ...record.lastSynced,
                  settings: {
                      ...record.lastSynced.settings,
                      value: record.lastSynced.settings.value === null
                          ? null
                          : parsePersistedSettings(record.lastSynced.settings.value) ?? record.lastSynced.settings.value,
                  },
              }
            : record.lastSynced;
        record = { ...record, schemaVersion: 5, state, lastSynced };
    }
    if (record.schemaVersion === 5) {
        record = { ...record, schemaVersion: 6 };
    }
    if (record.schemaVersion === 6) {
        if (record.lastSynced !== null && !isObject(record.lastSynced)) {
            throw new StagingStorageError(`Staging record for owner "${ownerId}" has an invalid lastSynced shape`);
        }
        const priorSnapshot = record.lastSynced;
        const lastSynced = priorSnapshot === null ? null : {
            ...priorSnapshot,
            petActivityRecords: priorSnapshot.petActivityRecords ?? {},
            petProfile: priorSnapshot.petProfile ?? { value: null, updatedAt: null },
            petScheduleItems: priorSnapshot.petScheduleItems ?? {},
            petNapRecords: priorSnapshot.petNapRecords ?? {},
            petWeightEntries: priorSnapshot.petWeightEntries ?? {},
            petTrainingSkills: priorSnapshot.petTrainingSkills ?? {},
            petFixations: priorSnapshot.petFixations ?? {},
            petNotableEvents: priorSnapshot.petNotableEvents ?? {},
        };
        record = {
            ...record,
            schemaVersion: 7,
            petActivityRecords: record.petActivityRecords ?? {},
            petActivityUpdatedAt: record.petActivityUpdatedAt ?? {},
            petActivityTombstones: record.petActivityTombstones ?? {},
            petProfile: record.petProfile ?? null,
            petProfileUpdatedAt: record.petProfileUpdatedAt ?? null,
            petProfileTombstone: record.petProfileTombstone ?? null,
            petScheduleItems: record.petScheduleItems ?? {},
            petScheduleUpdatedAt: record.petScheduleUpdatedAt ?? {},
            petScheduleTombstones: record.petScheduleTombstones ?? {},
            petReminderMarks: record.petReminderMarks ?? {},
            petNapRecords: record.petNapRecords ?? {},
            petNapUpdatedAt: record.petNapUpdatedAt ?? {},
            petNapTombstones: record.petNapTombstones ?? {},
            petWeightEntries: record.petWeightEntries ?? {},
            petWeightUpdatedAt: record.petWeightUpdatedAt ?? {},
            petWeightTombstones: record.petWeightTombstones ?? {},
            petTrainingSkills: record.petTrainingSkills ?? {},
            petTrainingSkillUpdatedAt: record.petTrainingSkillUpdatedAt ?? {},
            petTrainingSkillTombstones: record.petTrainingSkillTombstones ?? {},
            petFixations: record.petFixations ?? {},
            petFixationUpdatedAt: record.petFixationUpdatedAt ?? {},
            petFixationTombstones: record.petFixationTombstones ?? {},
            petNotableEvents: record.petNotableEvents ?? {},
            petNotableEventUpdatedAt: record.petNotableEventUpdatedAt ?? {},
            petNotableEventTombstones: record.petNotableEventTombstones ?? {},
            lastSynced,
        };
    }
    if (record.schemaVersion === 7) {
        const state = isObject(record.state)
            ? { ...record.state, settings: parsePersistedSettings(record.state.settings) ?? record.state.settings }
            : record.state;
        const lastSynced = isObject(record.lastSynced) && isObject(record.lastSynced.settings)
            ? {
                  ...record.lastSynced,
                  settings: {
                      ...record.lastSynced.settings,
                      value: record.lastSynced.settings.value === null
                          ? null
                          : parsePersistedSettings(record.lastSynced.settings.value) ?? record.lastSynced.settings.value,
                  },
              }
            : record.lastSynced;
        record = { ...record, schemaVersion: 8, state, lastSynced };
    }
    // Install all nine goal fields in both local state and the pull baseline atomically.
    if (record.schemaVersion === 8) {
        const goals = {
            goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {},
            goals: {}, goalUpdatedAt: {}, goalTombstones: {},
            goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        };
        record = {
            ...record, ...goals, schemaVersion: 9,
            lastSynced: record.lastSynced === null ? null : { ...(record.lastSynced as Record<string, unknown>), ...goals },
        };
    }
    if (record.schemaVersion === 9) {
        // Retire the old owner-local progress field; journal and baselines retain
        // their original timer shape so pending CAS replay stays compatible.
        const rest = { ...record };
        // The v9 record still carries this retired key.
        delete rest.inProgressPomodoros;
        let state = rest.state;
        const timer = isObject(state) ? state.timer : null;
        if (isObject(timer) && timer.kind === "Work" && timer.window_started_at === undefined &&
            typeof timer.started_at === "string" && Number.isFinite(Date.parse(timer.started_at))) {
            const accumulated = isFiniteNumber(timer.accumulated_secs) ? timer.accumulated_secs : 0;
            state = { ...state as Record<string, unknown>, timer: {
                ...timer,
                window_started_at: new Date(Date.parse(timer.started_at) - accumulated * 1000).toISOString(),
            } };
        }
        record = { ...rest, schemaVersion: 10, state };
    }
    if (record.schemaVersion === 10) {
        const baseline = record.lastSynced;
        record = {
            ...record,
            schemaVersion: 11,
            goalTrackers: mapStoredRows(record.goalTrackers, upgradeStoredGoalTracker),
            goals: mapStoredRows(record.goals, upgradeStoredGoal),
            lastSynced: isObject(baseline) ? {
                ...baseline,
                goalTrackers: upgradeVersionedGoalRows(baseline.goalTrackers, upgradeStoredGoalTracker),
                goals: upgradeVersionedGoalRows(baseline.goals, upgradeStoredGoal),
            } : baseline,
        };
    }
    if (record.schemaVersion === 11) {
        record = { ...record, schemaVersion: 12, energyEntries: {}, energyUpdatedAt: {},
            lastSynced: isObject(record.lastSynced) ? { ...record.lastSynced, energyEntries: {} } : record.lastSynced };
    }
    if (record.schemaVersion === 12) {
        record = upgradeTimestamps(record);
    }
    if (record.schemaVersion === 13) {
        const last = record.lastSynced;
        const baseline = isObject(last) ? upgradePM(last) : emptyPMRecords();
        if (isObject(last)) {
            Object.assign(last, baseline);
            delete last.pmState;
        }
        Object.assign(record, upgradePM(record, baseline));
        delete record.pmState;
        delete record.pmUpdatedAt;
        record.schemaVersion = 14;
    }
    if (record.schemaVersion === 14) {
        record = { ...record, schemaVersion: 15, lastPulledAt: null, supersededChanges: {} };
    }
    // The journal is Surface-local bookkeeping and row tolerant.
    record.supersededChanges = normalizeSupersededChanges(record.supersededChanges);
    if (record.lastPulledAt !== null && typeof record.lastPulledAt !== "string") record.lastPulledAt = null;
    // Cadence edit markers and reviews are additive and row tolerant.
    record.goalCadenceEdits = normalizeKeyedRows(record.goalCadenceEdits, isGoalCadenceEditMarker);
    record.goalCadenceReviews = normalizeKeyedRows(record.goalCadenceReviews, isGoalCadenceReview);
    // Energy is row tolerant: discard malformed siblings, preserving the record.
    record.energyEntries = normalizeEnergyMap(record.energyEntries, false);
    if (isObject(record.lastSynced)) record.lastSynced = {
        ...record.lastSynced, energyEntries: normalizeEnergyMap(record.lastSynced.energyEntries, true),
    };
    if (record.ownerId !== ownerId) {
        throw new StagingStorageError(
            `Staging record owner mismatch: stored "${String(record.ownerId)}" for key owner "${ownerId}"`,
        );
    }
    for (const [field, check] of REQUIRED_FIELD_CHECKS) {
        if (!check(record[field])) {
            throw new StagingStorageError(`Staging record for owner "${ownerId}" is missing or invalid field "${field}"`);
        }
    }
    if (!isAppState(record.state)) {
        throw new StagingStorageError(`Staging record for owner "${ownerId}" has an invalid state shape`);
    }
    const pendingCompletions = record.pendingCompletions;
    if (
        !Array.isArray(pendingCompletions) ||
        pendingCompletions.length > MAX_PENDING_COMPLETIONS ||
        !pendingCompletions.every(isPendingCompletion)
    ) {
        throw new StagingStorageError(`Staging record for owner "${ownerId}" has an invalid pendingCompletions list`);
    }
    if (record.lastSynced !== null && !isSyncSnapshot(record.lastSynced)) {
        throw new StagingStorageError(`Staging record for owner "${ownerId}" has an invalid lastSynced shape`);
    }
    if (typeof record.unbootstrapped !== "boolean") {
        record.unbootstrapped = false;
    }
    return record as unknown as StagedOwnerRecord;
}
