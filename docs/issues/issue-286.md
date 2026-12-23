# Title: Add a Relevance sort to the timer page task list and make it the default

## Issue Summary

The Task list on the left of the timer page cannot follow the board. Add a **Relevance** sort that orders each **Project**'s Tasks by **Status** and **Manual order**, orders the Projects by whether they are **Off hours** and by **Project priority**, and make it the default in place of the old "Default" entry.

**Issues Required**: #303, #224

**Feature**: F-019 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1 to AC-15

## Requirements to Complete the Issue

**Rows inside a group**

1. R-1: Give each row a bucket and sort ascending. Check in this order: no `pmTask` is 4, `Done` is 6, `Blocked` is 5, `waitingOf(pmTask) !== null` is 0, then In Progress 1, Next 2, Backlog 3.
2. R-2: Inside bucket 0, sort by Status: In Progress, Next, Backlog.
3. R-3: Remaining ties use `compareManualOrder`. Bucket 4 rows, and rows that still tie, use the row's existing `index`.
4. R-4: The "No project" group uses the same rules. The Active task gets no special place.

**Groups**

5. R-5: Under Relevance, sort the Project groups before `applyTaskPanelProjectOrder` runs: not Off hours first, then lower Project priority with blank last, then lower total from `projectRemainingWorkPeriods(Object.values(pmState.tasks))`, then lower Project id.
6. R-6: `applyTaskPanelProjectOrder` does not change. It already puts saved Projects first, unsaved ones after them in the order given, and "No project" last.
7. R-7: An Archived Project counts as having no priority. A group whose Project no longer exists ("Unknown project") has no priority and is never Off hours.
8. R-8: A Project is workable now on a workable day, at or after its start, and with at least 10 minutes left before its end. Otherwise it is Off hours. Use one shared function for this and for **What's next**.
9. R-9: While the page is visible, re-evaluate every minute, and once when the page becomes visible again.
10. R-10: Under Relevance only, an Off hours group shows a moon icon after its name, with or without a saved Project order. Its `title` and `aria-label` are `Off hours: Mon, Tue, Wed, Thu, Fri, 9:00 AM – 5:00 PM`, using that Project's own days (Monday first) and hours.

**The menu**

11. R-11: Replace the `default` option with `relevance`, labelled "Relevance", first in the list. The other options, their labels, and their sorting stay the same.
12. R-12: `loadSavedTaskSort` returns `relevance` when nothing is saved, the value is not valid, the value is `default`, or storage throws. It does not write to storage. The key `task_panel_sort_v1` stays.

## Testing

New `src/lib/pm/taskPanelRelevance.test.ts`. Unless stated, rows share one Status and Projects have no priority.

| Case | Setup | Expected order |
| --- | --- | --- |
| All buckets | one row of each kind, shuffled | Waiting, In Progress, Next, Backlog, no `pmTask`, Blocked, Done |
| Blocked and Waiting | that row, a Waiting Backlog row, a Backlog row | Waiting, Backlog, Blocked and Waiting |
| Several Waiting | Waiting Backlog at position 0, Waiting In Progress at 5 | In Progress, Backlog |
| Manual order | positions 2, 0, 1 with different priorities and due dates | 0, 1, 2 |
| Tied position | same position, different `createdAt`, then same `createdAt` | older first, then lower id |
| No `pmTask` | two rows | by `index` |
| Off hours sinks | priority 0 Off hours, priority 5 workable | priority 5, priority 0 |
| Priority | 3, blank, 0 | 0, 3, blank |
| Tied Projects | same priority, 8 and 3 periods left | 3, 8 |
| Fully tied Projects | same priority and total | lower id |
| All Off hours | priorities 5 and 0 | 0, 5 |
| Archived Project | Archived with priority 0, live with priority 9 | live, Archived |
| Unknown Project | missing Project, and an Off hours Project with priority 0 | missing, Off hours |

New `src/lib/projectSchedule.test.ts` for `isProjectWorkableNow`, Project open Monday to Friday 09:00 to 17:00: false at 08:59, true at 09:00, true at 16:50, false at 16:51, false on Saturday at noon.

In `src/components/TaskPanel.test.tsx`:

