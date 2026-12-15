-- The composite primary keys also index each owner for paged reads.
create table public.pm_projects (
    owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
    id text not null,
    data jsonb not null,
    updated_at timestamptz not null,
    deleted_at timestamptz,
    primary key (owner_id, id)
);

alter table public.pm_projects enable row level security;
create policy pm_projects_owner on public.pm_projects for all to authenticated
    using (owner_id = auth.uid()) with check (owner_id = auth.uid());
revoke all on table public.pm_projects from public, anon;
grant select, insert, update, delete on table public.pm_projects to authenticated;

create table public.pm_tasks (
    owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
    id text not null,
    data jsonb not null,
    updated_at timestamptz not null,
    deleted_at timestamptz,
    primary key (owner_id, id)
);

alter table public.pm_tasks enable row level security;
create policy pm_tasks_owner on public.pm_tasks for all to authenticated
    using (owner_id = auth.uid()) with check (owner_id = auth.uid());
revoke all on table public.pm_tasks from public, anon;
grant select, insert, update, delete on table public.pm_tasks to authenticated;

do $move$
begin
    lock table public.pm_state in share row exclusive mode;

    insert into public.pm_projects (owner_id, id, data, updated_at)
    select s.owner_id, e.key, e.value, coalesce((e.value ->> 'updatedAt')::timestamptz, s.updated_at)
    from public.pm_state s
    cross join lateral jsonb_each(s.data -> 'projects') e
    on conflict (owner_id, id) do nothing;

    if exists (
        select from public.pm_state s
        cross join lateral jsonb_object_keys(s.data -> 'projects') k(id)
        where not exists (select from public.pm_projects r where r.owner_id = s.owner_id and r.id = k.id)
    ) then
        raise exception 'Incomplete migration of pm_projects';
    end if;

    insert into public.pm_tasks (owner_id, id, data, updated_at)
    select s.owner_id, e.key, e.value, coalesce((e.value ->> 'updatedAt')::timestamptz, s.updated_at)
    from public.pm_state s
    cross join lateral jsonb_each(s.data -> 'tasks') e
    on conflict (owner_id, id) do nothing;

    if exists (
        select from public.pm_state s
        cross join lateral jsonb_object_keys(s.data -> 'tasks') k(id)
        where not exists (select from public.pm_tasks r where r.owner_id = s.owner_id and r.id = k.id)
    ) then
        raise exception 'Incomplete migration of pm_tasks';
    end if;

    -- Preserve each account's pre-migration Edit time: the touch trigger would
    -- otherwise stamp now() on an UPDATE that leaves updated_at unchanged.
    alter table public.pm_state disable trigger pm_state_touch_updated_at;
    update public.pm_state
    set data = jsonb_build_object('meta', coalesce(data -> 'meta', '{}'::jsonb))
    where data is distinct from jsonb_build_object('meta', coalesce(data -> 'meta', '{}'::jsonb));
    alter table public.pm_state enable trigger pm_state_touch_updated_at;
end $move$;

drop function public.apply_staged_sync(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,jsonb,timestamptz,boolean,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb);
drop function private.apply_staged_sync(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,jsonb,timestamptz,boolean,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb);

