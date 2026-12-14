# Title: Review and resolve duplicate Tasks

## Issue Summary

Issue-293 stops new duplicates. Existing ones are still two timer Tasks and up to two Project Manager Tasks for one piece of work, and nothing in the app can merge them. This issue adds the review: a "Possible duplicates (N)" indicator in the **Project Manager** header, a dialog that lists each group with its work history, and a resolution that folds what can be folded into the keeper and **Archives** the other side without touching log rows.

**Issues Required**: #292, #293, #294

**Feature**: F-015 · **Executor**: opus-5.5 · **Covers**: AC-6, AC-7, AC-8, AC-9, AC-11

## Requirements to Complete the Issue

1. R-1: A pure detector builds duplicate groups from the current state. A group is two or more Tasks sharing a canonical key: the `appTaskId` they are linked to, or — when unlinked — the same Project, normalised title, and creation day. A group contains the timer Task side and the Project Manager Task side of each member. A Task in no group is never reported. (AC-6)
2. R-2: Each member reports enough history to choose: title, Project name, **Work periods**, time worked, last worked, creation date, **Estimate**, and whether it has a **Resume note**. A member with no Project or no work shows that plainly rather than being hidden. (AC-6)
3. R-3: The data layer exposes the groups and a resolution call that takes a group and the keeper's id, and returns the new state. Detection and resolution are pure functions over `{tasks, pmTasks, projects, logs}` with unit tests, called by the data layer so both Surfaces and both tabs see the same input. (AC-6, AC-8)
4. R-4: Resolving folds into the keeper only what can be folded safely: `workedPomos` and `timeSpentMinutes` are summed; `lastWorkedAt` takes the later value; `completedAt`/`status: Done` is kept if either was Done; the **Estimate** stays the keeper's unless it is empty, in which case the loser's is taken; the **Resume note** stays the keeper's unless it is empty, in which case the loser's is taken. Nothing is summed that would double-count. (AC-7)
5. R-5: The retired member is **Archived**, not deleted: its Project Manager Task gets `isArchived: true` and its timer Task gets `archived: true`. Its **Pomodoro log** rows are **not** repointed or edited — log rows are immutable — so its Work periods and **Slices** remain intact and visible in Analytics under the archived Task. (AC-7)
6. R-6: References move to the keeper: a **To-do** whose `currentTaskId` points at the retired timer Task is repointed; the keeper's `appTaskId` is set to the keeper timer Task; any Project Manager Task pointing at the retired timer Task is relinked. No other record is rewritten. (AC-7)
7. R-7: Nothing resolves automatically. No sync, load, merge, or repair path archives, merges, or deletes a duplicate; the only trigger is the user pressing Keep on a member. Dismissing the dialog changes nothing. (AC-8)
8. R-8: The header shows "Possible duplicates (N)" only when N > 0 and hides when the last group is resolved. A Surface with no groups shows no indicator, no dot, and no empty dialog. (AC-9)

## Steps to Reproduce the Problem

