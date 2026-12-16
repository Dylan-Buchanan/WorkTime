import type { EnergyEntry, EnergyRatingPatch } from "../../state/types";
import type { GoalTracker, Goal, GoalCadence, GoalCheckIn } from "../../state/types";
import type { EngineResult } from "../engine";
import type { DeferredFinalizeOutcome } from "../engine/pendingFinalize";
import type { Todo, TodoCompletion } from "../todos";
import type { DuplicateGroup } from "../pm/duplicates";
import type { RecordChanges } from "./recordChanges";
import type { UnsyncedRecord } from "./sync/types";
import type { UnsyncedItem } from "./sync/unsyncedLabels";
import type { StoreChangeEvent } from "./staging/LocalStagingStore";
import type { SupersededChange } from "./staging/types";
import { compareTimestamps } from "./sync/timestamps";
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
    PMTask,
    ProjectManagerState,
    Settings,
    Task,
    TimerKind,
} from "../../state/types";

export type SyncedPMState = Pick<ProjectManagerState, "projects" | "tasks" | "meta">;

/** How one superseded journal entry is resolved from the Review dialog. */
export type SupersededResolution = "use-account" | "keep-mine";

export type SyncStatus = "idle" | "syncing" | "success" | "error";
export type SyncReason =
    | "bootstrap"
    | "manual"
    | "focus"
    | "visibility"
    | "pagehide"
    | "bridge"
    | "close"
    | "edit"
    | "interval"
    | "online"
    | "followup";

export interface SyncOptions {
    reason: SyncReason;
    bestEffort?: boolean;
}

export interface SyncResult {
    state: AppStateData;
    pmState: SyncedPMState | null;
    pendingCount: number;
    initialized: boolean;
    /**
     * Records the last push sent but the server refused with an error. They
     * stay Pending items and are retried on every sync. Records the server
     * rejected as older are not listed: the next sync merges them field by
     * field. Empty when nothing failed (or nothing was pushed).
     */
    unsynced: UnsyncedRecord[];
    /**
     * True when at least one journaled timer completion could not be resolved
     * in this sync because of a non-auth error. The upload itself may have
     * succeeded; the unresolved Work period stays a Pending item and is retried
     * next sync.
     */
    completionPending: boolean;
    /**
     * True only when an automatic sync skipped because another tab held the
     * cross-tab sync lock. The tab made no server visit, so this result must
     * not be treated as a successful sync.
     */
    skipped?: true;
}

/**
 * The one sync action consumed by contexts. `StagedDataAccess` delegates to
 * this injected contract so local commands stay network-free; the production
 * implementation is the serialized coordinator, and tests inject a fake.
 */
/**
 * True when the account changed after this **Surface** last pulled, compared
 * by moment, never as text. A Surface that has never synced (null last pull
 * time) is initializing, not **Behind**; an unknown or unreadable marker
 * cannot prove it is behind.
 */
export function isSurfaceBehind(accountLastChangedAt: string | null, lastPulledAt: string | null): boolean {
    if (accountLastChangedAt === null || lastPulledAt === null) return false;
    try {
        return compareTimestamps(accountLastChangedAt, lastPulledAt) > 0;
    } catch {
        return false;
    }
}

export interface SyncExecutor {
    sync(options: SyncOptions): Promise<SyncResult>;
    /**
     * The account's last-change marker (see `DataAccess.fetchAccountLastChangedAt`).
     * An executor without one reports the marker as unknown.
     */
    fetchAccountLastChangedAt?(): Promise<string | null>;
}

export interface ReconciledTimer {
    kind: TimerKind;
    taskId: string;
    applied: boolean;
}

export interface FetchStateResult extends EngineResult<AppStateData> {
    reconciledTimer: ReconciledTimer | null;
}

export interface CompleteTimerResult extends EngineResult<AppStateData> {
    applied: boolean;
}

/** Records and completions a habits list changed in one batch. */
export interface HabitChanges {
    habits?: RecordChanges<Habit>;
    completions?: RecordChanges<HabitCompletion>;
}

/** To-dos and occurrence completions a to-do list changed in one batch. */
export interface TodoChanges {
    todos?: RecordChanges<Todo>;
    completions?: RecordChanges<TodoCompletion>;
}

