# Title: Sync: send records with a missing or unreadable Edit time instead of stopping the sync

## Issue Summary

Sync stops the whole attempt when a record was created or changed on this **Surface** but has no **Edit time** (`updated_at` stamp), or has one that can't be parsed. Today that throws a `MergeError` in either the merge step or `buildPushPlan`, nothing reaches Supabase, and the same error repeats on every retry (#231).

Per ADR-0002 (`docs/adr/0002-unstamped-change-keeps-local-value.md`), such a record keeps its local value and is sent with the sync's time as its **Edit time**. This issue also makes task merges move the **Edit time** past the server's when the merged value differs from the server's, as habit and to-do merges already do. Without that, the server's `excluded.updated_at > stored.updated_at` check silently drops the push.

Parent tracking issue: #231. Feature file: `docs/work/features/F-001-uploads-never-stall.md`.

**Issues Required**: #239

**Feature**: F-001 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-2, AC-6 (on this device)

## Requirements to Complete the Issue

1. R-1: `buildPushPlan` takes the sync time (`buildPushPlan(record, now: Date)`). The coordinator passes `this.now()`. Every guard that throws "differs from the baseline but has no updated_at stamp" uses a recovered **Edit time** instead. That covers task, habit, to-do, the shared versioned collection (pets, goals, goal trackers, goal check-ins, energy), pet profile, settings, timer state and PM state. The guards are reached from both the ordinary path and the full-wipe branch.
2. R-2: The recovered **Edit time** is `max(now, strictlyAfter(lastSyncedUpdatedAt))`, where `lastSyncedUpdatedAt` is the record's **Last-synced copy** `updatedAt` when one exists. A device clock behind the server can then never produce a stamp the server rejects as older. The record's stored value is not modified; only the plan and the acknowledgement carry the recovered stamp.
3. R-3: The four merge-step throws "Locally-created … has no updated_at stamp" (task, habit, to-do, versioned collection) no longer throw. The record survives the merge stamped with the merge's `now`.
4. R-4: A local **Edit time** that can't be parsed is treated as missing (R-1 to R-3 apply) instead of throwing `Invalid timestamp`. An unreadable **Edit time** on the **server's** copy is out of scope here; #243 handles it.
5. R-5: `mergeTaskRow` moves the merged **Edit time** to `strictlyAfter(remoteTs)` when the merged value differs from the remote row and the chosen stamp is not later than `remoteTs`, mirroring `mergeHabitRow`.
6. R-6: After a successful push of a recovered record, `commitAcknowledgedPush` leaves it not pending, and the next sync sends nothing for it.
7. R-7: The bootstrap guard ("Cannot build a push plan before … bootstrap") and the completion mask are unchanged. Masked task/log/timer rows are still skipped before any **Edit time** logic.

## Steps to Reproduce the Problem

1. Build a staging record whose task value differs from `lastSynced.tasks[id].value` with no `taskUpdatedAt[id]` (this is what `applyCompletionWinner` produces today, see #241).
2. Call `buildPushPlan(record)`.
3. It throws `MergeError: Task "<id>" differs from the baseline but has no updated_at stamp`.

## Testing

- `src/lib/data/sync/merge.test.ts`:
  - Replace "throws for a changed unstamped habit when building the push plan" (~:667) with a test that expects an upsert stamped with the recovered **Edit time**.
  - Add one test per record type (task, habit, to-do, one versioned collection, pet profile, settings, timer, PM): a changed record with no stamp yields an upsert stamped `max(now, strictlyAfter(baseline.updatedAt))`.
  - With `now` earlier than the baseline `updatedAt`, the stamp is `strictlyAfter(baseline.updatedAt)`.
  - The full-wipe branch recovers an unstamped habit as well.
  - A locally created task, habit, to-do and collection row with no stamp survives `mergePulledSnapshot` stamped with `now`.
  - A local stamp of `"not-a-date"` is treated as missing, in both the merge and the plan.
  - `mergeTaskRow`: local edits `name`, remote edits `target_pomodoros` with a later stamp; the merged stamp is strictly after `remoteTs`.
  - After `commitAcknowledgedPush` with the plan, a recovered record is no longer pending and a second `buildPushPlan` is empty.
- Keep "fails safely on an invalid … timestamp" tests (~:469, :659) only where they cover a **server** timestamp. Rewrite them where they cover a local one.
- `src/lib/data/sync/SyncCoordinator.test.ts`: a sync over a record holding an unstamped changed task completes, pushes it once and reports `pendingCount` 0.
- `pnpm test:unit` passes.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Push-plan guards (R-1, R-2)

Code Source: `src/lib/data/sync/merge.ts`
Code Description: The delta builders called by `buildPushPlan`. Sites: `habitDeltasOf` (~:1227), `todoDeltasOf` (~:1258), `versionedCollectionDeltas` (~:1343), `petDeltasOf` profile (~:1392), tasks (~:1551), settings (~:1587), timer (~:1605), PM (~:1615). The full-wipe branch (~:1494-1499) calls the same helpers. Precedent: `record.pmUpdatedAt ?? record.fullWipe.createdAt` (~:1490).
Code Change Description: Thread `now` into each helper and replace each throw with a shared `recoveredEditTime(localStamp, baselineUpdatedAt, now)` helper.
Files Using: `src/lib/data/sync/SyncCoordinator.ts` (`buildPushPlan(latest)` in `syncOnce`), plus any test or call site of `buildPushPlan`.

```ts
const updatedAt = record.taskUpdatedAt[id];
if (updatedAt === undefined) {
    throw new MergeError(`Task "${id}" differs from the baseline but has no updated_at stamp`);
}
taskUpserts.push({ value: { ...current }, updatedAt });
taskUpsertAcks[id] = { value: { ...current }, updatedAt };
```

Habits and to-dos also carry `updatedAt` inside the value. Don't rewrite the value; send the recovered stamp through the row builder's `updatedAt` argument, so `commitAcknowledgedPush`'s value-equality check still matches.

#### Merge-step throws (R-3, R-4)

Code Source: `src/lib/data/sync/merge.ts` — `mergeTasks` (~:271), `mergeHabits` (~:462), `mergeTodos` (~:563), `mergeVersionedCollection` (~:782); `timestampMs` (~:132).
Code Change Description: Stamp locally created rows with `now.toISOString()` instead of throwing. Add a `readableStamp(value: string | undefined): string | undefined` helper that returns `undefined` for unparseable values, and apply it to **local** stamps before they reach `timestampMs`. `timestampMs` itself keeps throwing; #243 handles server values.

```ts
const stamp = taskUpdatedAt[id];
if (stamp === undefined) {
    throw new MergeError(`Locally-created task "${id}" has no updated_at stamp`);
}
```

#### Task merge stamp (R-5)

Code Source: `src/lib/data/sync/merge.ts` (`mergeTaskRow`, ~:196-202)
Code Description: Today the merged stamp can equal `remoteTs` even when local fields win, so the server's strict `>` check rejects the push.
Code Change Description: Mirror the bump in `mergeHabitRow` (~:386-399).

```ts
if (!valuesEqual(mergedHabit, remoteRow.value) && timestampMs(updatedAt) <= timestampMs(remoteTs)) {
    updatedAt = strictlyAfter(remoteTs);
    mergedHabit.updatedAt = updatedAt;
}
```

## Notes

- Doc comments that call an unstamped change "a corruption error" (e.g. above `habitDeltasOf`) must be updated to describe the recovery and cite ADR-0002.
- The pending count (`LocalStagingStore.countPending`) needs no change for this issue. F-B in S-001 unifies the two counts.
