# Title: Week overview: build the plan from live data and show the new summary cards

## Issue Summary

Connect the **Week overview** to the new placement engine. Gather Tasks, Projects, settings, cached calendar busy time and events, pins from pushed Google events, pet **Schedule item** blocks and the running timer, then call `buildWeekPlan`. Replace the old `buildWeekOverview` counts and its Due/Flexible cards with cards built from the plan. Closes #259, because overdue and flexible work no longer piles onto one day.

**Issues Required**: #268, #270

**Feature**: F-009 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-19, AC-20, AC-21 (and wiring for AC-3, AC-4, AC-13, AC-14)

## Requirements to Complete the Issue

1. R-1: A `useWeekPlan(viewedWeekStartKey)` hook gathers the input:
   - Tasks and Projects from `usePM()`, and settings from `useAppState()`
   - busy time from the cached source (#268), requested in 4-week chunks from the current week until the plan's horizon is covered. Request the next chunk whenever `horizonWeekStartKey` passes the covered range, up to 13 weeks.
   - the viewed week's events, via `getEvents(viewedWeekStartKey)`
   - Schedule item blocks from `projectScheduleItemBlocks` (#264) over the same range
   - pins from Google Calendar task links
   - `activeWork` from the timer
   It returns `{ plan, eventsForWeek, calendarStatus, refreshedAt }`.
2. R-2: **Pins**: load all task links with a new `loadTaskLinks()` on `GoogleCalendarDataAccess`. It reads all rows of `google_calendar_task_links` for the owner, like `loadTaskLink` but without the task filter. Map each to `{ taskId, start: scheduled_start, end: scheduled_end }`.
3. R-3: **Running timer**: `activeWork` comes from the `ActiveTimer` when `kind === "Work"`, mapped from its app Task id to the PM Task id the way `TimerPanel.tsx` does for `linkedTask`. A paused timer uses its remaining seconds from now.
4. R-4: **Top cards** for the viewed week:
   - **Planned**: total work-block minutes ÷ `work_minutes`, rounded to one decimal place, labelled "Work periods placed"
   - **Late**: Tasks with a late block in the week
   - **Unplaced**: Tasks in the tray
5. R-5: **Day totals**: for each of the 7 days, compute planned Work periods and "free time left". Free time left is Working-hours time on that day minus anchors and planned blocks (work and break), counted from now for today and as 0 for past days. Expose them as `dayTotals: Record<dateKey, { workPeriods: number; freeMinutes: number }>` on `WeekPlanView`. Remove the existing day-card row: F-010 shows these totals in its agenda column headers.
6. R-6: **Week progress**: the bar shows only when the viewed week is the current week. Remove the Due/Flexible rows, the "Flexible" card and the footnote. No new text says "pomodoros".
7. R-7: **Calendar status**: the page reads `calendarStatus` (`fresh`, `stale` with `refreshedAt`, `missing`, or `not-connected`) and exposes it for the banners in #274. This issue doesn't render the banner.
8. R-8: **Remove the old engine**: delete `src/lib/engine/weekOverview.ts` and its test, and drop its export from `src/lib/engine/index.ts`. Rewrite `WeekOverviewPage.test.tsx` for the new cards.
9. R-9: **Refresh triggers**: the page passes its viewed-week ranges to the cached source so it refreshes on open and every 10 min while visible (#268 R-4).
10. R-10: Close #259 when this merges.
11. R-11: **Docs**: add a "Week overview" section to `docs/architecture.md`: the Week calendar is a live projection (link ADR 0004), anchors are placed first, then Tasks in the shared sort into the overlap of Working hours and Project hours, breaks count as occupied time, Work periods can split (10-minute minimum), and the plan stops at 13 weeks. Point to `src/lib/engine/weekPlan.ts` and `useWeekPlan`.

## Testing

- `WeekOverviewPage.test.tsx`, with injected data (no network):
  - the cards show Planned, Late and Unplaced from a fixture plan
  - `dayTotals` gives Work periods and free minutes per day, and the old day-card row is gone
  - the progress bar is hidden for a future week
  - no "pomodoros" text
- `useWeekPlan` tests:
  - a horizon of 6 weeks requests a second busy chunk, and stops at 13 weeks
  - task links map to pins
  - a running Work timer maps to `activeWork`
- `GoogleCalendarDataAccess` tests: `loadTaskLinks` maps all rows.
- A regression test for #259: many overdue undated Tasks no longer stack on today beyond the day's free time.
- Run `pnpm install`, `pnpm run build`, and the touched tests.

## Context

### New Files

#### `src/components/weekOverview/useWeekPlan.ts` (R-1 to R-3, R-7, R-9)

```ts
export interface WeekPlanView {
    plan: WeekPlan;
    eventsForWeek: GoogleCalendarEvent[]; // with taskId-marked events removed
    calendarStatus: "fresh" | "stale" | "missing" | "not-connected";
    dayTotals: Record<string, { workPeriods: number; freeMinutes: number }>; // local date key -> totals
    refreshedAt: string | null;
}
export function useWeekPlan(viewedWeekStartKey: string): WeekPlanView;
```

### Remove Files

- `src/lib/engine/weekOverview.ts` and `weekOverview.test.ts`, replaced by `weekPlan.ts`.

### Change Files

#### Page (R-4 to R-6, R-8)

Code Source: `src/components/WeekOverviewPage.tsx`
Code Description: `WeekOverviewContent` calls `buildWeekOverview({ tasks, projects, reference })` and renders `SummaryCard`s (Planned, Due, Flexible), a progress bar, 7 day `article`s with Due/Flexible rows, and a footnote. The day `article`s are removed, not restyled.
Code Change Description: Take `viewedWeekStartKey` as a prop (default: the current week; navigation arrives in #274), render from `useWeekPlan`, and keep `SummaryCard` and the day-card styling. Keep a content component that takes plain data for tests.

#### Task links (R-2)

Code Source: `src/lib/data/GoogleCalendarDataAccess.ts:384` `loadTaskLink(taskId, connections?)`

```ts
response = await this.client.from("google_calendar_task_links")
    .select("connection_id, task_id, calendar_id, event_id, scheduled_start, scheduled_end, estimate_pomos, work_minutes, updated_at")
    .eq("owner_id", this.ownerId).eq("task_id", taskId).maybeSingle();
```

## Notes

- Free time left uses Working hours, not Project hours, so it reads as "how much of my day is still open".
