import type { EnergyEntry } from "../../../state/types";
import type { GoalTracker, Goal, GoalCadence, GoalCheckIn } from "../../../state/types";
import type {
    ActiveTimer, Habit, HabitCompletion, PetActivityRecord, PetFixation, PetNapRecord,
    PetNotableEvent, PetProfile, PetScheduleItem, PetTrainingSkill, PetWeightEntry,
    PomodoroLogEntry, Settings, Task,
} from "../../../state/types";
import type { SyncedPMState } from "../DataAccess";
import type { Todo, TodoCompletion } from "../../todos";
import type { PendingTimerCompletion, StagedOwnerRecord, SyncSnapshot, TimerStateSlice, VersionedValue, HabitCompletionTombstone, TodoCompletionTombstone } from "../staging/types";

/**
 * The authenticated remote transport consumed by the sync coordinator. Every
 * method takes `expectedOwnerId` as a verification value only: the transport
 * refuses to read or write when the current session belongs to any other owner,
 * but never forwards the owner as an RPC/DML input (the RPCs derive the owner
 * from the caller's JWT).
 */
export interface SyncRemote {
    /** Pulls a complete versioned snapshot, paginating rows past api.max_rows. */
    pull(expectedOwnerId: string): Promise<SyncSnapshot>;
    /** Persists a local-only timer generation so its CAS can later be claimed. */
    installTimerGeneration(expectedOwnerId: string, entry: PendingTimerCompletion): Promise<void>;
    /** Replays one journaled completion through the CAS; true when it won. */
    completeTimer(expectedOwnerId: string, entry: PendingTimerCompletion): Promise<boolean>;
    /**
     * Applies one idempotent staged non-completion batch. The server saves each
     * record on its own and reports the records it rejected as older or failed;
     * every other planned record was accepted. Whole-upload failures (and any
     * failure during a full wipe) reject instead.
     */
    push(expectedOwnerId: string, plan: PushPlan): Promise<PushOutcome>;
    /** Refreshes the GoTrue session and verifies it still belongs to the owner. */
    refreshSession(expectedOwnerId: string): Promise<void>;
    /**
     * Reads the account's last-change marker in one single-row read with no
     * writes; null when the account has never changed through sync.
     */
    fetchAccountLastChangedAt(expectedOwnerId: string): Promise<string | null>;
    /**
     * Applies one Cadence change and its Check-in changes atomically, only when
     * the server's Check-ins for the tracker's Goals still match
     * `expectedCheckIns`. Clears the tracker's Built period.
     */
    applyGoalCadenceEdit(expectedOwnerId: string, request: GoalCadenceEditRequest): Promise<GoalCadenceEditOutcome>;
}

/** One staged Cadence change as Sync sends it (F-006). */
export interface GoalCadenceEditRequest {
    trackerId: string;
    cadence: GoalCadence;
    cadenceAnchorAt: GoalTracker["cadenceAnchorAt"];
    /** The tracker's Edit time for this change. */
    updatedAt: string;
    /** The Last-synced Check-ins of the tracker's Goals the user reviewed. */
    expectedCheckIns: Array<{ id: string; periodStart: GoalCheckIn["periodStart"]; updatedAt: string }>;
    checkInUpserts: Array<{ value: GoalCheckIn; updatedAt: string }>;
    checkInDeletes: string[];
}

/** `stale`: the server's Check-ins changed since the review, so nothing was written. */
export type GoalCadenceEditOutcome = { status: "applied"; trackerUpdatedAt: string } | { status: "stale" };

/**
 * Transport-neutral outputs for the staged-sync three-way merge. These shapes
 * keep SQL/RPC naming (`task_upserts`, `updated_at` columns) out of the pure
 * merge engine; `SupabaseDataAccess` converts a `PushPlan` into
 * `apply_staged_sync` parameter names.
 */

/**
 * Exact pending values/tombstone timestamps that one push intends to
 * acknowledge. `commitAcknowledgedPush` clears an item only when the current
 * stored value still equals the acknowledged value, so edits made while a sync
 * is in flight stay pending against the new baseline. Keys identify the exact
 * entity (task id, log id, habit id, completion id, ...) whose value/timestamp
 * was acknowledged.
 */
