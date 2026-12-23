# Title: Show a Projected finish that respects meetings and End of day

## Issue Summary

Google Calendar meetings do not count in the Timer page's **Projected finish**, so it is optimistic and the day slips. It also shows tomorrow's date when today's work does not fit. Connect the calculation from issue-302 to the card, so that it works around meetings and pet **Schedule items**, stops at **End of day**, and warns when due work may not get finished.

**Issues Required**: #301, #302

**Feature**: F-017 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1 (day pill), AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, AC-12, AC-13, AC-14, AC-15, AC-17

## Requirements to Complete the Issue

**Inputs**

1. R-1: The card gets its times from `projectFinish`. `src/lib/projection.ts` and its test are deleted.
2. R-2: The work passed in is every eligible Task that is due today, overdue, or has no due date, except Tasks whose **Status** is **Blocked**. Include Tasks whose Project is not workable today; `projectFinish` handles them. **Waiting** Tasks and Tasks with an unfinished **Prerequisite** are included.
3. R-3: Blocked Tasks are also left out of the card's chips, its "in scope" count, and its "future-due" message. The **Today** card and **What's next** do not change.
4. R-4: Meetings come from the shared calendar source for today's **Working hours**, even before **Start of day**. Do not add a timer or a new refresh trigger.
5. R-5: Schedule item blocks are projected for today only, using the same **Busy time** as R-4.

**What the card shows**

6. R-6: The first matching row wins. Times use the card's existing time format.

| Situation | Main line | Warning | Breakdown |
| --- | --- | --- | --- |
| No due or flexible work in scope, and no leftover due work | The existing "all caught up" or "No work due today…" message | No | No |
| `dayEnded` | `Your day ended at 9:00 PM` | If due work is left | No |
| `finish` is null, due work is left | None; the warning is the message | Yes | No |
| `finish` is null, no due work is left | `No more work fits today.` | No | No |
| Otherwise | `Finish by` with the time | If due work is left over | Yes |

7. R-7: The warning is amber and reads "About N work periods due today may not get finished.", or "About 1 work period due today may not get finished." N is rounded up. It replaces "May spill into tomorrow—consider reprioritizing."
8. R-8: The breakdown reads Focus, Breaks, Meetings, with Meetings hidden at zero. The total is the sum of all three. The bar still shows Focus as a share of the total.
9. R-9: The day pill beside the time is gone.
10. R-10: The Info text reads: "Fits work around Google Calendar meetings and pet Schedule items, inside your Working hours and each Project's hours. Includes overdue, due today, and no due date. Unfinished tasks at or over estimate count as 1p remaining. Excludes future-due, Blocked, Done, archived, and no-estimate."

**Calendar problems**

11. R-11: With no calendar connected, ignore any cached meetings and show no note.
12. R-12: If a read fails and there is saved Busy time for today, use it and show no note.
13. R-13: Show the muted line "Meetings not included" with the breakdown when a calendar is connected and there is nothing to use: the read has no data and has an error, or every source failed and there are no intervals. Show nothing while the first read is still loading.

## Testing

In `src/components/TimerPanel.test.tsx`, pin the clock with `vi.useFakeTimers({ toFake: ["Date"] })`. The test settings end the day at 22:00, so any existing test that expects a finish time, chips, or breakdown from the real clock would fail late in the evening. Pin those too.

For meetings, wrap `TimerPanel` in `CalendarRangesContext.Provider` with `createRangeStore({ dataAccess })`, where `dataAccess.fetchBusyIntervals` is a stub.

- Meeting: at 10:00 with 2 Work periods due and a 10:30–11:30 meeting, shows 11:55 AM, "Focus 50m", "Breaks 5m", "Meetings 1h", and "1h 55m total".
- No meetings: no "Meetings" text.
- Too much due work: at 18:00 with 12 due, shows 10:00 PM and the plural warning. Also cover the singular.
- Too much flexible work only: shows 10:00 PM and no warning.
- After End of day: at 22:30 with 1 due, shows "Your day ended at 10:00 PM" and the warning. With nothing left, shows "all caught up".
- Saturday with only a due weekday-Project Task: shows the warning, not "all caught up". This changes the existing "shows the daily empty state with future task = $futureTask" test, whose weekday Task is due that Saturday; give that Task no due date to keep testing the empty messages.
- Only flexible work, in a Project that has closed: "No more work fits today." and no warning.
- A Blocked due Task is not counted. A Waiting due Task is.
- Calendar: not connected (`GoogleCalendarIntegrationError` with code `GOOGLE_CALENDAR_NOT_CONFIGURED`) shows no note; a failed first read shows "Meetings not included"; a failed read after a good one keeps the meetings and shows no note; a pending first read shows no note.
- Before Start of day: with `start_of_day` "09:00" at 07:00, `fetchBusyIntervals` is asked for today's 09:00–22:00.
- The existing pet Schedule item tests still give 10:35 and 10:25.

