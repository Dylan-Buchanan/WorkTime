import { acknowledgedPM } from "./pmRecords";
import { emptyPMRecords } from "../staging/types";
import { describe, expect, it, vi, afterEach } from "vitest";
import { composeEnergyEntry } from "../../energy";
import { StagedDataAccess } from "../StagedDataAccess";
import type { ActiveTimer, Habit, HabitCompletion, PomodoroLogEntry, Task } from "../../../state/types";
import { defaultAppState } from "../../engine";
import { LocalStagingStore, stagingKey, type StorageLike } from "../staging/LocalStagingStore";
import type { StoreChangeOrigin } from "../staging/LocalStagingStore";
import type { PendingTimerCompletion, SyncSnapshot, TimerStateSlice } from "../staging/types";
import { DataAccessAuthError, DataAccessJwtTimingError, DataAccessNetworkError, isSurfaceBehind } from "../DataAccess";
import type { PushOutcome, PushPlan, SyncRemote } from "./types";
import { timerGenerationKey } from "./timerCompletions";
import { withoutRejected } from "./merge";
import { canonicalTimestamp, canonicalizeTimestampFields, compareTimestamps, strictlyAfter, VALUE_TIMESTAMP_FIELDS } from "./timestamps";
import { SyncCoordinator } from "./SyncCoordinator";

const OWNER = "owner-a";
const NOW = new Date("2026-01-10T00:26:00.000Z");
const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-01-02T00:00:00.000Z";
const T2 = "2026-01-03T00:00:00.000Z";
const C1 = canonicalTimestamp(T1);
const C2 = canonicalTimestamp(T2);
const WIPE = "2026-01-05T00:00:00.000Z";

function clone<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function T(id: string, overrides: Partial<Task> = {}): Task {
    return {
        id,
        name: `Task ${id}`,
        target_pomodoros: 2,
        completed_pomodoros: 0,
        created_at: T0,
        completed_at: null,
        break_skips: 0,
        archived: false,
        ...overrides,
    };
}

function LOG(id: string, overrides: Partial<PomodoroLogEntry> = {}): PomodoroLogEntry {
    return {
        id,
        task_id: "t1",
        duration_minutes: 25,
        finished_at: "2026-01-10T00:26:00.000Z",
        was_break: false,
        break_skipped: false,
        ...overrides,
    };
}

function H(id: string, overrides: Partial<Habit> = {}): Habit {
    return {
        id,
        name: `Habit ${id}`,
        description: "",
        color: "#ffffff",
        frequency: "daily",
        position: 0,
        isArchived: false,
        createdAt: T0,
        updatedAt: T0,
        ...overrides,
    };
}

function HC(id: string, habitId: string, overrides: Partial<HabitCompletion> = {}): HabitCompletion {
    return {
        id,
        habitId,
        bucket: "2026-01-01",
        createdAt: T0,
        updatedAt: T0,
        ...overrides,
    };
}

function TIMER(overrides: Partial<ActiveTimer> = {}): ActiveTimer {
    return {
        task_id: "t1",
        started_at: "2026-01-10T00:00:00.000Z",
        ends_at: "2026-01-10T00:25:00.000Z",
        kind: "Work",
        paused: false,
        paused_remaining_secs: 0,
        planned_secs: 25 * 60,
        accumulated_secs: 0,
        ...overrides,
    };
}

function timerSlice(timer: ActiveTimer | null, cycle = 0): TimerStateSlice {
    return { active_task: "t1", current_cycle_pomodoros: cycle, timer };
}

function snapshot(overrides: Partial<SyncSnapshot> = {}): SyncSnapshot {
    return {
        tasks: {},
        logs: {},
        habits: {},
        habitCompletions: {},
        todos: {},
        todoCompletions: {},
        settings: { value: { ...defaultAppState().settings }, updatedAt: T0 },
        timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: T0, completed: false },
        ...emptyPMRecords(),
        petActivityRecords: {}, petProfile: { value: null, updatedAt: null }, petScheduleItems: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {}, goals: {}, goalUpdatedAt: {}, goalTombstones: {}, goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        petNapRecords: {}, energyEntries: {}, petWeightEntries: {}, petTrainingSkills: {}, petFixations: {}, petNotableEvents: {},
        ...overrides,
    };
}

function makeStorage(): StorageLike {
    const map = new Map<string, string>();
    return {
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => {
            map.set(key, value);
        },
        removeItem: (key) => {
            map.delete(key);
        },
    };
}

/** A push outcome in which the server accepted every planned record. */
function ACCEPTED_ALL(): PushOutcome {
    return { rejectedOlder: [], failed: [] };
}

/** Applies a plan's acknowledged values to the fake server snapshot. */
function applyPlanToServer(server: SyncSnapshot, plan: PushPlan): void {
    const ack = plan.acknowledged;
    for (const [id, row] of Object.entries(ack.energyUpserts ?? {})) {
        const previous = server.energyEntries[id];
        if (!previous || compareTimestamps(row.updatedAt, previous.updatedAt) > 0) {
            server.energyEntries[id] = clone(row);
        }
    }
    for (const [kind, key] of [["goalTrackers", "goalTrackerUpserts"], ["goals", "goalUpserts"], ["goalCheckIns", "goalCheckInUpserts"]] as const) {
        for (const [id, row] of Object.entries(ack[key] ?? {})) {
            (server[kind] as Record<string, unknown>)[id] = clone(row);
        }
    }
    for (const [id, value] of Object.entries(ack.taskUpserts)) {
        server.tasks[id] = { value: clone(value.value), updatedAt: value.updatedAt };
    }
    for (const id of Object.keys(ack.taskTombstones)) {
        delete server.tasks[id];
    }
    for (const [id, log] of Object.entries(ack.logUpserts)) {
        server.logs[id] = clone(log);
    }
    for (const id of Object.keys(ack.logTombstones)) {
        delete server.logs[id];
    }
    for (const [id, value] of Object.entries(ack.habitUpserts)) {
        // Mirror the RPC's strict `excluded.updated_at > habits.updated_at`
        // LWW gate so the fake can model a rejected stale/equal-stamp upsert.
        const existing = server.habits[id];
        if (!existing || compareTimestamps(value.updatedAt, existing.updatedAt) > 0) {
            server.habits[id] = { value: clone(value.value), updatedAt: value.updatedAt };
        }
    }
    for (const id of Object.keys(ack.habitTombstones)) {
        delete server.habits[id];
    }
    for (const [id, completion] of Object.entries(ack.habitCompletionUpserts)) {
        // Mirror the RPC's `on conflict (habit_id, bucket) do nothing`: a
        // second id for an already-occupied bucket is replayed as a no-op.
        const key = `${completion.habitId}\u0000${completion.bucket}`;
        const occupied = Object.values(server.habitCompletions).some(
            (existing) => `${existing.habitId}\u0000${existing.bucket}` === key,
        );
        if (!occupied) server.habitCompletions[id] = clone(completion);
    }
    for (const [id, tombstone] of Object.entries(ack.habitCompletionTombstones)) {
        // Mirror the RPC guard: a provenanced (cascaded) completion tombstone
        // is skipped when the parent habit was updated after the deletion stamp,
        // so a revived habit keeps its completion history.
        if (tombstone.habitId !== undefined) {
            const habit = server.habits[tombstone.habitId];
            if (habit && compareTimestamps(habit.updatedAt, tombstone.deletedAt) > 0) continue;
        }
        delete server.habitCompletions[id];
    }
    if (ack.settings) server.settings = clone(ack.settings);
    if (ack.timerState) {
        server.timerState = {
            value: clone(ack.timerState.value),
            updatedAt: ack.timerState.updatedAt,
            completed: !plan.timerState?.newGeneration,
        };
    }
    Object.assign(server, acknowledgedPM(server, ack));
    if (ack.fullWipe) {
        server.tasks = {};
        server.logs = {};
        // Habits and habit completions survive a full wipe on the real server,
        // so the fake models the same behavior and never clears them here.
        if (plan.settings) server.settings = clone(plan.settings);
        if (plan.timerState) {
            server.timerState = {
                value: clone(plan.timerState.value),
                updatedAt: plan.timerState.updatedAt,
                completed: false,
            };
        }
    }
}

/**
 * A transport fake that models a real server well enough for the coordinator:
 * `pull` returns the current server state, the CAS applies a winner when the
 * expected timer matches, and `push` applies the acknowledged plan values. The
 * methods stay typed as `vi.fn` mocks so tests can program failures and deferrals.
 */
function makeRemote(initialServer: SyncSnapshot) {
    const server = clone(initialServer);
    /** The account's last-change marker; tests set it to model another Surface's write. */
    const account: { lastChangedAt: string | null } = { lastChangedAt: null };
    const remote = {
        fetchAccountLastChangedAt: vi.fn<SyncRemote["fetchAccountLastChangedAt"]>(async () => account.lastChangedAt),
        pull: vi.fn<SyncRemote["pull"]>(async () => clone(server)),
        installTimerGeneration: vi.fn<SyncRemote["installTimerGeneration"]>(
            async (_expectedOwnerId, entry) => {
                server.timerState = {
                    value: clone(entry.expectedTimerState),
                    updatedAt: entry.completedAt,
                    completed: false,
                };
            },
        ),
        completeTimer: vi.fn<SyncRemote["completeTimer"]>(async (_expectedOwnerId, entry) => {
            const current = server.timerState.value;
            if (current === null || current.timer === null) return false;
            if (JSON.stringify(current.timer) !== JSON.stringify(entry.expectedTimer)) return false;
            if (entry.log) server.logs[entry.log.id] = clone(entry.log);
            if (entry.taskAfter) {
                server.tasks[entry.taskAfter.id] = { value: clone(entry.taskAfter), updatedAt: entry.completedAt };
            }
            server.timerState = {
                value: clone(entry.resultTimerState),
                updatedAt: entry.completedAt,
                completed: true,
            };
            return true;
        }),
        push: vi.fn<SyncRemote["push"]>(async (_expectedOwnerId, plan) => {
            applyPlanToServer(server, plan);
            return ACCEPTED_ALL();
        }),
        refreshSession: vi.fn<SyncRemote["refreshSession"]>(async () => {}),
        applyGoalCadenceEdit: vi.fn<SyncRemote["applyGoalCadenceEdit"]>(async (_expectedOwnerId, request) => {
            const tracker = server.goalTrackers[request.trackerId];
            if (!tracker) return { status: "stale" };
            const goalIds = new Set(Object.values(server.goals).filter(row => row.value.trackerId === request.trackerId).map(row => row.value.id));
            const actual = Object.values(server.goalCheckIns)
                .filter(row => goalIds.has(row.value.goalId))
                .map(row => ({ id: row.value.id, periodStart: row.value.periodStart, updatedAt: row.updatedAt }))
                .sort((left, right) => left.id.localeCompare(right.id));
            if (JSON.stringify(actual) !== JSON.stringify(request.expectedCheckIns)) return { status: "stale" };
            for (const id of request.checkInDeletes) delete server.goalCheckIns[id];
            for (const { value, updatedAt } of request.checkInUpserts) {
                server.goalCheckIns[value.id] = { value: { ...clone(value), updatedAt }, updatedAt };
            }
            const updatedAt = request.updatedAt;
            server.goalTrackers[request.trackerId] = {
                value: { ...tracker.value, cadence: clone(request.cadence), cadenceAnchorAt: request.cadenceAnchorAt, lastBuiltPeriodStart: null, updatedAt },
                updatedAt,
            };
            return { status: "applied", trackerUpdatedAt: updatedAt };
        }),
    };
    return { remote, server, account };
}

describe("energy coordinator sync", () => {
    it("pushes staged energy, acknowledges its stamp and pulls it on another device", async () => {
        const initial = snapshot();
        const { remote, server } = makeRemote(initial);
        const store = new LocalStagingStore(makeStorage());
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const data = new StagedDataAccess(OWNER, store, coordinator);
        await data.sync({ reason: "manual" });
        const row = composeEnergyEntry({ workWindowId: T1, prefill: { energy: 4, clarity: 3 }, explicit: {}, now: T1 });
        expect(await data.createEnergyEntry(row)).toBe(true);
        expect(data.pendingCount()).toBe(1);
        await data.sync({ reason: "manual" });
        expect(remote.push).toHaveBeenCalledTimes(1);
        expect(remote.push.mock.calls[0][1].energyUpserts).toEqual([{ value: canonicalizeTimestampFields(row, VALUE_TIMESTAMP_FIELDS.energyEntry), updatedAt: C1 }]);
        expect(data.pendingCount()).toBe(0);
        expect(store.read(OWNER).energyUpdatedAt).toEqual({});
        expect(store.read(OWNER).lastSynced!.energyEntries).toEqual({ [T1]: { value: canonicalizeTimestampFields(row, VALUE_TIMESTAMP_FIELDS.energyEntry), updatedAt: C1 } });
        expect({ ...server, energyEntries: {} }).toEqual(initial);
        const secondStore = new LocalStagingStore(makeStorage());
        const second = new StagedDataAccess(OWNER, secondStore, new SyncCoordinator(OWNER, secondStore, remote, { now: () => NOW }));
        await second.sync({ reason: "manual" });
        expect(await second.loadEnergyEntries()).toEqual([canonicalizeTimestampFields(row, VALUE_TIMESTAMP_FIELDS.energyEntry)]);
        expect(second.pendingCount()).toBe(0);
        expect(await second.setEnergyRating(T1, { clarity: 5 }, T2)).toBe(true);
        await secondStore.discardPendingChanges(OWNER);
        expect(await second.loadEnergyEntries()).toEqual([canonicalizeTimestampFields(row, VALUE_TIMESTAMP_FIELDS.energyEntry)]);
        expect(secondStore.read(OWNER).energyUpdatedAt).toEqual({});
    });
});

