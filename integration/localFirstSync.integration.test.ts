import { pmDocument } from "../src/lib/data/sync/pmRecords";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { StagedDataAccess } from "../src/lib/data/StagedDataAccess";
import { composeEnergyEntry } from "../src/lib/energy";
import { createGoalTracker, createGoal, createGoalCheckIn } from "../src/lib/goals/factories";
import { afterEach, describe, expect, it } from "vitest";
import { SupabaseDataAccess } from "../src/lib/data/SupabaseDataAccess";
import { defaultAppState } from "../src/lib/engine";
import type { PushPlan } from "../src/lib/data/sync/types";
import { LocalStagingStore, stagingKey, type StorageLike } from "../src/lib/data/staging/LocalStagingStore";
import { SyncCoordinator } from "../src/lib/data/sync/SyncCoordinator";
import { compareTimestamps } from "../src/lib/data/sync/timestamps";
import { createLocalUser, type LocalUser } from "../tests/supabase/localSupabase";
import { seedCollections } from "../src/test/seedCollections";

// The tasks/pomodoro_logs primary keys are the global `id`, so these fixed ids
// must not overlap with the other integration files (1xxx/2xxx bases).
const TASK_A = "00000000-0000-4000-8000-300000000001";
const TASK_B = "00000000-0000-4000-8000-300000000002";
const TASK_C = "00000000-0000-4000-8000-300000000003";
const TASK_D = "00000000-0000-4000-8000-300000000030";
const LOG_ID = "00000000-0000-4000-8000-300000000004";
const LOG_ID_OLD = "00000000-0000-4000-8000-300000000005";
const HABIT_A = "00000000-0000-4000-8000-300000000010";
const HABIT_B = "00000000-0000-4000-8000-300000000011";
const HABIT_C = "00000000-0000-4000-8000-300000000014";
const COMPLETION_A = "00000000-0000-4000-8000-300000000012";
const COMPLETION_B = "00000000-0000-4000-8000-300000000013";
const TODO_A = "00000000-0000-4000-8000-300000000020";
const TODO_B = "00000000-0000-4000-8000-300000000021";
const TODO_COMPLETION_A = "00000000-0000-4000-8000-300000000022";
const T0 = "2026-01-01T00:00:00.000Z";
const LATER = "2026-02-01T00:00:00.000Z";

