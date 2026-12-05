# Title: Add Project priority and the shared Week calendar Task sort

## Issue Summary

Give each **Project** an optional **Project priority** (a whole number from 0 to 99, where lower goes first), and add the shared **Task** sort the **Week calendar** will use to plan the week. Also merge the two copies of the High/Medium/Low priority order into one. This issue adds no UI, and it doesn't change how any existing list or What's next is ordered.

**Issues Required**: None

**Feature**: F-007 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-2, AC-5, AC-6, AC-7

## Requirements to Complete the Issue

1. R-1: `Project` has an optional `priority?: number`. New Projects (`buildDefaultState`, `createProject`) have no priority.
2. R-2: `normalizeState` and `updateProject` keep `priority` only when it's a whole number from 0 to 99. Anything else (decimals, negatives, >99, strings, `null`) is removed, leaving the Project with no priority. `0` is valid and is not treated as blank.
3. R-3: One exported High/Medium/Low order (`TASK_PRIORITY_RANK`, High 0, Medium 1, Low 2, missing 3) is used by `TaskPanel.tsx`, `whatsNext.ts`, and the new sort. Their behaviour stays identical.
4. R-4: `remainingWorkPeriods(task)` returns the remaining **Work periods** of an unfinished Task: `ceil(estimate − worked)`, at least 1. A missing or non-positive Estimate counts as 1.
5. R-5: `compareWeekTasks` orders Tasks by:
   1. **Status**: In Progress → Next → Backlog → **Blocked** → **Done**.
   2. Project priority, where no priority, no Project, and an Archived or missing Project come last. Ties go to the Project with fewer remaining Work periods (R-6). If those are also equal, it falls through.
   3. Task priority (R-3).
   4. Due date, earliest first, with no date last.
   5. Fewest remaining Work periods first.
   6. `sortOrder` ascending, then title (case-insensitive), then `id`.
6. R-6: A Project's remaining Work periods (for the R-5 tie-break) is the sum of `remainingWorkPeriods` over its Tasks that aren't Blocked, **Waiting** (`waitingOf(task) !== null`), Done, or **Archived**.
7. R-7: `sortTasksForWeek(tasks, projects)` returns a new sorted array and doesn't mutate its input. It works out each Project's remaining work once, not once per comparison.

## Testing

- `src/lib/projectPriority.test.ts` (new): `normalizeProjectPriority` keeps 0, 42 and 99, and drops -1, 100, 1.5, "3", `null`, `undefined` and `NaN`.
- `src/state/ProjectManagerContext.test.ts`: add cases where `normalizeState` keeps a valid `priority`, drops invalid ones, and leaves Projects without the field unchanged.
- `src/lib/taskOrder.test.ts` (new), one test per sort key, each built so only that key differs:
  - status order, including Blocked and Done last
  - Project priority beating Task priority
  - no-priority and no-Project Tasks last, and Archived-Project Tasks treated as having no priority
  - the tie-break going to the Project with less remaining work, where that Project's Blocked, Waiting, Done and Archived Tasks are ignored
  - due date with no date last
  - fewest remaining first
  - the stable fallback
  - `remainingWorkPeriods` for a missing Estimate, an Estimate that's already met, and a partial amount worked
  - the input array not being mutated
- Existing `src/lib/whatsNext.test.ts` and `src/components/TaskPanel.test.tsx` pass unchanged.
- Run `pnpm install`, `pnpm run build`, and the touched test files.

## Context

### New Files

#### `src/lib/projectPriority.ts` (R-2)

```ts
export const MIN_PROJECT_PRIORITY = 0;
export const MAX_PROJECT_PRIORITY = 99;
/** Returns the value if it is an integer in 0..99, otherwise undefined. */
export function normalizeProjectPriority(value: unknown): number | undefined;
```

#### `src/lib/taskOrder.ts` (R-3 to R-7)

```ts
import type { PMTask, Project, TaskPriority } from "../state/types";

export const TASK_PRIORITY_RANK: Readonly<Record<TaskPriority, number>> = { High: 0, Medium: 1, Low: 2 };
export const MISSING_TASK_PRIORITY_RANK = 3;
export function taskPriorityRank(task: Pick<PMTask, "priority"> | undefined): number;

export function remainingWorkPeriods(task: PMTask): number;
export function projectRemainingWorkPeriods(tasks: readonly PMTask[]): Map<string, number>; // projectId -> sum
export function compareWeekTasks(a: PMTask, b: PMTask, context: WeekTaskSortContext): number;
export function sortTasksForWeek(tasks: readonly PMTask[], projects: Readonly<Record<string, Project>>): PMTask[];
```

Use `waitingOf` from `src/lib/pm/waiting.ts` for Waiting, and `parseDueDateKey` from `src/lib/timer` for due dates. This mirrors `remainingPomodoros` in `src/lib/engine/weekOverview.ts`. Don't change that file in this issue: Feature 3 of S-002 replaces it.

### Change Files

#### Project type (R-1)

Code Source: `src/state/types.ts`
Code Change Description: Add `priority?: number;` to `Project`, with a doc comment: "Project priority, 0–99, lower first. Undefined = none."

#### Project normalization (R-1, R-2)

Code Source: `src/state/ProjectManagerContext.tsx`
Code Description: `normalizeState` (around line 895) rebuilds each Project with `...project` spread first, so an invalid `priority` would currently survive. `updateProject` (around line 488) merges a patch and re-normalizes the schedule.
Code Change Description: In both places, set `priority: normalizeProjectPriority(...)` after the spread, and delete the key when it's `undefined` so stored documents stay clean. `buildDefaultState` and `createProject` need no change beyond not setting it.

```ts
const updateProject = (id: string, patch: Partial<Project>) => {
    const merged = { ...p, ...patch };
    const upd: Project = { ...merged, ...normalizeProjectSchedule(merged), updatedAt: now() };
```

#### What's next priority order (R-3)

Code Source: `src/lib/whatsNext.ts:23-33`
Code Change Description: Replace the local `PRIORITY_RANK`, `MISSING_PRIORITY_RANK` and `priorityRank` with imports from `taskOrder.ts`. Keep re-exporting `PRIORITY_RANK` as an alias if anything imports it (check with grep). Don't change `STATUS_RANK` or `compareCandidates`.

#### Task panel priority order (R-3)

Code Source: `src/components/TaskPanel.tsx:108-121`
Code Change Description: Delete the in-component `PRIORITY_ORDER` and use `taskPriorityRank(pmTask)`. A missing PM task still ranks 3.

## Notes

- Projects live in the Project Manager document (`pm_state_v1`), which syncs as one whole value. No database migration is needed.
- The new status order is for the Week calendar only. What's next keeps its board order (Backlog → Next → In Progress).
