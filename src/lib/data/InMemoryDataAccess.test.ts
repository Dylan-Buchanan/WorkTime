import { composeEnergyEntry } from "../energy";
import { describe, expect, it, vi } from "vitest";
import { InMemoryDataAccess, type InMemoryDataStore } from "./InMemoryDataAccess";
import { defaultSettings, makeAppState, makeActiveTimer } from "../../test/mockTauri";
import { createGoal, createGoalCheckIn, createGoalTracker } from "../goals/factories";
import type { RecordChanges } from "./recordChanges";
import { canonicalizeTimestampFields, strictlyAfter, VALUE_TIMESTAMP_FIELDS } from "./sync/timestamps";
import type { Todo, TodoCompletion } from "../todos";
import { seedCollections } from "../../test/seedCollections";
import type {
    Goal,
    GoalCheckIn,
    GoalTracker,
    Habit,
    HabitCompletion,
    PetActivityRecord,
    PetFixation,
    PetNapRecord,
    PetNotableEvent,
    PetProfile,
    PetScheduleItem,
    PetTrainingSkill,
    PetWeightEntry,
} from "../../state/types";

function H(id: string, overrides: Partial<Habit> = {}): Habit {
    return {
        id,
        name: `Habit ${id}`,
        description: "",
        color: "#ffffff",
        frequency: "daily",
        position: 0,
        isArchived: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        ...overrides,
    };
}

function HC(id: string, habitId: string, overrides: Partial<HabitCompletion> = {}): HabitCompletion {
    return {
        id,
        habitId,
        bucket: "2026-01-01",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        ...overrides,
    };
}

/**
 * The batch write boundary canonicalizes a row's timestamp fields and owns its
 * value-carried `updatedAt`, so a stored row compares in that canonical form
 * with the batch's write stamp.
 */
function stored<T>(row: T, fields: readonly string[], stamp?: string): T {
    const canonical = canonicalizeTimestampFields(row, fields);
    if (stamp === undefined || typeof (canonical as { updatedAt?: unknown }).updatedAt !== "string") return canonical;
    return { ...canonical, updatedAt: stamp };
}

