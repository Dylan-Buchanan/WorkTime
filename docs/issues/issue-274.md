# Title: Week overview navigation, Unplaced tray and calendar status messages

## Issue Summary

Let the user step forward through future weeks of the plan on the **Week overview**, show Tasks that can't be placed in an Unplaced tray, and tell the user when calendar data is stale, missing, or not connected. All the data comes from `useWeekPlan` (#271).

**Issues Required**: #271

**Feature**: F-010 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-15, AC-16, AC-17

## Requirements to Complete the Issue

1. R-1: **Week navigation**: the header shows "‹ Week of <Mon, Dec 7> ›". The page keeps a `viewedWeekStartKey` state that starts on the current week's Monday and is never in the URL.
   - ‹ moves back one week and is disabled on the current week.
   - › moves forward one week and is disabled when the viewed week is `plan.horizonWeekStartKey`.
   - A "This week" button appears whenever the viewed week isn't the current week.
2. R-2: The viewed week drives `useWeekPlan(viewedWeekStartKey)`, so the summary cards, the week progress bar (current week only, per #271) and the Week calendar follow it.
3. R-3: **Unplaced tray**: a collapsible panel below the Week calendar, titled "Unplaced (N)", lists `plan.unplaced`. Each row shows the Project colour dot, the Task title (greyed) and the reason: "Blocked", "Waiting", or "Waiting on prerequisite". Clicking a row selects the Task in Project Manager and goes to `/projects`. The same rows show on every week.
4. R-4: **Hiding the tray**: it's hidden when `unplaced` is empty and `cutOff` is empty. When `cutOff` is not empty, the tray shows the note "Plan continues beyond <date of the 13-week limit>", even with no unplaced Tasks.
5. R-5: **Calendar status**, from `calendarStatus` / `refreshedAt`:
   - `stale`: a muted line under the week navigation, "Calendar as of Tue 10:32" (weekday + time from `refreshedAt`).
   - `missing`: an amber banner above the cards, "Calendar events unavailable — plan may overlap meetings".
   - `not-connected`: a quiet muted hint, "Connect Google Calendar in Integrations to plan around meetings".
   - `fresh`: nothing.
6. R-6: The header's subtitle no longer says "remaining pomodoros". It shows the week's date range.

## Testing

`WeekOverviewPage.test.tsx`, with injected `useWeekPlan` data:
- ‹ is disabled on the current week, and › is disabled on the horizon week
- › moves the week and the cards update
- "This week" appears off the current week and returns to it
- the tray lists the three reasons and its rows click through to `/projects`
- the tray is hidden when there's nothing to show, and shows only the cut-off note when `cutOff` is set
- each of the four calendar statuses renders its message (or none)

Run `pnpm install`, `pnpm run build`, and the touched tests.

## Context

### Change Files

#### Page (R-1 to R-6)

Code Source: `src/components/WeekOverviewPage.tsx` (as reshaped by #271)
Code Description: After #271, the page renders the header, the summary cards and the week progress bar from `useWeekPlan(viewedWeekStartKey)`, taking `viewedWeekStartKey` as a prop that defaults to the current week.
Code Change Description: Hold `viewedWeekStartKey` in state. Add `WeekNav`, `UnplacedTray` and `CalendarStatusNotice` as small components in `src/components/weekOverview/`.

#### Opening a Task (R-3)

`setSelectedTask` in `src/state/ProjectManagerContext.tsx:737`, plus `useNavigate`. #273 does the same, so share one small `useOpenTaskInProjects()` hook between them, whichever issue lands first.

## Notes

- This can be built in parallel with #272 and #273. It only touches the page shell around the Week calendar.
- The prototype shell `WeekCalendarGridPrototype.tsx` on the local branch `prototype/week-calendar-grid` is a **visual reference only**. Don't copy its code.
