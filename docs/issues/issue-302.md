# Title: Add a pure calculation that fits today's work around meetings and Schedule items

## Issue Summary

The Timer page's **Projected finish** ignores Google Calendar meetings and adds pet **Schedule item** minutes to the end of the work, which can give a wrong time. Add a pure function that fits today's remaining work into the free time of today's **Working hours**. Nothing uses it yet; issue-154 connects it to the card.

**Issues Required**: None

**Feature**: F-017 · **Executor**: gpt-6.3-astra · **Covers**: AC-2, AC-3, AC-4, AC-5, AC-7, AC-8, AC-10, AC-11 (calculation only for each)

## Requirements to Complete the Issue

**Setup**

1. R-1: Add `projectFinish(input)` in `src/lib/projectedFinish.ts` with the signature in Context. It is pure: no clock reads, no storage, no React.
2. R-2: Today's window is `resolveWorkingWindow(now, startOfDay, endOfDay, DEFAULT_WORKING_HOURS)`. If `now` is at or after its end, return `dayEnded: true`, `finish: null`, zero minutes, and every due Work period as leftover.
3. R-3: Unavailable time is the union of `busyIntervals` and `scheduleItemBlocks`, clipped to the window and merged. Overlaps count once.
4. R-4: Placement starts at the later of `now` and the window start. If `runningBreakMs` is above zero, `[now, now + runningBreakMs)` inside the window is a break that comes before any work.

**Work groups**

5. R-5: Each work entry's hours are the overlap of today's window and its Project's workable hours (`normalizeProjectSchedule`). An entry with no Project uses the whole window, on every day of the week. An entry whose Project is not workable today has no hours.
6. R-6: Entries with the same `due` flag and the same hours form one group. Its remaining Work periods are added together and split into whole units of `workMinutes`, with any fraction as the last unit. Ignore entries whose remaining amount is not finite or is at or below `EPSILON`.
7. R-7: Groups rank by due first, then earliest closing time, then earliest opening time, then input order.

**Placement**

8. R-8: Walk forward through free time. At each moment, use the highest-ranked group that has work left, is inside its hours, and can use the current stretch (R-9). If no group can, move to the next moment where that could change: the end of the stretch, the start of the next free stretch, or a group's opening time.
9. R-9: The current stretch ends at the earliest of: the next unavailable time, the group's closing time, and the opening time of a higher-ranked group with work left. If the unit's remaining time fits, place it all. If not, place a piece only when the piece and what it leaves are both at least 10 minutes. Otherwise the group cannot use this stretch.
10. R-10: A partly placed unit stays first in its own group and resumes when that group is next used.

**Breaks**

11. R-11: A break follows each completed unit when any group still has work. Count completed units from `completedInCycle`. The break is long when the count is a multiple of `segmentLength` (at least 1), otherwise short.
12. R-12: A break is cut at the next unavailable time and is not made up later. Drop it if that leaves nothing, or if it would pass the end of the window.
13. R-13: Reset the count to zero after a long break is placed, and when the gap between the end of the last work or break and the next work is at least `longBreakMinutes`.

**Result**

14. R-14: `finish` is null when no work was placed. Otherwise it is the window's end when leftover work belongs to a group whose hours run to the window's end, or else the end of the last placed work.
15. R-15: `leftoverDueWorkPeriods` is all due work not placed, as a number of Work periods that can be fractional. It includes due entries with no hours today. Flexible work is never included.
16. R-16: `focusMinutes` is the placed work. `breakMinutes` is the placed breaks that have work after them, including the running break's part of the window that is not unavailable.
17. R-17: `meetingMinutes` is the merged length of `busyIntervals` between the placement start (the later of `now` and the window start) and `finish`. Schedule items never add to it. It is 0 when `finish` is null.

## Testing

New file `src/lib/projectedFinish.test.ts`. Unless stated: 25/5/15-minute settings, `segmentLength` 4, `completedInCycle` 0, a 09:00–21:00 day, no Project, local-time dates.