const DEFAULT_SETTINGS = { work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" };

let users: LocalUser[] = [];
afterEach(async () => {
    await Promise.all(users.map((tracked) => tracked.cleanup()));
    users = [];
});

function track(user: LocalUser): LocalUser {
    users.push(user);
    return user;
}

function remote(user: LocalUser): SupabaseDataAccess {
    return new SupabaseDataAccess(user.client);
}

function pmRows(board: { projects: Record<string, { updatedAt: string }>; tasks: Record<string, { updatedAt: string }>; meta: { initializedAt: string } }, updatedAt: string) {
    return {
        pmProjectUpserts: Object.values(board.projects).map(value => ({ value, updatedAt: value.updatedAt })) as PushPlan["pmProjectUpserts"],
        pmTaskUpserts: Object.values(board.tasks).map(value => ({ value, updatedAt: value.updatedAt })) as PushPlan["pmTaskUpserts"],
        pmMeta: { value: board.meta, updatedAt },
    };
}

function emptyPlan(): PushPlan {
    return {
        baseRevision: 1,
        taskUpserts: [],
        taskTombstones: [],
        logUpserts: [],
        logTombstones: [],
        habitUpserts: [],
        habitTombstones: [],
        habitCompletionUpserts: [],
        habitCompletionTombstones: [],
        todoUpserts: [],
        todoTombstones: [],
        todoCompletionUpserts: [],
        todoCompletionTombstones: [],
        petActivityUpserts: [], petActivityTombstones: [], petProfile: null, petProfileTombstone: null,
        petScheduleUpserts: [], petScheduleTombstones: [], petNapUpserts: [], petNapTombstones: [],
        petWeightUpserts: [], petWeightTombstones: [], petTrainingSkillUpserts: [], petTrainingSkillTombstones: [],
        petFixationUpserts: [], petFixationTombstones: [], petNotableEventUpserts: [], petNotableEventTombstones: [],
        settings: null,
        timerState: null,
        pmProjectUpserts: [], pmTaskUpserts: [], pmProjectTombstones: [], pmTaskTombstones: [], pmMeta: null,
        fullWipe: false,
        acknowledged: {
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
            pmProjectUpserts: {}, pmTaskUpserts: {}, pmProjectTombstones: {}, pmTaskTombstones: {}, pmMeta: null,
            fullWipe: null,
        },
    };
}

function task(id: string, name: string) {
    return { id, name, target_pomodoros: 4, completed_pomodoros: 0, created_at: T0, completed_at: null, break_skips: 0, archived: false };
}

function log(id: string) {
    return { id, task_id: TASK_A, duration_minutes: 25, finished_at: "2026-01-01T00:26:00.000Z", was_break: false, break_skipped: false };
}

function habit(id: string, name: string, updatedAt = T0) {
    return { id, name, description: "A habit", color: "#ff0000", frequency: "daily", position: 1, isArchived: false, createdAt: T0, updatedAt };
}

function completion(id: string, habitId: string, bucket = "2026-01-01") {
    return { id, habitId, bucket, createdAt: T0, updatedAt: T0 };
}

function todo(id: string, title: string, updatedAt = T0) {
    return { id, title, rule: null, dueDate: null, estimate: 1, currentTaskId: null, position: 0, isArchived: false, createdAt: T0, updatedAt };
}

function todoCompletion(id: string, todoId: string) {
    return { id, todoId, bucket: `created:${T0}`, createdAt: T0, updatedAt: T0 };
}

describe("local-first staged sync transport", () => {
    it("round-trips staged energy, clears acknowledgments and preserves it through reset", async () => {
        const owner = track(await createLocalUser());
        const makeStore = () => {
            const values = new Map<string, string>();
            return new LocalStagingStore({
                getItem: key => values.get(key) ?? null,
                setItem: (key, value) => { values.set(key, value); },
                removeItem: key => { values.delete(key); },
            });
        };
        const storeA = makeStore();
        const storeB = makeStore();
        const a = new StagedDataAccess(owner.userId, storeA, new SyncCoordinator(owner.userId, storeA, remote(owner)));
        const b = new StagedDataAccess(owner.userId, storeB, new SyncCoordinator(owner.userId, storeB, remote(owner)));
        await a.sync({ reason: "manual" });
        const unrelatedBefore = await remote(owner).pull(owner.userId);
        const row = composeEnergyEntry({ workWindowId: T0, prefill: { energy: 4, clarity: 3 }, explicit: {}, now: T0 });
        expect(await a.createEnergyEntry(row)).toBe(true);
        expect(a.pendingCount()).toBe(1);
        await a.sync({ reason: "manual" });
        expect(a.pendingCount()).toBe(0);
        expect(storeA.read(owner.userId).energyUpdatedAt).toEqual({});
        expect(storeA.read(owner.userId).lastSynced!.energyEntries[T0].value.energy).toBe(4);
        const after = await remote(owner).pull(owner.userId);
        expect({ ...after, energyEntries: {} }).toEqual(unrelatedBefore);
        await b.sync({ reason: "manual" });
        expect(await b.loadEnergyEntries()).toHaveLength(1);
        expect((await b.loadEnergyEntries())[0]).toMatchObject({ work_window_id: T0, energy: 4, clarity: 3, energy_carried: true });
        expect(await b.setEnergyRating(T0, { energy: 2 }, LATER)).toBe(true);
        await b.sync({ reason: "manual" });
        await a.sync({ reason: "manual" });
        for (const data of [a, b]) {
            expect(data.pendingCount()).toBe(0);
            expect((await data.loadEnergyEntries())[0]).toMatchObject({ work_window_id: T0, energy: 2, energy_carried: false, clarity: 3, clarity_carried: true });
        }
        await a.resetAppState();
        await a.sync({ reason: "manual" });
        const preserved = (await remote(owner).pull(owner.userId)).energyEntries;
        expect(Object.keys(preserved)).toEqual([T0]);
        expect(preserved[T0].value.energy).toBe(2);
        expect(Date.parse(preserved[T0].updatedAt)).toBe(Date.parse(LATER));
    });

    it("round-trips inserted, edited and cleared to-do descriptions", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        let stamp = Date.now() + 60_000;
        for (const description of ["Context\nDone means shipped", "Updated context", ""]) {
            const updatedAt = new Date(stamp++).toISOString();
            await data.push(owner.userId, { ...emptyPlan(), todoUpserts: [
                { value: { ...todo(TODO_A, "Described", updatedAt), description }, updatedAt },
            ] });
            expect((await data.pull(owner.userId)).todos[TODO_A].value.description).toBe(description);
        }
    });

    it("applies an idempotent staged batch under RLS without touching another owner", async () => {
        const owner = track(await createLocalUser());
        const other = track(await createLocalUser());

        // Seed the rows the target plan will tombstone, and give the second
        // owner their own row so isolation is observable.
        await remote(owner).push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [{ value: task(TASK_A, "Owner task A"), updatedAt: T0 }],
            logUpserts: [log(LOG_ID_OLD)],
        });
        await remote(other).push(other.userId, {
            ...emptyPlan(),
            taskUpserts: [{ value: task(TASK_B, "Other owner task"), updatedAt: T0 }],
        });

        const plan: PushPlan = {
            ...emptyPlan(),
            taskUpserts: [{ value: task(TASK_C, "Owner task C"), updatedAt: T0 }],
            taskTombstones: [{ id: TASK_A, deletedAt: LATER }],
            logUpserts: [log(LOG_ID)],
            logTombstones: [{ id: LOG_ID_OLD, deletedAt: LATER }],
            settings: { value: { ...DEFAULT_SETTINGS }, updatedAt: T0 },
            timerState: { value: { active_task: TASK_C, current_cycle_pomodoros: 0, timer: null }, updatedAt: T0, newGeneration: false },
            pmMeta: { value: { initializedAt: T0 }, updatedAt: T0 },
        };
        await remote(owner).push(owner.userId, plan);
        await remote(owner).push(owner.userId, plan); // replay must produce no duplicate work

        const ownerTasks = await owner.client.from("tasks").select("id, name");
        expect(ownerTasks.error).toBeNull();
        expect(ownerTasks.data).toHaveLength(1);
        expect(ownerTasks.data![0].id).toBe(TASK_C);
        const ownerLogs = await owner.client.from("pomodoro_logs").select("id");
        expect(ownerLogs.error).toBeNull();
        expect(ownerLogs.data).toHaveLength(1);
        expect(ownerLogs.data![0].id).toBe(LOG_ID);
        expect((await owner.client.from("settings").select("owner_id")).data).toHaveLength(1);
        expect((await owner.client.from("timer_state").select("owner_id")).data).toHaveLength(1);
        expect((await owner.client.from("pm_state").select("owner_id")).data).toHaveLength(1);

        // The second owner's rows are untouched; nothing leaked between owners.
        const otherTasks = await other.client.from("tasks").select("id, name");
        expect(otherTasks.error).toBeNull();
        expect(otherTasks.data).toHaveLength(1);
        expect(otherTasks.data![0].name).toBe("Other owner task");
        expect((await other.client.from("pomodoro_logs").select("id")).data).toHaveLength(0);
        expect((await other.client.from("settings").select("owner_id")).data).toHaveLength(0);
        expect((await other.client.from("timer_state").select("owner_id")).data).toHaveLength(0);
        expect((await other.client.from("pm_state").select("owner_id")).data).toHaveLength(0);
    });

    it("round-trips fractional Work period credit through apply_staged_sync at full precision", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        const credit = 0.1 + 0.2;

        await data.push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [{
                value: { ...task(TASK_D, "Fractional credit"), completed_pomodoros: credit },
                updatedAt: T0,
            }],
        });

        const row = await owner.client.from("tasks").select("completed_pomodoros").eq("id", TASK_D).single();
        expect(row.error).toBeNull();
        expect(row.data!.completed_pomodoros).toBe(credit);
        expect((await data.pull(owner.userId)).tasks[TASK_D].value.completed_pomodoros).toBe(credit);
    });

    it("rejects stale task and singleton upserts when a newer server row exists", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        const staleSettings = { ...DEFAULT_SETTINGS };
        const staleTimer = { active_task: TASK_A, current_cycle_pomodoros: 0, timer: null };
        const stalePm = { projects: {}, tasks: {}, meta: { initializedAt: T0 } };

        // Seed every mutable row with an old client timestamp.
        await data.push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [{ value: task(TASK_A, "Stale name"), updatedAt: T0 }],
            settings: { value: staleSettings, updatedAt: T0 },
            timerState: { value: staleTimer, updatedAt: T0, newGeneration: false },
            ...pmRows(stalePm, T0),
        });

        // Advance every row directly; touch_updated_at stamps now() > T0.
        await owner.client.from("tasks").update({ name: "Newer name" }).eq("owner_id", owner.userId);
        await owner.client.from("settings").update({ data: { ...staleSettings, work_minutes: 30 } }).eq("owner_id", owner.userId);
        await owner.client.from("timer_state").update({ data: { active_task: TASK_A, current_cycle_pomodoros: 2, timer: null } }).eq("owner_id", owner.userId);
        await owner.client.from("pm_state").update({ data: { meta: { initializedAt: "2026-03-01T00:00:00.000Z" } } }).eq("owner_id", owner.userId);

        // Re-push the stale snapshot: every LWW gate must reject it.
        await data.push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [{ value: task(TASK_A, "Stale name"), updatedAt: T0 }],
            settings: { value: staleSettings, updatedAt: T0 },
            timerState: { value: staleTimer, updatedAt: T0, newGeneration: false },
            ...pmRows(stalePm, T0),
        });

        const taskRow = await owner.client.from("tasks").select("name").single();
        expect(taskRow.error).toBeNull();
        expect(taskRow.data!.name).toBe("Newer name");
        const settingsRow = await owner.client.from("settings").select("data").single();
        expect(settingsRow.data!.data.work_minutes).toBe(30);
        const timerRow = await owner.client.from("timer_state").select("data").single();
        expect(timerRow.data!.data.current_cycle_pomodoros).toBe(2);
        const pmRow = await owner.client.from("pm_state").select("data").single();
        expect(pmRow.data!.data.meta.initializedAt).toBe("2026-03-01T00:00:00.000Z");
    });

    it("propagates task and log tombstones with LWW gating", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);

        await data.push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [
                { value: task(TASK_A, "Wiped task"), updatedAt: T0 },
                { value: task(TASK_B, "Protected task"), updatedAt: T0 },
            ],
            logUpserts: [log(LOG_ID)],
        });

        // A tombstone newer than the row's updated_at deletes the task.
        await data.push(owner.userId, {
            ...emptyPlan(),
            taskTombstones: [{ id: TASK_A, deletedAt: LATER }],
        });
        const wiped = await owner.client.from("tasks").select("id").eq("id", TASK_A).eq("owner_id", owner.userId);
        expect(wiped.error).toBeNull();
        expect(wiped.data).toHaveLength(0);

        // A concurrent remote update (now() > deletedAt) survives the tombstone.
        await owner.client.from("tasks").update({ name: "Concurrent rename" }).eq("id", TASK_B).eq("owner_id", owner.userId);
        await data.push(owner.userId, {
            ...emptyPlan(),
            taskTombstones: [{ id: TASK_B, deletedAt: "2026-01-15T00:00:00.000Z" }],
        });
        const protectedRow = await owner.client.from("tasks").select("id, name").eq("id", TASK_B).eq("owner_id", owner.userId).single();
        expect(protectedRow.error).toBeNull();
        expect(protectedRow.data!.name).toBe("Concurrent rename");

        // A log tombstone deletes the immutable row by (owner_id, id).
        await data.push(owner.userId, {
            ...emptyPlan(),
            logTombstones: [{ id: LOG_ID, deletedAt: LATER }],
        });
        const logs = await owner.client.from("pomodoro_logs").select("id");
        expect(logs.error).toBeNull();
        expect(logs.data).toHaveLength(0);
    });

    it("rolls back a full wipe with an invalid payload and preserves PM on a valid wipe", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);

        // Seed pre-wipe rows.
        await data.push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [{ value: task(TASK_A, "Doomed task"), updatedAt: T0 }],
            logUpserts: [log(LOG_ID)],
            settings: { value: { ...DEFAULT_SETTINGS }, updatedAt: T0 },
            timerState: { value: { active_task: TASK_A, current_cycle_pomodoros: 0, timer: null }, updatedAt: T0, newGeneration: false },
        });

        // A full wipe with a null settings payload violates the required-defaults
        // guard; the whole batch (deletes + inserts) must roll back atomically.
        await expect(
            data.push(owner.userId, {
                ...emptyPlan(),
                fullWipe: true,
                settings: null,
                timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: LATER, newGeneration: true },
            }),
        ).rejects.toThrow();

        const tasks = await owner.client.from("tasks").select("id");
        expect(tasks.data).toHaveLength(1);
        const logs = await owner.client.from("pomodoro_logs").select("id");
        expect(logs.data).toHaveLength(1);
        const settings = await owner.client.from("settings").select("data").single();
        expect(settings.data!.data.work_minutes).toBe(25);
        const timer = await owner.client.from("timer_state").select("data").single();
        expect(timer.data!.data.current_cycle_pomodoros).toBe(0);

        // A full wipe clears tasks/logs and resets settings/timer to defaults
        // (completed=false) while saving the Project and its board metadata.
        const defaults = defaultAppState();
        const pmValue = {
            projects: {
                p1: { id: "p1", name: "Survivor project", color: "#ffffff", isArchived: false, sortOrder: 0, createdAt: T0, updatedAt: T0 },
            },
            tasks: {},
            meta: { initializedAt: "2026-02-01T00:00:00.000Z" },
        };
        await data.push(owner.userId, {
            ...emptyPlan(),
            fullWipe: true,
            settings: { value: { ...defaults.settings }, updatedAt: LATER },
            timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: LATER, newGeneration: true },
            ...pmRows(pmValue, LATER),
        });

        const snapshot = await data.pull(owner.userId);
        expect(snapshot.tasks).toEqual({});
        expect(snapshot.logs).toEqual({});
        expect(snapshot.settings.value).toEqual(defaults.settings);
        expect(snapshot.timerState.value).toEqual({ active_task: null, current_cycle_pomodoros: 0, timer: null });
        expect(snapshot.timerState.completed).toBe(false);
        expect(pmDocument(snapshot)).toEqual(pmValue);
    });

    it("pulls more than 1000 logs ordered by (finished_at, id) across pages", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);

        // Identical finished_at timestamps force the (finished_at, id) tiebreak
        // to stay stable across the api.max_rows/page boundary; an unordered or
        // single-column query would duplicate or drop rows here.
        const count = 1050;
        const logs = [];
        for (let i = 0; i < count; i += 1) {
            const id = `00000000-0000-4000-8000-4${String(i).padStart(11, "0")}`;
            logs.push({ id, task_id: TASK_A, duration_minutes: 25, finished_at: "2026-01-01T00:00:00.000Z", was_break: false, break_skipped: false });
        }
        await data.push(owner.userId, { ...emptyPlan(), logUpserts: logs });

        const snapshot = await data.pull(owner.userId);
        expect(Object.keys(snapshot.logs)).toHaveLength(count);
        for (const seeded of logs) {
            const pulled = snapshot.logs[seeded.id];
            expect(pulled).toBeDefined();
            expect(pulled.id).toBe(seeded.id);
            expect(pulled.task_id).toBe(seeded.task_id);
            expect(pulled.duration_minutes).toBe(seeded.duration_minutes);
            expect(new Date(pulled.finished_at).getTime()).toBe(new Date(seeded.finished_at).getTime());
            expect(pulled.was_break).toBe(seeded.was_break);
            expect(pulled.break_skipped).toBe(seeded.break_skipped);
        }
    });

    it("applies habit LWW, tombstones, completion identity, and wipe preservation", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);

        // Seed two habits and one completion.
        await data.push(owner.userId, {
            ...emptyPlan(),
            habitUpserts: [
                { value: habit(HABIT_A, "Old name"), updatedAt: T0 },
                { value: habit(HABIT_B, "Doomed habit"), updatedAt: T0 },
            ],
            habitCompletionUpserts: [completion(COMPLETION_A, HABIT_A)],
        });

        // A newer server row blocks a stale habit upsert (strict LWW gate).
        await owner.client.from("habits").update({ name: "Newer name" }).eq("owner_id", owner.userId).eq("id", HABIT_A);
        await data.push(owner.userId, {
            ...emptyPlan(),
            habitUpserts: [{ value: habit(HABIT_A, "Stale name"), updatedAt: T0 }],
        });
        const habitARow = await owner.client.from("habits").select("name").eq("id", HABIT_A).single();
        expect(habitARow.error).toBeNull();
        expect(habitARow.data!.name).toBe("Newer name");

        // A guarded tombstone deletes a row that has not changed since seeding.
        await data.push(owner.userId, {
            ...emptyPlan(),
            habitTombstones: [{ id: HABIT_B, deletedAt: LATER }],
        });
        expect((await owner.client.from("habits").select("id").eq("id", HABIT_B)).data).toHaveLength(0);

        // A tombstone older than the row's updated_at cannot delete it; the
        // direct update stamped HABIT_A with the current wall clock, so a stale
        // deletion is rejected and the concurrent rename survives.
        await data.push(owner.userId, {
            ...emptyPlan(),
            habitTombstones: [{ id: HABIT_A, deletedAt: LATER }],
        });
        const habitASurvivor = await owner.client.from("habits").select("name").eq("id", HABIT_A).single();
        expect(habitASurvivor.error).toBeNull();
        expect(habitASurvivor.data!.name).toBe("Newer name");

        // Replaying the same (habit_id, bucket) is a no-op even with a new id.
        await data.push(owner.userId, {
            ...emptyPlan(),
            habitCompletionUpserts: [completion(COMPLETION_B, HABIT_A)],
        });
        const completions = await owner.client.from("habit_completions").select("id");
        expect(completions.error).toBeNull();
        expect(completions.data).toHaveLength(1);
        expect(completions.data![0].id).toBe(COMPLETION_A);

        // A completion tombstone deletes by (owner_id, id).
        await data.push(owner.userId, {
            ...emptyPlan(),
            habitCompletionTombstones: [{ id: COMPLETION_A, deletedAt: LATER }],
        });
        expect((await owner.client.from("habit_completions").select("id")).data).toHaveLength(0);

        // A full wipe clears tasks/logs/settings/timer but preserves habits, and
        // an independent habit delta (a brand-new habit) still rides the wipe.
        await data.push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [{ value: task(TASK_A, "Doomed task"), updatedAt: T0 }],
            logUpserts: [log(LOG_ID)],
        });
        const defaults = defaultAppState();
        await data.push(owner.userId, {
            ...emptyPlan(),
            fullWipe: true,
            settings: { value: { ...defaults.settings }, updatedAt: LATER },
            timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: LATER, newGeneration: true },
            habitUpserts: [{ value: habit(HABIT_C, "Added during wipe", LATER), updatedAt: LATER }],
        });

        const snapshot = await data.pull(owner.userId);
        expect(snapshot.tasks).toEqual({});
        expect(snapshot.logs).toEqual({});
        // Habits survive the wipe and the independent habit delta applied.
        expect(snapshot.habits[HABIT_A].value.name).toBe("Newer name");
        expect(snapshot.habits[HABIT_C].value.name).toBe("Added during wipe");
        expect(Object.keys(snapshot.habits).sort()).toEqual([HABIT_A, HABIT_C].sort());
        expect(snapshot.habitCompletions).toEqual({});
    });

    it("keeps completion history when a newer remote habit edit beats the hard-delete cascade", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);

        // Seed a habit and one completion with an old client timestamp.
        await data.push(owner.userId, {
            ...emptyPlan(),
            habitUpserts: [{ value: habit(HABIT_A, "Original"), updatedAt: T0 }],
            habitCompletionUpserts: [completion(COMPLETION_A, HABIT_A)],
        });

        // A concurrent remote habit edit stamps updated_at with now() (newer
        // than any stale deletion stamp), reviving the habit.
        await owner.client
            .from("habits")
            .update({ name: "Concurrent rename" })
            .eq("owner_id", owner.userId)
            .eq("id", HABIT_A);
        const habitRow = await owner.client.from("habits").select("name, updated_at").eq("id", HABIT_A).single();
        expect(habitRow.error).toBeNull();
        expect(new Date(habitRow.data!.updated_at).getTime()).toBeGreaterThan(new Date(LATER).getTime());

        // The losing device pushes its hard-delete cascade: the habit tombstone
        // is LWW-gated and rejected, and the provenanced completion tombstone
        // must be skipped too so the completion history survives the revival.
        await data.push(owner.userId, {
            ...emptyPlan(),
            habitTombstones: [{ id: HABIT_A, deletedAt: LATER }],
            habitCompletionTombstones: [{ id: COMPLETION_A, deletedAt: LATER, habitId: HABIT_A }],
        });

        const survivor = await owner.client.from("habits").select("name").eq("id", HABIT_A).single();
        expect(survivor.error).toBeNull();
        expect(survivor.data!.name).toBe("Concurrent rename");
        const completions = await owner.client.from("habit_completions").select("id");
        expect(completions.error).toBeNull();
        expect(completions.data).toHaveLength(1);
        expect(completions.data![0].id).toBe(COMPLETION_A);

        // The next pull still carries the habit and its completion.
        const pulled = await data.pull(owner.userId);
        expect(pulled.habits[HABIT_A].value.name).toBe("Concurrent rename");
        expect(pulled.habitCompletions[COMPLETION_A].id).toBe(COMPLETION_A);
    });

    it("re-pushes a different-field habit merge with a strictly-later stamp through the real RPC", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        const t1 = "2026-01-15T00:00:00.000Z";

        // Seed the base habit row with an old client timestamp, then capture the
        // exact baseline the two devices would have pulled.
        await data.push(owner.userId, {
            ...emptyPlan(),
            habitUpserts: [{ value: habit(HABIT_A, "Base habit"), updatedAt: T0 }],
        });
        const baseline = await data.pull(owner.userId);
        expect(baseline.habits[HABIT_A].value.name).toBe("Base habit");
        expect(new Date(baseline.habits[HABIT_A].updatedAt).getTime()).toBe(new Date(T0).getTime());

        function makeStore(): LocalStagingStore {
            const map = new Map<string, string>();
            const storage: StorageLike = {
                getItem: (key) => map.get(key) ?? null,
                setItem: (key, value) => {
                    map.set(key, value);
                },
                removeItem: (key) => {
                    map.delete(key);
                },
            };
            return new LocalStagingStore(storage);
        }

        const storeA = makeStore();
        const storeB = makeStore();
        async function seedDevice(store: LocalStagingStore, name: string, color: string, stamp: string): Promise<void> {
            await store.update(owner.userId, (current) => ({
                ...current,
                initialized: true,
                lastSynced: baseline,
                habits: { [HABIT_A]: { ...habit(HABIT_A, name), color } },
                habitUpdatedAt: { [HABIT_A]: stamp },
            }));
        }

        // Device A edits the name (older stamp); device B edits the color (newer).
        await seedDevice(storeA, "From A", "#ff0000", t1);
        await seedDevice(storeB, "Base habit", "#000000", LATER);

        // B syncs first and its newer color-only edit wins the LWW gate.
        await new SyncCoordinator(owner.userId, storeB, data).sync({ reason: "manual" });
        const afterB = await data.pull(owner.userId);
        expect(afterB.habits[HABIT_A].value.color).toBe("#000000");

        // A pulls B's row, merges both edits, and must re-push with a stamp
        // strictly later than the stored LATER so the server accepts the
        // combined row (an equal stamp would be a silent no-op and A's name
        // edit would be lost on the next pull).
        await new SyncCoordinator(owner.userId, storeA, data).sync({ reason: "manual" });
        const recordA = storeA.read(owner.userId);
        expect(recordA.habitUpdatedAt[HABIT_A]).toBeUndefined();

        const final = await data.pull(owner.userId);
        expect(final.habits[HABIT_A].value.name).toBe("From A");
        expect(final.habits[HABIT_A].value.color).toBe("#000000");
        expect(compareTimestamps(final.habits[HABIT_A].updatedAt, LATER)).toBeGreaterThan(0);

        // A second sync observes a converged row and pushes nothing further.
        await new SyncCoordinator(owner.userId, storeA, data).sync({ reason: "manual" });
        const again = await data.pull(owner.userId);
        expect(again.habits[HABIT_A].value.name).toBe("From A");
        expect(again.habits[HABIT_A].value.color).toBe("#000000");
    });

    it("applies to-do LWW, tombstones, replay, and wipe preservation", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        const seed = { ...emptyPlan(), todoUpserts: [
            { value: todo(TODO_A, "Survivor"), updatedAt: T0 },
            { value: todo(TODO_B, "Delete me"), updatedAt: T0 },
        ], todoCompletionUpserts: [todoCompletion(TODO_COMPLETION_A, TODO_A)] };
        await data.push(owner.userId, seed);
        await data.push(owner.userId, seed);
        expect((await owner.client.from("todos").select("id")).data).toHaveLength(2);
        expect((await owner.client.from("todo_completions").select("id")).data).toHaveLength(1);
        expect((await data.pull(owner.userId)).todoCompletions[TODO_COMPLETION_A].todoId).toBe(TODO_A);

        await owner.client.from("todos").update({ title: "Newer server title" }).eq("id", TODO_A);
        await data.push(owner.userId, {
            ...emptyPlan(), todoUpserts: [{ value: todo(TODO_A, "Stale client title"), updatedAt: T0 }],
            todoTombstones: [{ id: TODO_B, deletedAt: LATER }],
        });
        expect((await data.pull(owner.userId)).todos[TODO_A].value.title).toBe("Newer server title");
        expect((await data.pull(owner.userId)).todoCompletions[TODO_COMPLETION_A]).toBeDefined();
        expect((await owner.client.from("todos").select("id").eq("id", TODO_B)).data).toHaveLength(0);

        await data.push(owner.userId, {
            ...emptyPlan(), fullWipe: true,
            settings: { value: DEFAULT_SETTINGS, updatedAt: LATER },
            timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: LATER, newGeneration: true },
        });
        expect((await data.pull(owner.userId)).todos[TODO_A].value.title).toBe("Newer server title");
        expect((await data.pull(owner.userId)).todoCompletions[TODO_COMPLETION_A]).toBeDefined();
    });

    it("removes the pre-pet apply_staged_sync signature", async () => {
        const owner = track(await createLocalUser());
        // The old 20-argument named-argument call must no longer resolve after
        // the forward-only migration adds the pet-domain parameters.
        const response = await owner.client.rpc("apply_staged_sync", {
            p_task_upserts: null,
            p_task_tombstones: null,
            p_log_upserts: null,
            p_log_tombstones: null,
            p_habit_upserts: null,
            p_habit_tombstones: null,
            p_habit_completion_upserts: null,
            p_habit_completion_tombstones: null,
            p_todo_upserts: null,
            p_todo_tombstones: null,
            p_todo_completion_upserts: null,
            p_todo_completion_tombstones: null,
            p_settings_data: null,
            p_settings_updated_at: null,
            p_timer_data: null,
            p_timer_updated_at: null,
            p_timer_new_generation: false,
            p_pm_data: null,
            p_pm_updated_at: null,
            p_full_wipe: false,
        });
        expect(response.error).not.toBeNull();
    });
});


