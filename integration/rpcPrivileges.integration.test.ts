import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { createLocalUser, localSupabaseConfig } from "../tests/supabase/localSupabase";

function anonymousClient(): SupabaseClient {
    const config = localSupabaseConfig();
    return createClient(config.url, config.anonKey, {
        auth: { autoRefreshToken: false, persistSession: false },
    });
}

async function expectPermissionDenied(request: PromiseLike<{ error: { code?: string; message: string } | null }>): Promise<void> {
    const { error } = await request;
    expect(error).toMatchObject({ code: "42501" });
    expect(error?.message).toMatch(/permission denied for function/i);
}

describe("Project Manager record privileges", () => {
    it.each(["pm_projects", "pm_tasks"])("limits %s to its owner", async (table) => {
        const owner = await createLocalUser();
        const other = await createLocalUser();
        try {
            const row = { owner_id: owner.userId, id: "shared", data: {}, updated_at: "2026-01-01T00:00:00Z" };
            const anon = anonymousClient();
            expect((await anon.from(table).select("*")).error?.code).toBe("42501");
            expect((await anon.from(table).insert(row)).error?.code).toBe("42501");
            await owner.client.from(table).insert(row).throwOnError();
            expect((await other.client.from(table).insert({ ...row, id: "other" })).error?.code).toBe("42501");
            const foreign = other.client.from(table);
            expect((await foreign.select("*").throwOnError()).data).toEqual([]);
            expect((await other.client.from(table).update({ deleted_at: row.updated_at }).eq("id", row.id).select().throwOnError()).data).toEqual([]);
            expect((await other.client.from(table).delete().eq("id", row.id).select().throwOnError()).data).toEqual([]);
            expect((await owner.client.from(table).select("id,deleted_at").single().throwOnError()).data).toEqual({ id: row.id, deleted_at: null });
            await owner.client.from(table).update({ deleted_at: row.updated_at }).eq("id", row.id).select().single().throwOnError();
            await owner.client.from(table).delete().eq("id", row.id).select().single().throwOnError();
        } finally {
            await Promise.all([owner.cleanup(), other.cleanup()]);
        }
    });
});

describe("security-definer RPC privileges", () => {
    it("denies anonymous staged sync calls", async () => {
        const client = anonymousClient();
        await expectPermissionDenied(client.rpc("apply_staged_sync", {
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
            p_pet_activity_upserts: null,
            p_pet_activity_tombstones: null,
            p_pet_profile_upsert: null,
            p_pet_profile_tombstone: null,
            p_pet_schedule_upserts: null,
            p_pet_schedule_tombstones: null,
            p_pet_nap_upserts: null,
            p_pet_nap_tombstones: null,
            p_pet_weight_upserts: null,
            p_pet_weight_tombstones: null,
            p_pet_training_skill_upserts: null,
            p_pet_training_skill_tombstones: null,
            p_pet_fixation_upserts: null,
            p_pet_fixation_tombstones: null,
            p_pet_notable_event_upserts: null,
            p_pet_notable_event_tombstones: null,
            p_settings_data: null,
            p_settings_updated_at: null,
            p_timer_data: null,
            p_timer_updated_at: null,
            p_timer_new_generation: false,
            p_pm_project_upserts: null,
            p_pm_task_upserts: null,
            p_pm_project_tombstones: null,
            p_pm_task_tombstones: null,
            p_pm_meta: null,
            p_pm_meta_updated_at: null,
            p_goal_tracker_upserts: null,
            p_goal_tracker_tombstones: null,
            p_goal_upserts: null,
            p_goal_tombstones: null,
            p_goal_check_in_upserts: null,
            p_goal_check_in_tombstones: null,
            p_full_wipe: false,
            p_energy_upserts: null,
        }));
    });

    it("denies anonymous transition persistence calls", async () => {
        const client = anonymousClient();
        await expectPermissionDenied(client.rpc("persist_transition", {
            p_tasks: null,
            p_logs: null,
            p_settings: null,
            p_timer_data: null,
            p_timer_new_generation: false,
            p_timer_updated_at: null,
        }));
    });

    it("denies anonymous timer completion calls", async () => {
        const client = anonymousClient();
        await expectPermissionDenied(client.rpc("complete_timer", {
            p_expected_timer: null,
            p_timer_data: null,
            p_log: null,
            p_task: null,
        }));
    });

    it("denies anonymous Shortcut credential writes", async () => {
        const client = anonymousClient();
        await expectPermissionDenied(client.rpc("save_shortcut_settings", {
            p_shortcut_token: "not-authorized",
            p_team_name: "Not Authorized",
            p_included_statuses: ["In Dev"],
            p_default_project_id: null,
        }));
    });

    it("denies anonymous Shortcut preference writes", async () => {
        const client = anonymousClient();
        await expectPermissionDenied(client.rpc("update_shortcut_preferences", {
            p_team_name: "Not Authorized",
            p_included_statuses: ["In Dev"],
            p_default_project_id: null,
        }));
    });

    it("denies anonymous Google Calendar preference writes", async () => {
        const client = anonymousClient();
        await expectPermissionDenied(client.rpc("update_google_calendar_preferences", {
            p_connection_id: "00000000-0000-0000-0000-000000000000",
            p_selected_calendar_ids: ["primary"],
        }));
    });

    it("denies anonymous Linear credential writes", async () => {
        await expectPermissionDenied(anonymousClient().rpc("save_linear_settings", {
            p_linear_token: "not-authorized", p_team_key: null,
            p_included_statuses: [], p_default_project_id: null,
        }));
    });

    it("denies anonymous Linear preference writes", async () => {
        await expectPermissionDenied(anonymousClient().rpc("update_linear_preferences", {
            p_team_key: null, p_included_statuses: [], p_default_project_id: null,
        }));
    });

    it("denies anonymous Google Calendar credential writes", async () => {
        const client = anonymousClient();
        await expectPermissionDenied(client.rpc("save_google_calendar_connection", {
            p_owner_id: "00000000-0000-0000-0000-000000000000",
            p_connection_id: null,
            p_google_account_id: "not-authorized",
            p_google_account_email: null,
            p_primary_calendar_id: null,
            p_refresh_token: "not-authorized",
            p_scope_level: "readonly",
        }));
    });

    it("denies anonymous GitHub credential writes", async () => {
        const client = anonymousClient();
        await expectPermissionDenied(client.rpc("save_github_settings", {
            p_token: "not-authorized",
            p_github_username: "not-authorized",
        }));
    });

    it("denies anonymous Google target changes and connection deletion", async () => {
        await expectPermissionDenied(anonymousClient().rpc("set_google_calendar_scheduling_connection", { p_connection_id: "00000000-0000-0000-0000-000000000000" }));
        await expectPermissionDenied(anonymousClient().rpc("delete_google_calendar_connections", { p_owner_id: "00000000-0000-0000-0000-000000000000", p_connection_id: null }));
    });

    it("denies anonymous GitHub repository preference writes", async () => {
        const client = anonymousClient();
        await expectPermissionDenied(client.rpc("update_github_repo_preferences", {
            p_full_name: "acme/worktime",
            p_selected: true,
            p_project_id: null,
            p_label_filter: null,
            p_include_closed: false,
        }));
    });
});
