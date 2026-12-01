# Title: Sync: one pending rule shared by the badge and the upload

## Issue Summary

The sync badge and the upload decide "what's pending" with different code, and they disagree. `LocalStagingStore.countPending` (`src/lib/data/staging/LocalStagingStore.ts:282-364`) counts records that `buildPushPlan` (`src/lib/data/sync/merge.ts:1437`) never sends, so nothing ever acknowledges them and they sit in the badge until a later pull happens to clear them. A third copy (`merge.ts:999-1068`, plus helpers ~:818-990) feeds only `MergeResult.pendingCount`, which the coordinator ignores.

This issue extracts a single function that lists the records the next sync would send. `buildPushPlan` builds its payload from it, and the badge is its size, with these counting rules:
- A finished, unconfirmed **Work period** counts as 1.
- A full wipe counts as 1, plus each record riding with it.
- Before the first sync, no number is shown and the status reads "Not synced yet".

Feature file: `docs/work/features/F-002-pending-count-you-can-trust.md`. Segment: S-001.

**Issues Required**: #245

**Feature**: F-002 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-4, AC-5, AC-6

## Requirements to Complete the Issue

1. R-1: A pure `pendingRecordKeys(record: StagedOwnerRecord): Set<string>` in `merge.ts` (keys like `task:<id>`, `taskTombstone:<id>`, `settings`, `timer`, `pm`, `completion:<generationKey>:<sequence>`, `fullWipe`) returns exactly the records `buildPushPlan` would send, plus one key per unresolved timer-completion journal entry. It never throws and needs no `now`. It returns an empty set before the first sync.
2. R-2: `buildPushPlan` iterates the same decisions (shared helper or `pendingRecordKeys` itself), so a record is in the plan if, and only if, it has a key. A unit test enforces this: for many record fixtures, the plan's entries map one-to-one onto the non-completion keys.
3. R-3: Rules:
   - **Value equal to the Last-synced copy:** not pending, whatever its **Edit time** (removes the stamp-only mismatches for tasks, habits, to-dos, versioned collections and pet profile).
   - **Unchanged or null PM state:** not pending.
   - **Masked task, log and timer rows** (owned by an unresolved journal entry): not counted separately. The journal entry counts as 1.
   - **Full wipe:** 1 for the wipe, plus each habit, to-do, pet, goal, energy or PM record that rides with it.
   - **Failed records from #242:** still keyed (they're still in the plan).
4. R-4: `LocalStagingStore.pendingCount(ownerId)` returns `pendingRecordKeys(record).size`. The old `countPending` and its helpers in `LocalStagingStore.ts`, and `countPending` / `MergeResult.pendingCount` and their helpers in `merge.ts`, are deleted.
5. R-5: A separate `hasUnsyncedWork(ownerId): boolean` is true when `pendingCount > 0` or, before the first sync, when the record has any staged local edit (today's `unbootstrapped` flag or uninitialized pet/goal rows). The unsynced-data banner (`SyncContext.tsx` `showUnsyncedBanner`) and the desktop close warning (`TauriCloseContext.tsx:83-87`) use it instead of the count.
6. R-6: Before the first sync, `SyncControls` shows no badge number and the status text "Not synced yet". It uses `initialized` from `useSync()`, which is already exposed. Delete Changes stays usable when `hasUnsyncedWork` is true.

## Testing

- `src/lib/data/sync/merge.test.ts`:
  - The plan ↔ keys one-to-one property over the existing fixtures plus new ones: stamp-only difference (not pending), masked completion (1 key total), full wipe with a habit and PM change (3 keys), null PM (not pending), pet profile stamp-only (not pending).
  - Remove or re-point the ~30 `merged.pendingCount` assertions (~:264-869) to `pendingRecordKeys(merged.record).size`.
- `src/lib/data/staging/LocalStagingStore.test.ts`: update pre-bootstrap (~:762/772 → 0 plus `hasUnsyncedWork` true), full wipe (~:843), and ~:1350/1359. Add the stamp-only case.
- `src/lib/data/StagedDataAccess.test.ts` (~:1240/1253) and `src/lib/data/goalsFoundation.test.tsx` (~:83, :241, :291): update to the new rule.
- `src/lib/data/sync/SyncCoordinator.test.ts`: review the 9 count assertions (~:254-989). Journal-related ones now expect 1 per entry.
- `src/components/SyncControls.test.tsx`: an uninitialized sync shows "Not synced yet" and no badge.
- `src/state/TauriCloseContext.test.tsx` (~:119, :143) and `src/state/SyncContext.test.tsx` (~:62, :194, :218): use `hasUnsyncedWork` for the warning and banner.
- `pnpm test:unit` passes.

## Context

### New Files

None.

### Remove Files

None (code is deleted inside existing files).

### Change Files

#### Shared pending rule (R-1 to R-3)

Code Source: `src/lib/data/sync/merge.ts` (`buildPushPlan` ~:1437 and its delta helpers ~:1216-1430; `completionMask`; `countPending` ~:999-1068 with helpers ~:818-990 to delete)
Code Change Description: Make the per-entity delta helpers the single source. Either have them emit keys alongside payloads, or factor out a `planEntries(record)` iterator that both `buildPushPlan` and `pendingRecordKeys` consume. Before bootstrap, `pendingRecordKeys` returns an empty set rather than hitting the bootstrap guard.

#### Store count (R-4, R-5)

Code Source: `src/lib/data/staging/LocalStagingStore.ts` (`countPending` :276-364, `pendingCount` :565, `hasPending` :569)

```ts
/** Number of staged entities that differ from the last synced baseline. */
pendingCount(ownerId: string): number {
    return countPending(this.read(ownerId));
}
```

Files Using: `src/lib/data/StagedDataAccess.ts` (`pendingCount`, `isInitialized` ~:890), `src/state/SyncContext.tsx`, `src/state/TauriCloseContext.tsx`, `src/lib/data/InMemoryDataAccess.ts` (add `hasUnsyncedWork`).

#### Sync bar (R-6)

Code Source: `src/components/SyncControls.tsx` (badge :46-53, aria-label :42, Delete Changes :61, status text :21-33)
Code Change Description: When `!initialized`, hide the badge number and use "Not synced yet" as the idle status text. Enable Delete Changes from `hasUnsyncedWork`.

## Notes

- `InMemoryDataAccess.isInitialized()` always returns true (:506). That's fine for tests, but keep it in mind when writing UI tests for R-6.
