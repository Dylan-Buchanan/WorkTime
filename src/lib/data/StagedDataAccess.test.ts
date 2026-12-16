import { emptyPMRecords } from "./staging/types";
import { composeEnergyEntry } from "../energy";
import { describe, expect, it, vi } from "vitest";
import { LocalStagingStore, type StorageLike } from "./staging/LocalStagingStore";
import { StagingStorageError } from "./staging/types";
import type { SyncSnapshot } from "./staging/types";
import { StagedDataAccess } from "./StagedDataAccess";
import { isSurfaceBehind, type SyncExecutor, type SyncOptions, type SyncResult } from "./DataAccess";
import { makeActiveTimer, makeAppState, defaultSettings } from "../../test/mockTauri";
import { applyCompletionWinner, completionRpcPayload } from "./sync/timerCompletions";
import { buildPushPlan, pendingRecordKeys } from "./sync/merge";
import { timerGenerationKey } from "./sync/timerCompletions";
import { canonicalizeTimestampFields, nowTimestamp, strictlyAfter, VALUE_TIMESTAMP_FIELDS } from "./sync/timestamps";
import type { StagedOwnerRecord } from "./staging/types";
import type { RecordChanges } from "./recordChanges";
import { createGoal, createGoalCheckIn, createGoalTracker } from "../goals/factories";
import type {
    ActiveTimer,
    Goal,
    GoalCheckIn,
    GoalTracker,
    Habit,
    HabitCompletion,
    PetActivityRecord,
    PetActivityType,
    PetFixation,
    PetNapRecord,
    PetNotableEvent,
    PetProfile,
    PetReminderMark,
    PetScheduleItem,
    PetTrainingSkill,
    PetWeightEntry,
} from "../../state/types";
import type { Todo, TodoCompletion } from "../todos";
import { seedCollections } from "../../test/seedCollections";

const OWNER_A = "owner-a";
const OWNER_B = "owner-b";

const TASK_T1 = {
    id: "t1",
    name: "Task",
    target_pomodoros: 2,
    completed_pomodoros: 0,
    created_at: "2026-01-01T00:00:00.000000Z",
    completed_at: null,
    break_skips: 0,
    archived: false,
};

function H(id: string, overrides: Partial<Habit> = {}): Habit {
    return {
        id,
        name: `Habit ${id}`,
        description: "",
        color: "#ffffff",
        frequency: "daily",
        position: 0,
        isArchived: false,
        createdAt: "2026-01-01T00:00:00.000000Z",
        updatedAt: "2026-01-01T00:00:00.000000Z",
        ...overrides,
    };
}

function HC(id: string, habitId: string, overrides: Partial<HabitCompletion> = {}): HabitCompletion {
    return {
        id,
        habitId,
        bucket: "2026-01-01",
        createdAt: "2026-01-01T00:00:00.000000Z",
        updatedAt: "2026-01-01T00:00:00.000000Z",
        ...overrides,
    };
}

function TD(id: string, overrides: Partial<Todo> = {}): Todo {
    return { id, title: `Todo ${id}`, rule: null, dueDate: null, estimate: 1, currentTaskId: null, position: 0, isArchived: false,
        createdAt: "2026-01-01T00:00:00.000000Z", updatedAt: "2026-01-01T00:00:00.000000Z", ...overrides };
}

function TC(id: string, todoId: string): TodoCompletion {
    return { id, todoId, bucket: "2026-01-03", createdAt: "2026-01-02T00:00:00.000000Z", updatedAt: "2026-01-02T00:00:00.000000Z" };
}

function PA(id: string, activityType: PetActivityType, overrides: Partial<PetActivityRecord> = {}): PetActivityRecord {
    return {
        id,
        activityType,
        timestamp: "2026-01-01T10:00:00.000000Z",
        createdAt: "2026-01-01T10:00:00.000000Z",
        ...overrides,
    };
}

function PP(id: string, overrides: Partial<PetProfile> = {}): PetProfile {
    return { id, name: "Buddy", birthDate: "2026-07-10", createdAt: "2026-01-01T10:00:00.000000Z", updatedAt: "2026-01-01T10:00:00.000000Z", ...overrides };
}

function PSI(id: string, overrides: Partial<PetScheduleItem> = {}): PetScheduleItem {
    return {
        id,
        activityType: "potty",
        label: `Item ${id}`,
        flexibility: "flexible",
        priority: 0,
        recurrence: { mode: "interval", minMinutes: 60, maxMinutes: 90 },
        isActive: true,
        createdAt: "2026-01-01T10:00:00.000000Z",
        updatedAt: "2026-01-01T10:00:00.000000Z",
        ...overrides,
    };
}

function PRM(id: string, overrides: Partial<PetReminderMark> = {}): PetReminderMark {
    return {
        id,
        itemId: "s1",
        dueAt: "2026-01-01T11:00:00.000000Z",
        remindedAt: "2026-01-01T11:00:00.000000Z",
        ...overrides,
    };
}

function PN(id: string, overrides: Partial<PetNapRecord> = {}): PetNapRecord {
    return { id, start: "2026-01-01T13:00:00.000000Z", end: null, createdAt: "2026-01-01T13:00:00.000000Z", updatedAt: "2026-01-01T13:00:00.000000Z", ...overrides };
}

function PW(id: string, overrides: Partial<PetWeightEntry> = {}): PetWeightEntry {
    return { id, timestamp: "2026-01-01T10:00:00.000000Z", weight: 4.2, createdAt: "2026-01-01T10:00:00.000000Z", updatedAt: "2026-01-01T10:00:00.000000Z", ...overrides };
}

function PK(id: string, overrides: Partial<PetTrainingSkill> = {}): PetTrainingSkill {
    return {
        id,
        label: `Skill ${id}`,
        notes: "",
        status: "introduced",
        resolvedAt: null,
        createdAt: "2026-01-01T10:00:00.000000Z",
        updatedAt: "2026-01-01T10:00:00.000000Z",
        ...overrides,
    };
}

function PF(id: string, overrides: Partial<PetFixation> = {}): PetFixation {
    return {
        id,
        label: `Fixation ${id}`,
        notes: "",
        resolvedAt: null,
        resolutionNote: "",
        createdAt: "2026-01-01T10:00:00.000000Z",
        updatedAt: "2026-01-01T10:00:00.000000Z",
        ...overrides,
    };
}

function PE(id: string, overrides: Partial<PetNotableEvent> = {}): PetNotableEvent {
    return {
        id,
        title: `Event ${id}`,
        notes: "",
        timestamp: "2026-01-01T12:00:00.000000Z",
        createdAt: "2026-01-01T10:00:00.000000Z",
        updatedAt: "2026-01-01T10:00:00.000000Z",
        ...overrides,
    };
}

function throwingStorage(): StorageLike {
    return {
        getItem: () => null,
        setItem: () => {
            throw new Error("QuotaExceededError");
        },
        removeItem: () => {},
    };
}

function makeSyncExecutor(): { executor: SyncExecutor; sync: ReturnType<typeof vi.fn> } {
    const sync = vi.fn<SyncExecutor["sync"]>();
    return { executor: { sync }, sync };
}

/** Seeds an expired work timer whose task is present so completion succeeds. */
async function seedExpiredTimer(store: LocalStagingStore, ownerId: string, timerOverrides: Record<string, unknown> = {}) {
    const timer = makeActiveTimer({
        task_id: "t1",
        started_at: "2026-01-01T00:00:00.000000Z",
        ends_at: "2026-01-01T00:24:59.000000Z",
        planned_secs: 25 * 60,
        ...timerOverrides,
    });
    await store.update(ownerId, (current) => ({
        ...current,
        state: makeAppState({
            tasks: { t1: { ...TASK_T1 } },
            active_task: "t1",
            timer,
        }),
    }));
    return timer;
}

/** An initialized baseline carrying the given timer row. */
function makeBaseline(timer: ActiveTimer | null, overrides: Partial<SyncSnapshot> = {}): SyncSnapshot {
    return {
        tasks: { t1: { value: { ...TASK_T1 }, updatedAt: "2026-01-01T00:00:00.000000Z" } },
        logs: {},
        habits: {},
        habitCompletions: {},
        todos: {},
        todoCompletions: {},
        settings: { value: { ...defaultSettings }, updatedAt: "2026-01-01T00:00:00.000000Z" },
        timerState: {
            value: { active_task: "t1", current_cycle_pomodoros: 0, timer },
            updatedAt: "2026-01-01T00:00:00.000000Z",
            completed: false,
        },
        ...emptyPMRecords(),
        petActivityRecords: {}, petProfile: { value: null, updatedAt: null }, petScheduleItems: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {}, goals: {}, goalUpdatedAt: {}, goalTombstones: {}, goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        petNapRecords: {}, energyEntries: {}, petWeightEntries: {}, petTrainingSkills: {}, petFixations: {}, petNotableEvents: {},
        ...overrides,
    };
}

describe("account marker and Behind (#296)", () => {
    it("reads the marker once through the sync transport and writes nothing", async () => {
        const fetchAccountLastChangedAt = vi.fn<NonNullable<SyncExecutor["fetchAccountLastChangedAt"]>>(
            async () => "2026-01-05T00:00:00.000000Z",
        );
        const sync = vi.fn<SyncExecutor["sync"]>();
        const storage = window.localStorage;
        const store = new LocalStagingStore(storage);
        const listener = vi.fn();
        const data = new StagedDataAccess(OWNER_A, store, { sync, fetchAccountLastChangedAt });
        data.subscribe(listener);
        const setItem = vi.spyOn(Storage.prototype, "setItem");
        try {
            expect(await data.fetchAccountLastChangedAt()).toBe("2026-01-05T00:00:00.000000Z");
        } finally {
            setItem.mockRestore();
        }
        expect(fetchAccountLastChangedAt).toHaveBeenCalledTimes(1);
        expect(sync).not.toHaveBeenCalled();
        expect(setItem).not.toHaveBeenCalled();
        expect(listener).not.toHaveBeenCalled();
    });

    it("reports an unknown marker when the executor cannot read one", async () => {
        const data = new StagedDataAccess(OWNER_A, new LocalStagingStore(window.localStorage), makeSyncExecutor().executor);
        expect(await data.fetchAccountLastChangedAt()).toBeNull();
    });

    it("exposes the last pull time and the superseded journal newest first without counting them", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, makeSyncExecutor().executor);
        const entry = (key: string, supersededAt: string) => ({
            key, entity: key.split(":")[0], id: key.split(":")[1] ?? null,
            localValue: { kind: "value" as const, value: 1 }, accountValue: { kind: "value" as const, value: 2 }, supersededAt,
        });
        expect(data.lastPulledAt()).toBeNull();
        expect(data.supersededChanges()).toEqual([]);
        await store.update(OWNER_A, (record) => ({
            ...record,
            initialized: true,
            lastSynced: makeBaseline(null),
            state: makeAppState({ tasks: { t1: { ...TASK_T1 } }, active_task: "t1", settings: { ...defaultSettings } }),
            lastPulledAt: "2026-01-05T00:00:00.000000Z",
            supersededChanges: {
                "task:t1": entry("task:t1", "2026-01-04T00:00:00.000000Z"),
                settings: entry("settings", "2026-01-05T00:00:00.000000Z"),
            },
        }), { origin: "sync" });
        expect(data.lastPulledAt()).toBe("2026-01-05T00:00:00.000000Z");
        expect(data.supersededChanges().map((change) => change.key)).toEqual(["settings", "task:t1"]);
        expect(data.pendingCount()).toBe(0);
    });

    it("decides Behind by moment, not by text", () => {
        // Same moment in two text forms: not behind.
        expect(isSurfaceBehind("2026-01-05T01:00:00+01:00", "2026-01-05T00:00:00.000000Z")).toBe(false);
        // Text order says behind ("2026-01-05T00:30:00+02:00" > "2026-01-05T00:00..."), the moment is earlier.
        expect(isSurfaceBehind("2026-01-05T00:30:00+02:00", "2026-01-05T00:00:00.000000Z")).toBe(false);
        // Text order says not behind, the moment is later.
        expect(isSurfaceBehind("2026-01-04T23:30:00-02:00", "2026-01-05T00:00:00.000000Z")).toBe(true);
        expect(isSurfaceBehind("2026-01-05T00:00:00.000001Z", "2026-01-05T00:00:00.000000Z")).toBe(true);
        // A Surface that never synced is initializing; an unknown marker proves nothing.
        expect(isSurfaceBehind("2026-01-05T00:00:00.000000Z", null)).toBe(false);
        expect(isSurfaceBehind(null, "2026-01-05T00:00:00.000000Z")).toBe(false);
        expect(isSurfaceBehind("not a time", "2026-01-05T00:00:00.000000Z")).toBe(false);
    });
});

