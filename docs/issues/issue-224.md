# Title: Rank What's next by Project priority, Status, and Manual order

## Issue Summary

The Switch sheet's **Top pick** ranks by Task priority, due date, then fewest **Work periods** remaining, so it often offers a short Task from the bottom of a column over the one the user put at the top. Rank **What's next** by the board instead, and put Tasks that can be worked on now first.

**Issues Required**: #303

**Feature**: F-018 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1 (What's next), AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, AC-12, AC-13, AC-14, AC-15

## Requirements to Complete the Issue

**The order.** Compare two candidates by these steps; the first difference decides.

1. R-1: Workable now goes first. A candidate is workable now when it has no Project, or when `reference` is at or after its Project's opening time and at least 10 minutes before its closing time.
2. R-2: Project group: Projects with a **Project priority**, then Projects without one, then no Project. An Archived Project counts as having no priority. A `projectId` that matches no Project counts as no Project.
3. R-3: Between Projects: lower Project priority, then less total work remaining from `projectRemainingWorkPeriods(pmTasks)`, then lower Project id. Pass it every Task, not only the candidates, so the totals match the Week order.
4. R-4: Status: In Progress, Next, Backlog.
5. R-5: `compareManualOrder`, only when both candidates are in the same Project. Tasks with no Project skip this step.
6. R-6: Due date ascending with none last, then Task priority, then `remainingPomodoros` ascending, then title, then id. These only decide between Tasks with no Project.

**The slots.** Only candidates with an **Estimate** (`remainingPomodoros > 0`) can fill them, as now.

7. R-7: Top pick is the first candidate in the order.
8. R-8: Quick win: from the candidates left, take the first one's `projectId`, then the smallest `remainingPomodoros` among candidates with that same `projectId`. All candidates with a null `projectId` form one group. Ties use the order.
9. R-9: Next up is the first candidate left that is High priority or whose due scope is `"due"` or `"thisWeek"`. The filter does not change.

**Unchanged.**

10. R-10: Other options (`continuation`) keeps `compareContinuation`, including its Backlog-first Status order and un-estimated Tasks last.
11. R-11: `isWhatsNextCandidate`, `classifyWhatsNextAvailability`, `SwitchSheet`, and `TaskCompletionContext` do not change. Closed hours only affect order, so a Task outside its Project's hours can still be selected.
12. R-12: `rankWhatsNext` keeps its signature, stays pure, and does not depend on input array order.

## Testing

In `src/lib/whatsNext.test.ts`. `REFERENCE` is Wednesday 9:30 AM and the default Project is open 09:00–17:00. Unless stated, Tasks share one Project, Status, priority, and have no due date.

| Case | Setup | Expected |
| --- | --- | --- |
| Manual order beats length | position 0 with 3 left, position 1 with 1 left | Top pick is position 0, Quick win is position 1 |
| Manual order beats deadline and priority | position 0 Low undated, position 1 High due today | Top pick is position 0 |
| Tied position | same position, different `createdAt` | the older Task |
| Status beats length | Backlog with 1 left, Next with 5 left | Next |
| In Progress beats Next | one of each | In Progress |
| Project priority beats Status | priority 0 Backlog, priority 5 In Progress | the priority 0 Task |
| Zero and blank | priorities 0, 3, and blank | 0, then 3, then blank |
| Projects tie | same priority, 8 and 3 total periods left | the Project with 3 |
| Projects tie completely | same priority and total | lower Project id |
| No Project goes last | no-Project High due today, blank-priority Project Backlog | the Project Task |
| No-Project order | no-Project Tasks | Status, due date, priority, remaining, title, id; `sortOrder` has no effect |
| Hours closed | 17:30, priority 0 closes 17:00, priority 5 closes 21:00 | the priority 5 Task |
| Not open yet | 08:00, priority 0 opens 09:00, priority 5 opens 07:00 | the priority 5 Task |
| 10-minute limit | closes 17:00, at 16:50 and at 16:51 | workable at 16:50, not at 16:51 |
| Nothing workable now | 23:00, two closed Projects | normal order, sheet not empty |
| No Project against closed | 23:00, no-Project Task and a closed priority 0 Project | the no-Project Task |
| Quick win stays in the first Project | after the Top pick, priority 0 has 8 left, priority 5 has 1 left | the 8-period Task |
| Quick win ignores Status | one Project, after the Top pick: Next with 4, Backlog with 1 | the Backlog Task |
| Quick win moves on | the first Project only had the Top pick | shortest in the next Project |
| Next up | after the first two slots, first in order is Medium undated, second is due Friday | the Task due Friday |
| No Estimate | position 0 has no Estimate | Top pick is position 1; position 0 is in Other options |

Existing tests that encode the old order will fail. Update the "one-per-tier promotion", "base comparator tiebreaks", and "next-up" expectations to the new rules. Where a "continuation list" test only uses its top slots as setup, change that setup (for example with Project priority) so that the same Tasks are promoted, and keep its continuation expectations. The exclusion, availability, and determinism tests must still pass.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/lib/whatsNext.test.ts src/lib/taskOrder.test.ts src/state/TaskCompletionContext.test.tsx src/components/SwitchSheet.test.tsx`.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### The ranking (R-1 to R-9)

Code Source: `src/lib/whatsNext.ts`
Code Change Description: Replace `compareCandidates` with a comparison that takes a context built once per `rankWhatsNext` call. Replace `pickQuickWin` with R-8: the pool is already sorted, so the first smallest candidate wins ties.

```ts
/** A Project closing sooner than this is not workable now; the Week calendar uses the same minimum piece. */
const MIN_WORKABLE_MINUTES = 10;

interface RankingContext {
    projects: Readonly<Record<string, Project>>;
    remainingWorkByProject: ReadonlyMap<string, number>;
    reference: Date;
}

function isWorkableNow(projectId: string | null, context: RankingContext): boolean
function compareCandidates(a: RankedCandidate, b: RankedCandidate, context: RankingContext): number
```

- For the hours, use `normalizeProjectSchedule`, then `resolveWorkingWindow(reference, workableStart, workableEnd, DEFAULT_WORKING_HOURS)` from `src/lib/workingHours.ts`. `isWhatsNextCandidate` has already checked the day.
- Use `RankedCandidate.projectId`, which is already null for a missing Project, not `task.projectId`.
- Compare Projects completely (R-3) before Status. Skipping the Project id step would let Tasks from different Projects be compared by position.
- `compareContinuation` and `compareStableTiebreak` stay as they are. The `unestimated` list no longer needs its first sort.

#### Shared helpers (R-2, R-4)

Code Source: `src/lib/taskOrder.ts`
Code Change Description: Export `projectPriorityOf` and `weekStatusRank` and reuse them. Do not reuse `compareProjectPriority`: it puts Tasks with no Project ahead of Projects without a priority.

#### Docs

- `docs/architecture.md`: add a short "What's next" section with the order, the three slots, and the rule that closed hours lower a Task but never hide it.
- `docs/FEATURES.md`: update the "What's next" entry under "Waiting and task switching".

## Notes

- This issue began as a placeholder that added column order as a tiebreaker for the Top pick only. The scope was widened on purpose; F-018 records why.
- `reference` is fixed when the sheet opens, so the order does not change at closing time while it is open.