create or replace function private.apply_staged_sync(
    p_task_upserts jsonb,
    p_task_tombstones jsonb,
    p_log_upserts jsonb,
    p_log_tombstones jsonb,
    p_habit_upserts jsonb,
    p_habit_tombstones jsonb,
    p_habit_completion_upserts jsonb,
    p_habit_completion_tombstones jsonb,
    p_todo_upserts jsonb,
    p_todo_tombstones jsonb,
    p_todo_completion_upserts jsonb,
    p_todo_completion_tombstones jsonb,
    p_pet_activity_upserts jsonb,
    p_pet_activity_tombstones jsonb,
    p_pet_profile_upsert jsonb,
    p_pet_profile_tombstone jsonb,
    p_pet_schedule_upserts jsonb,
    p_pet_schedule_tombstones jsonb,
    p_pet_nap_upserts jsonb,
    p_pet_nap_tombstones jsonb,
    p_pet_weight_upserts jsonb,
    p_pet_weight_tombstones jsonb,
    p_pet_training_skill_upserts jsonb,
    p_pet_training_skill_tombstones jsonb,
    p_pet_fixation_upserts jsonb,
    p_pet_fixation_tombstones jsonb,
    p_pet_notable_event_upserts jsonb,
    p_pet_notable_event_tombstones jsonb,
    p_settings_data jsonb,
    p_settings_updated_at timestamptz,
    p_timer_data jsonb,
    p_timer_updated_at timestamptz,
    p_timer_new_generation boolean,
    p_pm_project_upserts jsonb,
    p_pm_task_upserts jsonb,
    p_pm_project_tombstones jsonb,
    p_pm_task_tombstones jsonb,
    p_pm_meta jsonb,
    p_pm_meta_updated_at timestamptz,
    p_full_wipe boolean,
    p_goal_tracker_upserts jsonb,
    p_goal_tracker_tombstones jsonb,
    p_goal_upserts jsonb,
    p_goal_tombstones jsonb,
    p_goal_check_in_upserts jsonb,
    p_goal_check_in_tombstones jsonb,
    p_energy_upserts jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    v_owner uuid := auth.uid();
    v_row jsonb;
    v_count bigint;
    v_constraint text;
    v_rejected jsonb := '[]'::jsonb;
    v_failed jsonb := '[]'::jsonb;
begin
    ---------------------------------------------------------------------------
    -- Whole-upload checks. They run before any write and always fail the call.
    ---------------------------------------------------------------------------
    if v_owner is null then raise exception 'AUTH_OWNER_REQUIRED'; end if;

    -- A wipe must end with default settings and a completed=false timer row,
    -- so non-null default payloads are required before reinserting them.
    if p_full_wipe and (p_settings_data is null or p_timer_data is null) then
        raise exception 'WIPE_REQUIRES_DEFAULT_SINGLETONS';
    end if;

    -- v1 has no goal hard-delete operation. Tombstone inputs reserve the structural sync signature.
    if jsonb_array_length(coalesce(p_goal_tracker_tombstones, '[]')) > 0
        or jsonb_array_length(coalesce(p_goal_tombstones, '[]')) > 0
        or jsonb_array_length(coalesce(p_goal_check_in_tombstones, '[]')) > 0 then
        raise exception 'GOALS_ARCHIVE_ONLY';
    end if;

    if exists (
        select 1 from jsonb_array_elements(coalesce(p_goal_upserts, '[]')) as g(value)
        where not (g.value ? 'project_link_mode')
    ) then
        raise exception 'GOAL_PROJECT_LINK_MODE_REQUIRED'
            using hint = 'Update WorkTime before syncing goals.';
    end if;

    -- Every per-record block below follows one pattern:
    --   * the write runs in its own begin ... exception block (a sub-transaction);
    --   * an LWW upsert whose conflict gate matched nothing (row_count = 0), or a
    --     gated tombstone that left a newer row in place, is rejected as older;
    --   * any error undoes only that record and lists it as failed, except
    --     during a full wipe, where it re-raises and fails the whole call.

    ---------------------------------------------------------------------------
    -- Tasks, logs, settings, timer (full-wipe scope).
    ---------------------------------------------------------------------------
    if p_full_wipe then
        -- The wipe deletes and default singleton writes are not per-record:
        -- an error here fails the whole call, as before.
        delete from public.tasks where owner_id = v_owner;
        delete from public.pomodoro_logs where owner_id = v_owner;
        delete from public.settings where owner_id = v_owner;
        delete from public.timer_state where owner_id = v_owner;
        -- pm_state is deliberately outside the full-wipe scope and is not
        -- deleted. habits and habit_completions are likewise preserved through
        -- a wipe; their deltas still apply in the shared blocks below.

        insert into public.settings (owner_id, data, updated_at)
        values (v_owner, p_settings_data, coalesce(p_settings_updated_at, now()))
        on conflict (owner_id)
        do update set
            data = excluded.data,
            updated_at = excluded.updated_at;

        insert into public.timer_state (owner_id, data, completed, updated_at)
        values (v_owner, p_timer_data, false, coalesce(p_timer_updated_at, now()))
        on conflict (owner_id)
        do update set
            data = excluded.data,
            completed = false,
            updated_at = excluded.updated_at;
    else
        -- Task tombstones delete only rows that have not changed since the
        -- deletion; a newer remote update survives (rejected as older) and is
        -- adopted on the next pull. A row that is already gone is accepted.
        for v_row in select * from jsonb_array_elements(coalesce(p_task_tombstones, '[]')) loop
            begin
                delete from public.tasks
                where owner_id = v_owner
                  and id = (v_row ->> 'id')::uuid
                  and updated_at <= (v_row ->> 'deleted_at')::timestamptz;
                get diagnostics v_count = row_count;
                if v_count = 0 and exists (
                    select 1 from public.tasks where owner_id = v_owner and id = (v_row ->> 'id')::uuid
                ) then
                    v_rejected := v_rejected || private.staged_sync_entry('tasks', v_row ->> 'id');
                end if;
            exception when others then
                if p_full_wipe then raise; end if;
                get stacked diagnostics v_constraint = constraint_name;
                v_failed := v_failed || private.staged_sync_failure('tasks', v_row ->> 'id', sqlstate, v_constraint);
            end;
        end loop;

        -- Log tombstones are immutable identity deletes by (owner_id, id).
        for v_row in select * from jsonb_array_elements(coalesce(p_log_tombstones, '[]')) loop
            begin
                delete from public.pomodoro_logs
                where owner_id = v_owner
                  and id = (v_row ->> 'id')::uuid;
            exception when others then
                if p_full_wipe then raise; end if;
                get stacked diagnostics v_constraint = constraint_name;
                v_failed := v_failed || private.staged_sync_failure('pomodoro_logs', v_row ->> 'id', sqlstate, v_constraint);
            end;
        end loop;

        -- Task upserts are LWW-gated so an older client snapshot cannot
        -- overwrite a row that changed after the pull.
        for v_row in select * from jsonb_array_elements(coalesce(p_task_upserts, '[]')) loop
            begin
                insert into public.tasks (owner_id, id, name, target_pomodoros, completed_pomodoros, created_at, completed_at, break_skips, archived, updated_at)
                values (
                    v_owner,
                    (v_row ->> 'id')::uuid,
                    v_row ->> 'name',
                    (v_row ->> 'target_pomodoros')::integer,
                    (v_row ->> 'completed_pomodoros')::double precision,
                    (v_row ->> 'created_at')::timestamptz,
                    nullif(v_row ->> 'completed_at', '')::timestamptz,
                    coalesce((v_row ->> 'break_skips')::integer, 0),
                    coalesce((v_row ->> 'archived')::boolean, false),
                    coalesce((v_row ->> 'updated_at')::timestamptz, now())
                )
                on conflict (id, owner_id)
                do update set
                    name = excluded.name,
                    target_pomodoros = excluded.target_pomodoros,
                    completed_pomodoros = excluded.completed_pomodoros,
                    created_at = excluded.created_at,
                    completed_at = excluded.completed_at,
                    break_skips = excluded.break_skips,
                    archived = excluded.archived,
                    updated_at = excluded.updated_at
                where excluded.updated_at > public.tasks.updated_at;
                get diagnostics v_count = row_count;
                if v_count = 0 then
                    v_rejected := v_rejected || private.staged_sync_entry('tasks', v_row ->> 'id');
                end if;
            exception when others then
                if p_full_wipe then raise; end if;
                get stacked diagnostics v_constraint = constraint_name;
                v_failed := v_failed || private.staged_sync_failure('tasks', v_row ->> 'id', sqlstate, v_constraint);
            end;
        end loop;

        -- Log upserts replay the same client UUID as a no-op via the per-owner
        -- unique (owner_id, id) conflict target: insert-only, always accepted.
        for v_row in select * from jsonb_array_elements(coalesce(p_log_upserts, '[]')) loop
            begin
                insert into public.pomodoro_logs (owner_id, id, task_id, duration_minutes, finished_at, was_break, break_skipped, work_window_id)
                values (
                    v_owner,
                    (v_row ->> 'id')::uuid,
                    (v_row ->> 'task_id')::uuid,
                    (v_row ->> 'duration_minutes')::double precision,
                    (v_row ->> 'finished_at')::timestamptz,
                    coalesce((v_row ->> 'was_break')::boolean, false),
                    coalesce((v_row ->> 'break_skipped')::boolean, false),
                    nullif(v_row ->> 'work_window_id', '')
                )
                on conflict (owner_id, id)
                do nothing;
            exception when others then
                if p_full_wipe then raise; end if;
                get stacked diagnostics v_constraint = constraint_name;
                v_failed := v_failed || private.staged_sync_failure('pomodoro_logs', v_row ->> 'id', sqlstate, v_constraint);
            end;
        end loop;

        -- Singleton rows are whole-row LWW upserts with explicit client
        -- timestamps. Their id in the response is the owner id.
        if p_settings_data is not null then
            begin
                insert into public.settings (owner_id, data, updated_at)
                values (v_owner, p_settings_data, coalesce(p_settings_updated_at, now()))
                on conflict (owner_id)
                do update set
                    data = excluded.data,
                    updated_at = excluded.updated_at
                where excluded.updated_at > public.settings.updated_at;
                get diagnostics v_count = row_count;
                if v_count = 0 then
                    v_rejected := v_rejected || private.staged_sync_entry('settings', v_owner::text);
                end if;
            exception when others then
                if p_full_wipe then raise; end if;
                get stacked diagnostics v_constraint = constraint_name;
                v_failed := v_failed || private.staged_sync_failure('settings', v_owner::text, sqlstate, v_constraint);
            end;
        end if;

        if p_timer_data is not null then
            begin
                insert into public.timer_state (owner_id, data, completed, updated_at)
                values (v_owner, p_timer_data, false, coalesce(p_timer_updated_at, now()))
                on conflict (owner_id)
                do update set
                    data = excluded.data,
                    completed = case when p_timer_new_generation then false else public.timer_state.completed end,
                    updated_at = excluded.updated_at
                where excluded.updated_at > public.timer_state.updated_at;
                get diagnostics v_count = row_count;
                if v_count = 0 then
                    v_rejected := v_rejected || private.staged_sync_entry('timer_state', v_owner::text);
                end if;
            exception when others then
                if p_full_wipe then raise; end if;
                get stacked diagnostics v_constraint = constraint_name;
                v_failed := v_failed || private.staged_sync_failure('timer_state', v_owner::text, sqlstate, v_constraint);
            end;
        end if;
    end if;

    ---------------------------------------------------------------------------
    -- Habits and habit completions (outside the full-wipe scope). Tombstones
    -- are applied before upserts so removal/re-check batches behave
    -- deterministically.
    ---------------------------------------------------------------------------
    -- Habit tombstones delete only rows that have not changed since the
    -- deletion; a newer remote update survives and is adopted on the next pull.
    for v_row in select * from jsonb_array_elements(coalesce(p_habit_tombstones, '[]')) loop
        begin
            delete from public.habits
            where owner_id = v_owner
              and id = (v_row ->> 'id')::uuid
              and updated_at <= (v_row ->> 'deleted_at')::timestamptz;
            get diagnostics v_count = row_count;
            if v_count = 0 and exists (
                select 1 from public.habits where owner_id = v_owner and id = (v_row ->> 'id')::uuid
            ) then
                v_rejected := v_rejected || private.staged_sync_entry('habits', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('habits', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    -- Completion tombstones are identity deletes by (owner_id, id). A tombstone
    -- carrying habit_id provenance (a hard-delete cascade) is skipped when the
    -- parent habit was updated after the deletion stamp, so a newer remote edit
    -- that revives the habit keeps its completion history; the cascade would
    -- already remove the rows when the habit deletion itself succeeds.
    -- Unprovenanced tombstones (individual unchecks) delete unconditionally.
    -- Either way the completion's own deletion is accepted: the skip is gated
    -- by the parent habit, whose own tombstone reports the rejection.
    for v_row in select * from jsonb_array_elements(coalesce(p_habit_completion_tombstones, '[]')) loop
        begin
            if (v_row ? 'habit_id') then
                delete from public.habit_completions hc
                where hc.owner_id = v_owner
                  and hc.id = (v_row ->> 'id')::uuid
                  and not exists (
                      select 1 from public.habits h
                      where h.owner_id = v_owner
                        and h.id = (v_row ->> 'habit_id')::uuid
                        and h.updated_at > (v_row ->> 'deleted_at')::timestamptz
                  );
            else
                delete from public.habit_completions
                where owner_id = v_owner
                  and id = (v_row ->> 'id')::uuid;
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('habit_completions', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    -- Habit upserts are LWW-gated so an older client snapshot cannot overwrite
    -- a row that changed after the pull.
    for v_row in select * from jsonb_array_elements(coalesce(p_habit_upserts, '[]')) loop
        begin
            insert into public.habits (owner_id, id, name, description, color, frequency, position, is_archived, created_at, updated_at)
            values (
                v_owner,
                (v_row ->> 'id')::uuid,
                v_row ->> 'name',
                coalesce(v_row ->> 'description', ''),
                v_row ->> 'color',
                v_row ->> 'frequency',
                coalesce((v_row ->> 'position')::integer, 0),
                coalesce((v_row ->> 'is_archived')::boolean, false),
                (v_row ->> 'created_at')::timestamptz,
                coalesce((v_row ->> 'updated_at')::timestamptz, now())
            )
            on conflict (id, owner_id)
            do update set
                name = excluded.name,
                description = excluded.description,
                color = excluded.color,
                frequency = excluded.frequency,
                position = excluded.position,
                is_archived = excluded.is_archived,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at
            where excluded.updated_at > public.habits.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('habits', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('habits', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    -- Completion upserts carry client ids/timestamps but replay as no-ops
    -- through the (habit_id, bucket) idempotency key: insert-only, always
    -- accepted.
    for v_row in select * from jsonb_array_elements(coalesce(p_habit_completion_upserts, '[]')) loop
        begin
            insert into public.habit_completions (owner_id, id, habit_id, bucket, created_at, updated_at)
            values (
                v_owner,
                (v_row ->> 'id')::uuid,
                (v_row ->> 'habit_id')::uuid,
                v_row ->> 'bucket',
                coalesce((v_row ->> 'created_at')::timestamptz, now()),
                coalesce((v_row ->> 'updated_at')::timestamptz, now())
            )
            on conflict (habit_id, bucket)
            do nothing;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('habit_completions', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    -- Project Manager records survive a full wipe. Apply explicit deletions
    -- first so an edit must beat the deletion even within the same call.
    -- A deletion identical to, or older than, the stored deletion is accepted
    -- and leaves the later deletion in place without rewriting the row.
    for v_row in select * from jsonb_array_elements(coalesce(p_pm_project_tombstones, '[]')) loop
        begin
            insert into public.pm_projects as stored (owner_id, id, data, updated_at, deleted_at)
            values (v_owner, v_row ->> 'id', '{}', (v_row ->> 'deleted_at')::timestamptz, (v_row ->> 'deleted_at')::timestamptz)
            on conflict (owner_id, id) do update
            set deleted_at = excluded.deleted_at
            where (stored.deleted_at is null and stored.updated_at <= excluded.deleted_at)
               or (stored.deleted_at is not null and excluded.deleted_at > stored.deleted_at);
            if not found and not exists (
                select 1 from public.pm_projects s
                where s.owner_id = v_owner
                  and s.id = v_row ->> 'id'
                  and s.deleted_at is not null
                  and s.deleted_at >= (v_row ->> 'deleted_at')::timestamptz
            ) then
                v_rejected := v_rejected || private.staged_sync_entry('pm_project', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pm_project', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pm_task_tombstones, '[]')) loop
        begin
            insert into public.pm_tasks as stored (owner_id, id, data, updated_at, deleted_at)
            values (v_owner, v_row ->> 'id', '{}', (v_row ->> 'deleted_at')::timestamptz, (v_row ->> 'deleted_at')::timestamptz)
            on conflict (owner_id, id) do update
            set deleted_at = excluded.deleted_at
            where (stored.deleted_at is null and stored.updated_at <= excluded.deleted_at)
               or (stored.deleted_at is not null and excluded.deleted_at > stored.deleted_at);
            if not found and not exists (
                select 1 from public.pm_tasks s
                where s.owner_id = v_owner
                  and s.id = v_row ->> 'id'
                  and s.deleted_at is not null
                  and s.deleted_at >= (v_row ->> 'deleted_at')::timestamptz
            ) then
                v_rejected := v_rejected || private.staged_sync_entry('pm_task', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pm_task', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    -- Upserts win only when strictly later than greatest(updated_at, deleted_at).
    -- Replaying the identical data at the stored live Edit time is an accepted
    -- no-op without rewriting the row; equal stamps with different data stay
    -- rejected_older.
    for v_row in select * from jsonb_array_elements(coalesce(p_pm_project_upserts, '[]')) loop
        begin
            insert into public.pm_projects as stored (owner_id, id, data, updated_at)
            values (v_owner, v_row ->> 'id', v_row -> 'data', (v_row ->> 'updated_at')::timestamptz)
            on conflict (owner_id, id) do update
            set data = excluded.data, updated_at = excluded.updated_at, deleted_at = null
            where excluded.updated_at > greatest(stored.updated_at, coalesce(stored.deleted_at, '-infinity'));
            if not found and not exists (
                select 1 from public.pm_projects s
                where s.owner_id = v_owner
                  and s.id = v_row ->> 'id'
                  and s.deleted_at is null
                  and s.updated_at = (v_row ->> 'updated_at')::timestamptz
                  and s.data = v_row -> 'data'
            ) then
                v_rejected := v_rejected || private.staged_sync_entry('pm_project', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pm_project', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pm_task_upserts, '[]')) loop
        begin
            insert into public.pm_tasks as stored (owner_id, id, data, updated_at)
            values (v_owner, v_row ->> 'id', v_row -> 'data', (v_row ->> 'updated_at')::timestamptz)
            on conflict (owner_id, id) do update
            set data = excluded.data, updated_at = excluded.updated_at, deleted_at = null
            where excluded.updated_at > greatest(stored.updated_at, coalesce(stored.deleted_at, '-infinity'));
            if not found and not exists (
                select 1 from public.pm_tasks s
                where s.owner_id = v_owner
                  and s.id = v_row ->> 'id'
                  and s.deleted_at is null
                  and s.updated_at = (v_row ->> 'updated_at')::timestamptz
                  and s.data = v_row -> 'data'
            ) then
                v_rejected := v_rejected || private.staged_sync_entry('pm_task', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pm_task', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    -- pm_state holds only stamped meta. Write only when the sent Edit time is
    -- strictly later than the stored row; an identical replay at an equal Edit
    -- time is an accepted no-op without firing the touch trigger. Meta without
    -- an Edit time is reported failed (invalid_value) before any write.
    if p_pm_meta is not null then
        begin
            if p_pm_meta_updated_at is null then
                raise exception 'pm meta has no Edit time' using errcode = '22004';
            end if;
            insert into public.pm_state as stored (owner_id, data, updated_at)
            values (v_owner, jsonb_build_object('meta', p_pm_meta), p_pm_meta_updated_at)
            on conflict (owner_id) do update
            set data = excluded.data, updated_at = excluded.updated_at
            where excluded.updated_at > stored.updated_at;
            if not found and not exists (
                select 1 from public.pm_state s
                where s.owner_id = v_owner
                  and s.updated_at = p_pm_meta_updated_at
                  and s.data = jsonb_build_object('meta', p_pm_meta)
            ) then
                v_rejected := v_rejected || private.staged_sync_entry('pm_state', v_owner::text);
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pm_state', v_owner::text, sqlstate, v_constraint);
        end;
    end if;

    ---------------------------------------------------------------------------
    -- To-dos and to-do completions.
    ---------------------------------------------------------------------------
    for v_row in select * from jsonb_array_elements(coalesce(p_todo_tombstones, '[]')) loop
        begin
            delete from public.todos
            where owner_id = v_owner
              and id = (v_row ->> 'id')::uuid
              and updated_at <= (v_row ->> 'deleted_at')::timestamptz;
            get diagnostics v_count = row_count;
            if v_count = 0 and exists (
                select 1 from public.todos where owner_id = v_owner and id = (v_row ->> 'id')::uuid
            ) then
                v_rejected := v_rejected || private.staged_sync_entry('todos', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('todos', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_todo_upserts, '[]')) loop
        begin
            insert into public.todos (
                owner_id, id, title, description, rule, due_date, estimate, current_task_id,
                position, is_archived, created_at, updated_at
            )
            values (
                v_owner,
                (v_row ->> 'id')::uuid,
                v_row ->> 'title',
                coalesce(v_row ->> 'description', ''),
                case when jsonb_typeof(v_row -> 'rule') = 'null' then null else v_row -> 'rule' end,
                nullif(v_row ->> 'due_date', '')::date,
                greatest(coalesce((v_row ->> 'estimate')::integer, 1), 1),
                nullif(v_row ->> 'current_task_id', '')::uuid,
                coalesce((v_row ->> 'position')::integer, 0),
                coalesce((v_row ->> 'is_archived')::boolean, false),
                (v_row ->> 'created_at')::timestamptz,
                coalesce((v_row ->> 'updated_at')::timestamptz, now())
            )
            on conflict (id, owner_id)
            do update set
                title = excluded.title,
                description = excluded.description,
                rule = excluded.rule,
                due_date = excluded.due_date,
                estimate = excluded.estimate,
                current_task_id = excluded.current_task_id,
                position = excluded.position,
                is_archived = excluded.is_archived,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at
            where excluded.updated_at > public.todos.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('todos', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('todos', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    -- To-do completion tombstones are identity deletes; upserts are
    -- insert-only replays. Both are always accepted unless they error.
    for v_row in select * from jsonb_array_elements(coalesce(p_todo_completion_tombstones, '[]')) loop
        begin
            delete from public.todo_completions
            where owner_id = v_owner and id = (v_row ->> 'id')::uuid;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('todo_completions', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_todo_completion_upserts, '[]')) loop
        begin
            insert into public.todo_completions (owner_id, id, todo_id, bucket, created_at, updated_at)
            values (
                v_owner, (v_row ->> 'id')::uuid, (v_row ->> 'todo_id')::uuid,
                v_row ->> 'bucket',
                coalesce((v_row ->> 'created_at')::timestamptz, now()),
                coalesce((v_row ->> 'updated_at')::timestamptz, now())
            )
            on conflict (todo_id, bucket) do nothing;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('todo_completions', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    ---------------------------------------------------------------------------
    -- Pets. Tombstones are applied before upserts and only win against
    -- older/equal rows; a newer row left in place is rejected as older.
    ---------------------------------------------------------------------------
    if p_pet_profile_tombstone is not null then
        begin
            delete from public.pet_profiles
            where owner_id = v_owner and updated_at <= (p_pet_profile_tombstone ->> 'deleted_at')::timestamptz;
            get diagnostics v_count = row_count;
            if v_count = 0 and exists (select 1 from public.pet_profiles where owner_id = v_owner) then
                v_rejected := v_rejected || private.staged_sync_entry('pet_profiles', p_pet_profile_tombstone ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_profiles', p_pet_profile_tombstone ->> 'id', sqlstate, v_constraint);
        end;
    end if;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_activity_tombstones, '[]')) loop
        begin
            delete from public.pet_activity_records where owner_id = v_owner and id = (v_row ->> 'id')::uuid and updated_at <= (v_row ->> 'deleted_at')::timestamptz;
            get diagnostics v_count = row_count;
            if v_count = 0 and exists (select 1 from public.pet_activity_records where owner_id = v_owner and id = (v_row ->> 'id')::uuid) then
                v_rejected := v_rejected || private.staged_sync_entry('pet_activity_records', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_activity_records', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_schedule_tombstones, '[]')) loop
        begin
            delete from public.pet_schedule_items where owner_id = v_owner and id = (v_row ->> 'id')::uuid and updated_at <= (v_row ->> 'deleted_at')::timestamptz;
            get diagnostics v_count = row_count;
            if v_count = 0 and exists (select 1 from public.pet_schedule_items where owner_id = v_owner and id = (v_row ->> 'id')::uuid) then
                v_rejected := v_rejected || private.staged_sync_entry('pet_schedule_items', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_schedule_items', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_nap_tombstones, '[]')) loop
        begin
            delete from public.pet_nap_records where owner_id = v_owner and id = (v_row ->> 'id')::uuid and updated_at <= (v_row ->> 'deleted_at')::timestamptz;
            get diagnostics v_count = row_count;
            if v_count = 0 and exists (select 1 from public.pet_nap_records where owner_id = v_owner and id = (v_row ->> 'id')::uuid) then
                v_rejected := v_rejected || private.staged_sync_entry('pet_nap_records', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_nap_records', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_weight_tombstones, '[]')) loop
        begin
            delete from public.pet_weight_entries where owner_id = v_owner and id = (v_row ->> 'id')::uuid and updated_at <= (v_row ->> 'deleted_at')::timestamptz;
            get diagnostics v_count = row_count;
            if v_count = 0 and exists (select 1 from public.pet_weight_entries where owner_id = v_owner and id = (v_row ->> 'id')::uuid) then
                v_rejected := v_rejected || private.staged_sync_entry('pet_weight_entries', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_weight_entries', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_training_skill_tombstones, '[]')) loop
        begin
            delete from public.pet_training_skills where owner_id = v_owner and id = (v_row ->> 'id')::uuid and updated_at <= (v_row ->> 'deleted_at')::timestamptz;
            get diagnostics v_count = row_count;
            if v_count = 0 and exists (select 1 from public.pet_training_skills where owner_id = v_owner and id = (v_row ->> 'id')::uuid) then
                v_rejected := v_rejected || private.staged_sync_entry('pet_training_skills', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_training_skills', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_fixation_tombstones, '[]')) loop
        begin
            delete from public.pet_fixations where owner_id = v_owner and id = (v_row ->> 'id')::uuid and updated_at <= (v_row ->> 'deleted_at')::timestamptz;
            get diagnostics v_count = row_count;
            if v_count = 0 and exists (select 1 from public.pet_fixations where owner_id = v_owner and id = (v_row ->> 'id')::uuid) then
                v_rejected := v_rejected || private.staged_sync_entry('pet_fixations', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_fixations', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_notable_event_tombstones, '[]')) loop
        begin
            delete from public.pet_notable_events where owner_id = v_owner and id = (v_row ->> 'id')::uuid and updated_at <= (v_row ->> 'deleted_at')::timestamptz;
            get diagnostics v_count = row_count;
            if v_count = 0 and exists (select 1 from public.pet_notable_events where owner_id = v_owner and id = (v_row ->> 'id')::uuid) then
                v_rejected := v_rejected || private.staged_sync_entry('pet_notable_events', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_notable_events', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    if p_pet_profile_upsert is not null then
        begin
            insert into public.pet_profiles(owner_id,id,name,birth_date,created_at,updated_at)
            values(v_owner,(p_pet_profile_upsert->>'id')::uuid,p_pet_profile_upsert->>'name',(p_pet_profile_upsert->>'birth_date')::date,(p_pet_profile_upsert->>'created_at')::timestamptz,(p_pet_profile_upsert->>'updated_at')::timestamptz)
            on conflict (owner_id) do update set id=excluded.id,name=excluded.name,birth_date=excluded.birth_date,created_at=excluded.created_at,updated_at=excluded.updated_at
            where excluded.updated_at > public.pet_profiles.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('pet_profiles', p_pet_profile_upsert ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_profiles', p_pet_profile_upsert ->> 'id', sqlstate, v_constraint);
        end;
    end if;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_activity_upserts, '[]')) loop
        begin
            insert into public.pet_activity_records(owner_id,id,activity_type,occurred_at,duration_minutes,skill_ids,schedule_item_id,schedule_occurrence_start,created_at,updated_at)
            values(v_owner,(v_row->>'id')::uuid,v_row->>'activity_type',(v_row->>'occurred_at')::timestamptz,(v_row->>'duration_minutes')::double precision,v_row->'skill_ids',(v_row->>'schedule_item_id')::uuid,(v_row->>'schedule_occurrence_start')::timestamptz,(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
            on conflict (owner_id,id) do update set activity_type=excluded.activity_type,occurred_at=excluded.occurred_at,duration_minutes=excluded.duration_minutes,skill_ids=excluded.skill_ids,schedule_item_id=excluded.schedule_item_id,schedule_occurrence_start=excluded.schedule_occurrence_start,created_at=excluded.created_at,updated_at=excluded.updated_at
            where excluded.updated_at > public.pet_activity_records.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('pet_activity_records', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_activity_records', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_schedule_upserts, '[]')) loop
        begin
            insert into public.pet_schedule_items(owner_id,id,activity_type,label,flexibility,priority,recurrence,is_active,duration_minutes,created_at,updated_at)
            values(v_owner,(v_row->>'id')::uuid,v_row->>'activity_type',v_row->>'label',v_row->>'flexibility',(v_row->>'priority')::integer,v_row->'recurrence',(v_row->>'is_active')::boolean,(v_row->>'duration_minutes')::integer,(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
            on conflict (owner_id,id) do update set activity_type=excluded.activity_type,label=excluded.label,flexibility=excluded.flexibility,priority=excluded.priority,recurrence=excluded.recurrence,is_active=excluded.is_active,duration_minutes=case when v_row ? 'duration_minutes' then excluded.duration_minutes else public.pet_schedule_items.duration_minutes end,created_at=excluded.created_at,updated_at=excluded.updated_at
            where excluded.updated_at > public.pet_schedule_items.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('pet_schedule_items', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_schedule_items', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_nap_upserts, '[]')) loop
        begin
            insert into public.pet_nap_records(owner_id,id,started_at,ended_at,created_at,updated_at)
            values(v_owner,(v_row->>'id')::uuid,(v_row->>'started_at')::timestamptz,(v_row->>'ended_at')::timestamptz,(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
            on conflict (owner_id,id) do update set started_at=excluded.started_at,ended_at=excluded.ended_at,created_at=excluded.created_at,updated_at=excluded.updated_at
            where excluded.updated_at > public.pet_nap_records.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('pet_nap_records', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_nap_records', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_weight_upserts, '[]')) loop
        begin
            insert into public.pet_weight_entries(owner_id,id,measured_at,weight,created_at,updated_at)
            values(v_owner,(v_row->>'id')::uuid,(v_row->>'measured_at')::timestamptz,(v_row->>'weight')::double precision,(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
            on conflict (owner_id,id) do update set measured_at=excluded.measured_at,weight=excluded.weight,created_at=excluded.created_at,updated_at=excluded.updated_at
            where excluded.updated_at > public.pet_weight_entries.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('pet_weight_entries', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_weight_entries', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_training_skill_upserts, '[]')) loop
        begin
            insert into public.pet_training_skills(owner_id,id,label,notes,status,resolved_at,created_at,updated_at)
            values(v_owner,(v_row->>'id')::uuid,v_row->>'label',v_row->>'notes',v_row->>'status',(v_row->>'resolved_at')::timestamptz,(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
            on conflict (owner_id,id) do update set label=excluded.label,notes=excluded.notes,status=excluded.status,resolved_at=excluded.resolved_at,created_at=excluded.created_at,updated_at=excluded.updated_at
            where excluded.updated_at > public.pet_training_skills.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('pet_training_skills', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_training_skills', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_fixation_upserts, '[]')) loop
        begin
            insert into public.pet_fixations(owner_id,id,label,notes,resolved_at,resolution_note,created_at,updated_at)
            values(v_owner,(v_row->>'id')::uuid,v_row->>'label',v_row->>'notes',(v_row->>'resolved_at')::timestamptz,v_row->>'resolution_note',(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
            on conflict (owner_id,id) do update set label=excluded.label,notes=excluded.notes,resolved_at=excluded.resolved_at,resolution_note=excluded.resolution_note,created_at=excluded.created_at,updated_at=excluded.updated_at
            where excluded.updated_at > public.pet_fixations.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('pet_fixations', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_fixations', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_pet_notable_event_upserts, '[]')) loop
        begin
            insert into public.pet_notable_events(owner_id,id,title,notes,occurred_at,created_at,updated_at)
            values(v_owner,(v_row->>'id')::uuid,v_row->>'title',v_row->>'notes',(v_row->>'occurred_at')::timestamptz,(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
            on conflict (owner_id,id) do update set title=excluded.title,notes=excluded.notes,occurred_at=excluded.occurred_at,created_at=excluded.created_at,updated_at=excluded.updated_at
            where excluded.updated_at > public.pet_notable_events.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('pet_notable_events', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('pet_notable_events', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    ---------------------------------------------------------------------------
    -- Goals (survive p_full_wipe). Parent rows precede children, so a failed
    -- parent makes its children fail on the foreign key rather than orphaning
    -- them. Check-ins retain the server id on natural-key conflict.
    ---------------------------------------------------------------------------
    for v_row in select * from jsonb_array_elements(coalesce(p_goal_tracker_upserts, '[]')) loop
        begin
            insert into public.goal_trackers(owner_id,id,name,purpose,project_id,cadence,cadence_anchor_at,color,sort_order,is_archived,last_built_period_start,created_at,updated_at)
            values(v_owner,(v_row->>'id')::uuid,(v_row->>'name')::text,(v_row->>'purpose')::text,v_row->>'project_id',nullif(v_row->'cadence','null'::jsonb),(v_row->>'cadence_anchor_at')::date,(v_row->>'color')::text,(v_row->>'sort_order')::double precision,(v_row->>'is_archived')::boolean,(v_row->>'last_built_period_start')::date,(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
            on conflict (owner_id,id) do update set
                name=excluded.name, purpose=excluded.purpose,
                -- A tracker-only write from an older client omits this column.
                project_id=case when v_row ? 'project_id' then excluded.project_id else public.goal_trackers.project_id end,
                cadence=excluded.cadence, cadence_anchor_at=excluded.cadence_anchor_at, color=excluded.color, sort_order=excluded.sort_order, is_archived=excluded.is_archived, last_built_period_start=case
                    -- A Built period belongs to the Cadence and anchor it was built on (F-006).
                    when public.goal_trackers.cadence = excluded.cadence and public.goal_trackers.cadence_anchor_at = excluded.cadence_anchor_at
                        then greatest(public.goal_trackers.last_built_period_start,excluded.last_built_period_start)
                    else excluded.last_built_period_start end, created_at=excluded.created_at, updated_at=excluded.updated_at
            where excluded.updated_at > public.goal_trackers.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('goal_trackers', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('goal_trackers', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_goal_upserts, '[]')) loop
        begin
            insert into public.goals(owner_id,id,tracker_id,title,notes,project_link_mode,project_id,metric,lifecycle,achieved_at,dropped_at,sort_order,created_at,updated_at)
            values(v_owner,(v_row->>'id')::uuid,(v_row->>'tracker_id')::uuid,(v_row->>'title')::text,(v_row->>'notes')::text,v_row->>'project_link_mode',v_row->>'project_id',nullif(v_row->'metric','null'::jsonb),(v_row->>'lifecycle')::text,(v_row->>'achieved_at')::timestamptz,(v_row->>'dropped_at')::timestamptz,(v_row->>'sort_order')::double precision,(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
            on conflict (owner_id,id) do update set
                tracker_id=excluded.tracker_id, title=excluded.title, notes=excluded.notes, project_link_mode=excluded.project_link_mode, project_id=excluded.project_id, metric=excluded.metric, lifecycle=excluded.lifecycle, achieved_at=excluded.achieved_at, dropped_at=excluded.dropped_at, sort_order=excluded.sort_order, created_at=excluded.created_at, updated_at=excluded.updated_at
            where excluded.updated_at > public.goals.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('goals', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('goals', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    for v_row in select * from jsonb_array_elements(coalesce(p_goal_check_in_upserts, '[]')) loop
        begin
            insert into public.goal_check_ins(owner_id,id,goal_id,period_start,did,current,planned,status_pill,miss_reason,is_focus,evidence_task_ids,created_at,updated_at)
            values(v_owner,(v_row->>'id')::uuid,(v_row->>'goal_id')::uuid,(v_row->>'period_start')::date,(v_row->>'did')::text,(v_row->>'current')::text,nullif(v_row->'planned','null'::jsonb),(v_row->>'status_pill')::text,(v_row->>'miss_reason')::text,(v_row->>'is_focus')::boolean,nullif(v_row->'evidence_task_ids','null'::jsonb),(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
            on conflict (owner_id,goal_id,period_start) do update set
                did=excluded.did, current=excluded.current, planned=excluded.planned, status_pill=excluded.status_pill, miss_reason=excluded.miss_reason, is_focus=excluded.is_focus, evidence_task_ids=excluded.evidence_task_ids, created_at=excluded.created_at, updated_at=excluded.updated_at
            where excluded.updated_at > public.goal_check_ins.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('goal_check_ins', v_row ->> 'id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('goal_check_ins', v_row ->> 'id', sqlstate, v_constraint);
        end;
    end loop;

    ---------------------------------------------------------------------------
    -- Energy (survives p_full_wipe). Rows are keyed by work_window_id, which is
    -- also the id reported back.
    ---------------------------------------------------------------------------
    for v_row in select * from jsonb_array_elements(coalesce(p_energy_upserts, '[]')) loop
        begin
            insert into public.energy_sessions(owner_id,work_window_id,energy,clarity,caffeine,energy_carried,clarity_carried,created_at,updated_at)
            values(v_owner,v_row->>'work_window_id',(v_row->>'energy')::smallint,(v_row->>'clarity')::smallint,(v_row->>'caffeine')::boolean,(v_row->>'energy_carried')::boolean,(v_row->>'clarity_carried')::boolean,(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
            on conflict (owner_id,work_window_id) do update set
                energy=excluded.energy, clarity=excluded.clarity, caffeine=excluded.caffeine,
                energy_carried=excluded.energy_carried, clarity_carried=excluded.clarity_carried,
                created_at=excluded.created_at, updated_at=excluded.updated_at
            where excluded.updated_at > public.energy_sessions.updated_at;
            get diagnostics v_count = row_count;
            if v_count = 0 then
                v_rejected := v_rejected || private.staged_sync_entry('energy_sessions', v_row ->> 'work_window_id');
            end if;
        exception when others then
            if p_full_wipe then raise; end if;
            get stacked diagnostics v_constraint = constraint_name;
            v_failed := v_failed || private.staged_sync_failure('energy_sessions', v_row ->> 'work_window_id', sqlstate, v_constraint);
        end;
    end loop;

    return jsonb_build_object('rejected_older', v_rejected, 'failed', v_failed);
end $$;

create function public.apply_staged_sync(
    p_task_upserts jsonb,
    p_task_tombstones jsonb,
    p_log_upserts jsonb,
    p_log_tombstones jsonb,
    p_habit_upserts jsonb,
    p_habit_tombstones jsonb,
    p_habit_completion_upserts jsonb,
    p_habit_completion_tombstones jsonb,
    p_todo_upserts jsonb,
    p_todo_tombstones jsonb,
    p_todo_completion_upserts jsonb,
    p_todo_completion_tombstones jsonb,
    p_pet_activity_upserts jsonb,
    p_pet_activity_tombstones jsonb,
    p_pet_profile_upsert jsonb,
    p_pet_profile_tombstone jsonb,
    p_pet_schedule_upserts jsonb,
    p_pet_schedule_tombstones jsonb,
    p_pet_nap_upserts jsonb,
    p_pet_nap_tombstones jsonb,
    p_pet_weight_upserts jsonb,
    p_pet_weight_tombstones jsonb,
    p_pet_training_skill_upserts jsonb,
    p_pet_training_skill_tombstones jsonb,
    p_pet_fixation_upserts jsonb,
    p_pet_fixation_tombstones jsonb,
    p_pet_notable_event_upserts jsonb,
    p_pet_notable_event_tombstones jsonb,
    p_settings_data jsonb,
    p_settings_updated_at timestamptz,
    p_timer_data jsonb,
    p_timer_updated_at timestamptz,
    p_timer_new_generation boolean,
    p_pm_project_upserts jsonb,
    p_pm_task_upserts jsonb,
    p_pm_project_tombstones jsonb,
    p_pm_task_tombstones jsonb,
    p_pm_meta jsonb,
    p_pm_meta_updated_at timestamptz,
    p_full_wipe boolean,
    p_goal_tracker_upserts jsonb,
    p_goal_tracker_tombstones jsonb,
    p_goal_upserts jsonb,
    p_goal_tombstones jsonb,
    p_goal_check_in_upserts jsonb,
    p_goal_check_in_tombstones jsonb,
    p_energy_upserts jsonb
) returns jsonb language sql security invoker set search_path = '' as $$
    select private.apply_staged_sync(p_task_upserts,p_task_tombstones,p_log_upserts,p_log_tombstones,p_habit_upserts,p_habit_tombstones,p_habit_completion_upserts,p_habit_completion_tombstones,p_todo_upserts,p_todo_tombstones,p_todo_completion_upserts,p_todo_completion_tombstones,p_pet_activity_upserts,p_pet_activity_tombstones,p_pet_profile_upsert,p_pet_profile_tombstone,p_pet_schedule_upserts,p_pet_schedule_tombstones,p_pet_nap_upserts,p_pet_nap_tombstones,p_pet_weight_upserts,p_pet_weight_tombstones,p_pet_training_skill_upserts,p_pet_training_skill_tombstones,p_pet_fixation_upserts,p_pet_fixation_tombstones,p_pet_notable_event_upserts,p_pet_notable_event_tombstones,p_settings_data,p_settings_updated_at,p_timer_data,p_timer_updated_at,p_timer_new_generation,p_pm_project_upserts,p_pm_task_upserts,p_pm_project_tombstones,p_pm_task_tombstones,p_pm_meta,p_pm_meta_updated_at,p_full_wipe,p_goal_tracker_upserts,p_goal_tracker_tombstones,p_goal_upserts,p_goal_tombstones,p_goal_check_in_upserts,p_goal_check_in_tombstones,p_energy_upserts)
$$;

revoke all on function private.apply_staged_sync(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) from public,anon;
grant execute on function private.apply_staged_sync(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) to authenticated,service_role;
revoke all on function public.apply_staged_sync(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) from public,anon;
grant execute on function public.apply_staged_sync(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) to authenticated,service_role;

comment on function public.apply_staged_sync(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,timestamptz,boolean,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) is
    'Staged-sync push: saves each record in its own sub-transaction and returns {rejected_older:[{entity,id}], failed:[{entity,id,reason}]}. Whole-upload checks and full wipe stay all-or-nothing';

-- Prove no stale apply_staged_sync overload or old private helper remains, and
-- that both public and private expose exactly the current 47-argument signature.
do $verify$
declare
    v_bad text;
begin
    select string_agg(n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', ', ' order by n.nspname, p.proname)
    into v_bad
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')
      and p.proname like 'apply\_staged\_sync%'
      and (
          p.proname <> 'apply_staged_sync'
          or p.prorettype <> 'jsonb'::regtype
          or p.pronargs <> 47
      );

    if v_bad is not null then
        raise exception 'STAGED_SYNC_FUNCTIONS_NOT_CURRENT: %', v_bad;
    end if;

    if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'apply_staged_sync' and p.pronargs = 47) <> 1
       or (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'private' and p.proname = 'apply_staged_sync' and p.pronargs = 47) <> 1 then
        raise exception 'STAGED_SYNC_FUNCTIONS_MISSING';
    end if;
end
$verify$;
