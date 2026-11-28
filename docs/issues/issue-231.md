# Title: Sync fails when a row differs from the baseline without an updated_at stamp, blocking all staged changes

## Tags

Complexity Classification: T4
Classification Reason: Deep sync/data-model bug rather than a single failure path. The same guard exists at seven sites in `src/lib/data/sync/merge.ts` (habits `:1227`, to-dos `:1258`, pet collections `:1343`, pet profile `:1392`, tasks `:1551`, timer `:1605`, PM `:1615`), and the requested scope also covers root causes in `applyCompletionWinner` (`src/lib/data/sync/timerCompletions.ts:129-152`), the server-side float4 `completed_pomodoros` (`supabase/migrations/20260801000000_foundation.sql:8` with `::real` casts through the RPC chain) versus float64 engine values, and per-entity push isolation inside `buildPushPlan`. A comparison/normalization fix would touch the shared `deepValuesEqual` contract (`src/lib/data/staging/serialization.ts:28`) consumed by `merge.ts`, `LocalStagingStore.ts`, `StagedDataAccess.ts` and `timerCompletions.ts`, so change detection and pending counts shift app-wide. Blast radius spans client sync, staging persistence and Postgres schema/RPCs; behaviour involves concurrency (LWW drops, completion-winner baseline rewrites); a wrong repair can lose local work, and a persisted schema/type change plus re-stamped baselines are not trivially reversible.

Severity: High
Severity Reason: While it repeats, no staged change reaches Supabase at all, other devices see stale data, and the pending badge grows without limit; the reported case was already at 30. It recurs after ordinary pomodoro work, and the only offered escape hatch ("Delete Changes") discards genuine unsynced work. It is not Critical because the staged values themselves stay intact in localStorage until the user discards them.

Needs research before implementation: Yes

### Research Needed

The failure is verified, but the correct repair contract is not yet decided, and choosing it wrongly either loses local work or silently re-loses pushes against server LWW.

- Define the canonical comparison that separates provable float4 rounding from real divergence (e.g. `Math.fround` equality), and confirm which entity fields are eligible — files: `src/lib/data/staging/serialization.ts:28` (`deepValuesEqual`), `src/lib/data/sync/merge.ts`, `src/lib/data/staging/LocalStagingStore.ts:282-316`.
- Decide the re-stamp timestamp and how a re-stamped row interacts with `where excluded.updated_at > public.tasks.updated_at` in `complete_timer` (`supabase/migrations/20261108000000_log_work_window_id.sql:160-185`) and the `apply_staged_sync` chain, so the repaired row is not silently dropped again.
- Choose between migrating `completed_pomodoros` to `double precision` (plus every `::real` cast in the RPC chain) and normalizing the value client-side; audit other `real` columns (`supabase/migrations/20260801000000_foundation.sql`).
- Confirm whether `applyCompletionWinner` may write the baseline task row at all after `SyncCoordinator.resolveCompletion` already re-pulls and merges, and how that interacts with the journal's `taskAfter`/`completedAt`.
- Determine whether `commitAcknowledgedPush` / `pushedSnapshotFromPlan` must stop advancing the baseline for rows the server rejected, and how a per-row skip is reported without a hard failure.
- Decide whether the per-entity isolation needs a new staging schema version or a one-time repair pass, and whether the failure surface must show which row is pending.

## Summary

Sync repeatedly fails with `Sync failed: Task "<id>" differs from the baseline but has no updated_at stamp. Your local changes are safe.` while the pending badge keeps growing (30 in the report). Nothing can be pushed until the offending row is repaired, so every staged change on that device stays local.

`buildPushPlan` (`src/lib/data/sync/merge.ts:1437`) treats a row as pending when its value differs from the `lastSynced` baseline, and refuses to build the plan unless the row also carries a LWW stamp (`taskUpdatedAt[id]` and the equivalents for habits, to-dos, pets, timer state and PM state). In the reported state the value differs from the baseline but no stamp exists, so the plan throws `MergeError`, `SyncCoordinator.syncOnce` step 4 aborts, and the same thing happens on the next attempt.

Two verified ways to reach that state:

1. `applyCompletionWinner` (`src/lib/data/sync/timerCompletions.ts:129-152`) rewrites the baseline task row to the journal's own prediction (`entry.taskAfter` at `entry.completedAt`) *after* the post-CAS pull and merge, and never re-stamps. If the server row differs from that prediction, local state (the pulled value) and baseline (the prediction) diverge with no stamp.
2. Value normalization: `public.tasks.completed_pomodoros` is Postgres `real` (float4, `supabase/migrations/20260801000000_foundation.sql:8`) but the engine credits fractional pomodoros in float64 (`src/lib/engine/timerCommands.ts:95,122`, `src/lib/engine/taskCommands.ts:36`) and the pull only applies `Number(...)` (`SupabaseDataAccess.validateTask`, `src/lib/data/SupabaseDataAccess.ts:218-232`). A value like `0.1 + 0.2` is `0.30000000000000004` locally and `0.3` from the server.

## Steps to Reproduce Context

1. Sign in on the desktop app and let the app sync once, so the staging record has a `lastSynced` baseline.
2. Work through pomodoros on tasks that accumulate fractional `completed_pomodoros` (interrupted sessions credit fractions), letting the timer complete naturally.
3. Press **Sync data** (or let a focus/visibility sync run).
4. The banner reads `Sync failed: Task "<uuid>" differs from the baseline but has no updated_at stamp. Your local changes are safe.` and the badge keeps its pending count; retrying reproduces the same failure.

## Requirements for completed issue

1. A row that differs from the baseline without a stamp no longer aborts the sync. The local value is treated as the pending edit: it is stamped and pushed, so no local work is discarded.
2. When the difference is provably a normalization artifact (same logical value, e.g. float4 vs float64 representation), the server value is adopted instead and the phantom pending item disappears.
3. The recovery applies to every entity guard with this message: tasks, habits, to-dos, pet collections/profile, timer state and PM state (`merge.ts:1227,1258,1343,1392,1551,1605,1615`).
4. One unrecoverable row can no longer block unrelated work: other tasks/logs/settings/habits/to-dos in the same attempt still push, and the surviving row stays visible in the pending count.
5. The underlying causes are removed: the completion-winner path no longer writes a baseline that disagrees with the pulled snapshot, and `completed_pomodoros` values that survive the server round trip compare equal on the next sync.
6. Existing sync semantics are unchanged: LWW stamps, tombstones, completion CAS/mask journal, full wipe, and the "cannot build a push plan before bootstrap" guard.

## Expected Behavior

- A normal sync after any mix of pomodoro completions and task edits finishes without a `MergeError`.
- A genuine unstamped local edit is preserved and pushed with a fresh stamp rather than throwing.
- Pending count returns to zero once the server acknowledges everything.
- Unrelated staged changes are never held back by a single problematic row.

## Actual Behavior

- `buildPushPlan` throws `MergeError: Task "<id>" differs from the baseline but has no updated_at stamp`, the whole attempt aborts, and the banner shows `Sync failed: ...`.
- Retrying re-pulls, re-merges and throws again in the same place, so the pending badge stays stuck.
- The only offered escape hatch, **Delete Changes**, discards real unsynced local work.

### Testing

1. `src/lib/data/sync/merge.test.ts`: `buildPushPlan` on a record whose task differs from the baseline with no stamp produces an upsert with a derived stamp instead of throwing, and the acknowledged commit clears it after the push.
2. Same suite: a difference that is only a numeric representation artifact (e.g. `0.30000000000000004` local vs `0.3` baseline) is treated as unchanged, so the plan is empty and nothing is pushed.
3. Same suite: one row that cannot be repaired does not remove other entity upserts from the plan (tasks, habits, to-dos, timer/PM/settings still present).
4. `src/lib/data/sync/timerCompletions.test.ts`: after `applyCompletionWinner`, the task baseline equals the pulled row (not the journal prediction), and the next `buildPushPlan` on the resolved record does not throw when the server rounded `completed_pomodoros`.
5. `src/lib/data/sync/SyncCoordinator.test.ts`: a sync whose pull returns a rounded task row completes without error, leaves `pendingCount` at 0, and does not re-push the rounded row on the following sync.
6. `src/lib/data/StagedDataAccess.test.ts` / `src/lib/data/staging/LocalStagingStore.test.ts`: the repair is persisted once, does not loop, and never drops a task that differs from the baseline.
7. `pnpm test:unit` passes, then a manual check on the local Supabase stack: complete several pomodoros on a task with fractional progress and confirm **Sync data** succeeds with a zero pending badge.

## Issue Context

### New Files

Unknown. The repair is expected to live in `src/lib/data/sync/merge.ts` next to `buildPushPlan` plus a small shared precision-normalization helper; no new file is required.

### Remove Files

None.

### Change Files

#### Task push-plan guard