describe("StagedDataAccess", () => {
    it("describes unsynced records from the current staging record", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor);
        await data.createTask("Write report", 1);
        const task = Object.values(store.read(OWNER_A).state.tasks)[0];
        expect(data.describeUnsynced([{ entity: "taskUpserts", id: task.id, reason: "check_violation" }]))
            .toEqual([{ label: "Task 'Write report'", reason: "A value is out of range" }]);
    });

    it.each([false, true])("deferred archive preserves the stored Work owner when paused is %s", async paused => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T00:03:00.000000Z"), createTaskId: () => "t1",
        });
        await data.createTask("Owner", 2);
        await data.setActiveTask("t1");
        await data.startWorkTimer();
        if (paused) await data.pauseTimer();
        const before = store.read(OWNER_A).state;
        expect(await data.archiveDeferredTask("t1")).toEqual({ state: before, value: "owner" });
        expect(store.read(OWNER_A).state).toEqual(before);
        expect(sync).not.toHaveBeenCalled();
    });

    it("deferred archive archives a non-owner without completing it or changing the stored Work timer", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        await store.update(OWNER_A, current => ({ ...current, state: makeAppState({
            tasks: { t1: { ...TASK_T1 }, t2: { ...TASK_T1, id: "t2" } }, active_task: "t2",
            timer: makeActiveTimer({ task_id: "t2" }),
        }) }));
        const data = new StagedDataAccess(OWNER_A, store, executor);
        const before = store.read(OWNER_A).state;
        const result = await data.archiveDeferredTask("t1");
        expect(result.value).toBe("finalized");
        expect(store.read(OWNER_A).state).toEqual({ ...before, tasks: { ...before.tasks, t1: { ...TASK_T1, archived: true } } });
        expect(result.state).toEqual(store.read(OWNER_A).state);
    });

    it("checks deferred archive ownership against the latest store write before the transition runs", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        await store.update(OWNER_A, current => ({ ...current, state: makeAppState({
            tasks: { t1: { ...TASK_T1 }, t2: { ...TASK_T1, id: "t2" } }, active_task: "t2",
            timer: makeActiveTimer({ task_id: "t2" }),
        }) }));
        const data = new StagedDataAccess(OWNER_A, store, executor);
        expect(store.read(OWNER_A).state.timer?.task_id).toBe("t2");
        const update = store.update.bind(store);
        let release!: () => void;
        let entered!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const enteredGate = new Promise<void>(resolve => { entered = resolve; });
        vi.spyOn(store, "update").mockImplementationOnce(async (...args) => {
            entered();
            await gate;
            return update(...args);
        });
        const pending = data.archiveDeferredTask("t1");
        await enteredGate;
        await store.update(OWNER_A, current => ({ ...current, state: {
            ...current.state, active_task: "t1", timer: { ...current.state.timer!, task_id: "t1" },
        } }));
        const latest = store.read(OWNER_A).state;
        release();
        expect(await pending).toEqual({ state: latest, value: "owner" });
        expect(store.read(OWNER_A).state).toEqual(latest);
    });

    it.each([false, true])("deferred finalize preserves the stored Work owner when paused is %s", async paused => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T00:03:00.000000Z"), createTaskId: () => "t1",
        });
        await data.createTask("Owner", 2);
        await data.setActiveTask("t1");
        await data.startWorkTimer();
        if (paused) await data.pauseTimer();
        const before = store.read(OWNER_A).state;
        expect(await data.finalizeDeferredTask("t1")).toEqual({ state: before, value: "owner" });
        expect(store.read(OWNER_A).state).toEqual(before);
        expect(sync).not.toHaveBeenCalled();
    });

    it("deferred finalize finalizes a non-owner and preserves the stored Work timer", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const now = new Date("2026-01-01T00:03:00.000000Z");
        await store.update(OWNER_A, current => ({ ...current, state: makeAppState({
            tasks: { t1: { ...TASK_T1 }, t2: { ...TASK_T1, id: "t2" } }, active_task: "t2",
            timer: makeActiveTimer({ task_id: "t2" }),
        }) }));
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => now });
        const timer = store.read(OWNER_A).state.timer;
        const result = await data.finalizeDeferredTask("t1");
        expect(result.value).toBe("finalized");
        expect(store.read(OWNER_A).state.tasks.t1).toMatchObject({ completed_at: nowTimestamp(now), archived: true });
        expect(result.state).toEqual(store.read(OWNER_A).state);
        expect(store.read(OWNER_A).state.timer).toEqual(timer);
    });

    it("checks deferred finalize ownership against the latest store write before the transition runs", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        await store.update(OWNER_A, current => ({ ...current, state: makeAppState({
            tasks: { t1: { ...TASK_T1 }, t2: { ...TASK_T1, id: "t2" } }, active_task: "t2",
            timer: makeActiveTimer({ task_id: "t2" }),
        }) }));
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T00:03:00.000000Z"),
        });
        // The caller decides t1 is safe to finalize from this earlier snapshot.
        expect(store.read(OWNER_A).state.timer?.task_id).toBe("t2");
        const update = store.update.bind(store);
        let release!: () => void;
        let entered!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const enteredGate = new Promise<void>(resolve => { entered = resolve; });
        vi.spyOn(store, "update").mockImplementationOnce(async (...args) => {
            entered();
            await gate;
            return update(...args);
        });
        const pending = data.finalizeDeferredTask("t1");
        await enteredGate;
        // A separate write takes ownership before the deferred transition reads.
        await store.update(OWNER_A, current => ({ ...current, state: {
            ...current.state, active_task: "t1", timer: { ...current.state.timer!, task_id: "t1" },
        } }));
        const latest = store.read(OWNER_A).state;
        release();
        expect(await pending).toEqual({ state: latest, value: "owner" });
        expect(store.read(OWNER_A).state).toEqual(latest);
        expect(store.read(OWNER_A).state.timer).toMatchObject({ task_id: "t1", paused: false });
    });

    it("completes the Work owner through completeTaskKeepingWindow and keeps the staged window", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const now = new Date("2026-01-01T00:03:00.000000Z");
        const timer = makeActiveTimer({
            task_id: "t1",
            started_at: "2026-01-01T00:00:00.000000Z",
            ends_at: "2026-01-01T00:25:00.000000Z",
            planned_secs: 1500,
            window_started_at: "2026-01-01T00:00:00.000000Z",
        });
        await store.update(OWNER_A, current => ({ ...current, state: makeAppState({
            tasks: { t1: { ...TASK_T1 } }, active_task: "t1", timer,
        }) }));
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => now });

        const result = await data.completeTaskKeepingWindow("t1");

        expect(result.value).toMatchObject({ id: "t1", completed_at: nowTimestamp(now), archived: true });
        const staged = store.read(OWNER_A).state;
        expect(staged.tasks.t1).toMatchObject({ completed_at: nowTimestamp(now), archived: true });
        expect(staged.active_task).toBeNull();
        expect(staged.timer).toEqual(timer);
        expect(result.state).toEqual(staged);
        expect(sync).not.toHaveBeenCalled();

        // A fresh access instance re-reads the persisted staged record unchanged.
        const reloaded = new StagedDataAccess(OWNER_A, store, executor, { now: () => now });
        const fetched = await reloaded.fetchState();
        expect(fetched.state.timer).toEqual(timer);
        expect(fetched.state.tasks.t1).toMatchObject({ completed_at: nowTimestamp(now), archived: true });
        expect(fetched.state.active_task).toBeNull();
    });

    it("rejects completeTaskKeepingWindow for a missing task without staging a write", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor);
        const before = store.read(OWNER_A);

        await expect(data.completeTaskKeepingWindow("missing")).rejects.toThrow(/Task not found/);

        const after = store.read(OWNER_A);
        expect(after.revision).toBe(before.revision);
        expect(after.state).toEqual(before.state);
    });

    it("reviews without writing and stages only the latest keeper and Archived Task in one local update", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, makeSyncExecutor().executor, {
            now: () => new Date("2026-01-01T00:00:00Z"),
        });
        const stamp = "2026-02-01T00:00:00.000000Z";
        const task = {
            id: "a", title: "Plan", projectId: null, status: "Next" as const, priority: "Medium" as const,
            timeSpentMinutes: 25, workedPomos: 1, tags: [], links: [], checklist: [], relatedTo: [],
            sortOrder: 0, isArchived: false, createdAt: stamp, updatedAt: stamp,
        };
        const pm = { ...emptyPMRecords(), pmMeta: { initializedAt: stamp }, pmMetaUpdatedAt: stamp,
            pmTasks: { a: task, b: { ...task, id: "b" }, c: { ...task, id: "c", title: "Other", appTaskId: "t1" } },
            pmTaskUpdatedAt: { a: stamp, b: stamp, c: stamp } };
        await store.update(OWNER_A, current => ({
            ...current, ...pm, initialized: true, lastSynced: makeBaseline(null, pm),
            state: { ...current.state, tasks: { t1: TASK_T1 }, active_task: "t1" }, taskUpdatedAt: { t1: stamp },
            todos: { t: TD("t", { currentTaskId: "t1" }) }, todoUpdatedAt: { t: stamp },
        }));
        const update = vi.spyOn(store, "update");
        const listener = vi.fn();
        data.subscribe(listener);
        const [group] = await data.loadDuplicateGroups();
        expect(update).not.toHaveBeenCalled();
        expect(listener).not.toHaveBeenCalled();
        await store.update(OWNER_A, current => ({ ...current,
            pmTasks: { ...current.pmTasks, b: { ...current.pmTasks.b, workedPomos: 3, timeSpentMinutes: 75 } },
        }));
        const before = store.read(OWNER_A);
        update.mockClear();
        listener.mockClear();
        await data.resolveTaskDuplicate(group.key, "a");
        expect(update).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith(expect.objectContaining({ origin: "local" }));
        const after = store.read(OWNER_A);
        expect(after.pmTasks.a).toMatchObject({ workedPomos: 4, timeSpentMinutes: 100 });
        expect(after.pmTasks.b.isArchived).toBe(true);
        expect(after.pmTasks.c).toEqual(before.pmTasks.c);
        expect(after.pmTaskUpdatedAt).toEqual({ a: strictlyAfter(stamp), b: strictlyAfter(stamp), c: stamp });
        expect(after).toMatchObject({
            pmTaskTombstones: {}, pmMetaUpdatedAt: stamp, state: before.state, taskUpdatedAt: before.taskUpdatedAt,
            todos: before.todos, todoUpdatedAt: before.todoUpdatedAt, lastSynced: before.lastSynced,
        });
        expect(await data.loadDuplicateGroups()).toEqual([]);
        await expect(data.resolveTaskDuplicate(group.key, "b")).rejects.toThrow();
        expect(store.read(OWNER_A)).toEqual(after);
    });

    it("reads a board containing only stored deletions without staging a write", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, makeSyncExecutor().executor);
        expect(await data.loadPMState()).toBeNull();
        await store.update(OWNER_A, current => ({ ...current, pmTaskTombstones: {
            t: { id: "t", deletedAt: "2026-01-01T00:00:00.000000Z" },
        } }));
        const before = store.read(OWNER_A);
        expect(await data.loadPMState()).toEqual({ projects: {}, tasks: {}, meta: {} });
        expect(store.read(OWNER_A)).toEqual(before);
    });

    it("saves a Project Manager edit after its Last-synced Edit time when the working stamp is unreadable", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, makeSyncExecutor().executor, {
            now: () => new Date("2026-01-01T00:00:00.000Z"),
        });
        const accepted = "2026-02-01T00:00:00.000000Z";
        const pmTask = {
            id: "t", title: "Plan", projectId: null, status: "Next" as const, priority: "Medium" as const,
            timeSpentMinutes: 0, tags: [], links: [], checklist: [], relatedTo: [],
            sortOrder: 0, isArchived: false, createdAt: accepted, updatedAt: "2026-01-01T00:00:00.000Z",
        };
        const pm = { ...emptyPMRecords(), pmTasks: { t: pmTask }, pmTaskUpdatedAt: { t: accepted },
            pmMeta: { initializedAt: accepted }, pmMetaUpdatedAt: accepted };
        await store.update(OWNER_A, current => ({ ...current, initialized: true, ...pm,
            pmTaskUpdatedAt: { t: "garbage" }, lastSynced: makeBaseline(null, pm) }));

        const loaded = await data.loadPMState();
        await data.savePMState({ ...loaded!, tasks: { t: { ...loaded!.tasks.t, title: "Edited" } } });

        const record = store.read(OWNER_A);
        expect(record.pmTaskUpdatedAt.t).toBe("2026-02-01T00:00:00.000001Z");
        expect(buildPushPlan(record, new Date("2026-01-01T00:00:00.000Z")).pmTaskUpserts)
            .toEqual([{ value: { ...pmTask, title: "Edited" }, updatedAt: "2026-02-01T00:00:00.000001Z" }]);
        expect([...pendingRecordKeys(record)].filter(key => key.startsWith("pm"))).toEqual(["pm_task:t"]);
    });

    it("executes representative commands locally with zero sync calls", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T00:00:00.000000Z"),
            createTaskId: () => "task-1",
            createLogId: () => "log-1",
        });

        const created = await data.createTask("Local", 2);
        expect(created.value.id).toBe("task-1");
        await data.setActiveTask(created.value.id);
        const started = await data.startWorkTimer();
        expect(started.value.kind).toBe("Work");
        await data.pauseTimer();
        await data.resumeTimer();
        await data.updateSettings({ work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" });
        await data.setTaskTarget(created.value.id, 3);
        await data.finalizeTask(created.value.id);
        await data.savePMState({ projects: {}, tasks: {}, meta: { initializedAt: "2026-01-01T00:00:00.000000Z" } });

        // Every command staged locally; the injected executor was never invoked.
        expect(sync).not.toHaveBeenCalled();
        const record = store.read(OWNER_A);
        expect(record.state.tasks[created.value.id]).toBeDefined();
        expect(record.taskUpdatedAt[created.value.id]).toBe("2026-01-01T00:00:00.000000Z");
        expect(record.pmMeta).toEqual({ initializedAt: "2026-01-01T00:00:00.000000Z" });
        expect(await data.loadPMState()).toEqual({ projects: {}, tasks: {}, meta: { initializedAt: "2026-01-01T00:00:00.000000Z" } });
    });

    it("persists the window remainder and identity through a new access instance", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const task2 = { ...TASK_T1, id: "t2", name: "Task 2" };
        await store.update(OWNER_A, (current) => ({
            ...current,
            state: makeAppState({
                tasks: { t1: { ...TASK_T1 }, t2: task2 },
                active_task: "t1",
                timer: makeActiveTimer({
                    task_id: "t1",
                    started_at: "2026-01-01T00:00:00.000000Z",
                    ends_at: "2026-01-01T00:25:00.000000Z",
                    planned_secs: 1500,
                }),
            }),
        }));
        const first = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T00:10:00.000000Z"),
            createLogId: () => "log-switch",
        });

        await first.setActiveTask("t2");
        expect(store.read(OWNER_A).state.timer).toMatchObject({ task_id: "t2", planned_secs: 900, ends_at: "2026-01-01T00:25:00.000000Z", window_started_at: "2026-01-01T00:00:00.000Z" });

        const reloaded = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T00:10:00.000000Z"),
        });
        await reloaded.setActiveTask("t1");
        expect(store.read(OWNER_A).state.timer).toMatchObject({ task_id: "t1", planned_secs: 900, ends_at: "2026-01-01T00:25:00.000000Z", window_started_at: "2026-01-01T00:00:00.000Z" });
    });

    it("completes a fresh window while keeping the completion journal shape unchanged", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        let now = new Date("2026-01-01T00:00:00.000000Z");
        await store.update(OWNER_A, (current) => ({
            ...current,
            state: makeAppState({
                tasks: { t1: { ...TASK_T1, completed_pomodoros: 0.4 } },
                active_task: "t1",
            }),
        }));
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => now,
            createLogId: () => "log-resumed",
        });
        const started = await data.startWorkTimer();
        expect(started.value.planned_secs).toBe(1500);
        now = new Date("2026-01-01T00:25:00.000000Z");

        expect((await data.completeTimer(started.value)).applied).toBe(true);
        const record = store.read(OWNER_A);
        expect(record.state.tasks.t1.completed_pomodoros).toBe(1.4);
        expect(record.pendingCompletions).toHaveLength(1);
        expect(record.pendingCompletions[0].expectedTimerState).toEqual({
            active_task: "t1",
            current_cycle_pomodoros: 0,
            timer: started.value,
        });
        expect(record.pendingCompletions[0].resultTimerState).toEqual({
            active_task: "t1",
            current_cycle_pomodoros: 1,
            timer: null,
        });
        expect(Object.keys(record.pendingCompletions[0].expectedTimerState).sort()).toEqual([
            "active_task", "current_cycle_pomodoros", "timer",
        ]);
    });

    it("reconciles an expired timer locally once and returns the reconciledTimer shape", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
            createLogId: () => "log-reconciled",
        });
        await seedExpiredTimer(store, OWNER_A);

        const first = await data.fetchState();
        expect(first.reconciledTimer).toEqual({ kind: "Work", taskId: "t1", applied: true });
        expect(first.state.logs).toHaveLength(1);
        expect(first.state.logs[0].id).toBe("log-reconciled");

        // A repeated fetchState must not create a second log for the same generation.
        const second = await data.fetchState();
        expect(second.reconciledTimer).toBeNull();
        expect(store.read(OWNER_A).state.logs).toHaveLength(1);
        expect(sync).not.toHaveBeenCalled();
    });

    it("completes the final estimated pomodoro and starts its break through staged data", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const timer = await seedExpiredTimer(store, OWNER_A);
        await store.update(OWNER_A, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t1: { ...TASK_T1, target_pomodoros: 1 } } },
        }));
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
            createLogId: () => "log-final-estimate",
        });

        const completed = await data.completeTimer(timer);
        expect(completed.applied).toBe(true);
        expect(completed.state.tasks.t1.completed_pomodoros).toBe(1);
        expect(completed.state.active_task).toBe("t1");
        const breakResult = await data.startBreakTimer();
        expect(breakResult.state.timer?.kind).toBe("ShortBreak");
        expect(store.read(OWNER_A).pendingCompletions).toHaveLength(1);
    });

    it("clears an already completed expired generation without counting it again", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const timer = await seedExpiredTimer(store, OWNER_A);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
            createLogId: () => "log-once",
        });
        await data.completeTimer(timer);
        await store.update(OWNER_A, (current) => ({
            ...current,
            state: { ...current.state, timer },
        }));

        const repaired = await data.fetchState();
        expect(repaired.reconciledTimer).toEqual({ kind: "Work", taskId: "t1", applied: false });
        expect(repaired.state.timer).toBeNull();
        expect(repaired.state.tasks.t1.completed_pomodoros).toBe(1);
        expect(repaired.state.logs).toHaveLength(1);
        expect(store.read(OWNER_A).pendingCompletions).toHaveLength(1);
        expect((await data.fetchState()).reconciledTimer).toBeNull();
    });

    it("uses the completion journal when a stale timer also resets the completion guard", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const timer = await seedExpiredTimer(store, OWNER_A);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
            createLogId: () => "log-once",
        });
        await data.completeTimer(timer);
        await store.update(OWNER_A, (current) => ({
            ...current,
            timerCompleted: false,
            state: { ...current.state, timer },
        }));

        const repaired = await data.fetchState();
        expect(repaired.reconciledTimer?.applied).toBe(false);
        expect(repaired.state.timer).toBeNull();
        expect(repaired.state.tasks.t1.completed_pomodoros).toBe(1);
        expect(repaired.state.logs).toHaveLength(1);
        expect(store.read(OWNER_A).timerCompleted).toBe(true);
    });

    it("returns applied=false for a completion race loser without adding a second log", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
            createLogId: () => "log-winner",
        });
        const timer = await seedExpiredTimer(store, OWNER_A);

        const winner = await data.completeTimer(timer);
        expect(winner.applied).toBe(true);

        const loser = await data.completeTimer(timer);
        expect(loser.applied).toBe(false);

        const mismatched = makeActiveTimer({ task_id: "t1", ends_at: "2026-01-01T01:30:00.000000Z" });
        expect((await data.completeTimer(mismatched)).applied).toBe(false);

        expect(store.read(OWNER_A).state.logs).toHaveLength(1);
    });

    it("journals an exact completion record and rejects same-generation replay", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
            createLogId: () => "log-journal",
        });
        const timer = await seedExpiredTimer(store, OWNER_A);
        const completion = await data.completeTimer(timer);
        expect(completion.applied).toBe(true);

        const record = store.read(OWNER_A);
        expect(record.pendingCompletions).toHaveLength(1);
        const entry = record.pendingCompletions[0];
        expect(entry.generationKey).toBe(timerGenerationKey(timer));
        expect(entry.sequence).toBe(1);
        expect(entry.expectedTimer).toEqual(timer);
        expect(entry.expectedTimerState).toEqual({ active_task: "t1", current_cycle_pomodoros: 0, timer });
        expect(entry.resultTimerState).toEqual({ active_task: "t1", current_cycle_pomodoros: 1, timer: null });
        expect(entry.taskBefore).toEqual({ ...TASK_T1 });
        expect(entry.taskAfter?.completed_pomodoros).toBe(1);
        expect(entry.log.id).toBe("log-journal");
        expect(entry.localOnlyGeneration).toBe(true); // no baseline observed yet
        expect(entry.completedAt).toBe("2026-01-01T01:00:00.000000Z");

        // A same-generation replay is rejected and creates no second log or entry.
        const replay = await data.completeTimer(timer);
        expect(replay.applied).toBe(false);
        const after = store.read(OWNER_A);
        expect(after.state.logs).toHaveLength(1);
        expect(after.pendingCompletions).toHaveLength(1);
    });

    it("keeps a single winner when two staged access instances share one store", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const first = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
            createLogId: () => "log-winner",
        });
        const second = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
            createLogId: () => "log-loser",
        });
        const timer = await seedExpiredTimer(store, OWNER_A);

        expect((await first.completeTimer(timer)).applied).toBe(true);
        expect((await second.completeTimer(timer)).applied).toBe(false);
        const record = store.read(OWNER_A);
        expect(record.state.logs).toHaveLength(1);
        expect(record.state.logs[0].id).toBe("log-winner");
        expect(record.pendingCompletions).toHaveLength(1);
    });

    it("records localOnlyGeneration only when the expected timer is not the last synced timer", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const timer = makeActiveTimer({
            task_id: "t1",
            started_at: "2026-01-01T00:00:00.000000Z",
            ends_at: "2026-01-01T00:24:59.000000Z",
            planned_secs: 25 * 60,
        });
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            lastSynced: makeBaseline(timer),
            state: makeAppState({ tasks: { t1: { ...TASK_T1 } }, active_task: "t1", timer }),
        }));
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
        });

        await data.completeTimer(timer);
        expect(store.read(OWNER_A).pendingCompletions[0].localOnlyGeneration).toBe(false);

        // A different local generation that is absent from the baseline is local-only.
        const other = makeActiveTimer({
            task_id: "t1",
            started_at: "2026-01-01T00:50:00.000000Z",
            ends_at: "2026-01-01T00:59:00.000000Z",
            planned_secs: 25 * 60,
        });
        await store.update(OWNER_A, (current) => ({
            ...current,
            timerCompleted: false,
            state: { ...current.state, current_cycle_pomodoros: 1, timer: other },
        }));
        await data.completeTimer(other);
        const entries = store.read(OWNER_A).pendingCompletions;
        expect(entries).toHaveLength(2);
        expect(entries[1].localOnlyGeneration).toBe(true);
    });

    it("orders multiple chronological completions and preserves unresolved entries when a new timer starts", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        let logCounter = 0;
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
            createLogId: () => `log-${++logCounter}`,
        });
        const work = await seedExpiredTimer(store, OWNER_A);
        await data.completeTimer(work);

        // Starting a break generation resets the guard but not the journal.
        await data.startBreakTimer();
        expect(store.read(OWNER_A).pendingCompletions).toHaveLength(1);
        expect(store.read(OWNER_A).timerCompleted).toBe(false);

        // Let the break timer expire and complete it as a second journal entry.
        const breakTimer = store.read(OWNER_A).state.timer!;
        const expired = { ...breakTimer, ends_at: "2026-01-01T00:59:00.000000Z" };
        await store.update(OWNER_A, (current) => ({ ...current, state: { ...current.state, timer: expired } }));
        const result = await data.completeTimer(expired);
        expect(result.applied).toBe(true);

        const entries = store.read(OWNER_A).pendingCompletions;
        expect(entries.map((entry) => entry.sequence)).toEqual([1, 2]);
        expect(entries[0].log.id).toBe("log-1");
        expect(entries[0].taskAfter).not.toBeNull();
        expect(entries[1].log.id).toBe("log-2");
        expect(entries[1].log.was_break).toBe(true);
        expect(entries[1].taskBefore).toBeNull();
        expect(entries[1].taskAfter).toBeNull();
    });

    it("stages task and log deletes with timestamped tombstones", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        await store.update(OWNER_A, (current) => ({
            ...current,
            state: makeAppState({
                tasks: { t1: { ...TASK_T1 } },
                logs: [{ id: "log-1", task_id: "t1", duration_minutes: 25, finished_at: "2026-01-01T00:25:00.000000Z", was_break: false, break_skipped: false }],
            }),
        }));
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-02T00:00:00.000000Z"),
        });

        await data.deleteTask("t1");
        let record = store.read(OWNER_A);
        expect(record.state.tasks.t1).toBeUndefined();
        expect(record.taskTombstones.t1).toEqual({ id: "t1", deletedAt: "2026-01-02T00:00:00.000000Z" });
        expect(record.taskUpdatedAt.t1).toBeUndefined();

        await data.deletePomodoroLog("log-1");
        record = store.read(OWNER_A);
        expect(record.state.logs).toHaveLength(0);
        expect(record.logTombstones["log-1"]).toEqual({ id: "log-1", deletedAt: "2026-01-02T00:00:00.000000Z" });
    });

    it("reset stages a full wipe, clears task/log staging, and preserves PM and habits", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-03T00:00:00.000000Z"),
            createTaskId: () => "task-1",
        });
        await data.savePMState({ projects: {}, tasks: {}, meta: { initializedAt: "pm-time" } });
        await seedCollections(data, { habits: [H("h1", { name: "Survivor habit" })], habitCompletions: [HC("c1", "h1", { bucket: "2026-01-02" })] });
        await data.createTask("Doomed", 1);

        const result = await data.resetAppState();
        const record = store.read(OWNER_A);

        expect(result.state).toEqual(makeAppState());
        expect(record.state).toEqual(makeAppState());
        expect(record.fullWipe).toEqual({ createdAt: "2026-01-03T00:00:00.000000Z" });
        expect(record.timerCompleted).toBe(false);
        expect(record.taskUpdatedAt).toEqual({});
        expect(record.settingsUpdatedAt).toBeNull();
        expect(record.timerUpdatedAt).toBeNull();
        expect(record.taskTombstones).toEqual({});
        expect(record.logTombstones).toEqual({});
        expect(record.pendingCompletions).toEqual([]);

        // Project Manager metadata and its Edit time survive the wipe untouched.
        expect(await data.loadPMState()).toEqual({ projects: {}, tasks: {}, meta: { initializedAt: "pm-time" } });
        expect(record.pmMetaUpdatedAt).toBe("2026-01-03T00:00:00.000000Z");

        // Habits and completions are outside the wipe scope and survive too.
        expect(record.habits.h1.name).toBe("Survivor habit");
        expect(record.habitCompletions.c1.bucket).toBe("2026-01-02");
        expect(await data.loadHabits()).toEqual({
            // The batch write boundary owns the value-carried Edit time.
            habits: [{ ...H("h1", { name: "Survivor habit" }), updatedAt: "2026-01-03T00:00:00.000000Z" }],
            completions: [{ ...HC("c1", "h1", { bucket: "2026-01-02" }), updatedAt: "2026-01-03T00:00:00.000000Z" }],
        });
    });

    it("stages habit and completion batches with stamps, tombstones, and zero network calls", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-02T00:00:00.000000Z"),
        });

        // Baseline already carries h1/c1 so unchanged rows never re-stamp.
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            lastSynced: makeBaseline(null, {
                habits: { h1: { value: H("h1", { name: "Original" }), updatedAt: "2026-01-01T00:00:00.000000Z" } },
                habitCompletions: { c1: HC("c1", "h1") },
            }),
            habits: { h1: H("h1", { name: "Original" }) },
            habitCompletions: { c1: HC("c1", "h1") },
        }));

        await seedCollections(data, { habits: [
                H("h1", { name: "Changed" }), // changed -> fresh stamp
                H("h2", { name: "New" }),     // new -> stamp
            ], habitCompletions: [
                HC("c1", "h1"),                          // unchanged -> kept, no tombstone
                HC("c2", "h1", { bucket: "2026-01-03" }), // new
            ] });

        const record = store.read(OWNER_A);
        expect(sync).not.toHaveBeenCalled();
        expect(record.habits.h1.name).toBe("Changed");
        expect(record.habits.h2.name).toBe("New");
        expect(record.habitUpdatedAt.h1).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.habitUpdatedAt.h2).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.habitCompletions.c2.bucket).toBe("2026-01-03");
        expect(record.habitTombstones).toEqual({});
        expect(record.habitCompletionTombstones).toEqual({});

        // Explicit deletes stage id-keyed tombstones and clear stamps; deleting
        // a habit also removes its completions with the parent as provenance.
        await data.applyHabitChanges({ habits: { delete: ["h1", "h2"] } });
        const removed = store.read(OWNER_A);
        expect(removed.habits).toEqual({});
        expect(removed.habitCompletions).toEqual({});
        expect(removed.habitUpdatedAt).toEqual({});
        expect(removed.habitTombstones.h1).toEqual({ id: "h1", deletedAt: "2026-01-02T00:00:00.000000Z" });
        expect(removed.habitTombstones.h2).toEqual({ id: "h2", deletedAt: "2026-01-02T00:00:00.000000Z" });
        expect(removed.habitCompletionTombstones.c1).toEqual({ id: "c1", deletedAt: "2026-01-02T00:00:00.000000Z", habitId: "h1" });
        expect(removed.habitCompletionTombstones.c2).toEqual({ id: "c2", deletedAt: "2026-01-02T00:00:00.000000Z", habitId: "h1" });

        // Reintroducing an id clears its tombstone and re-stamps it.
        await seedCollections(data, { habits: [H("h1", { name: "Back" })], habitCompletions: [HC("c1", "h1")] });
        const back = store.read(OWNER_A);
        expect(back.habits.h1.name).toBe("Back");
        expect(back.habitTombstones.h1).toBeUndefined();
        expect(back.habitUpdatedAt.h1).toBe("2026-01-02T00:00:00.000000Z");
        expect(back.habitCompletions.c1).toBeDefined();
        expect(back.habitCompletionTombstones.c1).toBeUndefined();

        // loadHabits returns fresh clones so callers cannot mutate the store.
        const loaded = await data.loadHabits();
        expect(loaded.habits.map((habit) => habit.id)).toEqual(["h1"]);
        expect(loaded.completions.map((completion) => completion.id)).toEqual(["c1"]);
        loaded.habits[0].name = "mutated";
        expect((await data.loadHabits()).habits[0].name).toBe("Back");
    });

    it("stages pet activity saves with stamps, tombstones, and zero network calls", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-02T00:00:00.000000Z"),
        });

        await seedCollections(data, { petActivity: [PA("pa1", "potty"), PA("pa2", "training", { durationMinutes: 10 })] });
        let record = store.read(OWNER_A);
        expect(sync).not.toHaveBeenCalled();
        expect(record.petActivityRecords.pa1.activityType).toBe("potty");
        expect(record.petActivityRecords.pa2.durationMinutes).toBe(10);
        expect(record.petActivityUpdatedAt.pa1).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.petActivityUpdatedAt.pa2).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.petActivityTombstones).toEqual({});

        // An identical create writes nothing; an explicit delete stages the
        // id-keyed tombstone and a re-create clears it.
        await seedCollections(data, { petActivity: [PA("pa1", "potty")] });
        record = store.read(OWNER_A);
        expect(record.petActivityUpdatedAt.pa1).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.petActivityUpdatedAt.pa2).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.petActivityTombstones).toEqual({});

        await data.applyPetActivityChanges({ delete: ["pa2"] });
        record = store.read(OWNER_A);
        expect(record.petActivityUpdatedAt.pa2).toBeUndefined();
        expect(record.petActivityTombstones.pa2).toEqual({ id: "pa2", deletedAt: "2026-01-02T00:00:00.000000Z" });

        // Reintroducing an id clears its tombstone.
        await seedCollections(data, { petActivity: [PA("pa2", "training")] });
        record = store.read(OWNER_A);
        expect(record.petActivityTombstones.pa2).toBeUndefined();

        // loadPetActivityRecords returns fresh clones.
        const loaded = await data.loadPetActivityRecords();
        loaded[0].activityType = "feeding";
        const reloaded = await data.loadPetActivityRecords();
        expect(reloaded.find((entry) => entry.id === loaded[0].id)?.activityType).not.toBe("feeding");
    });

    it("stages pet profile saves with stamps and never syncs", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        let current = new Date("2026-01-02T00:00:00.000000Z");
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => current });

        expect(await data.loadPetProfile()).toBeNull();

        await data.savePetProfile(PP("p1"));
        let record = store.read(OWNER_A);
        expect(sync).not.toHaveBeenCalled();
        expect(record.petProfile?.name).toBe("Buddy");
        expect(record.petProfileUpdatedAt).toBe("2026-01-02T00:00:00.000000Z");

        // An unchanged profile keeps its stamp; a changed one is re-stamped.
        await data.savePetProfile(PP("p1"));
        record = store.read(OWNER_A);
        expect(record.petProfileUpdatedAt).toBe("2026-01-02T00:00:00.000000Z");
        current = new Date("2026-01-02T01:00:00.000000Z");
        await data.savePetProfile(PP("p1", { name: "Buddy II" }));
        record = store.read(OWNER_A);
        expect(record.petProfile?.name).toBe("Buddy II");
        expect(record.petProfileUpdatedAt).toBe("2026-01-02T01:00:00.000000Z");

        // Clearing the profile records an LWW tombstone; re-adding clears it.
        current = new Date("2026-01-02T02:00:00.000000Z");
        await data.savePetProfile(null);
        record = store.read(OWNER_A);
        expect(record.petProfile).toBeNull();
        expect(record.petProfileUpdatedAt).toBeNull();
        expect(record.petProfileTombstone).toEqual({ id: "p1", deletedAt: "2026-01-02T02:00:00.000000Z" });
        expect(await data.loadPetProfile()).toBeNull();
        current = new Date("2026-01-02T03:00:00.000000Z");
        await data.savePetProfile(PP("p1", { name: "Buddy III" }));
        record = store.read(OWNER_A);
        expect(record.petProfileTombstone).toBeNull();
        expect(record.petProfileUpdatedAt).toBe("2026-01-02T03:00:00.000000Z");
    });

    it("stages pet schedule/nap/weight collections with stamps and tombstones", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-02T00:00:00.000000Z"),
        });

        await seedCollections(data, { petSchedule: [PSI("s1", { durationMinutes: 10 }), PSI("s2", { activityType: "training" })] });
        await seedCollections(data, { petNaps: [PN("n1", { end: "2026-01-01T13:40:00.000000Z" })] });
        await seedCollections(data, { petWeights: [PW("w1")] });

        let record = store.read(OWNER_A);
        expect(sync).not.toHaveBeenCalled();
        expect(record.petScheduleItems.s1.label).toBe("Item s1");
        expect(record.petScheduleItems.s1.durationMinutes).toBe(10);
        expect(record.petScheduleUpdatedAt.s1).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.petScheduleTombstones).toEqual({});
        expect(record.petNapRecords.n1.end).toBe("2026-01-01T13:40:00.000000Z");
        expect(record.petNapUpdatedAt.n1).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.petWeightEntries.w1.weight).toBe(4.2);
        expect(record.petWeightUpdatedAt.w1).toBe("2026-01-02T00:00:00.000000Z");

        // Explicit deletes stage id-keyed tombstones; re-adding clears them.
        await data.applyPetCollectionChanges("schedule", { delete: ["s2"] });
        record = store.read(OWNER_A);
        expect(record.petScheduleUpdatedAt.s2).toBeUndefined();
        expect(record.petScheduleTombstones.s2).toEqual({ id: "s2", deletedAt: "2026-01-02T00:00:00.000000Z" });
        await seedCollections(data, { petSchedule: [PSI("s1", { durationMinutes: 10 }), PSI("s2")] });
        record = store.read(OWNER_A);
        expect(record.petScheduleTombstones.s2).toBeUndefined();
        await data.applyPetCollectionChanges("nap", { delete: ["n1"] });
        await data.applyPetCollectionChanges("weight", { delete: ["w1"] });
        record = store.read(OWNER_A);
        expect(record.petNapTombstones.n1).toEqual({ id: "n1", deletedAt: "2026-01-02T00:00:00.000000Z" });
        expect(record.petWeightTombstones.w1).toEqual({ id: "w1", deletedAt: "2026-01-02T00:00:00.000000Z" });
        await seedCollections(data, { petNaps: [PN("n1")] });
        await seedCollections(data, { petWeights: [PW("w1")] });
        record = store.read(OWNER_A);
        expect(record.petNapTombstones.n1).toBeUndefined();
        expect(record.petWeightTombstones.w1).toBeUndefined();

        // loadPet* returns fresh clones.
        const items = await data.loadPetScheduleItems();
        expect(items.find((entry) => entry.id === "s1")?.durationMinutes).toBe(10);
        items[0].label = "Mutated";
        expect((await data.loadPetScheduleItems()).find((entry) => entry.id === items[0].id)?.label).not.toBe("Mutated");
        const naps = await data.loadPetNapRecords();
        naps[0].end = "2026-01-01T23:59:00.000000Z";
        expect((await data.loadPetNapRecords())[0].end).not.toBe("2026-01-01T23:59:00.000000Z");
        const weights = await data.loadPetWeightEntries();
        weights[0].weight = 99;
        expect((await data.loadPetWeightEntries())[0].weight).not.toBe(99);
    });

    it("round-trips skill tags and occurrence attribution and restages a tag-only change", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        let current = new Date("2026-01-02T00:00:00.000000Z");
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => current });

        const reference = { scheduleItemId: "training", scheduleOccurrenceStart: "2026-01-01T08:00:00.000000Z" };
        await seedCollections(data, { petActivity: [PA("pa1", "training", { skillIds: ["sit", "unknown"], ...reference })] });
        expect((await data.loadPetActivityRecords())[0].skillIds).toEqual(["sit", "unknown"]);
        const reloaded = new StagedDataAccess(OWNER_A, new LocalStagingStore(window.localStorage), executor);
        expect((await reloaded.loadPetActivityRecords())[0]).toMatchObject(reference);
        expect(store.read(OWNER_A).petActivityUpdatedAt.pa1).toBe(nowTimestamp(current));

        current = new Date("2026-01-03T00:00:00.000000Z");
        await seedCollections(data, { petActivity: [PA("pa1", "training", { skillIds: ["stay"], ...reference })] });
        expect(store.read(OWNER_A).petActivityRecords.pa1.skillIds).toEqual(["stay"]);
        expect(store.read(OWNER_A).petActivityRecords.pa1).toMatchObject(reference);
        expect(store.read(OWNER_A).petActivityUpdatedAt.pa1).toBe(nowTimestamp(current));
    });

    it("persists owner-local pet reminder marks without syncing", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor);

        await data.savePetReminderMarks([PRM("s1:2026-01-01T11:00:00.000000Z")]);
        expect(sync).not.toHaveBeenCalled();
        expect(store.read(OWNER_A).petReminderMarks["s1:2026-01-01T11:00:00.000000Z"]?.itemId).toBe("s1");

        await data.savePetReminderMarks([PRM("s1:2026-01-02T11:00:00.000000Z", { dueAt: "2026-01-02T11:00:00.000000Z" })]);
        expect(Object.keys(store.read(OWNER_A).petReminderMarks)).toHaveLength(2);

        const loaded = await data.loadPetReminderMarks();
        loaded[0].itemId = "mutated";
        expect((await data.loadPetReminderMarks())[0].itemId).toBe("s1");
    });

    it("stages training skill and fixation collections with stamps and tombstones", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-02T00:00:00.000000Z"),
        });

        await seedCollections(data, { petTrainingSkills: [PK("k1"), PK("k2", { status: "reliable" })] });
        await seedCollections(data, { petFixations: [PF("f1"), PF("f2", { resolvedAt: "2026-01-01T00:00:00.000000Z", resolutionNote: "grew out of it" })] });

        let record = store.read(OWNER_A);
        expect(sync).not.toHaveBeenCalled();
        expect(record.petTrainingSkills.k1.status).toBe("introduced");
        expect(record.petTrainingSkills.k2.status).toBe("reliable");
        expect(record.petTrainingSkillUpdatedAt.k1).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.petTrainingSkillTombstones).toEqual({});
        expect(record.petFixations.f2.resolutionNote).toBe("grew out of it");
        expect(record.petFixationUpdatedAt.f1).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.petFixationTombstones).toEqual({});

        // Explicit deletes stage id-keyed tombstones; re-adding clears them.
        await data.applyPetCollectionChanges("trainingSkill", { delete: ["k2"] });
        await data.applyPetCollectionChanges("fixation", { delete: ["f2"] });
        record = store.read(OWNER_A);
        expect(record.petTrainingSkillTombstones.k2).toEqual({ id: "k2", deletedAt: "2026-01-02T00:00:00.000000Z" });
        expect(record.petFixationTombstones.f2).toEqual({ id: "f2", deletedAt: "2026-01-02T00:00:00.000000Z" });
        await seedCollections(data, { petTrainingSkills: [PK("k1"), PK("k2")] });
        await seedCollections(data, { petFixations: [PF("f1"), PF("f2")] });
        record = store.read(OWNER_A);
        expect(record.petTrainingSkillTombstones.k2).toBeUndefined();
        expect(record.petFixationTombstones.f2).toBeUndefined();

        // loadPet* returns fresh clones.
        const skills = await data.loadPetTrainingSkills();
        skills[0].status = "reliable";
        expect((await data.loadPetTrainingSkills())[0].status).not.toBe("reliable");
        const fixations = await data.loadPetFixations();
        fixations[0].label = "Mutated";
        expect((await data.loadPetFixations())[0].label).not.toBe("Mutated");
    });

    it("stages the notable event collection with stamps and tombstones", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-02T00:00:00.000000Z"),
        });

        await seedCollections(data, { petNotableEvents: [PE("e1"), PE("e2", { title: "First wag" })] });
        let record = store.read(OWNER_A);
        expect(sync).not.toHaveBeenCalled();
        expect(record.petNotableEvents.e2.title).toBe("First wag");
        expect(record.petNotableEventUpdatedAt.e1).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.petNotableEventUpdatedAt.e2).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.petNotableEventTombstones).toEqual({});

        // An explicit delete stages the id-keyed tombstone; a re-create clears it.
        await data.applyPetCollectionChanges("notableEvent", { delete: ["e2"] });
        record = store.read(OWNER_A);
        expect(record.petNotableEventUpdatedAt.e2).toBeUndefined();
        expect(record.petNotableEventTombstones.e2).toEqual({ id: "e2", deletedAt: "2026-01-02T00:00:00.000000Z" });
        await seedCollections(data, { petNotableEvents: [PE("e1"), PE("e2")] });
        record = store.read(OWNER_A);
        expect(record.petNotableEventTombstones.e2).toBeUndefined();

        // loadPetNotableEvents returns fresh clones.
        const events = await data.loadPetNotableEvents();
        events[0].title = "Mutated";
        expect((await data.loadPetNotableEvents()).find((entry) => entry.id === events[0].id)?.title).not.toBe(
            "Mutated",
        );
    });

    it("records cascade provenance only when a completion is removed with its habit", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-02T00:00:00.000000Z"),
        });

        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            lastSynced: makeBaseline(null, {
                habits: { h1: { value: H("h1", { name: "Original" }), updatedAt: "2026-01-01T00:00:00.000000Z" } },
                habitCompletions: { c1: HC("c1", "h1") },
            }),
            habits: { h1: H("h1", { name: "Original" }) },
            habitCompletions: { c1: HC("c1", "h1") },
        }));

        // Unchecking one completion while the habit stays in the store is an
        // individual delete with no cascade provenance.
        await data.applyHabitChanges({ completions: { delete: ["c1"] } });
        const unchecked = store.read(OWNER_A);
        expect(unchecked.habitCompletionTombstones.c1).toEqual({
            id: "c1",
            deletedAt: "2026-01-02T00:00:00.000000Z",
        });
        expect(unchecked.habitTombstones.h1).toBeUndefined();

        // Deleting the habit later does not retroactively tag the already-staged
        // uncheck: the completion was removed while the habit was still live, so
        // its tombstone must stay an unconditional identity delete even if the
        // habit is revived by another device.
        await data.applyHabitChanges({ habits: { delete: ["h1"] } });
        const deleted = store.read(OWNER_A);
        expect(deleted.habitTombstones.h1).toEqual({ id: "h1", deletedAt: "2026-01-02T00:00:00.000000Z" });
        expect(deleted.habitCompletionTombstones.c1).toEqual({
            id: "c1",
            deletedAt: "2026-01-02T00:00:00.000000Z",
        });
    });

    it("stages to-do upserts and tombstones without network access", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date("2026-01-02T00:00:00.000000Z") });
        await seedCollections(data, { todos: [TD("todo-1", { dueDate: "2026-01-03" })], todoCompletions: [TC("completion-1", "todo-1")] });
        expect(sync).not.toHaveBeenCalled();
        expect(store.read(OWNER_A).todoUpdatedAt["todo-1"]).toBe("2026-01-02T00:00:00.000000Z");
        const loaded = await data.loadTodos();
        expect(loaded.completions).toEqual([TC("completion-1", "todo-1")]);
        loaded.todos[0].title = "mutated";
        expect((await data.loadTodos()).todos[0].title).toBe("Todo todo-1");

        await data.applyTodoChanges({ todos: { delete: ["todo-1"] } });
        expect(store.read(OWNER_A).todoTombstones["todo-1"]).toEqual({
            id: "todo-1", deletedAt: "2026-01-02T00:00:00.000000Z",
        });
    });

    it("isolates owners sharing one store and reads local writes immediately", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const a = new StagedDataAccess(OWNER_A, store, executor, { createTaskId: () => "task-a" });
        const b = new StagedDataAccess(OWNER_B, store, executor, { createTaskId: () => "task-b" });

        await a.createTask("For A", 1);
        expect(Object.keys(store.read(OWNER_B).state.tasks)).toHaveLength(0);

        const fetched = await a.fetchState();
        expect(fetched.state.tasks["task-a"].name).toBe("For A");

        await b.savePMState({ projects: {}, tasks: {}, meta: { initializedAt: "b" } });
        expect(await a.loadPMState()).toBeNull();
        expect(await b.loadPMState()).toEqual({ projects: {}, tasks: {}, meta: { initializedAt: "b" } });
    });

    it("uses the injected clock for stamps and retains UUIDs from factories", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-04T05:06:07.000000Z"),
            createTaskId: () => "task-fixed",
            createLogId: () => "log-fixed",
        });

        const created = await data.createTask("Stamped", 2);
        const record = store.read(OWNER_A);
        expect(created.value.id).toBe("task-fixed");
        expect(record.state.tasks["task-fixed"].created_at).toBe("2026-01-04T05:06:07.000000Z");
        expect(record.taskUpdatedAt["task-fixed"]).toBe("2026-01-04T05:06:07.000000Z");

        const timer = await seedExpiredTimer(store, OWNER_A, { ends_at: "2026-01-04T05:06:06.000000Z" });
        await data.completeTimer(timer);
        const after = store.read(OWNER_A);
        expect(after.state.logs[0].id).toBe("log-fixed");
        expect(after.timerCompleted).toBe(true);
        expect(after.timerUpdatedAt).toBe("2026-01-04T05:06:07.000000Z");
        expect(after.taskUpdatedAt.t1).toBe("2026-01-04T05:06:07.000000Z");
    });

    it("canonicalizes value timestamps and write stamps at the staging boundary", async () => {
        const { executor, sync } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-04T05:06:07.123Z"),
        });

        await seedCollections(data, { habits: [H("h1", {
            createdAt: "2026-01-01T00:00:00+00:00",
            updatedAt: "2026-01-02T03:04:05.12+00:00",
        })] });
        await seedCollections(data, { todos: [TD("td1", {
            dueDate: "2026-01-07",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-02T03:04:05.123+00:00",
        })] });

        const record = store.read(OWNER_A);
        expect(record.habits.h1.createdAt).toBe("2026-01-01T00:00:00.000000Z");
        // The batch write owns the value-carried Edit time, so it is the write stamp.
        expect(record.habits.h1.updatedAt).toBe("2026-01-04T05:06:07.123000Z");
        expect(record.habitUpdatedAt.h1).toBe("2026-01-04T05:06:07.123000Z");
        expect(record.todos.td1.createdAt).toBe("2026-01-01T00:00:00.000000Z");
        expect(record.todos.td1.updatedAt).toBe("2026-01-04T05:06:07.123000Z");
        // Date-only fields are never treated as timestamps.
        expect(record.todos.td1.dueDate).toBe("2026-01-07");
        expect(record.todoUpdatedAt.td1).toBe("2026-01-04T05:06:07.123000Z");
        expect(sync).not.toHaveBeenCalled();
    });

    it("notifies subscribers after local commands", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor);
        const listener = vi.fn();
        const unsubscribe = data.subscribe(listener);

        await data.createTask("Notify", 1);
        expect(listener).toHaveBeenCalledTimes(1);

        unsubscribe();
        await data.createTask("Again", 1);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it("exposes pending keys and notifies cross-tab reloads as external", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor);
        const events: string[] = [];
        data.subscribe((event) => events.push(event.origin));

        await data.createTask("Notify", 1);
        expect(events).toEqual(["local"]);
        expect(data.pendingKeys().size).toBe(data.pendingCount());
        expect([...data.pendingKeys()]).toEqual([...store.pendingKeys(OWNER_A)]);

        data.reloadFromStorage();
        expect(events).toEqual(["local", "external"]);
    });

    it("rejects a command when the storage write fails without persisting", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(throwingStorage());
        const data = new StagedDataAccess(OWNER_A, store, executor);
        await expect(data.createTask("WillFail", 1)).rejects.toThrow(StagingStorageError);
    });

    it("leaves the record and revision unchanged when an engine command fails", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor);
        const before = store.read(OWNER_A);

        await expect(data.finalizeTask("missing")).rejects.toThrow(/Task not found/);
        await expect(data.deleteTask("missing")).rejects.toThrow(/Task not found/);

        const after = store.read(OWNER_A);
        expect(after.revision).toBe(before.revision);
        expect(after.state).toEqual(before.state);
        expect(after.taskTombstones).toEqual({});
    });

    it("stages commands safely while uninitialized and surfaces them as pending work", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor);

        await data.createTask("BeforeBootstrap", 1);
        const record = store.read(OWNER_A);
        expect(data.isInitialized()).toBe(false);
        expect(record.initialized).toBe(false);
        expect(record.unbootstrapped).toBe(true);
        expect(Object.keys(record.state.tasks)).toHaveLength(1);
        // Pre-bootstrap edits are unsynced work: the banner/close dialog must see
        // them even though no baseline exists, but the badge count stays empty.
        expect(data.pendingCount()).toBe(0);
        expect(data.hasUnsyncedWork()).toBe(true);
    });

    it("sync delegates to the injected executor and surfaces its result", async () => {
        const { executor, sync } = makeSyncExecutor();
        const result: SyncResult = {
            state: makeAppState({ active_task: "t1" }),
            pmState: null,
            pendingCount: 0,
            initialized: true,
            unsynced: [],
            completionPending: false,
        };
        sync.mockResolvedValue(result);
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor);

        const options: SyncOptions = { reason: "manual" };
        await expect(data.sync(options)).resolves.toEqual(result);
        expect(sync).toHaveBeenCalledWith(options);
    });
});


