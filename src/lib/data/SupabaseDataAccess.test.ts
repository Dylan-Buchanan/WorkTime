import { composeEnergyEntry } from "../energy";
import { createGoalTracker, createGoal, createGoalCheckIn } from "../goals/factories";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parsePushOutcome, SupabaseDataAccess } from "./SupabaseDataAccess";
import { defaultAppState } from "../engine";
import { DataAccessAuthError, DataAccessJwtTimingError, DataAccessNetworkError } from "./DataAccess";
import type { Habit, HabitCompletion } from "../../state/types";
import type { PushPlan } from "./sync/types";
import type { Todo, TodoCompletion } from "../todos";
import { canonicalTimestamp, canonicalizeTimestampFields, VALUE_TIMESTAMP_FIELDS } from "./sync/timestamps";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseFetch, requestTimeoutMessage, SUPABASE_REQUEST_TIMEOUT_MS } from "../supabaseFetch";

const OWNER = "00000000-0000-4000-8000-000000000001";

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

function TD(id: string): Todo {
    return { id, title: "Submit report", rule: { type: "weekly", weekdays: [1, 3] }, dueDate: "2026-01-07", estimate: 1, currentTaskId: null,
        position: 2, isArchived: false, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
}
function TC(id: string, todoId: string): TodoCompletion {
    return { id, todoId, bucket: "2026-01-07", createdAt: "2026-01-03T00:00:00.000Z", updatedAt: "2026-01-03T00:00:00.000Z" };
}

function mockClient(): { client: SupabaseClient; rpc: ReturnType<typeof vi.fn> } {
    // apply_staged_sync returns its per-record outcome; everything accepted.
    const rpc = vi.fn().mockResolvedValue({ data: { rejected_older: [], failed: [] }, error: null });
    const client = {
        auth: {
            getSession: vi.fn().mockResolvedValue({
                data: { session: { user: { id: OWNER } } },
                error: null,
            }),
        },
        from: vi.fn(),
        rpc,
    } as unknown as SupabaseClient;
    return { client, rpc };
}

function pullClient(
    settingsData: unknown,
    tableRows: Record<string, unknown[]> = {},
    tableErrors: Record<string, { code: string; message: string }> = {},
    singletonUpdatedAt = "2026-01-01T00:00:00.000Z",
    tableStatuses: Record<string, number> = {},
): SupabaseClient {
    const from = vi.fn((table: string) => {
        if (table === "settings" || table === "timer_state" || table === "pm_state") {
            const data = table === "settings"
                ? { data: settingsData, updated_at: singletonUpdatedAt }
                : null;
            return {
                select: () => ({
                    eq: () => ({ maybeSingle: async () => ({ data, error: null, status: 200 }) }),
                }),
            };
        }

        const query: Record<string, unknown> = {};
        query.eq = () => query;
        query.order = () => query;
        query.range = async () => ({
            data: tableRows[table] ?? [],
            error: tableErrors[table] ?? null,
            status: tableStatuses[table] ?? 200,
        });
        return { select: () => query };
    });
    return {
        auth: {
            getSession: vi.fn().mockResolvedValue({
                data: { session: { user: { id: OWNER } } },
                error: null,
            }),
        },
        from,
    } as unknown as SupabaseClient;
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
        settings: null,
        timerState: null,
        pmState: null,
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
            settings: null,
            timerState: null,
            pmState: null,
            fullWipe: null,
        },
    };
}