| Case | Setup | Expected |
| --- | --- | --- |
| No meetings | 10:00, 2 due | finish 10:55, focus 50, breaks 5, meetings 0 |
| Meeting cuts the break | 10:00, 2 due, meeting 10:30–11:30 | finish 11:55, focus 50, breaks 5, meetings 60 |
| Meeting starts as work ends | 10:00, 2 due, meeting 10:25–11:25 | finish 11:50, breaks 0 |
| Meeting before the Project opens | 09:00, 2 due, Project 13:00–17:00, meeting 10:00–11:00 | finish 13:55, meetings 60; without the meeting, finish is still 13:55 |
| Meeting in progress | 10:30, 1 due, meeting 10:00–11:00 | finish 11:25, meetings 30 |
| Meeting after the finish | 10:00, 1 due, meeting 15:00–16:00 | finish 10:25, meetings 0 |
| Overlapping meeting and Schedule item | 10:00, 1 due, meeting 10:00–11:00, item 10:30–11:15 | finish 11:40, meetings 60 |
| Split around a block | 10:00, 1 due, item 10:10–10:20 | finish 10:35 |
| Gap too short | 10:00, 1 due, meetings 10:08–11:00 | finish 11:25 |
| Split would leave under 10 minutes | 10:00, 1 due, meeting 10:20–11:00 | finish 11:25 |
| Due does not fit | 18:00, 10 due | finish 21:00, leftover 5 |
| Only flexible overflows | 18:00, 1 due, 10 flexible | finish 21:00, leftover 0 |
| Soonest close first | 11:00, 4 due with no Project listed first, 2 due in a Project closing 12:00 | leftover 0 |
| Project closes early | 11:00, 5 due in a Project closing 12:00 | finish 11:55, leftover 3 |
| Flexible fills, then due opens | 12:50, 1 flexible, 1 due in a Project 13:00–14:00 | due ends 13:25, flexible resumes after its break, finish 13:45 |
| Project not workable today | Saturday 10:00, 2 due Monday–Friday, 1 flexible with no Project | finish 10:25, leftover 2 |
| Only unworkable due work | Saturday 10:00, 2 due Monday–Friday | finish null, leftover 2 |
| Before Start of day | 07:00, 1 due | finish 09:25 |
| After End of day | 22:00, 2 due | `dayEnded` true, finish null, leftover 2 |
| Midnight End of day | `endOfDay` "00:00", 23:00, 1 due | finish 23:25, not ended |
| Long break | 10:00, `completedInCycle` 3, 2 due | finish 11:05, breaks 15 |
| Running break | 10:00, `runningBreakMs` 3 minutes, 1 due | finish 10:28, breaks 3 |
| Invalid Working hours | start "18:00", end "09:00", 10:00, 1 due | uses 09:00–17:00, finish 10:25 |

Also test that unsorted `busyIntervals` give the same result as sorted ones, and that inputs are not mutated.

Run `pnpm install`, `pnpm run build`, `pnpm vitest run src/lib/projectedFinish.test.ts`.

## Context

### New Files

#### `src/lib/projectedFinish.ts` (R-1 to R-17)

```ts
import type { BusyIntervalInput } from "./engine/busyIntervals";
import type { ProjectSchedule } from "./projectSchedule";

/** A split Work period never leaves a piece shorter than this; the Week calendar uses the same limit. */
export const MIN_PIECE_MINUTES = 10;

export interface ProjectedFinishWork {
    /** Work periods left; can be fractional. */
    remainingWorkPeriods: number;
    /** True for due today and overdue; false for flexible (no due date). */
    due: boolean;
    /** The Project's schedule, or null when the Task has no Project. */
    projectSchedule: Partial<ProjectSchedule> | null;
}

export interface ProjectedFinishInput {
    now: Date;
    work: readonly ProjectedFinishWork[];
    settings: {
        workMinutes: number;
        shortBreakMinutes: number;
        longBreakMinutes: number;
        segmentLength: number;
        startOfDay: string;
        endOfDay: string;
    };
    busyIntervals: readonly BusyIntervalInput[];
    scheduleItemBlocks: readonly { start: Date; end: Date }[];
    /** Work periods already completed toward the next Long break. */
    completedInCycle: number;
    /** Time left on a running or paused break, otherwise 0. */
    runningBreakMs: number;
}

export interface ProjectedFinish {
    dayEnd: Date;
    dayEnded: boolean;
    finish: Date | null;
    focusMinutes: number;
    breakMinutes: number;
    meetingMinutes: number;
    leftoverDueWorkPeriods: number;
}

export function projectFinish(input: ProjectedFinishInput): ProjectedFinish
```

#### `src/lib/projectedFinish.test.ts`

The cases in Testing.

### Remove Files

None.

### Change Files

None. Reuse these existing functions:

| Function | File | Use |
| --- | --- | --- |
| `resolveWorkingWindow`, `DEFAULT_WORKING_HOURS` | `src/lib/workingHours.ts` | R-2 |
| `mergeBusyIntervals` | `src/lib/engine/busyIntervals.ts` | R-3, R-17 |
| `normalizeProjectSchedule`, `isProjectWorkableOnDate` | `src/lib/projectSchedule.ts` | R-5 |
| `EPSILON` | `src/lib/timer.ts` | R-6 |

`placeBreak`, `completedBefore`, and `findPieces` in `src/lib/engine/weekPlan.ts` show the break and minimum-piece rules this follows. Do not import from or change that file: it places Tasks across 14 weeks in **Week order**, which this does not need.

## Notes

- Set wall-clock times with `Date.setHours`, not by adding minutes to midnight, so daylight-saving days stay right.
- Placement must always move forward. Every step either places time or moves to a later moment, so the loop ends at the window's end.