function completionEntry(overrides: Partial<PendingTimerCompletion> = {}): PendingTimerCompletion {
    const timer = TIMER();
    return {
        generationKey: timerGenerationKey(timer),
        sequence: 1,
        expectedTimer: timer,
        expectedTimerState: timerSlice(timer, 0),
        resultTimerState: timerSlice(null, 1),
        taskBefore: T("t1", { completed_pomodoros: 0 }),
        taskAfter: T("t1", { completed_pomodoros: 1 }),
        log: LOG("log-1"),
        localOnlyGeneration: false,
        completedAt: NOW.toISOString(),
        ...overrides,
    };
}

/** Persists an initialized record whose local state already applied `entry`. */
async function seedCompletion(store: LocalStagingStore, entry: PendingTimerCompletion, baseline: SyncSnapshot): Promise<void> {
    await store.update(OWNER, (current) => ({
        ...current,
        initialized: true,
        lastSynced: clone(baseline),
        state: {
            ...current.state,
            tasks: entry.taskAfter ? { [entry.taskAfter.id]: clone(entry.taskAfter) } : {},
            logs: [clone(entry.log)],
            active_task: entry.resultTimerState.active_task,
            current_cycle_pomodoros: entry.resultTimerState.current_cycle_pomodoros,
            timer: entry.resultTimerState.timer,
        },
        taskUpdatedAt: entry.taskAfter ? { [entry.taskAfter.id]: entry.completedAt } : {},
        timerUpdatedAt: entry.completedAt,
        timerCompleted: true,
        pendingCompletions: [clone(entry)],
    }));
}

