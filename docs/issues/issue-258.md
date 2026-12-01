# Title: Delete Changes: list the pending items the confirmation will discard

## Issue Summary

The Delete Changes confirmation says "This permanently removes all {n} staged changes from this device…" and asks the user to type "confirm" (`src/components/SyncControls.tsx:55-132`). It doesn't say *which* records will be lost. This issue lists up to 10 **Pending items** by name in the dialog, then "and N more".

Feature file: `docs/work/features/F-004-auto-sync-that-runs.md`. Segment: S-001.

**Issues Required**: #243, #246

**Feature**: F-004 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-10

## Requirements to Complete the Issue

1. R-1: A new data-layer read, `pendingItems(): string[]`, on `DataAccess`, `StagedDataAccess` and `InMemoryDataAccess`. It maps each key from `pendingRecordKeys` (#246) to `{ entity, id }` and labels it with `describeUnsynced` (#243, `src/lib/data/sync/unsyncedLabels.ts`). Labels follow #243's naming. A finished, unconfirmed **Work period** is "Finished Work period on '<task name>'"; a full wipe is "Reset all timer data".
2. R-2: The dialog lists the first 10 labels in a stable order (grouped by type, then by label), and then "and N more" when there are more than 10.
3. R-3: The list is read when the dialog opens. The typed-"confirm" step and the discard behavior are unchanged.

## Testing

- `src/components/SyncControls.test.tsx`: 3 items show 3 labels and no "more" line; 14 items show 10 labels plus "and 4 more"; the existing typed-confirmation and cancel tests still pass.
- A data-layer test: `pendingItems()` returns labels matching `pendingRecordKeys` one to one.
- `pnpm test:unit` passes.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Dialog (R-2, R-3)

Code Source: `src/components/SyncControls.tsx` (:55-132)

```tsx
This permanently removes all {pendingCount} staged change{pendingCount === 1 ? "" : "s"}
{" "}from this device and restores the last synced data. Type <strong className="text-red-400">confirm</strong> to continue.
```

#### Data layer (R-1)

Code Source: `src/lib/data/DataAccess.ts`, `src/lib/data/StagedDataAccess.ts`, `src/lib/data/InMemoryDataAccess.ts`, `src/state/SyncContext.tsx` (expose through `useSync()`)
