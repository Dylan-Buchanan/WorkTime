# Title: Auto-sync: retry brief failures quietly, show offline status, and keep "Sync failed" for real problems

## Issue Summary

Every failed sync shows "Sync failed: … Your local changes are safe." immediately, whatever triggered it. That covers a moment offline, a timeout and a server hiccup alike, and the message stays until a later sync succeeds. Apart from the narrow JWT timing case, nothing retries (`SyncCoordinator.ts:240-262`). Using the error classes from #254, this issue makes **Auto-sync** retry brief problems quietly, shows a muted offline status, and reserves "Sync failed" for manual syncs and for retries that ran out. Closing the app and manual syncs never wait on a retry.

Feature file: `docs/work/features/F-004-auto-sync-that-runs.md`. Segment: S-001.

**Issues Required**: #256

**Feature**: F-004 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-7, AC-8

## Requirements to Complete the Issue

1. R-1: When an automatic sync (any reason except `"manual"` and `"close"`) fails with `DataAccessNetworkError` of kind `"network"` or `"timeout"`, it is retried after about 5 s, then 30 s, then 2 min. During the retries the bar shows the normal idle or "Syncing…" text and no error.
2. R-2: If retries run out, the bar shows "Sync failed: … Your local changes are safe." and keeps it until the next successful sync. Ordinary triggers (edit, interval, focus, online) keep running and can clear it.
3. R-3: A failure of kind `"offline"`, or `navigator.onLine === false` when a sync is due, cancels the retries and shows the muted status "Offline — will sync when reconnected". The `online` event (#256) clears it by syncing.
4. R-4: Permanent failures (plain `Error`, `MergeError`, `StagingStorageError`) and auth failures after the coordinator's one refresh show their existing messages immediately, with no retry.
5. R-5: A `"manual"` or `"close"` sync cancels any scheduled retry and runs immediately. It shows its own failure immediately. A close that joins an in-flight automatic sync must not inherit its retry waits. Retries live in `SyncContext` scheduling, not inside the coordinator's in-flight promise.
6. R-6: The 60 s watchdog stays, but only shows its timeout text if no retry is scheduled.

## Testing

- `src/state/SyncContext.test.tsx` (fake timers, fake data layer throwing classified errors):
  - A network failure on a `focus` sync gives no error text and retries at 5 s, 30 s and 2 min; a success on any retry gives no error ever shown.
  - All retries failing gives "Sync failed".
  - An offline failure gives the muted offline text and no retries; an `online` event syncs and clears it.
  - A manual sync failure shows the error immediately.
  - A manual sync during a scheduled retry cancels the retry and runs now.
  - A permanent error shows immediately with no retry.
- `src/state/TauriCloseContext.test.tsx` (~:130-176): a close during a scheduled retry syncs immediately.
- `src/components/SyncControls.test.tsx`: the offline text renders muted; the existing error texts are unchanged.
- `pnpm test:unit` passes.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Retry scheduling and status (R-1 to R-6)

Code Source: `src/state/SyncContext.tsx` (`sync` :49-86, watchdog :22 and :56-60), `src/components/SyncControls.tsx` (status text :21-33)

```ts
} catch (err) {
    const authFailure =
        err instanceof DataAccessAuthError ||
        (err instanceof Error && err.name === "DataAccessAuthError");
    setErrorKind(authFailure ? "auth" : "sync");
    setError(err instanceof Error ? err.message : String(err));
    setStatus("error");
    throw err;
}
```

Code Change Description: Classify the error. For automatic reasons with a brief error, schedule the next retry instead of setting the error. Add an `"offline"` value to the status (or a separate flag) that the controls render muted.

#### Coordinator retry scope (R-5)

Code Source: `src/lib/data/sync/SyncCoordinator.ts` (`performSync` :240-262)
Code Change Description: Keep the one session refresh and the JWT timing retry as they are. Don't add network retries here.
