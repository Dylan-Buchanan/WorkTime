import type { EnergyEntry, EnergyRatingPatch } from "../../state/types";
import { applyEnergyRating } from "../energy";
import { isGoalTracker, isGoal, isGoalCheckIn } from "../goals/factories";
import type { GoalTracker, Goal, GoalCheckIn } from "../../state/types";
import type { EngineResult } from "../engine";
import { archiveDeferredTask, finalizeDeferredTask } from "../engine/pendingFinalize";
import {
    DEFAULT_SETTINGS,
    archiveTask,
    EngineError,
    cloneAppState,
    completeTaskKeepingWindow,
    createTask,
    deleteTask,
    finalizeTask,
    getState,
    resetAppState,
    setActiveTask,
    setTaskTarget,
    startBreakTimer,
    startWorkTimer,
    stopWorkTimer,
    updateSettings,
    completeTimer as engineCompleteTimer,
    pauseTimer,
    resumeTimer,
    skipBreak,
} from "../engine";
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
import { findDuplicateGroups, resolveDuplicateGroup } from "../pm/duplicates";
import { getResumeNotes, saveResumeNote } from "../resume";
import type {
    CompleteTimerResult,
    DataAccess,
    FetchStateResult,
    GoalCadenceEdit,
    GoalCadenceReview,
    GoalChanges,
    HabitChanges,
    PetCollectionKind,
    PetCollectionRecords,
    SupersededResolution,
    SyncOptions,
    SyncResult,
    SyncedPMState,
    TodoChanges,
} from "./DataAccess";
import { applyChildRecordChanges, applyRecordChanges, goalRowStamp } from "./recordChanges";
import { cadenceEditChanges } from "./goalCadenceEdits";
import type { RecordChanges } from "./recordChanges";
import { canonicalizeTimestampFields, nowTimestamp, VALUE_TIMESTAMP_FIELDS } from "./sync/timestamps";
import type { UnsyncedRecord } from "./sync/types";
import { fallbackUnsyncedLabel, unsyncedReasonText } from "./sync/unsyncedLabels";
import type { UnsyncedItem } from "./sync/unsyncedLabels";
import type { StoreChangeEvent, StoreChangeOrigin } from "./staging/LocalStagingStore";
import type { SupersededChange, SupersededSide } from "./staging/types";