describe("SyncCoordinator", () => {
    it("waits and recovers from a JWT timing failure during automatic sync while retaining staged work", async () => {
        const { remote, server } = makeRemote(snapshot());
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t1: T("t1") } },
            taskUpdatedAt: { t1: T1 },
        }));
        remote.pull.mockRejectedValueOnce(new DataAccessJwtTimingError(
            "Supabase todos query failed: JWT issued at future (code=PGRST303)",
        )).mockResolvedValue(clone(server));
        let releaseRetry!: () => void;
        const delay = vi.fn(() => new Promise<void>((resolve) => { releaseRetry = resolve; }));
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW, delay });

        const bootstrap = coordinator.sync({ reason: "bootstrap" });
        await vi.waitFor(() => expect(delay).toHaveBeenCalledWith(2_000));
        expect(remote.pull).toHaveBeenCalledTimes(1);
        expect(remote.push).not.toHaveBeenCalled();
        expect(store.read(OWNER).initialized).toBe(false);
        expect(store.read(OWNER).state.tasks.t1).toEqual(T("t1"));
        const focus = coordinator.sync({ reason: "focus" });
        releaseRetry();

        const [first, second] = await Promise.all([bootstrap, focus]);
        expect(first).toEqual(second);
        expect(remote.pull).toHaveBeenCalledTimes(2);
        expect(remote.push).toHaveBeenCalledTimes(1);
        expect(remote.refreshSession).not.toHaveBeenCalled();
        expect(first.pendingCount).toBe(0);
        expect(store.read(OWNER).initialized).toBe(true);
        expect(server.tasks.t1).toBeDefined();
    });

    it("stops after two JWT timing retries and lets a later manual sync recover staged work", async () => {
        const { remote, server } = makeRemote(snapshot());
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t1: T("t1") } },
            taskUpdatedAt: { t1: T1 },
        }));
        const timingError = new DataAccessJwtTimingError("JWT issued at future");
        remote.pull.mockRejectedValueOnce(timingError).mockRejectedValueOnce(timingError)
            .mockRejectedValueOnce(timingError).mockResolvedValue(clone(server));
        const delay = vi.fn(async (_ms: number) => {});
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW, delay });

        await expect(coordinator.sync({ reason: "visibility" })).rejects.toBe(timingError);
        expect(delay.mock.calls.map(([ms]) => ms)).toEqual([2_000, 5_000]);
        expect(remote.pull).toHaveBeenCalledTimes(3);
        expect(remote.push).not.toHaveBeenCalled();
        expect(store.read(OWNER).initialized).toBe(false);
        expect(store.read(OWNER).state.tasks.t1).toEqual(T("t1"));

        const recovered = await coordinator.sync({ reason: "manual" });
        expect(recovered.pendingCount).toBe(0);
        expect(remote.pull).toHaveBeenCalledTimes(4);
        expect(remote.push).toHaveBeenCalledTimes(1);
    });

    it.each(["manual", "pagehide", "close"] as const)("does not delay a %s sync", async (reason) => {
        const { remote } = makeRemote(snapshot());
        remote.pull.mockRejectedValue(new DataAccessJwtTimingError("JWT issued at future"));
        const delay = vi.fn(async (_ms: number) => {});
        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { delay });
        if (reason === "manual") {
            await expect(coordinator.sync({ reason })).rejects.toThrow("JWT issued at future");
        } else {
            await expect(coordinator.sync({ reason, bestEffort: true })).resolves.toMatchObject({ initialized: false });
        }
        expect(remote.pull).toHaveBeenCalledTimes(1);
        expect(delay).not.toHaveBeenCalled();
    });

    it("never writes before a successful bootstrap pull and leaves initialized unchanged", async () => {
        const { remote } = makeRemote(snapshot());
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t1: T("t1") } },
            taskUpdatedAt: { t1: T1 },
        }));
        remote.pull.mockRejectedValue(new Error("network down"));

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        await expect(coordinator.sync({ reason: "manual" })).rejects.toThrow("network down");

        expect(remote.pull).toHaveBeenCalledWith(OWNER);
        expect(remote.push).not.toHaveBeenCalled();
        expect(remote.completeTimer).not.toHaveBeenCalled();
        expect(remote.installTimerGeneration).not.toHaveBeenCalled();

        const record = store.read(OWNER);
        expect(record.initialized).toBe(false);
        expect(record.state.tasks.t1).toBeDefined();
        expect(record.taskUpdatedAt.t1).toBe(T1);
    });

    it("pulls before any write, merges, then pushes only the delta and advances the baseline", async () => {
        const { remote } = makeRemote(snapshot({ tasks: { t1: { value: T("t1"), updatedAt: T1 } } }));
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t2: T("t2") } },
            taskUpdatedAt: { t2: T1 },
        }));

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.push).toHaveBeenCalledTimes(1);
        const plan = remote.push.mock.calls[0][1];
        expect(plan.taskUpserts).toEqual([{ value: T("t2"), updatedAt: C1 }]);

        const record = store.read(OWNER);
        expect(record.initialized).toBe(true);
        expect(record.lastSynced?.tasks.t1).toEqual({ value: T("t1"), updatedAt: T1 });
        expect(record.lastSynced?.tasks.t2).toEqual({ value: T("t2"), updatedAt: C1 });
        expect(record.state.tasks.t1).toBeDefined();
        expect(result.pendingCount).toBe(0);
        expect(result.state.tasks.t2).toEqual(T("t2"));
    });

    it("pushes a changed unstamped task once and leaves no pending items", async () => {
        const baseline = snapshot({ tasks: { t1: { value: T("t1", { name: "Base" }), updatedAt: T1 } } });
        const { remote, server } = makeRemote(baseline);
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            initialized: true,
            lastSynced: clone(baseline),
            state: { ...current.state, tasks: { t1: T("t1", { name: "Local" }) } },
        }));

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.push).toHaveBeenCalledTimes(1);
        const plan = remote.push.mock.calls[0][1];
        // The merge moves the Edit time past the pulled copy so the server's
        // strict LWW gate accepts the recovered record (ADR-0002).
        expect(plan.taskUpserts).toEqual([{
            value: T("t1", { name: "Local" }),
            updatedAt: strictlyAfter(T1),
        }]);
        expect(server.tasks.t1.value.name).toBe("Local");
        expect(result.pendingCount).toBe(0);
        expect(store.pendingCount(OWNER)).toBe(0);
        expect(store.read(OWNER).taskUpdatedAt.t1).toBeUndefined();

        // The acknowledged push is the baseline now, so the next sync is empty.
        await coordinator.sync({ reason: "manual" });
        expect(remote.push).toHaveBeenCalledTimes(1);
    });

    it("retries an identical sync without pushing duplicate work", async () => {
        const { remote } = makeRemote(snapshot({ tasks: { t1: { value: T("t1"), updatedAt: T1 } } }));
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t2: T("t2") } },
            taskUpdatedAt: { t2: T1 },
        }));

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        await coordinator.sync({ reason: "manual" });
        expect(remote.push).toHaveBeenCalledTimes(1);

        await coordinator.sync({ reason: "manual" });
        expect(remote.push).toHaveBeenCalledTimes(1); // no duplicate work
        expect(remote.pull).toHaveBeenCalledTimes(2);
    });

    it("retains pending data when the push fails after a successful pull", async () => {
        const { remote } = makeRemote(snapshot());
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t1: T("t1") } },
            taskUpdatedAt: { t1: T1 },
        }));
        remote.push.mockRejectedValue(new Error("db down"));

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        await expect(coordinator.sync({ reason: "manual" })).rejects.toThrow("db down");

        const record = store.read(OWNER);
        expect(record.initialized).toBe(true); // pulled baseline persisted
        expect(record.taskUpdatedAt.t1).toBe(C1);
        expect(store.pendingCount(OWNER)).toBe(1);
    });

    it("reports a record that was both skipped and push-failed only once", async () => {
        const { remote } = makeRemote(snapshot({
            tasks: { t1: { value: T("t1"), updatedAt: "garbage" } },
        }));
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t1: T("t1") } },
            taskUpdatedAt: { t1: T1 },
        }));
        remote.push.mockResolvedValue({
            rejectedOlder: [],
            failed: [{ entity: "taskUpserts", id: "t1", reason: "rejected_by_database" }],
        });

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(result.unsynced).toEqual([
            { entity: "taskUpserts", id: "t1", reason: "unreadable_server_edit_time" },
        ]);
    });

    it("pushes unrelated staged changes when a completion retry fails", async () => {
        const entry = completionEntry();
        const baseline = snapshot();
        const { remote } = makeRemote(baseline);
        remote.completeTimer.mockRejectedValue(new Error("completion unavailable"));
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, baseline);
        await store.update(OWNER, (current) => ({
            ...current,
            pmMeta: { initializedAt: T2 },
            pmMetaUpdatedAt: T2,
        }));

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });
        expect(result.completionPending).toBe(true);
        expect(remote.push).toHaveBeenCalledTimes(1);
        expect(remote.push.mock.calls[0][1].pmMeta).toEqual({
            value: { initializedAt: T2 },
            updatedAt: C2,
        });
        expect(store.read(OWNER).pendingCompletions).toHaveLength(1);
        // The finished, unconfirmed Work period counts once; its masked task,
        // log and timer rows travel through the timer RPC and are not counted
        // again. Project Manager metadata was pushed and is no longer pending.
        expect(store.pendingCount(OWNER)).toBe(1);
        expect(result.pendingCount).toBe(1);
    });

    it("still rejects a completion failure that is an auth error and refreshes once", async () => {
        const entry = completionEntry();
        const baseline = snapshot();
        const { remote } = makeRemote(baseline);
        remote.completeTimer.mockRejectedValue(new DataAccessAuthError("DATA_ACCESS_TOKEN_EXPIRED"));
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, baseline);

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        await expect(coordinator.sync({ reason: "manual" })).rejects.toMatchObject({
            name: "DataAccessAuthError",
            code: "DATA_ACCESS_TOKEN_EXPIRED",
        });
        // The auth failure keeps the coordinator's one refresh/retry path.
        expect(remote.refreshSession).toHaveBeenCalledTimes(1);
        expect(remote.completeTimer).toHaveBeenCalledTimes(2);
        expect(remote.push).not.toHaveBeenCalled();
    });

    it("throws the push error when a completion failure is followed by a failed push", async () => {
        const entry = completionEntry();
        const baseline = snapshot();
        const { remote } = makeRemote(baseline);
        remote.completeTimer.mockRejectedValue(new Error("completion unavailable"));
        remote.push.mockRejectedValue(new Error("db down"));
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, baseline);
        await store.update(OWNER, (current) => ({
            ...current,
            pmMeta: { initializedAt: T2 },
            pmMetaUpdatedAt: T2,
        }));

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        await expect(coordinator.sync({ reason: "manual" })).rejects.toThrow("db down");
        expect(store.read(OWNER).pendingCompletions).toHaveLength(1);
    });

    it("reports completionPending false when no completion is journaled", async () => {
        const { remote } = makeRemote(snapshot());
        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });
        expect(result.completionPending).toBe(false);
    });

    it("reports completionPending from the journal when a best-effort attempt fails", async () => {
        const entry = completionEntry();
        const baseline = snapshot();
        const { remote } = makeRemote(baseline);
        remote.pull.mockRejectedValue(new Error("network down"));
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, baseline);

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "pagehide", bestEffort: true });
        expect(result.completionPending).toBe(true);
        expect(store.read(OWNER).pendingCompletions).toHaveLength(1);
    });

    it("keeps a malformed completion timestamp pending instead of resolving it as a loser", async () => {
        const entry = completionEntry({ localOnlyGeneration: true, completedAt: "not-a-timestamp" });
        const baseline = snapshot();
        const { remote } = makeRemote(baseline);
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, baseline);

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });
        expect(result.completionPending).toBe(true);
        expect(store.read(OWNER).pendingCompletions).toHaveLength(1);
    });

    it("resolves a completion winner and incorporates it into the baseline", async () => {
        const entry = completionEntry();
        const baseline = snapshot({
            tasks: { t1: { value: entry.taskBefore as Task, updatedAt: T1 } },
            timerState: { value: entry.expectedTimerState, updatedAt: T1, completed: false },
        });
        const { remote, server } = makeRemote(baseline);
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, baseline);

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.completeTimer).toHaveBeenCalledTimes(1);
        expect(remote.installTimerGeneration).not.toHaveBeenCalled();
        const record = store.read(OWNER);
        expect(record.pendingCompletions).toHaveLength(0);
        // The baseline is the server's stored rows from the post-CAS pull, not
        // the journal's prediction of them.
        expect(record.lastSynced?.timerState).toEqual(server.timerState);
        expect(record.lastSynced?.logs["log-1"]).toEqual(server.logs["log-1"]);
        expect(record.lastSynced?.tasks.t1).toEqual(server.tasks.t1);
        expect(record.state.tasks.t1.completed_pomodoros).toBe(1);
        expect(result.state.tasks.t1.completed_pomodoros).toBe(1);
    });

    it("skips a completion pull row with an unreadable stamp without poisoning the baseline", async () => {
        const entry = completionEntry();
        const baseline = snapshot({
            tasks: { t1: { value: entry.taskBefore as Task, updatedAt: T1 } },
            timerState: { value: entry.expectedTimerState, updatedAt: T1, completed: false },
        });
        const { remote, server } = makeRemote(baseline);
        remote.completeTimer.mockImplementation(async (_ownerId, completedEntry) => {
            const current = server.timerState.value;
            if (current === null || current.timer === null) return false;
            if (JSON.stringify(current.timer) !== JSON.stringify(completedEntry.expectedTimer)) return false;
            if (completedEntry.taskAfter) {
                server.tasks[completedEntry.taskAfter.id] = {
                    value: clone(completedEntry.taskAfter),
                    updatedAt: "garbage",
                };
            }
            server.logs[completedEntry.log.id] = clone(completedEntry.log);
            server.timerState = {
                value: clone(completedEntry.resultTimerState),
                updatedAt: completedEntry.completedAt,
                completed: true,
            };
            return true;
        });
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, baseline);

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(store.read(OWNER).pendingCompletions).toHaveLength(0);
        expect(result.unsynced).toEqual([
            { entity: "taskUpserts", id: "t1", reason: "unreadable_server_edit_time" },
        ]);
        // The unreadable pull row never reached the baseline as-is.
        expect(Date.parse(store.read(OWNER).lastSynced?.tasks.t1?.updatedAt ?? "")).not.toBeNaN();

        await expect(coordinator.sync({ reason: "manual" })).resolves.toBeDefined();
    });

    it("completes from a rounded server task with no pending work and pushes nothing next", async () => {
        const entry = completionEntry({
            taskBefore: T("t1", { completed_pomodoros: 0.1 }),
            taskAfter: T("t1", { completed_pomodoros: 0.1 + 0.2 }),
        });
        const baseline = snapshot({
            tasks: { t1: { value: entry.taskBefore as Task, updatedAt: T1 } },
            timerState: { value: entry.expectedTimerState, updatedAt: T1, completed: false },
        });
        const { remote, server } = makeRemote(baseline);
        // The retired `real` column stored the same credit rounded to 0.3.
        remote.completeTimer.mockImplementation(async (_ownerId, completedEntry) => {
            const current = server.timerState.value;
            if (current === null || current.timer === null) return false;
            if (JSON.stringify(current.timer) !== JSON.stringify(completedEntry.expectedTimer)) return false;
            if (completedEntry.taskAfter) {
                server.tasks[completedEntry.taskAfter.id] = {
                    value: { ...completedEntry.taskAfter, completed_pomodoros: 0.3 },
                    updatedAt: completedEntry.completedAt,
                };
            }
            server.logs[completedEntry.log.id] = clone(completedEntry.log);
            server.timerState = {
                value: clone(completedEntry.resultTimerState),
                updatedAt: completedEntry.completedAt,
                completed: true,
            };
            return true;
        });
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, baseline);

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.completeTimer).toHaveBeenCalledTimes(1);
        expect(store.read(OWNER).pendingCompletions).toHaveLength(0);
        expect(store.read(OWNER).lastSynced?.tasks.t1?.value.completed_pomodoros).toBe(0.3);
        expect(result.pendingCount).toBe(0);
        expect(store.pendingCount(OWNER)).toBe(0);
        expect(remote.push).not.toHaveBeenCalled();

        await coordinator.sync({ reason: "manual" });
        expect(remote.push).not.toHaveBeenCalled();
    });

    it("completes from a single-precision rounded server task with nothing pending and nothing pushed next", async () => {
        // The #231 report: a fractional credit written at double precision comes
        // back from the server rounded at single precision. The completion must
        // still finish with 0 Pending items and the next sync must send nothing.
        const rawCredit = 0.1 + 0.2;
        const singlePrecisionCredit = Math.fround(rawCredit);
        expect(singlePrecisionCredit).not.toBe(rawCredit);
        const entry = completionEntry({
            taskBefore: T("t1", { completed_pomodoros: 0.1 }),
            taskAfter: T("t1", { completed_pomodoros: rawCredit }),
        });
        const baseline = snapshot({
            tasks: { t1: { value: entry.taskBefore as Task, updatedAt: T1 } },
            timerState: { value: entry.expectedTimerState, updatedAt: T1, completed: false },
        });
        const { remote, server } = makeRemote(baseline);
        remote.completeTimer.mockImplementation(async (_ownerId, completedEntry) => {
            const current = server.timerState.value;
            if (current === null || current.timer === null) return false;
            if (JSON.stringify(current.timer) !== JSON.stringify(completedEntry.expectedTimer)) return false;
            if (completedEntry.taskAfter) {
                server.tasks[completedEntry.taskAfter.id] = {
                    value: { ...completedEntry.taskAfter, completed_pomodoros: singlePrecisionCredit },
                    updatedAt: completedEntry.completedAt,
                };
            }
            server.logs[completedEntry.log.id] = clone(completedEntry.log);
            server.timerState = {
                value: clone(completedEntry.resultTimerState),
                updatedAt: completedEntry.completedAt,
                completed: true,
            };
            return true;
        });
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, baseline);

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.completeTimer).toHaveBeenCalledTimes(1);
        expect(store.read(OWNER).pendingCompletions).toHaveLength(0);
        // The completion reads the server's stored row, not the local prediction.
        expect(store.read(OWNER).lastSynced?.tasks.t1?.value.completed_pomodoros).toBe(singlePrecisionCredit);
        expect(result.state.tasks.t1.completed_pomodoros).toBe(singlePrecisionCredit);
        expect(result.pendingCount).toBe(0);
        expect(store.pendingCount(OWNER)).toBe(0);
        // A single-precision difference is not a change, so the completion run
        // pushes nothing and leaves no phantom Pending item behind.
        expect(remote.push).not.toHaveBeenCalled();

        const pushesAfterCompletion = remote.push.mock.calls.length;
        const next = await coordinator.sync({ reason: "manual" });
        expect(next.pendingCount).toBe(0);
        expect(remote.push.mock.calls.length).toBe(pushesAfterCompletion);
        expect(pushesAfterCompletion).toBe(0);
    });

    it("installs a local-only generation before its CAS when the local timer wins LWW", async () => {
        const entry = completionEntry({ localOnlyGeneration: true });
        const empty = snapshot();
        const { remote } = makeRemote(empty);
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, empty);

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        await coordinator.sync({ reason: "manual" });

        expect(remote.installTimerGeneration).toHaveBeenCalledTimes(1);
        expect(remote.completeTimer).toHaveBeenCalledTimes(1);
        expect(store.read(OWNER).pendingCompletions).toHaveLength(0);
        expect(store.read(OWNER).lastSynced?.timerState.completed).toBe(true);
    });

    it("re-pulls before installing a generation when the pull saw no timer row", async () => {
        const entry = completionEntry({ localOnlyGeneration: true });
        // The seeded baseline observed no timer row, so the install decision must
        // be re-validated against a fresh pull before touching the server.
        const noTimerBaseline = snapshot({ timerState: { value: null, updatedAt: null, completed: false } });
        const concurrent = TIMER({ started_at: "2026-01-10T00:10:00.000Z", ends_at: "2026-01-10T00:35:00.000Z" });
        const concurrentState = snapshot({
            timerState: { value: timerSlice(concurrent, 0), updatedAt: "2026-01-10T01:00:00.000Z", completed: false },
        });
        const { remote } = makeRemote(noTimerBaseline);
        let pulls = 0;
        remote.pull.mockImplementation(async () => {
            pulls += 1;
            // The first pull sees the empty baseline; a concurrent tab then
            // starts a timer (newer than the local completion) before install.
            return clone(pulls === 1 ? noTimerBaseline : concurrentState);
        });
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, noTimerBaseline);

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        await coordinator.sync({ reason: "manual" });

        // The concurrent timer row is newer than the local completion, so the
        // re-pull blocks the install and the CAS loses; the concurrent timer wins.
        expect(remote.installTimerGeneration).not.toHaveBeenCalled();
        const record = store.read(OWNER);
        expect(record.pendingCompletions).toHaveLength(0);
        expect(record.state.timer).toEqual(concurrent);
        expect(record.lastSynced?.timerState.updatedAt).toBe("2026-01-10T01:00:00.000Z");
    });

    it("treats a local-only completion as a CAS loser when the remote timer wins LWW", async () => {
        const entry = completionEntry({ localOnlyGeneration: true });
        const remoteTimer = TIMER({ started_at: "2026-01-10T00:20:00.000Z", ends_at: "2026-01-10T00:45:00.000Z" });
        const remoteState = snapshot({
            tasks: { t1: { value: T("t1", { name: "Remote winner" }), updatedAt: "2026-01-10T00:30:00.000Z" } },
            timerState: { value: timerSlice(remoteTimer, 0), updatedAt: "2026-01-10T00:30:00.000Z", completed: false },
        });
        const { remote } = makeRemote(remoteState);
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, remoteState);

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => new Date("2026-01-10T01:00:00.000Z") });
        await coordinator.sync({ reason: "manual" });

        expect(remote.installTimerGeneration).not.toHaveBeenCalled();
        const record = store.read(OWNER);
        expect(record.pendingCompletions).toHaveLength(0);
        expect(record.state.logs.find((log) => log.id === entry.log.id)).toBeUndefined();
        expect(record.state.tasks.t1.name).toBe("Remote winner");
    });

    it("resolves a CAS loser by removing its log and adopting the remote winner", async () => {
        const entry = completionEntry();
        const baseline = snapshot({
            tasks: { t1: { value: entry.taskBefore as Task, updatedAt: T1 } },
            timerState: { value: entry.expectedTimerState, updatedAt: T1, completed: false },
        });
        const remoteTimer = TIMER({ started_at: "2026-01-10T00:20:00.000Z", ends_at: "2026-01-10T00:45:00.000Z" });
        const remoteState = snapshot({
            tasks: { t1: { value: T("t1", { name: "Remote winner" }), updatedAt: "2026-01-10T00:30:00.000Z" } },
            timerState: { value: timerSlice(remoteTimer, 0), updatedAt: "2026-01-10T00:30:00.000Z", completed: false },
        });
        const { remote } = makeRemote(remoteState);
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, baseline);

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => new Date("2026-01-10T01:00:00.000Z") });
        await coordinator.sync({ reason: "manual" });

        expect(remote.completeTimer).toHaveBeenCalledTimes(1);
        const record = store.read(OWNER);
        expect(record.pendingCompletions).toHaveLength(0);
        expect(record.state.logs.find((log) => log.id === entry.log.id)).toBeUndefined();
        expect(record.state.tasks.t1.name).toBe("Remote winner");
        expect(record.state.tasks.t1.completed_pomodoros).toBe(0);
    });

    it("pulls before sending two Tasks and retries only the rejected item against the next pull", async () => {
        const { remote, server } = makeRemote(snapshot());
        const store = new LocalStagingStore(makeStorage());
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const task = (id: string) => ({
            id, title: id, projectId: null, priority: "Medium" as const, status: "Next" as const,
            timeSpentMinutes: 0, tags: [], links: [], checklist: [], relatedTo: [],
            isArchived: false, sortOrder: 0, createdAt: T0, updatedAt: T1,
        });
        await store.update(OWNER, record => ({ ...record, pmTasks: { a: task("a"), b: task("b") },
            pmTaskUpdatedAt: { a: C1, b: C1 } }));
        remote.push.mockImplementationOnce(async (_, plan) => {
            const outcome: PushOutcome = { rejectedOlder: [{ entity: "pmTaskUpserts", id: "a" }], failed: [] };
            applyPlanToServer(server, withoutRejected(plan, outcome));
            return outcome;
        });
        expect((await coordinator.sync({ reason: "manual" })).pendingCount).toBe(1);
        expect(remote.pull.mock.invocationCallOrder[0]).toBeLessThan(remote.push.mock.invocationCallOrder[0]);
        expect(remote.push.mock.calls[0][1].pmTaskUpserts).toHaveLength(2);
        expect(store.read(OWNER).lastSynced?.pmTasks).toEqual({ b: task("b") });
        server.pmTasks.a = { ...task("a"), title: "Newer" };
        server.pmTaskUpdatedAt.a = C2;
        const result = await coordinator.sync({ reason: "manual" });
        expect(result.pmState?.tasks.a.title).toBe("Newer");
        expect(result.pendingCount).toBe(0);
        expect(remote.push).toHaveBeenCalledTimes(1);
    });

    it.each(["2026-03-01T00:00:00Z", "2026-02-01T00:00:00Z"])(
        "accepts a migrated v13 Task edit under document time %s and keeps it after the next pull",
        async (pmUpdatedAt) => {
            const time = "2026-02-01T00:00:00.000000Z";
            const task = (checklist: Array<{ id: string; title: string; done: boolean }>) => ({
                id: "t", title: "t", projectId: null, priority: "Medium" as const, status: "Next" as const,
                timeSpentMinutes: 0, tags: [], links: [], checklist, relatedTo: [],
                isArchived: false, sortOrder: 0, createdAt: T0, updatedAt: time,
            });
            const items = [{ id: "x", title: "x", done: false }, { id: "y", title: "y", done: false }];
            const board = { projects: {}, tasks: { t: task(items) }, meta: { initializedAt: T0 } };
            const { remote, server } = makeRemote(snapshot({
                pmTasks: clone(board.tasks), pmTaskUpdatedAt: { t: time },
                pmMeta: clone(board.meta), pmMetaUpdatedAt: time,
            }));
            // Mirror the RPC: an upsert wins only when strictly later than the stored Edit time.
            remote.push.mockImplementation(async (_, plan) => {
                const rejectedOlder = plan.pmTaskUpserts
                    .filter(row => server.pmTaskUpdatedAt[row.value.id] !== undefined &&
                        compareTimestamps(row.updatedAt, server.pmTaskUpdatedAt[row.value.id]) <= 0)
                    .map(row => ({ entity: "pmTaskUpserts" as const, id: row.value.id }));
                const outcome: PushOutcome = { rejectedOlder, failed: [] };
                applyPlanToServer(server, withoutRejected(plan, outcome));
                return outcome;
            });
            const storage = makeStorage();
            const fresh = new LocalStagingStore(storage).read(OWNER);
            // A checklist reorder that kept the old item updatedAt.
            const working = { ...board, tasks: { t: task([items[1], items[0]]) } };
            storage.setItem(stagingKey(OWNER), JSON.stringify({
                ...fresh, initialized: true, schemaVersion: 13, pmState: working, pmUpdatedAt,
                lastSynced: { ...snapshot(), pmState: { value: board, updatedAt: time } },
            }));
            const store = new LocalStagingStore(storage);
            expect(compareTimestamps(store.read(OWNER).pmTaskUpdatedAt.t, time)).toBeGreaterThan(0);
            const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });

            const first = await coordinator.sync({ reason: "manual" });
            expect(first.pendingCount).toBe(0);
            expect(server.pmTasks.t.checklist).toEqual([items[1], items[0]]);
            expect(compareTimestamps(server.pmTaskUpdatedAt.t, time)).toBeGreaterThan(0);

            const second = await coordinator.sync({ reason: "manual" });
            expect(second.pendingCount).toBe(0);
            expect(second.pmState?.tasks.t.checklist).toEqual([items[1], items[0]]);
            expect(store.pendingCount(OWNER)).toBe(0);
        },
    );

    it("reports unreadable server Project Manager rows and still syncs a good row and a local edit", async () => {
        const task = (id: string, title = id) => ({
            id, title, projectId: null, priority: "Medium" as const, status: "Next" as const,
            timeSpentMinutes: 0, tags: [], links: [], checklist: [], relatedTo: [],
            isArchived: false, sortOrder: 0, createdAt: T0, updatedAt: T1,
        });
        const { remote, server } = makeRemote(snapshot({
            pmTasks: { a: task("a"), b: task("b") }, pmTaskUpdatedAt: { a: C1, b: C1 },
        }));
        const store = new LocalStagingStore(makeStorage());
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        expect((await coordinator.sync({ reason: "manual" })).pendingCount).toBe(0);

        await store.update(OWNER, record => ({ ...record, pmTasks: { ...record.pmTasks, a: task("a", "Mine") },
            pmTaskUpdatedAt: { ...record.pmTaskUpdatedAt, a: C2 } }));
        server.pmTaskUpdatedAt.a = "garbage";
        server.pmTasks.b = task("b", "Good");
        server.pmTaskUpdatedAt.b = C2;
        server.pmProjects.p = { id: "p", name: "Bad", color: "#ffffff", workableDays: [], workableStart: "09:00",
            workableEnd: "17:00", isArchived: false, sortOrder: 0, createdAt: T0, updatedAt: T0 };
        server.pmProjectUpdatedAt.p = "garbage";
        server.pmTaskTombstones.z = { id: "z", deletedAt: "nope" };

        const result = await coordinator.sync({ reason: "manual" });
        const reason = "unreadable_server_edit_time";
        expect(result.unsynced).toEqual(expect.arrayContaining([
            { entity: "pmProjectUpserts", id: "p", reason },
            { entity: "pmTaskUpserts", id: "a", reason },
            { entity: "pmTaskTombstones", id: "z", reason },
        ]));
        expect(result.pmState?.tasks.b.title).toBe("Good");
        expect(result.pmState?.tasks.a.title).toBe("Mine");
        expect(result.pmState?.projects).toEqual({});
        const record = store.read(OWNER);
        expect(record.lastSynced?.pmProjects).toEqual({});
        expect(record.lastSynced?.pmTaskTombstones).toEqual({});
        expect(Object.values(record.lastSynced!.pmTaskUpdatedAt)).not.toContain("garbage");
        expect(server.pmTasks.a.title).toBe("Mine");
    });

    it("pushes a full wipe in one atomic plan and preserves PM, habits, and completions", async () => {
        const pm = { projects: {}, tasks: {}, meta: { initializedAt: T1 } };
        const { remote, server } = makeRemote(
            snapshot({
                tasks: { t1: { value: T("t1"), updatedAt: T1 } },
                logs: { "log-0": LOG("log-0") },
                habits: { h1: { value: H("h1", { name: "Survivor" }), updatedAt: T1 } },
                habitCompletions: { c1: HC("c1", "h1") },
            }),
        );
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            fullWipe: { createdAt: WIPE },
            pmMeta: clone(pm.meta),
            pmMetaUpdatedAt: T1,
            state: defaultAppState(),
            taskUpdatedAt: {},
            settingsUpdatedAt: null,
            timerUpdatedAt: null,
        }));

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.push).toHaveBeenCalledTimes(1);
        const plan = remote.push.mock.calls[0][1];
        expect(plan.fullWipe).toBe(true);
        expect(plan.taskUpserts).toEqual([]);

        const record = store.read(OWNER);
        expect(record.fullWipe).toBeNull();
        expect(record.pmMeta).toEqual(pm.meta);
        expect(record.state).toEqual(defaultAppState());
        expect(result.pmState).toEqual(pm);
        // The fake server dropped the seeded tasks/logs and kept PM.
        expect(server.tasks).toEqual({});
        expect(server.logs).toEqual({});
        expect(server.pmMeta).toEqual(pm.meta);
        // Habits and completions survive the wipe and are never cleared.
        expect(server.habits.h1).toEqual({ value: H("h1", { name: "Survivor" }), updatedAt: T1 });
        expect(server.habitCompletions.c1).toEqual(HC("c1", "h1"));
        expect(record.lastSynced?.habits.h1.value.name).toBe("Survivor");
        expect(record.lastSynced?.habitCompletions.c1.id).toBe("c1");
    });

    it("syncs a staged habit to zero pending work and advances the baseline", async () => {
        const { remote } = makeRemote(snapshot());
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            habits: { h1: H("h1", { name: "New habit" }) },
            habitUpdatedAt: { h1: T1 },
        }));

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.push).toHaveBeenCalledTimes(1);
        const plan = remote.push.mock.calls[0][1];
        expect(plan.habitUpserts).toEqual([{ value: H("h1", { name: "New habit" }), updatedAt: C1 }]);
        expect(plan.habitCompletionUpserts).toEqual([]);
        expect(plan.taskUpserts).toEqual([]);

        const record = store.read(OWNER);
        expect(record.initialized).toBe(true);
        expect(record.lastSynced?.habits.h1).toEqual({ value: H("h1", { name: "New habit" }), updatedAt: C1 });
        expect(record.habitUpdatedAt.h1).toBeUndefined();
        expect(result.pendingCount).toBe(0);
        expect(store.pendingCount(OWNER)).toBe(0);
    });

    it("resolves two-device habit edits deterministically by LWW", async () => {
        const baseline = snapshot({ habits: { h1: { value: H("h1", { name: "Base" }), updatedAt: T0 } } });
        const { remote, server } = makeRemote(baseline);
        const storeA = new LocalStagingStore(makeStorage());
        const storeB = new LocalStagingStore(makeStorage());
        const storeC = new LocalStagingStore(makeStorage());

        async function seedDevice(store: LocalStagingStore, name: string): Promise<void> {
            await store.update(OWNER, (current) => ({
                ...current,
                initialized: true,
                lastSynced: clone(baseline),
                habits: { h1: H("h1", { name }) },
            }));
        }
        await seedDevice(storeA, "Base");
        await seedDevice(storeB, "Base");
        await seedDevice(storeC, "Base");

        // Device A edits first (older stamp), then device B edits (newer stamp).
        await storeA.update(OWNER, (current) => ({
            ...current,
            habits: { h1: H("h1", { name: "From A" }) },
            habitUpdatedAt: { h1: T1 },
        }));
        await storeB.update(OWNER, (current) => ({
            ...current,
            habits: { h1: H("h1", { name: "From B" }) },
            habitUpdatedAt: { h1: T2 },
        }));

        const coordinatorA = new SyncCoordinator(OWNER, storeA, remote, { now: () => NOW });
        const coordinatorB = new SyncCoordinator(OWNER, storeB, remote, { now: () => NOW });

        // B syncs first, pushing the newer row to the shared server.
        await coordinatorB.sync({ reason: "manual" });
        expect(server.habits.h1.value.name).toBe("From B");

        // A then pulls B's newer row and adopts it without pushing a stale delta.
        await coordinatorA.sync({ reason: "manual" });
        const recordA = storeA.read(OWNER);
        expect(recordA.habits.h1.name).toBe("From B");
        expect(recordA.habitUpdatedAt.h1).toBeUndefined();
        expect(storeA.pendingCount(OWNER)).toBe(0);
        expect(server.habits.h1.value.name).toBe("From B");

        // A third device editing at an exact timestamp tie converges on the
        // remote row (remote wins ties) with nothing left to push.
        await storeC.update(OWNER, (current) => ({
            ...current,
            habits: { h1: H("h1", { name: "From C" }) },
            habitUpdatedAt: { h1: T2 }, // exact tie with the server row
        }));
        const coordinatorC = new SyncCoordinator(OWNER, storeC, remote, { now: () => NOW });
        await coordinatorC.sync({ reason: "manual" });
        const recordC = storeC.read(OWNER);
        expect(recordC.habits.h1.name).toBe("From B");
        expect(recordC.habitUpdatedAt.h1).toBeUndefined();
        expect(storeC.pendingCount(OWNER)).toBe(0);
    });

    it("re-pushes a different-field habit merge with a strictly-later stamp so both edits survive", async () => {
        const baseline = snapshot({
            habits: { h1: { value: H("h1", { name: "Base", color: "#ffffff" }), updatedAt: T0 } },
        });
        const { remote, server } = makeRemote(baseline);
        const storeA = new LocalStagingStore(makeStorage());
        const storeB = new LocalStagingStore(makeStorage());

        async function seedDevice(store: LocalStagingStore, habit: Habit, stamp: string): Promise<void> {
            await store.update(OWNER, (current) => ({
                ...current,
                initialized: true,
                lastSynced: clone(baseline),
                habits: { h1: habit },
                habitUpdatedAt: { h1: stamp },
            }));
        }
        // Device A edits the name (older stamp); device B edits the color (newer).
        await seedDevice(storeA, H("h1", { name: "From A", color: "#ffffff" }), T1);
        await seedDevice(storeB, H("h1", { name: "Base", color: "#000000" }), T2);

        // B syncs first, pushing the newer color-only edit to the shared server.
        const coordinatorB = new SyncCoordinator(OWNER, storeB, remote, { now: () => NOW });
        await coordinatorB.sync({ reason: "manual" });
        expect(server.habits.h1.value.color).toBe("#000000");

        // A merges both field edits and must re-push with a stamp strictly
        // later than B's so the server LWW gate accepts the combined row;
        // otherwise the equal-stamp upsert is a silent no-op and A's name edit
        // is lost on the next pull.
        const coordinatorA = new SyncCoordinator(OWNER, storeA, remote, { now: () => NOW });
        await coordinatorA.sync({ reason: "manual" });
        expect(server.habits.h1.value.name).toBe("From A");
        expect(server.habits.h1.value.color).toBe("#000000");
        expect(compareTimestamps(server.habits.h1.updatedAt, T2)).toBe(1);

        const recordA = storeA.read(OWNER);
        expect(recordA.habitUpdatedAt.h1).toBeUndefined();
        expect(storeA.pendingCount(OWNER)).toBe(0);

        // A second pull observes the converged row with nothing left to push.
        const pushes = remote.push.mock.calls.length;
        await coordinatorA.sync({ reason: "manual" });
        expect(remote.push.mock.calls.length).toBe(pushes);
        expect(storeA.pendingCount(OWNER)).toBe(0);
    });

    it("converges a same-bucket completion conflict to one canonical server completion", async () => {
        const baseline = snapshot({ habits: { h1: { value: H("h1"), updatedAt: T0 } } });
        const { remote, server } = makeRemote(baseline);
        const storeA = new LocalStagingStore(makeStorage());
        const storeB = new LocalStagingStore(makeStorage());

        // Device A checks the bucket first and its completion reaches the server.
        await storeA.update(OWNER, (current) => ({
            ...current,
            initialized: true,
            lastSynced: clone(baseline),
            habits: { h1: H("h1") },
            habitCompletions: { cA: HC("cA", "h1") },
        }));
        const coordinatorA = new SyncCoordinator(OWNER, storeA, remote, { now: () => NOW });
        await coordinatorA.sync({ reason: "manual" });
        expect(server.habitCompletions.cA).toEqual(HC("cA", "h1"));

        // Device B independently checked the same bucket with a different id.
        // Its local id can never be inserted (the (habit_id, bucket) key is
        // occupied), so the merge must drop it and adopt the pulled server row.
        await storeB.update(OWNER, (current) => ({
            ...current,
            initialized: true,
            lastSynced: clone(baseline),
            habits: { h1: H("h1") },
            habitCompletions: { cB: HC("cB", "h1") },
        }));
        const coordinatorB = new SyncCoordinator(OWNER, storeB, remote, { now: () => NOW });
        await coordinatorB.sync({ reason: "manual" });

        const recordB = storeB.read(OWNER);
        expect(recordB.habitCompletions.cA).toEqual(HC("cA", "h1"));
        expect(recordB.habitCompletions.cB).toBeUndefined();
        expect(storeB.pendingCount(OWNER)).toBe(0);

        // B pushed nothing and the server keeps exactly one canonical completion.
        expect(remote.push).toHaveBeenCalledTimes(1);
        expect(Object.keys(server.habitCompletions)).toEqual(["cA"]);
        expect(server.habitCompletions.cA).toEqual(HC("cA", "h1"));

        // A second B sync leaves zero pending work with no retried ghost upsert.
        const pushes = remote.push.mock.calls.length;
        await coordinatorB.sync({ reason: "manual" });
        expect(remote.push.mock.calls.length).toBe(pushes);
        expect(storeB.pendingCount(OWNER)).toBe(0);
    });

    it("refreshes the session once and retries the whole attempt from persisted staging", async () => {
        const { remote, server } = makeRemote(snapshot({ tasks: { t1: { value: T("t1"), updatedAt: T1 } } }));
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t2: T("t2") } },
            taskUpdatedAt: { t2: T1 },
        }));
        remote.pull
            .mockRejectedValueOnce(new DataAccessAuthError("DATA_ACCESS_NO_SESSION"))
            .mockResolvedValue(clone(server));

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.refreshSession).toHaveBeenCalledTimes(1);
        expect(remote.refreshSession).toHaveBeenCalledWith(OWNER);
        expect(remote.pull).toHaveBeenCalledTimes(2);
        expect(remote.push).toHaveBeenCalledTimes(1);
        expect(result.initialized).toBe(true);
        expect(store.read(OWNER).initialized).toBe(true);
        expect(store.read(OWNER).state.tasks.t2).toBeDefined();
    });

    it("refreshes once for an expired login token and pushes successfully on the retry", async () => {
        const { remote, server } = makeRemote(snapshot());
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t2: T("t2") } },
            taskUpdatedAt: { t2: T1 },
        }));
        remote.push
            .mockRejectedValueOnce(new DataAccessAuthError("DATA_ACCESS_TOKEN_EXPIRED"))
            .mockImplementationOnce(async (_expectedOwnerId, plan) => {
                applyPlanToServer(server, plan);
                return ACCEPTED_ALL();
            });

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.refreshSession).toHaveBeenCalledTimes(1);
        expect(remote.refreshSession).toHaveBeenCalledWith(OWNER);
        expect(remote.push).toHaveBeenCalledTimes(2);
        expect(result.pendingCount).toBe(0);
        expect(server.tasks.t2.value).toEqual(T("t2"));
        expect(store.read(OWNER).state.tasks.t2).toBeDefined();
    });

    it("surfaces the auth error when the session refresh fails", async () => {
        const { remote } = makeRemote(snapshot());
        remote.pull.mockRejectedValue(new DataAccessAuthError("DATA_ACCESS_NO_SESSION"));
        remote.refreshSession.mockRejectedValue(new DataAccessAuthError("DATA_ACCESS_REFRESH_FAILED"));

        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { now: () => NOW });
        await expect(coordinator.sync({ reason: "manual" })).rejects.toMatchObject({
            name: "DataAccessAuthError",
            code: "DATA_ACCESS_REFRESH_FAILED",
        });
        expect(remote.refreshSession).toHaveBeenCalledTimes(1);
    });

    it("does not retry the attempt a second time when the refreshed retry also fails", async () => {
        const { remote } = makeRemote(snapshot());
        remote.pull.mockRejectedValue(new DataAccessAuthError("DATA_ACCESS_NO_SESSION"));
        remote.refreshSession.mockResolvedValue(undefined);

        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { now: () => NOW });
        await expect(coordinator.sync({ reason: "manual" })).rejects.toMatchObject({
            name: "DataAccessAuthError",
            code: "DATA_ACCESS_NO_SESSION",
        });
        expect(remote.refreshSession).toHaveBeenCalledTimes(1);
        expect(remote.pull).toHaveBeenCalledTimes(2);
    });

    it("leaves a newer edit made during the push pending against the acknowledged baseline", async () => {
        const { remote } = makeRemote(snapshot());
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            initialized: true,
            lastSynced: snapshot(),
            state: {
                ...current.state,
                settings: { work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" },
            },
            settingsUpdatedAt: T1,
        }));

        let releasePush!: () => void;
        remote.push.mockImplementation(
            () =>
                new Promise<PushOutcome>((resolve) => {
                    releasePush = () => resolve(ACCEPTED_ALL());
                }),
        );

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const syncPromise = coordinator.sync({ reason: "manual" });

        await vi.waitFor(() => expect(remote.push).toHaveBeenCalledTimes(1));
        await store.update(OWNER, (current) => ({
            ...current,
            state: {
                ...current.state,
                settings: { work_minutes: 60, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" },
            },
            settingsUpdatedAt: T2,
        }));
        releasePush();

        const result = await syncPromise;
        expect(result.pendingCount).toBe(1);
        const record = store.read(OWNER);
        expect(record.settingsUpdatedAt).toBe(T2); // newer edit still pending
        expect(record.state.settings.work_minutes).toBe(60);
        expect(record.lastSynced?.settings.value?.work_minutes).toBe(50); // old value acknowledged
    });

    it("coalesces simultaneous triggers into one attempt", async () => {
        const { remote, server } = makeRemote(snapshot());
        const store = new LocalStagingStore(makeStorage());

        let releasePull!: () => void;
        const gate = new Promise<void>((resolve) => {
            releasePull = resolve;
        });
        remote.pull.mockImplementation(async () => {
            await gate;
            return clone(server);
        });

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const first = coordinator.sync({ reason: "manual" });
        const second = coordinator.sync({ reason: "focus" });
        const third = coordinator.sync({ reason: "pagehide", bestEffort: true });
        releasePull();

        const [a, b, c] = await Promise.all([first, second, third]);
        expect(remote.pull).toHaveBeenCalledTimes(1);
        expect(a).toEqual(b);
        expect(c).toEqual(a);
        expect(store.read(OWNER).initialized).toBe(true);
    });

    it("swallows best-effort errors while keeping data-safety failures for normal triggers", async () => {
        const { remote } = makeRemote(snapshot());
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t1: T("t1") } },
            taskUpdatedAt: { t1: T1 },
        }));
        remote.push.mockRejectedValue(new Error("db down"));

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const bestEffort = await coordinator.sync({ reason: "pagehide", bestEffort: true });
        expect(bestEffort.pendingCount).toBe(1); // error swallowed, pending retained

        await expect(coordinator.sync({ reason: "manual" })).rejects.toThrow("db down");
    });

    it("never acknowledges a replacement record after a storage clear during sync", async () => {
        const storage = makeStorage();
        const { remote } = makeRemote(snapshot());
        const store = new LocalStagingStore(storage);
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t1: T("t1") } },
            taskUpdatedAt: { t1: T1 },
        }));
        remote.push.mockImplementation(async () => {
            storage.removeItem(stagingKey(OWNER));
            return ACCEPTED_ALL();
        });

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.push).toHaveBeenCalledTimes(1);
        const record = store.read(OWNER);
        expect(record.initialized).toBe(false);
        expect(record.taskUpdatedAt).toEqual({});
        expect(Object.keys(record.state.tasks)).toHaveLength(0);
        expect(result.initialized).toBe(false);
    });
});

