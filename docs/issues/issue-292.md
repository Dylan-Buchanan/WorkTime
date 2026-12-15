# Title: Store Project Manager Projects and Tasks as synced records

## Issue Summary

The **Project Manager** is the only synced domain stored as a single JSON document (`public.pm_state.data`), merged whole-value last-write-wins on `pmUpdatedAt`. Any local Project Manager write restamps the whole document with `now`, so a Surface that has been away beats newer account data and replaces every Project and Task at once. This issue replaces that storage with per-item records — `pm_projects` and `pm_tasks` — and changes `apply_staged_sync` to merge them per record, with tombstones, like every other list. The client and the `{projects, tasks, meta}` in-memory shape are the next issue (issue-292); this one delivers the storage, the migration, and the server contract.

**Issues Required**: None

**Feature**: F-014 · **Executor**: codex/gpt-6.3-astra · **Covers**: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-10, AC-12

## Requirements to Complete the Issue

1. R-1: `public.pm_projects` and `public.pm_tasks` exist with one row per Project/Task: `owner_id`, `id` (text, because Project and Task IDs are client-generated UUID strings), `data` (jsonb holding the existing `Project`/`PMTask` object), `updated_at` (the item's own Edit time). Both are keyed `(owner_id, id)`, owned by RLS exactly like `pm_state`, and granted to authenticated owners for select/insert/update/delete following the existing per-record tables. (AC-4, AC-10)
2. R-2: A one-time migration explodes every existing `pm_state.data->'projects'` and `->'tasks'` object into rows, using each item's own `updatedAt` and falling back to the document's `updated_at` when an item has none. It is idempotent (`on conflict (owner_id, id) do nothing`), runs in the same migration as the table creation, and leaves `pm_state.data` readable until the rows are verified. (AC-3)
3. R-3: `apply_staged_sync` accepts `p_pm_project_upserts`, `p_pm_task_upserts`, `p_pm_project_tombstones`, and `p_pm_task_tombstones`, applies tombstones before upserts, and gates each row on the existing per-item rule: an upsert wins only when strictly later than greatest(updated_at, deleted_at); an idempotent replay whose `updated_at` equals the stored `updated_at` and whose `data` equals the stored `data` on a live row is accepted as a no-op and not reported, while an equal stamp with different data or any stamp not strictly later is `rejected_older`. A rejected row is reported in `rejected_older` with `entity` `"pm_project"` / `"pm_task"` and its `id`; a failed row goes to `failed` with the same entity names. (AC-1, AC-2, AC-4)
4. R-4: Store each deletion in the item's nullable `deleted_at`. Accept a tombstone when `updated_at <= deleted_at`, keeping the data, or report `rejected_older` and leave the live row unchanged. For a deleted row accept and keep the later deletion; a tombstone identical to the stored deletion (same `deleted_at` on an already deleted row) is accepted as a no-op. For a missing row insert `{}` with both times set to the deletion time. Apply tombstones before upserts. Only an Edit time strictly later than both stored times clears the deletion, even across calls. Deleting a Project leaves its Tasks unchanged. (AC-5, AC-12)
5. R-5: `pm_state` stops carrying Projects and Tasks. It keeps one row per owner for `meta` only, and the RPC's `p_pm_data`/`p_pm_updated_at` parameters are replaced by `p_pm_meta` and `p_pm_meta_updated_at` so no caller can write a document over the records. `pm_state` meta is written only when `p_pm_meta_updated_at` is strictly later than the stored `pm_state.updated_at`, and the stored `updated_at` is set to `p_pm_meta_updated_at` (not `now()`). An identical meta at an equal stamp is an accepted no-op; otherwise a meta that is not written reports `rejected_older` with `entity` `pm_state`. A meta with no `initializedAt` is still a valid value. The private function and its public wrapper change together. (AC-4, AC-10)
6. R-6: `SupabaseDataAccess.pull` reads `pm_projects` and `pm_tasks` (paged, like the other lists) alongside `pm_state`, and `SupabaseDataAccess.push` sends the four new arrays; `SyncSnapshot` keeps its shape in this issue but gains the new collections only where the server-facing types require it. No client merge behavior changes here. (AC-4)
7. R-7: Settings, Timer state, tasks, logs, habits, to-dos, goals, pets, energy, and GitHub repository preferences keep their current RPC behavior and their current tests. (AC-11 is owned by issue-292; this issue must not regress the others.)

## Steps to Reproduce the Problem

1. Sign in on two Surfaces and open **Project Manager** on both so each holds a copy of `pm_state`.
2. On Surface B (the stale one), change one Task's **Status** and close the tab.
3. On Surface A, rename several Tasks and move one to another Project; sync.
4. Open Surface B, which now has a newer local `pmUpdatedAt` because a local write restamped the document; sync.
5. Surface A's renames and moves are gone: `pm_state.data` was replaced whole by B's snapshot.

## Testing

- `integration/localFirstSync.integration.test.ts`: extend the stale-singleton suite (`:250-290`) with the per-record outcome matrix: a stale Project Manager Task upsert is `rejected_older`; an equal-stamp upsert is rejected; a later Edit time is accepted; a Project and a Task in the same call are judged independently; a tombstone older than the stored row is `rejected_older` and the row survives; a tombstone at or after the Edit time sets `deleted_at`; a later call rejects older and equal upserts with `rejected_older`, including for previously missing items; repeated deletions keep the latest time; a strictly newer edit revives the item and clears `deleted_at`. Deleting a Project preserves its Tasks.
- Same file: a migration test that seeds a `pm_state` document with Projects and Tasks (some missing `updatedAt`), runs the migration, and asserts one row per item with the expected `updated_at`; run it twice and assert no duplicates.
- `integration/SupabaseDataAccess.integration.test.ts`: paged reads of both new tables and singleton `pm_state` still work; push payloads carry the arrays; a `failed` entry for `pm_task` surfaces the entity.
- `integration/rpcPrivileges.integration.test.ts`: anonymous and cross-owner access to `pm_projects`/`pm_tasks` is denied; the RPC remains owner-scoped.
- `pnpm run build`, `pnpm run lint`, and the full integration suite against local Supabase (`supabase db reset` first).

## Context

### New Files

- `supabase/migrations/20261214000000_pm_records.sql` — tables, RLS/grants, the data move, and the new `apply_staged_sync` signature. Pick the next timestamp after `supabase/migrations/20261213000000_github_repo_hidden.sql`; do not edit the existing per-record migration in place.

### Remove Files

None.

### Change Files

#### Project Manager storage (R-1, R-2, R-5)

Code Source: `supabase/migrations/20260801000000_foundation.sql:39`, `supabase/migrations/20260802000000_sync_metadata.sql:25-42`

Code Description: `pm_state` holds `owner_id`, `data jsonb`, `updated_at`, with `data` being `{ projects, tasks, meta }` and a touch trigger on `updated_at`.

Code Change Description: Add `pm_projects` and `pm_tasks` with `(owner_id, id)` primary keys, `data jsonb not null`, `updated_at timestamptz not null`, a per-owner index, RLS policies matching `pm_state`, and authenticated grants. Move `data->'projects'`/`data->'tasks'` into rows with `jsonb_each`, then leave `pm_state` holding `{ meta }` only. Write the move as a `do $$ ... $$` block so it runs exactly once per database.

```sql
-- shape, not the final SQL
create table public.pm_tasks (
    owner_id uuid not null references auth.users (id) on delete cascade,
    id text not null,
    data jsonb not null,
    updated_at timestamptz not null,
    primary key (owner_id, id)
);

insert into public.pm_tasks (owner_id, id, data, updated_at)
select s.owner_id, e.key, e.value,
       coalesce((e.value ->> 'updatedAt')::timestamptz, s.updated_at)
from public.pm_state s
cross join lateral jsonb_each(coalesce(s.data -> 'tasks', '{}'::jsonb)) as e
on conflict (owner_id, id) do nothing;
```

#### Per-record merge in the RPC (R-3, R-4, R-5)

Code Source: `supabase/migrations/20261201010000_per_record_staged_sync.sql:96-106` (signature), `:144-190` (task tombstones), `:212-242` (task upserts), `:441-459` (the whole-document `pm_state` write), `:896` (outcome), `:933-943` (public wrapper)

Code Description: The RPC takes `p_pm_data`/`p_pm_updated_at`, writes `pm_state` whole when `excluded.updated_at > pm_state.updated_at`, and reports only accepted/rejected/failed entity IDs. Everything else in the RPC already uses the per-record loop shape this issue needs.

Code Change Description: Replace the four `p_pm_*` parameters with the two upsert arrays and two tombstone arrays, add the loops in the same shape as the task ones (tombstones first, then LWW upserts, each in its own `begin/exception` so one bad row does not fail the call), and drop the whole-document write. Keep `p_pm_meta` writing `pm_state.data = jsonb_build_object('meta', p_pm_meta)` so `meta.initializedAt` still syncs.

```sql
-- upsert gate, same shape as public.tasks at :216-242
insert into public.pm_tasks (owner_id, id, data, updated_at)
values (v_owner, v_row ->> 'id', v_row -> 'data', (v_row ->> 'updated_at')::timestamptz)
on conflict (owner_id, id) do update
set data = excluded.data, updated_at = excluded.updated_at
where excluded.updated_at > public.pm_tasks.updated_at;
```

#### Transport (R-6)

Code Source: `src/lib/data/SupabaseDataAccess.ts:643-669` (pull), `:860-941` (push), `:293-331` (`parsePushOutcome`)

Code Description: `pull` reads 21 sources and assembles one `SyncSnapshot`; `push` makes one `apply_staged_sync` call; `parsePushOutcome` returns `rejected_older`/`failed` keyed by `entity` and `id`.

Code Change Description: Add paged reads for `pm_projects` and `pm_tasks` and carry them on the snapshot; send the four new arrays from the push plan; accept the two new entity names in response parsing. The client merge still uses the document in this issue, so keep the old fields populated from the new rows by rebuilding `{projects, tasks, meta}` in `pull` — issue-292 removes that adapter.

Files Using: `src/lib/data/sync/SyncCoordinator.ts` (pull/merge/push), `src/lib/data/sync/merge.ts`, `src/lib/data/staging/types.ts` (`SyncSnapshot`)

#### Tests and docs (R-7)

Code Source: `integration/localFirstSync.integration.test.ts`, `docs/architecture.md` "Upload and merge"

Code Change Description: Keep the existing whole-value PM assertions only where they still describe `pm_state` `meta`; replace the rest with the new matrix. Update the architecture rule to point at ADR-0005 once the client half lands (issue-292).

## Notes

- Product decisions, acceptance criteria, and the deleted-Project behavior live in `docs/work/features/F-014-project-manager-merges-per-task-and-project.md` and `docs/adr/0005-project-manager-merges-per-task-and-project.md`.
- Use `data jsonb` per row rather than one column per field. The point of this issue is per-item conflict resolution and per-item deletion, not a relational projection of every PM field; the client still reads the same object shape.
- A Project is deleted by a tombstone and its Tasks keep their `projectId`, which may then point at nothing. Do not cascade the delete here: F-014 AC-5 requires the Tasks to survive with no Project, and the client resolves a dangling `projectId` to no Project.
- Project and Task IDs are `crypto.randomUUID()` strings in production but `"p1"`-style in fixtures, so use `text`, not `uuid`.
- Do not touch `settings` or `timer_state`; they stay whole-value last-write-wins.

- Part of the S-003 fix for #277: a stale Surface must not damage the account.