describe("per-record staged sync outcome", () => {
    const uuid = () => crypto.randomUUID();
    const TRACKER_CADENCE = { kind: "every-n-weeks", weekday: 0, intervalWeeks: 2 } as const;

    /** Every apply_staged_sync argument, null, for raw RPC calls. */
    function nullArgs(): Record<string, unknown> {
        const names = [
            "task_upserts", "task_tombstones", "log_upserts", "log_tombstones", "habit_upserts", "habit_tombstones",
            "habit_completion_upserts", "habit_completion_tombstones", "todo_upserts", "todo_tombstones",
            "todo_completion_upserts", "todo_completion_tombstones", "pet_activity_upserts", "pet_activity_tombstones",
            "pet_profile_upsert", "pet_profile_tombstone", "pet_schedule_upserts", "pet_schedule_tombstones",
            "pet_nap_upserts", "pet_nap_tombstones", "pet_weight_upserts", "pet_weight_tombstones",
            "pet_training_skill_upserts", "pet_training_skill_tombstones", "pet_fixation_upserts", "pet_fixation_tombstones",
            "pet_notable_event_upserts", "pet_notable_event_tombstones", "settings_data", "settings_updated_at",
            "timer_data", "timer_updated_at", "pm_project_upserts", "pm_task_upserts", "pm_project_tombstones",
            "pm_task_tombstones", "pm_meta", "pm_meta_updated_at", "goal_tracker_upserts", "goal_tracker_tombstones",
            "goal_upserts", "goal_tombstones", "goal_check_in_upserts", "goal_check_in_tombstones", "energy_upserts",
        ];
        return { ...Object.fromEntries(names.map((name) => [`p_${name}`, null])), p_timer_new_generation: false, p_full_wipe: false };
    }

    it("moves legacy documents twice without losing data or changing per-item Edit times", async () => {
        const owner = track(await createLocalUser());
        const migration = readFileSync("supabase/migrations/20261214000000_pm_records.sql", "utf8");
        const move = migration.match(/do \$move\$[\s\S]*?end \$move\$;/)?.[0];
        expect(move).toBeDefined();
        const items = { a: { id: "a", updatedAt: T0 }, b: { id: "b" } };
        const document = { projects: items, tasks: items, meta: { initializedAt: T0 } };
        const sql = `
            begin;
            insert into public.pm_state (owner_id, data, updated_at)
            values ('${owner.userId}', '${JSON.stringify(document)}', '${LATER}');
            ${move}
            select updated_at = '${LATER}'::timestamptz from public.pm_state where owner_id = '${owner.userId}';
            update public.pm_state set data = '${JSON.stringify(document)}' where owner_id = '${owner.userId}';
            ${move}
            select data from public.pm_state where owner_id = '${owner.userId}';
            ${["pm_projects", "pm_tasks"].map(table => `
                select jsonb_agg(data order by id), bool_and(deleted_at is null and
                    updated_at = case id when 'a' then '${T0}'::timestamptz else '${LATER}'::timestamptz end)
                from public.${table} where owner_id = '${owner.userId}';
            `).join("")}
            select count(*) from pg_trigger t
            join pg_class c on c.oid = t.tgrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public'
              and c.relname in ('pm_projects', 'pm_tasks')
              and t.tgname like '%touch_updated_at%';
            rollback;
        `;
        const result = spawnSync("docker", ["exec", "-i", "supabase_db_worktime", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt"], { input: sql, encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
        const [preserved, state, projects, tasks, touchTriggers] = result.stdout.trim().split(/\r?\n/);
        expect(preserved).toBe("t");
        expect(JSON.parse(state)).toEqual({ meta: document.meta });
        for (const line of [projects, tasks]) {
            const [data, valid] = line.split("|");
            expect(JSON.parse(data)).toEqual(Object.values(items));
            expect(valid).toBe("t");
        }
        expect(touchTriggers).toBe("0");
    });

    it("scopes Project Manager writes to the caller even when a row names another owner", async () => {
        const owner = track(await createLocalUser());
        const other = track(await createLocalUser());
        const row = { owner_id: other.userId, id: "shared", data: { id: "shared" }, updated_at: T0 };
        await owner.client.rpc("apply_staged_sync", {
            ...nullArgs(), p_pm_project_upserts: [row], p_pm_task_upserts: [row],
        }).throwOnError();
        for (const table of ["pm_projects", "pm_tasks"]) {
            expect((await owner.client.from(table).select("owner_id,id").single().throwOnError()).data)
                .toEqual({ owner_id: owner.userId, id: row.id });
            expect((await other.client.from(table).select("*").throwOnError()).data).toEqual([]);
        }
    });

    it("judges Projects and Tasks independently and preserves Tasks when their Project is deleted", async () => {
        const owner = track(await createLocalUser());
        const push = async (changes: Record<string, unknown>) =>
            (await owner.client.rpc("apply_staged_sync", { ...nullArgs(), ...changes }).throwOnError()).data;
        const project = { id: "p", data: { name: "Original" }, updated_at: T0 };
        const task = { id: "t", data: { projectId: "p" }, updated_at: LATER };
        const accepted = { failed: [], rejected_older: [] };
        const rejected = { failed: [], rejected_older: [{ entity: "pm_task", id: "t" }] };
        expect(await push({ p_pm_project_upserts: [project], p_pm_task_upserts: [task] })).toEqual(accepted);
        expect(await push({
            p_pm_project_upserts: [{ ...project, updated_at: LATER, data: { name: "New" } }],
            p_pm_task_upserts: [{ ...task, updated_at: T0 }],
        })).toEqual(rejected);
        expect(await push({ p_pm_task_upserts: [{ ...task, data: { projectId: "other" } }] })).toEqual(rejected);
        expect(await push({ p_pm_task_upserts: [task] })).toEqual(accepted);
        expect(await push({ p_pm_task_tombstones: [{ id: "t", deleted_at: T0 }] })).toEqual(rejected);
        expect(await push({ p_pm_project_tombstones: [{ id: "p", deleted_at: LATER }] })).toEqual(accepted);
        const stored = await owner.client.from("pm_projects").select("data,deleted_at").single().throwOnError();
        expect(stored.data.data).toEqual({ name: "New" });
        expect(compareTimestamps(stored.data.deleted_at, LATER)).toBe(0);
        expect(pmDocument(await remote(owner).pull(owner.userId))).toMatchObject({ projects: {}, tasks: { t: task.data } });
    });

    it.each(["pm_project", "pm_task"])("remembers %s deletions across calls until a strictly newer edit", async (entity) => {
        const owner = track(await createLocalUser());
        const call = async (upserts: unknown[], tombstones: unknown[] = []) =>
            (await owner.client.rpc("apply_staged_sync", {
                ...nullArgs(), [`p_${entity}_upserts`]: upserts, [`p_${entity}_tombstones`]: tombstones,
            }).throwOnError()).data;
        const edit = (updated_at: string, id = "x") => ({ id, updated_at, data: { updatedAt: updated_at } });
        const accepted = { rejected_older: [], failed: [] };
        const rejected = (id = "x") => ({ rejected_older: [{ entity, id }], failed: [] });
        const between = "2026-01-15T00:00:00.000Z";
        const newer = "2026-02-01T00:01:00.000Z";
        const row = async (id: string) => (await owner.client.from(`${entity}s`).select("*").eq("id", id).single().throwOnError()).data;
        expect(await call([edit(T0)])).toEqual(accepted);
        expect(await call([edit(between)], [{ id: "x", deleted_at: LATER }, { id: "missing", deleted_at: LATER }])).toEqual(rejected());
        expect(await call([], [{ id: "x", deleted_at: T0 }])).toEqual(accepted);
        expect(await call([], [{ id: "x", deleted_at: LATER }])).toEqual(accepted);
        expect(await call([edit(between)])).toEqual(rejected());
        expect(await call([edit(LATER)])).toEqual(rejected());
        expect(await call([edit(LATER)], [{ id: "x", deleted_at: LATER }])).toEqual(rejected());
        expect(await call([edit(T0, "missing")])).toEqual(rejected("missing"));
        const missing = await row("missing");
        expect(missing.data).toEqual({});
        expect(compareTimestamps(missing.updated_at, LATER)).toBe(0);
        expect(missing.deleted_at).toBe(missing.updated_at);
        const deleted = await row("x");
        expect(deleted.data).toEqual(edit(T0).data);
        expect(compareTimestamps(deleted.deleted_at, LATER)).toBe(0);
        expect(compareTimestamps(deleted.updated_at, T0)).toBe(0);
        expect(await call([edit(newer)])).toEqual(accepted);
        const revived = await row("x");
        expect(revived).toMatchObject({ data: edit(newer).data, deleted_at: null });
        expect(compareTimestamps(revived.updated_at, newer)).toBe(0);
        expect(await call([edit("invalid")])).toEqual({ rejected_older: [], failed: [{ entity, id: "x", reason: "invalid_value" }] });
    });

    it("gates Project Manager meta by its own Edit time and accepts identical equal replays", async () => {
        const owner = track(await createLocalUser());
        const pushMeta = async (meta: Record<string, unknown>, updatedAt: string) =>
            (await owner.client.rpc("apply_staged_sync", {
                ...nullArgs(), p_pm_meta: meta, p_pm_meta_updated_at: updatedAt,
            }).throwOnError()).data;
        const stored = async () => (await owner.client.from("pm_state").select("data, updated_at").single().throwOnError()).data;
        const accepted = { rejected_older: [], failed: [] };
        const rejected = { rejected_older: [{ entity: "pm_state", id: owner.userId }], failed: [] };

        const meta = { initializedAt: T0 };
        expect(await pushMeta(meta, T0)).toEqual(accepted);
        let row = await stored();
        expect(row.data).toEqual({ meta });
        expect(compareTimestamps(row.updated_at, T0)).toBe(0);

        const newerMeta = { initializedAt: T0, theme: "dark" };
        expect(await pushMeta(newerMeta, LATER)).toEqual(accepted);
        row = await stored();
        expect(row.data).toEqual({ meta: newerMeta });
        expect(compareTimestamps(row.updated_at, LATER)).toBe(0);

        // Identical meta at an equal stamp is an accepted no-op and must not
        // let the touch trigger overwrite the stored Edit time.
        expect(await pushMeta(newerMeta, LATER)).toEqual(accepted);
        row = await stored();
        expect(row.data).toEqual({ meta: newerMeta });
        expect(compareTimestamps(row.updated_at, LATER)).toBe(0);

        const differentMeta = { initializedAt: T0, theme: "light" };
        expect(await pushMeta(differentMeta, LATER)).toEqual(rejected);
        row = await stored();
        expect(row.data).toEqual({ meta: newerMeta });
        expect(compareTimestamps(row.updated_at, LATER)).toBe(0);

        expect(await pushMeta(newerMeta, T0)).toEqual(rejected);
        row = await stored();
        expect(row.data).toEqual({ meta: newerMeta });
        expect(compareTimestamps(row.updated_at, LATER)).toBe(0);
    });

    it("accepts Project Manager meta without initializedAt as a valid stamped value", async () => {
        const owner = track(await createLocalUser());
        const pushMeta = async (meta: Record<string, unknown>, updatedAt: string) =>
            (await owner.client.rpc("apply_staged_sync", {
                ...nullArgs(), p_pm_meta: meta, p_pm_meta_updated_at: updatedAt,
            }).throwOnError()).data;
        const stored = async () => (await owner.client.from("pm_state").select("data, updated_at").single().throwOnError()).data;
        const accepted = { rejected_older: [], failed: [] };
        const rejected = { rejected_older: [{ entity: "pm_state", id: owner.userId }], failed: [] };

        const meta = { note: "no initializedAt" };
        expect(await pushMeta(meta, T0)).toEqual(accepted);
        let row = await stored();
        expect(row.data).toEqual({ meta });
        expect(compareTimestamps(row.updated_at, T0)).toBe(0);
        expect(await pushMeta(meta, T0)).toEqual(accepted);
        expect(await pushMeta({ note: "different" }, T0)).toEqual(rejected);
        const newer = { note: "newer" };
        expect(await pushMeta(newer, LATER)).toEqual(accepted);
        row = await stored();
        expect(row.data).toEqual({ meta: newer });
        expect(compareTimestamps(row.updated_at, LATER)).toBe(0);
        expect(await pushMeta(newer, T0)).toEqual(rejected);
    });

    it("accepts idempotent Project Manager replays and drains client pushes with zero Pending items", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        const project = {
            id: "p1", name: "Project", color: "#ffffff", workableStart: "09:00", workableEnd: "17:00",
            workableDays: [1, 2, 3, 4, 5] as Array<0 | 1 | 2 | 3 | 4 | 5 | 6>,
            isArchived: false, sortOrder: 0, createdAt: T0, updatedAt: T0,
        };
        const pmTask = (id: string, title: string, updatedAt: string) => ({
            id, title, projectId: "p1", status: "Next" as const, priority: "Medium" as const,
            timeSpentMinutes: 0, tags: [], links: [], checklist: [], relatedTo: [],
            sortOrder: 0, isArchived: false, createdAt: T0, updatedAt,
        });
        const task1 = pmTask("t1", "One", T0);
        const task2 = pmTask("t2", "Two", T0);
        const meta = { initializedAt: T0 };
        const seed = { projects: { [project.id]: project }, tasks: { [task1.id]: task1, [task2.id]: task2 }, meta };
        expect(await data.push(owner.userId, { ...emptyPlan(), ...pmRows(seed, T0) }))
            .toEqual({ rejectedOlder: [], failed: [] });

        const changedTask1 = pmTask("t1", "One changed", LATER);
        const changed = { ...seed, tasks: { ...seed.tasks, t1: changedTask1 } };
        expect(await data.push(owner.userId, { ...emptyPlan(), ...pmRows(changed, LATER) }))
            .toEqual({ rejectedOlder: [], failed: [] });
        expect(await data.push(owner.userId, { ...emptyPlan(), ...pmRows(changed, LATER) }))
            .toEqual({ rejectedOlder: [], failed: [] });

        const storedProject = await owner.client.from("pm_projects").select("data, updated_at").single().throwOnError();
        expect(storedProject.data.data).toEqual(project);
        expect(compareTimestamps(storedProject.data.updated_at, T0)).toBe(0);
        for (const [id, value, expectedAt] of [["t1", changedTask1, LATER], ["t2", task2, T0]] as const) {
            const row = await owner.client.from("pm_tasks").select("data, updated_at").eq("id", id).single().throwOnError();
            expect(row.data.data).toEqual(value);
            expect(compareTimestamps(row.data.updated_at, expectedAt)).toBe(0);
        }

        const values = new Map<string, string>();
        const store = new LocalStagingStore({
            getItem: key => values.get(key) ?? null,
            setItem: (key, value) => { values.set(key, value); },
            removeItem: key => { values.delete(key); },
        });
        let clock = new Date("2026-03-01T00:00:00.000Z");
        const client = new StagedDataAccess(
            owner.userId,
            store,
            new SyncCoordinator(owner.userId, store, remote(owner), { now: () => clock }),
            { now: () => clock },
        );
        await client.sync({ reason: "manual" });
        expect(client.pendingCount()).toBe(0);

        const loaded = await client.loadPMState();
        expect(loaded).not.toBeNull();
        const editedTask2 = pmTask("t2", "Two changed", "2026-02-15T00:00:00.000Z");
        await client.savePMState({ ...loaded!, tasks: { ...loaded!.tasks, t2: editedTask2 } });
        expect(client.pendingCount()).toBe(1);
        await client.sync({ reason: "manual" });
        expect(client.pendingCount()).toBe(0);

        clock = new Date("2026-03-02T00:00:00.000Z");
        const editedTask1 = pmTask("t1", "One edited again", "2026-02-20T00:00:00.000Z");
        await client.savePMState({ ...loaded!, tasks: { ...loaded!.tasks, t1: editedTask1, t2: editedTask2 } });
        expect(client.pendingCount()).toBe(1);
        await client.sync({ reason: "manual" });
        expect(client.pendingCount()).toBe(0);
        await client.sync({ reason: "manual" });
        expect(client.pendingCount()).toBe(0);

        const after = await data.pull(owner.userId);
        expect(after.pmTasks.t1.title).toBe("One edited again");
        expect(after.pmTasks.t2.title).toBe("Two changed");
        expect(after.pmProjects[project.id]).toEqual(project);
    });

    it("syncs a checklist reorder that keeps the Task Edit time and never reverts it on the next pull", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        const checklist = [
            { id: "c1", title: "First", done: false },
            { id: "c2", title: "Second", done: false },
            { id: "c3", title: "Third", done: false },
        ];
        const pmTask = {
            id: "t1", title: "Reorder", projectId: null, status: "Next" as const, priority: "Medium" as const,
            timeSpentMinutes: 0, tags: [], links: [], checklist, relatedTo: [],
            sortOrder: 0, isArchived: false, createdAt: T0, updatedAt: T0,
        };
        const seed = { projects: {}, tasks: { t1: pmTask }, meta: { initializedAt: T0 } };
        expect(await data.push(owner.userId, { ...emptyPlan(), ...pmRows(seed, T0) }))
            .toEqual({ rejectedOlder: [], failed: [] });

        const values = new Map<string, string>();
        const store = new LocalStagingStore({
            getItem: key => values.get(key) ?? null,
            setItem: (key, value) => { values.set(key, value); },
            removeItem: key => { values.delete(key); },
        });
        let clock = new Date("2026-03-01T00:00:00.000Z");
        const client = new StagedDataAccess(
            owner.userId,
            store,
            new SyncCoordinator(owner.userId, store, remote(owner), { now: () => clock }),
            { now: () => clock },
        );
        await client.sync({ reason: "manual" });
        expect(client.pendingCount()).toBe(0);

        // Like reorderChecklist: the Task changes but keeps its old updatedAt.
        const loaded = await client.loadPMState();
        const reordered = [checklist[2], checklist[0], checklist[1]];
        clock = new Date("2026-03-02T00:00:00.000Z");
        await client.savePMState({ ...loaded!, tasks: { ...loaded!.tasks, t1: { ...loaded!.tasks.t1, checklist: reordered } } });
        expect(client.pendingCount()).toBe(1);
        await client.sync({ reason: "manual" });
        expect(client.pendingCount()).toBe(0);
        clock = new Date("2026-03-03T00:00:00.000Z");
        await client.sync({ reason: "manual" });
        expect(client.pendingCount()).toBe(0);

        const row = await owner.client.from("pm_tasks").select("data, updated_at").eq("id", "t1").single().throwOnError();
        expect(row.data.data.checklist).toEqual(reordered);
        expect(compareTimestamps(row.data.updated_at, T0)).toBeGreaterThan(0);
        expect((await client.loadPMState())?.tasks.t1.checklist).toEqual(reordered);
        expect((await data.pull(owner.userId)).pmTasks.t1.checklist).toEqual(reordered);
    });

    it("accepts a migrated v13 Task edit whose item time trails the Last-synced time and keeps it after the next pull", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        const checklist = [{ id: "c1", title: "First", done: false }, { id: "c2", title: "Second", done: false }];
        const pmTask = {
            id: "t1", title: "Migrate", projectId: null, status: "Next" as const, priority: "Medium" as const,
            timeSpentMinutes: 0, tags: [], links: [], checklist, relatedTo: [],
            sortOrder: 0, isArchived: false, createdAt: T0, updatedAt: LATER,
        };
        const seed = { projects: {}, tasks: { t1: pmTask }, meta: { initializedAt: T0 } };
        expect(await data.push(owner.userId, { ...emptyPlan(), ...pmRows(seed, LATER) }))
            .toEqual({ rejectedOlder: [], failed: [] });

        const values = new Map<string, string>();
        const storage: StorageLike = {
            getItem: key => values.get(key) ?? null,
            setItem: (key, value) => { values.set(key, value); },
            removeItem: key => { values.delete(key); },
        };
        // The device clock is behind the account's Edit time.
        const clock = new Date("2026-01-10T00:00:00.000Z");
        const client = (store: LocalStagingStore) => new StagedDataAccess(owner.userId, store,
            new SyncCoordinator(owner.userId, store, remote(owner), { now: () => clock }), { now: () => clock });
        await client(new LocalStagingStore(storage)).sync({ reason: "manual" });

        // Rewrite the stored record as v13: a reordered checklist that kept the
        // item time, under a document time equal to the Last-synced one.
        const raw = JSON.parse(values.get(stagingKey(owner.userId))!);
        const synced = { projects: raw.lastSynced.pmProjects, tasks: raw.lastSynced.pmTasks, meta: raw.lastSynced.pmMeta };
        const reordered = [checklist[1], checklist[0]];
        values.set(stagingKey(owner.userId), JSON.stringify({
            ...raw, schemaVersion: 13, pmUpdatedAt: LATER,
            pmState: { ...synced, tasks: { t1: { ...synced.tasks.t1, checklist: reordered } } },
            lastSynced: { ...raw.lastSynced, pmState: { value: synced, updatedAt: LATER } },
        }));

        const migrated = client(new LocalStagingStore(storage));
        expect(migrated.pendingCount()).toBe(1);
        await migrated.sync({ reason: "manual" });
        expect(migrated.pendingCount()).toBe(0);
        const row = await owner.client.from("pm_tasks").select("data, updated_at").eq("id", "t1").single().throwOnError();
        expect(row.data.data.checklist).toEqual(reordered);
        expect(compareTimestamps(row.data.updated_at, LATER)).toBeGreaterThan(0);

        await migrated.sync({ reason: "manual" });
        expect(migrated.pendingCount()).toBe(0);
        expect((await migrated.loadPMState())?.tasks.t1.checklist).toEqual(reordered);
    });

    it("reports Project Manager meta without an Edit time as failed invalid_value", async () => {
        const owner = track(await createLocalUser());
        const response = await owner.client.rpc("apply_staged_sync", {
            ...nullArgs(), p_pm_meta: { initializedAt: T0 }, p_pm_meta_updated_at: null,
        }).throwOnError();
        expect(response.data).toEqual({
            rejected_older: [], failed: [{ entity: "pm_state", id: owner.userId, reason: "invalid_value" }],
        });
        const stored = await owner.client.from("pm_state").select("owner_id").throwOnError();
        expect(stored.data).toEqual([]);

        expect((await owner.client.rpc("apply_staged_sync", {
            ...nullArgs(), p_pm_meta: { initializedAt: T0 }, p_pm_meta_updated_at: T0,
        }).throwOnError()).data).toEqual({ rejected_older: [], failed: [] });
        const conflicting = await owner.client.rpc("apply_staged_sync", {
            ...nullArgs(), p_pm_meta: { initializedAt: LATER }, p_pm_meta_updated_at: null,
        }).throwOnError();
        expect(conflicting.data).toEqual({
            rejected_older: [], failed: [{ entity: "pm_state", id: owner.userId, reason: "invalid_value" }],
        });
        const row = await owner.client.from("pm_state").select("data, updated_at").single().throwOnError();
        expect(row.data.data).toEqual({ meta: { initializedAt: T0 } });
        expect(compareTimestamps(row.data.updated_at, T0)).toBe(0);
    });

    it("returns empty outcome lists from the raw RPC when every record is accepted", async () => {
        const owner = track(await createLocalUser());
        const id = uuid();
        const response = await owner.client.rpc("apply_staged_sync", {
            ...nullArgs(),
            p_task_upserts: [{ ...task(id, "Accepted"), updated_at: T0 }],
        });
        expect(response.error).toBeNull();
        expect(response.data).toEqual({ rejected_older: [], failed: [] });
    });

    it("stores the valid rows of other types and lists only the constraint-violating row as failed", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        const taskId = uuid(); const habitId = uuid(); const todoId = uuid(); const logId = uuid();
        const tracker = createGoalTracker({ name: "Work", cadence: TRACKER_CADENCE, cadenceAnchorAt: "2026-01-04" }, new Date(T0), uuid());
        // A blank title violates goals_title_check.
        const blankGoal = { ...createGoal({ trackerId: tracker.id, title: "Ship" }, new Date(T0), uuid()), title: "   " };
        const pm = { projects: {}, tasks: {}, meta: { initializedAt: T0 } };

        const outcome = await data.push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [{ value: task(taskId, "Valid task"), updatedAt: T0 }],
            logUpserts: [{ ...log(logId), task_id: taskId }],
            habitUpserts: [{ value: habit(habitId, "Valid habit"), updatedAt: T0 }],
            todoUpserts: [{ value: todo(todoId, "Valid todo"), updatedAt: T0 }],
            goalTrackerUpserts: [{ value: tracker, updatedAt: T0 }],
            goalUpserts: [{ value: blankGoal, updatedAt: T0 }],
            settings: { value: { ...DEFAULT_SETTINGS }, updatedAt: T0 },
            ...pmRows(pm, T0),
        });

        expect(outcome).toEqual({
            rejectedOlder: [],
            failed: [{ entity: "goalUpserts", id: blankGoal.id, reason: "check_violation" }],
        });
        const pulled = await data.pull(owner.userId);
        expect(pulled.tasks[taskId].value.name).toBe("Valid task");
        expect(pulled.logs[logId]).toBeDefined();
        expect(pulled.habits[habitId].value.name).toBe("Valid habit");
        expect(pulled.todos[todoId].value.title).toBe("Valid todo");
        expect(pulled.goalTrackers[tracker.id]).toBeDefined();
        expect(pulled.goals[blankGoal.id]).toBeUndefined();
        expect(pulled.settings.value).toMatchObject({ work_minutes: 25 });
        expect(pmDocument(pulled)).toEqual(pm);
    });

    it("maps a bad cast to invalid_value and a missing parent to foreign_key_violation", async () => {
        const owner = track(await createLocalUser());
        const good = uuid();
        const response = await owner.client.rpc("apply_staged_sync", {
            ...nullArgs(),
            p_task_upserts: [{ ...task(good, "Good"), updated_at: T0 }, { ...task("not-a-uuid", "Bad"), updated_at: T0 }],
            p_goal_upserts: [{ id: uuid(), tracker_id: uuid(), title: "Orphan", notes: "", project_link_mode: "inherit", project_id: null, metric: null, lifecycle: "active", achieved_at: null, dropped_at: null, sort_order: 0, created_at: T0, updated_at: T0 }],
        });
        expect(response.error).toBeNull();
        expect(response.data.rejected_older).toEqual([]);
        expect(response.data.failed).toEqual([
            { entity: "tasks", id: "not-a-uuid", reason: "invalid_value" },
            { entity: "goals", id: expect.any(String), reason: "foreign_key_violation" },
        ]);
        expect((await owner.client.from("tasks").select("id")).data).toEqual([{ id: good }]);
    });

    it("lists an upsert older than the stored row as rejected_older and leaves the stored row unchanged", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        const taskId = uuid(); const habitId = uuid();
        await data.push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [{ value: task(taskId, "Newer"), updatedAt: LATER }],
            habitUpserts: [{ value: habit(habitId, "Newer habit", LATER), updatedAt: LATER }],
            settings: { value: { ...DEFAULT_SETTINGS, work_minutes: 30 }, updatedAt: LATER },
        });

        const outcome = await data.push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [{ value: task(taskId, "Older"), updatedAt: T0 }],
            habitUpserts: [{ value: habit(habitId, "Equal stamp habit", LATER), updatedAt: LATER }],
            settings: { value: { ...DEFAULT_SETTINGS }, updatedAt: T0 },
        });

        expect(outcome).toEqual({
            rejectedOlder: [
                { entity: "taskUpserts", id: taskId },
                { entity: "settings", id: owner.userId },
                { entity: "habitUpserts", id: habitId },
            ],
            failed: [],
        });
        const pulled = await data.pull(owner.userId);
        expect(pulled.tasks[taskId].value.name).toBe("Newer");
        expect(Date.parse(pulled.tasks[taskId].updatedAt)).toBe(Date.parse(LATER));
        expect(pulled.habits[habitId].value.name).toBe("Newer habit");
        expect(pulled.settings.value).toMatchObject({ work_minutes: 30 });
    });

    it("lists a tombstone older than the stored row as rejected_older and accepts one whose row is already gone", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        const kept = uuid(); const gone = uuid(); const todoId = uuid();
        await data.push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [{ value: task(kept, "Edited later"), updatedAt: LATER }],
            todoUpserts: [{ value: todo(todoId, "Edited later", LATER), updatedAt: LATER }],
        });

        const outcome = await data.push(owner.userId, {
            ...emptyPlan(),
            taskTombstones: [{ id: kept, deletedAt: T0 }, { id: gone, deletedAt: T0 }],
            todoTombstones: [{ id: todoId, deletedAt: T0 }],
        });

        expect(outcome).toEqual({
            rejectedOlder: [{ entity: "taskTombstones", id: kept }, { entity: "todoTombstones", id: todoId }],
            failed: [],
        });
        const pulled = await data.pull(owner.userId);
        expect(pulled.tasks[kept].value.name).toBe("Edited later");
        expect(pulled.todos[todoId]).toBeDefined();
    });

    it("fails a whole full-wipe batch with a bad row and changes nothing", async () => {
        const owner = track(await createLocalUser());
        const data = remote(owner);
        const taskId = uuid(); const habitId = uuid();
        await data.push(owner.userId, {
            ...emptyPlan(),
            taskUpserts: [{ value: task(taskId, "Survives"), updatedAt: T0 }],
            settings: { value: { ...DEFAULT_SETTINGS, work_minutes: 40 }, updatedAt: T0 },
            timerState: { value: { active_task: taskId, current_cycle_pomodoros: 1, timer: null }, updatedAt: T0, newGeneration: false },
        });
        const before = await data.pull(owner.userId);
        const tracker = createGoalTracker({ name: "Work", cadence: TRACKER_CADENCE, cadenceAnchorAt: "2026-01-04" }, new Date(T0), uuid());
        const blankGoal = { ...createGoal({ trackerId: tracker.id, title: "Ship" }, new Date(T0), uuid()), title: "" };

        await expect(data.push(owner.userId, {
            ...emptyPlan(),
            fullWipe: true,
            settings: { value: { ...DEFAULT_SETTINGS }, updatedAt: LATER },
            timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: LATER, newGeneration: true },
            habitUpserts: [{ value: habit(habitId, "Rides the wipe"), updatedAt: LATER }],
            goalTrackerUpserts: [{ value: tracker, updatedAt: LATER }],
            goalUpserts: [{ value: blankGoal, updatedAt: LATER }],
        })).rejects.toThrow(/goals_title_check/);

        const after = await data.pull(owner.userId);
        expect(after.tasks).toEqual(before.tasks);
        expect(after.settings).toEqual(before.settings);
        expect(after.timerState).toEqual(before.timerState);
        expect(after.habits).toEqual({});
        expect(after.goalTrackers).toEqual({});
    });

    it("still fails the whole call without a session owner", async () => {
        const owner = track(await createLocalUser());
        const taskId = uuid();
        // The service role is allowed to execute the RPC but has no auth.uid().
        const response = await owner.admin.rpc("apply_staged_sync", {
            ...nullArgs(),
            p_task_upserts: [{ ...task(taskId, "Ownerless"), updated_at: T0 }],
        });
        expect(response.error?.message).toMatch(/AUTH_OWNER_REQUIRED/);
        expect((await owner.admin.from("tasks").select("id").eq("id", taskId)).data).toEqual([]);

        // The transport refuses before calling the RPC when signed out.
        await owner.client.auth.signOut();
        await expect(remote(owner).push(owner.userId, {
            ...emptyPlan(), taskUpserts: [{ value: task(taskId, "Ownerless"), updatedAt: T0 }],
        })).rejects.toMatchObject({ name: "DataAccessAuthError" });
        expect((await owner.admin.from("tasks").select("id").eq("id", taskId)).data).toEqual([]);
    });

    it("keeps the remaining whole-upload checks fatal", async () => {
        const owner = track(await createLocalUser());
        const taskId = uuid();
        const withTask = { ...nullArgs(), p_task_upserts: [{ ...task(taskId, "Rolled back"), updated_at: T0 }] };
        const wipe = await owner.client.rpc("apply_staged_sync", { ...withTask, p_full_wipe: true, p_timer_data: { active_task: null, current_cycle_pomodoros: 0, timer: null } });
        expect(wipe.error?.message).toMatch(/WIPE_REQUIRES_DEFAULT_SINGLETONS/);
        const archive = await owner.client.rpc("apply_staged_sync", { ...withTask, p_goal_tombstones: [{ id: uuid(), deleted_at: T0 }] });
        expect(archive.error?.message).toMatch(/GOALS_ARCHIVE_ONLY/);
        const legacy = await owner.client.rpc("apply_staged_sync", { ...withTask, p_goal_upserts: [{ id: uuid(), title: "Old client" }] });
        expect(legacy.error?.message).toMatch(/GOAL_PROJECT_LINK_MODE_REQUIRED/);
        expect((await owner.client.from("tasks").select("id")).data).toEqual([]);
    });

    it("advances the account last-change marker once per call that accepted a change, never for a rejected-only call, and per owner", async () => {
        const owner = track(await createLocalUser());
        const other = track(await createLocalUser());
        const data = remote(owner);
        const accepted = { rejected_older: [], failed: [] };
        const rpc = async (args: Record<string, unknown>) =>
            (await owner.client.rpc("apply_staged_sync", { ...nullArgs(), ...args }).throwOnError()).data;
        const marker = async () => data.fetchAccountLastChangedAt(owner.userId);
        const expectAdvanced = async (before: string | null): Promise<string> => {
            const after = await marker();
            expect(after).not.toBeNull();
            if (before !== null) expect(compareTimestamps(after!, before)).toBeGreaterThan(0);
            return after!;
        };
        const taskId = uuid();

        expect(await marker()).toBeNull();

        // An accepted upsert.
        expect(await rpc({ p_task_upserts: [{ ...task(taskId, "Accepted"), updated_at: LATER }] })).toEqual(accepted);
        const afterUpsert = await expectAdvanced(null);

        // A call whose rows are all rejected_older leaves the marker untouched.
        expect(await rpc({
            p_task_upserts: [{ ...task(taskId, "Older"), updated_at: T0 }],
            p_task_tombstones: [{ id: taskId, deleted_at: T0 }],
        })).toEqual({
            rejected_older: [{ entity: "tasks", id: taskId }, { entity: "tasks", id: taskId }],
            failed: [],
        });
        expect(compareTimestamps((await marker())!, afterUpsert)).toBe(0);

        // An accepted tombstone.
        expect(await rpc({ p_task_tombstones: [{ id: taskId, deleted_at: "2026-03-01T00:00:00.000Z" }] })).toEqual(accepted);
        const afterTombstone = await expectAdvanced(afterUpsert);

        // An accepted pm_meta write.
        expect(await rpc({ p_pm_meta: { initializedAt: T0 }, p_pm_meta_updated_at: LATER })).toEqual(accepted);
        const afterMeta = await expectAdvanced(afterTombstone);

        // A full wipe.
        const defaults = defaultAppState();
        await data.push(owner.userId, {
            ...emptyPlan(),
            fullWipe: true,
            settings: { value: { ...defaults.settings }, updatedAt: LATER },
            timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: LATER, newGeneration: true },
        });
        const afterWipe = await expectAdvanced(afterMeta);

        // Owners have separate rows; the marker is readable only by its owner
        // and never writable by a client.
        expect(await remote(other).fetchAccountLastChangedAt(other.userId)).toBeNull();
        expect((await other.client.from("sync_account_state").select("owner_id").throwOnError()).data).toEqual([]);
        await remote(other).push(other.userId, { ...emptyPlan(), taskUpserts: [{ value: task(uuid(), "Other owner"), updatedAt: LATER }] });
        expect(await remote(other).fetchAccountLastChangedAt(other.userId)).not.toBeNull();
        expect(compareTimestamps((await marker())!, afterWipe)).toBe(0);
        const write = await owner.client.from("sync_account_state").update({ last_changed_at: T0 }).eq("owner_id", owner.userId).select();
        expect(write.error?.code).toBe("42501");
        expect(compareTimestamps((await marker())!, afterWipe)).toBe(0);
    });
});