/**
 * A spec-faithful fake `navigator.locks.request`: it always invokes the
 * callback and hands it whatever `lockFor` returns, which is `null` when the
 * lock is unavailable. Handles both the `(name, callback)` and
 * `(name, options, callback)` call shapes the store and the coordinator use.
 */
function alwaysGrantingRequest(lockFor: (name: string) => Lock | null) {
    return vi.fn(async (
        name: string,
        optionsOrCallback: unknown,
        maybeCallback?: unknown,
    ) => {
        const callback = (typeof optionsOrCallback === "function"
            ? optionsOrCallback
            : maybeCallback) as (lock: Lock | null) => Promise<unknown>;
        return callback(lockFor(name));
    });
}

/**
 * A FIFO in-process stand-in for `navigator.locks` that models the spec's
 * `ifAvailable` semantics: a held lock invokes the callback with `null`
 * immediately when `ifAvailable` is set, and otherwise queues the request until
 * the holder releases. A queued request whose options carry an `AbortSignal`
 * rejects with an AbortError when that signal aborts, like the browser.
 */
function makeFakeLockManager() {
    const held = new Map<string, Lock>();
    const waiters = new Map<string, Array<() => void>>();
    const request = vi.fn(async (
        name: string,
        optionsOrCallback: unknown,
        maybeCallback?: unknown,
    ): Promise<unknown> => {
        const options = (typeof optionsOrCallback === "function" ? {} : optionsOrCallback) as {
            ifAvailable?: boolean;
            signal?: AbortSignal;
        };
        const callback = (typeof optionsOrCallback === "function"
            ? optionsOrCallback
            : maybeCallback) as (lock: Lock | null) => Promise<unknown>;
        if (held.has(name)) {
            if (options.ifAvailable) return callback(null);
            await new Promise<void>((resolve, reject) => {
                const queue = waiters.get(name) ?? [];
                const wake = () => resolve();
                queue.push(wake);
                waiters.set(name, queue);
                const signal = options.signal;
                if (!signal) return;
                const onAbort = () => {
                    const index = queue.indexOf(wake);
                    if (index >= 0) queue.splice(index, 1);
                    if (queue.length === 0 && waiters.get(name) === queue) waiters.delete(name);
                    reject(new DOMException("The lock request was aborted", "AbortError"));
                };
                if (signal.aborted) onAbort();
                else signal.addEventListener("abort", onAbort, { once: true });
            });
        }
        const lock: Lock = { name, mode: "exclusive" };
        held.set(name, lock);
        try {
            return await callback(lock);
        } finally {
            held.delete(name);
            const queue = waiters.get(name);
            const next = queue?.shift();
            if (queue && queue.length === 0) waiters.delete(name);
            next?.();
        }
    });
    return { request, held };
}