describe("SupabaseDataAccess habit transport mapping", () => {
    it.each(["todos", "pet_fixations"])("keeps the %s JWT timing message and marks it retryable", async (table) => {
        const data = new SupabaseDataAccess(pullClient(null, {}, {
            [table]: { code: "PGRST303", message: "JWT issued at future" },
        }));
        await expect(data.pull(OWNER)).rejects.toThrow(
            `Supabase ${table} query failed: JWT issued at future (code=PGRST303)`,
        );
        await expect(data.pull(OWNER)).rejects.toBeInstanceOf(DataAccessJwtTimingError);
    });

    it("does not retry other PGRST303 claims failures", async () => {
        const data = new SupabaseDataAccess(pullClient(null, {}, {
            todos: { code: "PGRST303", message: "JWT claims invalid" },
        }));
        await expect(data.pull(OWNER)).rejects.toMatchObject({
            name: "Error",
            message: "Supabase todos query failed: JWT claims invalid (code=PGRST303)",
        });
    });

    it("normalizes legacy settings rows while rejecting malformed cutoffs", async () => {
        const legacy = { work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4 };
        const snapshot = await new SupabaseDataAccess(pullClient(legacy)).pull(OWNER);
        expect(snapshot.settings.value).toEqual({ ...legacy, start_of_day: "00:00", end_of_day: "22:00" });

        await expect(new SupabaseDataAccess(pullClient({ ...legacy, end_of_day: "24:00" })).pull(OWNER))
            .rejects.toThrow(/invalid settings row/);
        await expect(new SupabaseDataAccess(pullClient({ ...legacy, start_of_day: "24:00" })).pull(OWNER))
            .rejects.toThrow(/invalid settings row/);
    });

    it("sends Project Manager items by Edit time and never infers deletions from the document", async () => {
        const { client, rpc } = mockClient();
        const updatedAt = "2026-02-01T00:00:00.000Z";
        const project = { id: "p", updatedAt: "2026-01-01T00:00:00.000Z" };
        const task = { id: "t", title: "Legacy" };
        const meta = { initializedAt: project.updatedAt };
        const plan = emptyPlan();
        plan.pmState = { value: { projects: { p: project }, tasks: { t: task }, meta }, updatedAt } as unknown as PushPlan["pmState"];
        await new SupabaseDataAccess(client).push(OWNER, plan);
        const args = rpc.mock.calls[0][1];
        expect(args).toMatchObject({
            p_pm_project_upserts: [{ id: "p", data: project, updated_at: project.updatedAt }],
            p_pm_task_upserts: [{ id: "t", data: task, updated_at: updatedAt }],
            p_pm_project_tombstones: null, p_pm_task_tombstones: null, p_pm_meta: meta,
            p_pm_meta_updated_at: updatedAt,
        });
        expect(args).not.toHaveProperty("p_pm_data");
        expect(args).not.toHaveProperty("p_pm_updated_at");
        expect(() => parsePushOutcome({ rejected_older: [{ entity: "pm_task", id: "p" }], failed: [] }, plan)).toThrow(/was not sent/);
    });

    it("compares Project Manager items with the last pulled stored rows before sending", async () => {
        const T0 = "2026-01-01T00:00:00.000Z";
        const T1 = "2026-02-01T00:00:00.000Z";
        const T2 = "2026-03-01T00:00:00.000Z";
        const T3 = "2026-04-01T00:00:00.000Z";
        const { rpc } = mockClient();
        const client = pullClient({ work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4 }, {
            pm_projects: [
                { id: "p", data: { id: "p", updatedAt: T1 }, updated_at: T1, deleted_at: null },
                { id: "same", data: { id: "same", name: "Kept", updatedAt: T1 }, updated_at: T1, deleted_at: null },
            ],
            pm_tasks: [
                { id: "reordered", data: { id: "reordered", checklist: [{ id: "a" }, { id: "b" }], updatedAt: T1 }, updated_at: T1, deleted_at: null },
                { id: "identical", data: { id: "identical", title: "Same", updatedAt: T1 }, updated_at: T1, deleted_at: null },
                { id: "older", data: { id: "older", title: "Server", updatedAt: T3 }, updated_at: T3, deleted_at: null },
                { id: "gone", data: { id: "gone", updatedAt: T0 }, updated_at: T0, deleted_at: T3 },
            ],
        });
        (client as unknown as { rpc: typeof rpc }).rpc = rpc;
        const data = new SupabaseDataAccess(client);
        await data.pull(OWNER);
        const plan = emptyPlan();
        plan.pmState = { value: {
            projects: {
                p: { id: "p", updatedAt: T2 },
                // Key order differs from the stored jsonb; the data is identical.
                same: { updatedAt: T1, name: "Kept", id: "same" },
            },
            tasks: {
                reordered: { id: "reordered", checklist: [{ id: "b" }, { id: "a" }], updatedAt: T1 },
                identical: { id: "identical", title: "Same", updatedAt: T1 },
                older: { id: "older", title: "Local", updatedAt: T0 },
                gone: { id: "gone", updatedAt: T1 },
                fresh: { id: "fresh", updatedAt: T0 },
            },
            meta: {},
        }, updatedAt: T2 } as unknown as PushPlan["pmState"];
        await data.push(OWNER, plan);
        const args = rpc.mock.calls[0][1];
        expect(args.p_pm_project_upserts).toEqual([{ id: "p", data: { id: "p", updatedAt: T2 }, updated_at: T2 }]);
        // A changed item at an equal stamp carries the document Edit time; an
        // identical item, a genuinely older local value, and an item whose
        // deletion beats both stamps are skipped; an unknown item keeps its own.
        expect(args.p_pm_task_upserts).toEqual([
            { id: "reordered", data: { id: "reordered", checklist: [{ id: "b" }, { id: "a" }], updatedAt: T1 }, updated_at: T2 },
            { id: "fresh", data: { id: "fresh", updatedAt: T0 }, updated_at: T0 },
        ]);
    });

    it("sends every Project Manager item by its own Edit time before any pull", async () => {
        const T1 = "2026-02-01T00:00:00.000Z";
        const T2 = "2026-03-01T00:00:00.000Z";
        const { client, rpc } = mockClient();
        const plan = emptyPlan();
        plan.pmState = { value: {
            projects: {}, tasks: { t: { id: "t", updatedAt: T1 }, legacy: { id: "legacy" } }, meta: {},
        }, updatedAt: T2 } as unknown as PushPlan["pmState"];
        await new SupabaseDataAccess(client).push(OWNER, plan);
        expect(rpc.mock.calls[0][1].p_pm_task_upserts).toEqual([
            { id: "t", data: { id: "t", updatedAt: T1 }, updated_at: T1 },
            { id: "legacy", data: { id: "legacy" }, updated_at: T2 },
        ]);
    });

    it("maps habit deltas to apply_staged_sync and sends empty arrays as null", async () => {
        const { client, rpc } = mockClient();
        const data = new SupabaseDataAccess(client);
        const habit = H("h1", { name: "Push", color: "#112233", frequency: "weekly", position: 3 });
        const completion = HC("c1", "h1", { bucket: "2026-01-02" });
        const plan: PushPlan = {
            ...emptyPlan(),
            habitUpserts: [{ value: habit, updatedAt: "2026-01-03T00:00:00.000Z" }],
            habitTombstones: [{ id: "h1", deletedAt: "2026-01-03T00:00:00.000Z" }],
            habitCompletionUpserts: [completion],
            habitCompletionTombstones: [{ id: "c1", deletedAt: "2026-01-03T00:00:00.000Z" }],
        };

        await data.push(OWNER, plan);

        expect(rpc).toHaveBeenCalledTimes(1);
        const [name, args] = rpc.mock.calls[0];
        expect(name).toBe("apply_staged_sync");

        // Four populated arrays map camelCase to the exact snake_case DB shapes.
        expect(args.p_habit_upserts).toEqual([
            {
                id: habit.id,
                name: habit.name,
                description: habit.description,
                color: habit.color,
                frequency: habit.frequency,
                position: habit.position,
                is_archived: habit.isArchived,
                created_at: habit.createdAt,
                updated_at: "2026-01-03T00:00:00.000Z",
            },
        ]);
        expect(args.p_habit_tombstones).toEqual([{ id: "h1", deleted_at: "2026-01-03T00:00:00.000Z" }]);
        expect(args.p_habit_completion_upserts).toEqual([
            {
                id: completion.id,
                habit_id: completion.habitId,
                bucket: completion.bucket,
                created_at: completion.createdAt,
                updated_at: completion.updatedAt,
            },
        ]);
        expect(args.p_habit_completion_tombstones).toEqual([{ id: "c1", deleted_at: "2026-01-03T00:00:00.000Z" }]);

        // Empty arrays are sent as null, never as [].
        await data.push(OWNER, emptyPlan());
        const args2 = rpc.mock.calls[1][1];
        expect(args2.p_habit_upserts).toBeNull();
        expect(args2.p_habit_tombstones).toBeNull();
        expect(args2.p_habit_completion_upserts).toBeNull();
        expect(args2.p_habit_completion_tombstones).toBeNull();

        // No owner input is ever forwarded: the RPC derives it from auth.uid().
        const ownerKeys = Object.keys(args).filter((key) => key.toLowerCase().includes("owner"));
        expect(ownerKeys).toEqual([]);
        expect(args.p_owner).toBeUndefined();
    });

    it("maps cascade provenance on completion tombstones to the habit_id column", async () => {
        const { client, rpc } = mockClient();
        const data = new SupabaseDataAccess(client);
        const plan: PushPlan = {
            ...emptyPlan(),
            habitCompletionTombstones: [
                { id: "c1", deletedAt: "2026-01-03T00:00:00.000Z" },
                { id: "c2", deletedAt: "2026-01-03T00:00:00.000Z", habitId: "h1" },
            ],
        };

        await data.push(OWNER, plan);

        const args = rpc.mock.calls[0][1];
        expect(args.p_habit_completion_tombstones).toEqual([
            { id: "c1", deleted_at: "2026-01-03T00:00:00.000Z" },
            { id: "c2", deleted_at: "2026-01-03T00:00:00.000Z", habit_id: "h1" },
        ]);
    });

    it("maps to-do rows and tombstones to the extended RPC", async () => {
        const { client, rpc } = mockClient();
        const data = new SupabaseDataAccess(client);
        const todo = { ...TD("todo-1"), description: "Context\nDetails" };
        await data.push(OWNER, {
            ...emptyPlan(),
            todoUpserts: [{ value: todo, updatedAt: "2026-01-03T00:00:00.000Z" }],
            todoTombstones: [{ id: "todo-2", deletedAt: "2026-01-04T00:00:00.000Z" }],
            todoCompletionUpserts: [TC("completion-1", "todo-1")],
            todoCompletionTombstones: [{ id: "completion-2", deletedAt: "2026-01-04T00:00:00.000Z", todoId: "todo-2" }],
        });
        const args = rpc.mock.calls[0][1];
        expect(args.p_todo_upserts).toEqual([{
            id: "todo-1", title: "Submit report", description: "Context\nDetails", rule: { type: "weekly", weekdays: [1, 3] },
            due_date: "2026-01-07", estimate: 1, current_task_id: null, position: 2, is_archived: false,
            created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-03T00:00:00.000Z",
        }]);
        expect(args.p_todo_tombstones).toEqual([{ id: "todo-2", deleted_at: "2026-01-04T00:00:00.000Z" }]);
        expect(args.p_todo_completion_upserts).toEqual([{
            id: "completion-1", todo_id: "todo-1", bucket: "2026-01-07",
            created_at: "2026-01-03T00:00:00.000Z", updated_at: "2026-01-03T00:00:00.000Z",
        }]);
        expect(args.p_todo_completion_tombstones).toEqual([{
            id: "completion-2", deleted_at: "2026-01-04T00:00:00.000Z", todo_id: "todo-2",
        }]);
    });

    it("pulls and validates all eight pet mirrors", async () => {
        const t = "2026-01-01T00:00:00.000Z";
        const rows = {
            pet_profiles: [{ id: "profile", name: "Mochi", birth_date: "2025-12-01", created_at: t, updated_at: t }],
            pet_activity_records: [
                { id: "activity", activity_type: "training", occurred_at: t, duration_minutes: null, skill_ids: ["sit", "unknown"], schedule_item_id: "schedule", schedule_occurrence_start: t, created_at: t, updated_at: t },
                { id: "legacy-activity", activity_type: "training", occurred_at: t, duration_minutes: null, created_at: t, updated_at: t },
            ],
            pet_schedule_items: [
                { id: "schedule", activity_type: "feeding", label: "Breakfast", flexibility: "fixed", priority: 0, recurrence: { mode: "fixed-time", time: "08:00", startMinutes: 480, endMinutes: 510 }, is_active: true, duration_minutes: 10, created_at: t, updated_at: t },
                { id: "legacy-schedule", activity_type: "potty", label: "Potty", flexibility: "flexible", priority: 0, recurrence: { mode: "interval", minMinutes: 60, maxMinutes: 90 }, is_active: true, duration_minutes: null, created_at: t, updated_at: t },
                { id: "older-schedule", activity_type: "potty", label: "Potty", flexibility: "flexible", priority: 0, recurrence: { mode: "interval", minMinutes: 60, maxMinutes: 90 }, is_active: true, created_at: t, updated_at: t },
            ],
            pet_nap_records: [{ id: "nap", started_at: t, ended_at: null, created_at: t, updated_at: t }],
            pet_weight_entries: [{ id: "weight", measured_at: t, weight: 5.25, created_at: t, updated_at: t }],
            pet_training_skills: [{ id: "skill", label: "Sit", notes: "", status: "progressing", resolved_at: null, created_at: t, updated_at: t }],
            pet_fixations: [{ id: "fixation", label: "Shoes", notes: "", resolved_at: null, resolution_note: "", created_at: t, updated_at: t }],
            pet_notable_events: [{ id: "event", title: "First walk", notes: "", occurred_at: t, created_at: t, updated_at: t }],
        };
        const legacySettings = { work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4 };
        const client = pullClient(legacySettings, rows);
        const snapshot = await new SupabaseDataAccess(client).pull(OWNER);

        expect(snapshot.petProfile.value).toMatchObject({ id: "profile", name: "Mochi" });
        expect(snapshot.petActivityRecords.activity.value).toMatchObject({ activityType: "training", skillIds: ["sit", "unknown"] });
        expect(snapshot.petActivityRecords["legacy-activity"].value).not.toHaveProperty("skillIds");
        expect(snapshot.petActivityRecords.activity.value).toMatchObject({ scheduleItemId: "schedule", scheduleOccurrenceStart: canonicalTimestamp(t) });
        expect(snapshot.petActivityRecords["legacy-activity"].value).not.toHaveProperty("scheduleItemId");
        expect(snapshot.petScheduleItems.schedule.value.recurrence).toMatchObject({ mode: "fixed-time", startMinutes: 480 });
        expect(snapshot.petScheduleItems.schedule.value.durationMinutes).toBe(10);
        expect(snapshot.petScheduleItems["legacy-schedule"].value).not.toHaveProperty("durationMinutes");
        expect(snapshot.petScheduleItems["older-schedule"].value).not.toHaveProperty("durationMinutes");
        expect(snapshot.petNapRecords.nap.value.end).toBeNull();
        expect(snapshot.petWeightEntries.weight.value.weight).toBe(5.25);
        expect(snapshot.petTrainingSkills.skill.value.status).toBe("progressing");
        expect(snapshot.petFixations.fixation.value.label).toBe("Shoes");
        expect(snapshot.petNotableEvents.event.value.title).toBe("First walk");
        expect((client.from as ReturnType<typeof vi.fn>).mock.calls.map(([table]) => table)).toEqual(expect.arrayContaining(Object.keys(rows)));
    });

    it("canonicalizes every pulled timestamptz and leaves date columns unchanged", async () => {
        const settings = { work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4 };
        const client = pullClient(settings, {
            tasks: [{
                id: "t1", name: "Task", target_pomodoros: 2, completed_pomodoros: 0.5,
                created_at: "2026-01-01T00:00:00+00:00",
                completed_at: "2026-01-02T03:04:05.12+00:00",
                break_skips: 0, archived: false,
                updated_at: "2026-01-03T04:05:06.123+00:00",
            }],
            habits: [{
                id: "h1", name: "Habit", description: "", color: "#ffffff", frequency: "daily",
                position: 0, is_archived: false,
                created_at: "2026-01-01T00:00:00+00:00",
                updated_at: "2026-01-02T03:04:05.12+00:00",
            }],
            todos: [{
                id: "td1", title: "To-do", description: "", rule: null, due_date: "2026-01-07",
                estimate: 1, current_task_id: null, position: 0, is_archived: false,
                created_at: "2026-01-01T00:00:00+00:00",
                updated_at: "2026-01-02T03:04:05.12+00:00",
            }],
        }, {}, "2026-01-04T05:06:07.89+00:00");

        const snapshot = await new SupabaseDataAccess(client).pull(OWNER);

        expect(snapshot.tasks.t1).toEqual({
            value: {
                id: "t1", name: "Task", target_pomodoros: 2, completed_pomodoros: 0.5,
                created_at: "2026-01-01T00:00:00.000000Z",
                completed_at: "2026-01-02T03:04:05.120000Z",
                break_skips: 0, archived: false,
            },
            updatedAt: "2026-01-03T04:05:06.123000Z",
        });
        expect(snapshot.habits.h1).toEqual({
            value: {
                id: "h1", name: "Habit", description: "", color: "#ffffff", frequency: "daily",
                position: 0, isArchived: false,
                createdAt: "2026-01-01T00:00:00.000000Z",
                updatedAt: "2026-01-02T03:04:05.120000Z",
            },
            updatedAt: "2026-01-02T03:04:05.120000Z",
        });
        expect(snapshot.todos.td1.value.createdAt).toBe("2026-01-01T00:00:00.000000Z");
        expect(snapshot.todos.td1.value.updatedAt).toBe("2026-01-02T03:04:05.120000Z");
        expect(snapshot.todos.td1.updatedAt).toBe("2026-01-02T03:04:05.120000Z");
        expect(snapshot.todos.td1.value.dueDate).toBe("2026-01-07");
        expect(snapshot.settings.updatedAt).toBe("2026-01-04T05:06:07.890000Z");
        expect(snapshot.settings.value).toEqual({ ...settings, start_of_day: "00:00", end_of_day: "22:00" });
    });

    it("rejects malformed rows from every pet table", async () => {
        const settings = { work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4 };
        const t = "2026-01-01T00:00:00.000Z";
        for (const table of [
            "pet_profiles", "pet_activity_records", "pet_schedule_items", "pet_nap_records",
            "pet_weight_entries", "pet_training_skills", "pet_fixations", "pet_notable_events",
        ]) {
            await expect(new SupabaseDataAccess(pullClient(settings, {
                [table]: [{ id: "bad", created_at: t, updated_at: t }],
            })).pull(OWNER)).rejects.toThrow(new RegExp(table));
        }
    });

    it.each([
        { schedule_item_id: "schedule" },
        { schedule_occurrence_start: "2026-01-01T00:00:00.000Z" },
        { schedule_item_id: "schedule", schedule_occurrence_start: "invalid" },
    ])("rejects malformed schedule attribution: %j", async (reference) => {
        const t = "2026-01-01T00:00:00.000Z";
        const settings = { work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4 };
        await expect(new SupabaseDataAccess(pullClient(settings, {
            pet_activity_records: [{ id: "bad", activity_type: "feeding", occurred_at: t, created_at: t, updated_at: t, ...reference }],
        })).pull(OWNER)).rejects.toThrow(/pet_activity_records/);
    });

    it("rejects malformed skill_ids from pet activity rows", async () => {
        const t = "2026-01-01T00:00:00.000Z";
        const settings = { work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4 };
        await expect(new SupabaseDataAccess(pullClient(settings, {
            pet_activity_records: [{
                id: "bad-tags",
                activity_type: "training",
                occurred_at: t,
                duration_minutes: null,
                skill_ids: ["sit", 1],
                created_at: t,
                updated_at: t,
            }],
        })).pull(OWNER)).rejects.toThrow(/pet_activity_records/);
    });

    it.each([0, 241, 1.5, "10"])("rejects pet schedule duration %j", async (durationMinutes) => {
        const t = "2026-01-01T00:00:00.000Z";
        const settings = { work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4 };
        await expect(new SupabaseDataAccess(pullClient(settings, {
            pet_schedule_items: [{
                id: "bad-duration",
                activity_type: "feeding",
                label: "Breakfast",
                flexibility: "fixed",
                priority: 0,
                recurrence: { mode: "interval", minMinutes: 60, maxMinutes: 90 },
                is_active: true,
                duration_minutes: durationMinutes,
                created_at: t,
                updated_at: t,
            }],
        })).pull(OWNER)).rejects.toThrow(/pet_schedule_items/);
    });

    it("maps every pet delta to its apply_staged_sync argument", async () => {
        const { client, rpc } = mockClient();
        const data = new SupabaseDataAccess(client);
        const t = "2026-01-03T00:00:00.000Z";
        await data.push(OWNER, {
            ...emptyPlan(),
            petProfile: { value: { id: "profile", name: "Mochi", birthDate: "2025-12-01", createdAt: t, updatedAt: t }, updatedAt: t },
            petProfileTombstone: { id: "old-profile", deletedAt: t },
            petActivityUpserts: [
                { value: { id: "activity", activityType: "training", timestamp: t, durationMinutes: 10, skillIds: ["sit"], scheduleItemId: "schedule", scheduleOccurrenceStart: t, createdAt: t }, updatedAt: t },
                { value: { id: "untagged-activity", activityType: "training", timestamp: t, createdAt: t }, updatedAt: t },
                { value: { id: "empty-tags-activity", activityType: "training", timestamp: t, skillIds: [], createdAt: t }, updatedAt: t },
            ],
            petActivityTombstones: [{ id: "old-activity", deletedAt: t }],
            petScheduleUpserts: [
                { value: { id: "schedule", activityType: "feeding", label: "Breakfast", flexibility: "fixed", priority: 0, recurrence: { mode: "fixed-time", time: "08:00", startMinutes: 480, endMinutes: 510 }, isActive: true, durationMinutes: 10, createdAt: t, updatedAt: t }, updatedAt: t },
                { value: { id: "undurationed-schedule", activityType: "potty", label: "Potty", flexibility: "flexible", priority: 0, recurrence: { mode: "interval", minMinutes: 60, maxMinutes: 90 }, isActive: true, createdAt: t, updatedAt: t }, updatedAt: t },
            ],
            petScheduleTombstones: [{ id: "old-schedule", deletedAt: t }],
            petNapUpserts: [{ value: { id: "nap", start: t, end: null, createdAt: t, updatedAt: t }, updatedAt: t }],
            petNapTombstones: [{ id: "old-nap", deletedAt: t }],
            petWeightUpserts: [{ value: { id: "weight", timestamp: t, weight: 5.25, createdAt: t, updatedAt: t }, updatedAt: t }],
            petWeightTombstones: [{ id: "old-weight", deletedAt: t }],
            petTrainingSkillUpserts: [{ value: { id: "skill", label: "Sit", notes: "", status: "introduced", resolvedAt: null, createdAt: t, updatedAt: t }, updatedAt: t }],
            petTrainingSkillTombstones: [{ id: "old-skill", deletedAt: t }],
            petFixationUpserts: [{ value: { id: "fixation", label: "Shoes", notes: "", resolvedAt: null, resolutionNote: "", createdAt: t, updatedAt: t }, updatedAt: t }],
            petFixationTombstones: [{ id: "old-fixation", deletedAt: t }],
            petNotableEventUpserts: [{ value: { id: "event", title: "First walk", notes: "", timestamp: t, createdAt: t, updatedAt: t }, updatedAt: t }],
            petNotableEventTombstones: [{ id: "old-event", deletedAt: t }],
        });
        const args = rpc.mock.calls[0][1];
        expect(args.p_pet_profile_upsert).toMatchObject({ id: "profile", birth_date: "2025-12-01", updated_at: t });
        expect(args.p_pet_profile_tombstone).toEqual({ id: "old-profile", deleted_at: t });
        expect(args.p_pet_activity_upserts[0]).toMatchObject({ id: "activity", activity_type: "training", duration_minutes: 10, skill_ids: ["sit"] });
        expect(args.p_pet_activity_upserts[0]).toMatchObject({ schedule_item_id: "schedule", schedule_occurrence_start: t });
        expect(args.p_pet_activity_upserts[1]).toMatchObject({ schedule_item_id: null, schedule_occurrence_start: null });
        expect(args.p_pet_activity_upserts[1]).not.toHaveProperty("skill_ids");
        expect(args.p_pet_activity_upserts[2]).not.toHaveProperty("skill_ids");
        expect(args.p_pet_schedule_upserts[0]).toMatchObject({ id: "schedule", activity_type: "feeding", is_active: true, duration_minutes: 10 });
        expect(args.p_pet_schedule_upserts[1]).toMatchObject({ id: "undurationed-schedule", duration_minutes: null });
        expect(args.p_pet_nap_upserts[0]).toMatchObject({ id: "nap", started_at: t, ended_at: null });
        expect(args.p_pet_weight_upserts[0]).toMatchObject({ id: "weight", measured_at: t, weight: 5.25 });
        expect(args.p_pet_training_skill_upserts[0]).toMatchObject({ id: "skill", status: "introduced", resolved_at: null });
        expect(args.p_pet_fixation_upserts[0]).toMatchObject({ id: "fixation", resolution_note: "" });
        expect(args.p_pet_notable_event_upserts[0]).toMatchObject({ id: "event", occurred_at: t });
        for (const key of ["activity", "schedule", "nap", "weight", "training_skill", "fixation", "notable_event"]) {
            expect(args[`p_pet_${key}_tombstones`]).toEqual([{ id: `old-${key === "training_skill" ? "skill" : key === "notable_event" ? "event" : key}`, deleted_at: t }]);
        }

        await data.push(OWNER, emptyPlan());
        const emptyArgs = rpc.mock.calls[1][1];
        expect(emptyArgs.p_pet_profile_upsert).toBeNull();
        expect(emptyArgs.p_pet_activity_upserts).toBeNull();
        expect(emptyArgs.p_pet_notable_event_tombstones).toBeNull();
    });
});