- Update the persistence tests that expect `default` to expect `relevance`, and add one where the saved value is `default`.
- The menu options are exactly the six in AC-14, in order.
- Relevance orders rows inside a group, and activating a row does not move it.
- With a saved Project order, an Off hours Project keeps its place and still shows the moon.
- With the clock set to 16:50 and then moved one minute with fake timers, a Project ending at 17:00 moves below one ending at 21:00 and shows the moon. Set the clock to a weekday.
- Under Due date, no moon shows.
- "No project" is last when every Project is Off hours.

The existing Project group order, **What's next**, and Week calendar tests must still pass.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/lib/pm src/lib/projectSchedule.test.ts src/lib/whatsNext.test.ts src/lib/taskOrder.test.ts src/components/TaskPanel.test.tsx src/components/weekOverview src/components/ProjectManager`.

## Context

### New Files

#### `src/lib/pm/taskPanelRelevance.ts` (R-1 to R-5, R-7)

Pure ordering for the panel: no clock reads, storage, or React.

```ts
export interface RelevanceRow {
    readonly pmTask: PMTask | undefined;
    readonly index: number;
}

export interface RelevanceGroupContext {
    readonly projects: Readonly<Record<string, Project>>;
    readonly remainingWorkByProject: ReadonlyMap<string, number>;
    readonly reference: Date;
}

export function compareRelevanceRows(a: RelevanceRow, b: RelevanceRow): number
/** Orders real Project groups; `key` is the Project id. "No project" is placed by applyTaskPanelProjectOrder. */
export function compareRelevanceGroups(a: { key: string }, b: { key: string }, context: RelevanceGroupContext): number
```

#### `src/hooks/useMinuteTick.ts` (R-9)

Move `useMinuteTick` and `MINUTE_MS` here from `src/components/weekOverview/useWeekPlan.ts` without changing behavior, export the hook, and import it in both places.

### Remove Files

None.

### Change Files

#### Shared workable-now rule (R-8)

Code Source: `src/lib/projectSchedule.ts`, `src/lib/whatsNext.ts`
Code Change Description: issue-224 adds a private `isWorkableNow(projectId, context)` and `MIN_WORKABLE_MINUTES` to `whatsNext.ts`. Move the hours check and the constant to `projectSchedule.ts` as the function below, and have `isWorkableNow` call it for a real Project. The added day check changes nothing there, because candidates are already limited to workable days. Read what issue-224 merged first, as names may differ.

```ts
export function isProjectWorkableNow(project: Partial<ProjectSchedule>, reference: Date): boolean
```

#### Schedule text (R-10)

Code Source: `src/components/ProjectManager/ProjectsSidebar.tsx`
Code Change Description: Move `formatScheduleTime` to `src/lib/projectSchedule.ts`, export it, and import it back. Build the tooltip from `normalizeProjectSchedule(project)`.

#### Project priority lookup (R-5, R-7)

Code Source: `src/lib/taskOrder.ts`
Code Change Description: issue-224 exports `projectPriorityOf(task, projects)`. Narrow its first parameter to `Pick<PMTask, "projectId">` so a group can pass `{ projectId: key }`. Do not use `compareProjectPriority`: it knows nothing about Off hours or the Project id tie-break.

#### The panel (R-3 to R-6, R-9 to R-12)

Code Source: `src/components/TaskPanel.tsx`
Code Change Description:

- `TASK_SORT_OPTIONS` becomes `["relevance", "project", "priority", "dueDate", "estimateAsc", "estimateDesc"]`.
- In `sortedTasks`, replace the early return for `default` with a `relevance` branch that uses `compareRelevanceRows`.
- In `groupedTasks`, when the sort is Relevance, sort the real groups with `compareRelevanceGroups` before calling `applyTaskPanelProjectOrder`. Read the clock inside this memo and add the minute tick to its dependencies.
- Render lucide's `Moon` at size 11 in `text-neutral-500`, `shrink-0`, inside the group toggle between the name and the count, wrapped in a `span` with `role="img"`.

`moveGroup` stays as it is: it saves the order currently on screen.

#### Docs

- `docs/FEATURES.md`: describe Relevance in the "Task panel & sidebar" entry.
- `docs/architecture.md`, "Project Manager": the panel's Relevance order lives in `taskPanelRelevance.ts`, and `isProjectWorkableNow` is the one workable-now rule for it and **What's next**.

## Notes

- `sortOrder` is shared by every Project in a Status, so gaps inside one group are normal.
- The top row can differ from the **Top pick**. F-019 records why.
- This issue began as a placeholder that only added an option. The scope was widened on purpose; F-019 records why.
