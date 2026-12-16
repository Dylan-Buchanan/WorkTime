import { pmDocument } from "../src/lib/data/sync/pmRecords";
import { createGoalTracker, createGoal, createGoalCheckIn } from "../src/lib/goals/factories";
import { composeEnergyEntry } from "../src/lib/energy";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { SupabaseDataAccess } from "../src/lib/data/SupabaseDataAccess";
import { defaultAppState } from "../src/lib/engine";
import { buildPetSchedule, createPetScheduleItem } from "../src/lib/pets";
import type { PushPlan } from "../src/lib/data/sync/types";
import { createLocalUser, localSupabaseConfig, type LocalUser } from "../tests/supabase/localSupabase";

// The tasks/pomodoro_logs primary keys are the global `id`, so these fixed ids
// must not overlap with other integration files (which use 2xxx/3xxx bases).
const TASK_ID = "00000000-0000-4000-8000-100000000001";
const LOG_ID = "00000000-0000-4000-8000-100000000002";
const HABIT_ID = "00000000-0000-4000-8000-100000000003";
const COMPLETION_ID = "00000000-0000-4000-8000-100000000004";
const TODO_ID = "00000000-0000-4000-8000-100000000006";
const PET_PROFILE_ID = "00000000-0000-4000-8000-100000000010";
const PET_ACTIVITY_ID = "00000000-0000-4000-8000-100000000011";
const PET_VALID_DIRECT_ACTIVITY_ID = "00000000-0000-4000-8000-100000000018";
const PET_BAD_ACTIVITY_IDS = [
    "00000000-0000-4000-8000-100000000019",
    "00000000-0000-4000-8000-100000000020",
    "00000000-0000-4000-8000-100000000021",
];
const PET_SCHEDULE_ID = "00000000-0000-4000-8000-100000000012";
const PET_NAP_ID = "00000000-0000-4000-8000-100000000013";
const PET_WEIGHT_ID = "00000000-0000-4000-8000-100000000014";
const PET_SKILL_ID = "00000000-0000-4000-8000-100000000015";
const PET_FIXATION_ID = "00000000-0000-4000-8000-100000000016";
const PET_EVENT_ID = "00000000-0000-4000-8000-100000000017";
const FOREIGN_OWNER = "ffffffff-ffff-4000-8000-ffffffffffff";
const EARLIER = "2025-12-01T00:00:00.000Z";
const T0 = "2026-01-01T00:00:00.000Z";
const LATER = "2026-02-01T00:00:00.000Z";

const PM_STATE = { projects: {}, tasks: {}, meta: { initializedAt: T0 } };

let user: LocalUser | null = null;
afterEach(async () => { await user?.cleanup(); user = null; });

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

function habit(id: string, name: string, updatedAt = T0) {
    return { id, name, description: "A habit", color: "#ff0000", frequency: "weekly" as const, position: 2, isArchived: false, createdAt: T0, updatedAt };
}

function completion(id: string, habitId: string, bucket = "2026-01-02") {
    return { id, habitId, bucket, createdAt: T0, updatedAt: T0 };
}

function todo(id = TODO_ID) {
    return { id, title: "Pushed to-do", rule: { type: "weekly" as const, weekdays: [1, 3] },
        dueDate: "2026-01-07" as const, estimate: 1, currentTaskId: null, position: 1, isArchived: false, createdAt: T0, updatedAt: T0 };
}

// PostgREST serializes timestamptz columns with an offset (+00:00) rather than
// the "Z" the client authored, so compare timestamps by instant.
const epoch = (value: string | null): number | null => (value === null ? null : new Date(value).getTime());