describe("SyncCoordinator cross-tab lock", () => {
    afterEach(() => {
        delete (navigator as unknown as { locks?: unknown }).locks;
    });

    it("skips an automatic sync when another tab holds the lock, without a network call", async () => {
        const { remote } = makeRemote(snapshot());
        // The lock is held elsewhere, so the spec still runs the callback, with
        // `null`, and resolves with its return value.
        const request = alwaysGrantingRequest(() => null);
        Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });
        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { now: () => NOW });

        const result = await coordinator.sync({ reason: "edit" });

        expect(request).toHaveBeenCalledWith(
            "worktime:sync:owner-a",
            { ifAvailable: true },
            expect.any(Function),
        );
        expect(remote.pull).not.toHaveBeenCalled();
        expect(remote.push).not.toHaveBeenCalled();
        expect(result.initialized).toBe(false);
        expect(result.pendingCount).toBe(0);
        expect(result.skipped).toBe(true);
    });

    it("performs an automatic sync when the lock is free", async () => {
        const { remote } = makeRemote(snapshot());
        const request = alwaysGrantingRequest((name) => ({ name, mode: "exclusive" }));
        Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });
        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { now: () => NOW });

        const result = await coordinator.sync({ reason: "edit" });

        expect(request).toHaveBeenCalledWith(
            "worktime:sync:owner-a",
            { ifAvailable: true },
            expect.any(Function),
        );
        expect(remote.pull).toHaveBeenCalledTimes(1);
        expect(result.initialized).toBe(true);
        expect(result.skipped).toBeUndefined();
    });

    it("skips another tab's interval sync while a manual sync holds the lock, then runs it after release", async () => {
        // Two tabs: two stores over one shared storage, one lock manager.
        const storage = makeStorage();
        const { remote, server } = makeRemote(snapshot());
        const tabA = new SyncCoordinator(OWNER, new LocalStagingStore(storage), remote, { now: () => NOW });
        const tabB = new SyncCoordinator(OWNER, new LocalStagingStore(storage), remote, { now: () => NOW });
        let releasePull!: () => void;
        remote.pull.mockImplementationOnce(() => new Promise((resolve) => {
            releasePull = () => resolve(clone(server));
        }));
        const { request } = makeFakeLockManager();
        Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });

        // Tab A's manual sync holds the lock across a deferred pull.
        const manual = tabA.sync({ reason: "manual" });
        await vi.waitFor(() => expect(remote.pull).toHaveBeenCalledTimes(1));

        // Tab B's automatic sync cannot take the lock, so it never syncs.
        const skipped = await tabB.sync({ reason: "interval" });
        expect(remote.pull).toHaveBeenCalledTimes(1);
        expect(remote.push).not.toHaveBeenCalled();
        expect(skipped.initialized).toBe(false);
        expect(skipped.pendingCount).toBe(0);
        expect(skipped.skipped).toBe(true);

        releasePull();
        await manual;
        expect(remote.pull).toHaveBeenCalledTimes(1);

        // Once the lock is free, tab B's next automatic sync runs.
        await tabB.sync({ reason: "interval" });
        expect(remote.pull).toHaveBeenCalledTimes(2);
    });

    it.each(["manual", "close"] as const)("waits for the lock on a %s sync", async (reason) => {
        const { remote } = makeRemote(snapshot());
        const request = vi.fn(async (
            _name: string,
            optionsOrCallback: unknown,
            maybeCallback?: unknown,
        ) => {
            const callback = (typeof optionsOrCallback === "function"
                ? optionsOrCallback
                : maybeCallback) as () => Promise<unknown>;
            return callback();
        });
        Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });
        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { now: () => NOW });

        await coordinator.sync({ reason });

        expect(request).toHaveBeenCalledWith("worktime:sync:owner-a", expect.any(Function));
        expect(remote.pull).toHaveBeenCalledTimes(1);
    });

    it("waits for the lock on a bootstrap sync but gives up after 90 s without a network call", async () => {
        vi.useFakeTimers();
        try {
            const storage = makeStorage();
            const { remote, server } = makeRemote(snapshot());
            const tabA = new SyncCoordinator(OWNER, new LocalStagingStore(storage), remote, { now: () => NOW });
            const tabB = new SyncCoordinator(OWNER, new LocalStagingStore(storage), remote, { now: () => NOW });
            let releasePull!: () => void;
            remote.pull.mockImplementationOnce(() => new Promise((resolve) => {
                releasePull = () => resolve(clone(server));
            }));
            const { request } = makeFakeLockManager();
            Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });

            // Tab A holds the lock across a deferred pull.
            const manual = tabA.sync({ reason: "manual" });
            for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
            expect(remote.pull).toHaveBeenCalledTimes(1);

            let settled = false;
            const bootstrap = tabB.sync({ reason: "bootstrap" }).finally(() => {
                settled = true;
            });
            await vi.advanceTimersByTimeAsync(89_999);
            expect(settled).toBe(false);

            await vi.advanceTimersByTimeAsync(1);
            const result = await bootstrap;
            expect(result.skipped).toBe(true);
            expect(settled).toBe(true);
            // The timed-out bootstrap made no server visit of its own.
            expect(remote.pull).toHaveBeenCalledTimes(1);
            expect(remote.push).not.toHaveBeenCalled();
            expect(request).toHaveBeenLastCalledWith(
                "worktime:sync:owner-a",
                expect.objectContaining({ signal: expect.any(AbortSignal) }),
                expect.any(Function),
            );

            releasePull();
            await manual;
        } finally {
            vi.useRealTimers();
        }
    });

    it("keeps waiting for the lock on a manual sync past 90 s", async () => {
        vi.useFakeTimers();
        try {
            const storage = makeStorage();
            const { remote, server } = makeRemote(snapshot());
            const tabA = new SyncCoordinator(OWNER, new LocalStagingStore(storage), remote, { now: () => NOW });
            const tabB = new SyncCoordinator(OWNER, new LocalStagingStore(storage), remote, { now: () => NOW });
            let releasePull!: () => void;
            remote.pull.mockImplementationOnce(() => new Promise((resolve) => {
                releasePull = () => resolve(clone(server));
            }));
            const { request } = makeFakeLockManager();
            Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });

            const manualA = tabA.sync({ reason: "manual" });
            for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
            let settledB = false;
            const manualB = tabB.sync({ reason: "manual" }).finally(() => {
                settledB = true;
            });

            await vi.advanceTimersByTimeAsync(90_000);
            expect(settledB).toBe(false);

            releasePull();
            await manualA;
            const result = await manualB;
            expect(result.skipped).toBeUndefined();
            expect(remote.pull).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it("runs unlocked when the runtime has no Web Locks API", async () => {
        delete (navigator as unknown as { locks?: unknown }).locks;
        const { remote } = makeRemote(snapshot());
        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { now: () => NOW });

        const result = await coordinator.sync({ reason: "interval" });

        expect(remote.pull).toHaveBeenCalledTimes(1);
        expect(result.initialized).toBe(true);
    });

    it("flags a best-effort fallback as skipped when its own attempt fails", async () => {
        const { remote } = makeRemote(snapshot());
        remote.pull.mockRejectedValueOnce(new DataAccessNetworkError("network", "network down"));
        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { now: () => NOW });

        const result = await coordinator.sync({ reason: "pagehide", bestEffort: true });

        expect(remote.pull).toHaveBeenCalledTimes(1);
        expect(result.skipped).toBe(true);
        expect(result.pendingCount).toBe(0);
    });

    it("flags a best-effort call that joins a failing automatic attempt as skipped", async () => {
        const { remote } = makeRemote(snapshot());
        let rejectPull!: (error: unknown) => void;
        remote.pull.mockImplementationOnce(() => new Promise((_resolve, reject) => {
            rejectPull = reject;
        }));
        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { now: () => NOW });

        const automatic = coordinator.sync({ reason: "interval" });
        const automaticOutcome = automatic.catch((error: unknown) => error);
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
        expect(remote.pull).toHaveBeenCalledTimes(1);

        const bestEffort = coordinator.sync({ reason: "pagehide", bestEffort: true });
        rejectPull(new DataAccessNetworkError("network", "network down"));

        expect(await automaticOutcome).toBeInstanceOf(DataAccessNetworkError);
        const result = await bestEffort;
        expect(result.skipped).toBe(true);
    });
});

