# Title: Week agenda model: turn the week plan into per-day agenda entries

## Issue Summary

The **Week calendar** shows each day as an agenda list rather than a time grid. Add a pure function that takes the plan from `useWeekPlan` (#271) and builds, for each of the seven days, an ordered list of agenda entries. It merges back-to-back Work periods of one Task into a single **Work block** entry, keeps meaningful breaks, adds "Free" rows for gaps of 30 minutes or more, groups overlaps, and places the now line. Rendering is #273.

**Issues Required**: #271

**Feature**: F-010 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-4, AC-5, AC-6 (merge flags), AC-7, AC-8, AC-9, AC-10, AC-11

## Requirements to Complete the Issue

1. R-1: `buildWeekAgenda(input)` is pure (no clock reads, no changes to its input). For each date key in the viewed week it returns `{ dateKey, allDayEvents, items, nowIndex }`.
2. R-2: **Merging Work blocks**: consecutive `PlannedBlock`s for the same `taskId` merge into one `work` entry, along with the `break` blocks between them. A run ends at a different Task's block, an anchor, or any gap that isn't one of the Task's own breaks.
   - The entry carries `taskId`, `start`, `end`, and `workPeriods`: the sum of work-piece minutes ÷ `workMinutes`, rounded to one decimal place.
   - It's `late` if any piece is late, and `pinned` if any piece is pinned.
   - It's `running` if `activeWork` (the running Work period) falls inside it.
3. R-3: **Breaks**: a `break` block not absorbed by a merge becomes a `break` entry.
4. R-4: **Anchors**:
   - timed events (all-day events and events with a `taskId` excluded) become `event` entries
   - Schedule item blocks become `schedule` entries
   - duration-less Schedule items (markers) become `tick` entries with only a start
   - all-day events go to `allDayEvents`
5. R-5: **Free time**: within that day's Working hours (`startOfDay`–`endOfDay`), any uncovered gap of 30 minutes or more becomes a `free` entry with `minutes`. That includes gaps before the first entry and after the last. For today, gaps are measured from now. Past days and past parts of today get no free entries.
6. R-6: **Overlaps**: entries whose times overlap form a group. `items` holds single entries and `{ kind: "overlap", layout: "side-by-side" | "stacked", entries }` groups. Two entries are side by side, three or more are stacked. Ticks overlap anything at their start minute.
7. R-7: **Now**: for today, `nowIndex` is the position in `items` where the now line goes: after the last item that started at or before now. Each item also gets `past: true` when it ended at or before now. Other days have `nowIndex: null`, and past days have every item `past`.
8. R-8: Items are sorted by start, then by kind (event, schedule, tick, work, break, free), then by id, so the output is stable.

## Testing

New `src/lib/weekAgenda.test.ts`:
- three Work periods of one Task with short breaks make one `work` entry (3.0 WP), and no break entries
- the same Task interrupted by a meeting makes two entries
- a 20-min piece plus a 5-min piece of one Work period, around a meeting, makes two entries (0.8 and 0.2 WP)
- a break before a different Task stays a `break` entry
- 45 free minutes give `free` (45), and 25 free minutes give nothing
- free time before the first entry and after the last
- 2 overlapping meetings are side by side, and 3 are stacked
- a tick at 12:00 overlapping a meeting 11:30–12:30 is grouped
- late, pinned and running flags pass through the merge
- `nowIndex` and `past` for today, every item `past` for an earlier day, and none for a later day
- all-day events and events with a `taskId` are handled as specified
- the output is stable for the same input

Also run `pnpm install`, `pnpm run build`, and the new test file.

## Context

### New Files

#### `src/lib/weekAgenda.ts`

```ts
export type AgendaEntry =
    | { kind: "work"; id: string; taskId: string; start: Date; end: Date; workPeriods: number; late: boolean; pinned: boolean; running: boolean; past: boolean }
    | { kind: "break"; id: string; start: Date; end: Date; past: boolean }
    | { kind: "event"; id: string; title: string; start: Date; end: Date; past: boolean }
    | { kind: "schedule"; id: string; label: string; activityType: PetActivityType; start: Date; end: Date; past: boolean }
    | { kind: "tick"; id: string; label: string; activityType: PetActivityType; start: Date; past: boolean }
    | { kind: "free"; id: string; start: Date; end: Date; minutes: number; past: false };

export type AgendaItem = AgendaEntry | { kind: "overlap"; id: string; layout: "side-by-side" | "stacked"; entries: AgendaEntry[]; past: boolean };

export interface AgendaDay { dateKey: string; allDayEvents: GoogleCalendarEvent[]; items: AgendaItem[]; nowIndex: number | null }

export interface BuildWeekAgendaInput {
    weekStartKey: string;
    now: Date;
    plan: WeekPlan;                         // #269/#270
    events: readonly GoogleCalendarEvent[]; // viewed week, from #271
    scheduleItemBlocks: readonly ScheduleItemBlock[]; // #264, with duration
    scheduleItemMarkers: readonly { itemId: string; label: string; activityType: PetActivityType; start: Date }[];
    activeWork?: { taskId: string; start: Date; end: Date };
    workMinutes: number;
    startOfDay: string; endOfDay: string;   // Working hours
}

export function buildWeekAgenda(input: BuildWeekAgendaInput): AgendaDay[];
```

If #271's `WeekPlanView` doesn't expose Schedule item markers (items without a duration) or `activeWork`, add them there as part of this issue. Get markers from the Pet day schedule entries for items with no `durationMinutes` (#264 only emits blocks for items with a duration).

## Notes

- The prototype on the local branch `prototype/week-calendar-grid` (`src/components/weekOverview/prototype/VariantBAgenda.tsx`) is a **visual reference only**. Don't copy its code; this model replaces its in-component grouping logic with a tested pure function.