Run `pnpm install`, `pnpm run build`, `pnpm run test:unit`.

## Context

### New Files

None.

### Remove Files

- `src/lib/projection.ts` and `src/lib/projection.test.ts` (R-1). Only `TimerPanel.tsx` imports the module.

### Change Files

#### Calendar read (R-4, R-11, R-12, R-13)

Code Source: `src/components/TimerPanel.tsx`, `const calendar = useCalendarBusy()`
Code Description: Reads a snapshot for the pet schedule day, which is still yesterday's before Start of day.
Code Change Description: Replace it with a range read for today's window. This also starts one background read when today is missing or stale. Memoize it on the source and the window only. Adding a clock value to the dependencies would turn it into a timed refresh, which R-4 rules out.
Reference: `busyReads` and `calendarStatusOf` in `src/components/weekOverview/useWeekPlan.ts`

```ts
const ranges = useCalendarRanges(); // from ../state/CalendarBusyContext
const window = resolveWorkingWindow(new Date(), startOfDay, endOfDay, DEFAULT_WORKING_HOURS);
const busyRead = useMemo(
    () => ranges.getBusy(new Date(window.start), new Date(window.end)),
    [ranges, window.start, window.end],
);
const notConnected = calendarStatusOf([busyRead]).calendarStatus === "not-connected";
const busyIntervals = notConnected ? [] : busyRead.data?.intervals ?? [];
```

Memoize `busyIntervals` too, so the Schedule item memo keeps a stable input. `calendarStatusOf` is exported from `src/components/weekOverview/weekPlanView.ts`. Each entry in `busyRead.data.sources` has an `errorCode`, null when that source worked.

#### Schedule item blocks (R-5)

Code Source: `src/components/TimerPanel.tsx`, `petBlocks`
Code Change Description: Pass the new `busyIntervals`, and set `rangeEnd` to `new Date(window.end)`. Return no blocks when the window has already ended. Keep the minute-based memo.

#### The projection (R-1, R-2, R-3)

Code Source: `src/components/TimerPanel.tsx`, `finishProjection`
Code Change Description: Replace the duration loop and the calls into `projection.ts` with one `projectFinish` call:

| Input | Value |
| --- | --- |
| `work` | Entries from `collectEligibleProjectionTasks` with `task.status !== "Blocked"` and `classifyDueScope(dueDate, now)` of `"due"` or `"unscheduled"` |
| `work[].due` | Scope is `"due"` |
| `work[].projectSchedule` | `projectId ? pmState.projects[projectId] : null` |
| `completedInCycle` | `state.current_cycle_pomodoros` |
| `runningBreakMs` | `ms` when the timer is a break, otherwise 0 |

`collectEligibleProjectionTasks` already takes the running Work period's elapsed time off the Task, so nothing else is needed for a running timer. Do not filter Blocked inside that function: `today.ts` and `whatsNext.ts` share it. Pass the same filtered entries to `buildProjectionBacklog` for the chips.

Remove `dailyTimer`, `activeProject`, `dayLabel`, and `extendsPastWindow`, and any variable left unused.

#### The backlog type

Code Source: `src/lib/timer.ts`, `ProjectionBacklog`
Code Change Description: Remove `remainingByProject`, which nothing reads any more, and update `src/lib/timer.test.ts`.

#### The card (R-6 to R-10, R-13)

Code Source: `src/components/TimerPanel.tsx`, `ProjectionCard`
Code Change Description: Render the states in R-6. For the warning count, use `formatWorkPeriodCount(leftoverDueWorkPeriods - EPSILON)` so that floating-point noise does not round 2 up to 3, and show it only when the leftover is above `EPSILON`. Use the lucide `CalendarDays` icon for Meetings, sized like the Focus and Breaks icons. Let the breakdown row wrap at the card's width.

#### Docs

- `docs/architecture.md`: add a short "Projected finish" section with the lasting rules: it is worked out live and never stored; Busy time and Schedule items are unavailable time, not added minutes; it never passes End of day; due work goes first, by soonest closing hours.
- `docs/FEATURES.md`: add an entry for the new behaviour.

## Notes

- This issue began as a placeholder titled "Include Google Calendar meetings in the today estimate". Its "all events today" is narrowed to **Busy time**: timed events on the selected calendars, without declined events, events marked "Free", or events WorkTime created for a Task.
- `PetTodayTab` and `PetReminderContext` still use `useCalendarBusy`. Leave it in place.