describe("per-record push outcome", () => {
    const LOCAL_SETTINGS = { work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" };

    /** A bootstrapped record with local edits to t1, h1, a new t2 and settings. */
    async function stagedEdits(store: LocalStagingStore, server: SyncSnapshot) {
        await store.update(OWNER, (current) => ({
            ...current,
            initialized: true,
            lastSynced: clone(server),
            state: {
                ...current.state,
                tasks: { t1: T("t1", { name: "Local" }), t2: T("t2", { name: "New" }) },
                settings: { ...LOCAL_SETTINGS },
            },
            taskUpdatedAt: { t1: T1, t2: T1 },
            settingsUpdatedAt: T1,
            habits: { h1: H("h1", { name: "Local" }) },
            habitUpdatedAt: { h1: T1 },
        }));
    }

    it("commits accepted records and keeps a task rejected as older and a failed habit pending", async () => {
        const initial = snapshot({
            tasks: { t1: { value: T("t1", { name: "Base" }), updatedAt: T0 } },
            habits: { h1: { value: H("h1", { name: "Base" }), updatedAt: T0 } },
        });
        const { remote, server } = makeRemote(initial);
        const store = new LocalStagingStore(makeStorage());
        await stagedEdits(store, initial);

        // Between this sync's pull and push another Surface saves a newer t1
        // (a different field), so the server rejects t1 as older; h1 fails.
        remote.push.mockImplementationOnce(async (_owner, plan) => {
            server.tasks.t1 = { value: T("t1", { name: "Base", target_pomodoros: 5 }), updatedAt: T2 };
            const outcome: PushOutcome = {
                rejectedOlder: [{ entity: "taskUpserts", id: "t1" }],
                failed: [{ entity: "habitUpserts", id: "h1", reason: "check_violation" }],
            };
            applyPlanToServer(server, withoutRejected(plan, outcome));
            return outcome;
        });

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.push).toHaveBeenCalledTimes(1);
        expect(result.unsynced).toEqual([{ entity: "habitUpserts", id: "h1", reason: "check_violation" }]);
        const record = store.read(OWNER);
        // Accepted records are committed.
        expect(record.lastSynced!.tasks.t2).toEqual({ value: T("t2", { name: "New" }), updatedAt: C1 });
        expect(record.lastSynced!.settings).toEqual({ value: LOCAL_SETTINGS, updatedAt: C1 });
        expect(record.taskUpdatedAt.t2).toBeUndefined();
        expect(record.settingsUpdatedAt).toBeNull();
        // The rejected task and the failed habit keep their Edit times and old
        // Last-synced copies, so they stay Pending items.
        expect(record.taskUpdatedAt.t1).toBe(C1);
        expect(record.habitUpdatedAt.h1).toBe(C1);
        expect(record.lastSynced!.tasks.t1).toEqual(initial.tasks.t1);
        expect(record.lastSynced!.habits.h1).toEqual(initial.habits.h1);
        expect(record.state.tasks.t1.name).toBe("Local");
        expect(record.habits.h1.name).toBe("Local");
        expect(result.pendingCount).toBe(2);
        expect(store.pendingCount(OWNER)).toBe(2);
    });

    it("field-merges the rejected task on the next sync and pushes it with a stamp after the remote's", async () => {
        const initial = snapshot({
            tasks: { t1: { value: T("t1", { name: "Base" }), updatedAt: T0 } },
            habits: { h1: { value: H("h1", { name: "Base" }), updatedAt: T0 } },
        });
        const { remote, server } = makeRemote(initial);
        const store = new LocalStagingStore(makeStorage());
        await stagedEdits(store, initial);
        remote.push.mockImplementationOnce(async (_owner, plan) => {
            server.tasks.t1 = { value: T("t1", { name: "Base", target_pomodoros: 5 }), updatedAt: T2 };
            const outcome: PushOutcome = {
                rejectedOlder: [{ entity: "taskUpserts", id: "t1" }],
                failed: [{ entity: "habitUpserts", id: "h1", reason: "check_violation" }],
            };
            applyPlanToServer(server, withoutRejected(plan, outcome));
            return outcome;
        });
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        await coordinator.sync({ reason: "manual" });

        const result = await coordinator.sync({ reason: "manual" });

        expect(remote.push).toHaveBeenCalledTimes(2);
        const retry = remote.push.mock.calls[1][1];
        expect(retry.taskUpserts).toHaveLength(1);
        const [pushedTask] = retry.taskUpserts;
        // Both edits survive: the local name and the remote target.
        expect(pushedTask.value).toEqual(T("t1", { name: "Local", target_pomodoros: 5 }));
        expect(compareTimestamps(pushedTask.updatedAt, T2)).toBe(1);
        // The failed habit is retried with its own Edit time.
        expect(retry.habitUpserts).toHaveLength(1);
        expect(retry.habitUpserts[0]).toMatchObject({ value: { id: "h1", name: "Local" }, updatedAt: C1 });
        expect(server.tasks.t1).toEqual({ value: T("t1", { name: "Local", target_pomodoros: 5 }), updatedAt: pushedTask.updatedAt });
        expect(result.unsynced).toEqual([]);
        expect(result.pendingCount).toBe(0);
    });

    it("reports no unsynced records when nothing was pushed", async () => {
        const { remote } = makeRemote(snapshot());
        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });
        expect(remote.push).not.toHaveBeenCalled();
        expect(result.unsynced).toEqual([]);
    });

    it("returns an empty unsynced list from a best-effort failure", async () => {
        const { remote } = makeRemote(snapshot());
        remote.pull.mockRejectedValue(new Error("offline"));
        const coordinator = new SyncCoordinator(OWNER, new LocalStagingStore(makeStorage()), remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "pagehide", bestEffort: true });
        expect(result.unsynced).toEqual([]);
    });

    it("fails the sync and commits nothing when the push rejects", async () => {
        const initial = snapshot({ tasks: { t1: { value: T("t1", { name: "Base" }), updatedAt: T0 } }, habits: { h1: { value: H("h1", { name: "Base" }), updatedAt: T0 } } });
        const { remote } = makeRemote(initial);
        const store = new LocalStagingStore(makeStorage());
        await stagedEdits(store, initial);
        remote.push.mockRejectedValueOnce(new Error("apply_staged_sync returned a malformed response: not an object"));
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        await expect(coordinator.sync({ reason: "manual" })).rejects.toThrow(/malformed/);
        const record = store.read(OWNER);
        expect(record.lastSynced!.tasks.t2).toBeUndefined();
        expect(record.taskUpdatedAt).toEqual({ t1: C1, t2: C1 });
        expect(record.settingsUpdatedAt).toBe(C1);
    });

    it("reports a skipped server row and a failed push record in the same result", async () => {
        const initial = snapshot();
        const { remote, server } = makeRemote(initial);
        const store = new LocalStagingStore(makeStorage());
        await store.update(OWNER, (current) => ({
            ...current,
            initialized: true,
            lastSynced: clone(initial),
            habits: { h1: H("h1", { name: "Local" }) },
            habitUpdatedAt: { h1: T1 },
        }));
        // The server gains a task row whose Edit time cannot be parsed while the
        // staged habit is refused with a stable reason code.
        server.tasks.t1 = { value: T("t1", { name: "Server" }), updatedAt: "garbage" };
        remote.push.mockImplementationOnce(async (_owner, plan) => {
            const outcome: PushOutcome = {
                rejectedOlder: [],
                failed: [{ entity: "habitUpserts", id: "h1", reason: "check_violation" }],
            };
            applyPlanToServer(server, withoutRejected(plan, outcome));
            return outcome;
        });

        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const result = await coordinator.sync({ reason: "manual" });

        expect(result.unsynced).toEqual([
            { entity: "taskUpserts", id: "t1", reason: "unreadable_server_edit_time" },
            { entity: "habitUpserts", id: "h1", reason: "check_violation" },
        ]);
        // The unreadable row was not merged into the Last-synced copy and the
        // failed habit still holds its local value and Edit time.
        const record = store.read(OWNER);
        expect(record.lastSynced!.tasks.t1).toBeUndefined();
        expect(record.habits.h1.name).toBe("Local");
        expect(record.habitUpdatedAt.h1).toBe(C1);
        expect(result.pendingCount).toBe(1);
        expect(remote.push).toHaveBeenCalledTimes(1);
    });
});