export interface AcknowledgedChanges {
    goalTrackerUpserts?: Record<string, { value: GoalTracker; updatedAt: string }>;
    goalTrackerTombstones?: Record<string, { deletedAt: string }>;
    goalUpserts?: Record<string, { value: Goal; updatedAt: string }>;
    goalTombstones?: Record<string, { deletedAt: string }>;
    goalCheckInUpserts?: Record<string, { value: GoalCheckIn; updatedAt: string }>;
    goalCheckInTombstones?: Record<string, { deletedAt: string }>;
    taskUpserts: Record<string, { value: Task; updatedAt: string }>;
    taskTombstones: Record<string, { deletedAt: string }>;
    logUpserts: Record<string, PomodoroLogEntry>;
    logTombstones: Record<string, { deletedAt: string }>;
    habitUpserts: Record<string, { value: Habit; updatedAt: string }>;
    habitTombstones: Record<string, { deletedAt: string }>;
    habitCompletionUpserts: Record<string, HabitCompletion>;
    habitCompletionTombstones: Record<string, Omit<HabitCompletionTombstone, "id">>;
    todoUpserts: Record<string, { value: Todo; updatedAt: string }>;
    todoTombstones: Record<string, { deletedAt: string }>;
    todoCompletionUpserts: Record<string, TodoCompletion>;
    todoCompletionTombstones: Record<string, Omit<TodoCompletionTombstone, "id">>;
    petActivityUpserts?: Record<string, { value: PetActivityRecord; updatedAt: string }>;
    petActivityTombstones?: Record<string, { deletedAt: string }>;
    petProfile?: { value: PetProfile; updatedAt: string } | null;
    petProfileTombstone?: { deletedAt: string } | null;
    petScheduleUpserts?: Record<string, { value: PetScheduleItem; updatedAt: string }>;
    petScheduleTombstones?: Record<string, { deletedAt: string }>;
    petNapUpserts?: Record<string, { value: PetNapRecord; updatedAt: string }>;
    petNapTombstones?: Record<string, { deletedAt: string }>;
    energyUpserts?: Record<string, { value: EnergyEntry; updatedAt: string }>;
    petWeightUpserts?: Record<string, { value: PetWeightEntry; updatedAt: string }>;
    petWeightTombstones?: Record<string, { deletedAt: string }>;
    petTrainingSkillUpserts?: Record<string, { value: PetTrainingSkill; updatedAt: string }>;
    petTrainingSkillTombstones?: Record<string, { deletedAt: string }>;
    petFixationUpserts?: Record<string, { value: PetFixation; updatedAt: string }>;
    petFixationTombstones?: Record<string, { deletedAt: string }>;
    petNotableEventUpserts?: Record<string, { value: PetNotableEvent; updatedAt: string }>;
    petNotableEventTombstones?: Record<string, { deletedAt: string }>;
    settings: VersionedValue<Settings> | null;
    timerState: VersionedValue<TimerStateSlice> | null;
    pmProjectUpserts: Record<string, { value: SyncedPMState["projects"][string]; updatedAt: string }>;
    pmProjectTombstones: Record<string, { deletedAt: string }>;
    pmTaskUpserts: Record<string, { value: SyncedPMState["tasks"][string]; updatedAt: string }>;
    pmTaskTombstones: Record<string, { deletedAt: string }>;
    pmMeta: VersionedValue<SyncedPMState["meta"]> | null;
    fullWipe: { createdAt: string } | null;
}

/** One `AcknowledgedChanges` key: the entity kind (and upsert vs tombstone list). */
export type AcknowledgedEntity = keyof AcknowledgedChanges;

/**
 * What the server did with one push. Records listed here were not stored as
 * sent: `rejectedOlder` lost the server's last-write-wins check (the server
 * already holds a newer version), and `failed` raised an error with a stable
 * user-safe reason code. Every other planned record was accepted.
 */
export interface PushOutcome {
    rejectedOlder: Array<{ entity: AcknowledgedEntity; id: string }>;
    failed: Array<{ entity: AcknowledgedEntity; id: string; reason: string }>;
}

/** A record the last sync could not send, with the server's reason code. */
export interface UnsyncedRecord { entity: AcknowledgedEntity; id: string; reason: string }

/**
 * The idempotent delta a client pushes through `apply_staged_sync`. Only
 * entities that differ from the pulled baseline are included; `baseRevision`
 * is the staging revision the plan was built against so a concurrent edit can
 * be detected when the commit runs.
 */