describe("window completion races and upgrade", () => {
    it("rejects a captured completion after an expired switch already closed the window", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const timer = makeActiveTimer({ task_id: "t1", started_at: "2026-01-01T00:00:00.000000Z", ends_at: "2026-01-01T00:25:00.000000Z", planned_secs: 1500, window_started_at: "2026-01-01T00:00:00.000000Z" });
        await store.update(OWNER_A, current => ({ ...current, state: makeAppState({ tasks: { t1: TASK_T1, t2: { ...TASK_T1, id: "t2" } }, active_task: "t1", timer }) }));
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date("2026-01-01T00:25:00.000000Z") });
        await data.setActiveTask("t2");
        expect((await data.completeTimer(timer)).applied).toBe(false);
        const state = store.read(OWNER_A).state;
        expect(state.logs).toHaveLength(1);
        expect(state.current_cycle_pomodoros).toBe(1);
        expect(state.tasks.t1.completed_pomodoros).toBe(1);
    });

    it("completes an upgraded live window as a local-only generation without changing its baseline", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const timer = makeActiveTimer({ task_id: "t1", started_at: "2026-01-01T00:10:00.000000Z", accumulated_secs: 600, ends_at: "2026-01-01T00:25:00.000000Z", planned_secs: 1500 });
        await store.update(OWNER_A, current => ({ ...current, state: makeAppState({ tasks: { t1: TASK_T1 }, active_task: "t1", timer }) }));
        const key = "worktime:staging:v1:" + OWNER_A;
        const legacy = JSON.parse(window.localStorage.getItem(key)!);
        legacy.schemaVersion = 9;
        legacy["inProgress" + "Pomodoros"] = {};
        window.localStorage.setItem(key, JSON.stringify(legacy));
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date("2026-01-01T00:25:00.000000Z") });
        const upgraded = store.read(OWNER_A).state.timer!;
        expect(upgraded.window_started_at).toBe("2026-01-01T00:00:00.000Z");
        expect((await data.completeTimer(upgraded)).applied).toBe(true);
        const record = store.read(OWNER_A);
        expect(record.pendingCompletions[0]).toMatchObject({ localOnlyGeneration: true, expectedTimer: upgraded });
        expect(record.lastSynced).toEqual(legacy.lastSynced);
    });
});