/** Goal trackers, goals and check-ins a goals list changed in one batch. */
export interface GoalChanges {
    trackers?: RecordChanges<GoalTracker>;
    goals?: RecordChanges<Goal>;
    checkIns?: RecordChanges<GoalCheckIn>;
}

/**
 * One reviewed Cadence change for an existing Goal tracker (F-006). The
 * Check-in writes come from `resolveCadenceRemap`; the tracker's Built period
 * is cleared in the same write.
 */
export interface GoalCadenceEdit {
    trackerId: string;
    cadence: GoalCadence;
    cadenceAnchorAt: GoalTracker["cadenceAnchorAt"];
    checkInUpserts: GoalCheckIn[];
    checkInDeletes: string[];
}

/**
 * A Cadence change from this Surface that Sync could not apply because Check-ins
 * changed on another Surface (or the server refused it). The proposal is kept
 * so the user can review it again.
 */
export interface GoalCadenceReview {
    trackerId: string;
    cadence: GoalCadence;
    cadenceAnchorAt: GoalTracker["cadenceAnchorAt"];
    reason: "changed-elsewhere" | "failed";
    flaggedAt: string;
}

/** The record type each pet collection kind stores. */
export interface PetCollectionRecords {
    schedule: PetScheduleItem;
    nap: PetNapRecord;
    weight: PetWeightEntry;
    trainingSkill: PetTrainingSkill;
    fixation: PetFixation;
    notableEvent: PetNotableEvent;
}

export type PetCollectionKind = keyof PetCollectionRecords;
export type PetCollectionRecord = PetCollectionRecords[PetCollectionKind];

/**
 * Stable auth-category codes carried by `DataAccessAuthError`. Callers (the
 * sync coordinator, contexts) distinguish "no session at all", "the login
 * token expired", "GoTrue refresh failed", and "the session belongs to a
 * different owner" while always matching on the same error `name`. All codes
 * share the `DATA_ACCESS_` auth prefix.
 */
export type DataAccessAuthErrorCode =
    | "DATA_ACCESS_NO_SESSION"
    | "DATA_ACCESS_TOKEN_EXPIRED"
    | "DATA_ACCESS_REFRESH_FAILED"
    | "DATA_ACCESS_OWNER_MISMATCH";

const DATA_ACCESS_AUTH_ERROR_MESSAGES: Record<DataAccessAuthErrorCode, string> = {
    DATA_ACCESS_NO_SESSION: "An authenticated Supabase session is required",
    DATA_ACCESS_TOKEN_EXPIRED: "The Supabase login token expired",
    DATA_ACCESS_REFRESH_FAILED: "The Supabase session could not be refreshed",
    DATA_ACCESS_OWNER_MISMATCH: "The authenticated session does not match the local owner",
};

const DATA_ACCESS_AUTH_ERROR_CODES: readonly string[] = [
    "DATA_ACCESS_NO_SESSION",
    "DATA_ACCESS_TOKEN_EXPIRED",
    "DATA_ACCESS_REFRESH_FAILED",
    "DATA_ACCESS_OWNER_MISMATCH",
];

export class DataAccessAuthError extends Error {
    readonly code: DataAccessAuthErrorCode;

