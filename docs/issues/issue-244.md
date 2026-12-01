# Title: Sync: end-to-end checks that two Surfaces editing one task both survive and leave nothing pending

## Issue Summary

F-001 fixes several sync paths at the unit level (#239–#243). This issue adds the end-to-end evidence: a Playwright test where two **Surfaces** signed in as the same owner edit different fields of the same **Task**, and a coordinator test for the original #231 report (a rounded `completed_pomodoros` coming back from the server). Together they prove a normal day of syncing finishes with zero **Pending items** and nothing silently lost.

Parent tracking issue: #231. Feature file: `docs/work/features/F-001-uploads-never-stall.md`.

**Issues Required**: #239, #240, #241, #242, #243

**Feature**: F-001 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-9

## Requirements to Complete the Issue

1. R-1: A new Playwright spec opens two browser contexts (two **Surfaces**) signed in as the same invited test owner against local Supabase. Each context has its own localStorage staging store.
2. R-2: Both contexts sync once. Context A renames a **Task**, and context B changes the same task's **Estimate**, with B's edit made later. B syncs, then A syncs, then B syncs again.
3. R-3: Afterwards both contexts show the new name **and** the new **Estimate**, both show no pending badge (`data-testid="pending-badge"` absent), and neither shows "Sync failed" or a "couldn't sync" warning.
4. R-4: A second scenario in the same spec: credit a task fractional **Work periods** (complete or end-focus a short timer, as the existing e2e helpers allow), press Sync data twice, and assert the second sync leaves no pending badge.
5. R-5: A `SyncCoordinator` unit test reproduces the #231 report: a completion followed by a pull that returns `completed_pomodoros` rounded at single precision. The sync completes, `pendingCount` is 0, and the next sync pushes nothing.
6. R-6: Manual check, recorded in the PR description: on the local stack, complete several fractional Work periods, edit tasks, press Sync data, and confirm "Synced" with no badge.

## Testing

- `pnpm test:e2e` runs the new spec green (requires the local stack, `pnpm supabase:serve` and Chromium).
- `pnpm test:unit` runs the new coordinator test green.
- `pnpm test:all` passes before the F-001 PR is opened.

## Context

### New Files

#### Two-Surface spec (R-1 to R-4)

`e2e/sync-two-surfaces.spec.ts`. Reuse the sign-up/sign-in and task-creation helpers the existing specs in `e2e/` use. Create the second context with `browser.newContext()`, so its storage is isolated.

### Remove Files

None.

### Change Files

#### Coordinator regression test (R-5)

Code Source: `src/lib/data/sync/SyncCoordinator.test.ts`
Code Description: Coordinator tests with a fake `SyncRemote`.
Code Change Description: Add the #231 regression test. The fake `pull` after `completeTimer` returns the task with `Math.fround(completed_pomodoros)`.

## Notes

- If the e2e helpers can't credit fractional Work periods quickly, R-4 may use the smallest timer length the settings allow. Don't add test-only production code paths.