describe("store notification origins", () => {
    it("notifies every coordinator write with origin sync", async () => {
        const { remote } = makeRemote(snapshot());
        const store = new LocalStagingStore(makeStorage());
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const data = new StagedDataAccess(OWNER, store, coordinator);
        await data.sync({ reason: "manual" });

        const origins: StoreChangeOrigin[] = [];
        store.subscribe(OWNER, (event) => origins.push(event.origin));
        await data.createTask("Local edit", 1);
        expect(origins).toEqual(["local"]);

        origins.length = 0;
        await data.sync({ reason: "manual" });
        // The pull merge and the push commit are the sync's own writes.
        expect(origins.length).toBeGreaterThanOrEqual(2);
        expect(origins.every((origin) => origin === "sync")).toBe(true);
        expect(data.pendingCount()).toBe(0);
    });

    it("notifies the completion pull and replay writes with origin sync", async () => {
        const entry = completionEntry();
        const baseline = snapshot({
            tasks: { t1: { value: entry.taskBefore as Task, updatedAt: T1 } },
            timerState: { value: entry.expectedTimerState, updatedAt: T1, completed: false },
        });
        const { remote } = makeRemote(baseline);
        const store = new LocalStagingStore(makeStorage());
        await seedCompletion(store, entry, baseline);

        const origins: StoreChangeOrigin[] = [];
        store.subscribe(OWNER, (event) => origins.push(event.origin));
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        await coordinator.sync({ reason: "manual" });

        // Pull merge, post-CAS pull merge, and the winner/loser replay.
        expect(origins.length).toBeGreaterThanOrEqual(3);
        expect(origins.every((origin) => origin === "sync")).toBe(true);
    });
});

describe("goal Cadence change sync (F-006)", () => {
    const TRACKER = "00000000-0000-4000-8000-000000000001";
    const GOAL = "00000000-0000-4000-8000-000000000002";
    const A = "00000000-0000-4000-8000-00000000000a";
    const B = "00000000-0000-4000-8000-00000000000b";
    const tracker = {
        id: TRACKER, name: "Work", purpose: "", projectId: null, cadence: { kind: "every-n-weeks" as const, weekday: 0 as const, intervalWeeks: 1 },
        cadenceAnchorAt: "2025-11-02" as const, color: "#fff", sortOrder: 0, isArchived: false, lastBuiltPeriodStart: "2025-12-21" as const,
        createdAt: canonicalTimestamp("2025-11-01T12:00:00.000Z"), updatedAt: C1,
    };
    const goal = {
        id: GOAL, trackerId: TRACKER, title: "Ship", notes: "", projectLink: { mode: "inherit" as const }, metric: null,
        lifecycle: "active" as const, achievedAt: null, droppedAt: null, sortOrder: 0, createdAt: canonicalTimestamp("2025-11-01T12:00:00.000Z"), updatedAt: C1,
    };
    const checkIn = (id: string, periodStart: `${number}-${number}-${number}`, did: string) => ({
        id, goalId: GOAL, periodStart, did, current: "", planned: [], statusPill: "on-track" as const, missReason: "",
        isFocus: false, evidenceTaskIds: [], createdAt: C1, updatedAt: C1,
    });
    const goalServer = () => snapshot({
        goalTrackers: { [TRACKER]: { value: tracker, updatedAt: C1 } },
        goals: { [GOAL]: { value: goal, updatedAt: C1 } },
        goalCheckIns: { [A]: { value: checkIn(A, "2025-11-02", "first"), updatedAt: C1 }, [B]: { value: checkIn(B, "2025-11-09", "second"), updatedAt: C1 } },
    });
    const monthly = { kind: "monthly-weekday" as const, weekday: 0 as const };

    async function setup() {
        const { remote, server } = makeRemote(goalServer());
        const store = new LocalStagingStore(makeStorage());
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const data = new StagedDataAccess(OWNER, store, coordinator, { now: () => NOW });
        await data.sync({ reason: "manual" });
        return { remote, server, store, data };
    }
    const edit = { trackerId: TRACKER, cadence: monthly, cadenceAnchorAt: "2025-11-02" as const, checkInDeletes: [B] };
    const merged = () => ({ ...checkIn(A, "2025-11-02", "first\n\nsecond") });

    it("stages the change in one write and applies it as one operation that clears the Built period", async () => {
        const { remote, server, store, data } = await setup();
        await data.applyGoalCadenceEdit({ ...edit, checkInUpserts: [merged()] });
        const staged = store.read(OWNER);
        expect(staged.goalTrackers[TRACKER]).toMatchObject({ cadence: monthly, lastBuiltPeriodStart: null });
        expect(staged.goalCheckIns[B]).toBeUndefined();
        expect(Object.keys(staged.goalCadenceEdits ?? {})).toEqual([TRACKER]);

        const result = await data.sync({ reason: "manual" });
        expect(remote.applyGoalCadenceEdit).toHaveBeenCalledTimes(1);
        const request = remote.applyGoalCadenceEdit.mock.calls[0][1];
        expect(request.expectedCheckIns.map(row => row.id)).toEqual([A, B]);
        expect(request.checkInDeletes).toEqual([B]);
        expect(request.checkInUpserts.map(row => row.value.did)).toEqual(["first\n\nsecond"]);
        // The ordinary push never carries the remap's records or a check-in tombstone.
        for (const call of remote.push.mock.calls) {
            expect(call[1].goalCheckInTombstones ?? []).toEqual([]);
            expect((call[1].goalCheckInUpserts ?? []).map(row => row.value.id)).not.toContain(A);
        }
        expect(server.goalTrackers[TRACKER].value).toMatchObject({ cadence: monthly, lastBuiltPeriodStart: null });
        expect(Object.keys(server.goalCheckIns)).toEqual([A]);
        expect(result.unsynced).toEqual([]);
        expect(data.pendingCount()).toBe(0);
        const after = store.read(OWNER);
        expect(after.goalCadenceEdits).toEqual({});
        expect(after.goalTrackers[TRACKER].lastBuiltPeriodStart).toBeNull();
        expect(after.lastSynced!.goalTrackers[TRACKER].value.lastBuiltPeriodStart).toBeNull();
    });

    it("sends the change back for review when a Check-in changed on another Surface, and the rest of Sync continues", async () => {
        const { remote, server, store, data } = await setup();
        await data.applyGoalCadenceEdit({ ...edit, checkInUpserts: [merged()] });
        server.goalCheckIns[B] = { value: { ...checkIn(B, "2025-11-09", "edited elsewhere"), updatedAt: C2 }, updatedAt: C2 };
        await data.applyHabitChanges({ habits: { create: [H("h1")] } });

        const result = await data.sync({ reason: "manual" });
        expect(result.unsynced).toEqual([]);
        expect(server.goalTrackers[TRACKER].value).toMatchObject({ cadence: tracker.cadence, lastBuiltPeriodStart: "2025-12-21" });
        expect(server.goalCheckIns[B].value.did).toBe("edited elsewhere");
        expect(server.habits.h1).toBeDefined();
        const after = store.read(OWNER);
        expect(after.goalTrackers[TRACKER]).toMatchObject({ cadence: tracker.cadence, lastBuiltPeriodStart: "2025-12-21" });
        expect(after.goalCheckIns[B].did).toBe("edited elsewhere");
        expect(after.goalCadenceEdits).toEqual({});
        expect(await data.loadGoalCadenceReviews()).toEqual([expect.objectContaining({ trackerId: TRACKER, cadence: monthly, cadenceAnchorAt: "2025-11-02", reason: "changed-elsewhere" })]);
        expect(data.pendingCount()).toBe(0);
        await data.dismissGoalCadenceReview(TRACKER);
        expect(await data.loadGoalCadenceReviews()).toEqual([]);
        expect(remote.push.mock.calls.every(call => (call[1].goalCheckInTombstones ?? []).length === 0)).toBe(true);
    });

    it("keeps the Built period reset when another Surface built a deck on the old grid", async () => {
        const { remote, server, store, data } = await setup();
        const otherStore = new LocalStagingStore(makeStorage());
        const later = new Date(NOW.getTime() + 60_000);
        const other = new StagedDataAccess(OWNER, otherStore, new SyncCoordinator(OWNER, otherStore, remote, { now: () => later }), { now: () => later });
        await other.sync({ reason: "manual" });

        await data.applyGoalCadenceEdit({ ...edit, checkInUpserts: [merged()] });
        await data.sync({ reason: "manual" });
        // The other Surface stamps a later deck on the old grid before it pulls.
        const stale = (await other.loadGoals()).trackers[0];
        await other.applyGoalChanges({ trackers: { patch: [{ id: TRACKER, fields: { lastBuiltPeriodStart: "2025-12-28" }, base: { ...stale, lastBuiltPeriodStart: "2025-12-28" } }] } });
        await other.sync({ reason: "manual" });

        expect(server.goalTrackers[TRACKER].value).toMatchObject({ cadence: monthly, lastBuiltPeriodStart: null });
        expect(otherStore.read(OWNER).goalTrackers[TRACKER]).toMatchObject({ cadence: monthly, lastBuiltPeriodStart: null });
        expect(Object.keys(otherStore.read(OWNER).goalCheckIns)).toEqual([A]);
        await data.sync({ reason: "manual" });
        expect(store.read(OWNER).goalTrackers[TRACKER].lastBuiltPeriodStart).toBeNull();
    });

    it("keeps the change staged on a network failure and returns it for review when the server refuses it", async () => {
        const { remote, store, data } = await setup();
        await data.applyGoalCadenceEdit({ ...edit, checkInUpserts: [merged()] });
        remote.applyGoalCadenceEdit.mockRejectedValueOnce(new DataAccessNetworkError("offline", "offline"));
        await expect(data.sync({ reason: "manual" })).rejects.toBeInstanceOf(DataAccessNetworkError);
        expect(Object.keys(store.read(OWNER).goalCadenceEdits ?? {})).toEqual([TRACKER]);
        expect(remote.pull).toHaveBeenCalledTimes(1);

        remote.applyGoalCadenceEdit.mockRejectedValueOnce(new Error("constraint"));
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const result = await data.sync({ reason: "manual" });
        warn.mockRestore();
        expect(result.unsynced).toEqual([{ entity: "goalTrackerUpserts", id: TRACKER, reason: "cadence_change_failed" }]);
        expect(store.read(OWNER).goalTrackers[TRACKER].cadence).toEqual(tracker.cadence);
        expect((await data.loadGoalCadenceReviews())[0]).toMatchObject({ reason: "failed" });
    });
});