1. On two Surfaces, sync one Task created from the Project Manager while its link is missing (issue-293's reproduction, before the fix), so each Surface creates its own timer Task.
2. Sync both. Each Surface now holds two timer Tasks and possibly two Project Manager Tasks for one piece of work.
3. Nothing in the UI groups them, and starting either one times a different Task, so work is split between them permanently.

## Testing

- New `src/lib/pm/duplicates.test.ts`: grouping by `appTaskId`; grouping by Project + normalised title + day when unlinked; a single Task is no group; two Tasks with the same title in different Projects are not a group; three members form one group; history sums and the "estimate/resume note only when the keeper has none" rules; archiving both sides; to-do repointing; the resolution returns new objects and mutates no input.
- `src/lib/data/StagedDataAccess.test.ts`: `loadDuplicateGroups` reads staged state without writing; `resolveTaskDuplicate` stages only the changed items (one keeper update, two archives, the to-do) and leaves every other item's stamp identical.
- New `src/components/ProjectManager/DuplicateTasksDialog.test.tsx`: the header indicator appears only with groups; each row shows title, Project, Work periods, time, last worked, Estimate, and resume-note presence; Keep is disabled until a member is chosen; resolving removes the group; dismissing changes nothing.
- `src/components/ProjectManager/ProjectManagerPage.test.tsx`: the indicator sits beside the existing filters and does not shift the board toolbar.
- `e2e/sync-two-surfaces.spec.ts` or a new `e2e/duplicate-tasks.spec.ts`: seed two duplicated Tasks, resolve on one Surface, sync, and assert the other Surface shows one active Task, one group gone, and the retired Task in Archived with its Work periods intact.
- `pnpm run build`, `pnpm run lint`, `pnpm run test:unit`, integration suite.

## Context

### New Files

- `src/lib/pm/duplicates.ts` — pure grouping, history, and resolution (R-1…R-6). Export small types so the UI and data layer share them.
- `src/components/ProjectManager/DuplicateTasksDialog.tsx` — the review surface (R-2, R-8).

```ts
export interface DuplicateMember {
    pmTaskId: string;
    appTaskId: string | null;
    title: string;
    projectName: string | null;
    workedPomos: number;
    timeSpentMinutes: number;
    lastWorkedAt: string | null;
    createdAt: string;
    estimatePomos: number | null;
    hasResumeNote: boolean;
    isDone: boolean;
}

export interface DuplicateGroup {
    key: string;
    members: DuplicateMember[];
}

export function findDuplicateGroups(input: {
    tasks: Record<string, Task>;
    pmTasks: Record<string, PMTask>;
    projects: Record<string, Project>;
}): DuplicateGroup[];

export function resolveDuplicateGroup(input: {
    group: DuplicateGroup;
    keeperId: string;
    state: { tasks: Record<string, Task>; pmTasks: Record<string, PMTask>; todos: Record<string, Todo> };
}): {
    tasks: Record<string, Task>;
    pmTasks: Record<string, PMTask>;
    todos: Record<string, Todo>;
    changedTaskIds: string[];
    changedPmTaskIds: string[];
    changedTodoIds: string[];
};
```

### Remove Files

None.

### Change Files

#### Data access and staging writes (R-2, R-3, R-6)

Code Source: `src/lib/data/DataAccess.ts` (interface), `src/lib/data/StagedDataAccess.ts` (`savePMState`, `saveTasks`-style batch writes), `src/lib/data/sync/merge.ts` (task upsert shape)

Code Description: Task and Project Manager changes are staged through the existing batch saves; there is no cross-domain write today.

Code Change Description: Add `loadDuplicateGroups()` (read-only) and `resolveTaskDuplicate(groupKey, keeperId)`. The resolution reads the latest staged state, runs the pure resolver, then writes every changed item in one staging update so the changes land together and are counted as the records they are.

#### Header and dialog (R-8)

Code Source: `src/components/ProjectManager/ProjectManagerPage.tsx` (board header), `src/components/ProjectManager/ProjectsSidebar.tsx` (existing header controls)

Code Description: The header holds filters, grouping, and view controls; there is no alert area.

Code Change Description: Add the "Possible duplicates (N)" button beside the filter controls, opening `DuplicateTasksDialog`. Use the existing muted-amber attention styling rather than a new colour. No layout shift on the board.

#### Archived visibility (R-5)

Code Source: `src/components/ProjectManager/ProjectManagerPage.tsx`, `src/components/ProjectManager/ProjectsSidebar.tsx` (Show archived)

Code Description: Archived Tasks are hidden from the active board and reachable through the existing Show archived control.

Code Change Description: Confirm the retired Task appears in the Archived view with its Project and work history. No new control.

## Notes

- **Logs are not repointed.** `pomodoro_logs` rows are inserted once and never updated (`supabase/migrations/20261201010000_per_record_staged_sync.sql:252-256`), so moving a Slice would mean deleting log history. Archiving the duplicate keeps every Work period intact and Analytics already reads by Task, including archived ones.
- Do not touch Google Calendar or integration task links. If a retired timer Task has one, it stays with the archived Task; a follow-up can repoint them, and silently editing integration state here would be worse than leaving it.
- The detector runs on every render of the header. Keep it cheap (one pass over `tasks` and `pmTasks`) and memoised on the state references.
- The keeper is preselected as the member with the most work history, but a keeper is never applied without the user pressing the action.

- Part of the S-003 fix for #277: a stale Surface must not damage the account.