describe("goal row transport", () => {
    const t = canonicalTimestamp("2026-10-01T12:00:00.000Z");
    const tracker = canonicalizeTimestampFields(createGoalTracker({ name: "Work", projectId: "tracker-project", cadence: { kind: "monthly-weekday", weekday: 0 }, cadenceAnchorAt: "2026-10-04" }, new Date(t), "tracker"), VALUE_TIMESTAMP_FIELDS.goalTracker);
    const goal = canonicalizeTimestampFields(createGoal({ trackerId: "tracker", title: "Ship", projectLink: { mode: "project", projectId: "goal-project" }, metric: { label: "Count", current: 2, target: 5, unit: "", source: "manual", overridePinned: false } }, new Date(t), "goal"), VALUE_TIMESTAMP_FIELDS.goal);
    const inherit = canonicalizeTimestampFields(createGoal({ trackerId: tracker.id, title: "Inherit" }, new Date(t), "inherit"), VALUE_TIMESTAMP_FIELDS.goal);
    const none = canonicalizeTimestampFields(createGoal({ trackerId: tracker.id, title: "None", projectLink: { mode: "none" } }, new Date(t), "none"), VALUE_TIMESTAMP_FIELDS.goal);
    const check = canonicalizeTimestampFields(createGoalCheckIn({ goalId: "goal", periodStart: "2026-10-04", planned: [{ text: "Review", dueDate: "2026-10-05" }], evidenceTaskIds: ["task"] }, new Date(t), "check"), VALUE_TIMESTAMP_FIELDS.goalCheckIn);
    const goalRow = { id: goal.id, tracker_id: goal.trackerId, title: goal.title, notes: goal.notes, project_link_mode: "project", project_id: "goal-project", metric: goal.metric, lifecycle: goal.lifecycle, achieved_at: null, dropped_at: null, sort_order: goal.sortOrder, created_at: t, updated_at: t };
    const rows = {
        goal_trackers: [{ id: tracker.id, name: tracker.name, purpose: tracker.purpose, project_id: "tracker-project", cadence: tracker.cadence, cadence_anchor_at: tracker.cadenceAnchorAt, color: tracker.color, sort_order: tracker.sortOrder, is_archived: tracker.isArchived, last_built_period_start: tracker.lastBuiltPeriodStart, created_at: t, updated_at: t }],
        goals: [goalRow,
            { ...goalRow, id: inherit.id, title: inherit.title, project_link_mode: "inherit", project_id: null, metric: null },
            { ...goalRow, id: none.id, title: none.title, project_link_mode: "none", project_id: null, metric: null },
        ],
        goal_check_ins: [{ id: check.id, goal_id: check.goalId, period_start: check.periodStart, did: check.did, current: check.current, planned: check.planned, status_pill: check.statusPill, miss_reason: check.missReason, is_focus: check.isFocus, evidence_task_ids: check.evidenceTaskIds, created_at: t, updated_at: t }],
    };
    it("round trips every row field and sends exactly 47 named RPC inputs", async () => {
        const pulled = await new SupabaseDataAccess(pullClient({ work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" }, rows)).pull(OWNER);
        expect(pulled.goalTrackers.tracker).toEqual({ value: tracker, updatedAt: t });
        for (const value of [goal, inherit, none]) expect(pulled.goals[value.id]).toEqual({ value, updatedAt: t });
        expect(pulled.goalCheckIns.check).toEqual({ value: check, updatedAt: t });
        const { client, rpc } = mockClient(); const data = new SupabaseDataAccess(client);
        await data.push(OWNER, { ...emptyPlan(), goalTrackerUpserts: [pulled.goalTrackers.tracker], goalUpserts: Object.values(pulled.goals), goalCheckInUpserts: [pulled.goalCheckIns.check] });
        const args = rpc.mock.calls[0][1];
        expect(Object.keys(args)).toHaveLength(47);
        expect(args.p_goal_tracker_upserts).toEqual(rows.goal_trackers);
        expect(args.p_goal_upserts).toEqual(rows.goals);
        expect(args.p_goal_check_in_upserts).toEqual(rows.goal_check_ins);
        expect(args.p_goal_tracker_tombstones).toBeNull(); expect(args.p_goal_tombstones).toBeNull(); expect(args.p_goal_check_in_tombstones).toBeNull();
    });
    it.each([
        ["goal_trackers", { ...rows.goal_trackers[0], cadence_anchor_at: "2026-02-30" }],
        ["goal_trackers", { ...rows.goal_trackers[0], cadence: { kind: "every-n-weeks", weekday: 0, intervalWeeks: 0 } }],
        ["goal_trackers", { ...rows.goal_trackers[0], project_id: 1 }],
        ["goals", { ...rows.goals[0], metric: { ...goal.metric, current: "2" } }],
        ["goals", { ...rows.goals[0], lifecycle: "deleted" }],
        ["goals", { ...goalRow, project_link_mode: "inherit" }],
        ["goals", { ...goalRow, project_link_mode: "none" }],
        ["goals", { ...goalRow, project_id: null }],
        ["goals", { ...goalRow, project_link_mode: "unknown", project_id: null }],
        ["goals", { ...goalRow, project_link_mode: undefined }],
        ["goal_check_ins", { ...rows.goal_check_ins[0], planned: [{ text: "Review", dueDate: "2026-02-30" }] }],
        ["goal_check_ins", { ...rows.goal_check_ins[0], evidence_task_ids: [3] }],
        ["goal_check_ins", { ...rows.goal_check_ins[0], updated_at: "bad" }],
    ])("rejects malformed remote rows from %s", async (table, row) => {
        const client = pullClient(undefined, { ...rows, [table as string]: [row] });
        await expect(new SupabaseDataAccess(client).pull(OWNER)).rejects.toThrow("invalid row");
    });
});


describe("to-do description pulls", () => {
    it.each([undefined, "", "  Notes\nDetails  "])("accepts descriptions and legacy rows: %j", async (description) => {
        const todo = TD("legacy");
        const row = { id: todo.id, title: todo.title, rule: todo.rule, due_date: todo.dueDate,
            estimate: 1, current_task_id: null, position: 2, is_archived: false,
            created_at: todo.createdAt, updated_at: todo.updatedAt,
            ...(description === undefined ? {} : { description }) };
        const data = new SupabaseDataAccess(pullClient({ work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4 }, { todos: [row] }));
        expect((await data.pull(OWNER)).todos.legacy.value.description).toBe(description?.trim() ?? "");
    });
});


describe("pomodoro log window transport", () => {
    it.each(["2026-01-01T00:00:00.123Z", null, undefined, 123])("maps pulled identity %j", async (identity) => {
        const row = { id: "log", task_id: "task", duration_minutes: 25, finished_at: "2026-01-01T00:25:00.000Z",
            was_break: false, break_skipped: false, ...(identity === undefined ? {} : { work_window_id: identity }) };
        const pulled = await new SupabaseDataAccess(pullClient({ work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4 }, { pomodoro_logs: [row] })).pull(OWNER);
        expect(pulled.logs.log.work_window_id).toBe(typeof identity === "string" ? identity : null);
    });

    it("sends the window identity in staged log upserts", async () => {
        const { client, rpc } = mockClient();
        const log = { id: "log", task_id: "task", duration_minutes: 25, finished_at: "2026-01-01T00:25:00.000Z",
            was_break: false, break_skipped: false, work_window_id: "2026-01-01T00:00:00.123Z" };
        await new SupabaseDataAccess(client).push(OWNER, { ...emptyPlan(), logUpserts: [log] });
        expect(rpc).toHaveBeenCalledWith("apply_staged_sync", expect.objectContaining({ p_log_upserts: [log] }));
        expect(rpc.mock.calls[0][1].p_log_upserts[0]).not.toBe(log);
    });
});

describe("energy remote transport", () => {
    const row = () => canonicalizeTimestampFields(composeEnergyEntry({ workWindowId: "2026-11-15T10:00:00.000Z",
        prefill: { energy: 4, clarity: 3 }, explicit: { caffeine: true }, now: "2026-11-15T10:00:00.000Z" }), VALUE_TIMESTAMP_FIELDS.energyEntry);
    it("drops malformed energy siblings without rejecting the pull or changing other domains", async () => {
        const valid = row();
        const habit = H("energy-sibling-habit");
        const remote = new SupabaseDataAccess(pullClient(undefined, {
            energy_sessions: [valid, { ...valid, work_window_id: "" },
                { ...valid, work_window_id: "2026-11-15T11:00:00.000Z", energy: 7 }],
            habits: [{ id: habit.id, name: habit.name, description: habit.description, color: habit.color,
                frequency: habit.frequency, position: habit.position, is_archived: habit.isArchived,
                created_at: habit.createdAt, updated_at: habit.updatedAt }],
        }));
        const snapshot = await remote.pull(OWNER);
        expect(snapshot.energyEntries).toEqual({
            [valid.work_window_id]: { value: valid, updatedAt: valid.updated_at },
        });
        expect(snapshot.habits).toEqual({ [habit.id]: {
            value: canonicalizeTimestampFields(habit, VALUE_TIMESTAMP_FIELDS.habit),
            updatedAt: canonicalTimestamp(habit.updatedAt),
        } });
    });
    it.each([
        { work_window_id: null }, { clarity: 6 }, { caffeine: "false" },
        { energy_carried: null }, { clarity_carried: 0 }, { created_at: null }, { updated_at: 123 },
    ])("drops an energy row with invalid fields: %j", async patch => {
        const valid = row();
        const remote = new SupabaseDataAccess(pullClient(undefined, {
            energy_sessions: [valid, { ...valid, work_window_id: "2026-11-15T11:00:00.000Z", ...patch }],
        }));
        expect((await remote.pull(OWNER)).energyEntries).toEqual({
            [valid.work_window_id]: { value: valid, updatedAt: valid.updated_at },
        });
    });
    it.each([
        ["energy", null], ["clarity", null], ["energy_carried", false], ["clarity_carried", false],
    ] as const)("normalizes missing %s before validating each energy row", async (field, fallback) => {
        const valid = row();
        const raw = { ...valid, work_window_id: "2026-11-15T11:00:00.000Z", [field]: undefined };
        const remote = new SupabaseDataAccess(pullClient(undefined, { energy_sessions: [valid, raw] }));
        expect((await remote.pull(OWNER)).energyEntries).toEqual({
            [valid.work_window_id]: { value: valid, updatedAt: valid.updated_at },
            [raw.work_window_id]: { value: { ...raw, [field]: fallback }, updatedAt: raw.updated_at },
        });
    });
    it("retains valid null energy ratings", async () => {
        const valid = { ...row(), energy: null, clarity: null, energy_carried: false, clarity_carried: false };
        const remote = new SupabaseDataAccess(pullClient(undefined, { energy_sessions: [valid] }));
        expect((await remote.pull(OWNER)).energyEntries).toEqual({
            [valid.work_window_id]: { value: valid, updatedAt: valid.updated_at },
        });
    });
    it("sends column-named energy upserts and null for an empty batch", async () => {
        const { client, rpc } = mockClient();
        const remote = new SupabaseDataAccess(client);
        await remote.push(OWNER, { ...emptyPlan(), energyUpserts: [{ value: row(), updatedAt: "2026-11-15T11:00:00.000Z" }] });
        expect(rpc).toHaveBeenLastCalledWith("apply_staged_sync", expect.objectContaining({
            p_energy_upserts: [{ ...row(), updated_at: "2026-11-15T11:00:00.000Z" }],
        }));
        await remote.push(OWNER, emptyPlan());
        expect(rpc).toHaveBeenLastCalledWith("apply_staged_sync", expect.objectContaining({ p_energy_upserts: null }));
    });
    it("keys remote rows by work_window_id, normalizing missing ratings and provenance", async () => {
        const raw = { ...row(), energy: undefined, clarity: null, energy_carried: undefined, clarity_carried: undefined };
        const remote = new SupabaseDataAccess(pullClient(undefined, { energy_sessions: [raw] }));
        expect((await remote.pull(OWNER)).energyEntries).toEqual({
            [raw.work_window_id]: { value: { ...row(), energy: null, clarity: null, energy_carried: false, clarity_carried: false }, updatedAt: raw.updated_at },
        });
    });
    it.each([{ energy: "3" }, { energy: 0 }, { clarity: 2.5 }, { caffeine: undefined }, { energy_carried: 1 }])(
        "drops a malformed energy row while preserving its valid sibling for %j", async patch => {
            const valid = row();
            const remote = new SupabaseDataAccess(pullClient(undefined, {
                energy_sessions: [valid, { ...valid, work_window_id: "2026-11-15T11:00:00.000Z", ...patch }],
            }));
            expect((await remote.pull(OWNER)).energyEntries).toEqual({
                [valid.work_window_id]: { value: valid, updatedAt: valid.updated_at },
            });
        });
});

describe("staged sync push outcome", () => {
    const T = "2026-01-02T00:00:00.000Z";
    const sourceBlock = /const PUSH_OUTCOME_ENTITIES[^=]*=\s*\{([\s\S]*?)\n\};/.exec(
        readFileSync(resolve(process.cwd(), "src/lib/data/SupabaseDataAccess.ts"), "utf8"),
    )?.[1] ?? "";
    const SOURCE_ENTITIES = [...new Set(
        [...sourceBlock.matchAll(/^\s{4}([a-z_]+):/gm)].map((match) => match[1]),
    )].sort();
    const SQL_ENTITIES = [...new Set(
        [...readFileSync(
            resolve(process.cwd(), "supabase/migrations/20261214000000_pm_records.sql"),
            "utf8",
        ).matchAll(/staged_sync_(?:entry|failure)\('([a-z_]+)'/g)].map((match) => match[1]),
    )].sort();

    /** A plan that sends one record the named server entity can report on. */
    function planSending(entity: string): { plan: PushPlan; id: string; key: string } {
        const id = `id-${entity}`;
        const plan = emptyPlan() as unknown as Record<string, unknown>;
        const valueRow = { value: { id }, updatedAt: T };
        const keys: Record<string, string> = {
            tasks: "taskUpserts",
            pomodoro_logs: "logUpserts",
            habits: "habitUpserts",
            habit_completions: "habitCompletionUpserts",
            todos: "todoUpserts",
            todo_completions: "todoCompletionUpserts",
            settings: "settings",
            timer_state: "timerState",
            pm_state: "pmState",
            pm_project: "pmState",
            pm_task: "pmState",
            pet_profiles: "petProfile",
            pet_activity_records: "petActivityUpserts",
            pet_schedule_items: "petScheduleUpserts",
            pet_nap_records: "petNapUpserts",
            pet_weight_entries: "petWeightUpserts",
            pet_training_skills: "petTrainingSkillUpserts",
            pet_fixations: "petFixationUpserts",
            pet_notable_events: "petNotableEventUpserts",
            goal_trackers: "goalTrackerUpserts",
            goals: "goalUpserts",
            goal_check_ins: "goalCheckInUpserts",
            energy_sessions: "energyUpserts",
        };
        switch (entity) {
            case "tasks": plan.taskUpserts = [valueRow]; break;
            case "pomodoro_logs": plan.logUpserts = [{ id }]; break;
            case "habits": plan.habitUpserts = [valueRow]; break;
            case "habit_completions": plan.habitCompletionUpserts = [{ id }]; break;
            case "todos": plan.todoUpserts = [valueRow]; break;
            case "todo_completions": plan.todoCompletionUpserts = [{ id }]; break;
            case "settings":
            case "timer_state":
            case "pm_state": plan[entity === "settings" ? "settings" : entity === "timer_state" ? "timerState" : "pmState"] = valueRow; break;
            case "pm_project":
            case "pm_task":
                plan.pmState = { value: { [entity === "pm_project" ? "projects" : "tasks"]: { [id]: { id } } }, updatedAt: T };
                break;
            case "pet_profiles": plan.petProfile = valueRow; break;
            case "pet_activity_records": plan.petActivityUpserts = [valueRow]; break;
            case "pet_schedule_items": plan.petScheduleUpserts = [valueRow]; break;
            case "pet_nap_records": plan.petNapUpserts = [valueRow]; break;
            case "pet_weight_entries": plan.petWeightUpserts = [valueRow]; break;
            case "pet_training_skills": plan.petTrainingSkillUpserts = [valueRow]; break;
            case "pet_fixations": plan.petFixationUpserts = [valueRow]; break;
            case "pet_notable_events": plan.petNotableEventUpserts = [valueRow]; break;
            case "goal_trackers": plan.goalTrackerUpserts = [valueRow]; break;
            case "goals": plan.goalUpserts = [valueRow]; break;
            case "goal_check_ins": plan.goalCheckInUpserts = [valueRow]; break;
            case "energy_sessions": plan.energyUpserts = [{ value: { id, work_window_id: id }, updatedAt: T }]; break;
        }
        return { plan: plan as unknown as PushPlan, id, key: keys[entity] };
    }

    it("covers exactly the entity strings the staged-sync SQL can emit", () => {
        expect(SOURCE_ENTITIES).toEqual(SQL_ENTITIES);
    });

    it.each(SOURCE_ENTITIES)("parses a push outcome for %s", (entity) => {
        const { plan, id, key } = planSending(entity);
        expect(parsePushOutcome({ rejected_older: [{ entity, id }], failed: [] }, plan)).toEqual({
            rejectedOlder: [{ entity: key, id }],
            failed: [],
        });
    });

    function outcomePlan(): PushPlan {
        return {
            ...emptyPlan(),
            taskUpserts: [{ value: { id: "t1", name: "A", target_pomodoros: 1, completed_pomodoros: 0, created_at: "2026-01-01T00:00:00.000Z", completed_at: null, break_skips: 0, archived: false }, updatedAt: "2026-01-02T00:00:00.000Z" }],
            taskTombstones: [{ id: "t2", deletedAt: "2026-01-02T00:00:00.000Z" }],
            habitUpserts: [{ value: H("h1"), updatedAt: "2026-01-02T00:00:00.000Z" }],
            energyUpserts: [{ value: composeEnergyEntry({ workWindowId: "2026-01-02T00:00:00.000Z", prefill: { energy: 3, clarity: 3 }, explicit: {}, now: "2026-01-02T00:00:00.000Z" }), updatedAt: "2026-01-02T00:00:00.000Z" }],
            settings: { value: { ...defaultAppState().settings }, updatedAt: "2026-01-02T00:00:00.000Z" },
        };
    }
    async function pushWith(data: unknown, plan = outcomePlan()) {
        const { client, rpc } = mockClient();
        rpc.mockResolvedValue({ data, error: null });
        return new SupabaseDataAccess(client).push(OWNER, plan);
    }

    it("parses an all-accepted response into empty lists", async () => {
        await expect(pushWith({ rejected_older: [], failed: [] })).resolves.toEqual({ rejectedOlder: [], failed: [] });
    });

    it("maps each server entity onto the acknowledgement key of the list its id was sent in", async () => {
        await expect(pushWith({
            rejected_older: [{ entity: "tasks", id: "t1" }, { entity: "tasks", id: "t2" }, { entity: "settings", id: OWNER }],
            failed: [
                { entity: "habits", id: "h1", reason: "check_violation" },
                { entity: "energy_sessions", id: "2026-01-02T00:00:00.000Z", reason: "invalid_value" },
            ],
        })).resolves.toEqual({
            rejectedOlder: [
                { entity: "taskUpserts", id: "t1" },
                { entity: "taskTombstones", id: "t2" },
                { entity: "settings", id: OWNER },
            ],
            failed: [
                { entity: "habitUpserts", id: "h1", reason: "check_violation" },
                { entity: "energyUpserts", id: "2026-01-02T00:00:00.000Z", reason: "invalid_value" },
            ],
        });
    });

    it.each([
        ["a missing body", null],
        ["a non-object body", "ok"],
        ["a list body", []],
        ["a missing rejected_older list", { failed: [] }],
        ["a missing failed list", { rejected_older: [] }],
        ["a non-list failed value", { rejected_older: [], failed: {} }],
        ["an element without an id", { rejected_older: [{ entity: "tasks" }], failed: [] }],
        ["a non-string id", { rejected_older: [{ entity: "tasks", id: 1 }], failed: [] }],
        ["a failed element without a reason", { rejected_older: [], failed: [{ entity: "tasks", id: "t1" }] }],
        ["an unknown entity", { rejected_older: [{ entity: "projects", id: "t1" }], failed: [] }],
        ["an inherited property name as entity", { rejected_older: [{ entity: "constructor", id: "t1" }], failed: [] }],
        ["an id the plan never sent", { rejected_older: [], failed: [{ entity: "tasks", id: "t9", reason: "unknown" }] }],
        ["a singleton the plan never sent", { rejected_older: [{ entity: "pm_state", id: OWNER }], failed: [] }],
    ])("throws a transport error on %s instead of treating it as all accepted", async (_label, data) => {
        await expect(pushWith(data)).rejects.toThrow(/apply_staged_sync returned a malformed response/);
    });
});

describe("transport failure classification", () => {
    /** The `pull` failure for one table's PostgREST response. */
    function pullFailure(error: { code: string; message: string }, status: number): Promise<unknown> {
        const data = new SupabaseDataAccess(pullClient(null, {}, { todos: error }, undefined, { todos: status }));
        return data.pull(OWNER);
    }

    it.each([
        ["a fetch TypeError", { code: "", message: "TypeError: fetch failed" }, 0, "network"],
        ["a FetchError", { code: "", message: "FetchError: request to /rest/v1/todos failed" }, 0, "network"],
        ["a 502 proxy failure", { code: "", message: "Bad Gateway" }, 502, "network"],
        ["a 503 service restart", { code: "", message: "Service Unavailable" }, 503, "network"],
        ["a 504 gateway timeout", { code: "", message: "Gateway Timeout" }, 504, "network"],
        ["a 520 Cloudflare failure", { code: "", message: "Web server is down" }, 520, "network"],
    ])("classifies %s as a network failure", async (_label, error, status, kind) => {
        const failure = pullFailure(error, status);
        await expect(failure).rejects.toBeInstanceOf(DataAccessNetworkError);
        await expect(failure).rejects.toMatchObject({ name: "DataAccessNetworkError", kind });
    });

    it.each([
        ["a 521 origin-down failure", 521],
        ["a 522 connection-timed-out failure", 522],
        ["a 523 origin-unreachable failure", 523],
        ["a 524 TLS-handshake failure", 524],
        ["a 530 origin-DNS failure", 530],
    ])("treats %s as a transport failure", async (_label, status) => {
        // The message carries no fetch marker: the status alone has to classify it.
        const failure = pullFailure({ code: "", message: `Cloudflare ${status}` }, status);
        await expect(failure).rejects.toBeInstanceOf(DataAccessNetworkError);
        await expect(failure).rejects.toMatchObject({ name: "DataAccessNetworkError", kind: "network" });
    });

    it.each([500, 501])("keeps a %i response as a permanent error", async (status) => {
        const failure = pullFailure({ code: "", message: "Internal Server Error" }, status);
        await expect(failure).rejects.toThrow("Supabase todos query failed: Internal Server Error");
        await expect(failure).rejects.not.toBeInstanceOf(DataAccessNetworkError);
    });

    it("reports an offline browser before a Cloudflare status", async () => {
        const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
        try {
            await expect(pullFailure({ code: "", message: "Cloudflare 522" }, 522)).rejects.toMatchObject({
                kind: "offline",
            });
        } finally {
            onLine.mockRestore();
        }
    });

    it("classifies a request that outlived the limit as a timeout", async () => {
        const failure = pullFailure({ code: "", message: `AbortError: ${requestTimeoutMessage()}` }, 0);
        await expect(failure).rejects.toBeInstanceOf(DataAccessNetworkError);
        await expect(failure).rejects.toMatchObject({ kind: "timeout" });
    });

    it("does not classify a caller-initiated abort as a timeout", async () => {
        const failure = pullFailure({ code: "", message: "AbortError: The user aborted a request." }, 0);
        await expect(failure).rejects.toBeInstanceOf(DataAccessNetworkError);
        await expect(failure).rejects.toMatchObject({ kind: "network" });
    });

    it("classifies every failure as offline while the browser reports no connection", async () => {
        const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
        try {
            const failure = pullFailure({ code: "", message: "TypeError: Failed to fetch" }, 0);
            await expect(failure).rejects.toMatchObject({ kind: "offline" });

            // Even a request that ran into the limit is offline first.
            await expect(pullFailure({ code: "", message: `AbortError: ${requestTimeoutMessage()}` }, 0))
                .rejects.toMatchObject({ kind: "offline" });
            expect(onLine).toHaveBeenCalled();
        } finally {
            onLine.mockRestore();
        }
    });

    it.each([
        ["an expired JWT", { code: "PGRST303", message: "JWT expired" }, 401],
        ["a missing JWT claim", { code: "PGRST301", message: "No JWT found" }, 400],
        ["an unauthorized response", { code: "", message: "Unauthorized" }, 401],
    ])("classifies %s as an expired login token", async (_label, error, status) => {
        const failure = pullFailure(error, status);
        await expect(failure).rejects.toBeInstanceOf(DataAccessAuthError);
        await expect(failure).rejects.toMatchObject({
            name: "DataAccessAuthError",
            code: "DATA_ACCESS_TOKEN_EXPIRED",
        });
    });

    it("keeps the future-dated-JWT mapping on the timing error", async () => {
        const failure = pullFailure({ code: "PGRST303", message: "JWT issued at future" }, 400);
        await expect(failure).rejects.toBeInstanceOf(DataAccessJwtTimingError);
        await expect(failure).rejects.toThrow(
            "Supabase todos query failed: JWT issued at future (code=PGRST303)",
        );
    });

    it("leaves a server verdict as a plain, permanent error", async () => {
        const failure = pullFailure({ code: "23514", message: "new row violates check constraint" }, 400);
        await expect(failure).rejects.toThrow(
            "Supabase todos query failed: new row violates check constraint (code=23514)",
        );
        await expect(failure).rejects.not.toBeInstanceOf(DataAccessNetworkError);
    });

    it("passes the RPC response status into the classification", async () => {
        const rpc = vi.fn().mockResolvedValue({
            data: null,
            error: { code: "", message: "TypeError: fetch failed" },
            status: 0,
        });
        const client = {
            auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: OWNER } } }, error: null }) },
            from: vi.fn(),
            rpc,
        } as unknown as SupabaseClient;

        const failure = new SupabaseDataAccess(client).push(OWNER, emptyPlan());
        await expect(failure).rejects.toBeInstanceOf(DataAccessNetworkError);
        await expect(failure).rejects.toMatchObject({ kind: "network" });
    });
});

