# Title: Sync: save each record on its own and report which records the server rejected or refused

## Issue Summary

`apply_staged_sync` saves the whole upload in one transaction, and Postgres's per-row `where excluded.updated_at > stored.updated_at` checks silently skip records the server already has a newer version of. This causes two problems:

1. **One bad record fails everything.** A check constraint, cast or foreign-key error on any row rolls back the whole upload. The sync shows "Sync failed", and every other **Staged change** stays local.
2. **Rejected records are recorded as uploaded.** The function returns `void`, so `pushedSnapshotFromPlan` / `commitAcknowledgedPush` advance the **Last-synced copy** for every planned record, including ones the server skipped as older. The next pull then overwrites the local edit, silently losing it.

This issue makes the upload save each record on its own and return two lists: **rejected as older** and **failed** (with a reason). The client records only accepted records as uploaded. Records rejected as older stay **Staged changes** and are merged field by field on the next sync (with #240's stamp bump they then go through). Failed records stay pending and are returned to the caller for the warning in #243.

No compatibility with older installed desktop apps is needed (F-001 decision), so database function signatures may change.

Parent tracking issue: #231. Feature file: `docs/work/features/F-001-uploads-never-stall.md`.

**Issues Required**: #239, #240, #241

**Feature**: F-001 · **Executor**: opus-5.5 · **Covers**: AC-5, AC-7, AC-10

## Requirements to Complete the Issue

1. R-1: `public.apply_staged_sync` returns `jsonb`, shaped as `{ "rejected_older": [{ "entity": text, "id": text }], "failed": [{ "entity": text, "id": text, "reason": text }] }`. Empty lists when everything was accepted. It must be dropped and recreated, because a return type can't be changed with `create or replace`.
2. R-2: Each record's write (each upsert, tombstone delete and singleton write) runs in its own sub-transaction (`begin … exception when others … end`). An error on that record undoes only that record and adds it to `failed`. Use a stable, user-safe reason (constraint name or SQLSTATE class mapped to short text such as "value out of range" or "linked item missing"), not raw `SQLERRM`.
3. R-3: An upsert whose LWW `where` clause matched nothing (`GET DIAGNOSTICS row_count = 0` on the conflict path) is added to `rejected_older`. A tombstone delete gated by `updated_at <= deleted_at` that leaves a newer row in place is added to `rejected_older`; a delete whose row is already gone is accepted. Insert-only rows (logs, habit completions, to-do completions with `on conflict do nothing`) are always accepted.
4. R-4: Checks that apply to the whole upload stay fatal and still fail the RPC: auth/owner checks (`AUTH_OWNER_REQUIRED`), `WIPE_REQUIRES_DEFAULT_SINGLETONS`, `GOALS_ARCHIVE_ONLY`, `GOAL_PROJECT_LINK_MODE_REQUIRED`. Full wipe stays all-or-nothing: when `p_full_wipe` is true, a per-record error fails the whole call (AC-10).
5. R-5: `SyncRemote.push` returns `Promise<PushOutcome>`, and `SupabaseDataAccess.push` parses the jsonb into it. A missing or malformed response is a transport error, never "all accepted".
6. R-6: `SyncCoordinator.syncOnce` removes rejected and failed records from `plan.acknowledged` before `pushedSnapshotFromPlan` and `commitAcknowledgedPush`. Those records keep their old **Last-synced copy** and their **Edit time**, so they stay **Pending items** and are retried on the next sync.
7. R-7: `SyncResult` gains `unsynced: UnsyncedRecord[]` (`{ entity, id, reason }`) built from `failed`. Rejected-as-older records are not included (no message, per F-001). #243 adds names and UI.
8. R-8: `complete_timer` and `persist_transition` are unchanged. With #241, the completion winner reads the task from the pull, so a task write the completion check rejected as older is already handled by the normal merge.

## Steps to Reproduce the Problem

1. **One failure blocks all:** stage a valid task edit plus a goal with a blank title (violates its check constraint), then sync. The whole upload fails and the task edit doesn't reach Supabase.
2. **Silent loss:** on **Surface** A, edit a task's name and sync. On **Surface** B (still holding the older copy), edit the same task's name with an older **Edit time** and sync. B records the push as accepted; on B's next sync, its edit is overwritten without a merge.

## Testing

- `pnpm test:integration` (local stack), new cases:
  - A batch with one constraint-violating row and several valid rows of other types: the valid rows are stored, the response lists exactly the bad row under `failed` with a mapped reason.
  - An upsert older than the stored row is listed under `rejected_older`, and the stored row is unchanged.
  - A tombstone older than the stored row is listed under `rejected_older`.
  - A full-wipe batch with a bad row fails the whole call and changes nothing.
  - A missing session still fails the whole call.
- `src/lib/data/SupabaseDataAccess.test.ts`: parses the response into `PushOutcome`, including empty lists, and throws on a malformed response.
- `src/lib/data/sync/SyncCoordinator.test.ts`:
  - With a fake remote that rejects one task as older and fails one habit: other records are committed, the two stay pending with their **Edit times** and old **Last-synced copies**, and `result.unsynced` lists only the habit.
  - The next sync (remote now holds a newer task) merges field by field and pushes the task with a stamp after the remote's.
- `src/lib/data/sync/merge.test.ts`: `commitAcknowledgedPush` with a filtered acknowledgement leaves the excluded records pending.
- `pnpm test:unit` passes.

## Context

### New Files

#### Migration (R-1 to R-4)

`supabase/migrations/<after #239's migration>_per_record_staged_sync.sql`

Today the public wrapper is `language sql` and calls `private.apply_staged_sync(...)`, which `perform`s a chain of `apply_staged_sync_without_*` functions (energy → goals → pets → todos → …). Each one is a `void` plpgsql function that loops over `jsonb_array_elements`. One workable shape: the public function creates a transaction-local accumulator (e.g. `create temp table if not exists pg_temp.staged_sync_outcome(kind text, entity text, id text, reason text) on commit drop`, truncated at start), each row loop wraps its statement in a sub-block that records into it, and the public function returns the aggregated jsonb. Restructuring the chain to return jsonb is also acceptable. Keep `security invoker`, `set search_path = ''`, and the revoke/grant lines for both public and private signatures.

Each function must be edited at its **latest** definition. Find it by searching `supabase/migrations` for `function public.<name>` / `function private.<name>` and taking the newest file. The public wrapper is in `20261115010000_energy_staged_sync_rpc.sql:67-111`. Per-entity LWW clauses are in `20261108000000_log_work_window_id.sql` (tasks :319, settings :353, timer :364, habits :440, PM :473), `20261105000000_todo_descriptions.sql:101`, `20260920010000_*` (pets :54-62), `20261114000000_goal_project_links.sql:81,92,99`, and `20261115010000_energy_staged_sync_rpc.sql:63`.

Per-row pattern (task example; current loop body at `20261108000000_log_work_window_id.sql:292-321`):

```sql
for v_task in select * from jsonb_array_elements(p_task_upserts) loop
    begin
        insert into public.tasks (...) values (...)
        on conflict (id, owner_id) do update set ...
        where excluded.updated_at > public.tasks.updated_at;
        get diagnostics v_count = row_count;
        if v_count = 0 then
            insert into pg_temp.staged_sync_outcome values ('rejected_older', 'tasks', v_task ->> 'id', null);
        end if;
    exception when others then
        if p_full_wipe then raise; end if;
        insert into pg_temp.staged_sync_outcome values ('failed', 'tasks', v_task ->> 'id', private.sync_failure_reason(sqlstate, constraint_name));
    end;
end loop;
```

### Remove Files

None.

### Change Files

#### Transport (R-5)

Code Source: `src/lib/data/SupabaseDataAccess.ts` (`push`, ~:629-711); `src/lib/data/sync/types.ts` (`SyncRemote`, :19-30)
Code Description: Converts a `PushPlan` into named RPC arguments; currently ignores the response body.
Code Change Description: Return a parsed `PushOutcome`. Map `entity` strings onto the `AcknowledgedChanges` keys (e.g. `tasks` upsert → `taskUpserts`, tombstone → `taskTombstones`, `settings` → `settings`).

```ts
export interface PushOutcome {
    rejectedOlder: Array<{ entity: AcknowledgedEntity; id: string }>;
    failed: Array<{ entity: AcknowledgedEntity; id: string; reason: string }>;
}
```

#### Acknowledgement (R-6, R-7)

Code Source: `src/lib/data/sync/SyncCoordinator.ts` (`syncOnce` step 4, ~:298-306; `pushedSnapshotFromPlan`, :56-174); `src/lib/data/sync/merge.ts` (`commitAcknowledgedPush`, ~:1712-1861); `src/lib/data/DataAccess.ts` (`SyncResult`, :37)
Code Change Description: Add `withoutRejected(plan, outcome): PushPlan`, which drops the listed ids from `plan.acknowledged`, and feed the filtered plan to both functions. Add `unsynced` to `SyncResult` (and to `currentBestEffortResult`).

```ts
const plan = buildPushPlan(latest, this.now());
if (isPlanNonEmpty(plan)) {
    await this.remote.push(this.ownerId, plan);
    await this.store.update(this.ownerId, (current) => {
        if (current.lastSynced === null) return current;
        return commitAcknowledgedPush(current, plan, pushedSnapshotFromPlan(current, plan));
    });
}
```

## Notes

- Executor is Opus 5.5 because this rewrites a chain of about nine SQL functions. A mistake can break full wipe's all-or-nothing guarantee, or quietly record a rejected record as uploaded.
- `InMemoryDataAccess` and any test fakes implementing `SyncRemote.push` must return a `PushOutcome`.
