---
id: F-014
title: Project Manager changes merge per Task and Project
scale: feature
parent: S-003
depends_on: []
status: draft
executor: opus-5.5
adrs: [0005]
---

# F-014 Project Manager changes merge per Task and Project

GitHub issue: #277.

## How It Works

The **Project Manager** state is no longer replaced as a whole when two **Surfaces** disagree. Each **Project** and each **Task** inside it is its own item with its own **Edit time**: an edit made on one Surface survives on every Surface, two edits to the same item go to the later Edit time, and an item the returning Surface has never seen is added rather than removed.

Opening the app, moving between pages, and finishing a **Work period** no longer stage a Project Manager change by themselves. A Surface that changed nothing is not a writer: the values sync derives from Work periods touch only the Tasks whose values actually changed.

In practice, a phone that has been closed for a week can no longer delete the desktop's Tasks by syncing. It can only change what it touched.

Reading the **Project Manager** is pure. Opening a board does not mint a **General** Project, new checklist item IDs, or `now` **Edit times** for records that have none; those differences are what made two Surfaces disagree about a board neither had touched. A General Project appears only when a Task is created with no Project to hold it.

## User Flows

**Phone reorders, desktop renames.** The phone reorders Backlog while offline. The desktop renames two Tasks and moves one to **Done**. Both sync. Every one of those changes is present on both Surfaces.

**A Task only the phone has.** Created on the phone, still in Backlog. The desktop syncs; the Task appears in the desktop's Backlog and nothing else on the board moves.

**A Project deleted on the desktop.** Deleting it left its Tasks with no Project. The phone had meanwhile added a Task to that Project. After syncing, the Project stays deleted, the phone's Task survives with no Project, and the Project does not come back.

**A Task deleted on the desktop, edited on the phone.** The later action wins, as today: a phone edit later than the delete brings the Task back; a delete later than the phone's edit keeps it deleted. Either way no other Task or Project is affected.

**Both Surfaces edit the same Task.** The later Edit time wins for that Task as a whole; an exact tie keeps the account's value. Edits to different Tasks on the same board all survive.

**Opening the app changes nothing.** Load either Surface, move between pages, finish a Work period on the other Surface, sync: no **Staged change** appears and no **Pending item** is counted.

**Deleting the last Project.** Both Surfaces show no Projects and neither invents one by loading. The next Task created on either Surface lands in a new General Project, which syncs like any other.

## Acceptance Criteria

- AC-1: Edits to different Tasks or Projects made on different Surfaces all survive a merge, on both Surfaces and in the account.
- AC-2: When both Surfaces edit the same Task or Project, the later Edit time wins for that item as a whole; an exact tie keeps the account's value.
- AC-3: A Task or Project held by one Surface and absent from the account is added by the merge and never treated as a deletion.
- AC-4: A merge never creates a Task or Project, and an item held by both Surfaces remains exactly one item.
- AC-5: A Project deleted on one Surface stays deleted after the other Surface merges; its Tasks survive with no Project; the Project is not recreated.
- AC-6: A Task deleted on one Surface and edited on the other resolves to the later Edit time and changes nothing else in the board.
- AC-7: Loading the app, navigating between pages, and completing a Work period stage no Project Manager change when no Project Manager value changed; no Pending item appears for it.
- AC-8: A pull that lands during an unsaved Project Manager edit does not cause the next save to reintroduce Tasks or Projects the account no longer has.
- AC-9: Values derived from Work periods — **Work periods** worked, time spent, last worked, and **Done** from a finished Work period — change only the Tasks whose values changed and restamp no other Task or Project.
- AC-10: The account enforces the same per-item outcome, so two Surfaces syncing at the same moment cannot whole-document overwrite each other.
- AC-11: Settings, Timer state, habits, to-dos, goals, pets, energy, and GitHub repositories keep their current merge behavior.
- AC-12: A Task or Project deleted while a Surface was away stays deleted when that Surface syncs, even though its local copy still contains it.
- AC-13: Reading the Project Manager never mints a Project, a checklist item ID, or an Edit time for a record that has none; the empty state stays empty.

## UI and Behavior Details

- No new control. The only visible difference is that Tasks and Projects stop moving, disappearing, or reappearing on their own.
- Board columns, ordering, grouping, and filters are unchanged. A merge changes individual values; it never changes the shape of the board.
- The `{projects, tasks, meta}` shape stays in memory, so no page or component changes. It stops being the storage unit and the unit of conflict.

## Out of Scope

- Merging individual fields inside one Project Manager Task. A Project Manager Task carries one Edit time, so it wins or yields as a whole; field-level merging stays with the timer Task rows.
- Moving Settings and Timer state off whole-value last-write-wins.
- Any conflict notice, choice, or review surface; that is F-016.
- Repairing data that is already damaged. That is F-015.

## Decisions

- **Project Manager state is stored per item** ([ADR 0005](../../adr/0005-project-manager-merges-per-task-and-project.md)): Projects and Tasks become their own synced records with their own Edit times and deletions, like every other list. The `{projects, tasks, meta}` shape survives only in memory, where the UI already reads it.
- **A merge never deletes.** An item missing from one side is added, never removed. Deletion happens only through an explicit delete, carried per item so a Surface that never saw it cannot restore it.
- **Deleted Project keeps its current effect.** Its Tasks become unassigned, and the merge preserves that instead of resurrecting the Project.
- **Derived Work period values touch only what they change**, so a Surface cannot claim authorship of a document it did not edit.
- **A Project Manager Task is one Pending item.** Splitting the document into records means moving twenty cards counts as twenty, the same rule timer Tasks already follow.

## Issues

| Order | Issue     | Depends on | Parallel / Sequential |
| ----- | --------- | ---------- | --------------------- |
| 1     | issue-291 | -          | -                     |
| 2     | issue-292 | issue-291  | Sequential            |

## Dependency Check

Feature F-014 owns two sequential issues: the records and server merge first, the client and staging second. Standalone feature in S-003, depending on no other feature. Its guarantee is what F-015 and F-016 build on. `workfiles.py check` passes.

## Open Questions

- None
