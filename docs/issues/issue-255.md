# Title: Sync: report a successful upload as a success when only the timer-completion step failed

## Issue Summary

`SyncCoordinator.syncOnce` collects non-auth timer-completion failures (`completionError ??= error`), still pushes and commits everything else, builds the result, and then throws `completionError` anyway (`src/lib/data/sync/SyncCoordinator.ts:282-321`). `SyncContext` therefore shows "Sync failed" and never updates the badge, even though the upload worked. This issue returns the result with a flag, and shows an amber partial-success message instead.

Feature file: `docs/work/features/F-004-auto-sync-that-runs.md`. Segment: S-001.

**Issues Required**: #254

**Feature**: F-004 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-9

## Requirements to Complete the Issue

1. R-1: `SyncResult` (`src/lib/data/DataAccess.ts:37-42`) gains `completionPending: boolean`. It is true when at least one journaled timer completion could not be resolved in this sync because of a non-auth error. `currentBestEffortResult` (:373-381) sets it from whether the journal is non-empty.
2. R-2: `syncOnce` returns the result instead of throwing `completionError` for non-auth errors. Auth errors still propagate (existing behavior). If a completion failed **and** the push itself then failed, the push error is thrown as today.
3. R-3: `SyncContext` sets the badge from the result, and status `success`. When `completionPending` is true, it exposes a `notice` that `SyncControls` renders in amber: "Synced. A finished Work period couldn't be confirmed yet and will retry." The notice clears on the next result without it. If #243's "couldn't sync" warning is also present, show both, warning first.
4. R-4: The badge counts the unresolved completion as 1 **Pending item** (already true after #246).

## Testing

- `src/lib/data/sync/SyncCoordinator.test.ts`: rewrite "pushes unrelated staged changes when a completion retry fails" (~:474-495). It now resolves with `completionPending: true`, the push and commit happened, and `pendingCount` includes the journal entry. An auth error during completion still rejects.
- `src/state/SyncContext.test.tsx`: a result with `completionPending` gives status `success`, the badge updated, and the notice set. The next clean result clears it.
- `src/components/SyncControls.test.tsx`: renders the amber notice text; no "Sync failed".
- `pnpm test:unit` passes.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Coordinator (R-1, R-2)

Code Source: `src/lib/data/sync/SyncCoordinator.ts` (:282-321)

```ts
const final = this.store.read(this.ownerId);
const result = {
    state: clone(final.state),
    pmState: clone(final.pmState),
    pendingCount: this.store.pendingCount(this.ownerId),
    initialized: final.initialized,
};
if (completionError) throw completionError;
return result;
```

#### UI (R-3)

Code Source: `src/state/SyncContext.tsx` (`sync` callback :49-86), `src/components/SyncControls.tsx` (status text :21-33)