describe("InMemoryDataAccess", () => {
    it("names one pending item per pending key", async () => {
        const data = new InMemoryDataAccess();
        expect(data.pendingItems()).toEqual([]);

        await data.createTask("One", 1);
        await data.createTask("Two", 1);

        expect(data.pendingItems()).toHaveLength(data.pendingKeys().size);
        expect(data.pendingItems()).toEqual(["Pending item 1", "Pending item 2"]);
    });

    it.each([false, true])("deferred archive preserves the stored Work owner when paused is %s", async paused => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date("2026-01-01T00:03:00.000Z") });
        const task = (await data.createTask("Owner", 2)).value;
        await data.setActiveTask(task.id);
        await data.startWorkTimer();
        if (paused) await data.pauseTimer();
        const before = structuredClone(data.store.state);
        expect(await data.archiveDeferredTask(task.id)).toEqual({ state: before, value: "owner" });
        expect(data.store.state).toEqual(before);
    });

    it("deferred archive archives a non-owner without completing it or changing the Work timer", async () => {
        const data = new InMemoryDataAccess();
        const owner = (await data.createTask("Owner", 2)).value;
        const other = (await data.createTask("Other", 2)).value;
        await data.setActiveTask(owner.id);
        await data.startWorkTimer();
        const before = structuredClone(data.store.state);
        const result = await data.archiveDeferredTask(other.id);
        expect(result.value).toBe("finalized");
        expect(data.store.state).toEqual({ ...before, tasks: { ...before.tasks, [other.id]: { ...other, archived: true } } });
        expect(result.state).toEqual(data.store.state);
    });

    it.each([false, true])("deferred finalize preserves the stored Work owner when paused is %s", async paused => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date("2026-01-01T00:03:00.000Z") });
        const task = (await data.createTask("Owner", 2)).value;
        await data.setActiveTask(task.id);
        await data.startWorkTimer();
        if (paused) await data.pauseTimer();
        const before = structuredClone(data.store.state);
        expect(await data.finalizeDeferredTask(task.id)).toEqual({ state: before, value: "owner" });
        expect(data.store.state).toEqual(before);
    });

    it("deferred finalize finalizes a non-owner and preserves the stored Work timer", async () => {
        const now = new Date("2026-01-01T00:03:00.000Z");
        const data = new InMemoryDataAccess(undefined, { now: () => now });
        const owner = (await data.createTask("Owner", 2)).value;
        const other = (await data.createTask("Other", 2)).value;
        await data.setActiveTask(owner.id);
        await data.startWorkTimer();
        const timer = structuredClone(data.store.state.timer);
        const result = await data.finalizeDeferredTask(other.id);
        expect(result.value).toBe("finalized");
        expect(data.store.state.tasks[other.id]).toMatchObject({ completed_at: now.toISOString(), archived: true });
        expect(result.state).toEqual(data.store.state);
        expect(data.store.state.timer).toEqual(timer);
    });

    it("returns cloned state and keeps PM ui out of the server slice", async () => {
        const data = new InMemoryDataAccess();
        const created = await data.createTask("Task", 2);
        created.value.name = "mutated";
        expect((await data.fetchState()).state.tasks[created.value.id].name).toBe("Task");
        await data.savePMState({ projects: {}, tasks: {}, meta: { initializedAt: "now" } });
        expect(await data.loadPMState()).toEqual({ projects: {}, tasks: {}, meta: { initializedAt: "now" } });
    });

    it("allows one winner for concurrent completion", async () => {
        const state = makeAppState({
            active_task: "t1",
            tasks: { t1: { id: "t1", name: "Task", target_pomodoros: 1, completed_pomodoros: 0, created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false } },
            timer: makeActiveTimer({ task_id: "t1", ends_at: "2026-01-01T00:00:10.000Z" }),
        });
        const options = { now: () => new Date("2026-01-01T00:01:00.000Z"), createLogId: () => "log-winner" };
        const store = { state, pmState: null, completed: false } as any;
        const first = new InMemoryDataAccess(store, options);
        const second = new InMemoryDataAccess(store, options);
        const results = await Promise.all([first.completeTimer(), second.completeTimer()]);
        expect(results.filter((result) => result.applied)).toHaveLength(1);
        expect(store.state.logs).toHaveLength(1);
        expect(store.state.logs[0].id).toBe("log-winner");
    });

    it("reconciles an expired timer once and ignores paused timers", async () => {
        const initial = makeAppState({ active_task: "t1", tasks: { t1: { id: "t1", name: "Task", target_pomodoros: 1, completed_pomodoros: 0, created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false } }, timer: makeActiveTimer({ ends_at: "2026-01-01T00:00:10.000Z" }) });
        const data = new InMemoryDataAccess(initial, { now: () => new Date("2026-01-01T00:01:00.000Z"), createLogId: () => "log-reconciled" });
        expect((await data.fetchState()).reconciledTimer?.applied).toBe(true);
        expect(data.store.state.logs).toHaveLength(1);
        expect(data.store.state.logs[0].id).toBe("log-reconciled");
        expect((await data.fetchState()).reconciledTimer).toBeNull();
        const paused = new InMemoryDataAccess({ ...initial, timer: makeActiveTimer({ ends_at: "2026-01-01T00:00:10.000Z", paused: true }) }, { now: () => new Date("2026-01-01T00:01:00.000Z") });
        expect((await paused.fetchState()).reconciledTimer).toBeNull();
    });

    it("persists the shared window remainder and identity when switching", async () => {
        let now = new Date("2026-01-01T00:00:00.000Z");
        const data = new InMemoryDataAccess(undefined, { now: () => now });
        const first = (await data.createTask("First", 2)).value;
        const second = (await data.createTask("Second", 2)).value;
        await data.setActiveTask(first.id);
        const started = await data.startWorkTimer();
        now = new Date("2026-01-01T00:10:00.000Z");
        const switched = await data.setActiveTask(second.id);
        expect(switched.state.timer).toMatchObject({ task_id: second.id, planned_secs: 900,
            ends_at: started.value.ends_at, window_started_at: started.value.window_started_at });
        expect(data.store.state.tasks[first.id].completed_pomodoros).toBe(0.4);
        now = new Date("2026-01-01T00:25:00.000Z");
        expect((await data.completeTimer(switched.state.timer!)).applied).toBe(true);
        expect(data.store.state.tasks[second.id].completed_pomodoros).toBe(0.6);
        await data.discardPendingChanges();
        expect(data.store.state.timer).toBeNull();
    });

    it("records sync calls, reports pending, and resets pending on success", async () => {
        const onSync = vi.fn();
        const data = new InMemoryDataAccess(makeAppState(), { onSync });
        expect(data.isInitialized()).toBe(true);
        expect(data.pendingCount()).toBe(0);

        await data.createTask("Task", 1);
        expect(data.pendingCount()).toBe(1);

        const result = await data.sync({ reason: "manual" });
        expect(onSync).toHaveBeenCalledWith({ reason: "manual" });
        expect(data.syncCalls).toEqual([{ reason: "manual" }]);
        expect(result.initialized).toBe(true);
        expect(result.pendingCount).toBe(0);
        expect(data.pendingCount()).toBe(0);
    });

    it("keeps pending when onSync rejects and passes best-effort flags through", async () => {
        const onSync = vi.fn(() => {
            throw new Error("network down");
        });
        const data = new InMemoryDataAccess(makeAppState(), { onSync });
        await data.updateSettings({ ...defaultSettings, work_minutes: 30 });
        await expect(data.sync({ reason: "pagehide", bestEffort: true })).rejects.toThrow("network down");
        expect(data.syncCalls).toEqual([{ reason: "pagehide", bestEffort: true }]);
        expect(data.pendingCount()).toBe(1);
    });

    it("notifies subscribers after local commands and on reloadFromStorage", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const listener = vi.fn();
        const unsubscribe = data.subscribe(listener);

        await data.createTask("Task", 1);
        expect(listener).toHaveBeenCalledTimes(1);

        data.reloadFromStorage();
        expect(listener).toHaveBeenCalledTimes(2);

        unsubscribe();
        await data.createTask("Again", 1);
        expect(listener).toHaveBeenCalledTimes(2);
    });

    it("deletes tasks and logs through the extended interface", async () => {
        const log = { id: "log-1", task_id: "t1", duration_minutes: 25, finished_at: "2026-01-01T00:25:00.000Z", was_break: false, break_skipped: false };
        const data = new InMemoryDataAccess(makeAppState({ tasks: { t1: { id: "t1", name: "Task", target_pomodoros: 1, completed_pomodoros: 0, created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false } }, logs: [log] }));

        await data.deleteTask("t1");
        expect((await data.fetchState()).state.tasks.t1).toBeUndefined();

        await data.deletePomodoroLog("log-1");
        expect((await data.fetchState()).state.logs).toHaveLength(0);

        await expect(data.deletePomodoroLog("missing")).rejects.toThrow(/Log not found/);
    });

    it("applies PM staging without touching the PM UI slice", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState({ projects: {}, tasks: {}, meta: { initializedAt: "now" } });
        expect(data.pendingCount()).toBe(1);
        await data.sync({ reason: "bootstrap" });
        expect(data.pendingCount()).toBe(0);
        expect(await data.loadPMState()).toEqual({ projects: {}, tasks: {}, meta: { initializedAt: "now" } });
    });

    it("round-trips habits and completions as clones with one pending item and one notification", async () => {
        const data = new InMemoryDataAccess(makeAppState(), { now: () => new Date("2026-01-02T00:00:00.000Z") });
        const listener = vi.fn();
        const unsubscribe = data.subscribe(listener);

        await seedCollections(data, { habits: [H("h1", { name: "Morning" })], habitCompletions: [HC("c1", "h1", { bucket: "2026-01-02" })] });
        expect(listener).toHaveBeenCalledTimes(1);
        expect(data.pendingCount()).toBe(1);

        const loaded = await data.loadHabits();
        expect(loaded.habits).toEqual([stored(H("h1", { name: "Morning" }), VALUE_TIMESTAMP_FIELDS.habit, "2026-01-02T00:00:00.000000Z")]);
        expect(loaded.completions).toEqual([stored(HC("c1", "h1", { bucket: "2026-01-02" }), VALUE_TIMESTAMP_FIELDS.habitCompletion, "2026-01-02T00:00:00.000000Z")]);
        // Fresh clones: mutating the loaded arrays cannot mutate the store.
        loaded.habits[0].name = "mutated";
        loaded.completions[0].bucket = "mutated";
        expect(await data.loadHabits()).toEqual({
            habits: [stored(H("h1", { name: "Morning" }), VALUE_TIMESTAMP_FIELDS.habit, "2026-01-02T00:00:00.000000Z")],
            completions: [stored(HC("c1", "h1", { bucket: "2026-01-02" }), VALUE_TIMESTAMP_FIELDS.habitCompletion, "2026-01-02T00:00:00.000000Z")],
        });

        // A second batch deletes the old completion and adds a new one, and
        // notifies exactly once. A completion cannot outlive its habit, so the
        // habit stays while its history moves on.
        await data.applyHabitChanges({
            completions: { delete: ["c1"], create: [HC("c2", "h1", { bucket: "2026-01-03" })] },
        });
        expect(listener).toHaveBeenCalledTimes(2);
        expect(data.pendingCount()).toBe(2);
        expect(await data.loadHabits()).toEqual({
            habits: [stored(H("h1", { name: "Morning" }), VALUE_TIMESTAMP_FIELDS.habit, "2026-01-02T00:00:00.000000Z")],
            completions: [stored(HC("c2", "h1", { bucket: "2026-01-03" }), VALUE_TIMESTAMP_FIELDS.habitCompletion, "2026-01-02T00:00:00.000000Z")],
        });

        unsubscribe();
        await data.applyHabitChanges({});
        expect(listener).toHaveBeenCalledTimes(2);
    });

    it("round-trips pet activity records as clones with one pending item", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const listener = vi.fn();
        data.subscribe(listener);
        const petRecord = {
            id: "pa1",
            activityType: "potty" as const,
            timestamp: "2026-01-01T10:00:00.000Z",
            createdAt: "2026-01-01T10:00:00.000Z",
        };

        await seedCollections(data, { petActivity: [petRecord] });
        expect(listener).toHaveBeenCalledTimes(1);
        expect(data.pendingCount()).toBe(1);
        expect(await data.loadPetActivityRecords()).toEqual([stored(petRecord, VALUE_TIMESTAMP_FIELDS.petActivity)]);

        const loaded = await data.loadPetActivityRecords();
        loaded[0].activityType = "feeding";
        expect((await data.loadPetActivityRecords())[0].activityType).toBe("potty");

        await data.applyPetActivityChanges({ delete: ["pa1"] });
        expect(await data.loadPetActivityRecords()).toEqual([]);
    });

    it("round-trips the pet profile, schedule items, naps, and weight log as clones", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        expect(await data.loadPetProfile()).toBeNull();
        expect(await data.loadPetScheduleItems()).toEqual([]);
        expect(await data.loadPetNapRecords()).toEqual([]);
        expect(await data.loadPetWeightEntries()).toEqual([]);

        const profile: PetProfile = {
            id: "p1",
            name: "Buddy",
            birthDate: "2026-07-10",
            createdAt: "2026-01-01T10:00:00.000Z",
            updatedAt: "2026-01-01T10:00:00.000Z",
        };
        const item: PetScheduleItem = {
            id: "s1",
            activityType: "potty",
            label: "Potty",
            flexibility: "flexible",
            priority: 0,
            recurrence: { mode: "interval", minMinutes: 60, maxMinutes: 90 },
            isActive: true,
            durationMinutes: 10,
            createdAt: "2026-01-01T10:00:00.000Z",
            updatedAt: "2026-01-01T10:00:00.000Z",
        };
        const nap: PetNapRecord = {
            id: "n1",
            start: "2026-01-01T13:00:00.000Z",
            end: null,
            createdAt: "2026-01-01T13:00:00.000Z",
            updatedAt: "2026-01-01T13:00:00.000Z",
        };
        const weight: PetWeightEntry = {
            id: "w1",
            timestamp: "2026-01-01T10:00:00.000Z",
            weight: 4.2,
            createdAt: "2026-01-01T10:00:00.000Z",
            updatedAt: "2026-01-01T10:00:00.000Z",
        };

        await data.savePetProfile(profile);
        await seedCollections(data, { petSchedule: [item] });
        await seedCollections(data, { petNaps: [nap] });
        await seedCollections(data, { petWeights: [weight] });

        const loadedProfile = await data.loadPetProfile();
        loadedProfile!.name = "Mutated";
        expect((await data.loadPetProfile())!.name).toBe("Buddy");

        const loadedItems = await data.loadPetScheduleItems();
        loadedItems[0].label = "Mutated";
        loadedItems[0].durationMinutes = 99;
        expect((await data.loadPetScheduleItems())[0].label).toBe("Potty");
        expect((await data.loadPetScheduleItems())[0].durationMinutes).toBe(10);

        const loadedNaps = await data.loadPetNapRecords();
        loadedNaps[0].end = "2026-01-01T23:59:00.000Z";
        expect((await data.loadPetNapRecords())[0].end).toBeNull();

        const loadedWeights = await data.loadPetWeightEntries();
        loadedWeights[0].weight = 99;
        expect((await data.loadPetWeightEntries())[0].weight).toBe(4.2);

        // Explicit deletes empty the collections; null clears the profile.
        await data.applyPetCollectionChanges("schedule", { delete: ["s1"] });
        await data.applyPetCollectionChanges("nap", { delete: ["n1"] });
        await data.applyPetCollectionChanges("weight", { delete: ["w1"] });
        await data.savePetProfile(null);
        expect(await data.loadPetScheduleItems()).toEqual([]);
        expect(await data.loadPetNapRecords()).toEqual([]);
        expect(await data.loadPetWeightEntries()).toEqual([]);
        expect(await data.loadPetProfile()).toBeNull();
    });

    it("round-trips training skills and fixations as clones", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        expect(await data.loadPetTrainingSkills()).toEqual([]);
        expect(await data.loadPetFixations()).toEqual([]);

        const skill: PetTrainingSkill = {
            id: "k1",
            label: "Sit",
            notes: "",
            status: "introduced",
            resolvedAt: null,
            createdAt: "2026-01-01T10:00:00.000Z",
            updatedAt: "2026-01-01T10:00:00.000Z",
        };
        const fixation: PetFixation = {
            id: "f1",
            label: "Chasing the vacuum",
            notes: "",
            resolvedAt: null,
            resolutionNote: "",
            createdAt: "2026-01-01T10:00:00.000Z",
            updatedAt: "2026-01-01T10:00:00.000Z",
        };

        await seedCollections(data, { petTrainingSkills: [skill] });
        await seedCollections(data, { petFixations: [fixation] });

        const loadedSkills = await data.loadPetTrainingSkills();
        loadedSkills[0].status = "reliable";
        expect((await data.loadPetTrainingSkills())[0].status).toBe("introduced");

        const loadedFixations = await data.loadPetFixations();
        loadedFixations[0].label = "Mutated";
        expect((await data.loadPetFixations())[0].label).toBe("Chasing the vacuum");

        await data.applyPetCollectionChanges("trainingSkill", { delete: ["k1"] });
        await data.applyPetCollectionChanges("fixation", { delete: ["f1"] });
        expect(await data.loadPetTrainingSkills()).toEqual([]);
        expect(await data.loadPetFixations()).toEqual([]);
    });

    it("round-trips pet notable events as clones", async () => {
        const data = new InMemoryDataAccess(makeAppState(), { now: () => new Date("2026-01-02T00:00:00.000Z") });
        expect(await data.loadPetNotableEvents()).toEqual([]);

        const event: PetNotableEvent = {
            id: "e1",
            title: "First reliable sit",
            notes: "held for five seconds",
            timestamp: "2026-07-09T16:00:00.000Z",
            createdAt: "2026-09-17T10:00:00.000Z",
            updatedAt: "2026-09-17T10:00:00.000Z",
        };
        await seedCollections(data, { petNotableEvents: [event] });
        expect(data.pendingCount()).toBe(1);
        expect(await data.loadPetNotableEvents()).toEqual([stored(event, VALUE_TIMESTAMP_FIELDS.petNotableEvent, "2026-01-02T00:00:00.000000Z")]);

        const loaded = await data.loadPetNotableEvents();
        loaded[0].title = "Mutated";
        expect((await data.loadPetNotableEvents())[0].title).toBe("First reliable sit");

        await data.applyPetCollectionChanges("notableEvent", { delete: ["e1"] });
        expect(await data.loadPetNotableEvents()).toEqual([]);
    });
});

