# Title: Week placement engine: Prerequisites, pins, running Work period, late and Unplaced

## Issue Summary

Extend `buildWeekPlan` (#269) with the Task-level rules. It needs to respect **Prerequisites**, pin Tasks that were pushed to Google Calendar, account for a running **Work period**, mark late Work blocks, and send **Blocked**, **Waiting** and prerequisite-blocked Tasks to an Unplaced tray.

**Issues Required**: #269

**Feature**: F-009 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-13 (running Work period), AC-14, AC-15, AC-16, AC-17

## Requirements to Complete the Issue

1. R-1: **Unplaced tray**: Tasks with `status === "Blocked"` or `waitingOf(task) !== null` get no blocks. They go to `unplaced` with reason `"blocked"` or `"waiting"`.
2. R-2: **Prerequisites** (`task.relatedTo`): a Task may only start after the end of each placed Prerequisite's last work block. Done, Archived, or missing Prerequisites are ignored. If a Prerequisite is itself unplaced, the dependent goes to `unplaced` with reason `"prerequisite"`, and this passes on down the chain. A Task in a Prerequisite loop ignores the Prerequisites in that loop. If the sort order puts a dependent before its Prerequisite, the Prerequisite is placed first, as long as the dependent hasn't been placed yet.
3. R-3: **Running Work period**: input `activeWork?: { taskId: string; start: Date; end: Date }`, with `taskId` as the PM Task id, resolved by the caller. A paused timer gives `start = now` and `end = now + paused remaining`. It becomes an occupied work block for that Task from `max(start, planStart)` to `end`. Planning continues from `end`, the Task's remaining Work periods (minus the running one's fraction, at least 0) are placed first, and its break follows `end`.
4. R-4: **Pins**: input `pins: { taskId: string; start: Date; end: Date }[]` (from pushed Google events). A pin with `end > now` for a Task that isn't Done or Archived becomes fixed work time for that Task. It counts toward the Task's remaining Work periods, using whole and partial Work periods of `workMinutes` and never more than the Task has left; if it's longer, the pin is cut short. It's placed before ordinary placement and is never moved, even when it overlaps an anchor. Pins in the past are ignored.
5. R-5: **Late**: a work block whose `end` is after the end of its Task's due date (local day) gets `late: true`. Output `lateTaskIds` lists Tasks with any late block.
6. R-6: **Output additions**: `unplaced: { taskId, reason: "blocked" | "waiting" | "prerequisite" }[]`, `lateTaskIds: string[]`, and `pinned: true` on pinned blocks. `PlannedBlock` adds `late?: boolean` and `pinned?: boolean`.

## Testing

Extend `src/lib/engine/weekPlan.test.ts`:
- Blocked and Waiting Tasks end up in `unplaced` with no blocks
- B depends on A: B starts after A's last block even when B sorts first
- a Blocked Prerequisite puts its dependent in `unplaced` with reason "prerequisite", and the dependent's dependent too
- a two-Task Prerequisite loop is placed normally
- a running Work period 10:00–10:25 with the plan at 10:10: an occupied block 10:10–10:25, then a break, then that Task continues
- a paused timer with 12 minutes left
- a pin tomorrow 09:00–10:00 for a Task with 3 remaining Work periods: the pin covers about 2, and the rest is placed after it
- a pin overlapping a meeting stays put
- a pin in the past is ignored
- a pin longer than the remaining work is cut short
- a Task due today whose last block lands tomorrow is late

Also run `pnpm install`, `pnpm run build`, and the test file.

## Context

### Change Files

#### Engine (R-1 to R-6)

Code Source: `src/lib/engine/weekPlan.ts` (from #269)
Code Change Description: Add `activeWork?` and `pins?` to `WeekPlanInput`, and `unplaced`, `lateTaskIds` and the block flags to the output. Placement order becomes: pins, then the running Work period, then the sorted queue with Prerequisite gating.

### Existing helpers

- `src/lib/pm/waiting.ts`: `waitingOf(task)`.
- `src/lib/timer.ts`: `parseDueDateKey(task.dueDate)`.
- `PMTask.relatedTo: string[]` holds the Prerequisite Task ids (`src/state/types.ts`).

## Notes

- The caller (#271) maps `ActiveTimer.task_id` (an app Task id) to the PM Task id, the same way `TimerPanel.tsx` builds `linkedTask`.