function clone<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function equal(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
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

export interface InMemoryDataStore {
    state: AppStateData;
    pmState: SyncedPMState | null;
    habits: Habit[];
    habitCompletions: HabitCompletion[];
    todos: Todo[];
    todoCompletions: TodoCompletion[];
    goalTrackers: GoalTracker[];
    goals: Goal[];
    goalCheckIns: GoalCheckIn[];
    petActivityRecords: PetActivityRecord[];
    petProfile: PetProfile | null;
    petScheduleItems: PetScheduleItem[];
    petReminderMarks: PetReminderMark[];
    petNapRecords: PetNapRecord[];
    energyEntries: EnergyEntry[];
    petWeightEntries: PetWeightEntry[];
    petTrainingSkills: PetTrainingSkill[];
    petFixations: PetFixation[];
    petNotableEvents: PetNotableEvent[];
    completed: boolean;
}

export interface InMemoryDataAccessOptions {
    now?: () => Date;
    createTaskId?: () => string;
    createLogId?: () => string;
    beforeCompletionCommit?: () => void | Promise<void>;
    onSync?: (options: SyncOptions) => void | Promise<void>;
    /**
     * Optional `pendingCount` returned by a successful `sync()`. Production
     * syncs can legitimately succeed while residual completion work stays
     * pending, so context tests can model that with a non-zero value; the
     * default resets pending to zero as before.
     */
    pendingAfterSync?: number;
    /**
     * Records a successful `sync()` reports as refused by the server. Tests may
     * replace the public field between syncs to model a later clean result.
     */
    unsyncedAfterSync?: UnsyncedRecord[];
}

export class InMemoryDataAccess implements DataAccess {
    readonly store: InMemoryDataStore;
    readonly syncCalls: SyncOptions[] = [];
    /** Mutate between syncs to model a later result. */
    unsyncedAfterSync: UnsyncedRecord[] = [];
    private readonly now: () => Date;
    private readonly createTaskId: () => string;
    private readonly createLogId: () => string;
    private readonly beforeCompletionCommit?: () => void | Promise<void>;
    private readonly onSync?: (options: SyncOptions) => void | Promise<void>;
    private readonly pendingAfterSync?: number;
    private readonly listeners = new Set<(event: StoreChangeEvent) => void>();
    protected pending = 0;
    private baseline: InMemoryDataStore;
    /** The Surface's last pull time; null until a sync succeeds (or a test sets it). */
    private pulledAt: string | null = null;
    /** The account's last-change marker; null (never changed) by default. */
    private accountLastChangedAt: string | null = null;
    private superseded: SupersededChange[] = [];
    /** How many marker reads were made; each is one read and no write. */
    accountMarkerReads = 0;

    constructor(initial?: Partial<AppStateData> | InMemoryDataStore, options: InMemoryDataAccessOptions = {}) {
        if (initial && "state" in initial && "completed" in initial && "pmState" in initial) {
            this.store = initial as InMemoryDataStore;
        } else {
            const base: AppStateData = {
                tasks: {},
                logs: [],
                settings: { ...DEFAULT_SETTINGS },
                active_task: null,
                current_cycle_pomodoros: 0,
                timer: null,
                ...(initial ?? {}),
            };
            this.store = { state: cloneAppState(base), pmState: null, habits: [], habitCompletions: [], todos: [], todoCompletions: [], goalTrackers: [], goals: [], goalCheckIns: [], petActivityRecords: [], petProfile: null, petScheduleItems: [], petReminderMarks: [], petNapRecords: [], petWeightEntries: [], energyEntries: [], petTrainingSkills: [], petFixations: [], petNotableEvents: [], completed: false };
        }
        this.store.energyEntries = clone(this.store.energyEntries ?? []);
        this.store.goalTrackers = clone(this.store.goalTrackers ?? []);
        this.store.goals = clone(this.store.goals ?? []);
        this.store.goalCheckIns = clone(this.store.goalCheckIns ?? []);
        this.store.state = cloneAppState(this.store.state);
        this.store.pmState = this.store.pmState ? clone(this.store.pmState) : null;
        this.store.habits = this.store.habits ? this.store.habits.map((habit) => clone(habit)) : [];
        this.store.habitCompletions = this.store.habitCompletions
            ? this.store.habitCompletions.map((completion) => clone(completion))
            : [];
        this.store.todos = this.store.todos ? this.store.todos.map((todo) => clone(todo)) : [];
        this.store.todoCompletions = this.store.todoCompletions ? this.store.todoCompletions.map((completion) => clone(completion)) : [];
        this.store.petActivityRecords = this.store.petActivityRecords
            ? this.store.petActivityRecords.map((record) => clone(record))
            : [];
        this.store.petProfile = this.store.petProfile ? clone(this.store.petProfile) : null;
        this.store.petScheduleItems = this.store.petScheduleItems
            ? this.store.petScheduleItems.map((item) => clone(item))
            : [];
        this.store.petReminderMarks = this.store.petReminderMarks
            ? this.store.petReminderMarks.map((mark) => clone(mark))
            : [];
        this.store.petNapRecords = this.store.petNapRecords ? this.store.petNapRecords.map((nap) => clone(nap)) : [];
        this.store.petWeightEntries = this.store.petWeightEntries
            ? this.store.petWeightEntries.map((entry) => clone(entry))
            : [];
        this.store.petTrainingSkills = this.store.petTrainingSkills
            ? this.store.petTrainingSkills.map((skill) => clone(skill))
            : [];
        this.store.petFixations = this.store.petFixations
            ? this.store.petFixations.map((fixation) => clone(fixation))
            : [];
        this.store.petNotableEvents = this.store.petNotableEvents
            ? this.store.petNotableEvents.map((event) => clone(event))
            : [];
        this.baseline = clone(this.store);
        this.now = options.now ?? (() => new Date());
        this.createTaskId = options.createTaskId ?? randomId;
        this.createLogId = options.createLogId ?? randomId;
        this.beforeCompletionCommit = options.beforeCompletionCommit;
        this.onSync = options.onSync;
        this.pendingAfterSync = options.pendingAfterSync;
        this.unsyncedAfterSync = options.unsyncedAfterSync ? options.unsyncedAfterSync.map((item) => ({ ...item })) : [];
    }

    protected notify(origin: StoreChangeOrigin = "local"): void {
        const event: StoreChangeEvent = { origin };
        for (const listener of [...this.listeners]) {
            try {
                listener(event);
            } catch {
                // A subscriber failure must not break the command or other listeners.
            }
        }
    }

    private result<T>(result: EngineResult<T>): EngineResult<T> {
        this.store.state = cloneAppState(result.state);
        this.pending += 1;
        this.notify();
        return { state: cloneAppState(this.store.state), value: clone(result.value) };
    }

    private current<T>(value: T): EngineResult<T> {
        const state = cloneAppState(this.store.state);
        return { state, value: clone(value) };
    }

    /**
     * Applies one id-keyed batch to a flat collection. An empty batch writes
     * nothing, adds no Pending item and does not notify.
     */
    private commitCollection<Row extends { id: string }>(
        rows: Row[],
        changes: RecordChanges<Row>,
        timestampFields: readonly string[],
        commit: (rows: Row[]) => void,
    ): void {
        const stamp = nowTimestamp(this.now());
        const current = Object.fromEntries(rows.map((row): [string, Row] => [row.id, row]));
        const applied = applyRecordChanges(current, changes, stamp, {
            canonicalize: (row) => canonicalizeTimestampFields(row, timestampFields),
        });
        if (applied.changed.size === 0 && applied.deleted.size === 0) return;
        commit(Object.values(applied.values));
        this.pending += 1;
        this.notify();
    }

    async fetchState(): Promise<FetchStateResult> {
        const maintained = getState(this.store.state);
        this.store.state = cloneAppState(maintained.state);
        const timer = this.store.state.timer;
        if (timer && !timer.paused && new Date(timer.ends_at).getTime() <= this.now().getTime() && !this.store.completed) {
            const completion = await this.completeTimer(timer);
            return {
                state: cloneAppState(completion.state),
                value: cloneAppState(completion.state),
                reconciledTimer: { kind: timer.kind, taskId: timer.task_id, applied: completion.applied },
            };
        }
        return { state: cloneAppState(this.store.state), value: cloneAppState(this.store.state), reconciledTimer: null };
    }

    async createTask(name: string, targetPomodoros: number, id?: string) {
        // A caller-supplied id makes creation idempotent: an existing timer
        // Task with that id (Archived included) is returned unchanged.
        const existing = id === undefined ? undefined : this.store.state.tasks[id];
        if (existing) return this.current(existing);
        return this.result(createTask(this.store.state, name, targetPomodoros, this.now(), id ?? this.createTaskId()));
    }

    async setActiveTask(taskId: string) {
        return this.result(setActiveTask(
            this.store.state,
            taskId,
            this.now(),
            this.createLogId(),
        ));
    }

    async startWorkTimer() {
        const result = startWorkTimer(this.store.state, this.now());
        this.store.completed = false;
        return this.result(result);
    }

    async startBreakTimer() {
        const result = startBreakTimer(this.store.state, this.now());
        this.store.completed = false;
        return this.result(result);
    }

    async completeTimer(expectedTimer?: ActiveTimer): Promise<CompleteTimerResult> {
        const captured = this.store.state.timer ? clone(this.store.state.timer) : null;
        if (expectedTimer && !equal(expectedTimer, captured)) {
            return { ...this.current(cloneAppState(this.store.state)), applied: false };
        }
        if (this.store.completed) {
            return { ...this.current(cloneAppState(this.store.state)), applied: false };
        }
        const result = engineCompleteTimer(
            this.store.state,
            this.now(),
            this.createLogId(),
        );
        await this.beforeCompletionCommit?.();
        if (this.store.completed || !equal(this.store.state.timer, captured)) {
            return { ...this.current(cloneAppState(this.store.state)), applied: false };
        }
        this.store.state = cloneAppState(result.state);
        this.store.completed = true;
        this.pending += 1;
        this.notify();
        return { state: cloneAppState(this.store.state), value: cloneAppState(this.store.state), applied: true };
    }

    async stopWorkTimer() { return this.result(stopWorkTimer(this.store.state, this.now(), this.createLogId())); }
    async pauseTimer() { return this.result(pauseTimer(this.store.state, this.now())); }
    async resumeTimer() { return this.result(resumeTimer(this.store.state, this.now())); }
    async skipBreak() { return this.result(skipBreak(this.store.state, this.now(), this.createLogId())); }
    async updateSettings(settings: Settings) { return this.result(updateSettings(this.store.state, settings)); }
    async finalizeTask(taskId: string) { return this.result(finalizeTask(this.store.state, taskId, this.now(), this.createLogId())); }
    async completeTaskKeepingWindow(taskId: string) { return this.result(completeTaskKeepingWindow(this.store.state, taskId, this.now())); }
    async finalizeDeferredTask(taskId: string) { return this.result(finalizeDeferredTask(this.store.state, taskId, this.now(), this.createLogId())); }
    async archiveDeferredTask(taskId: string) { return this.result(archiveDeferredTask(this.store.state, taskId)); }
    async archiveTask(taskId: string) { return this.result(archiveTask(this.store.state, taskId)); }
    async setTaskTarget(taskId: string, target: number) { return this.result(setTaskTarget(this.store.state, taskId, target)); }

    async resetAppState() {
        this.store.completed = false;
        return this.result(resetAppState(this.store.state));
    }

    async deleteTask(taskId: string): Promise<EngineResult<void>> {
        return this.result(deleteTask(this.store.state, taskId));
    }

    async deletePomodoroLog(logId: string): Promise<EngineResult<void>> {
        const next = cloneAppState(this.store.state);
        const index = next.logs.findIndex((log) => log.id === logId);
        if (index === -1) throw new EngineError("Log not found");
        next.logs.splice(index, 1);
        return this.result({ state: next, value: undefined });
    }

    private duplicateState() {
        return {
            tasks: this.store.state.tasks, pmTasks: this.store.pmState?.tasks ?? {},
            projects: this.store.pmState?.projects ?? {}, logs: this.store.state.logs,
            todos: Object.fromEntries(this.store.todos.map(todo => [todo.id, todo])),
            resumeNotes: getResumeNotes().notes,
        };
    }

    async loadDuplicateGroups() {
        return findDuplicateGroups(this.duplicateState());
    }

    async resolveTaskDuplicate(groupKey: string, keeperId: string): Promise<void> {
        const state = this.duplicateState();
        const next = resolveDuplicateGroup(state, groupKey, keeperId);
        await this.savePMState({ ...this.store.pmState!, tasks: next.pmTasks });
        const note = next.resumeNotes[keeperId];
        if (!state.resumeNotes[keeperId] && note && !saveResumeNote(keeperId, note).ok) {
            throw new Error("The other Tasks were archived, but the Resume note could not be copied.");
        }
    }

    async savePMState(state: SyncedPMState): Promise<void> {
        this.store.pmState = clone({ projects: state.projects, tasks: state.tasks, meta: state.meta });
        this.pending += 1;
        this.notify();
    }

    async loadPMState(): Promise<SyncedPMState | null> {
        return this.store.pmState ? clone(this.store.pmState) : null;
    }

    async loadHabits(): Promise<{ habits: Habit[]; completions: HabitCompletion[] }> {
        return {
            habits: this.store.habits.map((habit) => clone(habit)),
            completions: this.store.habitCompletions.map((completion) => clone(completion)),
        };
    }

    /**
     * Applies one habit/completion batch. Deletes cascade to the habit's
     * completions and an orphan completion create is dropped; the fake has no
     * tombstone transport state, so removal is the whole effect.
     */
    async applyHabitChanges(changes: HabitChanges): Promise<void> {
        const stamp = nowTimestamp(this.now());
        const habits = Object.fromEntries(this.store.habits.map((row): [string, Habit] => [row.id, row]));
        const completions = Object.fromEntries(
            this.store.habitCompletions.map((row): [string, HabitCompletion] => [row.id, row]),
        );
        const habitPlan = applyRecordChanges(habits, changes.habits ?? {}, stamp, {
            canonicalize: (habit) => canonicalizeTimestampFields(habit, VALUE_TIMESTAMP_FIELDS.habit),
        });
        const completionPlan = applyChildRecordChanges(completions, changes.completions ?? {}, stamp, {
            parents: habitPlan,
            parentOf: (completion) => completion.habitId,
            canonicalize: (completion) =>
                canonicalizeTimestampFields(completion, VALUE_TIMESTAMP_FIELDS.habitCompletion),
        });
        if (
            habitPlan.changed.size === 0 && habitPlan.deleted.size === 0 &&
            completionPlan.changed.size === 0 && completionPlan.deleted.size === 0
        ) {
            return;
        }
        this.store.habits = Object.values(habitPlan.values);
        this.store.habitCompletions = Object.values(completionPlan.values);
        this.pending += 1;
        this.notify();
    }

    /**
     * Test setter for the Behind comparison: the Surface's last pull time, the
     * account's marker and the superseded-changes journal. Omitted fields keep
     * their value.
     */
    setAccountSyncState(state: {
        lastPulledAt?: string | null;
        accountLastChangedAt?: string | null;
        supersededChanges?: SupersededChange[];
    }): void {
        if (state.lastPulledAt !== undefined) this.pulledAt = state.lastPulledAt;
        if (state.accountLastChangedAt !== undefined) this.accountLastChangedAt = state.accountLastChangedAt;
        if (state.supersededChanges !== undefined) this.superseded = clone(state.supersededChanges);
        if (state.supersededChanges !== undefined) this.notify();
    }

    async fetchAccountLastChangedAt(): Promise<string | null> {
        this.accountMarkerReads += 1;
        return this.accountLastChangedAt;
    }

    lastPulledAt(): string | null {
        return this.pulledAt;
    }

    supersededChanges(): SupersededChange[] {
        return clone(this.superseded);
    }

    async sync(options: SyncOptions): Promise<SyncResult> {
        this.syncCalls.push(options);
        if (this.onSync) await this.onSync(options);
        // A successful sync has caught up to the account's last change.
        const now = this.now().toISOString();
        this.pulledAt = this.accountLastChangedAt !== null && Date.parse(this.accountLastChangedAt) > Date.parse(now)
            ? this.accountLastChangedAt
            : now;
        if (this.pendingAfterSync !== undefined) {
            this.pending = this.pendingAfterSync;
        } else {
            this.pending = 0;
        }
        if (this.pending === 0) this.baseline = clone(this.store);
        return {
            state: cloneAppState(this.store.state),
            pmState: this.store.pmState ? clone(this.store.pmState) : null,
            pendingCount: this.pending,
            initialized: true,
            unsynced: this.unsyncedAfterSync.map((item) => ({ ...item })),
            // The fake has no completion journal to leave unresolved.
            completionPending: false,
        };
    }

    /**
     * The fake store has no per-record identity to look names up from, so every
     * record falls back to its type word and the mapped reason sentence.
     */
    describeUnsynced(records: UnsyncedRecord[]): UnsyncedItem[] {
        return records.map((item) => ({
            label: fallbackUnsyncedLabel(item.entity),
            reason: unsyncedReasonText(item.reason),
        }));
    }

    async loadTodos(): Promise<{ todos: Todo[]; completions: TodoCompletion[] }> {
        return { todos: this.store.todos.map((todo) => clone(todo)), completions: this.store.todoCompletions.map((completion) => clone(completion)) };
    }

    /** Applies one to-do/completion batch; deletes cascade to the to-do's completions. */
    async applyTodoChanges(changes: TodoChanges): Promise<void> {
        const stamp = nowTimestamp(this.now());
        const todos = Object.fromEntries(this.store.todos.map((row): [string, Todo] => [row.id, row]));
        const completions = Object.fromEntries(
            this.store.todoCompletions.map((row): [string, TodoCompletion] => [row.id, row]),
        );
        const todoPlan = applyRecordChanges(todos, changes.todos ?? {}, stamp, {
            canonicalize: (todo) => canonicalizeTimestampFields(todo, VALUE_TIMESTAMP_FIELDS.todo),
        });
        const completionPlan = applyChildRecordChanges(completions, changes.completions ?? {}, stamp, {
            parents: todoPlan,
            parentOf: (completion) => completion.todoId,
            canonicalize: (completion) =>
                canonicalizeTimestampFields(completion, VALUE_TIMESTAMP_FIELDS.todoCompletion),
        });
        if (
            todoPlan.changed.size === 0 && todoPlan.deleted.size === 0 &&
            completionPlan.changed.size === 0 && completionPlan.deleted.size === 0
        ) {
            return;
        }
        this.store.todos = Object.values(todoPlan.values);
        this.store.todoCompletions = Object.values(completionPlan.values);
        this.pending += 1;
        this.notify();
    }

    async loadPetActivityRecords(): Promise<PetActivityRecord[]> {
        return this.store.petActivityRecords.map((record) => clone(record));
    }

    /** Applies one pet activity batch. */
    async applyPetActivityChanges(changes: RecordChanges<PetActivityRecord>): Promise<void> {
        this.commitCollection(
            this.store.petActivityRecords,
            changes,
            VALUE_TIMESTAMP_FIELDS.petActivity,
            (records) => { this.store.petActivityRecords = records; },
        );
    }

    async savePetProfile(profile: PetProfile | null): Promise<void> {
        this.store.petProfile = profile ? clone(profile) : null;
        this.pending += 1;
        this.notify();
    }

    async loadPetProfile(): Promise<PetProfile | null> {
        return this.store.petProfile ? clone(this.store.petProfile) : null;
    }

    async loadPetScheduleItems(): Promise<PetScheduleItem[]> {
        return this.store.petScheduleItems.map((item) => clone(item));
    }

    async savePetReminderMarks(marks: PetReminderMark[]): Promise<void> {
        const merged = new Map(this.store.petReminderMarks.map((mark) => [mark.id, mark]));
        for (const mark of marks) merged.set(mark.id, clone(mark));
        this.store.petReminderMarks = [...merged.values()].map((mark) => clone(mark));
        this.notify();
    }

    async loadPetReminderMarks(): Promise<PetReminderMark[]> {
        return this.store.petReminderMarks.map((mark) => clone(mark));
    }

    async loadPetNapRecords(): Promise<PetNapRecord[]> {
        return this.store.petNapRecords.map((nap) => clone(nap));
    }

    async loadEnergyEntries(): Promise<EnergyEntry[]> { return clone(this.store.energyEntries); }

    async createEnergyEntry(entry: EnergyEntry): Promise<boolean> {
        if (this.store.energyEntries.some(row => row.work_window_id === entry.work_window_id)) return false;
        this.store.energyEntries.push(clone(entry));
        this.pending += 1;
        this.notify();
        return true;
    }

    async setEnergyRating(workWindowId: string, patch: EnergyRatingPatch, updatedAt: string): Promise<boolean> {
        const index = this.store.energyEntries.findIndex(row => row.work_window_id === workWindowId);
        if (index < 0 || Object.keys(patch).length === 0) return false;
        this.store.energyEntries[index] = applyEnergyRating(this.store.energyEntries[index], clone(patch), updatedAt);
        this.pending += 1;
        this.notify();
        return true;
    }

    async loadPetWeightEntries(): Promise<PetWeightEntry[]> {
        return this.store.petWeightEntries.map((entry) => clone(entry));
    }

    async loadPetTrainingSkills(): Promise<PetTrainingSkill[]> {
        return this.store.petTrainingSkills.map((skill) => clone(skill));
    }

    async loadPetFixations(): Promise<PetFixation[]> {
        return this.store.petFixations.map((fixation) => clone(fixation));
    }

    async loadPetNotableEvents(): Promise<PetNotableEvent[]> {
        return this.store.petNotableEvents.map((event) => clone(event));
    }

    /** Applies one pet collection batch for the selected kind. */
    async applyPetCollectionChanges<K extends PetCollectionKind>(
        kind: K,
        changes: RecordChanges<PetCollectionRecords[K]>,
    ): Promise<void> {
        switch (kind) {
            case "schedule":
                this.commitCollection(
                    this.store.petScheduleItems,
                    changes as unknown as RecordChanges<PetScheduleItem>,
                    VALUE_TIMESTAMP_FIELDS.petSchedule,
                    (rows) => { this.store.petScheduleItems = rows; },
                );
                return;
            case "nap":
                this.commitCollection(
                    this.store.petNapRecords,
                    changes as unknown as RecordChanges<PetNapRecord>,
                    VALUE_TIMESTAMP_FIELDS.petNap,
                    (rows) => { this.store.petNapRecords = rows; },
                );
                return;
            case "weight":
                this.commitCollection(
                    this.store.petWeightEntries,
                    changes as unknown as RecordChanges<PetWeightEntry>,
                    VALUE_TIMESTAMP_FIELDS.petWeight,
                    (rows) => { this.store.petWeightEntries = rows; },
                );
                return;
            case "trainingSkill":
                this.commitCollection(
                    this.store.petTrainingSkills,
                    changes as unknown as RecordChanges<PetTrainingSkill>,
                    VALUE_TIMESTAMP_FIELDS.petTrainingSkill,
                    (rows) => { this.store.petTrainingSkills = rows; },
                );
                return;
            case "fixation":
                this.commitCollection(
                    this.store.petFixations,
                    changes as unknown as RecordChanges<PetFixation>,
                    VALUE_TIMESTAMP_FIELDS.petFixation,
                    (rows) => { this.store.petFixations = rows; },
                );
                return;
            case "notableEvent":
                this.commitCollection(
                    this.store.petNotableEvents,
                    changes as unknown as RecordChanges<PetNotableEvent>,
                    VALUE_TIMESTAMP_FIELDS.petNotableEvent,
                    (rows) => { this.store.petNotableEvents = rows; },
                );
                return;
        }
    }

    async loadGoals(): Promise<{ trackers: GoalTracker[]; goals: Goal[]; checkIns: GoalCheckIn[] }> {
        return clone({ trackers: this.store.goalTrackers, goals: this.store.goals, checkIns: this.store.goalCheckIns });
    }

    /** Applies one tracker/goal/check-in batch with the same guards as the staged batch. */
    async applyGoalChanges(changes: GoalChanges): Promise<void> {
        this.writeGoalChanges(changes);
    }

    /** Applies one reviewed Cadence change in a single write, clearing the Built period. */
    async applyGoalCadenceEdit(edit: GoalCadenceEdit): Promise<void> {
        const byId = <T extends { id: string }>(rows: T[]) => Object.fromEntries(rows.map((row): [string, T] => [row.id, row]));
        const changes = cadenceEditChanges(edit, byId(this.store.goalTrackers), byId(this.store.goals), byId(this.store.goalCheckIns));
        this.writeGoalChanges(changes, edit.trackerId);
    }

    async loadGoalCadenceReviews(): Promise<GoalCadenceReview[]> {
        return [];
    }

    async dismissGoalCadenceReview(): Promise<void> {}

    private writeGoalChanges(changes: GoalChanges, resetBuiltFor?: string): void {
        const stamp = nowTimestamp(this.now());
        const currentTrackers = Object.fromEntries(
            this.store.goalTrackers.map((row): [string, GoalTracker] => [row.id, row]),
        );
        const currentGoals = Object.fromEntries(this.store.goals.map((row): [string, Goal] => [row.id, row]));
        const currentCheckIns = Object.fromEntries(
            this.store.goalCheckIns.map((row): [string, GoalCheckIn] => [row.id, row]),
        );
        const trackers = applyRecordChanges(
            currentTrackers,
            changes.trackers ?? {},
            stamp,
            {
                canonicalize: (row) => canonicalizeTimestampFields(row, VALUE_TIMESTAMP_FIELDS.goalTracker),
                stampFor: (id) => goalRowStamp(stamp, currentTrackers[id]?.updatedAt),
            },
        );
        const goals = applyRecordChanges(
            currentGoals,
            changes.goals ?? {},
            stamp,
            {
                canonicalize: (row) => canonicalizeTimestampFields(row, VALUE_TIMESTAMP_FIELDS.goal),
                stampFor: (id) => goalRowStamp(stamp, currentGoals[id]?.updatedAt),
            },
        );
        const checkIns = applyRecordChanges(
            currentCheckIns,
            changes.checkIns ?? {},
            stamp,
            {
                canonicalize: (row) => canonicalizeTimestampFields(row, VALUE_TIMESTAMP_FIELDS.goalCheckIn),
                stampFor: (id) => goalRowStamp(stamp, currentCheckIns[id]?.updatedAt),
            },
        );

        for (const id of trackers.changed.keys()) {
            const tracker = trackers.values[id];
            if (!isGoalTracker(tracker)) throw new RangeError("Invalid goals payload");
            const previous = this.store.goalTrackers.find((row) => row.id === id)?.lastBuiltPeriodStart;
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
            return;
        }
        this.store.goalTrackers = Object.values(trackers.values);
        this.store.goals = Object.values(goals.values);
        this.store.goalCheckIns = Object.values(checkIns.values);
        this.pending += 1;
        this.notify();
    }

    /**
     * Resolves one superseded entry in the fake store. Taking the account's
     * side writes like sync bookkeeping and adds no Pending item; keeping the
     * local side re-stages one Pending item with a local notification.
     */
    async resolveSupersededChange(key: string, resolution: SupersededResolution): Promise<void> {
        const index = this.superseded.findIndex((entry) => entry.key === key);
        if (index === -1) return;
        const entry = this.superseded[index];
        const side = resolution === "use-account" ? entry.accountValue : entry.localValue;
        this.applyMemorySide(entry.entity, entry.id, side);
        this.superseded = this.superseded.filter((item) => item.key !== key);
        if (resolution === "keep-mine") this.pending += 1;
        this.notify(resolution === "use-account" ? "sync" : "local");
    }

    private applyMemorySide(entity: string, id: string | null, side: SupersededSide): void {
        const value = side.kind === "value" ? clone(side.value) : undefined;
        const replaceById = <T>(rows: T[], keyOf: (row: T) => string): T[] => {
            if (id === null) return rows;
            const next = rows.filter((row) => keyOf(row) !== id);
            if (value !== undefined) next.push(value as T);
            return next;
        };
        switch (entity) {
            case "task":
                if (id === null) return;
                if (value === undefined) delete this.store.state.tasks[id];
                else this.store.state.tasks[id] = value as AppStateData["tasks"][string];
                return;
            case "log": {
                if (id === null) return;
                this.store.state.logs = replaceById(this.store.state.logs, (log) => log.id);
                return;
            }
            case "settings":
                if (side.kind === "value") this.store.state.settings = value as Settings;
                return;
            case "timer": {
                if (side.kind === "value") {
                    const slice = value as { active_task: string | null; current_cycle_pomodoros: number; timer: ActiveTimer | null };
                    this.store.state.active_task = slice.active_task;
                    this.store.state.current_cycle_pomodoros = slice.current_cycle_pomodoros;
                    this.store.state.timer = slice.timer;
                }
                return;
            }
            case "pm_project":
            case "pm_task":
            case "pmMeta": {
                if (this.store.pmState === null) {
                    this.store.pmState = { projects: {}, tasks: {}, meta: { initializedAt: new Date(0).toISOString() } };
                }
                if (entity === "pmMeta") {
                    this.store.pmState.meta = value as SyncedPMState["meta"];
                    return;
                }
                if (id === null) return;
                const map = entity === "pm_project" ? this.store.pmState.projects : this.store.pmState.tasks;
                if (value === undefined) delete map[id];
                else (map as Record<string, unknown>)[id] = value;
                return;
            }
            case "habit":
                this.store.habits = replaceById(this.store.habits, (row) => row.id);
                return;
            case "habitCompletion":
                this.store.habitCompletions = replaceById(this.store.habitCompletions, (row) => row.id);
                return;
            case "todo":
                this.store.todos = replaceById(this.store.todos, (row) => row.id);
                return;
            case "todoCompletion":
                this.store.todoCompletions = replaceById(this.store.todoCompletions, (row) => row.id);
                return;
            case "goalTracker":
                this.store.goalTrackers = replaceById(this.store.goalTrackers, (row) => row.id);
                return;
            case "goal":
                this.store.goals = replaceById(this.store.goals, (row) => row.id);
                return;
            case "goalCheckIn":
                this.store.goalCheckIns = replaceById(this.store.goalCheckIns, (row) => row.id);
                return;
            case "petActivity":
                this.store.petActivityRecords = replaceById(this.store.petActivityRecords, (row) => row.id);
                return;
            case "petProfile":
                this.store.petProfile = side.kind === "value" ? value as PetProfile : null;
                return;
            case "petSchedule":
                this.store.petScheduleItems = replaceById(this.store.petScheduleItems, (row) => row.id);
                return;
            case "petNap":
                this.store.petNapRecords = replaceById(this.store.petNapRecords, (row) => row.id);
                return;
            case "energy":
                this.store.energyEntries = replaceById(this.store.energyEntries, (row) => row.work_window_id);
                return;
            case "petWeight":
                this.store.petWeightEntries = replaceById(this.store.petWeightEntries, (row) => row.id);
                return;
            case "petTrainingSkill":
                this.store.petTrainingSkills = replaceById(this.store.petTrainingSkills, (row) => row.id);
                return;
            case "petFixation":
                this.store.petFixations = replaceById(this.store.petFixations, (row) => row.id);
                return;
            case "petNotableEvent":
                this.store.petNotableEvents = replaceById(this.store.petNotableEvents, (row) => row.id);
                return;
        }
    }

    async discardPendingChanges(): Promise<void> {
        this.store.state = cloneAppState(this.baseline.state);
        this.store.pmState = this.baseline.pmState ? clone(this.baseline.pmState) : null;
        this.store.habits = this.baseline.habits.map((habit) => clone(habit));
        this.store.habitCompletions = this.baseline.habitCompletions.map((completion) => clone(completion));
        this.store.todos = this.baseline.todos.map((todo) => clone(todo));
        this.store.todoCompletions = this.baseline.todoCompletions.map((completion) => clone(completion));
        this.store.petActivityRecords = this.baseline.petActivityRecords.map((record) => clone(record));
        this.store.petProfile = this.baseline.petProfile ? clone(this.baseline.petProfile) : null;
        this.store.petScheduleItems = this.baseline.petScheduleItems.map((item) => clone(item));
        this.store.petReminderMarks = this.baseline.petReminderMarks.map((mark) => clone(mark));
        this.store.petNapRecords = this.baseline.petNapRecords.map((nap) => clone(nap));
        this.store.petWeightEntries = this.baseline.petWeightEntries.map((entry) => clone(entry));
        this.store.petTrainingSkills = this.baseline.petTrainingSkills.map((skill) => clone(skill));
        this.store.petFixations = this.baseline.petFixations.map((fixation) => clone(fixation));
        this.store.petNotableEvents = this.baseline.petNotableEvents.map((event) => clone(event));
        this.store.energyEntries = clone(this.baseline.energyEntries);
        this.store.goalTrackers = clone(this.baseline.goalTrackers);
        this.store.goals = clone(this.baseline.goals);
        this.store.goalCheckIns = clone(this.baseline.goalCheckIns);
        this.store.completed = this.baseline.completed;
        this.pending = 0;
        this.superseded = [];
        this.notify();
    }

    pendingCount(): number {
        return this.pending;
    }

    /**
     * The fake has no per-record identity, so each pending step gets one
     * synthetic key; the set size always matches `pendingCount`.
     */
    pendingKeys(): ReadonlySet<string> {
        const keys = new Set<string>();
        for (let index = 0; index < this.pending; index += 1) keys.add(`pending:${index}`);
        return keys;
    }

    /**
     * The fake has no per-record identity, so each synthetic pending key gets a
     * generic name; the list length always matches `pendingCount`.
     */
    pendingItems(): string[] {
        return [...this.pendingKeys()].map((_key, index) => `Pending item ${index + 1}`);
    }

    hasUnsyncedWork(): boolean {
        return this.pending > 0;
    }

    isInitialized(): boolean {
        return true;
    }

    reloadFromStorage(): void {
        this.notify("external");
    }

    subscribe(listener: (event: StoreChangeEvent) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
}

export function makeSharedInMemoryDataAccess(initial?: Partial<AppStateData>, options?: InMemoryDataAccessOptions) {
    const store: InMemoryDataStore = {
        state: {
            tasks: {}, logs: [], settings: { ...DEFAULT_SETTINGS }, active_task: null,
            current_cycle_pomodoros: 0, timer: null, ...(initial ?? {}),
        },
        pmState: null,
        habits: [],
        habitCompletions: [],
        todos: [],
        todoCompletions: [],
        goalTrackers: [],
        goals: [],
        goalCheckIns: [],
        petActivityRecords: [],
        petProfile: null,
        petScheduleItems: [],
        petReminderMarks: [],
        petNapRecords: [],
        petWeightEntries: [], energyEntries: [],
        petTrainingSkills: [],
        petFixations: [],
        petNotableEvents: [],
        completed: false,
    };
    return { store, dataAccess: new InMemoryDataAccess(store, options) };
}

export type { Task };