describe("goals local-first sync", () => {
    it("converges two offline check-in ids onto the server row with no pending ghosts", async () => {
        const owner = track(await createLocalUser());
        const id = (suffix: string) => `00000000-0000-4000-8000-3000000000${suffix}`;
        const tracker = createGoalTracker({ name: "Work", cadence: { kind: "every-n-weeks", weekday: 0, intervalWeeks: 2 }, cadenceAnchorAt: "2026-01-04" }, new Date(T0), id("31"));
        const goal = createGoal({ trackerId: tracker.id, title: "Ship" }, new Date(T0), id("32"));
        const first = createGoalCheckIn({ goalId: goal.id, periodStart: "2026-01-04", did: "Server content" }, new Date(T0), id("33"));
        const second = { ...first, id: id("34"), did: "Offline content" };
        const storage = () => { const map = new Map<string, string>(); return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); }, removeItem: (key: string) => { map.delete(key); } }; };
        const storeA = new LocalStagingStore(storage()); const storeB = new LocalStagingStore(storage());
        const coordinatorA = new SyncCoordinator(owner.userId, storeA, remote(owner)); const coordinatorB = new SyncCoordinator(owner.userId, storeB, remote(owner));
        const a = new StagedDataAccess(owner.userId, storeA, coordinatorA, { now: () => new Date(T0) });
        const b = new StagedDataAccess(owner.userId, storeB, coordinatorB, { now: () => new Date(LATER) });
        await seedCollections(a, { goalTrackers: [tracker], goals: [goal], goalCheckIns: [first] }); await seedCollections(b, { goalTrackers: [tracker], goals: [goal], goalCheckIns: [second] });
        await a.sync({ reason: "manual" }); await b.sync({ reason: "manual" }); await a.sync({ reason: "manual" });
        for (const data of [a, b]) {
            expect(data.pendingCount()).toBe(0);
            const loaded = await data.loadGoals(); expect(loaded.checkIns).toHaveLength(1);
            expect(loaded.checkIns[0]).toMatchObject({ id: first.id, did: "Server content" });
        }
        expect(storeB.read(owner.userId).goalCheckInUpdatedAt).toEqual({});
        expect(storeB.read(owner.userId).goalCheckInTombstones).toEqual({});
        await a.resetAppState(); await a.sync({ reason: "manual" });
        const preserved = await remote(owner).pull(owner.userId);
        expect(preserved.goalTrackers[tracker.id].value.name).toBe("Work");
        expect(preserved.goals[goal.id].value.title).toBe("Ship");
        expect(preserved.goalCheckIns[first.id].value.did).toBe("Server content");
    });
});

