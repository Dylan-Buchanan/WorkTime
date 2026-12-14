---
id: F-015
title: One Task stays one Task
scale: feature
parent: S-003
depends_on: [F-014]
status: draft
executor: opus-5.5
adrs: []
---

# F-015 One Task stays one Task

GitHub issue: #277.

## How It Works

A **Task** exists twice: as a timer Task the engine times, and as a **Project Manager** Task the board shows. A link joins the two. Today, when that link is missing, the app creates a second Task rather than looking for the one it already has — on every Surface that loads, and again after every reload. Two Surfaces therefore produce two Tasks for one piece of work, and nothing ever heals them.

Now the link is treated as part of the Task. It is checked on load, kept when either side changes, and repaired by matching rather than by creating. When the app cannot match with certainty, it asks instead of guessing. Tasks that are already duplicated appear in a review list with enough history to choose between them, and resolving a group folds the loser's work into the keeper and **Archives** the duplicate.

## User Flows

**Starting a Task on a Surface that has never seen it.** The link exists, so the timer starts the existing Task. No second Task appears.

**A Task with no link.** The app looks for one Task with the same Project, the same normalised title, and the same creation day. Exactly one match links silently; none or several matches send the Task to the review list instead of creating a twin.

**Two Surfaces starting the same unlinked Task.** Both resolve to the same Task. One Task is timed, not two.

**An old duplicate.** The **Project Manager** header shows "Possible duplicates (N)" whenever a group exists, with no group showing nothing. Opening it lists each group and, for each Task, its Project, total **Work periods**, time worked, and last worked. Choosing a keeper folds the other's Project Manager metadata into it, **Archives** the other, and leaves one Task on the board.

**A To-do whose Task is gone.** Starting the **Occurrence** links to the matching Task instead of creating another, and the To-do keeps pointing at one Task.

**A board with no duplicates.** No indicator, no dialog, no change.

## Acceptance Criteria

- AC-1: No path creates a second timer Task or Project Manager Task when the link exists or resolves to exactly one match.
- AC-2: A missing link resolves by matching Project, normalised title, and creation day; exactly one match links silently, and zero or several matches never create a Task.
- AC-3: Two Surfaces starting the same unlinked Task end with one Task, not two.
- AC-4: A link pointing at a missing or replaced Task is repaired by matching, never by creating a twin.
- AC-5: Starting a To-do Occurrence whose Task is missing links to the existing Task; failing that, it creates at most one Task, never a second across Surfaces.
- AC-6: Existing duplicate groups appear in a review surface reachable from the Project Manager, each Task showing title, Project, Work periods, time worked, and last worked.
- AC-7: Resolving a group folds the retired Task's worked **Work periods**, time, last worked, completion, **Estimate** (only when the keeper has none), and **Resume note** (only when the keeper has none) onto the keeper, and **Archives** the retired Task; its Work periods and **Slices** stay with it in Analytics, so none is lost.
- AC-8: No duplicate is merged, archived, or deleted automatically; every resolution is a user action.
- AC-9: A Surface with no duplicate groups shows no indicator.
- AC-10: Loading and syncing never create a Task, Project, or link that did not exist; repairing a link removes nothing and starts nothing.

## UI and Behavior Details

- **Indicator:** "Possible duplicates (N)" in the Project Manager header beside the existing filters and view controls, shown only when N > 0. It is not a toast and is not dismissible; it disappears when the list is empty.
- **Review dialog:** one section per group. Each Task row shows title, Project, Work periods, time worked, last worked, and creation date, with a "Keep this one" action. The recommended keeper is the Task with the most work history, preselected but never applied without the action.
- **Result:** the keeper keeps its identity and gains the retired Task's history; the retired Task is Archived, not deleted, so a wrong choice can be undone from the existing Archived view.
- **Copy:** "duplicate", "keep", "archive the other". Never "merge tasks" as a verb that hides what happens.
- **Reads are pure:** the Project Manager's empty state is an empty state. A General Project exists only after a Task is created with no Project to hold it.

## Out of Scope

- Automatically merging or deleting duplicates, or guessing a keeper with no user action.
- Deduplicating Project Manager Tasks by title in general; a duplicate is only a pair joined to the same piece of work.
- Changing the To-do merge rules or the meaning of `currentTaskId`.
- Editing or deleting work history as part of a resolution.
- Backfilling anything beyond the review list.

## Decisions

- **The link is part of the Task, not a heuristic.** A Task without one is incomplete, and the app repairs it by matching before it considers creating anything.
- **Ask rather than guess.** Zero or several matches never create; they go to the review list. This is the rule that makes "one Task stays one Task" hold across Surfaces.
- **A duplicate is Archived, not deleted.** Its Project Manager metadata moves to the keeper, its log rows stay with it because log rows are immutable, and the Archived view is the undo.
- **The review is a list, not a prompt.** It does not interrupt a sync or block an edit; it waits in the Project Manager.
- **Recommended keeper is the one with more work history**, because that is the identity other records already point at, but the user's choice always wins.

## Issues

| Order | Issue     | Depends on | Parallel / Sequential |
| ----- | --------- | ---------- | --------------------- |
| 1     | issue-293 | -          | -                     |
| 2     | issue-294 | issue-293  | Sequential            |

## Dependency Check

Depends on F-014: duplicates are produced when a whole-document overwrite drops links, so repairing them before the merge is honest would recreate them. Its own two issues are sequential: link integrity and pure reads first, then the duplicate review. No cycles. `workfiles.py check` passes.

## Open Questions

- None
