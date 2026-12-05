---
id: F-010
title: Week calendar agenda
scale: feature
parent: S-002
depends_on: [F-009]
status: draft
executor: opus-5.5
adrs: [0004]
---

# F-010 Week calendar agenda

## How It Works

Below the summary cards, the **Week overview** shows the **Week calendar**: seven agenda columns, Monday to Sunday, one per day. Each column lists that day's calendar events, **Schedule items** and **Work blocks** in time order. There's no time axis, so each column is as tall as its content and every label fits. Free stretches of 30 minutes or more show as "Free" rows, and a red line marks now on today. The user steps forward week by week, up to the last week with planned work. Clicking a Work block opens that Task in Project Manager. Blocked and Waiting Tasks sit in an Unplaced tray below. It's read-only (ADR 0004).

The layout was chosen from a throwaway prototype (Variant B on the local branch `prototype/week-calendar-grid`, `src/components/weekOverview/prototype/VariantBAgenda.tsx`). That branch is a **visual reference only**. Its code is not to be copied: the implementation should be cleaner and better structured, and the branch is deleted once this Feature ships.

## User Flows

1. The user opens the Week overview on Wednesday at 10:40. Today's column header reads "Wed 9 · 6.0 WP · 2h 10m free". Entries before 10:40 are dimmed, and a red line sits between the 10:30 and 10:55 entries.
2. They see "Write spec · 11:00–12:55 · 4 WP" with an indigo left edge, then a faint break bar, then "Standup · 13:00–13:15" in neutral grey, then "Free 1h 15m".
3. They hover a Work block with a red outline. The tooltip shows the Project, time range, Work periods, due date, and "Late".
4. They click the Work block. Project Manager opens with that Task's details panel showing.
5. They press › three times. On the third press the arrow disables, because that's the last week with planned work. They press "This week" to return.

## Acceptance Criteria

**Columns and headers**
- AC-1: Seven Mon–Sun columns appear below the summary cards, with no time axis, sized to their content. Below about 900 px wide, the row scrolls sideways.
- AC-2: Each column header shows the day, the date, and the day's totals from #271 (`dayTotals`) as "N.N WP · Xh Ym free". Today's column is highlighted. In the current week, past days are dimmed. The separate day-card row from F-009 is not shown.
- AC-3: A day-chip row under each header shows all-day events as chips, and leaves a slot for S-002 Feature 5's To-do and Done chips.

**Entries**
- AC-4: Entries are in start-time order. Each shows its title and start–end time.
- AC-5: **Work blocks**: back-to-back Work periods of the same Task, with the breaks between them, make one entry. A different Task, an anchor, or a gap ends the run.
  - It shows the Task title, the time range, and "N WP": the Work periods in the entry, with split pieces counted as fractions, to one decimal place.
  - It has a Project-coloured left edge and a tinted fill.
- AC-6: **Markers**:
  - **Late** (any late piece in the entry): a red outline and a "Late" tag.
  - **Pinned**: a pin icon.
  - **Running Work period**: a pulsing outline and a "Now" tag.
- AC-7: **Anchors**:
  - Google events are neutral grey entries.
  - Schedule items with a duration are amber entries with their label.
  - Schedule items without a duration are a thin amber tick row with the label and time.
- AC-8: **Breaks**: a break between a Work block and a *different* item shows as a faint thin bar. Breaks inside a merged Work block aren't drawn.
- AC-9: **Free time**: a gap of 30 minutes or more between entries, or between Working-hours start and the first entry, or between the last entry and Working-hours end, shows a faint "Free Xh Ym" row. Shorter gaps show nothing.
- AC-10: **Overlaps**: two overlapping items sit side by side. Three or more stack vertically inside a thin bracket labelled "Overlapping".
- AC-11: **Now**: on today, a red now line sits between the last entry that started before now and the next one. Entries that ended before now are dimmed.

**Interaction**
- AC-12: Clicking a Work block, or a Task in the Unplaced tray, selects that Task in Project Manager and goes to `/projects`, where its details panel opens.
- AC-13: Hovering a Work block shows its title, Project, time range, Work periods, due date, and state (Late, Pinned, Running, or Planned). Google events and Schedule items show a tooltip only (title, time, source).
- AC-14: While the page is visible, the plan and the agenda are rebuilt every minute, and immediately when Tasks, the timer, or calendar data change.

**Navigation, tray and calendar status**
- AC-15: The header shows "‹ Week of <Mon date> ›". ‹ is disabled on the current week, and › is disabled on the horizon week. A "This week" button appears on other weeks. The page always opens on the current week, and the summary cards follow the viewed week.
- AC-16: A collapsible Unplaced tray below the columns lists Blocked, Waiting, and "waiting on prerequisite" Tasks, greyed, with their reason and Project colour. It shows on every week. It's hidden when empty, unless the 13-week cut-off applies, in which case it shows just the note "Plan continues beyond <date>".
- AC-17: Calendar status messages:
  - **Stale**: a muted header line under the week navigation, "Calendar as of <weekday> <time>".
  - **Connected but nothing cached for the range**: an amber banner, "Calendar events unavailable — plan may overlap meetings".
  - **Not connected**: a quiet hint, "Connect Google Calendar in Integrations to plan around meetings".

## Edge Cases

- A day with no entries shows only its header and chips, plus one "Free" row covering Working hours when it's a workable day in the future.
- A Work block running past midnight can't happen, because placement stays within Working hours.
- An overlap group that includes a merged Work block keeps the block whole.
- A pinned piece next to an unpinned piece of the same Task still merges into one entry, and the entry shows the pin icon.
- The now line on today with no remaining entries sits after the last entry.

## UI and Behavior Details

- Colours follow `docs/THEME.md`: theme-relative neutrals, Project colours inline, amber for pet items, red for late and now, indigo for running. Check both light and dark themes.
- Column width is about 120 px at minimum, and text truncates with a tooltip, never wraps mid-time.

## Out of Scope

- A time axis or hour scale (prototype Variant A, not chosen).
- To-do and Done chips (S-002 Feature 5).
- Dragging or editing blocks (ADR 0004).

## Decisions

- Variant B, agenda columns, replaces the time grid entirely.
- Back-to-back Work periods of one Task are merged into one Work block entry, matching the glossary's **Work block**.
- Free gaps of 30 minutes or more are shown, and shorter gaps aren't.
- Day totals move into the column headers, and the F-009 day-card row is removed (#271 updated).
- The prototype is a visual reference only, and the implementation must not copy it.

## Issues

| Order | Issue | Parallel / Sequential |
|---|---|---|
| 1 | issue-272 | Sequential (after #271) |
| 2 | issue-273 | Sequential (after issue-272) |
| 3 | issue-274 | Parallel with issue-272 and issue-273 (after #271) |

## Sketch

1. **Week agenda model**: a pure function turning `WeekPlanView` into per-day agenda entries. Covers AC-4, AC-5, the merge logic for AC-6, and AC-7 to AC-11.
2. **Agenda columns UI**: renders the model, with headers, chips row, entries, markers, overlaps, now line, tooltips, click-through and the minute refresh. Covers AC-1 to AC-3, AC-6, AC-12 to AC-14. Needs 1.
3. **Week navigation, Unplaced tray and calendar status**: covers AC-15 to AC-17. Can run in parallel with 1.

## Open Questions

- None