describe("pendingItems", () => {
    it("labels every pending key once, grouped by record type then by label", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const timer = makeActiveTimer({
            task_id: "t1",
            started_at: "2026-01-01T00:00:00.000000Z",
            ends_at: "2026-01-01T00:24:59.000000Z",
            planned_secs: 25 * 60,
        });
        const tasks = {
            t1: { ...TASK_T1, name: "Write report" },
            t2: { ...TASK_T1, id: "t2", name: "Zebra" },
            t3: { ...TASK_T1, id: "t3", name: "Alpha" },
        };
        const baselineRows = Object.fromEntries(
            Object.entries(tasks).map(([id, value]) => [id, { value, updatedAt: "2026-01-01T00:00:00.000000Z" }]),
        );
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            lastSynced: makeBaseline(timer, {
                tasks: baselineRows,
                habits: { h1: { value: H("h1", { name: "Stretch" }), updatedAt: "2026-01-01T00:00:00.000000Z" } },
            }),
            state: makeAppState({ tasks, active_task: "t1", timer }),
            habits: { h1: H("h1", { name: "Stretch" }) },
        }));
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
            createLogId: () => "log-1",
        });

        await data.setTaskTarget("t2", 4);
        await data.setTaskTarget("t3", 4);
        await data.applyHabitChanges({
            completions: { create: [HC("c1", "h1", { bucket: "2026-01-02" })] },
        });
        // A finished Work period whose server confirmation is still journaled.
        await data.completeTimer(timer);

        const record = store.read(OWNER_A);
        const keys = pendingRecordKeys(record);
        expect([...keys].sort()).toEqual([
            "completion:" + `${record.pendingCompletions[0].generationKey}:${record.pendingCompletions[0].sequence}`,
            "habitCompletion:c1",
            "task:t2",
            "task:t3",
        ]);
        const labels = data.pendingItems();
        // One label per pending key: type groups in plan order, labels sorted
        // within a type, and the finished Work period named as finished.
        expect(labels).toEqual([
            "Task 'Alpha'",
            "Task 'Zebra'",
            "Finished Work period on 'Write report'",
            "Habit 'Stretch' on 2026-01-02",
        ]);
        expect(labels).toHaveLength(keys.size);
        expect(new Set(labels).size).toBe(keys.size);
        expect(labels).toHaveLength(data.pendingCount());
    });

    it("names a full wipe Reset all timer data with one label per pending key", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            lastSynced: makeBaseline(null),
        }));
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-02T00:00:00.000000Z"),
        });

        await data.resetAppState();

        const record = store.read(OWNER_A);
        expect(data.pendingItems()).toEqual(["Reset all timer data"]);
        expect(data.pendingItems()).toHaveLength(pendingRecordKeys(record).size);
    });

    it("names a journaled completion from its own log when the staged log row is missing", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const timer = makeActiveTimer({
            task_id: "t1",
            started_at: "2026-01-01T00:00:00.000000Z",
            ends_at: "2026-01-01T00:24:59.000000Z",
            planned_secs: 25 * 60,
        });
        const tasks = { t1: { ...TASK_T1, name: "Write report" } };
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            lastSynced: makeBaseline(timer, {
                tasks: { t1: { value: tasks.t1, updatedAt: "2026-01-01T00:00:00.000000Z" } },
            }),
            state: makeAppState({ tasks, active_task: "t1", timer }),
        }));
        const data = new StagedDataAccess(OWNER_A, store, executor, {
            now: () => new Date("2026-01-01T01:00:00.000000Z"),
            createLogId: () => "log-1",
        });
        await data.completeTimer(timer);
        expect(store.read(OWNER_A).pendingCompletions).toHaveLength(1);

        // The journal entry keeps its own log even when the staged log list no
        // longer carries the row, so the label still names the task.
        await store.update(OWNER_A, (current) => ({ ...current, state: { ...current.state, logs: [] } }));

        const labels = data.pendingItems();
        expect(labels).toContain("Finished Work period on 'Write report'");
        expect(labels).not.toContain("Finished Work period (unnamed)");
    });

    it("is empty before the first sync, when the pending rule has no baseline", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor);

        await data.createTask("BeforeBootstrap", 1);

        expect(data.hasUnsyncedWork()).toBe(true);
        expect(data.pendingItems()).toEqual([]);
    });
});