describe("session failures", () => {
    function authClient(overrides: Record<string, unknown>): SupabaseClient {
        return { auth: overrides } as unknown as SupabaseClient;
    }

    it("reports a network failure while refreshing as a network error, not a refresh failure", async () => {
        const client = authClient({
            refreshSession: vi.fn().mockResolvedValue({
                data: { session: null },
                error: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 },
            }),
        });

        const failure = new SupabaseDataAccess(client).refreshSession(OWNER);
        await expect(failure).rejects.toBeInstanceOf(DataAccessNetworkError);
        await expect(failure).rejects.toMatchObject({ kind: "network" });
    });

    it("reports a 5xx auth refresh as a network error", async () => {
        const client = authClient({
            refreshSession: vi.fn().mockResolvedValue({
                data: { session: null },
                error: { name: "AuthRetryableFetchError", message: "Service Unavailable", status: 503 },
            }),
        });

        await expect(new SupabaseDataAccess(client).refreshSession(OWNER))
            .rejects.toMatchObject({ name: "DataAccessNetworkError", kind: "network" });
    });

    it("reports a refresh that ran into the limit as a timeout", async () => {
        const client = authClient({
            refreshSession: vi.fn().mockResolvedValue({
                data: { session: null },
                error: { name: "AuthRetryableFetchError", message: requestTimeoutMessage(), status: 0 },
            }),
        });

        await expect(new SupabaseDataAccess(client).refreshSession(OWNER))
            .rejects.toMatchObject({ name: "DataAccessNetworkError", kind: "timeout" });
    });

    it("keeps DATA_ACCESS_REFRESH_FAILED for a refused refresh", async () => {
        const client = authClient({
            refreshSession: vi.fn().mockResolvedValue({
                data: { session: null },
                error: { name: "AuthApiError", message: "Invalid Refresh Token", status: 400 },
            }),
        });

        await expect(new SupabaseDataAccess(client).refreshSession(OWNER)).rejects.toMatchObject({
            name: "DataAccessAuthError",
            code: "DATA_ACCESS_REFRESH_FAILED",
        });
    });

    it("reports a network failure while reading the session as a network error", async () => {
        const client = authClient({
            getSession: vi.fn().mockResolvedValue({
                data: { session: null },
                error: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 },
            }),
        });

        const failure = new SupabaseDataAccess(client).pull(OWNER);
        await expect(failure).rejects.toBeInstanceOf(DataAccessNetworkError);
        await expect(failure).rejects.toMatchObject({ kind: "network" });
    });

    it("reports an offline session read as offline, never as a missing session", async () => {
        vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
        const client = authClient({
            getSession: vi.fn().mockResolvedValue({
                data: { session: null },
                error: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 },
            }),
        });

        const failure = new SupabaseDataAccess(client).pull(OWNER);
        await expect(failure).rejects.toMatchObject({ name: "DataAccessNetworkError", kind: "offline" });
        await expect(failure).rejects.not.toMatchObject({ name: "DataAccessAuthError" });
    });
});

