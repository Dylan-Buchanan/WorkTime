# Title: Sort the switch overlay's Other options by project, then status, then remaining pomodoros

## Tags

Complexity Classification: T1
Classification Reason: The change is confined to the continuation ordering in the pure lib module `src/lib/whatsNext.ts`, which already receives `projects` and already computes `remainingPomodoros` per candidate. `SwitchSheet` renders `result.continuation` in array order and needs no UI change. Existing pure tests in `src/lib/whatsNext.test.ts` are the verification surface, and `rankWhatsNext` is only consumed by `TaskCompletionContext`.

Severity: Low
Severity Reason: This only reorders the collapsible "Other options" list in the switch overlay. No correctness, data, or crash risk, and the ranking picks (Top pick / Quick win / Next up) are unchanged.

Not blocked by research: ✅

## Issue Summary

When a timer is running and the user opens the Switch task sheet, the "Other options" section lists candidates in the ranking order (priority, then due date, then remaining pomodoros). This makes the list hard to scan because tasks from the same project and status are scattered.

The list should instead be grouped and ordered by project, then by the task's status within that project, then by remaining pomodoros from smallest to largest. Tasks with no project go after all project groups, and un-estimated tasks stay at the end of the list.

## Steps to Reproduce the Issue

1. Have several PM tasks across at least two projects, with mixed statuses (Backlog / Next / In Progress) and mixed pomodoro estimates.
2. Start a Work timer on one task, then open the timer page's Switch button.
3. Expand "Other options" and observe that candidates are mixed across projects and statuses instead of grouped by project.

## Requirements to Complete the Issue

1. R-1: "Other options" (`result.continuation`) is ordered by project group. Groups follow `Project.sortOrder` ascending; ties resolve deterministically (for example by project id).
2. R-2: Within each project group, tasks are ordered by `PMTask.status` in the canonical PM order: Backlog, Next, In Progress, Blocked, Done.
3. R-3: Within the same project and status, tasks are ordered by remaining pomodoros ascending (the "N left" figure already shown on each card: estimate minus already-worked pomodoros).
4. R-4: Tasks with no project (`projectId === null`, shown as "No project") come after all project groups. Un-estimated tasks (remaining pomodoros `<= 0`, shown as "No estimate") remain at the very end of the list, after every estimated task.
5. R-5: The Top pick / Quick win / Next up selection and their order are unchanged; only the "Other options" list order changes.
6. R-6: The ordering is deterministic and independent of the input `pmTasks` array order. Any remaining ties resolve deterministically (for example by existing `sortOrder`, title, then id).
7. R-7: Existing unit tests that assert the old continuation order are updated to the new expected order.

## Testing

- Add/extend unit tests in the `"continuation list"` describe block of `src/lib/whatsNext.test.ts` covering:
  - Tasks from multiple projects interleaved in input order come out grouped by `Project.sortOrder`.
  - Within one project, statuses come out in the order Backlog, Next, In Progress.
  - Within one project and status, remaining pomodoros come out ascending (including fractional remainders).
  - "No project" tasks sort after every project group.
  - Un-estimated tasks stay last.
  - Shuffling the input `pmTasks` array produces the identical continuation order.
- Run `pnpm test:unit` and confirm the existing `SwitchSheet` tests (which render `result.continuation` in array order) still pass.
- Manually verify in the app: start a timer, open Switch, expand "Other options", and confirm the visible grouping (project colour/name, status chip, "N left" chip) matches the required order.

## Context

### Change Files

#### Continuation ordering

Code Source: `src/lib/whatsNext.ts`

Code Description: `rankWhatsNext` collects `RankedCandidate` entries, sorts the estimated and un-estimated pools with `compareCandidates`, promotes the three top tiers, and builds the continuation list as the remaining estimated candidates followed by the un-estimated ones.

Code Change Description: R-1 to R-7 — order the continuation list by project (`Project.sortOrder`, from the `projects` input map), then `task.status`, then `remainingPomodoros` ascending, keeping un-estimated tasks last. `result.top` promotion is untouched.

Current assembly (lines ~313-318):

```ts
const continuation: RankedCandidate[] = [
    ...estimated.filter((candidate) => !promoted.has(candidate.task.id)),
    ...unestimated,
];

return { top, continuation };
```

Current base comparator (priority, due date, remaining, `sortOrder`, title, id) lives in `compareCandidates` at lines ~226-250 and is also used by `pickQuickWin`, so the continuation-specific ordering should not change the promotion behaviour of `result.top`.

`RankedCandidate` already exposes everything needed:

```ts
export interface RankedCandidate {
    task: PMTask;
    projectId: string | null;
    dueDate: string | null;
    dueKey: string | null;
    remainingPomodoros: number;
    tier: PromotionTier | null;
}
```

`Project` has no status field; only tasks have `status: TaskStatus` (`"Backlog" | "Next" | "In Progress" | "Blocked" | "Done"`). Canonical status order is used by the PM board and list in `src/components/ProjectManager/TasksBoardView.tsx` (line ~9) and `src/components/ProjectManager/TasksListView.tsx` (line ~85).

Files Using: `src/state/TaskCompletionContext.tsx` (calls `rankWhatsNext` at line ~180 and passes the result to `SwitchSheet`), `src/components/SwitchSheet.tsx` (renders `result.continuation` at lines ~203-209).

#### Switch overlay rendering

Code Source: `src/components/SwitchSheet.tsx`

Code Description: The "Other options" section maps `result.continuation` directly, so the array order is the displayed order. Each card already shows project name/colour, the status chip, and the "N left" / "No estimate" chip.

Code Change Description: None expected (R-1 to R-4 rely on ordering only). Confirms the visible fields used to verify the new order.

```tsx
{expanded && <ul className="space-y-2">{result.continuation.map(card)}</ul>}
```

### New Files

None.

### Remove Files

None.

## Notes

- Clarified with the reporter: "project status" means the task's status within its project (projects have no status field), project groups follow the Projects sidebar order (`Project.sortOrder`), the sort uses remaining pomodoros, and un-estimated tasks stay last.
- Candidate eligibility is unchanged: Done, Blocked, waiting, archived, and non-workable-project tasks are still excluded from the continuation list by `isWhatsNextCandidate` in `src/lib/whatsNext.ts`.
- `docs/FEATURES.md` describes the What's next ranking at line ~77 but does not specify the continuation order, so no docs change is required.