describe("SupabaseDataAccess transport", () => {
    it("keeps one energy row per owner/window and accepts only newer RPC writes", async () => {
        user = await createLocalUser();
        const remote = new SupabaseDataAccess(user.client);
        const row = composeEnergyEntry({ workWindowId: T0, prefill: { energy: 4, clarity: 3 }, explicit: {}, now: T0 });
        const newer = { ...row, energy: 2, energy_carried: false, caffeine: true, updated_at: LATER };
        const push = (value: typeof row) => remote.push(user!.userId, {
            ...emptyPlan(), energyUpserts: [{ value, updatedAt: value.updated_at }],
        });
        await push(row);
        await push(newer);
        await push(newer); // Replay and an older insert must preserve the newer answer.
        await push(row);
        const rows = await user.client.from("energy_sessions").select("*").eq("work_window_id", T0);
        expect(rows.error).toBeNull();
        expect(rows.data).toHaveLength(1);
        expect(rows.data![0]).toMatchObject({ owner_id: user.userId, work_window_id: T0, energy: 2,
            clarity: 3, caffeine: true, energy_carried: false, clarity_carried: true });
        expect(epoch(rows.data![0].updated_at)).toBe(epoch(LATER));
        const pulled = (await remote.pull(user.userId)).energyEntries;
        expect(Object.keys(pulled)).toEqual([T0]);
        expect(pulled[T0].value).toMatchObject({ work_window_id: T0, energy: 2, caffeine: true });
        expect(epoch(pulled[T0].updatedAt)).toBe(epoch(LATER));
    });

    it("enforces energy RLS for cross-owner select, insert and update", async () => {
        user = await createLocalUser();
        const other = await createLocalUser();
        try {
            const row = composeEnergyEntry({ workWindowId: T0, prefill: { energy: null, clarity: null }, explicit: { energy: 4 }, now: T0 });
            await new SupabaseDataAccess(user.client).push(user.userId, {
                ...emptyPlan(), energyUpserts: [{ value: row, updatedAt: T0 }],
            });
            const selected = await other.client.from("energy_sessions").select("*").eq("owner_id", user.userId);
            expect(selected.error).toBeNull();
            expect(selected.data).toEqual([]);
            const inserted = await other.client.from("energy_sessions").insert({ ...row, owner_id: user.userId, work_window_id: LATER });
            expect(inserted.error).toMatchObject({ code: "42501" });
            const updated = await other.client.from("energy_sessions").update({ energy: 1 }).eq("owner_id", user.userId).select();
            expect(updated.error).toBeNull();
            expect(updated.data).toEqual([]);
            // The update policy's WITH CHECK also prevents transferring an owned row.
            const ownInsert = await other.client.from("energy_sessions").insert(row);
            expect(ownInsert.error).toBeNull();
            const reassigned = await other.client.from("energy_sessions").update({ owner_id: user.userId }).eq("work_window_id", T0);
            expect(reassigned.error).toMatchObject({ code: "42501" });
            const original = await user.client.from("energy_sessions").select("energy").eq("work_window_id", T0).single();
            expect(original.error).toBeNull();
            expect(original.data!.energy).toBe(4);
        } finally { await other.cleanup(); }
    });

    it("requires an authenticated session before pulling", async () => {
        const config = localSupabaseConfig();
        const anon = createClient(config.url, config.anonKey, { auth: { persistSession: false } });
        await expect(new SupabaseDataAccess(anon).pull(FOREIGN_OWNER)).rejects.toMatchObject({
            name: "DataAccessAuthError",
            code: "DATA_ACCESS_NO_SESSION",
        });
    });

    it("pages live Projects and Tasks and reads metadata separately", async () => {
        user = await createLocalUser();
        const { meta } = PM_STATE;
        await user.client.from("pm_state").insert({ data: { meta }, updated_at: T0 }).throwOnError();
        for (const table of ["pm_projects", "pm_tasks"]) {
            const rows = Array.from({ length: 502 }, (_, index) => ({
                id: String(index), data: { id: String(index), table }, updated_at: LATER,
                deleted_at: index === 0 ? LATER : null,
            }));
            await user.client.from(table).insert(rows).throwOnError();
        }
        const snapshot = await new SupabaseDataAccess(user.client).pull(user.userId);
        expect(epoch(snapshot.pmMetaUpdatedAt)).toBe(epoch(T0));
        expect(snapshot.pmMeta).toEqual(meta);
        for (const key of ["projects", "tasks"] as const) {
            const items = key === "projects" ? snapshot.pmProjects : snapshot.pmTasks;
            const deleted = key === "projects" ? snapshot.pmProjectTombstones : snapshot.pmTaskTombstones;
            expect(epoch(deleted["0"].deletedAt)).toBe(epoch(LATER));
            expect(Object.keys(items)).toHaveLength(501);
            expect(items["0"]).toBeUndefined();
            expect(items["99"]).toEqual({ id: "99", table: `pm_${key}` });
        }
    });

    it("reports a failed Project Manager Task by id while saving its Project and metadata", async () => {
        user = await createLocalUser();
        const remote = new SupabaseDataAccess(user.client);
        const project = { id: "p", updatedAt: T0 };
        const value = { projects: { p: project }, tasks: { t: { id: "t", updatedAt: "bad" } }, meta: PM_STATE.meta };
        const result = await remote.push(user.userId, { ...emptyPlan(), ...pmRows(value, LATER) });
        expect(result).toEqual({ rejectedOlder: [], failed: [{ entity: "pmTaskUpserts", id: "t", reason: "invalid_value" }] });
        expect(pmDocument(await remote.pull(user.userId))).toEqual({ ...value, tasks: {} });
        expect((await user.client.from("pm_state").select("data").single()).data?.data).toEqual({ meta: PM_STATE.meta });
    });

    it("accepts an idempotent Project Manager item replay and stamps meta with its Edit time", async () => {
        user = await createLocalUser();
        const remote = new SupabaseDataAccess(user.client);
        const project = { id: "p", updatedAt: T0 };
        const task = { id: "t", updatedAt: T0 };
        const value = { projects: { p: project }, tasks: { t: task }, meta: PM_STATE.meta };
        expect(await remote.push(user.userId, { ...emptyPlan(), ...pmRows(value, T0) }))
            .toEqual({ rejectedOlder: [], failed: [] });

        const changed = { ...value, tasks: { t: { id: "t", updatedAt: LATER } } };
        expect(await remote.push(user.userId, { ...emptyPlan(), ...pmRows(changed, LATER) }))
            .toEqual({ rejectedOlder: [], failed: [] });
        expect(await remote.push(user.userId, { ...emptyPlan(), ...pmRows(changed, LATER) }))
            .toEqual({ rejectedOlder: [], failed: [] });

        const stateRow = await user.client.from("pm_state").select("data, updated_at").single().throwOnError();
        expect(stateRow.data.data).toEqual({ meta: PM_STATE.meta });
        expect(epoch(stateRow.data.updated_at)).toBe(epoch(LATER));
        const staleMeta = await remote.push(user.userId, { ...emptyPlan(), ...pmRows(changed, T0) });
        expect(staleMeta).toEqual({ rejectedOlder: [{ entity: "pmMeta", id: user.userId }], failed: [] });
    });

    it("sends a checklist reorder at the planned Edit time and leaves other Tasks untouched", async () => {
        user = await createLocalUser();
        const remote = new SupabaseDataAccess(user.client);
        const tasks = {
            reordered: { id: "reordered", checklist: ["a", "b"], updatedAt: T0 },
            identical: { id: "identical", title: "Same", updatedAt: T0 },
            newer: { id: "newer", title: "Server", updatedAt: "2026-04-01T00:00:00.000Z" },
        };
        expect(await remote.push(user.userId, { ...emptyPlan(), ...pmRows({ projects: {}, tasks, meta: PM_STATE.meta }, LATER) }))
            .toEqual({ rejectedOlder: [], failed: [] });
        await remote.pull(user.userId);

        const DOC = "2026-03-01T00:00:00.000Z";
        const local = {
            reordered: { id: "reordered", checklist: ["b", "a"], updatedAt: T0 },
            identical: { updatedAt: T0, title: "Same", id: "identical" },
            newer: { id: "newer", title: "Stale local", updatedAt: T0 },
        };
        expect(await remote.push(user.userId, { ...emptyPlan(), pmTaskUpserts: [{ value: local.reordered, updatedAt: DOC }] as unknown as PushPlan["pmTaskUpserts"] }))
            .toEqual({ rejectedOlder: [], failed: [] });
        const rows = (await user.client.from("pm_tasks").select("id, data, updated_at").order("id").throwOnError()).data!;
        const byId = Object.fromEntries(rows.map(row => [row.id, row]));
        expect(byId.reordered.data).toEqual(local.reordered);
        expect(epoch(byId.reordered.updated_at)).toBe(epoch(DOC));
        expect(epoch(byId.identical.updated_at)).toBe(epoch(T0));
        // The plan omitted the older local value.
        expect(byId.newer.data).toEqual(tasks.newer);
    });

    it("returns an empty versioned snapshot for a fresh owner", async () => {
        user = await createLocalUser();
        const snapshot = await new SupabaseDataAccess(user.client).pull(user.userId);
        expect(snapshot.tasks).toEqual({});
        expect(snapshot.logs).toEqual({});
        expect(snapshot.habits).toEqual({});
        expect(snapshot.habitCompletions).toEqual({});
        expect(snapshot.todos).toEqual({});
        expect(snapshot.settings).toEqual({ value: null, updatedAt: null });
        expect(snapshot.timerState).toEqual({ value: null, updatedAt: null, completed: false });
        expect(pmDocument(snapshot)).toBeNull();
    });

    it("rejects a session that does not match the expected owner", async () => {
        user = await createLocalUser();
        await expect(new SupabaseDataAccess(user.client).pull(FOREIGN_OWNER)).rejects.toMatchObject({
            name: "DataAccessAuthError",
            code: "DATA_ACCESS_OWNER_MISMATCH",
        });
    });

    it("round-trips a push plan through pull and replays idempotently", async () => {
        user = await createLocalUser();
        const remote = new SupabaseDataAccess(user.client);
        const task = {
            id: TASK_ID, name: "Pushed task", target_pomodoros: 2, completed_pomodoros: 0,
            created_at: T0, completed_at: null, break_skips: 0, archived: false,
        };
        const log = { id: LOG_ID, task_id: TASK_ID, duration_minutes: 25, finished_at: "2026-01-01T00:26:00.000Z", was_break: false, break_skipped: false };
        const settings = { work_minutes: 30, short_break_minutes: 6, long_break_minutes: 24, segment_length: 3, start_of_day: "06:30", end_of_day: "18:30" };
        const timerSlice = { active_task: TASK_ID, current_cycle_pomodoros: 1, timer: null };
        const pushedHabit = habit(HABIT_ID, "Pushed habit");
        const pushedCompletion = completion(COMPLETION_ID, HABIT_ID);
        const pushedTodo = todo();
        const plan: PushPlan = {
            ...emptyPlan(),
            taskUpserts: [{ value: task, updatedAt: T0 }],
            logUpserts: [log],
            habitUpserts: [{ value: pushedHabit, updatedAt: T0 }],
            habitCompletionUpserts: [pushedCompletion],
            todoUpserts: [{ value: pushedTodo, updatedAt: T0 }],
            settings: { value: settings, updatedAt: T0 },
            timerState: { value: timerSlice, updatedAt: T0, newGeneration: false },
            ...pmRows(PM_STATE, T0),
        };

        await remote.push(user.userId, plan);

        const first = await remote.pull(user.userId);
        const pulledTask = first.tasks[TASK_ID].value;
        expect(pulledTask.id).toBe(task.id);
        expect(pulledTask.name).toBe(task.name);
        expect(pulledTask.target_pomodoros).toBe(task.target_pomodoros);
        expect(pulledTask.completed_pomodoros).toBe(task.completed_pomodoros);
        expect(epoch(pulledTask.created_at)).toBe(epoch(task.created_at));
        expect(pulledTask.completed_at).toBe(task.completed_at);
        expect(pulledTask.break_skips).toBe(task.break_skips);
        expect(pulledTask.archived).toBe(task.archived);
        expect(epoch(first.tasks[TASK_ID].updatedAt)).toBe(epoch(T0));
        const pulledLog = first.logs[LOG_ID];
        expect(pulledLog).toBeDefined();
        expect(pulledLog.id).toBe(log.id);
        expect(pulledLog.task_id).toBe(log.task_id);
        expect(pulledLog.duration_minutes).toBe(log.duration_minutes);
        expect(epoch(pulledLog.finished_at)).toBe(epoch(log.finished_at));
        expect(pulledLog.was_break).toBe(log.was_break);
        expect(pulledLog.break_skipped).toBe(log.break_skipped);
        expect(pulledLog.work_window_id).toBeNull();
        const pulledHabit = first.habits[HABIT_ID].value;
        expect(pulledHabit.id).toBe(pushedHabit.id);
        expect(pulledHabit.name).toBe(pushedHabit.name);
        expect(pulledHabit.description).toBe(pushedHabit.description);
        expect(pulledHabit.color).toBe(pushedHabit.color);
        expect(pulledHabit.frequency).toBe(pushedHabit.frequency);
        expect(pulledHabit.position).toBe(pushedHabit.position);
        expect(pulledHabit.isArchived).toBe(pushedHabit.isArchived);
        expect(epoch(pulledHabit.createdAt)).toBe(epoch(pushedHabit.createdAt));
        expect(epoch(pulledHabit.updatedAt)).toBe(epoch(T0));
        expect(epoch(first.habits[HABIT_ID].updatedAt)).toBe(epoch(T0));
        const pulledCompletion = first.habitCompletions[COMPLETION_ID];
        expect(pulledCompletion).toBeDefined();
        expect(pulledCompletion.id).toBe(pushedCompletion.id);
        expect(pulledCompletion.habitId).toBe(pushedCompletion.habitId);
        expect(pulledCompletion.bucket).toBe(pushedCompletion.bucket);
        expect(epoch(pulledCompletion.createdAt)).toBe(epoch(pushedCompletion.createdAt));
        expect(epoch(pulledCompletion.updatedAt)).toBe(epoch(pushedCompletion.updatedAt));
        expect(first.todos[TODO_ID].value).toMatchObject({
            id: TODO_ID, title: pushedTodo.title, rule: pushedTodo.rule, dueDate: pushedTodo.dueDate,
        });
        expect(first.settings.value).toEqual(settings);
        expect(epoch(first.settings.updatedAt)).toBe(epoch(T0));
        expect(first.timerState.value).toEqual(timerSlice);
        expect(epoch(first.timerState.updatedAt)).toBe(epoch(T0));
        expect(first.timerState.completed).toBe(false);
        expect(pmDocument(first)).toEqual(PM_STATE);
        expect(epoch(first.pmMetaUpdatedAt)).toBe(epoch(T0));

        // Replaying the same plan creates no duplicate tasks, logs, habits, or
        // completion rows.
        await remote.push(user.userId, plan);
        const logs = await user.client.from("pomodoro_logs").select("id");
        expect(logs.error).toBeNull();
        expect(logs.data).toHaveLength(1);
        const tasks = await user.client.from("tasks").select("id");
        expect(tasks.error).toBeNull();
        expect(tasks.data).toHaveLength(1);
        const habits = await user.client.from("habits").select("id");
        expect(habits.error).toBeNull();
        expect(habits.data).toHaveLength(1);
        const completions = await user.client.from("habit_completions").select("id");
        expect(completions.error).toBeNull();
        expect(completions.data).toHaveLength(1);
        expect((await user.client.from("todos").select("id")).data).toHaveLength(1);
        expect((await user.client.from("settings").select("owner_id")).data).toHaveLength(1);
        expect((await user.client.from("timer_state").select("owner_id")).data).toHaveLength(1);
        expect((await user.client.from("pm_state").select("owner_id")).data).toHaveLength(1);
    });

    it("applies habit tombstones and completion identity through the staged-sync RPC", async () => {
        user = await createLocalUser();
        const remote = new SupabaseDataAccess(user.client);
        const pushedHabit = habit(HABIT_ID, "Tombstone habit");
        const pushedCompletion = completion(COMPLETION_ID, HABIT_ID);
        const plan: PushPlan = {
            ...emptyPlan(),
            habitUpserts: [{ value: pushedHabit, updatedAt: T0 }],
            habitCompletionUpserts: [pushedCompletion],
        };

        await remote.push(user.userId, plan);
        await remote.push(user.userId, plan);
        expect((await user.client.from("habits").select("id")).data).toHaveLength(1);
        expect((await user.client.from("habit_completions").select("id")).data).toHaveLength(1);

        // The (habit_id, bucket) identity makes a replay with another client id
        // idempotent and preserves the first completion identity.
        await remote.push(user.userId, {
            ...emptyPlan(),
            habitCompletionUpserts: [completion("00000000-0000-4000-8000-100000000005", HABIT_ID)],
        });
        const replayed = await user.client.from("habit_completions").select("id").single();
        expect(replayed.error).toBeNull();
        expect(replayed.data!.id).toBe(COMPLETION_ID);

        await remote.push(user.userId, {
            ...emptyPlan(),
            habitTombstones: [{ id: HABIT_ID, deletedAt: LATER }],
            habitCompletionTombstones: [{ id: COMPLETION_ID, deletedAt: LATER }],
        });
        expect((await user.client.from("habits").select("id")).data).toHaveLength(0);
        expect((await user.client.from("habit_completions").select("id")).data).toHaveLength(0);
        const pulled = await remote.pull(user.userId);
        expect(pulled.habits).toEqual({});
        expect(pulled.habitCompletions).toEqual({});
    });

    it("enforces owner RLS for to-do reads and writes", async () => {
        user = await createLocalUser();
        const other = await createLocalUser();
        try {
            await new SupabaseDataAccess(user.client).push(user.userId, {
                ...emptyPlan(), todoUpserts: [{ value: todo(), updatedAt: T0 }],
            });
            expect((await other.client.from("todos").select("id")).data).toEqual([]);
            const spoof = await other.client.from("todos").insert({
                id: "00000000-0000-4000-8000-100000000007", owner_id: user.userId,
                title: "Spoofed", position: 0, is_archived: false,
            });
            expect(spoof.error).not.toBeNull();
            expect((await user.client.from("todos").select("id")).data).toHaveLength(1);
        } finally {
            await other.cleanup();
        }
    });

    it("refreshes an active session and rejects a refresh without a session", async () => {
        user = await createLocalUser();
        const remote = new SupabaseDataAccess(user.client);
        await expect(remote.refreshSession(user.userId)).resolves.toBeUndefined();

        const config = localSupabaseConfig();
        const anon = createClient(config.url, config.anonKey, { auth: { persistSession: false } });
        await expect(new SupabaseDataAccess(anon).refreshSession(FOREIGN_OWNER)).rejects.toMatchObject({
            name: "DataAccessAuthError",
            code: "DATA_ACCESS_REFRESH_FAILED",
        });
    });

    it("applies a full wipe while preserving an independent PM upsert and habit rows", async () => {
        user = await createLocalUser();
        const remote = new SupabaseDataAccess(user.client);
        const seed: PushPlan = {
            ...emptyPlan(),
            taskUpserts: [{ value: { id: TASK_ID, name: "Pre-wipe task", target_pomodoros: 2, completed_pomodoros: 1, created_at: T0, completed_at: null, break_skips: 0, archived: false }, updatedAt: T0 }],
            logUpserts: [{ id: LOG_ID, task_id: TASK_ID, duration_minutes: 25, finished_at: "2026-01-01T00:26:00.000Z", was_break: false, break_skipped: false }],
            habitUpserts: [{ value: habit(HABIT_ID, "Survivor habit"), updatedAt: T0 }],
            habitCompletionUpserts: [completion(COMPLETION_ID, HABIT_ID)],
            settings: { value: { work_minutes: 40, short_break_minutes: 7, long_break_minutes: 30, segment_length: 5, start_of_day: "00:00", end_of_day: "20:00" }, updatedAt: T0 },
            timerState: { value: { active_task: TASK_ID, current_cycle_pomodoros: 3, timer: null }, updatedAt: T0, newGeneration: false },
        };
        await remote.push(user.userId, seed);

        const defaults = defaultAppState();
        const wipePlan: PushPlan = {
            ...emptyPlan(),
            fullWipe: true,
            settings: { value: { ...defaults.settings }, updatedAt: LATER },
            timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: LATER, newGeneration: true },
            ...pmRows(PM_STATE, LATER),
        };
        await remote.push(user.userId, wipePlan);

        const snapshot = await remote.pull(user.userId);
        expect(snapshot.tasks).toEqual({});
        expect(snapshot.logs).toEqual({});
        expect(snapshot.settings.value).toEqual(defaults.settings);
        expect(snapshot.timerState.value).toEqual({ active_task: null, current_cycle_pomodoros: 0, timer: null });
        expect(epoch(snapshot.timerState.updatedAt)).toBe(epoch(LATER));
        expect(snapshot.timerState.completed).toBe(false);
        expect(pmDocument(snapshot)).toEqual(PM_STATE);
        // Habits and completions survive the wipe untouched.
        expect(snapshot.habits[HABIT_ID].value.name).toBe("Survivor habit");
        expect(epoch(snapshot.habits[HABIT_ID].updatedAt)).toBe(epoch(T0));
        expect(snapshot.habitCompletions[COMPLETION_ID].id).toBe(COMPLETION_ID);
    });

    it("preserves late fixed-time fulfillment through sync and keeps history after schedule deletion", async () => {
        user = await createLocalUser();
        const remote = new SupabaseDataAccess(user.client);
        const start = new Date(2026, 8, 17, 8);
        const now = new Date(2026, 8, 17, 15);
        const breakfast = createPetScheduleItem({
            activityType: "feeding", label: "Breakfast", flexibility: "fixed", recurrence: { mode: "fixed-time", time: "08:00" },
        }, start, PET_SCHEDULE_ID);
        const lunch = createPetScheduleItem({
            activityType: "feeding", label: "Lunch", flexibility: "fixed", recurrence: { mode: "fixed-time", time: "12:00" },
        }, start, PET_PROFILE_ID);
        await remote.push(user.userId, {
            ...emptyPlan(),
            petScheduleUpserts: [breakfast, lunch].map((value) => ({ value, updatedAt: T0 })),
            petActivityUpserts: [{ value: {
                id: PET_ACTIVITY_ID, activityType: "feeding", timestamp: now.toISOString(), createdAt: now.toISOString(),
                scheduleItemId: breakfast.id, scheduleOccurrenceStart: start.toISOString(),
            }, updatedAt: T0 }],
        });
        let snapshot = await remote.pull(user.userId);
        const schedule = buildPetSchedule({
            now, scheduleItems: Object.values(snapshot.petScheduleItems).map(({ value }) => value),
            activityRecords: Object.values(snapshot.petActivityRecords).map(({ value }) => value), naps: [],
        });
        expect(schedule.entries.map((entry) => entry.fulfilled)).toEqual([true, false]);
        expect(schedule.entries[0].fulfilledAt).toEqual(now);
        for (const reference of [
            { schedule_item_id: breakfast.id },
            { schedule_occurrence_start: start.toISOString() },
        ]) {
            const invalid = await user.client.from("pet_activity_records").insert({
                id: PET_BAD_ACTIVITY_IDS[0], owner_id: user.userId, activity_type: "feeding",
                occurred_at: now.toISOString(), created_at: T0, updated_at: T0, ...reference,
            });
            expect(invalid.error).toMatchObject({ code: "23514" });
            expect(invalid.error?.message).toMatch(/pet_activity_records_schedule_occurrence_check/);
        }
        await remote.push(user.userId, {
            ...emptyPlan(), petScheduleTombstones: [{ id: breakfast.id, deletedAt: LATER }],
        });
        snapshot = await remote.pull(user.userId);
        expect(snapshot.petScheduleItems[breakfast.id]).toBeUndefined();
        expect(snapshot.petActivityRecords[PET_ACTIVITY_ID].value.scheduleItemId).toBe(breakfast.id);
    });

    it("round-trips pet rows, applies LWW tombstones, and preserves pets across a full wipe", async () => {
        user = await createLocalUser();
        const remote = new SupabaseDataAccess(user.client);
        await remote.push(user.userId, {
            ...emptyPlan(),
            petProfile: {
                value: { id: PET_PROFILE_ID, name: "Buddy", birthDate: "2026-07-10", createdAt: T0, updatedAt: T0 },
                updatedAt: T0,
            },
            petActivityUpserts: [{
                value: { id: PET_ACTIVITY_ID, activityType: "training", timestamp: T0, skillIds: [PET_SKILL_ID, "unknown-skill"], scheduleItemId: PET_SCHEDULE_ID, scheduleOccurrenceStart: T0, createdAt: T0 },
                updatedAt: T0,
            }],
            petScheduleUpserts: [{ value: { id: PET_SCHEDULE_ID, activityType: "feeding", label: "Breakfast", flexibility: "fixed", priority: 0, recurrence: { mode: "fixed-time", time: "08:00", startMinutes: 480, endMinutes: 510 }, isActive: true, createdAt: T0, updatedAt: T0 }, updatedAt: T0 }],
            petNapUpserts: [{ value: { id: PET_NAP_ID, start: T0, end: null, createdAt: T0, updatedAt: T0 }, updatedAt: T0 }],
            petWeightUpserts: [{ value: { id: PET_WEIGHT_ID, timestamp: T0, weight: 5.25, createdAt: T0, updatedAt: T0 }, updatedAt: T0 }],
            petTrainingSkillUpserts: [{ value: { id: PET_SKILL_ID, label: "Sit", notes: "", status: "progressing", resolvedAt: null, createdAt: T0, updatedAt: T0 }, updatedAt: T0 }],
            petFixationUpserts: [{ value: { id: PET_FIXATION_ID, label: "Shoes", notes: "", resolvedAt: null, resolutionNote: "", createdAt: T0, updatedAt: T0 }, updatedAt: T0 }],
            petNotableEventUpserts: [{ value: { id: PET_EVENT_ID, title: "First walk", notes: "", timestamp: T0, createdAt: T0, updatedAt: T0 }, updatedAt: T0 }],
        });
        let snapshot = await remote.pull(user.userId);
        expect(snapshot.petProfile.value?.name).toBe("Buddy");
        expect(snapshot.petActivityRecords[PET_ACTIVITY_ID].value).toMatchObject({
            activityType: "training",
            skillIds: [PET_SKILL_ID, "unknown-skill"],
            scheduleItemId: PET_SCHEDULE_ID,
        });
        expect(epoch(snapshot.petActivityRecords[PET_ACTIVITY_ID].value.scheduleOccurrenceStart!)).toBe(epoch(T0));
        const validTags = await user.client.from("pet_activity_records").insert({
            id: PET_VALID_DIRECT_ACTIVITY_ID,
            owner_id: user.userId,
            activity_type: "training",
            occurred_at: T0,
            skill_ids: ["sit"],
            created_at: T0,
            updated_at: T0,
        });
        expect(validTags.error).toBeNull();
        const malformedSkillIds: unknown[] = [["sit", 1], [["sit"]], ["sit", ["stay"]]];
        for (const [index, skillIds] of malformedSkillIds.entries()) {
            const malformedTags = await user.client.from("pet_activity_records").insert({
                id: PET_BAD_ACTIVITY_IDS[index],
                owner_id: user.userId,
                activity_type: "training",
                occurred_at: T0,
                skill_ids: skillIds,
                created_at: T0,
                updated_at: T0,
            });
            expect(malformedTags.error).toMatchObject({ code: "23514" });
            expect(malformedTags.error?.message).toMatch(/pet_activity_records_skill_ids_check/);
        }
        expect(snapshot.petScheduleItems[PET_SCHEDULE_ID].value.label).toBe("Breakfast");
        expect(snapshot.petNapRecords[PET_NAP_ID].value.end).toBeNull();
        expect(snapshot.petWeightEntries[PET_WEIGHT_ID].value.weight).toBe(5.25);
        expect(snapshot.petTrainingSkills[PET_SKILL_ID].value.status).toBe("progressing");
        expect(snapshot.petFixations[PET_FIXATION_ID].value.label).toBe("Shoes");
        expect(snapshot.petNotableEvents[PET_EVENT_ID].value.title).toBe("First walk");

        await remote.push(user.userId, {
            ...emptyPlan(),
            petProfile: {
                value: { id: PET_PROFILE_ID, name: "Stale profile", birthDate: "2026-07-10", createdAt: T0, updatedAt: T0 },
                updatedAt: EARLIER,
            },
            petActivityUpserts: [{
                value: { id: PET_ACTIVITY_ID, activityType: "training", timestamp: T0, skillIds: ["stale"], createdAt: T0 },
                updatedAt: EARLIER,
            }],
            petScheduleUpserts: [{ value: { id: PET_SCHEDULE_ID, activityType: "feeding", label: "Stale breakfast", flexibility: "fixed", priority: 0, recurrence: { mode: "fixed-time", time: "08:00", startMinutes: 480, endMinutes: 510 }, isActive: true, createdAt: T0, updatedAt: T0 }, updatedAt: EARLIER }],
            petNapUpserts: [{ value: { id: PET_NAP_ID, start: T0, end: T0, createdAt: T0, updatedAt: T0 }, updatedAt: EARLIER }],
            petWeightUpserts: [{ value: { id: PET_WEIGHT_ID, timestamp: T0, weight: 99, createdAt: T0, updatedAt: T0 }, updatedAt: EARLIER }],
            petTrainingSkillUpserts: [{ value: { id: PET_SKILL_ID, label: "Stale skill", notes: "", status: "introduced", resolvedAt: null, createdAt: T0, updatedAt: T0 }, updatedAt: EARLIER }],
            petFixationUpserts: [{ value: { id: PET_FIXATION_ID, label: "Stale fixation", notes: "", resolvedAt: null, resolutionNote: "", createdAt: T0, updatedAt: T0 }, updatedAt: EARLIER }],
            petNotableEventUpserts: [{ value: { id: PET_EVENT_ID, title: "Stale event", notes: "", timestamp: T0, createdAt: T0, updatedAt: T0 }, updatedAt: EARLIER }],
            petProfileTombstone: { id: PET_PROFILE_ID, deletedAt: EARLIER },
            petActivityTombstones: [{ id: PET_ACTIVITY_ID, deletedAt: EARLIER }],
            petScheduleTombstones: [{ id: PET_SCHEDULE_ID, deletedAt: EARLIER }],
            petNapTombstones: [{ id: PET_NAP_ID, deletedAt: EARLIER }],
            petWeightTombstones: [{ id: PET_WEIGHT_ID, deletedAt: EARLIER }],
            petTrainingSkillTombstones: [{ id: PET_SKILL_ID, deletedAt: EARLIER }],
            petFixationTombstones: [{ id: PET_FIXATION_ID, deletedAt: EARLIER }],
            petNotableEventTombstones: [{ id: PET_EVENT_ID, deletedAt: EARLIER }],
        });
        snapshot = await remote.pull(user.userId);
        expect(snapshot.petProfile.value?.name).toBe("Buddy");
        expect(snapshot.petActivityRecords[PET_ACTIVITY_ID].value.skillIds).toEqual([PET_SKILL_ID, "unknown-skill"]);
        expect(snapshot.petActivityRecords[PET_ACTIVITY_ID].value.scheduleItemId).toBe(PET_SCHEDULE_ID);
        expect(snapshot.petScheduleItems[PET_SCHEDULE_ID].value.label).toBe("Breakfast");
        expect(snapshot.petNapRecords[PET_NAP_ID].value.end).toBeNull();
        expect(snapshot.petWeightEntries[PET_WEIGHT_ID].value.weight).toBe(5.25);
        expect(snapshot.petTrainingSkills[PET_SKILL_ID].value.label).toBe("Sit");
        expect(snapshot.petFixations[PET_FIXATION_ID].value.label).toBe("Shoes");
        expect(snapshot.petNotableEvents[PET_EVENT_ID].value.title).toBe("First walk");

        // A newer tag-only edit can clear the association while preserving the row.
        await remote.push(user.userId, {
            ...emptyPlan(),
            petActivityUpserts: [{
                value: { id: PET_ACTIVITY_ID, activityType: "training", timestamp: T0, createdAt: T0 },
                updatedAt: LATER,
            }],
        });
        snapshot = await remote.pull(user.userId);
        expect(snapshot.petActivityRecords[PET_ACTIVITY_ID].value).not.toHaveProperty("skillIds");
        expect(snapshot.petActivityRecords[PET_ACTIVITY_ID].value).not.toHaveProperty("scheduleItemId");
        expect(snapshot.petActivityRecords[PET_ACTIVITY_ID].value).not.toHaveProperty("scheduleOccurrenceStart");

        const defaults = defaultAppState();
        await remote.push(user.userId, {
            ...emptyPlan(), fullWipe: true,
            settings: { value: defaults.settings, updatedAt: LATER },
            timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: LATER, newGeneration: true },
        });
        snapshot = await remote.pull(user.userId);
        expect(snapshot.petProfile.value?.id).toBe(PET_PROFILE_ID);
        expect(snapshot.petActivityRecords[PET_ACTIVITY_ID]).toBeDefined();
        expect(snapshot.petNotableEvents[PET_EVENT_ID]).toBeDefined();

        await remote.push(user.userId, {
            ...emptyPlan(),
            // The singleton delete is owner-scoped and LWW-gated even if this
            // client remembers an older profile id.
            petProfileTombstone: { id: "00000000-0000-4000-8000-100000000099", deletedAt: LATER },
            petActivityTombstones: [{ id: PET_ACTIVITY_ID, deletedAt: LATER }],
            petScheduleTombstones: [{ id: PET_SCHEDULE_ID, deletedAt: LATER }],
            petNapTombstones: [{ id: PET_NAP_ID, deletedAt: LATER }],
            petWeightTombstones: [{ id: PET_WEIGHT_ID, deletedAt: LATER }],
            petTrainingSkillTombstones: [{ id: PET_SKILL_ID, deletedAt: LATER }],
            petFixationTombstones: [{ id: PET_FIXATION_ID, deletedAt: LATER }],
            petNotableEventTombstones: [{ id: PET_EVENT_ID, deletedAt: LATER }],
        });
        snapshot = await remote.pull(user.userId);
        expect(snapshot.petProfile).toEqual({ value: null, updatedAt: null });
        expect(snapshot.petActivityRecords[PET_ACTIVITY_ID]).toBeUndefined();
        expect(snapshot.petScheduleItems).toEqual({});
        expect(snapshot.petNapRecords).toEqual({});
        expect(snapshot.petWeightEntries).toEqual({});
        expect(snapshot.petTrainingSkills).toEqual({});
        expect(snapshot.petFixations).toEqual({});
        expect(snapshot.petNotableEvents).toEqual({});
    });

    it("enforces owner RLS and rejects cross-owner pet ids", async () => {
        user = await createLocalUser();
        const other = await createLocalUser();
        try {
            const remote = new SupabaseDataAccess(user.client);
            await remote.push(user.userId, {
                ...emptyPlan(),
                petActivityUpserts: [{ value: { id: PET_ACTIVITY_ID, activityType: "potty", timestamp: T0, createdAt: T0 }, updatedAt: T0 }],
            });
            expect((await other.client.from("pet_activity_records").select("id")).data).toEqual([]);
            const spoof = await other.client.from("pet_activity_records").insert({
                id: PET_SCHEDULE_ID,
                owner_id: user.userId,
                activity_type: "potty",
                occurred_at: T0,
            });
            expect(spoof.error).not.toBeNull();

            // The definer RPC must not select another owner's row via a global
            // primary-key conflict. A colliding id fails without modifying it;
            // since #242 that record alone is reported as failed.
            await expect(new SupabaseDataAccess(other.client).push(other.userId, {
                ...emptyPlan(),
                petActivityUpserts: [{ value: { id: PET_ACTIVITY_ID, activityType: "feeding", timestamp: LATER, createdAt: T0 }, updatedAt: LATER }],
            })).resolves.toEqual({
                rejectedOlder: [],
                failed: [{ entity: "petActivityUpserts", id: PET_ACTIVITY_ID, reason: "unique_violation" }],
            });
            expect((await remote.pull(user.userId)).petActivityRecords[PET_ACTIVITY_ID].value.activityType).toBe("potty");
        } finally {
            await other.cleanup();
        }
    });

    it("rolls back the whole transition when a gated write fails", async () => {
        user = await createLocalUser();
        const client = user.client;
        const response = await client.rpc("persist_transition", {
            p_tasks: null,
            p_logs: [{ task_id: TASK_ID, duration_minutes: -1, finished_at: "2026-01-01T00:01:00.000Z", was_break: false, break_skipped: false }],
            p_settings: null,
            p_timer_data: { active_task: null, current_cycle_pomodoros: 0, timer: null },
            p_timer_new_generation: false,
            p_timer_updated_at: null,
        });
        expect(response.error).not.toBeNull();
        const timer = await client.from("timer_state").select("owner_id").maybeSingle();
        expect(timer.data).toBeNull();
        const logs = await client.from("pomodoro_logs").select("id");
        expect(logs.data).toHaveLength(0);
    });
});


