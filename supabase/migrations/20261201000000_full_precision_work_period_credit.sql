-- Store fractional Work period credit at full precision (ADR-0001).
--
-- public.tasks.completed_pomodoros and public.pomodoro_logs.duration_minutes
-- were real (single precision) while the engine credits fractional Work
-- periods in double precision, so a value such as 0.1 + 0.2 came back rounded
-- as 0.3 and sync reported a phantom Pending item. Alter both columns to
-- double precision (their defaults and >= 0 checks are preserved) and recreate
-- every currently live function that still casts these values with ::real.
-- Older migrations are not edited.

alter table public.tasks
    alter column completed_pomodoros type double precision,
    alter column completed_pomodoros set default 0;
alter table public.pomodoro_logs
    alter column duration_minutes type double precision;

-- PostgREST writes float8 with the session's extra_float_digits. This project's
-- Postgres image pins it to 0 (15 significant digits), which drops the last bits
-- of a stored value such as 0.30000000000000004 on the way out even though
-- double precision holds it exactly. Restore PostgreSQL's round-trip default so
-- fractional Work period credit survives the pull (ADR-0001, AC-4).
alter role authenticator set extra_float_digits = 1;

-- Pooled PostgREST connections only pick this up after they reconnect, so
-- restart PostgREST (or wait for the pool to recycle) after deploying. Until
-- then, ADR-0001's single-precision comparison keeps a rounded value from
-- surfacing as a phantom Pending item.

-- Bodies copied verbatim from their newest live definitions in
-- 20261108000000_log_work_window_id.sql, with ::real replaced by
-- ::double precision. persist_transition and complete_timer were last defined
-- there; apply_staged_sync_without_todos is still reached by the live
-- apply_staged_sync wrapper chain (the later wrappers delegate to it).