it("does not replay a pending v9 completion after the live timer migrates to v10", async () => {
    const { executor } = makeSyncExecutor();
    const store = new LocalStagingStore(window.localStorage);
    const timer = await seedExpiredTimer(store, OWNER_A);
    const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date("2026-01-01T00:26:00Z") });
    await data.completeTimer(timer);
    const key = "worktime:staging:v1:" + OWNER_A;
    const legacy = JSON.parse(window.localStorage.getItem(key)!);
    legacy.schemaVersion = 9;
    legacy.timerCompleted = false;
    legacy.state.timer = timer;
    // v9 persisted the canonical full timer shape, which had no window field.
    legacy.pendingCompletions[0].generationKey = JSON.stringify(Object.fromEntries(Object.entries(timer).sort(([a], [b]) => a.localeCompare(b))));
    window.localStorage.setItem(key, JSON.stringify(legacy));
    expect(store.read(OWNER_A).state.timer!.window_started_at).toBeTruthy();
    expect((await data.fetchState()).reconciledTimer?.applied).toBe(false);
    expect((await data.completeTimer()).applied).toBe(false);
    const record = store.read(OWNER_A);
    expect(record.state.logs).toHaveLength(1);
    expect(record.state.tasks.t1.completed_pomodoros).toBe(1);
    expect(record.pendingCompletions).toEqual(legacy.pendingCompletions);
});

it.each(["switch", "finalize"])("journals an engine-internal expired %s so a stale pull cannot credit it twice", async (command) => {
    const { executor } = makeSyncExecutor();
    const store = new LocalStagingStore(window.localStorage);
    const timer = await seedExpiredTimer(store, OWNER_A);
    await store.update(OWNER_A, r => ({ ...r, initialized: true, lastSynced: makeBaseline(timer), taskUpdatedAt: { t2: "2026-01-01T00:00:00.000000Z" }, state: { ...r.state, tasks: { ...r.state.tasks, t2: { ...TASK_T1, id: "t2" } } } }));
    const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date("2026-01-01T00:26:00Z") });
    if (command === "switch") await data.setActiveTask("t2"); else await data.finalizeTask("t1");
    const completed = store.read(OWNER_A);
    expect(completed.pendingCompletions).toHaveLength(1);
    expect(completed.timerCompleted).toBe(true);
    const entry = completed.pendingCompletions[0];
    expect(entry.expectedTimer).toEqual(timer);
    expect(completionRpcPayload(entry).p_expected_timer).toEqual(timer);
    expect(entry.resultTimerState).toMatchObject({ active_task: "t1", timer: null, current_cycle_pomodoros: 1 });
    expect(buildPushPlan(completed, new Date("2026-01-01T00:26:00Z")).logUpserts).toEqual([]);
    expect(buildPushPlan(completed, new Date("2026-01-01T00:26:00Z")).taskUpserts.some(row => row.value.id === "t1")).toBe(false);
    const freshPull: SyncSnapshot = {
        ...completed.lastSynced!,
        tasks: {
            ...completed.lastSynced!.tasks,
            [entry.taskAfter!.id]: { value: { ...entry.taskAfter! }, updatedAt: entry.completedAt },
        },
        logs: { ...completed.lastSynced!.logs, [entry.log.id]: { ...entry.log } },
        timerState: { value: entry.resultTimerState, updatedAt: entry.completedAt, completed: true },
    };
    const resolved = applyCompletionWinner(completed, entry, freshPull);
    expect(resolved.state).toEqual(completed.state);
    if (command === "finalize") {
        expect(entry.taskAfter!.archived).toBe(false);
        expect(resolved.state.tasks.t1.archived).toBe(true);
    } else expect(resolved.state.active_task).toBe("t2");
    // A newer stale remote row can also reset the singleton completion flag.
    await store.update(OWNER_A, r => ({ ...r, timerCompleted: false, state: { ...r.state, timer } }));
    expect((await data.fetchState()).reconciledTimer?.applied).toBe(false);
    const repaired = store.read(OWNER_A);
    expect(repaired.state.logs).toHaveLength(1);
    expect(repaired.state.tasks.t1.completed_pomodoros).toBe(1);
    expect(repaired.state.current_cycle_pomodoros).toBe(1);
});