describe("last pull time and superseded changes (#296)", () => {
    const NOW_STAMP = canonicalTimestamp(NOW.toISOString());
    const SERVER_AHEAD = canonicalTimestamp("2026-01-10T00:27:00.000Z");

    async function bootstrapped(initial = snapshot({ tasks: { t1: { value: T("t1"), updatedAt: T0 } } })) {
        const { remote, server, account } = makeRemote(initial);
        const store = new LocalStagingStore(makeStorage());
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        return { remote, server, account, store, coordinator };
    }

    it("advances after a pull-only sync, to the account's clock when it is ahead, and is never a Pending item", async () => {
        const { store, coordinator, account, remote } = await bootstrapped();
        expect(store.read(OWNER).lastPulledAt).toBeNull();

        await coordinator.sync({ reason: "bootstrap" });
        expect(store.read(OWNER).lastPulledAt).toBe(NOW_STAMP);
        expect(remote.push).not.toHaveBeenCalled();
        expect(store.pendingCount(OWNER)).toBe(0);

        // Another Surface wrote with the account's clock ahead of this device.
        account.lastChangedAt = SERVER_AHEAD;
        await coordinator.sync({ reason: "focus" });
        expect(store.read(OWNER).lastPulledAt).toBe(SERVER_AHEAD);
        expect(compareTimestamps(account.lastChangedAt, store.read(OWNER).lastPulledAt!)).toBe(0);
        expect(store.pendingCount(OWNER)).toBe(0);
    });

    it("replaces a fast Surface clock with the account marker so a later write is visible", async () => {
        const { store, coordinator, account } = await bootstrapped();
        await coordinator.sync({ reason: "bootstrap" });
        expect(store.read(OWNER).lastPulledAt).toBe(NOW_STAMP);

        account.lastChangedAt = canonicalTimestamp(T1);
        await coordinator.sync({ reason: "focus" });
        expect(store.read(OWNER).lastPulledAt).toBe(account.lastChangedAt);

        account.lastChangedAt = canonicalTimestamp(T2);
        expect(isSurfaceBehind(await coordinator.fetchAccountLastChangedAt(), store.read(OWNER).lastPulledAt)).toBe(true);
    });

    it("stays behind when another Surface writes between pull and push", async () => {
        const { store, coordinator, account, remote, server } = await bootstrapped();
        account.lastChangedAt = SERVER_AHEAD;
        await coordinator.sync({ reason: "bootstrap" });
        await store.update(OWNER, (record) => ({
            ...record,
            state: { ...record.state, tasks: { t1: T("t1", { name: "Pushed" }) } },
            taskUpdatedAt: { t1: T1 },
        }));
        remote.pull.mockImplementationOnce(async () => {
            const pulled = clone(server);
            account.lastChangedAt = canonicalTimestamp("2026-01-10T00:28:00.000Z");
            server.tasks.t2 = { value: T("t2"), updatedAt: account.lastChangedAt };
            return pulled;
        });
        remote.push.mockImplementationOnce(async () => {
            account.lastChangedAt = canonicalTimestamp("2026-01-10T00:29:00.000Z");
            return ACCEPTED_ALL();
        });

        await coordinator.sync({ reason: "manual" });

        expect(remote.push).toHaveBeenCalledTimes(1);
        expect(store.read(OWNER).state.tasks.t2).toBeUndefined();
        expect(store.read(OWNER).lastPulledAt).toBe(SERVER_AHEAD);
        expect(isSurfaceBehind(await coordinator.fetchAccountLastChangedAt(), store.read(OWNER).lastPulledAt)).toBe(true);
    });

    it("persists the fresh account Task after Take discards a staged edit and pulls manually", async () => {
        const { store, coordinator, server, account, remote } = await bootstrapped();
        await coordinator.sync({ reason: "bootstrap" });
        expect(store.read(OWNER).lastPulledAt).toBe(NOW_STAMP);
        await store.update(OWNER, (record) => ({
            ...record,
            state: { ...record.state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T1 },
        }));
        expect(store.pendingKeys(OWNER).size).toBe(1);
        server.tasks.t1 = { value: T("t1", { name: "Fresh account Task" }), updatedAt: SERVER_AHEAD };
        account.lastChangedAt = SERVER_AHEAD;

        await store.discardPendingChanges(OWNER);
        expect(store.read(OWNER).state.tasks.t1.name).toBe("Task t1");
        await coordinator.sync({ reason: "manual" });

        const persisted = store.read(OWNER);
        expect(persisted.state.tasks.t1).toEqual(persisted.lastSynced?.tasks.t1.value);
        expect(persisted.state.tasks.t1.name).toBe("Fresh account Task");
        expect(persisted.lastPulledAt).toBe(SERVER_AHEAD);
        expect(store.pendingKeys(OWNER).size).toBe(0);
        expect(remote.push).not.toHaveBeenCalled();
    });

    it("advances after a successful push so the Surface that just pushed is not behind", async () => {
        const { store, coordinator, account, remote } = await bootstrapped();
        await coordinator.sync({ reason: "bootstrap" });
        remote.push.mockImplementationOnce(async () => {
            account.lastChangedAt = SERVER_AHEAD;
            return ACCEPTED_ALL();
        });
        await store.update(OWNER, (record) => ({
            ...record,
            state: { ...record.state, tasks: { t1: T("t1", { name: "Pushed" }) } },
            taskUpdatedAt: { t1: T1 },
        }));

        await coordinator.sync({ reason: "manual" });

        expect(remote.push).toHaveBeenCalledTimes(1);
        const pulledAt = store.read(OWNER).lastPulledAt!;
        expect(compareTimestamps(account.lastChangedAt!, pulledAt) > 0).toBe(false);
        expect(store.pendingCount(OWNER)).toBe(0);
        // The last pull time never rides the push.
        expect(JSON.stringify(remote.push.mock.calls[0][1])).not.toContain("lastPulledAt");
    });

    it("leaves the last pull time unchanged when the sync fails", async () => {
        const { store, coordinator, remote, account } = await bootstrapped();
        await coordinator.sync({ reason: "bootstrap" });
        const before = store.read(OWNER).lastPulledAt;
        account.lastChangedAt = SERVER_AHEAD;
        remote.pull.mockRejectedValueOnce(new DataAccessNetworkError("offline", "offline"));

        await expect(coordinator.sync({ reason: "manual" })).rejects.toThrow();
        expect(store.read(OWNER).lastPulledAt).toBe(before);
    });

    it("still syncs when the marker cannot be read, falling back to this device's clock", async () => {
        const { store, coordinator, remote } = await bootstrapped();
        remote.fetchAccountLastChangedAt.mockRejectedValue(new DataAccessNetworkError("offline", "offline"));

        await coordinator.sync({ reason: "bootstrap" });

        expect(store.read(OWNER).initialized).toBe(true);
        expect(store.read(OWNER).lastPulledAt).toBe(NOW_STAMP);
    });

    it("uses the Surface clock after a push when no account marker is readable", async () => {
        const { store, coordinator, account, remote } = await bootstrapped();
        account.lastChangedAt = canonicalTimestamp(T0);
        await coordinator.sync({ reason: "bootstrap" });
        await store.update(OWNER, (record) => ({
            ...record,
            state: { ...record.state, tasks: { t1: T("t1", { name: "Pushed" }) } },
            taskUpdatedAt: { t1: T1 },
        }));
        remote.fetchAccountLastChangedAt.mockRejectedValue(new DataAccessNetworkError("offline", "offline"));

        await coordinator.sync({ reason: "manual" });

        expect(remote.push).toHaveBeenCalledTimes(1);
        expect(store.read(OWNER).lastPulledAt).toBe(NOW_STAMP);
    });

    it("reads the marker in one call with no pull and no write", async () => {
        const { coordinator, remote, account, store } = await bootstrapped();
        account.lastChangedAt = SERVER_AHEAD;
        const before = store.read(OWNER).revision;

        expect(await coordinator.fetchAccountLastChangedAt()).toBe(SERVER_AHEAD);
        expect(remote.fetchAccountLastChangedAt).toHaveBeenCalledTimes(1);
        expect(remote.pull).not.toHaveBeenCalled();
        expect(remote.push).not.toHaveBeenCalled();
        expect(store.read(OWNER).revision).toBe(before);
    });

    it("journals a task, a Project Manager Task and settings that lost to newer account values, and none that won", async () => {
        const pmTask = (title: string) => ({
            id: "a", title, projectId: null, status: "Next" as const, priority: "Medium" as const,
            tags: [], links: [], checklist: [], relatedTo: [], sortOrder: 0, isArchived: false,
            timeSpentMinutes: 0, createdAt: T0, updatedAt: T0,
        });
        const initial = snapshot({
            tasks: { t1: { value: T("t1"), updatedAt: T0 }, t2: { value: T("t2"), updatedAt: T0 } },
            pmTasks: { a: pmTask("Base") }, pmTaskUpdatedAt: { a: T0 },
        });
        const { store, coordinator, server, remote } = await bootstrapped(initial);
        await coordinator.sync({ reason: "bootstrap" });
        await store.update(OWNER, (record) => ({
            ...record,
            state: {
                ...record.state,
                tasks: { t1: T("t1", { name: "Lost" }), t2: T("t2", { name: "Won" }) },
                settings: { ...record.state.settings, work_minutes: 50 },
            },
            taskUpdatedAt: { t1: T1, t2: T2 },
            settingsUpdatedAt: T1,
            pmTasks: { a: pmTask("Lost") }, pmTaskUpdatedAt: { a: T1 },
        }));
        server.tasks.t1 = { value: T("t1", { name: "Account" }), updatedAt: T2 };
        server.tasks.t2 = { value: T("t2", { name: "Older account" }), updatedAt: T1 };
        server.settings = { value: { ...defaultAppState().settings, work_minutes: 30 }, updatedAt: T2 };
        server.pmTasks = { a: pmTask("Account") };
        server.pmTaskUpdatedAt = { a: T2 };

        const result = await coordinator.sync({ reason: "manual" });

        const journal = store.read(OWNER).supersededChanges;
        expect(Object.keys(journal).sort()).toEqual(["pm_task:a", "settings", "task:t1"]);
        expect(journal["task:t1"]).toMatchObject({
            entity: "task", id: "t1",
            localValue: { kind: "value", value: T("t1", { name: "Lost" }) },
            accountValue: { kind: "value", value: T("t1", { name: "Account" }) },
            supersededAt: NOW_STAMP,
        });
        expect(journal["pm_task:a"].accountValue).toEqual({ kind: "value", value: pmTask("Account") });
        expect(journal.settings.localValue).toMatchObject({ kind: "value", value: { work_minutes: 50 } });
        // Only the winner was sent; the journal is neither sent nor counted.
        expect(remote.push.mock.calls[0][1].taskUpserts.map((row) => row.value.name)).toEqual(["Won"]);
        expect(JSON.stringify(remote.push.mock.calls[0][1])).not.toContain("supersededChanges");
        expect(result.pendingCount).toBe(0);

        // A later sync with nothing new keeps the journal; editing the record
        // again clears its entry.
        await coordinator.sync({ reason: "focus" });
        expect(Object.keys(store.read(OWNER).supersededChanges)).toHaveLength(3);
        await store.update(OWNER, (record) => ({
            ...record,
            state: { ...record.state, tasks: { ...record.state.tasks, t1: T("t1", { name: "Edited again" }) } },
            taskUpdatedAt: { ...record.taskUpdatedAt, t1: canonicalTimestamp("2026-01-04T00:00:00.000Z") },
        }));
        expect(Object.keys(store.read(OWNER).supersededChanges).sort()).toEqual(["pm_task:a", "settings"]);
    });

    it("keeps a partial field-merge loss through the same sync's push and clears it when a later sync confirms the record", async () => {
        const { store, coordinator, server } = await bootstrapped();
        await coordinator.sync({ reason: "bootstrap" });
        await store.update(OWNER, (record) => ({
            ...record,
            state: { ...record.state, tasks: { t1: T("t1", { name: "Local name", target_pomodoros: 6 }) } },
            taskUpdatedAt: { t1: T1 },
        }));
        server.tasks.t1 = { value: T("t1", { name: "Account name" }), updatedAt: T2 };

        await coordinator.sync({ reason: "manual" });

        const record = store.read(OWNER);
        expect(record.state.tasks.t1).toMatchObject({ name: "Account name", target_pomodoros: 6 });
        expect(Object.keys(record.supersededChanges)).toEqual(["task:t1"]);
        expect(store.pendingCount(OWNER)).toBe(0);

        // A later sync that sends and confirms the record settles its entry.
        // (Sync bookkeeping makes it pending here, so the re-edit rule does not
        // clear the entry first.)
        await store.update(OWNER, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t1: { ...current.state.tasks.t1, break_skips: 1 } } },
            taskUpdatedAt: { t1: canonicalTimestamp("2026-01-04T00:00:00.000Z") },
        }), { origin: "sync" });
        await coordinator.sync({ reason: "manual" });
        expect(store.read(OWNER).supersededChanges).toEqual({});
    });
});
