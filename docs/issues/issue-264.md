# Title: Project pet Schedule item occurrences across a date range

## Issue Summary

Add a pure function that lists every occurrence of each active pet **Schedule item** that has a duration, as blocked time ranges over a given span (possibly several days). The Timer page's projected finish (#265) and later the **Week calendar** use it. Today it must agree with the Pet page's own day schedule. Later today and on future days it chains occurrences forward by simple rules.

**Issues Required**: None (reads the optional `durationMinutes` added in #263; it can be built in parallel by adding the optional field to the type here if #263 hasn't merged)

**Feature**: F-008 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-5, AC-6

## Requirements to Complete the Issue

1. R-1: `projectScheduleItemBlocks(input)` returns blocks `{ itemId, activityType, label, start, end }` sorted by start, for occurrences overlapping `[rangeStart, rangeEnd)`. Only active items with a `durationMinutes` produce blocks.
2. R-2: **Today** (the schedule day of `now`): each item's first occurrence comes from `buildPetSchedule({ now, scheduleItems, activityRecords, naps, busyIntervals, startOfDay, endOfDay })`. That means the entry's `start`, after nap and busy shifts. A `fulfilled` entry blocks no time. An unfulfilled entry whose start is before `now` blocks from `now`. A `paused` entry follows what the schedule reports.
3. R-3: **Later today**:
   - an interval item chains further occurrences, each at the previous occurrence's start + `minMinutes`
   - a fixed-time item has no further occurrences today
4. R-4: **Future days** (each schedule day after today, from `resolvePetScheduleDay`), with no nap or busy shifts:
   - a fixed-time item occurs once at its window start (`startMinutes`)
   - an interval item first occurs at day start + `minMinutes`, then every `minMinutes`
5. R-5: Each block runs from its start for `durationMinutes`. An occurrence is dropped if its start is at or after the day end (Working hours end, `endOfDay`). Its block is cut off at day end.
6. R-6: Blocks are not merged or de-overlapped. Callers handle overlaps.
7. R-7: The function is pure. It takes `now` and all data as input, reads no clock, and changes nothing.

## Testing

New `src/lib/pets/projection.test.ts`, using fixed dates:
- a fixed-time item with a duration over 3 days gives one block per day at its window start
- an interval item (min 120) chains from today's schedule entry, and on a future day starts at day start + 120
- a fulfilled occurrence today gives no block, and an overdue one blocks from `now`
- an item with no duration gives nothing, and neither does an inactive item
- a busy-shifted Flexible entry today uses the shifted start
- a chain past `endOfDay` stops, and an occurrence near day end is cut off
- `rangeStart`/`rangeEnd` cut occurrences outside the range

Also run `pnpm install`, `pnpm run build`, and the new test file.

## Context

### New Files

#### `src/lib/pets/projection.ts` (R-1 to R-7), exported from `src/lib/pets/index.ts`

```ts
export interface ScheduleItemBlock {
    itemId: string;
    activityType: PetActivityType;
    label: string;
    start: Date;
    end: Date;
}

export interface ProjectScheduleItemBlocksInput extends BuildPetScheduleInput {
    rangeStart: Date;
    rangeEnd: Date;
}

export function projectScheduleItemBlocks(input: ProjectScheduleItemBlocksInput): ScheduleItemBlock[];
```

### Change Files

#### Existing schedule engine (reuse, don't change)

Code Source: `src/lib/pets/schedule.ts`
Code Description: `buildPetSchedule(input): PetDaySchedule` (line 474) resolves today's entries, including `fulfilled`, `paused`, nap pull-forward and the busy shift (`placeAroundBusyTime`). `resolvePetScheduleDay(now, startOfDay, endOfDay)` (line 34) gives `{ dayStart, dayEnd }`. `resolveIntervalWindow` (line 217) only resolves the *next* interval occurrence, which is why R-3 and R-4 chain.

```ts
export interface BuildPetScheduleInput {
    busyIntervals?: readonly PetBusyInterval[];
    now: Date;
    startOfDay?: string;
    endOfDay?: string;
    scheduleItems: readonly PetScheduleItem[];
    activityRecords: readonly PetActivityRecord[];
    naps: readonly PetNapRecord[];
}
```

## Notes

- Callers pass `app.state.settings.start_of_day` / `end_of_day`, the same as `PetTodayTab.tsx:70`, so the projection uses **Working hours**.
- Future-day occurrences are deliberately not shifted around meetings.