type BatchRow = { id: string } & Record<string, unknown>;

type BatchRecordKey =
    | "habits"
    | "todos"
    | "goalTrackers"
    | "goals"
    | "goalCheckIns"
    | "petActivityRecords"
    | "petScheduleItems"
    | "petNapRecords"
    | "petWeightEntries"
    | "petTrainingSkills"
    | "petFixations"
    | "petNotableEvents";

type BatchStampKey =
    | "habitUpdatedAt"
    | "todoUpdatedAt"
    | "goalTrackerUpdatedAt"
    | "goalUpdatedAt"
    | "goalCheckInUpdatedAt"
    | "petActivityUpdatedAt"
    | "petScheduleUpdatedAt"
    | "petNapUpdatedAt"
    | "petWeightUpdatedAt"
    | "petTrainingSkillUpdatedAt"
    | "petFixationUpdatedAt"
    | "petNotableEventUpdatedAt";

type BatchTombstoneKey =
    | "habitTombstones"
    | "todoTombstones"
    | "goalTrackerTombstones"
    | "goalTombstones"
    | "goalCheckInTombstones"
    | "petActivityTombstones"
    | "petScheduleTombstones"
    | "petNapTombstones"
    | "petWeightTombstones"
    | "petTrainingSkillTombstones"
    | "petFixationTombstones"
    | "petNotableEventTombstones";

interface StagedBatchSpec {
    label: string;
    recordKey: BatchRecordKey;
    stampKey: BatchStampKey;
    tombstoneKey: BatchTombstoneKey;
    baselineKey: keyof SyncSnapshot;
    pendingPrefix: string;
    valueCarriesUpdatedAt: boolean;
    make: (id: string, overrides?: Record<string, unknown>) => BatchRow;
    apply: (data: StagedDataAccess, changes: RecordChanges<BatchRow>) => Promise<void>;
    patchField: string;
    patchValue: unknown;
    concurrentField: string;
    concurrentValue: unknown;
}

const BATCH_T0 = "2026-01-01T00:00:00.000000Z";
const BATCH_NOW = "2026-01-02T00:00:00.000000Z";
const BATCH_T0_DATE = new Date("2026-01-01T00:00:00.000Z");

function asBatchRow(value: unknown): BatchRow {
    return value as BatchRow;
}

function batchRows(record: StagedOwnerRecord, spec: StagedBatchSpec): Record<string, BatchRow> {
    return record[spec.recordKey] as unknown as Record<string, BatchRow>;
}

function batchStamps(record: StagedOwnerRecord, spec: StagedBatchSpec): Record<string, string> {
    return record[spec.stampKey];
}

function batchTombstones(record: StagedOwnerRecord, spec: StagedBatchSpec): Record<string, { id: string; deletedAt: string }> {
    return record[spec.tombstoneKey];
}