type BatchRow = { id: string } & Record<string, unknown>;

interface MemoryBatchSpec {
    label: string;
    read: (store: InMemoryDataStore) => BatchRow[];
    seed: (store: InMemoryDataStore, rows: BatchRow[]) => void;
    make: (id: string, overrides?: Record<string, unknown>) => BatchRow;
    apply: (data: InMemoryDataAccess, changes: RecordChanges<BatchRow>) => Promise<void>;
    patchField: string;
    patchValue: unknown;
    concurrentField: string;
    concurrentValue: unknown;
    valueCarriesUpdatedAt: boolean;
}

const MEM_T0 = "2026-01-01T00:00:00.000000Z";
const MEM_NOW = "2026-01-02T00:00:00.000000Z";
const MEM_T0_DATE = new Date("2026-01-01T00:00:00.000Z");
const MEM_IDS = ["r1", "r2", "r3", "r4", "r5"];

function TD(id: string, overrides: Partial<Todo> = {}): Todo {
    return {
        id,
        title: `Todo ${id}`,
        rule: null,
        dueDate: null,
        estimate: 1,
        currentTaskId: null,
        position: 0,
        isArchived: false,
        createdAt: MEM_T0,
        updatedAt: MEM_T0,
        ...overrides,
    };
}

function TC(id: string, todoId: string): TodoCompletion {
    return { id, todoId, bucket: "2026-01-03", createdAt: MEM_T0, updatedAt: MEM_T0 };
}