describe("goals RPC and RLS", () => {
    it("seeds goal project links and backfills existing rows without advancing sync stamps", () => {
        const migration = readFileSync("supabase/migrations/20261114000000_goal_project_links.sql", "utf8");
        const sql = `begin;
            create temporary table seeded_goals as
                select g.id, g.project_id, g.project_link_mode, g.updated_at, t.project_id as tracker_project_id
                from public.goals g join public.goal_trackers t on t.owner_id = g.owner_id and t.id = g.tracker_id
                where t.id = '70000000-0000-4000-8000-000000000001';
            alter table public.goals drop column project_link_mode;
            alter table public.goal_trackers drop column project_id;
            ${migration}
            select json_build_object(
                'seeded', (select json_agg(json_build_array(project_link_mode, project_id, tracker_project_id) order by id) from seeded_goals),
                'backfilled', (select json_agg(json_build_array(g.project_link_mode, g.updated_at = s.updated_at, g.project_id is not distinct from s.project_id) order by s.id)
                    from seeded_goals s join public.goals g using (id)),
                'validated', (select count(*) from pg_constraint where conrelid = 'public.goals'::regclass
                    and conname in ('goals_project_link_mode_check', 'goals_project_link_mode_allowed') and convalidated));
            rollback;`;
        const result = spawnSync("docker", ["exec", "-i", "supabase_db_worktime", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"], { input: sql, encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
        const summary = result.stdout.split(/\r?\n/).find(line => line.startsWith("{"));
        expect(JSON.parse(summary!)).toEqual({
            seeded: [
                ["inherit", null, "20000000-0000-4000-8000-000000000001"],
                ["project", "20000000-0000-4000-8000-000000000002", "20000000-0000-4000-8000-000000000001"],
            ],
            backfilled: [["inherit", true, true], ["project", true, true]],
            validated: 2,
        });
    });

    it("syncs tracker projects and all goal link modes and rejects inconsistent rows", async () => {
        user = await createLocalUser();
        const data = new SupabaseDataAccess(user.client);
        const tracker = createGoalTracker({ name: "Work", projectId: "p1", cadence: { kind: "monthly-weekday", weekday: 0 }, cadenceAnchorAt: "2026-01-04" }, new Date(T0), crypto.randomUUID());
        const inherited = createGoal({ trackerId: tracker.id, title: "Inherit" }, new Date(T0), crypto.randomUUID());
        const unlinked = createGoal({ trackerId: tracker.id, title: "None", projectLink: { mode: "none" } }, new Date(T0), crypto.randomUUID());
        const linked = createGoal({ trackerId: tracker.id, title: "Override", projectLink: { mode: "project", projectId: "p2" } }, new Date(T0), crypto.randomUUID());
        const goals = [inherited, unlinked, linked];
        await data.push(user.userId, { ...emptyPlan(),
            goalTrackerUpserts: [{ value: tracker, updatedAt: T0 }],
            goalUpserts: goals.map(value => ({ value, updatedAt: T0 })),
        });
        let pulled = await data.pull(user.userId);
        expect(pulled.goalTrackers[tracker.id].value.projectId).toBe("p1");
        for (const goal of goals) expect(pulled.goals[goal.id].value.projectLink).toEqual(goal.projectLink);

        const rpc = user.client.rpc.bind(user.client);
        vi.spyOn(user.client, "rpc").mockImplementationOnce((name, args, options) => {
            const { project_id: _project, ...legacyTracker } = args!.p_goal_tracker_upserts[0];
            return rpc(name, { ...args, p_goal_tracker_upserts: [legacyTracker] }, options);
        });
        await data.push(user.userId, { ...emptyPlan(), goalTrackerUpserts: [{ value: { ...tracker, name: "Renamed" }, updatedAt: "2026-01-02T00:00:00.000Z" }] });
        expect((await data.pull(user.userId)).goalTrackers[tracker.id].value).toMatchObject({ name: "Renamed", projectId: "p1" });

        await data.push(user.userId, { ...emptyPlan(),
            goalTrackerUpserts: [{ value: { ...tracker, projectId: null }, updatedAt: LATER }],
            goalUpserts: [
                { value: { ...inherited, projectLink: linked.projectLink }, updatedAt: LATER },
                { value: { ...linked, projectLink: unlinked.projectLink }, updatedAt: LATER },
            ],
        });
        pulled = await data.pull(user.userId);
        expect(pulled.goalTrackers[tracker.id].value.projectId).toBeNull();
        expect(pulled.goals[inherited.id].value.projectLink).toEqual(linked.projectLink);
        expect(pulled.goals[linked.id].value.projectLink).toEqual(unlinked.projectLink);

        for (const [mode, projectId] of [["inherit", "p1"], ["none", "p1"], ["project", null], ["unknown", null]]) {
            const response = await user.client.from("goals").update({ project_link_mode: mode, project_id: projectId }).eq("id", linked.id);
            expect(response.error?.code).toBe("23514");
        }
    });

    it("rejects an old client's goal write and rolls back the rest of its sync batch", async () => {
        user = await createLocalUser();
        const data = new SupabaseDataAccess(user.client);
        const tracker = createGoalTracker({ name: "Work", cadence: { kind: "monthly-weekday", weekday: 0 }, cadenceAnchorAt: "2026-01-04" }, new Date(T0), crypto.randomUUID());
        const goal = createGoal({ trackerId: tracker.id, title: "Override", projectLink: { mode: "project", projectId: "p1" } }, new Date(T0), crypto.randomUUID());
        const rpc = user.client.rpc.bind(user.client);
        vi.spyOn(user.client, "rpc").mockImplementationOnce((name, args, options) => {
            const { project_link_mode: _mode, ...legacyGoal } = args!.p_goal_upserts[0];
            const { project_id: _project, ...legacyTracker } = args!.p_goal_tracker_upserts[0];
            return rpc(name, { ...args, p_goal_upserts: [legacyGoal], p_goal_tracker_upserts: [legacyTracker] }, options);
        });
        await expect(data.push(user.userId, { ...emptyPlan(),
            goalTrackerUpserts: [{ value: tracker, updatedAt: T0 }],
            goalUpserts: [{ value: goal, updatedAt: T0 }],
            ...pmRows(PM_STATE, T0),
        })).rejects.toThrow("GOAL_PROJECT_LINK_MODE_REQUIRED");
        const pulled = await data.pull(user.userId);
        expect(pulled.goalTrackers).toEqual({});
        expect(pulled.goals).toEqual({});
        expect(pmDocument(pulled)).toBeNull();
    });

    it("replays the actual metric migration while preserving existing rows and a validated check", () => {
        const migration = readFileSync("supabase/migrations/20261101000000_goal_habit_metrics.sql", "utf8");
        const sql = `begin;
            create temporary table original_goal_metrics as select owner_id, id, metric from public.goals;
            ${migration}
            ${migration}
            select json_build_object(
                'validated', (select count(*) from pg_constraint where conrelid = 'public.goals'::regclass and conname = 'goals_metric_check' and convalidated),
                'preserved', not exists (select * from original_goal_metrics except select owner_id, id, metric from public.goals));
            rollback;`;
        const result = spawnSync("docker", ["exec", "-i", "supabase_db_worktime", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"], { input: sql, encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
        const summary = result.stdout.split(/\r?\n/).find(line => line.startsWith("{"));
        expect(JSON.parse(summary!)).toEqual({ validated: 1, preserved: true });
    });

    it("round trips habit metrics through sync and enforces source/link pairing on direct writes", async () => {
        user = await createLocalUser();
        const data = new SupabaseDataAccess(user.client);
        const tracker = createGoalTracker({ name: "Habits", cadence: { kind: "every-n-weeks", weekday: 0, intervalWeeks: 1 }, cadenceAnchorAt: "2026-01-04" }, new Date(T0), "00000000-0000-4000-8000-100000000041");
        const metric = { label: "Practice", target: 5, current: 0, unit: "sessions", source: "habit" as const, habitId: "missing-habit-is-allowed", overridePinned: false };
        const goal = createGoal({ trackerId: tracker.id, title: "Practice", metric }, new Date(T0), "00000000-0000-4000-8000-100000000042");
        await data.push(user.userId, { ...emptyPlan(), goalTrackerUpserts: [{ value: tracker, updatedAt: T0 }], goalUpserts: [{ value: goal, updatedAt: T0 }] });
        expect((await data.pull(user.userId)).goals[goal.id].value.metric).toEqual(metric);
        const updated = { ...metric, habitId: "another-habit", target: 6 };
        await data.push(user.userId, { ...emptyPlan(), goalUpserts: [{ value: { ...goal, metric: updated }, updatedAt: LATER }] });
        expect((await data.pull(user.userId)).goals[goal.id].value.metric).toEqual(updated);

        const { habitId: _link, ...withoutLink } = metric;
        for (const invalid of [withoutLink, ...[null, "", " \t\n", "\u00a0\ufeff\u2003", 7].map(habitId => ({ ...metric, habitId })),
            { ...metric, source: "manual" }, { ...metric, source: "liftingtracker" }, { ...metric, source: "unknown" },
            { ...metric, source: "manual", habitId: null }, { ...metric, source: "liftingtracker", habitId: "" },
            { ...metric, overridePinned: true }, { ...metric, current: "2" }]) {
            const response = await user.client.from("goals").update({ metric: invalid }).eq("id", goal.id);
            expect(response.error?.code).toBe("23514");
            expect(response.error?.message).toContain("goals_metric_check");
        }
        for (const source of ["manual", "liftingtracker"]) {
            expect((await user.client.from("goals").update({ metric: { ...withoutLink, source, overridePinned: true } }).eq("id", goal.id)).error).toBeNull();
        }
        expect((await user.client.from("goals").update({ metric: null }).eq("id", goal.id)).error).toBeNull();
    });

    it("round trips JSON rows, replays idempotently, LWW gates, preserves built keys and survives scoped wipe", async () => {
        user = await createLocalUser(); const data = new SupabaseDataAccess(user.client);
        const tracker = createGoalTracker({ name: "Work", cadence: { kind: "monthly-weekday", weekday: 0 }, cadenceAnchorAt: "2026-01-04", lastBuiltPeriodStart: "2026-01-04" }, new Date(T0), "00000000-0000-4000-8000-100000000031");
        const goal = createGoal({ trackerId: tracker.id, title: "Ship", metric: { label: "Pages", current: 1, target: 5, unit: "pages", source: "manual", overridePinned: false } }, new Date(T0), "00000000-0000-4000-8000-100000000032");
        const check = createGoalCheckIn({ goalId: goal.id, periodStart: "2026-01-04", planned: [{ text: "Review", dueDate: "2026-01-05" }], evidenceTaskIds: [TASK_ID] }, new Date(T0), "00000000-0000-4000-8000-100000000033");
        const plan = { ...emptyPlan(), goalTrackerUpserts: [{ value: tracker, updatedAt: T0 }], goalUpserts: [{ value: goal, updatedAt: T0 }], goalCheckInUpserts: [{ value: check, updatedAt: T0 }] };
        await data.push(user.userId, plan); await data.push(user.userId, plan);
        let pulled = await data.pull(user.userId);
        expect(Object.keys(pulled.goalCheckIns)).toEqual([check.id]);
        expect(pulled.goals[goal.id].value.metric).toEqual(goal.metric);
        expect(pulled.goalCheckIns[check.id].value.planned).toEqual(check.planned);
        expect(pulled.goalCheckIns[check.id].value.evidenceTaskIds).toEqual([TASK_ID]);
        // A second UUID for the same natural key updates content, retaining the server UUID.
        await data.push(user.userId, { ...emptyPlan(), goalCheckInUpserts: [{ value: { ...check, id: "00000000-0000-4000-8000-100000000034", did: "New" }, updatedAt: LATER }] });
        await data.push(user.userId, { ...emptyPlan(), goalTrackerUpserts: [{ value: { ...tracker, name: "Renamed", lastBuiltPeriodStart: null }, updatedAt: LATER }], goalUpserts: [{ value: { ...goal, title: "New" }, updatedAt: LATER }] });
        await data.push(user.userId, plan); // stale rows must not overwrite newer authored content
        await data.push(user.userId, { ...emptyPlan(), fullWipe: true, settings: { value: defaultAppState().settings, updatedAt: LATER }, timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: LATER, newGeneration: true } });
        pulled = await data.pull(user.userId);
        expect(pulled.goalTrackers[tracker.id].value).toMatchObject({ name: "Renamed", lastBuiltPeriodStart: "2026-01-04" });
        expect(pulled.goals[goal.id].value.title).toBe("New");
        expect(Object.keys(pulled.goalCheckIns)).toEqual([check.id]); expect(pulled.goalCheckIns[check.id].value.did).toBe("New");
        await expect(data.push(user.userId, { ...emptyPlan(), goalTombstones: [{ id: goal.id, deletedAt: LATER }] })).rejects.toThrow("GOALS_ARCHIVE_ONLY");
        const config = localSupabaseConfig();
        const anon = createClient(config.url, config.anonKey, { auth: { persistSession: false } });
        for (const table of ["goal_trackers", "goals", "goal_check_ins"]) {
            const response = await anon.from(table).select("id"); expect(response.error).not.toBeNull();
            const wrongOwner = await user.client.from(table).select("id").eq("owner_id", FOREIGN_OWNER); expect(wrongOwner.data).toEqual([]);
            const deniedDelete = await user.client.from(table).delete().eq("owner_id", user.userId); expect(deniedDelete.error?.code).toBe("42501");
        }
        const other = await createLocalUser();
        try {
            for (const table of ["goal_trackers", "goals", "goal_check_ins"]) expect((await other.client.from(table).select("id")).data).toEqual([]);
            const foreignChild = await other.client.from("goals").insert({ id: "00000000-0000-4000-8000-100000000035", tracker_id: tracker.id, title: "Foreign", notes: "", project_id: null, metric: null, lifecycle: "active", achieved_at: null, dropped_at: null, sort_order: 0 });
            expect(foreignChild.error?.code).toBe("23503");
            const spoof = await other.client.from("goal_trackers").insert({ id: "00000000-0000-4000-8000-100000000036", owner_id: user.userId, name: "Spoof", purpose: "", cadence: tracker.cadence, cadence_anchor_at: tracker.cadenceAnchorAt, color: "", sort_order: 0, is_archived: false });
            expect(spoof.error?.code).toBe("42501");
        } finally { await other.cleanup(); }
    });
});


describe.each(["apply_staged_sync", "complete_timer", "persist_transition"] as const)("%s log window persistence", (rpc) => {
    it.each([undefined, "2026-01-01T00:00:00.123Z", ""])("round-trips work_window_id %j", async (identity) => {
        user = await createLocalUser();
        const remote = new SupabaseDataAccess(user.client);
        const task = { id: TASK_ID, name: "Window work", target_pomodoros: 2, completed_pomodoros: 0,
            created_at: T0, completed_at: null, break_skips: 0, archived: false };
        const timer = { task_id: TASK_ID, started_at: T0, ends_at: "2026-01-01T00:25:00.000Z",
            kind: "Work" as const, planned_secs: 1500, accumulated_secs: 0, window_started_at: T0,
            paused: false, paused_remaining_secs: 0 };
        const initialSlice = { active_task: TASK_ID, current_cycle_pomodoros: 0, timer };
        const resultSlice = { ...initialSlice, current_cycle_pomodoros: 1, timer: null };
        const log = { id: LOG_ID, task_id: TASK_ID, duration_minutes: 25, finished_at: timer.ends_at,
            was_break: false, break_skipped: false, ...(identity === undefined ? {} : { work_window_id: identity }) };
        await remote.push(user.userId, { ...emptyPlan(), taskUpserts: [{ value: task, updatedAt: T0 }],
            timerState: { value: initialSlice, updatedAt: T0, newGeneration: true } });

        if (rpc === "apply_staged_sync") {
            await remote.push(user.userId, { ...emptyPlan(), logUpserts: [log] });
        } else if (rpc === "complete_timer") {
            const result = await user.client.rpc(rpc, { p_expected_timer: timer, p_timer_data: resultSlice,
                p_log: log, p_task: null });
            expect(result.error).toBeNull();
            expect(result.data).toEqual([{ applied: true }]);
        } else {
            const result = await user.client.rpc(rpc, { p_tasks: null, p_logs: [log], p_settings: null,
                p_timer_data: null, p_timer_new_generation: false, p_timer_updated_at: null });
            expect(result.error).toBeNull();
        }

        const pulled = await remote.pull(user.userId);
        expect(pulled.logs[LOG_ID].work_window_id).toBe(identity || null);
        expect(pulled.logs[LOG_ID]).toMatchObject({ id: LOG_ID, task_id: TASK_ID, duration_minutes: 25 });
        // The JSON containment/CAS path must retain the Work-window field verbatim.
        if (rpc !== "complete_timer") expect(pulled.timerState.value?.timer?.window_started_at).toBe(T0);
    });
});
