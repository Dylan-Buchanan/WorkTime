---
id: F-009
title: Week placement engine
scale: feature
parent: S-002
depends_on: [F-007, F-008]
status: ready
executor: opus-5.5
adrs: [0004]
---

# F-009 Week placement engine

## How It Works

The **Week overview** works out a real plan. It places each unfinished **Task**'s remaining **Work periods** into free time around calendar events and **Schedule items**, in the shared Task order (F-007). The result is a set of **Work blocks** per day plus an Unplaced tray. The summary cards are rebuilt from that plan. The plan is recomputed from current state every time (ADR 0004), so finishing early, running late, or time passing moves the remaining blocks on its own.

Calendar data comes from one cached source that every Google Calendar reader in the app shares. So the plan, the Pet page, the agent and the integration card all see the same events, and they survive a dropped connection. The Google edge function also stops counting events you declined.

The agenda columns themselves are F-010, and the To-do and Done chips are F-011. This Feature delivers the plan and the summary cards.

## User Flows

1. The user opens the Week overview. The top cards read Planned 34 · Late 1 · Unplaced 2.
2. The user finishes a Task early and marks it Done. Back on the Week overview, the next Tasks' blocks have moved earlier and each day's totals have updated.
3. The user's network drops. The Week overview still plans around the cached meetings and shows "Calendar as of Tue 10:32".
4. The user declines a meeting in Google. After the next refresh, that time is free again on the Week overview and in the Start-of-Day plan.

## Acceptance Criteria

**Calendar source**
- AC-1: Busy time and event lists leave out events the signed-in user declined. Events with no attendee list, or without the user among the attendees, are kept.
- AC-2: The event list also leaves out transparent ("free") events, and marks events WorkTime pushed for a Task with that Task's id.
- AC-3: Every Google Calendar read in the app goes through one cached source:
  - **Storage**: Surface-local in `worktime:calendar-cache:v1`, keyed by account, outside sync, Settings and the staging store. Cleared on sign-out and on disconnect.
  - **What's kept**: busy time for the requested ranges, and event titles only for weeks that were viewed. Anything before the current week is dropped on each write.
  - **Refresh**: cached data is returned first, then refreshed in the background when the Week overview opens and every 10 min while it's visible.
- AC-4: When a refresh fails but a cache exists, the Week overview shows "Calendar as of <time>". With no cache for the range, or no calendar connected, the plan treats all time as free. The banner text is owned by F-010.
- AC-5: Each reader keeps its current behaviour:
  - the Pet page and reminders behave as today for the current schedule day
  - the Project Manager agent forces a fresh fetch and keeps its per-account Reconnect handling
  - the Google Calendar integration card shows a clear error when its refresh fails, even if cached events are shown
- AC-6: `docs/architecture.md` lists the cache key in its Local storage table.

**Placement**
- AC-7: Anchors are timed calendar events (all-day events block nothing) and Schedule item blocks with a duration (F-008).
- AC-8: Each Task's blocks fall only where Working hours overlap its Project's workable hours on the Project's workable days. A Task with no Project uses Working hours, Mon–Fri.
- AC-9: Tasks are placed in the F-007 sort order. Each takes the earliest free time its Project allows, so a lower Task may fill time a higher Task can't use.
- AC-10: Breaks count as occupied time:
  - **Rhythm**: a short break after each Work period, and a long break after every `segment_length` Work periods.
  - **Across Tasks**: the rhythm carries on while work is back-to-back.
  - **Restarts**: at the start of each day, and after any gap or anchor at least as long as a long break.
  - **Anchors**: a Work period ending right at an anchor uses the anchor as its break.
- AC-11: A Work period may split across gaps, anchors, days, or the end of workable hours. Each piece is at least 10 minutes, so smaller gaps stay empty. The break follows once the full Work period's minutes are placed.
- AC-12: An unfinished Task always needs at least 1 Work period, even with no Estimate or past its Estimate.
- AC-13: Today's placement starts at now, rounded up to the next 5 minutes. A running or paused Work period takes now through its planned end and is credited to the **Active task**. Planning continues from its end with the Active task's remaining Work periods first.
- AC-14: A Task pushed to Google Calendar at a future (or current) time gets a pinned Work block at that time. The pin uses at most the Task's remaining Work periods, stays put even when it overlaps anchors, and its pushed event isn't shown separately. Pins in the past are ignored.
- AC-15: A Task is placed after its **Prerequisites**' last Work block. If a Prerequisite is Blocked or Waiting, the dependent Task goes to the Unplaced tray marked "waiting on prerequisite". Done, Archived, or missing Prerequisites, and Prerequisites in a loop, are ignored.
- AC-16: **Blocked** and **Waiting** Tasks get no Work block and go to the Unplaced tray.
- AC-17: A Work block that ends after its Task's due date is marked late.
- AC-18: Planning stops 13 weeks after the current week. If work remains, the plan says where it was cut off.