    constructor(codeOrMessage: DataAccessAuthErrorCode | string = "DATA_ACCESS_NO_SESSION", message?: string) {
        const isCode = DATA_ACCESS_AUTH_ERROR_CODES.includes(codeOrMessage);
        const code = isCode ? (codeOrMessage as DataAccessAuthErrorCode) : "DATA_ACCESS_NO_SESSION";
        // A legacy message-first call (`new DataAccessAuthError("some message")`)
        // is treated as the message with the default code instead of being
        // recorded as an invalid code that would break code-kind matching.
        super(message ?? (isCode ? DATA_ACCESS_AUTH_ERROR_MESSAGES[code] : codeOrMessage));
        this.name = "DataAccessAuthError";
        this.code = code;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

/** PostgREST rejected a JWT whose issued-at claim is ahead of server time. */
export class DataAccessJwtTimingError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DataAccessJwtTimingError";
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

/**
 * How a request that never reached the server failed: the browser reported no
 * connection (`offline`), the 20 s request limit cancelled it (`timeout`), or
 * the network, a proxy or the runtime dropped it (`network`). Unlike an auth or
 * server error this is a brief problem the sync layer may retry; #257 reads
 * `kind` to decide how. A caller-initiated abort stays `network`.
 */
export type DataAccessNetworkErrorKind = "offline" | "network" | "timeout";

/**
 * A Supabase request failed in transport. Callers (the sync coordinator,
 * contexts) match on this `name` instead of the message text so being offline
 * is never reported as "please reauthenticate".
 */
export class DataAccessNetworkError extends Error {
    readonly kind: DataAccessNetworkErrorKind;
    readonly cause?: unknown;

    constructor(kind: DataAccessNetworkErrorKind, message: string, cause?: unknown) {
        super(message);
        this.name = "DataAccessNetworkError";
        this.kind = kind;
        if (cause !== undefined) this.cause = cause;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

export interface DataAccess {
    fetchState(): Promise<FetchStateResult>;
    /** Creates a timer Task; `id` is a caller-supplied id (a random UUID when omitted). */
    createTask(name: string, targetPomodoros: number, id?: string): Promise<EngineResult<Task>>;
    setActiveTask(taskId: string): Promise<EngineResult<void>>;
    startWorkTimer(): Promise<EngineResult<ActiveTimer>>;
    startBreakTimer(): Promise<EngineResult<ActiveTimer>>;
    completeTimer(expectedTimer?: ActiveTimer): Promise<CompleteTimerResult>;
    stopWorkTimer(): Promise<EngineResult<AppStateData>>;
    pauseTimer(): Promise<EngineResult<ActiveTimer>>;
    resumeTimer(): Promise<EngineResult<ActiveTimer>>;
    skipBreak(): Promise<EngineResult<AppStateData>>;
    updateSettings(settings: Settings): Promise<EngineResult<Settings>>;
    finalizeTask(taskId: string): Promise<EngineResult<Task>>;
    completeTaskKeepingWindow(taskId: string): Promise<EngineResult<Task>>;
    finalizeDeferredTask(taskId: string): Promise<EngineResult<DeferredFinalizeOutcome>>;
    archiveDeferredTask(taskId: string): Promise<EngineResult<DeferredFinalizeOutcome>>;
    archiveTask(taskId: string): Promise<EngineResult<Task>>;
    setTaskTarget(taskId: string, target: number): Promise<EngineResult<Task>>;
    deleteTask(taskId: string): Promise<EngineResult<void>>;
    deletePomodoroLog(logId: string): Promise<EngineResult<void>>;
    resetAppState(): Promise<EngineResult<AppStateData>>;
    savePMState(state: SyncedPMState): Promise<void>;
    loadPMState(): Promise<SyncedPMState | null>;
    loadDuplicateGroups(): Promise<DuplicateGroup[]>;
    resolveTaskDuplicate(groupKey: string, keeperId: string): Promise<void>;
    /** Applies only the listed tracker/goal/check-in creates, field patches and deletes in one write. */
    applyGoalChanges(changes: GoalChanges): Promise<void>;
    loadGoals(): Promise<{ trackers: GoalTracker[]; goals: Goal[]; checkIns: GoalCheckIn[] }>;
    /**
     * Applies one reviewed Cadence change, its Check-in moves, merges and
     * deletes, and the Built period reset in one write. Nothing is written when
     * it fails.
     */
    applyGoalCadenceEdit(edit: GoalCadenceEdit): Promise<void>;
    /** Cadence changes Sync sent back for review. */
    loadGoalCadenceReviews(): Promise<GoalCadenceReview[]>;
    dismissGoalCadenceReview(trackerId: string): Promise<void>;
    /** Applies only the listed habit/completion creates, field patches and deletes in one write. */
    applyHabitChanges(changes: HabitChanges): Promise<void>;
    loadHabits(): Promise<{ habits: Habit[]; completions: HabitCompletion[] }>;
    /** Applies only the listed to-do/completion creates, field patches and deletes in one write. */
    applyTodoChanges(changes: TodoChanges): Promise<void>;
    loadTodos(): Promise<{ todos: Todo[]; completions: TodoCompletion[] }>;
    /** Applies only the listed pet activity creates, field patches and deletes in one write. */
    applyPetActivityChanges(changes: RecordChanges<PetActivityRecord>): Promise<void>;
    loadPetActivityRecords(): Promise<PetActivityRecord[]>;
    /** Stages the single pet profile; `null` clears it locally. */
    savePetProfile(profile: PetProfile | null): Promise<void>;
    loadPetProfile(): Promise<PetProfile | null>;
    loadPetScheduleItems(): Promise<PetScheduleItem[]>;
    /** Intentionally owner-local reminder dedup state; remote transport is deferred. */
    savePetReminderMarks(marks: PetReminderMark[]): Promise<void>;
    loadPetReminderMarks(): Promise<PetReminderMark[]>;
    loadPetNapRecords(): Promise<PetNapRecord[]>;
    loadPetWeightEntries(): Promise<PetWeightEntry[]>;
    loadEnergyEntries(): Promise<EnergyEntry[]>;
    createEnergyEntry(entry: EnergyEntry): Promise<boolean>;
    setEnergyRating(workWindowId: string, patch: EnergyRatingPatch, updatedAt: string): Promise<boolean>;
    loadPetTrainingSkills(): Promise<PetTrainingSkill[]>;
    loadPetFixations(): Promise<PetFixation[]>;

    /**
     * Applies only the listed pet collection creates, field patches and deletes
     * in one write. `kind` selects schedule items, naps, weight entries,
     * training skills, fixations or notable events.
     */
    applyPetCollectionChanges<K extends PetCollectionKind>(
        kind: K,
        changes: RecordChanges<PetCollectionRecords[K]>,
    ): Promise<void>;
    loadPetNotableEvents(): Promise<PetNotableEvent[]>;
    sync(options: SyncOptions): Promise<SyncResult>;
    /**
     * Turns the last sync's unsent records into the sync bar's display items:
     * a name taken from the staged record (or its Last-synced copy for a
     * deletion) plus a plain reason sentence.
     */
    describeUnsynced(records: UnsyncedRecord[]): UnsyncedItem[];
    discardPendingChanges(): Promise<void>;
    /**
     * The account's last-change marker: one single-row read, separate from the
     * full pull and with no writes. Null when the account has never changed.
     * Compared with `lastPulledAt` to decide whether this **Surface** is
     * **Behind** before the full sync runs.
     */
    fetchAccountLastChangedAt(): Promise<string | null>;
    /**
     * When this Surface last finished a successful sync, or null before its
     * first one (an initialization, never Behind).
     */
    lastPulledAt(): string | null;
    /**
     * The Staged changes the account had already superseded, one per record,
     * newest first. Never counted as Pending items.
     */
    supersededChanges(): SupersededChange[];
    /**
     * Resolves one superseded record: "use-account" takes the account side from
     * the Last-synced copy; "keep-mine" re-stages the journal's local value (or
     * deletion) with an Edit time strictly after the account's.
     */
    resolveSupersededChange(key: string, resolution: SupersededResolution): Promise<void>;
    /** Exactly the records the next sync would send. */
    pendingCount(): number;
    /**
     * The same records as `pendingCount`, identified by their stable keys
     * (`task:<id>`, `habitTombstone:<id>`, `completion:<generation>:<seq>`, …).
     * The sync bar unions the pre-sync keys with keys added by local edits so
     * the badge stays steady while a sync runs.
     */
    pendingKeys(): ReadonlySet<string>;
    /**
     * The Pending items list: one display label per Pending item (the same
     * records as `pendingKeys`), grouped by record type then by label. Empty
     * before the first sync, when there is no baseline to diff against.
     */
    pendingItems(): string[];
    /**
     * True when a refresh would lose staged local work. Unlike `pendingCount`
     * this also covers edits staged before the first sync, where no baseline
     * exists yet. Drives the unsynced-data banner and the desktop close warning.
     */
    hasUnsyncedWork(): boolean;
    isInitialized(): boolean;
    reloadFromStorage(): void;
    subscribe(listener: (event: StoreChangeEvent) => void): () => void;
}

export type { PMTask };
export type { RecordChanges } from "./recordChanges";
