# Title: Count pet Schedule item time in the Daily and Weekly projected finish

## Issue Summary

The Timer page's **Daily projected finish** and **Weekly projected finish** ignore pet care, so they understate how long the day takes (#171). Use the Schedule item projection from #264 to push each finish later by the Schedule item time that falls between now and the finish. Closes #171.

**Issues Required**: #263, #264

**Feature**: F-008 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-7, AC-8

## Requirements to Complete the Issue

1. R-1: For each projection (daily and weekly), compute the work-only finish as today. Then:
   - take Schedule item blocks from `projectScheduleItemBlocks` (#264), from `projectionStart` up to the current finish
   - for each block starting before the finish, in start order, push the finish later by the block's length that doesn't overlap a block already counted
   - repeat with the new finish until no new block starts before it
   - stop after a hard cap (e.g. 14 days past `projectionStart`) so it can't loop forever
2. R-2: Blocks starting at or after the finish don't count. Overlapping blocks count their overlap once.
3. R-3: With no Schedule item durations (or no pet), both finish values and labels are exactly as before.
4. R-4: The day label and "extends past window" flags are worked out from the adjusted finish.
5. R-5: The info/rules text is not changed.
6. R-6: Close #171 when this merges.

## Testing

- Put the adjustment in a pure helper `extendFinishForBlocks(start, finish, blocks)` (new, in `src/lib/projection.ts`) with unit tests in `src/lib/projection.test.ts` (create if missing). Cover:
  - no blocks (finish unchanged)
  - one block before the finish (pushed by its length)
  - a block after the finish (ignored)
  - two overlapping blocks (overlap counted once)
  - a push that pulls in a further block (repeated)
  - the cap
- `src/components/TimerPanel` tests: with a mocked pet context holding one 10-min fixed-time item due before the finish, the daily finish label moves 10 minutes later. With no durations, labels are unchanged.
- Run `pnpm install`, `pnpm run build`, and the touched test files.

## Context

### New Files

None. Add `extendFinishForBlocks` to `src/lib/projection.ts`:

```ts
export function extendFinishForBlocks(start: Date, finish: Date, blocks: readonly { start: Date; end: Date }[]): Date;
```

(The caller supplies blocks for a generous range. The helper filters them to `[start, finish)` as the finish grows.)

### Change Files

#### Projected finish (R-1 to R-4)

Code Source: `src/components/TimerPanel.tsx:547` `finishProjections` (`useMemo`), inner `createProjection(backlog, windowEndKey, activeTimer)`
Code Description: Builds the work-only `finishDate` from `combinedProjectFinish` (`src/lib/projection.ts:118`) and `addProjectedDuration`. It then derives `finishDayKey`, `extendsPastWindow` and the labels.
Code Change Description: After `finishDate` is final, set `finishDate = extendFinishForBlocks(projectionStart, finishDate, blocks)` before the day key and labels are worked out. Get `blocks` once per memo from `projectScheduleItemBlocks` with pet data from `usePets()` / `usePetActivity()`, busy intervals from `useCalendarBusy().snapshot.intervals`, and `start_of_day`/`end_of_day` from settings, matching `src/components/pets/PetTodayTab.tsx:70`. Add these to the memo dependencies.

```ts
let finishDate = combinedProjectFinish(projectionStart, assignedWorkloads);
// ... unassigned handling ...
const finishDayKey = toLocalDateKey(finishDate);
const extendsPastWindow = finishDayKey > windowEndKey;
```

## Notes

- The finish estimates still ignore calendar Busy time. That's a known gap and out of scope.
- `TimerPanel` re-renders often. Keep the projection inside the existing memo, and don't add a per-second recompute.