describe("request limit", () => {
    it("turns a request that outlives the 20 s limit into a timeout", async () => {
        vi.useFakeTimers();
        try {
            // A hung socket: the request never settles on its own.
            const hangingFetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
            const client = createClient("https://worktime.test", "anon-key", {
                auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
                global: { fetch: createSupabaseFetch(hangingFetch, SUPABASE_REQUEST_TIMEOUT_MS) },
            });
            vi.spyOn(client.auth, "getSession").mockResolvedValue({
                data: { session: { access_token: "token", user: { id: OWNER } } },
                error: null,
            } as never);

            const failure = new SupabaseDataAccess(client).pull(OWNER);
            const assertion = expect(failure).rejects.toMatchObject({
                name: "DataAccessNetworkError",
                kind: "timeout",
            });

            await vi.advanceTimersByTimeAsync(SUPABASE_REQUEST_TIMEOUT_MS - 1);
            expect(hangingFetch).toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);

            await assertion;
        } finally {
            vi.useRealTimers();
        }
    });

    it("turns a response body that stalls after its headers into a timeout", async () => {
        vi.useFakeTimers();
        try {
            // Headers arrive immediately; the body never does.
            const stalledFetch = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start() {} }), {
                status: 200,
            })) as unknown as typeof fetch;
            const client = createClient("https://worktime.test", "anon-key", {
                auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
                global: { fetch: createSupabaseFetch(stalledFetch, SUPABASE_REQUEST_TIMEOUT_MS) },
            });
            vi.spyOn(client.auth, "getSession").mockResolvedValue({
                data: { session: { access_token: "token", user: { id: OWNER } } },
                error: null,
            } as never);

            const failure = new SupabaseDataAccess(client).pull(OWNER);
            const assertion = expect(failure).rejects.toMatchObject({
                name: "DataAccessNetworkError",
                kind: "timeout",
            });

            await vi.advanceTimersByTimeAsync(SUPABASE_REQUEST_TIMEOUT_MS - 1);
            expect(stalledFetch).toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);

            await assertion;
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("applyGoalCadenceEdit transport (F-006)", () => {
    const checkIn = createGoalCheckIn({ goalId: "00000000-0000-4000-8000-000000000002", periodStart: "2026-11-01", did: "Did" }, new Date("2026-11-02T00:00:00.000Z"), "00000000-0000-4000-8000-00000000000a");
    const request = {
        trackerId: "00000000-0000-4000-8000-000000000003",
        cadence: { kind: "monthly-weekday" as const, weekday: 0 as const },
        cadenceAnchorAt: "2026-11-01" as const,
        updatedAt: "2026-12-01T00:00:00.000000Z",
        expectedCheckIns: [{ id: checkIn.id, periodStart: "2026-11-08" as const, updatedAt: "2026-11-09T00:00:00.000000Z" }],
        checkInUpserts: [{ value: checkIn, updatedAt: "2026-12-01T00:00:00.000000Z" }],
        checkInDeletes: ["00000000-0000-4000-8000-00000000000b"],
    };

    it("sends the operation with snake_case Check-in rows and reads an applied result", async () => {
        const { client, rpc } = mockClient();
        rpc.mockResolvedValueOnce({ data: { status: "applied", tracker_updated_at: "2026-12-01T00:00:00+00:00" }, error: null });
        const outcome = await new SupabaseDataAccess(client).applyGoalCadenceEdit(OWNER, request);
        expect(outcome).toEqual({ status: "applied", trackerUpdatedAt: canonicalTimestamp("2026-12-01T00:00:00.000Z") });
        expect(rpc).toHaveBeenCalledWith("apply_goal_cadence_edit", {
            p_tracker_id: request.trackerId,
            p_cadence: request.cadence,
            p_cadence_anchor_at: "2026-11-01",
            p_updated_at: request.updatedAt,
            p_expected_check_ins: [{ id: checkIn.id, period_start: "2026-11-08", updated_at: "2026-11-09T00:00:00.000000Z" }],
            p_check_in_upserts: [expect.objectContaining({ id: checkIn.id, goal_id: checkIn.goalId, period_start: "2026-11-01", did: "Did", updated_at: "2026-12-01T00:00:00.000000Z" })],
            p_check_in_deletes: ["00000000-0000-4000-8000-00000000000b"],
        });
    });

    it("reports a stale review and rejects an unexpected reply", async () => {
        const { client, rpc } = mockClient();
        rpc.mockResolvedValueOnce({ data: { status: "stale" }, error: null });
        await expect(new SupabaseDataAccess(client).applyGoalCadenceEdit(OWNER, request)).resolves.toEqual({ status: "stale" });
        rpc.mockResolvedValueOnce({ data: { status: "odd" }, error: null });
        await expect(new SupabaseDataAccess(client).applyGoalCadenceEdit(OWNER, request)).rejects.toThrow("unexpected result");
    });
});