export interface PushPlan {
    goalTrackerUpserts?: Array<{ value: GoalTracker; updatedAt: string }>;
    goalTrackerTombstones?: Array<{ id: string; deletedAt: string }>;
    goalUpserts?: Array<{ value: Goal; updatedAt: string }>;
    goalTombstones?: Array<{ id: string; deletedAt: string }>;
    goalCheckInUpserts?: Array<{ value: GoalCheckIn; updatedAt: string }>;
    goalCheckInTombstones?: Array<{ id: string; deletedAt: string }>;
    baseRevision: number;
    taskUpserts: Array<{ value: Task; updatedAt: string }>;
    taskTombstones: Array<{ id: string; deletedAt: string }>;
    logUpserts: PomodoroLogEntry[];
    logTombstones: Array<{ id: string; deletedAt: string }>;
    habitUpserts: Array<{ value: Habit; updatedAt: string }>;
    habitTombstones: Array<{ id: string; deletedAt: string }>;
    habitCompletionUpserts: HabitCompletion[];
    habitCompletionTombstones: Array<HabitCompletionTombstone>;
    todoUpserts: Array<{ value: Todo; updatedAt: string }>;
    todoTombstones: Array<{ id: string; deletedAt: string }>;
    todoCompletionUpserts: TodoCompletion[];
    todoCompletionTombstones: TodoCompletionTombstone[];
    petActivityUpserts?: Array<{ value: PetActivityRecord; updatedAt: string }>;
    petActivityTombstones?: Array<{ id: string; deletedAt: string }>;
    petProfile?: { value: PetProfile; updatedAt: string } | null;
    petProfileTombstone?: { id: string; deletedAt: string } | null;
    petScheduleUpserts?: Array<{ value: PetScheduleItem; updatedAt: string }>;
    petScheduleTombstones?: Array<{ id: string; deletedAt: string }>;
    petNapUpserts?: Array<{ value: PetNapRecord; updatedAt: string }>;
    petNapTombstones?: Array<{ id: string; deletedAt: string }>;
    energyUpserts?: Array<{ value: EnergyEntry; updatedAt: string }>;
    petWeightUpserts?: Array<{ value: PetWeightEntry; updatedAt: string }>;
    petWeightTombstones?: Array<{ id: string; deletedAt: string }>;
    petTrainingSkillUpserts?: Array<{ value: PetTrainingSkill; updatedAt: string }>;
    petTrainingSkillTombstones?: Array<{ id: string; deletedAt: string }>;
    petFixationUpserts?: Array<{ value: PetFixation; updatedAt: string }>;
    petFixationTombstones?: Array<{ id: string; deletedAt: string }>;
    petNotableEventUpserts?: Array<{ value: PetNotableEvent; updatedAt: string }>;
    petNotableEventTombstones?: Array<{ id: string; deletedAt: string }>;
    settings: VersionedValue<Settings> | null;
    timerState: (VersionedValue<TimerStateSlice> & { newGeneration: boolean }) | null;
    pmProjectUpserts: Array<{ value: SyncedPMState["projects"][string]; updatedAt: string }>;
    pmProjectTombstones: Array<{ id: string; deletedAt: string }>;
    pmTaskUpserts: Array<{ value: SyncedPMState["tasks"][string]; updatedAt: string }>;
    pmTaskTombstones: Array<{ id: string; deletedAt: string }>;
    pmMeta: VersionedValue<SyncedPMState["meta"]> | null;
    fullWipe: boolean;
    acknowledged: AcknowledgedChanges;
}

/**
 * Result of merging a pulled snapshot into the latest staging record. The
 * record has already advanced its baseline to the pulled snapshot
 * (`lastSynced === remoteBaseline`), so `buildPushPlan` on it yields only the
 * delta that still differs from the remote; `pendingRecordKeys(record)` is that
 * delta's record count.
 */
export interface MergeResult {
    record: StagedOwnerRecord;
    remoteBaseline: SyncSnapshot;
    /**
     * Server rows whose **Edit time** could not be parsed. They were left
     * unmerged (local value, local stamp, tombstone and Last-synced copy kept
     * as they were) and are reported in the sync's "couldn't sync" warning.
     */
    skipped: UnsyncedRecord[];
}

// Re-exported for convenience so sync consumers can name the merge primitives
// without importing staging types directly.
export type { ActiveTimer, SyncSnapshot, TimerStateSlice, VersionedValue };
