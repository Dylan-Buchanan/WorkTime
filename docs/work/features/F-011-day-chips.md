---
id: F-011
title: Day chips
scale: feature
parent: S-002
depends_on: [F-010]
status: ready
executor: opus-5.5
adrs: [0004]
---

# F-011 Day chips

## How It Works

Each column of the **Week calendar** has a day-chip row under its header (F-010). Besides all-day events, this row now shows **To-dos** and **Done** work as small chips. To-do chips mark the day a To-do's pending **Occurrence** is due. They never reserve time and never move Work blocks. On the current week, To-dos that are overdue and **Aging to-dos** move to today, with a count of how long they've been waiting. Done **Tasks** and checked-off To-do Occurrences show as struck-through chips on the day they were completed. Clicking a chip opens it where it lives: To-dos on the To-dos page, Tasks in Project Manager. The chips are read-only (ADR 0004).

## User Flows

1. On Wednesday the user opens the Week overview. Today's chip row shows "Pay rent · 2d overdue" in rose and "Sort receipts · 9d waiting" in violet, then "Call dentist" in neutral (due today). Monday's row shows "~~Write spec~~" and "~~Water plants~~" with check icons.
2. They hover "Pay rent". The tooltip reads: Pay rent, due Mon 7 Dec, one-off, Estimate 1, 2 days overdue.
3. They click it. The To-dos page opens with "Pay rent" selected.
4. Friday has six chips. The row shows four and "+2 more". Clicking "+2 more" expands Friday's row in place.
5. They press › to next week. Only To-dos due next week show there, each on its due day. No overdue or aging chips appear.

## Acceptance Criteria

**Which chips show where**
- AC-1: A To-do chip shows on the due day of the To-do's pending Occurrence (`dueDate`) when that day is in the viewed week and is today or later. Archived To-dos never show. A repeating To-do shows only its pending Occurrence: later Occurrences are not projected.
- AC-2: **Overdue**: on the current week, a To-do whose pending Occurrence is before today shows on today only, not on its original day, with "Nd overdue" counted from the due date.
- AC-3: **Aging**: on the current week, an undated To-do 7 or more whole days old shows on today only, with "Nd waiting" counted from creation. Aging banner dismissals don't affect chips. Undated To-dos younger than 7 days don't show.
- AC-4: Future weeks show no overdue or aging chips.
- AC-5: **Done**: a Done Task shows on the local day it was completed (backend `completed_at` first, then `completedAt`), archived or not. A checked-off To-do Occurrence shows on the day of its completion. Both are struck through with a check icon. Past days of the current week show Done chips only.
- AC-6: Today's Done list and the Week calendar agree on which day a Task or To-do was completed (one shared rule).

**Look and order**
- AC-7: Colours and labels:
  - **Due**: a neutral chip with a small circle icon.
  - **Overdue**: rose, "Nd overdue".
  - **Aging**: violet, "Nd waiting".
  - **Done**: muted, struck through, check icon.
- AC-8: Order in the row: all-day events (F-010), overdue (most overdue first), aging (oldest first), due, then Done (by completion time).
- AC-9: After 4 To-do and Done chips, the row shows "+N more". Clicking it expands that day's row in place, and it can be collapsed again.

**Interaction**
- AC-10: Clicking a To-do chip, including a Done To-do chip, selects that To-do and goes to `/todos`. Clicking a Done Task chip selects the Task in Project Manager and goes to `/projects`. Nothing can be checked off from the calendar.
- AC-11: Tooltips:
  - **To-do chips**: title, due date or "No date", repeat rule, Estimate, and the overdue or waiting count.
  - **Done chips**: title and completion time.
  - Focus shows the tooltip as well as hover, using F-010's shared tooltip.
- AC-12: Chips update with the same minute refresh and data changes as the rest of the Week calendar (F-010 AC-14).

## Edge Cases

- A To-do linked to a running pomodoro (`currentTaskId`) is a normal chip. Its work isn't placed as a Work block.
- A To-do checked off today whose next Occurrence is also in this week shows a Done chip today and a due chip on the next due day.
- A To-do due today counts as due, not overdue.
- A Task completed on a past day of a past week isn't shown, because past weeks can't be viewed.
- A To-do with an unparseable `dueDate` or `createdAt` is skipped.

## UI and Behavior Details

- Colours follow `docs/THEME.md`, and both light and dark themes are checked.
- Chips truncate their title and never wrap, and the full title is in the tooltip.

## Out of Scope

- Projecting future Occurrences of repeating To-dos.
- Checking off, rescheduling or dragging from the calendar (ADR 0004).
- Habits (S-002 Orchestrator Notes).

## Decisions

- Done chips include checked-off To-do Occurrences, matching Today's Done list.
- Overdue and Aging to-dos appear only on today in the current week, and not on their original day.
- Only the pending Occurrence shows.
- Aging chips ignore the Timer page banner's dismissals.
- Rose for overdue and violet for aging, because amber (pet items) and red (Late, now) are already used in the agenda.
- A To-do being worked on gets no special chip.

## Issues

| Order | Issue | Parallel / Sequential |
|---|---|---|
| 1 | issue-275 | Parallel with #272–#274 |
| 2 | issue-276 | Sequential (after issue-275 and #273) |

## Sketch

1. **Day chip model**: a pure `buildWeekDayChips` plus a shared "completed on" helper also used by `buildTodayDone`. Covers AC-1 to AC-6, and the order in AC-8.
2. **Day chips UI**: chips in F-010's slot, colours, overflow, click-through, tooltips. Covers AC-7 to AC-12. Needs 1 and #273.

## Open Questions

- None