function stagedBatchSpecs(): StagedBatchSpec[] {
    type PetCollectionOverrides = Record<string, unknown>;
    return [
        {
            label: "habits",
            recordKey: "habits",
            stampKey: "habitUpdatedAt",
            tombstoneKey: "habitTombstones",
            baselineKey: "habits",
            pendingPrefix: "habit",
            valueCarriesUpdatedAt: true,
            make: (id, overrides = {}) => asBatchRow(H(id, overrides as Partial<Habit>)),
            apply: (data, changes) => data.applyHabitChanges({ habits: changes as unknown as RecordChanges<Habit> }),
            patchField: "name",
            patchValue: "Patched habit",
            concurrentField: "description",
            concurrentValue: "From another surface",
        },
        {
            label: "to-dos",
            recordKey: "todos",
            stampKey: "todoUpdatedAt",
            tombstoneKey: "todoTombstones",
            baselineKey: "todos",
            pendingPrefix: "todo",
            valueCarriesUpdatedAt: true,
            make: (id, overrides = {}) => asBatchRow(TD(id, overrides as Partial<Todo>)),
            apply: (data, changes) => data.applyTodoChanges({ todos: changes as unknown as RecordChanges<Todo> }),
            patchField: "title",
            patchValue: "Patched todo",
            concurrentField: "dueDate",
            concurrentValue: "2026-02-01",
        },
        {
            label: "goal trackers",
            recordKey: "goalTrackers",
            stampKey: "goalTrackerUpdatedAt",
            tombstoneKey: "goalTrackerTombstones",
            baselineKey: "goalTrackers",
            pendingPrefix: "goalTracker",
            valueCarriesUpdatedAt: true,
            make: (id, overrides = {}) => asBatchRow(canonicalizeTimestampFields(createGoalTracker({
                name: `Tracker ${id}`,
                cadence: { kind: "every-n-weeks", weekday: 0, intervalWeeks: 2 },
                cadenceAnchorAt: "2026-10-04",
                ...(overrides as Partial<GoalTracker>),
            }, BATCH_T0_DATE, id), VALUE_TIMESTAMP_FIELDS.goalTracker)),
            apply: (data, changes) =>
                data.applyGoalChanges({ trackers: changes as unknown as RecordChanges<GoalTracker> }),
            patchField: "name",
            patchValue: "Patched tracker",
            concurrentField: "purpose",
            concurrentValue: "From another surface",
        },
        {
            label: "goals",
            recordKey: "goals",
            stampKey: "goalUpdatedAt",
            tombstoneKey: "goalTombstones",
            baselineKey: "goals",
            pendingPrefix: "goal",
            valueCarriesUpdatedAt: true,
            make: (id, overrides = {}) => asBatchRow(canonicalizeTimestampFields(createGoal({
                trackerId: "tracker-base",
                title: `Goal ${id}`,
                ...(overrides as Partial<Goal>),
            }, BATCH_T0_DATE, id), VALUE_TIMESTAMP_FIELDS.goal)),
            apply: (data, changes) => data.applyGoalChanges({ goals: changes as unknown as RecordChanges<Goal> }),
            patchField: "title",
            patchValue: "Patched goal",
            concurrentField: "notes",
            concurrentValue: "From another surface",
        },
        {
            label: "goal check-ins",
            recordKey: "goalCheckIns",
            stampKey: "goalCheckInUpdatedAt",
            tombstoneKey: "goalCheckInTombstones",
            baselineKey: "goalCheckIns",
            pendingPrefix: "goalCheckIn",
            valueCarriesUpdatedAt: true,
            make: (id, overrides = {}) => asBatchRow(canonicalizeTimestampFields(createGoalCheckIn({
                goalId: "goal-base",
                periodStart: "2026-10-04",
                ...(overrides as Partial<GoalCheckIn>),
            }, BATCH_T0_DATE, id), VALUE_TIMESTAMP_FIELDS.goalCheckIn)),
            apply: (data, changes) =>
                data.applyGoalChanges({ checkIns: changes as unknown as RecordChanges<GoalCheckIn> }),
            patchField: "did",
            patchValue: "Patched progress",
            concurrentField: "current",
            concurrentValue: "From another surface",
        },
        {
            label: "pet activity",
            recordKey: "petActivityRecords",
            stampKey: "petActivityUpdatedAt",
            tombstoneKey: "petActivityTombstones",
            baselineKey: "petActivityRecords",
            pendingPrefix: "petActivity",
            valueCarriesUpdatedAt: false,
            make: (id, overrides: PetCollectionOverrides = {}) =>
                asBatchRow(PA(id, "potty", overrides as Partial<PetActivityRecord>)),
            apply: (data, changes) =>
                data.applyPetActivityChanges(changes as unknown as RecordChanges<PetActivityRecord>),
            patchField: "durationMinutes",
            patchValue: 15,
            concurrentField: "timestamp",
            concurrentValue: "2026-01-01T09:30:00.000000Z",
        },
        {
            label: "pet schedule items",
            recordKey: "petScheduleItems",
            stampKey: "petScheduleUpdatedAt",
            tombstoneKey: "petScheduleTombstones",
            baselineKey: "petScheduleItems",
            pendingPrefix: "petSchedule",
            valueCarriesUpdatedAt: true,
            make: (id, overrides = {}) => asBatchRow(PSI(id, overrides as Partial<PetScheduleItem>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("schedule", changes as unknown as RecordChanges<PetScheduleItem>),
            patchField: "label",
            patchValue: "Patched schedule",
            concurrentField: "priority",
            concurrentValue: 9,
        },
        {
            label: "pet naps",
            recordKey: "petNapRecords",
            stampKey: "petNapUpdatedAt",
            tombstoneKey: "petNapTombstones",
            baselineKey: "petNapRecords",
            pendingPrefix: "petNap",
            valueCarriesUpdatedAt: true,
            make: (id, overrides = {}) => asBatchRow(PN(id, overrides as Partial<PetNapRecord>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("nap", changes as unknown as RecordChanges<PetNapRecord>),
            patchField: "end",
            patchValue: "2026-01-01T13:45:00.000000Z",
            concurrentField: "start",
            concurrentValue: "2026-01-01T12:30:00.000000Z",
        },
        {
            label: "pet weight entries",
            recordKey: "petWeightEntries",
            stampKey: "petWeightUpdatedAt",
            tombstoneKey: "petWeightTombstones",
            baselineKey: "petWeightEntries",
            pendingPrefix: "petWeight",
            valueCarriesUpdatedAt: true,
            make: (id, overrides = {}) => asBatchRow(PW(id, overrides as Partial<PetWeightEntry>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("weight", changes as unknown as RecordChanges<PetWeightEntry>),
            patchField: "weight",
            patchValue: 5.5,
            concurrentField: "timestamp",
            concurrentValue: "2026-01-01T09:30:00.000000Z",
        },
        {
            label: "pet training skills",
            recordKey: "petTrainingSkills",
            stampKey: "petTrainingSkillUpdatedAt",
            tombstoneKey: "petTrainingSkillTombstones",
            baselineKey: "petTrainingSkills",
            pendingPrefix: "petTrainingSkill",
            valueCarriesUpdatedAt: true,
            make: (id, overrides = {}) => asBatchRow(PK(id, overrides as Partial<PetTrainingSkill>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("trainingSkill", changes as unknown as RecordChanges<PetTrainingSkill>),
            patchField: "label",
            patchValue: "Patched skill",
            concurrentField: "notes",
            concurrentValue: "From another surface",
        },
        {
            label: "pet fixations",
            recordKey: "petFixations",
            stampKey: "petFixationUpdatedAt",
            tombstoneKey: "petFixationTombstones",
            baselineKey: "petFixations",
            pendingPrefix: "petFixation",
            valueCarriesUpdatedAt: true,
            make: (id, overrides = {}) => asBatchRow(PF(id, overrides as Partial<PetFixation>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("fixation", changes as unknown as RecordChanges<PetFixation>),
            patchField: "label",
            patchValue: "Patched fixation",
            concurrentField: "notes",
            concurrentValue: "From another surface",
        },
        {
            label: "pet notable events",
            recordKey: "petNotableEvents",
            stampKey: "petNotableEventUpdatedAt",
            tombstoneKey: "petNotableEventTombstones",
            baselineKey: "petNotableEvents",
            pendingPrefix: "petNotableEvent",
            valueCarriesUpdatedAt: true,
            make: (id, overrides = {}) => asBatchRow(PE(id, overrides as Partial<PetNotableEvent>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("notableEvent", changes as unknown as RecordChanges<PetNotableEvent>),
            patchField: "title",
            patchValue: "Patched event",
            concurrentField: "notes",
            concurrentValue: "From another surface",
        },
    ];
}

const BATCH_IDS = ["r1", "r2", "r3", "r4", "r5"];
const BATCH_TIMER_STATE = {
    value: { active_task: null, current_cycle_pomodoros: 0, timer: null },
    updatedAt: BATCH_T0,
    completed: false,
};

/** An initialized baseline whose timer slice matches the default app state. */
function batchBaseline(overrides: Partial<SyncSnapshot> = {}): SyncSnapshot {
    return makeBaseline(null, { timerState: BATCH_TIMER_STATE, ...overrides });
}

function patchedRow(spec: StagedBatchSpec, base = spec.make("r1")): BatchRow {
    return {
        ...base,
        [spec.patchField]: spec.patchValue,
        ...(spec.valueCarriesUpdatedAt ? { updatedAt: BATCH_NOW } : {}),
    };
}

async function seedBatch(store: LocalStagingStore, spec: StagedBatchSpec, ids: string[]): Promise<void> {
    await store.update(OWNER_A, (current) => {
        const values = Object.fromEntries(ids.map((id) => [id, spec.make(id)]));
        const baseline = Object.fromEntries(
            ids.map((id) => [id, { value: spec.make(id), updatedAt: BATCH_T0 }]),
        );
        return {
            ...current,
            initialized: true,
            lastSynced: batchBaseline({ [spec.baselineKey]: baseline } as Partial<SyncSnapshot>),
            [spec.recordKey]: values,
            [spec.stampKey]: Object.fromEntries(ids.map((id) => [id, BATCH_T0])),
            [spec.tombstoneKey]: {},
        } as unknown as StagedOwnerRecord;
    });
}

describe("batch record changes", () => {
    it.each(stagedBatchSpecs())(
        "$label: patches only the listed fields over the latest stored value",
        async (spec) => {
            const { executor } = makeSyncExecutor();
            const store = new LocalStagingStore(window.localStorage);
            const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
            await seedBatch(store, spec, BATCH_IDS);
            // Another Surface changed a field of the same record before this save.
            await store.update(OWNER_A, (current) => {
                const rows = { ...batchRows(current, spec) };
                rows.r1 = { ...rows.r1, [spec.concurrentField]: spec.concurrentValue };
                return { ...current, [spec.recordKey]: rows } as unknown as StagedOwnerRecord;
            });

            const update = vi.spyOn(store, "update");
            await spec.apply(data, {
                patch: [{ id: "r1", fields: { [spec.patchField]: spec.patchValue }, base: spec.make("r1") }],
            });

            const record = store.read(OWNER_A);
            expect(update).toHaveBeenCalledTimes(1);
            expect(batchRows(record, spec).r1).toEqual({
                ...patchedRow(spec),
                [spec.concurrentField]: spec.concurrentValue,
            });
            expect(batchStamps(record, spec).r1).toBe(BATCH_NOW);
        },
    );

    it.each(stagedBatchSpecs())("$label: untouched records keep their stamps", async (spec) => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        await seedBatch(store, spec, BATCH_IDS);

        await spec.apply(data, {
            patch: [{ id: "r1", fields: { [spec.patchField]: spec.patchValue }, base: spec.make("r1") }],
        });

        const record = store.read(OWNER_A);
        for (const id of ["r2", "r3", "r4", "r5"]) {
            expect(batchRows(record, spec)[id]).toEqual(spec.make(id));
            expect(batchStamps(record, spec)[id]).toBe(BATCH_T0);
        }
    });

    it.each(stagedBatchSpecs())(
        "$label: a patch on a missing record recreates it and clears the tombstone",
        async (spec) => {
            const { executor } = makeSyncExecutor();
            const store = new LocalStagingStore(window.localStorage);
            const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
            await seedBatch(store, spec, BATCH_IDS);
            await store.update(OWNER_A, (current) => {
                const rows = { ...batchRows(current, spec) };
                delete rows.r1;
                const stamps = { ...batchStamps(current, spec) };
                delete stamps.r1;
                return {
                    ...current,
                    [spec.recordKey]: rows,
                    [spec.stampKey]: stamps,
                    [spec.tombstoneKey]: {
                        ...batchTombstones(current, spec),
                        r1: { id: "r1", deletedAt: BATCH_T0 },
                    },
                } as unknown as StagedOwnerRecord;
            });
            const base = spec.make("r1");

            await spec.apply(data, { patch: [{ id: "r1", fields: { [spec.patchField]: spec.patchValue }, base }] });

            const record = store.read(OWNER_A);
            expect(batchRows(record, spec).r1).toEqual(patchedRow(spec, base));
            expect(batchStamps(record, spec).r1).toBe(BATCH_NOW);
            expect(batchTombstones(record, spec).r1).toBeUndefined();
        },
    );

    it.each(stagedBatchSpecs())("$label: deletes stored ids and ignores unknown ones", async (spec) => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        await seedBatch(store, spec, BATCH_IDS);

        await spec.apply(data, { delete: ["r3", "not-stored"] });

        const record = store.read(OWNER_A);
        expect(batchRows(record, spec).r3).toBeUndefined();
        expect(batchStamps(record, spec).r3).toBeUndefined();
        expect(batchTombstones(record, spec).r3).toEqual({ id: "r3", deletedAt: BATCH_NOW });
        expect(batchTombstones(record, spec)["not-stored"]).toBeUndefined();
    });

    it.each(stagedBatchSpecs())("$label: creates records with a stamp and a pending key", async (spec) => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        await seedBatch(store, spec, BATCH_IDS);
        const created = spec.make("r6");

        await spec.apply(data, { create: [created] });

        const record = store.read(OWNER_A);
        expect(batchRows(record, spec).r6).toEqual({
            ...created,
            ...(spec.valueCarriesUpdatedAt ? { updatedAt: BATCH_NOW } : {}),
        });
        expect(batchStamps(record, spec).r6).toBe(BATCH_NOW);
        expect([...pendingRecordKeys(record)]).toEqual([`${spec.pendingPrefix}:r6`]);
    });

    it.each(stagedBatchSpecs())(
        "$label: a one-record patch leaves exactly that record pending",
        async (spec) => {
            const { executor } = makeSyncExecutor();
            const store = new LocalStagingStore(window.localStorage);
            const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
            await seedBatch(store, spec, BATCH_IDS);
            expect(pendingRecordKeys(store.read(OWNER_A)).size).toBe(0);

            await spec.apply(data, {
                patch: [{ id: "r1", fields: { [spec.patchField]: spec.patchValue }, base: spec.make("r1") }],
            });

            expect([...pendingRecordKeys(store.read(OWNER_A))]).toEqual([`${spec.pendingPrefix}:r1`]);
        },
    );

    it.each(stagedBatchSpecs())("$label: an empty batch writes nothing and does not notify", async (spec) => {
        const { executor } = makeSyncExecutor();
        const storage: StorageLike = {
            getItem: (key) => window.localStorage.getItem(key),
            setItem: vi.fn((key, value) => window.localStorage.setItem(key, value)),
            removeItem: (key) => window.localStorage.removeItem(key),
        };
        const store = new LocalStagingStore(storage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        await seedBatch(store, spec, BATCH_IDS);
        const update = vi.spyOn(store, "update");
        const listener = vi.fn();
        const unsubscribe = data.subscribe(listener);
        const before = store.read(OWNER_A);
        vi.mocked(storage.setItem).mockClear();

        await spec.apply(data, {});
        await spec.apply(data, { create: [], patch: [], delete: [] });
        await spec.apply(data, { delete: ["not-stored"] });

        expect(update).not.toHaveBeenCalled();
        expect(storage.setItem).not.toHaveBeenCalled();
        expect(listener).not.toHaveBeenCalled();
        expect(store.read(OWNER_A)).toEqual(before);
        unsubscribe();
    });

    it.each(stagedBatchSpecs())(
        "$label: a patch carrying only a stale stamp writes nothing and stays unpending",
        async (spec) => {
            const { executor } = makeSyncExecutor();
            const store = new LocalStagingStore(window.localStorage);
            const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
            await seedBatch(store, spec, BATCH_IDS);
            const before = store.read(OWNER_A);
            const update = vi.spyOn(store, "update");
            const { id: _id, ...storedFields } = spec.make("r1");

            await spec.apply(data, {
                patch: [{
                    id: "r1",
                    fields: {
                        ...storedFields,
                        ...(spec.valueCarriesUpdatedAt ? { updatedAt: "2025-06-01T00:00:00.000000Z" } : {}),
                    },
                    base: spec.make("r1"),
                }],
            });

            const record = store.read(OWNER_A);
            expect(update).not.toHaveBeenCalled();
            expect(batchRows(record, spec).r1).toEqual(batchRows(before, spec).r1);
            expect(batchStamps(record, spec).r1).toBe(BATCH_T0);
            expect(pendingRecordKeys(record).size).toBe(0);
        },
    );

    it.each(stagedBatchSpecs())(
        "$label: a real change with a stale stamp takes the batch stamp, not the stale one",
        async (spec) => {
            const { executor } = makeSyncExecutor();
            const store = new LocalStagingStore(window.localStorage);
            const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
            await seedBatch(store, spec, BATCH_IDS);
            const stale = "2025-06-01T00:00:00.000000Z";

            await spec.apply(data, {
                patch: [{
                    id: "r1",
                    fields: {
                        [spec.patchField]: spec.patchValue,
                        ...(spec.valueCarriesUpdatedAt ? { updatedAt: stale } : {}),
                    },
                    base: spec.make("r1"),
                }],
            });

            const record = store.read(OWNER_A);
            expect(batchStamps(record, spec).r1).toBe(BATCH_NOW);
            expect(batchRows(record, spec).r1[spec.patchField]).toEqual(spec.patchValue);
            if (spec.valueCarriesUpdatedAt) {
                expect(batchRows(record, spec).r1.updatedAt).toBe(BATCH_NOW);
            }
        },
    );

    it.each(stagedBatchSpecs())(
        "$label: a create for an already stored identical record writes nothing",
        async (spec) => {
            const { executor } = makeSyncExecutor();
            const store = new LocalStagingStore(window.localStorage);
            const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
            await seedBatch(store, spec, BATCH_IDS);
            const before = store.read(OWNER_A);
            const update = vi.spyOn(store, "update");

            await spec.apply(data, { create: [spec.make("r1")] });

            const record = store.read(OWNER_A);
            expect(update).not.toHaveBeenCalled();
            expect(record).toEqual(before);
            expect(pendingRecordKeys(record).size).toBe(0);
        },
    );

    it.each(stagedBatchSpecs())("$label: a patch ignores fields.id", async (spec) => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        await seedBatch(store, spec, BATCH_IDS);

        await spec.apply(data, {
            patch: [{
                id: "r1",
                fields: { [spec.patchField]: spec.patchValue, id: "r2" } as unknown as Partial<BatchRow>,
                base: spec.make("r1"),
            }],
        });

        const record = store.read(OWNER_A);
        expect(batchRows(record, spec).r1.id).toBe("r1");
        expect(batchRows(record, spec).r1[spec.patchField]).toEqual(spec.patchValue);
        expect(batchRows(record, spec).r2).toEqual(spec.make("r2"));
        expect(batchStamps(record, spec).r2).toBe(BATCH_T0);
    });

    it("deleting a habit tombstones its completions with provenance", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            lastSynced: batchBaseline({
                habits: {
                    h1: { value: H("h1"), updatedAt: BATCH_T0 },
                    h2: { value: H("h2"), updatedAt: BATCH_T0 },
                },
                habitCompletions: { c1: HC("c1", "h1"), c2: HC("c2", "h1"), c3: HC("c3", "h2") },
            }),
            habits: { h1: H("h1"), h2: H("h2") },
            habitCompletions: { c1: HC("c1", "h1"), c2: HC("c2", "h1"), c3: HC("c3", "h2") },
            habitUpdatedAt: { h1: BATCH_T0, h2: BATCH_T0 },
        }));

        await data.applyHabitChanges({ habits: { delete: ["h1"] } });

        const record = store.read(OWNER_A);
        expect(record.habits.h1).toBeUndefined();
        expect(record.habitCompletions.c1).toBeUndefined();
        expect(record.habitCompletions.c2).toBeUndefined();
        expect(record.habitCompletions.c3).toBeDefined();
        expect(record.habitTombstones.h1).toEqual({ id: "h1", deletedAt: BATCH_NOW });
        expect(record.habitCompletionTombstones.c1).toEqual({ id: "c1", deletedAt: BATCH_NOW, habitId: "h1" });
        expect(record.habitCompletionTombstones.c2).toEqual({ id: "c2", deletedAt: BATCH_NOW, habitId: "h1" });
        expect(record.habitCompletionTombstones.c3).toBeUndefined();
        expect([...pendingRecordKeys(record)].sort()).toEqual([
            "habitCompletionTombstone:c1",
            "habitCompletionTombstone:c2",
            "habitTombstone:h1",
        ]);
    });

    it("deleting a to-do tombstones its completions with provenance", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            lastSynced: batchBaseline({
                todos: {
                    d1: { value: TD("d1"), updatedAt: BATCH_T0 },
                    d2: { value: TD("d2"), updatedAt: BATCH_T0 },
                },
                todoCompletions: { q1: TC("q1", "d1"), q2: TC("q2", "d2") },
            }),
            todos: { d1: TD("d1"), d2: TD("d2") },
            todoCompletions: { q1: TC("q1", "d1"), q2: TC("q2", "d2") },
            todoUpdatedAt: { d1: BATCH_T0, d2: BATCH_T0 },
        }));

        await data.applyTodoChanges({ todos: { delete: ["d1"] } });

        const record = store.read(OWNER_A);
        expect(record.todos.d1).toBeUndefined();
        expect(record.todoCompletions.q1).toBeUndefined();
        expect(record.todoCompletions.q2).toBeDefined();
        expect(record.todoTombstones.d1).toEqual({ id: "d1", deletedAt: BATCH_NOW });
        expect(record.todoCompletionTombstones.q1).toEqual({ id: "q1", deletedAt: BATCH_NOW, todoId: "d1" });
        expect(record.todoCompletionTombstones.q2).toBeUndefined();
        expect([...pendingRecordKeys(record)].sort()).toEqual([
            "todoCompletionTombstone:q1",
            "todoTombstone:d1",
        ]);
    });

    it("drops an orphan completion create without writing or notifying", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            habits: { h1: H("h1") },
            habitUpdatedAt: { h1: BATCH_T0 },
        }));
        const update = vi.spyOn(store, "update");
        const listener = vi.fn();
        const unsubscribe = data.subscribe(listener);
        const before = store.read(OWNER_A);

        await data.applyHabitChanges({ completions: { create: [HC("c-orphan", "missing")] } });

        expect(update).not.toHaveBeenCalled();
        expect(listener).not.toHaveBeenCalled();
        expect(store.read(OWNER_A)).toEqual(before);
        unsubscribe();
    });

    it("drops a same-batch completion create for a habit deleted in that batch", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            lastSynced: batchBaseline({
                habits: { h1: { value: H("h1"), updatedAt: BATCH_T0 }, h2: { value: H("h2"), updatedAt: BATCH_T0 } },
                habitCompletions: { c1: HC("c1", "h1"), c3: HC("c3", "h2") },
            }),
            habits: { h1: H("h1"), h2: H("h2") },
            habitCompletions: { c1: HC("c1", "h1"), c3: HC("c3", "h2") },
            habitUpdatedAt: { h1: BATCH_T0, h2: BATCH_T0 },
        }));

        await data.applyHabitChanges({
            habits: { delete: ["h1"] },
            completions: { create: [HC("c-new", "h1")] },
        });

        const record = store.read(OWNER_A);
        expect(record.habits.h1).toBeUndefined();
        expect(record.habitTombstones.h1).toEqual({ id: "h1", deletedAt: BATCH_NOW });
        expect(record.habitCompletions.c1).toBeUndefined();
        expect(record.habitCompletions["c-new"]).toBeUndefined();
        expect(record.habitCompletions.c3).toEqual(HC("c3", "h2"));
        expect(record.habitCompletionTombstones.c1).toEqual({ id: "c1", deletedAt: BATCH_NOW, habitId: "h1" });
        expect(record.habitCompletionTombstones["c-new"]).toBeUndefined();
        expect([...pendingRecordKeys(record)].sort()).toEqual([
            "habitCompletionTombstone:c1",
            "habitTombstone:h1",
        ]);
    });

    it("keeps a completion create whose habit is recreated in the same batch", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            habitTombstones: { h1: { id: "h1", deletedAt: BATCH_T0 } },
        }));

        await data.applyHabitChanges({
            habits: { patch: [{ id: "h1", fields: { name: "Restored" }, base: H("h1") }] },
            completions: { create: [HC("c-new", "h1")] },
        });

        const record = store.read(OWNER_A);
        expect(record.habits.h1.name).toBe("Restored");
        expect(record.habitTombstones.h1).toBeUndefined();
        expect(record.habitCompletions["c-new"]).toEqual(HC("c-new", "h1", { updatedAt: BATCH_NOW }));
    });

    it("keeps a goal row's stamp strictly after its previous and Last-synced stamps", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        const previous = "2026-06-01T00:00:00.000000Z";
        const baseline = "2026-07-01T00:00:00.000000Z";
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            lastSynced: batchBaseline({
                goals: { g1: { value: { ...canonicalizeTimestampFields(createGoal({
                    trackerId: "tracker-base",
                    title: "Ship",
                }, BATCH_T0_DATE, "g1"), VALUE_TIMESTAMP_FIELDS.goal), title: "Ship" }, updatedAt: baseline } },
            }),
            goals: { g1: canonicalizeTimestampFields(createGoal({
                trackerId: "tracker-base",
                title: "Ship",
            }, BATCH_T0_DATE, "g1"), VALUE_TIMESTAMP_FIELDS.goal) },
            goalUpdatedAt: { g1: previous },
        }));

        await data.applyGoalChanges({
            goals: { patch: [{ id: "g1", fields: { title: "Ship v2" }, base: canonicalizeTimestampFields(createGoal({
                trackerId: "tracker-base",
                title: "Ship",
            }, BATCH_T0_DATE, "g1"), VALUE_TIMESTAMP_FIELDS.goal) }] },
        });

        const record = store.read(OWNER_A);
        expect(record.goalUpdatedAt.g1 > baseline).toBe(true);
        expect(record.goals.g1.updatedAt).toBe(record.goalUpdatedAt.g1);
        expect(record.goals.g1.title).toBe("Ship v2");
    });

    it("rejects a goal tracker build key that moves backwards without writing", async () => {
        const { executor } = makeSyncExecutor();
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess(OWNER_A, store, executor, { now: () => new Date(BATCH_NOW) });
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            goalTrackers: { t1: { ...trackerFixture("t1"), lastBuiltPeriodStart: "2026-10-11" } },
            goalTrackerUpdatedAt: { t1: BATCH_T0 },
        }));
        const update = vi.spyOn(store, "update");
        const before = store.read(OWNER_A);

        await expect(data.applyGoalChanges({
            trackers: { patch: [{
                id: "t1",
                fields: { lastBuiltPeriodStart: "2026-10-04" },
                base: { ...trackerFixture("t1"), lastBuiltPeriodStart: "2026-10-04" },
            }] },
        })).rejects.toThrow("cannot move backwards");

        expect(update).not.toHaveBeenCalled();
        expect(store.read(OWNER_A)).toEqual(before);
    });
});

