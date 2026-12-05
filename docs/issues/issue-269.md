# Title: Week placement engine: place Work blocks around anchors

## Issue Summary

Build the pure engine that turns the ordered Task queue into **Work blocks** placed in real time slots. It works around fixed anchors (calendar events and pet **Schedule item** blocks), inside each **Project**'s workable hours, with the break rhythm, splitting, and a 13-week limit. This issue covers placement mechanics only. #270 adds Prerequisites, pins, the running Work period, late markers and the Unplaced tray.

**Issues Required**: #261, #264

**Feature**: F-009 · **Executor**: sonnet-5.5 (trickiest placement logic in the Segment; needs careful handling of time arithmetic, splitting and the break rhythm) · **Covers**: AC-7, AC-8, AC-9, AC-10, AC-11, AC-12, AC-13 (start from now), AC-18

## Requirements to Complete the Issue

1. R-1: `buildWeekPlan(input)` is pure. Same input gives the same output, it reads no clock, and it changes nothing.
2. R-2: **Anchors** are the `busyIntervals` (timed events only, already merged) plus `scheduleItemBlocks`. Anchors may overlap each other. Their union is occupied time.
3. R-3: **Order**: Tasks are sorted with `sortTasksForWeek` (#261). Only Tasks that aren't Done or Archived are passed through. Blocked and Waiting Tasks are left out here (#270 puts them in the tray).
4. R-4: **Where a block can go**: a Task's allowed time on a day is Working hours (`startOfDay`–`endOfDay`) ∩ the Project's `workableStart`–`workableEnd`, only on its `workableDays`. Use `normalizeProjectSchedule`. A Task with no Project uses Working hours, Mon–Fri.
5. R-5: **Earliest free time**: in sort order, each Task takes the earliest free time within its allowed windows, from the plan start (R-8). Earlier Tasks' blocks and breaks count as occupied for later ones.
6. R-6: **Remaining work**: `remainingWorkPeriods(task)` (#261) Work periods of `workMinutes` each, so an unfinished Task always needs at least 1.
7. R-7: **Breaks**:
   - **Rhythm**: after each Work period comes a short break, or a long break after every `segmentLength`-th Work period.
   - **Carries on**: the rhythm continues across Tasks while work is back-to-back.
   - **Restarts**: at each day's start, and after any free gap or anchor at least `longBreakMinutes` long.
   - **Taken time**: a break occupies time like work.
   - **Anchor as break**: a break that would start exactly at an anchor's start (or inside one) is dropped. The anchor serves as the break.
   - **End of day**: a break cut off by the end of the Task's allowed window is dropped.
8. R-8: **Splitting**: a Work period may split across occupied time or the end of an allowed window. Each piece must be ≥ 10 minutes, so a smaller free gap is skipped. The break comes only after the Work period's full `workMinutes` are placed. Plan start is `now` rounded up to the next 5-minute boundary.
9. R-9: **Limit**: placement stops at the end of the 13th week after the current week (Monday start). Any Task left over is reported in `cutOff` with how many Work periods remain unplaced.
10. R-10: **Output**: a list of blocks `{ taskId, start, end, kind: "work" | "break", workPeriodIndex }`, grouped by local date key, plus `horizonWeekStartKey` (the Monday of the week holding the last work block) and `cutOff`. A Work period split into pieces produces one work block per piece, all with the same `workPeriodIndex`.

## Testing

New `src/lib/engine/weekPlan.test.ts`, with fixed dates and settings (25/5/15, segment 4):
- one Task with 3 Work periods on an empty day gives work/short/work/short/work, then nothing
- 5 Work periods give a long break after the 4th
- a meeting 14:00–14:30 with the plan starting at 13:52 rounds to 13:55. The 5-minute gap is skipped and work starts at 14:30.
- a 20-minute gap before a meeting holds a 20-minute piece, and the remaining 5 minutes come after the meeting, then the break
- a Work period ending exactly at a meeting start gets no break
- a Project with 13:00–17:00 hours: its top-ranked Task starts at 13:00, while a lower-ranked 09:00–17:00 Task fills the morning
- Working hours 09:00–17:00 and Project hours 08:00–12:00 leave a 09:00–12:00 window
- a Task with no Project isn't placed on Saturday
- the rhythm restarts the next morning and after a 15-minute meeting
- `scheduleItemBlocks` are occupied time
- a queue bigger than 13 weeks fills `cutOff`
- the same input twice gives the same output

Also run `pnpm install`, `pnpm run build`, and the new test file.

## Context

### New Files

#### `src/lib/engine/weekPlan.ts`, exported from `src/lib/engine/index.ts`

```ts
export interface WeekPlanSettings {
    workMinutes: number; shortBreakMinutes: number; longBreakMinutes: number; segmentLength: number;
    startOfDay: string; endOfDay: string; // Working hours, "HH:mm"
}
export interface WeekPlanInput {
    now: Date;
    tasks: readonly PMTask[];
    projects: Readonly<Record<string, Project>>;
    settings: WeekPlanSettings;
    busyIntervals: readonly { start: string | Date; end: string | Date }[];
    scheduleItemBlocks: readonly { start: Date; end: Date }[];
}
export interface PlannedBlock { taskId: string; start: Date; end: Date; kind: "work" | "break"; workPeriodIndex: number }
export interface WeekPlan {
    blocksByDay: Record<string, PlannedBlock[]>; // local date key -> blocks sorted by start
    horizonWeekStartKey: string;
    cutOff: { taskId: string; remainingWorkPeriods: number }[];
}
export function buildWeekPlan(input: WeekPlanInput): WeekPlan;
```

Keep the internals in small pure helpers (allowed windows per Task and day, free-gap finder, break rhythm state) so #270 can extend them.

### Existing helpers to reuse

- `src/lib/taskOrder.ts` (#261): `sortTasksForWeek`, `remainingWorkPeriods`.
- `src/lib/projectSchedule.ts`: `normalizeProjectSchedule`, `isWallClockTime`.
- `src/lib/engine/busyIntervals.ts`: `mergeBusyIntervals(intervals, start, end)`.
- `src/lib/timer.ts`: `toLocalDateKey`, `getLocalWeekWindow` (Monday start).
- `src/lib/projection.ts` handles end-of-day cutoffs and daylight-saving-safe calendar setters (`setHours`). Follow the same approach for local day boundaries.

## Notes

- Don't change `src/lib/engine/weekOverview.ts` here. #271 replaces it.
- Times are local wall-clock. Use calendar setters, not millisecond arithmetic across midnight, so daylight-saving days work.
