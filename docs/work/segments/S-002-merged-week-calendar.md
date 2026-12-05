---
id: S-002
title: Merged Week calendar
scale: segment
parent: none
depends_on: []
status: draft
executor: opus-5.5
adrs: [0004]
---

# S-002 Merged Week calendar

## Goal

The **Week overview** page gains a **Week calendar** below its summary cards. Each day shows Google Calendar events and **Schedule items** as fixed anchors, **Work blocks** placed in the free time around them, and **To-dos** and **Done** **Tasks** as day-level chips. Together they show the order the week's work should be done in. The plan recomputes from current state (ADR 0004), so when work finishes early, runs late, or time passes, the remaining Work blocks shift on their own. The user can step forward week by week until the last Work block, and never back.

Along the way, **Projects** get a priority. **Schedule items** get an optional duration, which also counts in the **Today** finish estimate (closes #171). And every Google Calendar read moves to one cached source.

## Feature Order

<!-- Features are filed when each is designed; see Sketch. -->

| Order | Feature | Depends on | Parallel / Sequential |
|---|---|---|---|
| 1 | F-007 | | Parallel with order 2 |
| 2 | F-008 | | Parallel with order 1 |
| 3 | F-009 | F-007, F-008 | Sequential |

## Dependency Check

Planned order (from the Sketch): 1 and 2 run in parallel. 3 depends on 1 and 2. 4 depends on 3. 5 depends on 4. No cycles. Run `workfiles.py check` again once the feature files exist.

## Done When

- The Week overview shows the Week calendar for the current week by default, with forward-only navigation that ends at the week holding the last Work block.
- Summary cards and Work blocks come from one placement and never disagree.
- Project priority can be set and edited in **Project Manager**, and it changes placement order.
- Schedule item durations can be set on the Pet page, block time on the Week calendar, and count in the Today finish estimate. #171 is closed.
- Every Google Calendar read goes through the cached source. The Week calendar and the integration card behave as below when a refresh fails.
- The `docs/architecture.md` Local storage table lists the calendar cache key. The Week overview section describes the new placement.

## PR Plan

One PR per feature.

## Orchestrator Notes

- Glossary terms in use: **Week overview**, **Week calendar**, **Work block**. There is no term for the reshuffle; it is just recomputing (ADR 0004). Don't use **Reflow** for Tasks; that word belongs to Pet. Say "remaining **Work periods**", never "remaining cycles".
- Blocks can't be dragged in this segment, by choice (ADR 0004).
- Project priority affects only the Week calendar. **What's next**, **Top pick**, and the **Start-of-Day plan** are unchanged, but the sort is a shared utility they could adopt later.
- Habits are out of scope.

## Sketch

### 1. Project priority

- A synced integer field on **Project**. Lower number = higher priority. Projects with no priority set, and Tasks with no Project, sort after every set priority. Ties go to the Project with fewer remaining **Work periods**, summed over its placeable Tasks.
- Edited in the Project settings in **Project Manager**.
- A shared Task sort, in this order:
  1. **Status**: In Progress → Next → Backlog.
  2. Project priority.
  3. Task priority.
  4. Due date.
  5. Fewest remaining Work periods first.
- It replaces the duplicated priority orderings that exist today, where it fits without changing their behaviour.
- Rough issues: Project priority field + migration + sync; Project priority editor; shared Task sort utility.

### 2. Schedule item durations (#171)

- An optional duration on each **Schedule item**, edited on the Pet page. An item with no duration is a marker that blocks nothing.
- An interval item's duration starts at the earliest point of its window. If its window has already opened, it starts from now. Overlapping durations are placed one after another.
- Future interval occurrences chain forward from the previous projected one, each at the earliest point of its window, within **Working hours**. Fixed-time items repeat daily at their time.
- The same projection feeds the **Today** finish estimate.
- Rough issues: duration field + migration + sync + Pet page input; Schedule item time projection (chaining, earliest point of the window); Today finish estimate includes Schedule item time.

### 3. Week placement engine

- **Anchors**, in this order: Google events, then Schedule items with a duration.
  - Timed events block time. All-day events block nothing.
  - Free/transparent and declined events are skipped.
- **Tasks** are placed in the shared sort order, after their **Prerequisites**' last Work block.
- **Where blocks can go**: only where **Working hours** overlap the Project's workable hours and days. A Task with no Project uses Working hours on Mon–Fri.
- **Breaks**: breaks count as occupied time, at the short/long break rhythm.
- **Splitting**: a Work period may split across gaps, days, or the end of workable hours. Each piece needs at least 10 minutes. The break follows once the full Work period's minutes are placed.
- **Remaining work**: an unfinished Task always needs at least 1 Work period, including Tasks with no Estimate and Tasks past their Estimate.
- **Today**: placement starts from now, rounded up to the next 5 minutes. A running Work period occupies its start to planned end, credited to the **Active task**. Planning resumes from its end, Active task first.
- **Late marker**: a Work block that lands after its Task's due date is marked late. Due date stays a sort key only.
- **Unplaced tray**: **Blocked** and **Waiting** Tasks get no Work block and go here.
- **Horizon**: the week holding the last Work block. Backlog counts toward it. The engine stops 13 weeks out as a safety limit.
- **Pins**: Tasks pushed to Google Calendar are pinned at their pushed time.
- **Declined events**: no longer count as busy time (edge function change).
- **Summary cards**: derived from this placement. The old even-spread math is removed.
- **Calendar cache**:
  - One Surface-local cached source behind `CalendarBusyContext` handles every Google Calendar read: busy intervals, event lists, and the integration card's list.
  - Stored in localStorage (`worktime:calendar-cache:v1`), keyed by account, outside sync, Settings, and the staging store. Cleared on sign-out and on disconnect.
  - Busy intervals are fetched for the whole horizon in 4-week chunks. Event titles are fetched only for weeks the user has viewed. Anything before the current week is dropped on each write.
  - Cached data shows first. The source refreshes in the background when the Week overview opens and every 10 minutes while it's visible.
  - When a refresh fails, the Week calendar shows "Calendar as of <time>", and the integration card shows a clear error.
- Rough issues: cached Google Calendar source + migrate all readers; placement engine (anchors, overlap of hours, splitting, Prerequisites, horizon); summary cards from placement.

### 4. Week calendar grid

- A time-of-day grid below the summary cards, rendering only the viewed week. Its vertical range spans the earliest start to the latest end across Working hours and all Project hours, and grows to fit any anchor outside that.
- It shows Google events (titled), Schedule items (blocks or markers), Work blocks with late markers, and the Unplaced tray.
- Read-only. Clicking a Work block opens its Task.
- Opens on the current week, with forward-only navigation up to the horizon.
- Shows "Calendar events unavailable — plan may overlap meetings" when there's no cached data for the range, or no calendar is connected.
- Rough issues: grid layout and time axis; anchor and Work block rendering; Unplaced tray; week navigation; calendar status banner.

### 5. Day chips

- **To-do** chips show each To-do's pending **Occurrence** on its due day and never reserve time.
- Overdue To-dos are pulled forward to today with their own colour and an "N days overdue" count, from the due date.
- **Aging to-dos** are pulled forward to today with another colour and an "N days waiting" count, from creation.
- **Done** Tasks show as struck-through chips on their completion day (`completedAt`).
- Rough issues: To-do chips with overdue/aging treatment; Done chips.

## Open Questions

- None