**Summary cards**
- AC-19: The Week overview's top cards show **Planned** (Work periods placed in the viewed week), **Late** (Tasks with a late Work block in the viewed week), and **Unplaced** (Tasks in the tray).
- AC-20: For each day, the plan provides planned Work periods and free time left. F-010 shows them in the agenda column headers.
- AC-21: The week progress bar shows only for the current week. The Due/Flexible split and its footnote are removed. New text says "Work periods", not "pomodoros".

## Edge Cases

- A Project whose workable hours don't overlap Working hours at all gives its Tasks no time. They stay unplaced until the 13-week limit, and the plan says so.
- A meeting that starts inside a Work period splits it, as long as both pieces are at least 10 minutes. Otherwise the Work period starts after the meeting.
- A due date of today with blocks only tomorrow is late.
- With no calendar connected, there are no events and no banner beyond F-4's "unavailable" note.
- A pushed event that ends after Working hours still pins in full.
- Working hours must end after they start. An End of day of 00:00 means midnight at the end of the day, so 09:00–00:00 is a 15-hour window. Settings won't save any other End of day at or before Start of day and shows "Working hours must end after they start." Working hours already stored or synced like that are planned like unreadable times, using the default window, never as an empty day.
- A pin that starts before its Task's Prerequisites are finished isn't Work. Its time stays Busy, the Task gets no credit for it, and the Task's Work periods follow its Prerequisites as usual (AC-15). If a Prerequisite is Blocked or Waiting, the pin's time also stays Busy and the Task goes to the Unplaced tray. A Prerequisite is finished when it is ignored under AC-15, or when the pin starts at or after its last Work block.
- Breaks are re-timed in day order after every Work block is placed, but Work blocks keep their times. When a lower Task backfills earlier time, a long break can be shortened by the next Work block, for example to 5 minutes, and a gap can be left where a shorter break used to be.
- A break is kept only when a Work block, pin, or other item starts within a long break of its end. So Work ending at 09:25 followed by a 10:00 meeting keeps no break, and those minutes count as free time.

## UI and Behavior Details

- The cards keep their current visual style. Only their content changes.
- "Free time left" means a day's open time within Working hours after anchors and Work blocks, shown as hours and minutes.

## Out of Scope

- The agenda columns, navigation and banners (F-010), and the day chips (F-011).
- Dragging blocks (ADR 0004).
- Pet placement using duration (F-008, #266).

## Decisions

- Earliest free time in sort order, rather than a strict sequence.
- Pushed Google events pin their Tasks.
- The engine stops at 13 weeks rather than having no limit.
- The cache sits behind the shared calendar source, so all readers benefit.
- D3: Invalid stored Working hours (they do not end after they start, or are not HH:MM) make Pet placement and Week placement both fall back to one shared default window, 09:00–17:00.

## Issues

| Order | Issue | Parallel / Sequential |
|---|---|---|
| 1 | issue-267 | Parallel with issue-268 and issue-269 |
| 2 | issue-268 | Parallel with issue-267 and issue-269 |
| 3 | issue-269 | Sequential (after #261 and #264) |
| 4 | issue-270 | Sequential (after issue-269) |
| 5 | issue-271 | Sequential (after issue-268 and issue-270) |

## Sketch

1. Edge function event filtering: AC-1, AC-2.
2. Cached Google Calendar source and reader migration: AC-3 to AC-6.
3. Placement engine core: AC-7 to AC-12, AC-13 (start from now), AC-18. Executor sonnet-5.5.
4. Placement engine Task rules: AC-13 (running Work period), AC-14 to AC-17.
5. Week overview data and summary cards: AC-19 to AC-21, plus wiring. Closes #259.

## Open Questions

- None