describe("goal Cadence change sync (F-006)", () => {
    const id = (suffix: string) => `00000000-0000-4000-8000-3000000001${suffix}`;
    const storage = (): StorageLike => { const map = new Map<string, string>(); return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value); }, removeItem: (key) => { map.delete(key); } }; };
    const monthly = { kind: "monthly-weekday" as const, weekday: 0 as const };

    async function twoSurfaces() {
        const owner = track(await createLocalUser());
        const tracker = { ...createGoalTracker({ name: "Work", cadence: { kind: "every-n-weeks", weekday: 0, intervalWeeks: 1 }, cadenceAnchorAt: "2026-01-04" }, new Date(T0), id("01")), lastBuiltPeriodStart: "2026-01-11" as const };
        const goal = createGoal({ trackerId: tracker.id, title: "Ship" }, new Date(T0), id("02"));
        const a = createGoalCheckIn({ goalId: goal.id, periodStart: "2026-01-04", did: "first" }, new Date(T0), id("03"));
        const b = createGoalCheckIn({ goalId: goal.id, periodStart: "2026-01-11", did: "second" }, new Date(T0), id("04"));
        const storeA = new LocalStagingStore(storage()); const storeB = new LocalStagingStore(storage());
        const surfaceA = new StagedDataAccess(owner.userId, storeA, new SyncCoordinator(owner.userId, storeA, remote(owner)), { now: () => new Date(LATER) });
        const surfaceB = new StagedDataAccess(owner.userId, storeB, new SyncCoordinator(owner.userId, storeB, remote(owner)), { now: () => new Date(LATER) });
        await surfaceA.sync({ reason: "manual" });
        await seedCollections(surfaceA, { goalTrackers: [tracker], goals: [goal], goalCheckIns: [a, b] });
        await surfaceA.sync({ reason: "manual" });
        await surfaceB.sync({ reason: "manual" });
        return { owner, tracker, goal, a, b, storeA, surfaceA, surfaceB };
    }

    it("round-trips the migrated period_start values and the Built period reset", async () => {
        const { owner, tracker, a, b, storeA, surfaceA, surfaceB } = await twoSurfaces();
        const merged = { ...a, did: "first\n\nsecond" };
        await surfaceA.applyGoalCadenceEdit({ trackerId: tracker.id, cadence: monthly, cadenceAnchorAt: "2026-01-04", checkInUpserts: [merged], checkInDeletes: [b.id] });
        await surfaceA.sync({ reason: "manual" });
        expect(surfaceA.pendingCount()).toBe(0);
        expect(storeA.read(owner.userId).goalCadenceEdits).toEqual({});

        const pulled = await remote(owner).pull(owner.userId);
        expect(pulled.goalTrackers[tracker.id].value).toMatchObject({ cadence: monthly, cadenceAnchorAt: "2026-01-04", lastBuiltPeriodStart: null });
        expect(Object.values(pulled.goalCheckIns).map(row => [row.value.id, row.value.periodStart, row.value.did])).toEqual([[a.id, "2026-01-04", "first\n\nsecond"]]);

        await surfaceB.sync({ reason: "manual" });
        const onB = await surfaceB.loadGoals();
        expect(onB.trackers[0]).toMatchObject({ cadence: monthly, lastBuiltPeriodStart: null });
        expect(onB.checkIns.map(row => row.id)).toEqual([a.id]);
        // An ordinary tracker edit on the other Surface keeps the reset.
        await surfaceB.applyGoalChanges({ trackers: { patch: [{ id: tracker.id, fields: { name: "Renamed" }, base: { ...onB.trackers[0], name: "Renamed" } }] } });
        await surfaceB.sync({ reason: "manual" });
        expect((await remote(owner).pull(owner.userId)).goalTrackers[tracker.id].value).toMatchObject({ name: "Renamed", cadence: monthly, lastBuiltPeriodStart: null });
    });

    it("holds the whole change for review when another Surface changed a Check-in, and accepts unrelated records", async () => {
        const { owner, tracker, a, b, surfaceA, surfaceB } = await twoSurfaces();
        await surfaceA.applyGoalCadenceEdit({ trackerId: tracker.id, cadence: monthly, cadenceAnchorAt: "2026-01-04", checkInUpserts: [{ ...a, did: "merged" }], checkInDeletes: [b.id] });
        const onB = await surfaceB.loadGoals();
        const bOnB = onB.checkIns.find(row => row.id === b.id)!;
        await surfaceB.applyGoalChanges({ checkIns: { patch: [{ id: b.id, fields: { did: "edited on B" }, base: { ...bOnB, did: "edited on B" } }] } });
        await surfaceB.sync({ reason: "manual" });

        await surfaceA.applyHabitChanges({ habits: { create: [{ id: id("05"), name: "Walk", description: "", color: "#fff", frequency: "daily", position: 0, isArchived: false, createdAt: T0, updatedAt: T0 }] } });
        await surfaceA.sync({ reason: "manual" });

        const pulled = await remote(owner).pull(owner.userId);
        expect(pulled.goalTrackers[tracker.id].value).toMatchObject({ cadence: tracker.cadence, lastBuiltPeriodStart: "2026-01-11" });
        expect(pulled.goalCheckIns[a.id].value.did).toBe("first");
        expect(pulled.goalCheckIns[b.id].value.did).toBe("edited on B");
        expect(pulled.habits[id("05")]).toBeDefined();
        expect(await surfaceA.loadGoalCadenceReviews()).toEqual([expect.objectContaining({ trackerId: tracker.id, reason: "changed-elsewhere" })]);
        expect(surfaceA.pendingCount()).toBe(0);
    });
});
