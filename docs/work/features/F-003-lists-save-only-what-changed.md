---
id: F-003
title: Lists save only what changed
scale: feature
parent: S-001
depends_on: [F-002]
status: ready
executor: opus-5.5
adrs: []
---

# F-003 Lists save only what changed

## How It Works

When you add, edit or delete a habit, to-do, pet record or goal, only that record becomes a **Staged change**. A list that was loaded before a sync brought in another **Surface**'s edits can no longer mark untouched records as changed, delete records it hasn't seen yet, or undo another **Surface**'s edits.

## User Flows

1. **Two Surfaces, one habit list.** The browser adds habit H2 and renames H1, then syncs. On the desktop, the user ticks a habit while a sync is bringing those changes in. Afterwards both **Surfaces** show H2, H1's new name and the tick. Nothing is undone.
2. **Different fields of one record.** The desktop renames a habit while the browser changes its frequency. After both sync, the habit has the new name and the new frequency.
3. **Reorder.** Dragging a habit from 5th to 2nd saves only the habits whose position number changed. The badge counts those and nothing else.

## Acceptance Criteria

- AC-1: Adding, editing or deleting one habit, to-do, pet record or goal creates **Staged changes** only for that record (plus its completions when a parent is deleted). Untouched records keep their **Edit time** and are not **Pending items**.
- AC-2: A list holding an outdated copy can't delete records it hasn't seen, or overwrite fields it didn't change. User Flows 1 and 2 hold.
- AC-3: An edit sends only the changed fields. They are applied on top of the latest stored record.
- AC-4: Editing a record another **Surface** just deleted brings it back with the edit applied.
- AC-5: Reordering saves exactly the records whose position number changed. Positions stay whole numbers. Equal positions (from reordering on two **Surfaces**) sort by creation time everywhere.
- AC-6: Multi-record actions apply as one batch: delete with completions, to-do occurrence completion, task reconcile, goal tracker import, check-in wizard and reorder.
- AC-7: After a failed save, the list reloads from stored data, the existing error shows, and the failed edit is not resent by later syncs.
- AC-8: The whole-list save methods no longer exist on the data layer.
- AC-9: An integration test reproduces User Flow 1 against the staging store and the sync coordinator.

## Edge Cases

- Ticking a completion for a habit deleted on another **Surface**: the completion's batch brings the habit back (AC-4) only if the batch also edits the habit. A completion alone for a missing habit is dropped, since a completion can't exist without its habit.
- Goal tracker import creates many records with fresh IDs in one batch. It never merges or replaces (existing rule).

## UI and Behavior Details

- No visible UI change beyond correct data. Lists reload after every save and every sync.

## Out of Scope

- **Auto-sync** triggers (F-D in S-001).

## Decisions

- Each list sends a batch of record changes: records to add or update, and records to delete (a parent's delete includes its completions). The batch is applied all at once against the latest stored data. Whole-list save methods are removed.
- An edit sends only the changed fields, applied on top of the latest stored record, so a different-field edit from another **Surface** survives.
- Editing a record another **Surface** just deleted brings it back: the newer action wins, matching sync's existing delete-vs-edit rule.
- After a failed save, the list reloads from stored data. The failed edit is not resent; the existing error shows so the user can redo it.
- Pet reminder marks and energy entries already save one record at a time and are unchanged.
- Reordering saves every record whose position number changed, and only those. Positions stay whole numbers (no fractional-position migration). Ties from concurrent reorders sort by creation time.

## Issues

| Order | Issue | Parallel / Sequential |
|---|---|---|
| 1 | issue-248 | Sequential (first) |
| 2 | issue-249 | Parallel with 250–252 |
| 2 | issue-250 | Parallel with 249, 251, 252 |
| 2 | issue-251 | Parallel with 249, 250, 252 |
| 2 | issue-252 | Parallel with 249–251 |
| 3 | issue-253 | Sequential (last) |

## Sketch

1. **Batch-change save in the data layer**: per-list methods, deletes that cascade to completions, field-level edits, and delete-vs-edit.
2. **Habits** adopt it (reorder, failed-save reload).
3. **To-dos** adopt it (occurrence completion, task reconcile).
4. **Pets and pet activity** adopt it.
5. **Goals** adopt it (tracker import, check-in wizard, reorder).
6. **Remove whole-list saves**, update tests, and add an integration test of the stale-list race.

Order: 1 first; 2–5 in parallel (separate screens); 6 last. All DeepSeek Flash.

## Open Questions

- None
