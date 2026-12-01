# Title: Auto-sync: sync 30 s after local edits, every 10 min while visible, on reconnect, and as a follow-up, with a cross-tab lock

## Issue Summary

Today sync only runs at startup, on window focus, when the page becomes visible, on web `pagehide`, on desktop close, from the state bridge, and manually (`src/state/SyncContext.tsx:94-149`). An edit made while the window stays focused waits until the user switches away and back. A sync requested while one is running joins it and is never repeated, so edits made mid-sync wait too. Nothing syncs when the connection returns. Two tabs can sync at the same time.

This issue adds the **Auto-sync** triggers and a cross-tab sync lock.

Feature file: `docs/work/features/F-004-auto-sync-that-runs.md`. Segment: S-001.

**Issues Required**: #255

**Feature**: F-004 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-2, AC-3, AC-4, AC-5, AC-11

## Requirements to Complete the Issue

1. R-1: `SyncReason` (`src/lib/data/DataAccess.ts:30`) gains `"edit" | "interval" | "online" | "followup"`.
2. R-2: **After-edit wait.**
   - Only store writes with origin `"local"` (#247) start or restart a 30 s timer.
   - A ceiling timer started by the first edit of a run fires a sync at 2 min if edits keep restarting the 30 s timer.
   - Writes with origin `"sync"` or `"external"`, and `storage` events, never touch these timers.
   - When either timer fires, both clear and `sync({ reason: "edit" })` runs.
3. R-3: **Interval.** While `document.visibilityState === "visible"`, `sync({ reason: "interval" })` runs every 10 min. The interval stops on `hidden` and restarts on `visible` (the existing visibility sync covers the return).
4. R-4: **Reconnect.** A `window` `online` event runs `sync({ reason: "online" })`.
5. R-5: **Follow-up.** If any `"local"` write happened while a sync was in flight, exactly one `sync({ reason: "followup" })` runs after it settles (success or failure; #257 decides whether a failure retries first).
6. R-6: **Cross-tab lock.**
   - `SyncCoordinator.sync` acquires a Web Lock named `worktime:sync:<ownerId>`. It must be distinct from the store's `…:lock`, which `store.update` takes inside the sync, so sharing it would deadlock.
   - Automatic reasons use `ifAvailable: true` and resolve with the current best-effort result when another tab holds it. Tabs share one store, so that tab's sync carries these changes.
   - `"manual"` and `"close"` wait for the lock.
   - Without `navigator.locks` (jsdom, old runtimes), run unlocked, like `LocalStagingStore.withOwnerLock` (:536-540).
7. R-7: All timers live in `SyncContext` and are cleared on unmount, owner change, and when the desktop close dialog opens (`TauriCloseContext`).
8. R-8: **Manual check (AC-11):** in the packaged desktop app, minimize and restore the window, and record in the PR whether `visibilitychange` reports `hidden` while minimized. No code depends on the answer.

## Testing

- `src/state/SyncContext.test.tsx` (fake timers):
  - A `"local"` write followed by 30 s gives one `edit` sync.
  - Writes every 20 s give a sync at the 2 min ceiling.
  - `"sync"`/`"external"` writes and `storage` events never schedule.
  - The interval fires at 10 min only while visible.
  - `online` gives a sync.
  - A `"local"` write during an in-flight sync gives one follow-up.
  - Timers clear on unmount.
- Update existing tests that expect exact sync counts (~:101-132), the storage tests "…without calling sync" (~:156-180) and "tracks a local edit as pending…" (~:194) so that background timers don't break them. Advance only as needed, or assert by reason.
- `src/lib/data/sync/SyncCoordinator.test.ts`, with a mocked `navigator.locks`: an automatic sync skips when the lock is held; a manual sync waits; no locks API means it runs unlocked.
- `pnpm test:unit` passes. The R-8 result goes in the PR description.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Triggers (R-2 to R-5, R-7)

Code Source: `src/state/SyncContext.tsx` (existing trigger effects :94-149; subscription :174-181, which gains the origin argument in #247)
Code Change Description: Add one effect owning the edit, ceiling and interval timers plus the `online` listener. Drive the edit timers only from `"local"`-origin notifications. Track "local write during in-flight sync" in the `sync` callback.

#### Lock (R-6)

Code Source: `src/lib/data/sync/SyncCoordinator.ts` (`sync` :210-233)
Code Description: Same-tab calls already share one in-flight promise. Keep that, and acquire the cross-tab lock around `performSync`.