function PA(id: string, overrides: Partial<PetActivityRecord> = {}): PetActivityRecord {
    return {
        id,
        activityType: "potty",
        timestamp: "2026-01-01T10:00:00.000000Z",
        createdAt: "2026-01-01T10:00:00.000000Z",
        ...overrides,
    };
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

function PN(id: string, overrides: Partial<PetNapRecord> = {}): PetNapRecord {
    return {
        id,
        start: "2026-01-01T13:00:00.000000Z",
        end: null,
        createdAt: "2026-01-01T13:00:00.000000Z",
        updatedAt: "2026-01-01T13:00:00.000000Z",
        ...overrides,
    };
}

function PW(id: string, overrides: Partial<PetWeightEntry> = {}): PetWeightEntry {
    return {
        id,
        timestamp: "2026-01-01T10:00:00.000000Z",
        weight: 4.2,
        createdAt: "2026-01-01T10:00:00.000000Z",
        updatedAt: "2026-01-01T10:00:00.000000Z",
        ...overrides,
    };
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

function asBatchRow(value: unknown): BatchRow {
    return value as BatchRow;
}

function memoryTracker(id: string): GoalTracker {
    return canonicalizeTimestampFields(createGoalTracker({
        name: `Tracker ${id}`,
        cadence: { kind: "every-n-weeks", weekday: 0, intervalWeeks: 2 },
        cadenceAnchorAt: "2026-10-04",
    }, MEM_T0_DATE, id), VALUE_TIMESTAMP_FIELDS.goalTracker);
}

function memoryBatchSpecs(): MemoryBatchSpec[] {
    const habits = {
        label: "habits",
        read: (store: InMemoryDataStore) => store.habits as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.habits = rows as unknown as Habit[]; },
    };
    const todos = {
        label: "to-dos",
        read: (store: InMemoryDataStore) => store.todos as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.todos = rows as unknown as Todo[]; },
    };
    const trackers = {
        label: "goal trackers",
        read: (store: InMemoryDataStore) => store.goalTrackers as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.goalTrackers = rows as unknown as GoalTracker[]; },
    };
    const goals = {
        label: "goals",
        read: (store: InMemoryDataStore) => store.goals as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.goals = rows as unknown as Goal[]; },
    };
    const checkIns = {
        label: "goal check-ins",
        read: (store: InMemoryDataStore) => store.goalCheckIns as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.goalCheckIns = rows as unknown as GoalCheckIn[]; },
    };
    const activity = {
        label: "pet activity",
        read: (store: InMemoryDataStore) => store.petActivityRecords as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.petActivityRecords = rows as unknown as PetActivityRecord[]; },
    };
    const schedule = {
        label: "pet schedule items",
        read: (store: InMemoryDataStore) => store.petScheduleItems as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.petScheduleItems = rows as unknown as PetScheduleItem[]; },
    };
    const naps = {
        label: "pet naps",
        read: (store: InMemoryDataStore) => store.petNapRecords as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.petNapRecords = rows as unknown as PetNapRecord[]; },
    };
    const weights = {
        label: "pet weight entries",
        read: (store: InMemoryDataStore) => store.petWeightEntries as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.petWeightEntries = rows as unknown as PetWeightEntry[]; },
    };
    const skills = {
        label: "pet training skills",
        read: (store: InMemoryDataStore) => store.petTrainingSkills as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.petTrainingSkills = rows as unknown as PetTrainingSkill[]; },
    };
    const fixations = {
        label: "pet fixations",
        read: (store: InMemoryDataStore) => store.petFixations as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.petFixations = rows as unknown as PetFixation[]; },
    };
    const events = {
        label: "pet notable events",
        read: (store: InMemoryDataStore) => store.petNotableEvents as unknown as BatchRow[],
        seed: (store: InMemoryDataStore, rows: BatchRow[]) => { store.petNotableEvents = rows as unknown as PetNotableEvent[]; },
    };
    return [
        {
            ...habits,
            make: (id, overrides = {}) => asBatchRow(canonicalizeTimestampFields(
                H(id, overrides as Partial<Habit>),
                VALUE_TIMESTAMP_FIELDS.habit,
            )),
            apply: (data, changes) => data.applyHabitChanges({ habits: changes as unknown as RecordChanges<Habit> }),
            patchField: "name",
            patchValue: "Patched habit",
            concurrentField: "description",
            concurrentValue: "From another surface",
            valueCarriesUpdatedAt: true,
        },
        {
            ...todos,
            make: (id, overrides = {}) => asBatchRow(TD(id, overrides as Partial<Todo>)),
            apply: (data, changes) => data.applyTodoChanges({ todos: changes as unknown as RecordChanges<Todo> }),
            patchField: "title",
            patchValue: "Patched todo",
            concurrentField: "dueDate",
            concurrentValue: "2026-02-01",
            valueCarriesUpdatedAt: true,
        },
        {
            ...trackers,
            make: (id, overrides = {}) => asBatchRow(canonicalizeTimestampFields(createGoalTracker({
                name: `Tracker ${id}`,
                cadence: { kind: "every-n-weeks", weekday: 0, intervalWeeks: 2 },
                cadenceAnchorAt: "2026-10-04",
                ...(overrides as Partial<GoalTracker>),
            }, MEM_T0_DATE, id), VALUE_TIMESTAMP_FIELDS.goalTracker)),
            apply: (data, changes) =>
                data.applyGoalChanges({ trackers: changes as unknown as RecordChanges<GoalTracker> }),
            patchField: "name",
            patchValue: "Patched tracker",
            concurrentField: "purpose",
            concurrentValue: "From another surface",
            valueCarriesUpdatedAt: true,
        },
        {
            ...goals,
            make: (id, overrides = {}) => asBatchRow(canonicalizeTimestampFields(createGoal({
                trackerId: "tracker-base",
                title: `Goal ${id}`,
                ...(overrides as Partial<Goal>),
            }, MEM_T0_DATE, id), VALUE_TIMESTAMP_FIELDS.goal)),
            apply: (data, changes) => data.applyGoalChanges({ goals: changes as unknown as RecordChanges<Goal> }),
            patchField: "title",
            patchValue: "Patched goal",
            concurrentField: "notes",
            concurrentValue: "From another surface",
            valueCarriesUpdatedAt: true,
        },
        {
            ...checkIns,
            make: (id, overrides = {}) => asBatchRow(canonicalizeTimestampFields(createGoalCheckIn({
                goalId: "goal-base",
                periodStart: "2026-10-04",
                ...(overrides as Partial<GoalCheckIn>),
            }, MEM_T0_DATE, id), VALUE_TIMESTAMP_FIELDS.goalCheckIn)),
            apply: (data, changes) =>
                data.applyGoalChanges({ checkIns: changes as unknown as RecordChanges<GoalCheckIn> }),
            patchField: "did",
            patchValue: "Patched progress",
            concurrentField: "current",
            concurrentValue: "From another surface",
            valueCarriesUpdatedAt: true,
        },
        {
            ...activity,
            make: (id, overrides = {}) => asBatchRow(PA(id, overrides as Partial<PetActivityRecord>)),
            apply: (data, changes) =>
                data.applyPetActivityChanges(changes as unknown as RecordChanges<PetActivityRecord>),
            patchField: "durationMinutes",
            patchValue: 15,
            concurrentField: "timestamp",
            concurrentValue: "2026-01-01T09:30:00.000000Z",
            valueCarriesUpdatedAt: false,
        },
        {
            ...schedule,
            make: (id, overrides = {}) => asBatchRow(PSI(id, overrides as Partial<PetScheduleItem>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("schedule", changes as unknown as RecordChanges<PetScheduleItem>),
            patchField: "label",
            patchValue: "Patched schedule",
            concurrentField: "priority",
            concurrentValue: 9,
            valueCarriesUpdatedAt: true,
        },
        {
            ...naps,
            make: (id, overrides = {}) => asBatchRow(PN(id, overrides as Partial<PetNapRecord>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("nap", changes as unknown as RecordChanges<PetNapRecord>),
            patchField: "end",
            patchValue: "2026-01-01T13:45:00.000000Z",
            concurrentField: "start",
            concurrentValue: "2026-01-01T12:30:00.000000Z",
            valueCarriesUpdatedAt: true,
        },
        {
            ...weights,
            make: (id, overrides = {}) => asBatchRow(PW(id, overrides as Partial<PetWeightEntry>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("weight", changes as unknown as RecordChanges<PetWeightEntry>),
            patchField: "weight",
            patchValue: 5.5,
            concurrentField: "timestamp",
            concurrentValue: "2026-01-01T09:30:00.000000Z",
            valueCarriesUpdatedAt: true,
        },
        {
            ...skills,
            make: (id, overrides = {}) => asBatchRow(PK(id, overrides as Partial<PetTrainingSkill>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("trainingSkill", changes as unknown as RecordChanges<PetTrainingSkill>),
            patchField: "label",
            patchValue: "Patched skill",
            concurrentField: "notes",
            concurrentValue: "From another surface",
            valueCarriesUpdatedAt: true,
        },
        {
            ...fixations,
            make: (id, overrides = {}) => asBatchRow(PF(id, overrides as Partial<PetFixation>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("fixation", changes as unknown as RecordChanges<PetFixation>),
            patchField: "label",
            patchValue: "Patched fixation",
            concurrentField: "notes",
            concurrentValue: "From another surface",
            valueCarriesUpdatedAt: true,
        },
        {
            ...events,
            make: (id, overrides = {}) => asBatchRow(PE(id, overrides as Partial<PetNotableEvent>)),
            apply: (data, changes) =>
                data.applyPetCollectionChanges("notableEvent", changes as unknown as RecordChanges<PetNotableEvent>),
            patchField: "title",
            patchValue: "Patched event",
            concurrentField: "notes",
            concurrentValue: "From another surface",
            valueCarriesUpdatedAt: true,
        },
    ];
}

function memoryPatched(spec: MemoryBatchSpec, base: BatchRow): BatchRow {
    return {
        ...base,
        [spec.patchField]: spec.patchValue,
        ...(spec.valueCarriesUpdatedAt ? { updatedAt: MEM_NOW } : {}),
    };
}

describe("batch record changes", () => {
    it.each(memoryBatchSpecs())(
        "$label: patches only the listed fields and keeps a concurrent field",
        async (spec) => {
            const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
            spec.seed(data.store, MEM_IDS.map((id) => spec.make(id)));
            spec.seed(data.store, spec.read(data.store).map((row) =>
                row.id === "r1" ? { ...row, [spec.concurrentField]: spec.concurrentValue } : row));

            await spec.apply(data, {
                patch: [{ id: "r1", fields: { [spec.patchField]: spec.patchValue }, base: spec.make("r1") }],
            });

            const r1 = spec.read(data.store).find((row) => row.id === "r1");
            expect(r1).toEqual({
                ...memoryPatched(spec, spec.make("r1")),
                [spec.concurrentField]: spec.concurrentValue,
            });
        },
    );

    it.each(memoryBatchSpecs())("$label: untouched records stay unchanged", async (spec) => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        spec.seed(data.store, MEM_IDS.map((id) => spec.make(id)));

        await spec.apply(data, {
            patch: [{ id: "r1", fields: { [spec.patchField]: spec.patchValue }, base: spec.make("r1") }],
        });

        const rows = spec.read(data.store);
        for (const id of ["r2", "r3", "r4", "r5"]) {
            expect(rows.find((row) => row.id === id)).toEqual(spec.make(id));
        }
    });

    it.each(memoryBatchSpecs())("$label: a patch on a missing record recreates it", async (spec) => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        spec.seed(data.store, MEM_IDS.filter((id) => id !== "r1").map((id) => spec.make(id)));

        await spec.apply(data, {
            patch: [{ id: "r1", fields: { [spec.patchField]: spec.patchValue }, base: spec.make("r1") }],
        });

        expect(spec.read(data.store).find((row) => row.id === "r1")).toEqual(memoryPatched(spec, spec.make("r1")));
    });

    it.each(memoryBatchSpecs())("$label: deletes stored ids and ignores unknown ones", async (spec) => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        spec.seed(data.store, MEM_IDS.map((id) => spec.make(id)));

        await spec.apply(data, { delete: ["r3", "not-stored"] });

        expect(spec.read(data.store).map((row) => row.id).sort()).toEqual(["r1", "r2", "r4", "r5"]);
    });

    it.each(memoryBatchSpecs())("$label: creates a record with the batch stamp", async (spec) => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        spec.seed(data.store, MEM_IDS.map((id) => spec.make(id)));

        await spec.apply(data, { create: [spec.make("r6")] });

        expect(spec.read(data.store).find((row) => row.id === "r6")).toEqual({
            ...spec.make("r6"),
            ...(spec.valueCarriesUpdatedAt ? { updatedAt: MEM_NOW } : {}),
        });
    });

    it.each(memoryBatchSpecs())("$label: an empty batch is a no-op with no notification", async (spec) => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        spec.seed(data.store, MEM_IDS.map((id) => spec.make(id)));
        const pending = data.pendingCount();
        const listener = vi.fn();
        const unsubscribe = data.subscribe(listener);

        await spec.apply(data, {});
        await spec.apply(data, { create: [], patch: [], delete: [] });
        await spec.apply(data, { delete: ["not-stored"] });

        expect(data.pendingCount()).toBe(pending);
        expect(listener).not.toHaveBeenCalled();
        expect(spec.read(data.store)).toEqual(MEM_IDS.map((id) => spec.make(id)));
        unsubscribe();
    });

    it("counts one Pending item and one notification per non-empty batch", async () => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        data.store.habits = [H("h1"), H("h2")];
        const listener = vi.fn();
        data.subscribe(listener);

        await data.applyHabitChanges({
            habits: {
                patch: [{ id: "h1", fields: { name: "Renamed" }, base: H("h1") }],
                create: [H("h3")],
            },
        });

        expect(data.pendingCount()).toBe(1);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(data.store.habits.map((habit) => habit.name)).toEqual(["Renamed", "Habit h2", "Habit h3"]);
    });

    it("deleting a habit removes its completions", async () => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        data.store.habits = [H("h1"), H("h2")];
        data.store.habitCompletions = [HC("c1", "h1"), HC("c2", "h2")];

        await data.applyHabitChanges({ habits: { delete: ["h1"] } });

        expect(data.store.habits.map((habit) => habit.id)).toEqual(["h2"]);
        expect(data.store.habitCompletions.map((completion) => completion.id)).toEqual(["c2"]);
    });

    it("deleting a to-do removes its completions", async () => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        data.store.todos = [TD("d1"), TD("d2")];
        data.store.todoCompletions = [TC("q1", "d1"), TC("q2", "d2")];

        await data.applyTodoChanges({ todos: { delete: ["d1"] } });

        expect(data.store.todos.map((todo) => todo.id)).toEqual(["d2"]);
        expect(data.store.todoCompletions.map((completion) => completion.id)).toEqual(["q2"]);
    });

    it("drops an orphan completion create without writing or notifying", async () => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        data.store.habits = [H("h1")];
        const pending = data.pendingCount();
        const listener = vi.fn();
        const unsubscribe = data.subscribe(listener);

        await data.applyHabitChanges({ completions: { create: [HC("c-orphan", "missing")] } });

        expect(data.store.habitCompletions).toEqual([]);
        expect(data.pendingCount()).toBe(pending);
        expect(listener).not.toHaveBeenCalled();
        unsubscribe();
    });

    it("keeps a completion create whose habit is created in the same batch", async () => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });

        await data.applyHabitChanges({
            habits: { create: [H("h9")] },
            completions: { create: [HC("c9", "h9")] },
        });

        expect(data.store.habits.map((habit) => habit.id)).toEqual(["h9"]);
        expect(data.store.habitCompletions).toEqual([
            { ...HC("c9", "h9", { updatedAt: MEM_NOW }), createdAt: MEM_T0 },
        ]);
    });

    it("stamps a goal row strictly after a future stored Edit time", async () => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        const future = "2027-01-01T00:00:00.000000Z";
        const goal = {
            ...canonicalizeTimestampFields(createGoal({
                trackerId: "tracker-base",
                title: "Ship",
            }, MEM_T0_DATE, "g1"), VALUE_TIMESTAMP_FIELDS.goal),
            updatedAt: future,
        };
        data.store.goals = [goal];

        await data.applyGoalChanges({
            goals: { patch: [{ id: "g1", fields: { title: "Ship v2" }, base: goal }] },
        });

        expect(data.store.goals[0].title).toBe("Ship v2");
        expect(data.store.goals[0].updatedAt).toBe(strictlyAfter(future));
        expect(data.store.goals[0].updatedAt! > future).toBe(true);
    });

    it("rejects a goal tracker build key that moves backwards without writing", async () => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        const tracker: GoalTracker = { ...memoryTracker("t1"), lastBuiltPeriodStart: "2026-10-11" };
        data.store.goalTrackers = [tracker];

        await expect(data.applyGoalChanges({
            trackers: { patch: [{
                id: "t1",
                fields: { lastBuiltPeriodStart: "2026-10-04" },
                base: { ...memoryTracker("t1"), lastBuiltPeriodStart: "2026-10-04" },
            }] },
        })).rejects.toThrow("cannot move backwards");

        expect(data.store.goalTrackers).toEqual([tracker]);
        expect(data.pendingCount()).toBe(0);
    });

    it("rejects an invalid tracker, goal and check-in payload without writing", async () => {
        const data = new InMemoryDataAccess(undefined, { now: () => new Date(MEM_NOW) });
        data.store.habits = [H("h1")];

        await expect(data.applyGoalChanges({
            trackers: { create: [{ id: "t1" } as unknown as GoalTracker] },
        })).rejects.toThrow("Invalid goals payload");
        await expect(data.applyGoalChanges({
            goals: { create: [{ id: "g1" } as unknown as Goal] },
        })).rejects.toThrow("Invalid goals payload");
        await expect(data.applyGoalChanges({
            checkIns: { create: [{ id: "c1" } as unknown as GoalCheckIn] },
        })).rejects.toThrow("Invalid goals payload");

        expect(data.store.goalTrackers).toEqual([]);
        expect(data.store.goals).toEqual([]);
        expect(data.store.goalCheckIns).toEqual([]);
        expect(data.pendingCount()).toBe(0);
    });
});

