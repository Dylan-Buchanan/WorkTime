---
id: S-001
title: Sync reliability
scale: segment
parent: none
depends_on: []
status: ready
executor: opus-5.5
adrs: [0001, 0002]
---

# S-001 Sync reliability

Origin: issue #231, plus long-standing reports that the **Pending item** count jumps (e.g. 27, then back to 1–2), that errors appear in the sync bar at random, and that **Auto-sync** sometimes doesn't run. No data has been lost, but syncing isn't trustworthy.

## Goal

Every sync finishes. The sync bar's count shows exactly the records the next sync would send, and it stays steady during a sync. **Staged changes** reach the account's shared data on their own soon after they're made, without the user switching windows. Errors appear only when something needs the user's attention, and no sync path silently drops a local edit.

## Feature Order

<!-- Features get their own files when each one is designed. The rest of the planned order is in the Sketch. -->

| Order | Feature | Depends on | Parallel / Sequential |
|---|---|---|---|
| 1 | F-001 | | Sequential (first) |
| 2 | F-002 | F-001 | Sequential |
| 3 | F-003 | F-002 | Sequential |
| 4 | F-004 | F-001, F-002 | Sequential (last) |

## Dependency Check

Order: F-001 → F-002 → F-003 → F-004, all sequential. F-004 depends on F-001 (the "couldn't sync" item names) and F-002 (which saves came from the sync, and the single pending list). F-003 and F-004 are independent but run in order. No cycles. `workfiles.py check` is re-run as each feature file is added.

## Done When

- Doing several fractional **Work periods** and task edits, then syncing, finishes without an error and leaves zero **Pending items**.
- The **Pending item** count never goes above the number of records actually edited since the last sync.
- An edit made while the window stays focused reaches the server within about 30 seconds of the last change (at most 2 minutes during continuous editing).
- Going offline and back online produces no "Sync failed" message for **Auto-sync**. Pending work syncs when the connection returns.
- `pnpm test:unit` passes, and so do `pnpm test:integration` and `pnpm test:e2e` on the local Supabase stack.

## PR Plan

One PR per feature (four PRs). F-A goes first and on its own because it carries the Supabase migration and the merge-rule changes.

## Orchestrator Notes

- Issue #231 (`docs/issues/issue-231.md`) stays open as the tracking issue for F-A. F-A's implementation issues are its children and link back to it for research and reproduction steps.
- Existing stuck records get no repair migration and no staging schema bump. F-A's recovery handles them on their next sync. When designing F-A, confirm that no stuck record falls outside that recovery.
- Background on how sync currently works (pending count, triggers, error sources, the server dropping older writes) was gathered in the grilling session. Trust code over that summary: line numbers drift.

## Sketch

**F-A Uploads that never stall or quietly lose edits** (covers #231) → now F-001
- A record that differs from its **Last-synced copy** with no **Edit time** is sent with the sync's time as its **Edit time**, or just after the **Last-synced copy**'s if the clock is behind (ADR-0002).
- Fractional credit fields are stored at full precision; legacy rows are compared at the old precision (ADR-0001).
- One record that can't be sent doesn't block the rest. The sync bar shows a named warning, e.g. "1 item couldn't sync: Task 'Write report'", which isn't treated as a failure, and that record is retried on the next sync.
- After a timer completion, the **Last-synced copy** reflects what the server stored, not the timer's prediction.
- Task merges move the **Edit time** past the server's, as habit and to-do merges already do. The server reports which rows it rejected, and only accepted rows advance the **Last-synced copy**.
- Rough issues: precision migration and comparison; recovery for records with no **Edit time** across every record type; per-record isolation and warning; reporting rejected rows from the server, with honest acknowledgement; correcting the completion **Last-synced copy**.

**F-B A Pending item count you can trust** (depends on F-A) → now F-002
- **Edit times** are converted to one format when downloaded and compared as moments, not text (`+00:00` vs `Z`).
- A record counts as pending if, and only if, the next sync would send it. The badge and the upload share one rule.
- During a sync, the badge shows the count from before it started plus new local edits, and updates when the sync ends.
- Rough issues: normalizing **Edit times**; one pending rule (delete the duplicate count); keeping the badge steady during sync.

**F-C Lists save only what changed** (depends on F-B) → now F-003
- Habits, to-dos, pets and goals save only the records that were added, edited or deleted, never the whole list. An out-of-date list can no longer mark rows as changed or undo another **Surface**'s edits.
- Rough issues: one per list type, or a shared row-diff save plus adopting it in each list.

**F-D Auto-sync that actually runs** (depends on F-A) → now F-004
- Triggers:
  - 30 seconds after the last local change, restarted by each change, with a 2-minute ceiling.
  - Every 10 minutes while the page is visible. A minimized or hidden-to-tray desktop window counts as hidden.
  - When the connection comes back.
  - A follow-up sync when **Staged changes** were made while a sync was running.
  - The existing triggers stay: startup, focus, becoming visible, and close.
- A browser-wide lock means two tabs never sync at once.
- **Auto-sync** retries network errors and timeouts at about 5 seconds, 30 seconds and 2 minutes. An expired login token leads to a session refresh. Offline shows a muted "Offline — will sync when reconnected". "Sync failed" appears only for manual syncs or once retries run out.
- A push that succeeded but whose timer completion step failed updates the count and says only the completion didn't finish.
- The Delete Changes button's existing confirmation (type "confirm") also lists the **Pending items** it will discard.
- Rough issues: triggers and follow-up queue; cross-tab lock; retry, offline and error classification; partial-success reporting; Delete Changes confirmation.

## Open Questions

- None