create or replace function public.persist_transition(
    p_tasks jsonb,
    p_logs jsonb,
    p_settings jsonb,
    p_timer_data jsonb,
    p_timer_new_generation boolean,
    p_timer_updated_at timestamptz default null
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
    v_owner uuid := auth.uid();
    v_task jsonb;
    v_log jsonb;
begin
    if v_owner is null then
        raise exception 'AUTH_OWNER_REQUIRED';
    end if;

    if p_tasks is not null then
        for v_task in select * from jsonb_array_elements(p_tasks)
        loop
            insert into public.tasks (owner_id, id, name, target_pomodoros, completed_pomodoros, created_at, completed_at, break_skips, archived, updated_at)
            values (
                v_owner,
                (v_task ->> 'id')::uuid,
                v_task ->> 'name',
                (v_task ->> 'target_pomodoros')::integer,
                (v_task ->> 'completed_pomodoros')::double precision,
                (v_task ->> 'created_at')::timestamptz,
                nullif(v_task ->> 'completed_at', '')::timestamptz,
                coalesce((v_task ->> 'break_skips')::integer, 0),
                coalesce((v_task ->> 'archived')::boolean, false),
                coalesce((v_task ->> 'updated_at')::timestamptz, now())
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
                updated_at = excluded.updated_at;
        end loop;
    end if;

    if p_logs is not null then
        for v_log in select * from jsonb_array_elements(p_logs)
        loop
            insert into public.pomodoro_logs (owner_id, id, task_id, duration_minutes, finished_at, was_break, break_skipped, work_window_id)
            values (
                v_owner,
                (v_log ->> 'id')::uuid,
                (v_log ->> 'task_id')::uuid,
                (v_log ->> 'duration_minutes')::double precision,
                (v_log ->> 'finished_at')::timestamptz,
                coalesce((v_log ->> 'was_break')::boolean, false),
                coalesce((v_log ->> 'break_skipped')::boolean, false),
                nullif(v_log ->> 'work_window_id', '')
            )
            on conflict (owner_id, id)
            do nothing;
        end loop;
    end if;

    if p_settings is not null then
        insert into public.settings (owner_id, data)
        values (v_owner, p_settings)
        on conflict (owner_id)
        do update set data = excluded.data;
    end if;

    if p_timer_data is not null then
        insert into public.timer_state (owner_id, data, completed, updated_at)
        values (v_owner, p_timer_data, false, coalesce(p_timer_updated_at, now()))
        on conflict (owner_id)
        do update set
            data = excluded.data,
            completed = case when p_timer_new_generation then false else timer_state.completed end,
            updated_at = excluded.updated_at
        where excluded.updated_at > public.timer_state.updated_at;
    end if;
end;
$$;

create or replace function public.complete_timer(
    p_expected_timer jsonb,
    p_timer_data jsonb,
    p_log jsonb,
    p_task jsonb
)
returns table (applied boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
    v_owner uuid := auth.uid();
    v_rows integer;
begin
    if v_owner is null then
        raise exception 'AUTH_OWNER_REQUIRED';
    end if;

    update public.timer_state
        set data = p_timer_data,
            completed = true,
            updated_at = coalesce((p_log ->> 'finished_at')::timestamptz, now())
        where owner_id = v_owner
          and completed = false
          and data @> jsonb_build_object('timer', p_expected_timer);
    get diagnostics v_rows = row_count;

    if v_rows = 0 then
        return query select false;
        return;
    end if;
    if v_rows <> 1 then
        raise exception 'COMPLETION_TOO_MANY_ROWS: %', v_rows;
    end if;

    if p_log is not null then
        insert into public.pomodoro_logs (owner_id, id, task_id, duration_minutes, finished_at, was_break, break_skipped, work_window_id)
        values (
            v_owner,
            (p_log ->> 'id')::uuid,
            (p_log ->> 'task_id')::uuid,
            (p_log ->> 'duration_minutes')::double precision,
            (p_log ->> 'finished_at')::timestamptz,
            coalesce((p_log ->> 'was_break')::boolean, false),
            coalesce((p_log ->> 'break_skipped')::boolean, false),
            nullif(p_log ->> 'work_window_id', '')
        )
        on conflict (owner_id, id)
        do nothing;
    end if;

    if p_task is not null then
        insert into public.tasks (owner_id, id, name, target_pomodoros, completed_pomodoros, created_at, completed_at, break_skips, archived, updated_at)
        values (
            v_owner,
            (p_task ->> 'id')::uuid,
            p_task ->> 'name',
            (p_task ->> 'target_pomodoros')::integer,
            (p_task ->> 'completed_pomodoros')::double precision,
            (p_task ->> 'created_at')::timestamptz,
            nullif(p_task ->> 'completed_at', '')::timestamptz,
            coalesce((p_task ->> 'break_skips')::integer, 0),
            coalesce((p_task ->> 'archived')::boolean, false),
            coalesce((p_task ->> 'updated_at')::timestamptz, now())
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
    end if;

    return query select true;
end;
$$;

create or replace function public.apply_staged_sync_without_todos(
    p_task_upserts jsonb,
    p_task_tombstones jsonb,
    p_log_upserts jsonb,
    p_log_tombstones jsonb,
    p_habit_upserts jsonb,
    p_habit_tombstones jsonb,
    p_habit_completion_upserts jsonb,
    p_habit_completion_tombstones jsonb,
    p_settings_data jsonb,
    p_settings_updated_at timestamptz,
    p_timer_data jsonb,
    p_timer_updated_at timestamptz,
    p_timer_new_generation boolean,
    p_pm_data jsonb,
    p_pm_updated_at timestamptz,
    p_full_wipe boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_owner uuid := auth.uid();
    v_task jsonb;
    v_log jsonb;
    v_habit jsonb;
    v_habit_completion jsonb;
begin
    if v_owner is null then
        raise exception 'AUTH_OWNER_REQUIRED';
    end if;

    if p_full_wipe then
        delete from public.tasks where owner_id = v_owner;
        delete from public.pomodoro_logs where owner_id = v_owner;
        delete from public.settings where owner_id = v_owner;
        delete from public.timer_state where owner_id = v_owner;
        -- pm_state is deliberately outside the full-wipe scope and is not
        -- deleted. habits and habit_completions are likewise preserved through
        -- a wipe; their deltas still apply in the shared blocks below.

        -- A wipe must end with default settings and a completed=false timer row,
        -- so non-null default payloads are required before reinserting them.
        if p_settings_data is null or p_timer_data is null then
            raise exception 'WIPE_REQUIRES_DEFAULT_SINGLETONS';
        end if;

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
        -- deletion; a newer remote update survives and is adopted on the next
        -- pull.
        if p_task_tombstones is not null then
            for v_task in select * from jsonb_array_elements(p_task_tombstones)
            loop
                delete from public.tasks
                where owner_id = v_owner
                  and id = (v_task ->> 'id')::uuid
                  and updated_at <= (v_task ->> 'deleted_at')::timestamptz;
            end loop;
        end if;

        -- Log tombstones are immutable identity deletes by (owner_id, id).
        if p_log_tombstones is not null then
            for v_log in select * from jsonb_array_elements(p_log_tombstones)
            loop
                delete from public.pomodoro_logs
                where owner_id = v_owner
                  and id = (v_log ->> 'id')::uuid;
            end loop;
        end if;

        -- Task upserts are LWW-gated so an older client snapshot cannot
        -- overwrite a row that changed after the pull.
        if p_task_upserts is not null then
            for v_task in select * from jsonb_array_elements(p_task_upserts)
            loop
                insert into public.tasks (owner_id, id, name, target_pomodoros, completed_pomodoros, created_at, completed_at, break_skips, archived, updated_at)
                values (
                    v_owner,
                    (v_task ->> 'id')::uuid,
                    v_task ->> 'name',
                    (v_task ->> 'target_pomodoros')::integer,
                    (v_task ->> 'completed_pomodoros')::double precision,
                    (v_task ->> 'created_at')::timestamptz,
                    nullif(v_task ->> 'completed_at', '')::timestamptz,
                    coalesce((v_task ->> 'break_skips')::integer, 0),
                    coalesce((v_task ->> 'archived')::boolean, false),
                    coalesce((v_task ->> 'updated_at')::timestamptz, now())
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
            end loop;
        end if;

        -- Log upserts replay the same client UUID as a no-op via the per-owner
        -- unique (owner_id, id) conflict target.
        if p_log_upserts is not null then
            for v_log in select * from jsonb_array_elements(p_log_upserts)
            loop
                insert into public.pomodoro_logs (owner_id, id, task_id, duration_minutes, finished_at, was_break, break_skipped, work_window_id)
                values (
                    v_owner,
                    (v_log ->> 'id')::uuid,
                    (v_log ->> 'task_id')::uuid,
                    (v_log ->> 'duration_minutes')::double precision,
                    (v_log ->> 'finished_at')::timestamptz,
                    coalesce((v_log ->> 'was_break')::boolean, false),
                    coalesce((v_log ->> 'break_skipped')::boolean, false),
                    nullif(v_log ->> 'work_window_id', '')
                )
                on conflict (owner_id, id)
                do nothing;
            end loop;
        end if;

        -- Singleton rows are whole-row LWW upserts with explicit client
        -- timestamps.
        if p_settings_data is not null then
            insert into public.settings (owner_id, data, updated_at)
            values (v_owner, p_settings_data, coalesce(p_settings_updated_at, now()))
            on conflict (owner_id)
            do update set
                data = excluded.data,
                updated_at = excluded.updated_at
            where excluded.updated_at > public.settings.updated_at;
        end if;

        if p_timer_data is not null then
            insert into public.timer_state (owner_id, data, completed, updated_at)
            values (v_owner, p_timer_data, false, coalesce(p_timer_updated_at, now()))
            on conflict (owner_id)
            do update set
                data = excluded.data,
                completed = case when p_timer_new_generation then false else timer_state.completed end,
                updated_at = excluded.updated_at
            where excluded.updated_at > public.timer_state.updated_at;
        end if;
    end if;

    -- Habit and completion deltas sit outside the full-wipe branch so they still
    -- apply when a wipe runs; the wipe itself never deletes either habit table.
    -- Tombstones are applied before upserts so removal/re-check batches behave
    -- deterministically.

    -- Habit tombstones delete only rows that have not changed since the
    -- deletion; a newer remote update survives and is adopted on the next pull.
    if p_habit_tombstones is not null then
        for v_habit in select * from jsonb_array_elements(p_habit_tombstones)
        loop
            delete from public.habits
            where owner_id = v_owner
              and id = (v_habit ->> 'id')::uuid
              and updated_at <= (v_habit ->> 'deleted_at')::timestamptz;
        end loop;
    end if;

    -- Completion tombstones are identity deletes by (owner_id, id). A tombstone
    -- carrying habit_id provenance (a hard-delete cascade) is skipped when the
    -- parent habit was updated after the deletion stamp, so a newer remote edit
    -- that revives the habit keeps its completion history; the cascade would
    -- already remove the rows when the habit deletion itself succeeds.
    -- Unprovenanced tombstones (individual unchecks) delete unconditionally.
    if p_habit_completion_tombstones is not null then
        for v_habit_completion in select * from jsonb_array_elements(p_habit_completion_tombstones)
        loop
            if (v_habit_completion ? 'habit_id') then
                delete from public.habit_completions hc
                where hc.owner_id = v_owner
                  and hc.id = (v_habit_completion ->> 'id')::uuid
                  and not exists (
                      select 1 from public.habits h
                      where h.owner_id = v_owner
                        and h.id = (v_habit_completion ->> 'habit_id')::uuid
                        and h.updated_at > (v_habit_completion ->> 'deleted_at')::timestamptz
                  );
            else
                delete from public.habit_completions
                where owner_id = v_owner
                  and id = (v_habit_completion ->> 'id')::uuid;
            end if;
        end loop;
    end if;

    -- Habit upserts are LWW-gated so an older client snapshot cannot overwrite
    -- a row that changed after the pull.
    if p_habit_upserts is not null then
        for v_habit in select * from jsonb_array_elements(p_habit_upserts)
        loop
            insert into public.habits (owner_id, id, name, description, color, frequency, position, is_archived, created_at, updated_at)
            values (
                v_owner,
                (v_habit ->> 'id')::uuid,
                v_habit ->> 'name',
                coalesce(v_habit ->> 'description', ''),
                v_habit ->> 'color',
                v_habit ->> 'frequency',
                coalesce((v_habit ->> 'position')::integer, 0),
                coalesce((v_habit ->> 'is_archived')::boolean, false),
                (v_habit ->> 'created_at')::timestamptz,
                coalesce((v_habit ->> 'updated_at')::timestamptz, now())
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
        end loop;
    end if;

    -- Completion upserts carry client ids/timestamps but replay as no-ops
    -- through the (habit_id, bucket) idempotency key; they never turn into
    -- updates.
    if p_habit_completion_upserts is not null then
        for v_habit_completion in select * from jsonb_array_elements(p_habit_completion_upserts)
        loop
            insert into public.habit_completions (owner_id, id, habit_id, bucket, created_at, updated_at)
            values (
                v_owner,
                (v_habit_completion ->> 'id')::uuid,
                (v_habit_completion ->> 'habit_id')::uuid,
                v_habit_completion ->> 'bucket',
                coalesce((v_habit_completion ->> 'created_at')::timestamptz, now()),
                coalesce((v_habit_completion ->> 'updated_at')::timestamptz, now())
            )
            on conflict (habit_id, bucket)
            do nothing;
        end loop;
    end if;

    -- PM state is outside the full-wipe scope: an unrelated staged PM edit may
    -- be upserted alongside a wipe, but the wipe itself never deletes it.
    if p_pm_data is not null then
        insert into public.pm_state (owner_id, data, updated_at)
        values (v_owner, p_pm_data, coalesce(p_pm_updated_at, now()))
        on conflict (owner_id)
        do update set
            data = excluded.data,
            updated_at = excluded.updated_at
        where excluded.updated_at > public.pm_state.updated_at;
    end if;
end;
$$;

revoke all on function public.persist_transition(
    jsonb, jsonb, jsonb, jsonb, boolean, timestamptz
) from public, anon;
grant execute on function public.persist_transition(
    jsonb, jsonb, jsonb, jsonb, boolean, timestamptz
) to authenticated, service_role;

revoke all on function public.complete_timer(
    jsonb, jsonb, jsonb, jsonb
) from public, anon;
grant execute on function public.complete_timer(
    jsonb, jsonb, jsonb, jsonb
) to authenticated, service_role;

revoke all on function public.apply_staged_sync_without_todos(
    jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb,
    jsonb, timestamptz, jsonb, timestamptz, boolean, jsonb, timestamptz, boolean
) from public, anon, authenticated, service_role;

comment on function public.persist_transition(jsonb, jsonb, jsonb, jsonb, boolean, timestamptz) is
    'Atomically persists the table slices produced by one ordinary engine transition';
comment on function public.complete_timer(jsonb, jsonb, jsonb, jsonb) is
    'Atomically claims and completes one timer generation, inserting its log and task update';
comment on function public.apply_staged_sync_without_todos(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, timestamptz, jsonb, timestamptz, boolean, jsonb, timestamptz, boolean) is
    'Atomic push boundary for staged non-completion changes: tombstones, LWW-gated task/habit upserts, idempotent log/completion replays, and a scoped full wipe that preserves pm_state, habits, and habit completions. Completion tombstones with habit_id provenance are skipped when the parent habit was updated after the deletion, so a revived habit keeps its completion history';


-- Prove the migration reached every live definition: no function in the
-- application schemas may still cast Work period credit to real, and both
-- columns must now be double precision.
do $verify$
declare
    v_bad text;
begin
    select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname, p.proname)
    into v_bad
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')
      and p.prosrc like '%::real%';

    if v_bad is not null then
        raise exception 'FUNCTIONS_STILL_CAST_TO_REAL: %', v_bad;
    end if;

    if exists (
        select 1
        from information_schema.columns
        where table_schema = 'public'
          and ((table_name = 'tasks' and column_name = 'completed_pomodoros')
            or (table_name = 'pomodoro_logs' and column_name = 'duration_minutes'))
          and data_type <> 'double precision'
    ) then
        raise exception 'WORK_PERIOD_CREDIT_NOT_DOUBLE_PRECISION';
    end if;
end
$verify$;