describe("energy data access", () => {
    it("inserts once, patches existing fields only, and preserves energy on reset", async () => {
        const data = new InMemoryDataAccess();
        const row = composeEnergyEntry({ workWindowId: "2026-11-15T10:00:00.000Z",
            prefill: { energy: 4, clarity: 3 }, explicit: {}, now: "2026-11-15T10:00:00.000Z" });
        expect(await data.setEnergyRating("missing", { energy: 2 }, "later")).toBe(false);
        expect(await data.loadEnergyEntries()).toEqual([]);
        expect(await data.createEnergyEntry(row)).toBe(true);
        expect(await data.createEnergyEntry({ ...row, energy: 1 })).toBe(false);
        expect(await data.loadEnergyEntries()).toEqual([row]);
        const pending = data.pendingCount();
        expect(await data.setEnergyRating(row.work_window_id, {}, "ignored")).toBe(false);
        expect(data.pendingCount()).toBe(pending);
        expect(await data.loadEnergyEntries()).toEqual([row]);
        expect(await data.setEnergyRating(row.work_window_id, { clarity: 5 }, "2026-11-15T11:00:00.000Z")).toBe(true);
        expect(await data.loadEnergyEntries()).toEqual([{ ...row, clarity: 5, clarity_carried: false, updated_at: "2026-11-15T11:00:00.000Z" }]);
        expect(await data.setEnergyRating(row.work_window_id, { energy: null, caffeine: true }, "2026-11-15T12:00:00.000Z")).toBe(true);
        const final = [{ ...row, energy: null, energy_carried: false, clarity: 5, clarity_carried: false,
            caffeine: true, updated_at: "2026-11-15T12:00:00.000Z" }];
        expect(await data.loadEnergyEntries()).toEqual(final);
        await data.resetAppState();
        expect(await data.loadEnergyEntries()).toEqual(final);
    });
});
