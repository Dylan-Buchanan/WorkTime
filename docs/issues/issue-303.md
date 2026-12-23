# Title: Make Manual order reliable when positions tie or a Status changes

## Issue Summary

A Task's place in its **Status** column is stored in `PMTask.sortOrder`. Two Tasks can hold the same value, and the board then shows them in load order. Changing a Status without dragging keeps the old column's number, so the Task lands at an arbitrary place. Settle ties one way everywhere, and send these Tasks to the bottom of the new column. issue-224 ranks **What's next** by this order.

**Issues Required**: None

**Feature**: F-018 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1 (board, list, drag and drop), AC-2, AC-3, AC-4

## Requirements to Complete the Issue

1. R-1: Add `compareManualOrder`: `sortOrder` ascending, then `createdAt` ascending, then `id` ascending.
2. R-2: Use it for the board columns, the board's drop index, the list view, and the siblings in `moveTaskToStatus`.
3. R-3: Add `bottomPosition(tasks, status, exceptId?)`: the highest `sortOrder` among Tasks in that Status plus 1, or 0 when there are none. Count Archived Tasks and leave out `exceptId`.
4. R-4: `updateTask` sets `sortOrder` to the bottom position when the patch changes `status` to a different value. If the patch also has its own `sortOrder`, keep that one.
5. R-5: `recordWorkStart` does the same when starting work changes the Status. Clearing **Waiting** alone does not move the Task.
6. R-6: `createTask` and `ensureMetadataForAppTask` give a new Task the bottom position instead of the number of Tasks in the column. When `createTask` updates an already linked Task and changes its Status, that Task goes to the bottom too.
7. R-7: Only the Task that changed is written. Do not renumber its siblings: every written record becomes a **Staged change**.
8. R-8: `moveTaskToStatus` and `reorderTasks` still place Tasks exactly as dropped. Existing saved positions are not migrated.

## Steps to Reproduce the Problem

1. In one Project, put three Tasks in Next and three in In Progress.
2. Open the first Next Task in the inspector and set its Status to In Progress.
3. It appears at or near the top of In Progress, because it kept position 0.

## Testing

Add to `src/lib/taskOrder.test.ts`:

- `compareManualOrder` sorts by position, then `createdAt`, then `id`, and gives the same result for shuffled input.
- `bottomPosition` returns 0 for an empty Status, highest plus 1 when there are gaps (positions 0 and 7 give 8), counts Archived Tasks, and ignores `exceptId`.

Add to `src/state/ProjectManagerContext.test.tsx`:

- `updateTask` with a new Status moves the Task to the bottom and leaves every sibling's `sortOrder` and `updatedAt` unchanged.
- `updateTask` with the same Status, or without a Status, keeps `sortOrder`.
- `updateTask` with both `status` and `sortOrder` keeps the given `sortOrder`.
- `recordWorkStart` on a Next Task puts it at the bottom of In Progress. On an In Progress Task that is Waiting, it clears Waiting and keeps `sortOrder`.
- `createTask` in a column with positions 0 and 7 gets 8.
- `moveTaskToStatus` with tied siblings inserts at the index shown on the board.

The existing `moveTaskToStatus` and `reorderTasks` tests must pass unchanged.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/lib/taskOrder.test.ts src/lib/pm/workStart.test.ts src/state src/components/ProjectManager`.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Shared helpers (R-1, R-3)

Code Source: `src/lib/taskOrder.ts`
Code Change Description: Add both functions. Compare text with `<` and `>`, not `localeCompare`. Leave `compareStableTiebreak` and the Week order alone.

```ts
/** Manual order: position, then oldest, then id. */
export function compareManualOrder(a: PMTask, b: PMTask): number

/** The position that puts a Task at the bottom of a Status. */
export function bottomPosition(tasks: Readonly<Record<string, PMTask>>, status: TaskStatus, exceptId?: string): number
```

#### Views (R-2)

Code Source: `src/components/ProjectManager/TasksBoardView.tsx` (the `tasksByStatus` sort and `tasksInStatus`), `src/components/ProjectManager/TasksListView.tsx` (`sorted`)
Code Change Description: Replace `(a, b) => a.sortOrder - b.sortOrder` with `compareManualOrder`.

#### Task writes (R-2, R-4 to R-7)

Code Source: `src/state/ProjectManagerContext.tsx`
Code Change Description: Work out the bottom position from `prev.tasks` inside the `persist` updater, never from render-time state.

| Function | Change |
| --- | --- |
| `updateTask` | Set the bottom position when `merged.status !== task.status` and the patch has no `sortOrder` |
| `recordWorkStart` | Set it when `next.status !== task.status` |
| `createTask` | Replace the count for a new Task. In the linked branch, set it when the Status changes |
| `ensureMetadataForAppTask` | Replace the Backlog count for a new Task |
| `moveTaskToStatus` | Sort siblings with `compareManualOrder` |

Keep `applyWorkStart` in `src/lib/pm/workStart.ts` as it is: it sees one Task and cannot know the column.

#### Docs

Add to "Project Manager" in `docs/architecture.md`: Manual order is `compareManualOrder`; a Status change without a drag, and a new Task, take `bottomPosition` and write only that Task.

## Notes

- `sortOrder` is shared by all Projects in a Status, so gaps inside one Project are normal.
- Agent workflows and duplicate matching have their own `sortOrder` sorts. Leave them.