Code Source: `src/lib/data/sync/merge.ts`
Code Description: Builds the ordinary push delta for tasks from the staging record and the last synced baseline.
Code Change Description: Replace the throw with the agreed recovery: derive a stamp for the local value, or treat a normalization-only difference as unchanged. Keep `completionMask` skipping ahead of the stamp check.
Files Using: `src/lib/data/sync/SyncCoordinator.ts` (`buildPushPlan` call at `:300`)

```ts
const taskIds = new Set<string>([...Object.keys(record.state.tasks), ...Object.keys(base.tasks)]);
for (const id of taskIds) {
    const current = record.state.tasks[id];
    if (!current) continue;
    if (mask.taskIds.has(id)) continue;
    const baseline = base.tasks[id];
    if (baseline !== undefined && valuesEqual(current, baseline.value)) continue;
    const updatedAt = record.taskUpdatedAt[id];
    if (updatedAt === undefined) {
        throw new MergeError(`Task "${id}" differs from the baseline but has no updated_at stamp`);
    }
    taskUpserts.push({ value: { ...current }, updatedAt });
    taskUpsertAcks[id] = { value: { ...current }, updatedAt };
}
```

#### Other entity guards with the same rule

Code Source: `src/lib/data/sync/merge.ts`
Code Description: Habit (`:1227`), to-do (`:1258`), versioned pet/goal collection (`:1343`), pet profile (`:1392`), timer state (`:1605`) and PM state (`:1615`) deltas apply the same "changed but unstamped" throw.
Code Change Description: Apply the identical recovery so the message can no longer surface from any entity type.

```ts
if (updatedAt === undefined) {
    throw new MergeError(`Habit "${id}" differs from the baseline but has no updated_at stamp`);
}
```

#### Completion-winner baseline rewrite

Code Source: `src/lib/data/sync/timerCompletions.ts`
Code Description: Incorporates a server-acknowledged timer completion into the baseline so its task/log/timer effects stop counting as pending work.
Code Change Description: The baseline task row must reflect the pulled snapshot (the row the server actually stored), not the journal prediction, so the local state and baseline cannot diverge without a stamp.
Files Using: `src/lib/data/sync/SyncCoordinator.ts` (`resolveCompletion` re-pull + winner/loser at `:344-357`)

```ts
const baseline = {
    ...record.lastSynced,
    timerState: { value: clone(entry.resultTimerState), updatedAt: entry.completedAt, completed: true },
    logs: { ...record.lastSynced.logs, [entry.log.id]: clone(entry.log) },
};
if (entry.taskAfter) {
    baseline.tasks = {
        ...record.lastSynced.tasks,
        [entry.taskAfter.id]: { value: clone(entry.taskAfter), updatedAt: entry.completedAt },
    };
}
```

#### Fractional pomodoro precision

Code Source: `src/lib/engine/timerCommands.ts`, `src/lib/engine/taskCommands.ts`
Code Description: Credits fractional pomodoros (`task.completed_pomodoros += fraction`) in float64; the column is Postgres `real`.
Code Change Description: Normalize the value so a client value and a value read back from `real` compare equal, without changing timer/task semantics (compare `src/lib/engine/engine.test.ts` expectations that already use `toBeCloseTo`).

#### Pending count mirrors

Code Source: `src/lib/data/staging/LocalStagingStore.ts:282-316` and `src/lib/data/sync/merge.ts:999-1068`
Code Description: Two copies of entity-based pending counting that must keep agreeing with the repaired plan.
Code Change Description: Keep both counts consistent with the new recovery so the badge cannot stay non-zero for a row the plan treats as unchanged.

## Notes

- Reported banner: `Sync data [30]  Delete Changes  Sync failed: Task "7c3031bd-fd41-4930-94fc-9553339c4a8b" differs from the baseline but has no updated_at stamp. Your local changes are safe.`
- The error itself does not lose data: the staged record keeps local values and `lastSynced` only advances on a successful pull/push. The impact is that no staged change reaches Supabase while it repeats, other devices see stale data, and the "Delete Changes" workaround discards real unsynced work.
- Server LWW can silently reject a pushed row (`where excluded.updated_at > public.tasks.updated_at` in `complete_timer`, `supabase/migrations/20261108000000_log_work_window_id.sql:160-185`, same pattern in the `apply_staged_sync` chain) while `pushedSnapshotFromPlan` (`src/lib/data/sync/SyncCoordinator.ts:56-174`) advances the baseline as if it landed; that asymmetry should be considered while fixing the stamping rule.
