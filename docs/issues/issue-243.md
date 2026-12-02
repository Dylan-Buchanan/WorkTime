# Title: Sync bar: show a named "couldn't sync" warning for records that didn't go through

## Issue Summary

After #242, a sync can succeed overall while a few records are refused by the database. Those records stay **Pending items** and are retried on every sync, but the user needs to see which ones and why. This issue adds a non-blocking warning to the sync bar, e.g. "1 item couldn't sync: Task 'Write report'", or "3 items couldn't sync", with a **Details** list of each item and a plain reason. It also covers the remaining "unreadable **Edit time**" case: a server row whose **Edit time** can't be parsed is skipped during the merge and listed in the same warning, instead of stopping the whole sync.

Parent tracking issue: #231. Feature file: `docs/work/features/F-001-uploads-never-stall.md`.

**Issues Required**: #242

**Feature**: F-001 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-5, AC-6 (server side)

## Requirements to Complete the Issue

1. R-1: Each `UnsyncedRecord` from `SyncResult.unsynced` gets a display label:
   - **Own name:** Task `name`, Habit `name`, To-do `title`, Goal tracker `name`, Goal `title`, Pet profile `name`, Pet schedule item / training skill / fixation `label`, Pet notable event `title`.
   - **Derived:** a log becomes "Work period on '<task name>'"; a habit or to-do completion becomes "Habit '<name>' on <date>" / "To-do '<title>' on <date>"; a goal check-in becomes "Check-in for '<goal title>' (<period start>)"; pet activity, nap and weight use their type plus date; an energy entry becomes "Energy check-in".
   - **Fixed:** "Settings", "Timer", "Project Manager".
   - **Deletion:** "Deleted <type> '<name>'", named from the **Last-synced copy**. A habit or to-do completion deletion instead reads "Unchecked habit '<name>' on <date>" / "Unchecked to-do '<name>' on <date>".
   - **Fallback:** if a name can't be found, "<Type> (unnamed)". The record id is never shown.
2. R-2: The sync bar shows the warning when the latest sync result has any unsynced records:
   - One item: "1 item couldn't sync: <label>".
   - More than one: "<n> items couldn't sync".
   - Amber text, not error styling, and the status still reads as a completed sync.
   - A **Details** button opens a small list of each label with its reason.
3. R-3: The warning is replaced by each new sync result and disappears once a sync returns no unsynced records. A thrown sync error still uses the existing "Sync failed" text. Warning and error never show at the same time; the error wins.
4. R-4: The badge still counts the unsynced records (they remain **Pending items**).
5. R-5: During the merge, a **server** row whose **Edit time** can't be parsed is skipped: its local value and **Last-synced copy** stay as they were, and it's added to `unsynced` with the reason "The server copy has an unreadable edit time". Every other record merges and syncs normally. `mergePulledSnapshot` returns the skipped list, and the coordinator merges it into `SyncResult.unsynced`.
6. R-6: Reasons are short plain sentences mapped from #242's reason codes (e.g. "A value is out of range", "It links to an item that no longer exists"), with a generic fallback "The server refused this change".
7. R-7: The warning is accessible. It is part of the existing `role="status"` live region (or its own polite live region), and the Details list is keyboard-reachable and closes on Escape.

## Testing

- `src/components/SyncControls.test.tsx`:
  - One unsynced task shows "1 item couldn't sync: Task 'Write report'".
  - Three items show "3 items couldn't sync", and Details lists all three with reasons.
  - A thrown error shows "Sync failed" and no warning.
  - A following clean result clears the warning.
  - Escape closes Details.
- `src/state/SyncContext.test.tsx`: `unsynced` comes from each sync result and is cleared by a clean result.
- Label tests (new, next to the label helper): own names, a log named through its task, a completion with a date, a deletion named from the **Last-synced copy**, the fixed labels, and the unnamed fallback.
- `src/lib/data/sync/merge.test.ts`: a pulled task with `updatedAt: "garbage"` is skipped and reported, while another task in the same pull merges normally.
- `pnpm test:unit` passes.

## Context

### New Files

#### Label helper (R-1)

`src/lib/data/sync/unsyncedLabels.ts`. A pure function that turns an `UnsyncedRecord` plus the staging record into a display label.

```ts
export interface UnsyncedItem { label: string; reason: string }
export function describeUnsynced(record: StagedOwnerRecord, item: UnsyncedRecord): UnsyncedItem;
```

### Remove Files

None.

### Change Files

#### Sync context (R-2, R-3)

Code Source: `src/state/SyncContext.tsx` (`sync` callback, ~:48-85)
Code Description: Holds `status`, `error`, `errorKind`, `pendingCount` from each sync result.
Code Change Description: Add `unsynced: UnsyncedItem[]`, set from each successful result (labels resolved through `describeUnsynced`, either in the data layer or here) and cleared on a clean result. Expose it from `useSync()`.

```ts
const result = await data.sync(opts);
setPendingCount(result.pendingCount);
setInitialized(result.initialized);
...
setError(null);
setErrorKind(null);
setStatus("success");
```

#### Sync bar (R-2, R-4, R-7)

Code Source: `src/components/SyncControls.tsx`
Code Description: Sync data button with the pending badge, the Delete Changes dialog, and a `role="status"` text span.
Code Change Description: When `status !== "error"` and `unsynced.length > 0`, render the amber warning plus a **Details** button that opens a small popover list. Follow the existing Tailwind tokens (`text-amber-…` is already used by the badge).

#### Merge skip (R-5)

Code Source: `src/lib/data/sync/merge.ts` (`mergePulledSnapshot`, ~:1077; `timestampMs`, ~:132)
Code Change Description: Before ordering any remote row by its **Edit time**, check that it parses. If it doesn't, keep the local value and the existing **Last-synced copy** for that record, and record `{ entity, id, reason }` in a new `MergeResult.skipped`. `timestampMs` keeps throwing for internal misuse; validate at the call sites that read remote stamps.

## Notes

- Rejected-as-older records from #242 are deliberately not shown (F-001: no message when another **Surface** edited the same record).