function trackerFixture(id: string): GoalTracker {
    return canonicalizeTimestampFields(createGoalTracker({
        name: `Tracker ${id}`,
        cadence: { kind: "every-n-weeks", weekday: 0, intervalWeeks: 2 },
        cadenceAnchorAt: "2026-10-04",
    }, BATCH_T0_DATE, id), VALUE_TIMESTAMP_FIELDS.goalTracker);
}

describe("energy data access", () => {
    it.each(["duplicate create", "missing rating", "empty patch"])(
        "skips updates, persistence, revisions, and notifications for %s", async operation => {
            const storage: StorageLike = {
                getItem: key => window.localStorage.getItem(key),
                setItem: vi.fn((key, value) => window.localStorage.setItem(key, value)),
                removeItem: key => window.localStorage.removeItem(key),
            };
            const owner = `energy-no-op-${operation}`;
            const store = new LocalStagingStore(storage);
            const data = new StagedDataAccess(owner, store, { sync: vi.fn() });
            const row = composeEnergyEntry({ workWindowId: "2026-11-15T10:00:00.000000Z",
                prefill: { energy: 4, clarity: 3 }, explicit: {}, now: "2026-11-15T10:00:00.000000Z" });
            await data.createEnergyEntry(row);
            const before = store.read(owner);
            const update = vi.spyOn(store, "update");
            vi.mocked(storage.setItem).mockClear();
            const listener = vi.fn();
            const unsubscribe = data.subscribe(listener);

            const result = operation === "duplicate create"
                ? data.createEnergyEntry({ ...row, energy: 1 })
                : data.setEnergyRating(operation === "missing rating" ? "missing" : row.work_window_id,
                    operation === "empty patch" ? {} : { energy: 2 }, "2026-11-15T11:00:00.000000Z");

            await expect(result).resolves.toBe(false);
            expect(update).not.toHaveBeenCalled();
            expect(storage.setItem).not.toHaveBeenCalled();
            expect(listener).not.toHaveBeenCalled();
            expect(store.read(owner).revision).toBe(before.revision);
            expect(store.read(owner)).toEqual(before);
            unsubscribe();
        });
    it("resolves false for duplicate energy creation even when storage writes would fail", async () => {
        const storage: StorageLike = {
            getItem: key => window.localStorage.getItem(key),
            setItem: vi.fn((key, value) => window.localStorage.setItem(key, value)),
            removeItem: key => window.localStorage.removeItem(key),
        };
        const store = new LocalStagingStore(storage);
        const data = new StagedDataAccess("energy-no-op-write-failure", store, { sync: vi.fn() });
        const row = composeEnergyEntry({ workWindowId: "2026-11-15T10:00:00.000000Z",
            prefill: { energy: 4, clarity: 3 }, explicit: {}, now: "2026-11-15T10:00:00.000000Z" });
        await data.createEnergyEntry(row);
        vi.mocked(storage.setItem).mockImplementation(() => { throw new Error("QuotaExceededError"); });
        vi.mocked(storage.setItem).mockClear();

        await expect(data.createEnergyEntry({ ...row, energy: 1 })).resolves.toBe(false);
        expect(storage.setItem).not.toHaveBeenCalled();
        expect(await data.loadEnergyEntries()).toEqual([row]);
    });
    it("inserts once, patches existing fields only, and preserves energy on reset", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const data = new StagedDataAccess("energy-data-owner", store, { sync: vi.fn() });
        const row = composeEnergyEntry({ workWindowId: "2026-11-15T10:00:00.000000Z",
            prefill: { energy: 4, clarity: 3 }, explicit: {}, now: "2026-11-15T10:00:00.000000Z" });
        expect(await data.setEnergyRating("missing", { energy: 2 }, "later")).toBe(false);
        expect(await data.loadEnergyEntries()).toEqual([]);
        expect(await data.createEnergyEntry(row)).toBe(true);
        expect(await data.createEnergyEntry({ ...row, energy: 1 })).toBe(false);
        expect(await data.loadEnergyEntries()).toEqual([row]);
        const pending = data.pendingCount();
        expect(await data.setEnergyRating(row.work_window_id, {}, "ignored")).toBe(false);
        expect(data.pendingCount()).toBe(pending);
        expect(await data.loadEnergyEntries()).toEqual([row]);
        expect(await data.setEnergyRating(row.work_window_id, { clarity: 5 }, "2026-11-15T11:00:00.000000Z")).toBe(true);
        expect(await data.loadEnergyEntries()).toEqual([{ ...row, clarity: 5, clarity_carried: false, updated_at: "2026-11-15T11:00:00.000000Z" }]);
        expect(await data.setEnergyRating(row.work_window_id, { energy: null, caffeine: true }, "2026-11-15T12:00:00.000000Z")).toBe(true);
        const final = [{ ...row, energy: null, energy_carried: false, clarity: 5, clarity_carried: false,
            caffeine: true, updated_at: "2026-11-15T12:00:00.000000Z" }];
        expect(await data.loadEnergyEntries()).toEqual(final);
        await data.resetAppState();
        expect(await data.loadEnergyEntries()).toEqual(final);
        expect(store.read("energy-data-owner").energyUpdatedAt[row.work_window_id]).toBe("2026-11-15T12:00:00.000000Z");
    });
});

describe("superseded per-item resolution (#297)", () => {
    const ACCOUNT_TIME = "2026-01-03T00:00:00.000000Z";
    const AFTER_ACCOUNT = strictlyAfter(ACCOUNT_TIME);
    const SUPERSEDED_AT = "2026-01-05T00:00:00.000000Z";
    const ACCOUNT_TASK = { ...TASK_T1, name: "Account" };
    const LOCAL_TASK = { ...TASK_T1, name: "Local" };
    const SETTINGS_ENTRY = {
        key: "settings", entity: "settings", id: null,
        localValue: { kind: "value" as const, value: { ...defaultSettings, work_minutes: 50 } },
        accountValue: { kind: "value" as const, value: { ...defaultSettings, work_minutes: 30 } },
        supersededAt: SUPERSEDED_AT,
    };
    const TASK_ENTRY = {
        key: "task:t1", entity: "task", id: "t1",
        localValue: { kind: "value" as const, value: LOCAL_TASK },
        accountValue: { kind: "value" as const, value: ACCOUNT_TASK },
        supersededAt: SUPERSEDED_AT,
    };

    function accountBaseline(overrides: Partial<SyncSnapshot> = {}): SyncSnapshot {
        return makeBaseline(null, {
            tasks: { t1: { value: { ...ACCOUNT_TASK }, updatedAt: ACCOUNT_TIME } },
            timerState: {
                value: { active_task: null, current_cycle_pomodoros: 0, timer: null },
                updatedAt: "2026-01-01T00:00:00.000000Z",
                completed: false,
            },
            ...overrides,
        });
    }

    it("Use the account's sets the working item from lastSynced, clears its stamp, removes only its entry, and writes sync origin", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await store.update(OWNER_A, (record) => ({
            ...record,
            initialized: true,
            lastSynced: accountBaseline(),
            state: makeAppState({ tasks: { t1: { ...LOCAL_TASK } }, settings: { ...defaultSettings } }),
            taskUpdatedAt: { t1: "2026-01-02T00:00:00.000000Z" },
            supersededChanges: { "task:t1": TASK_ENTRY, settings: SETTINGS_ENTRY },
        }), { origin: "sync" });
        const listener = vi.fn();
        const data = new StagedDataAccess(OWNER_A, store, makeSyncExecutor().executor);
        data.subscribe(listener);
        expect(data.pendingCount()).toBe(1);

        await data.resolveSupersededChange("task:t1", "use-account");

        const record = store.read(OWNER_A);
        expect(record.state.tasks.t1).toEqual(ACCOUNT_TASK);
        expect(record.taskUpdatedAt).toEqual({});
        expect(record.taskTombstones).toEqual({});
        expect(record.supersededChanges).toEqual({ settings: SETTINGS_ENTRY });
        expect(data.pendingCount()).toBe(0);
        expect(listener).toHaveBeenCalledWith({ origin: "sync" });
    });

    it("Keep mine re-stages the local value strictly after the account's Edit time, removes only its entry, and writes local origin", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await store.update(OWNER_A, (record) => ({
            ...record,
            initialized: true,
            lastSynced: accountBaseline(),
            state: makeAppState({ tasks: { t1: { ...ACCOUNT_TASK } }, settings: { ...defaultSettings } }),
            supersededChanges: { "task:t1": TASK_ENTRY, settings: SETTINGS_ENTRY },
        }), { origin: "sync" });
        const listener = vi.fn();
        const data = new StagedDataAccess(OWNER_A, store, makeSyncExecutor().executor);
        data.subscribe(listener);
        expect(data.pendingCount()).toBe(0);

        await data.resolveSupersededChange("task:t1", "keep-mine");

        const record = store.read(OWNER_A);
        expect(record.state.tasks.t1).toEqual(LOCAL_TASK);
        expect(record.taskUpdatedAt.t1).toBe(AFTER_ACCOUNT);
        expect(record.supersededChanges).toEqual({ settings: SETTINGS_ENTRY });
        expect(data.pendingCount()).toBe(1);
        expect(buildPushPlan(record, new Date(ACCOUNT_TIME)).taskUpserts)
            .toEqual([{ value: LOCAL_TASK, updatedAt: AFTER_ACCOUNT }]);
        expect(listener).toHaveBeenCalledWith({ origin: "local" });
    });

    it("Keep mine restores a local value over an account deletion using supersededAt when lastSynced has no stamp", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const entry = {
            key: "task:gone", entity: "task", id: "gone",
            localValue: { kind: "value" as const, value: { ...LOCAL_TASK, id: "gone" } },
            accountValue: { kind: "deleted" as const, deletedAt: null },
            supersededAt: SUPERSEDED_AT,
        };
        await store.update(OWNER_A, (record) => ({
            ...record,
            initialized: true,
            lastSynced: accountBaseline({ tasks: {} }),
            state: makeAppState({ settings: { ...defaultSettings } }),
            supersededChanges: { "task:gone": entry },
        }), { origin: "sync" });
        const data = new StagedDataAccess(OWNER_A, store, makeSyncExecutor().executor);

        await data.resolveSupersededChange("task:gone", "keep-mine");

        const record = store.read(OWNER_A);
        const expected = strictlyAfter(SUPERSEDED_AT);
        expect(record.state.tasks.gone).toEqual({ ...LOCAL_TASK, id: "gone" });
        expect(record.taskUpdatedAt.gone).toBe(expected);
        expect(record.supersededChanges).toEqual({});
        expect(data.pendingCount()).toBe(1);
        expect(buildPushPlan(record, new Date(ACCOUNT_TIME)).taskUpserts)
            .toEqual([{ value: { ...LOCAL_TASK, id: "gone" }, updatedAt: expected }]);
    });

    it("Keep mine re-stages a local deletion after the account's revived row, and Use the account's clears a pending tombstone", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const deletionEntry = {
            key: "task:t1", entity: "task", id: "t1",
            localValue: { kind: "deleted" as const, deletedAt: "2026-01-02T00:00:00.000000Z" },
            accountValue: { kind: "value" as const, value: ACCOUNT_TASK },
            supersededAt: SUPERSEDED_AT,
        };
        await store.update(OWNER_A, (record) => ({
            ...record,
            initialized: true,
            lastSynced: accountBaseline(),
            state: makeAppState({ tasks: { t1: { ...ACCOUNT_TASK } }, settings: { ...defaultSettings } }),
            supersededChanges: { "task:t1": deletionEntry },
        }), { origin: "sync" });
        const data = new StagedDataAccess(OWNER_A, store, makeSyncExecutor().executor);

        await data.resolveSupersededChange("task:t1", "keep-mine");
        let record = store.read(OWNER_A);
        expect(record.state.tasks.t1).toBeUndefined();
        expect(record.taskTombstones.t1).toEqual({ id: "t1", deletedAt: AFTER_ACCOUNT });
        expect(record.supersededChanges).toEqual({});
        expect(data.pendingCount()).toBe(1);
        expect(buildPushPlan(record, new Date(ACCOUNT_TIME)).taskTombstones)
            .toEqual([{ id: "t1", deletedAt: AFTER_ACCOUNT }]);

        await store.update(OWNER_A, (current) => ({
            ...current,
            state: makeAppState({ tasks: {}, settings: { ...defaultSettings } }),
            taskUpdatedAt: {},
            taskTombstones: { t1: { id: "t1", deletedAt: AFTER_ACCOUNT } },
            supersededChanges: { "task:t1": deletionEntry },
        }), { origin: "sync" });
        await data.resolveSupersededChange("task:t1", "use-account");
        record = store.read(OWNER_A);
        expect(record.state.tasks.t1).toEqual(ACCOUNT_TASK);
        expect(record.taskUpdatedAt).toEqual({});
        expect(record.taskTombstones).toEqual({});
        expect(record.supersededChanges).toEqual({});
        expect(data.pendingCount()).toBe(0);
    });
});
