# Title: Week calendar agenda columns on the Week overview

## Issue Summary

Render the **Week calendar** below the summary cards as seven Mon–Sun agenda columns, from the agenda model (#272). Each column has a header with the day's totals, a day-chip row, and time-ordered entries with Project colours, markers, overlaps and a now line. Tooltips explain each entry, and clicking a **Work block** opens its Task in Project Manager. Read-only (ADR 0004).

**Issues Required**: #272

**Feature**: F-010 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-2, AC-3, AC-6, AC-12, AC-13, AC-14

## Requirements to Complete the Issue

1. R-1: **Layout**: a `WeekCalendar` component renders seven columns in a CSS grid (`grid-cols-7`, minimum column width about 120 px) inside a container that scrolls sideways when narrower than about 900 px. There's no time axis.
2. R-2: **Column header**: weekday and date, then "N.N WP · Xh Ym free" from `dayTotals` (#271). Today's header and column are highlighted (indigo accent). In the current week, past days are dimmed.
3. R-3: **Day-chip row**: under each header, all-day events show as small neutral chips. The row takes a `children`/slot prop so S-002 Feature 5 can add To-do and Done chips without restructuring.
4. R-4: **Entries**, all showing title and start–end time, truncating with a tooltip rather than wrapping:
   - `work`: a tinted fill (Project colour ~16%) with a 3 px Project-colour left edge, the Task title in the Project colour, and "HH:MM–HH:MM · N.N WP". Unknown or no Project uses a neutral colour.
   - `event`: a neutral raised surface with a border.
   - `schedule`: an amber tint with an amber left edge.
   - `tick`: a thin amber bar with the label and time.
   - `break`: a faint thin bar, about 8 px tall.
   - `free`: a faint muted row reading "Free Xh Ym".
5. R-5: **Markers** on `work` entries: Late adds a red inset outline and a red "Late" tag. Pinned adds a pin icon (`lucide-react` `Pin`). Running adds a pulsing indigo outline and an indigo "Now" tag.
6. R-6: **Overlaps**: a `side-by-side` group renders its entries in a row with equal widths. A `stacked` group renders them vertically inside a thin bordered bracket labelled "Overlapping".
7. R-7: **Now and past**: insert a red now line at `nowIndex`. Dim `past` items.
8. R-8: **Click-through**: clicking a `work` entry calls `setSelectedTask(taskId)` from `usePM()` and navigates to `/projects`. Entries are buttons with an accessible name (title + time).
9. R-9: **Tooltips**:
   - `work`: title, Project, time range, Work periods, due date, and state (Late / Pinned / Running / Planned)
   - `event`: title, time, "Google Calendar"
   - `schedule` and `tick`: label, Care activity, time, "Schedule item"
   Use one shared tooltip element, closed on scroll and mouse leave. It must also work from the keyboard (focus shows it).
10. R-10: **Live refresh**: while the document is visible, the page's `now` advances every minute, which rebuilds the plan (#271) and the agenda (#272). Data changes rebuild immediately through the existing memo dependencies.
11. R-11: **Remove the old row**: the old day-card row is gone (#271), and the Week calendar sits directly under the top cards and the week progress bar.
12. R-12: Colours follow `docs/THEME.md` (theme-relative neutrals, no raw white/black for chrome). Both light and dark themes look right.

## Testing

`WeekOverviewPage.test.tsx` (or a new `WeekCalendar.test.tsx`), rendering from fixture `AgendaDay[]`:
- seven columns with header totals
- a merged Work block shows "3.0 WP" with its Project colour
- Late, Pinned and Now markers render
- side-by-side vs stacked overlap groups
- a "Free 45m" row
- the now line is at `nowIndex`, and past items are dimmed
- all-day chips are in the chip row
- clicking a Work block calls `setSelectedTask` and navigates to `/projects`
- a tooltip appears on hover and on focus
- the minute tick advances `now` (fake timers)

Check both themes manually with `pnpm dev` at `/week`. Run `pnpm install`, `pnpm run build`, and the touched tests.

## Context

### New Files

- `src/components/weekOverview/WeekCalendar.tsx`: columns, header, chip row.
- `src/components/weekOverview/AgendaEntryView.tsx`: one renderer per entry kind, plus overlap groups.
- `src/components/weekOverview/AgendaTooltip.tsx`: the shared tooltip.

Keep components small and driven by the `AgendaDay[]` model. No layout maths in components: that belongs in #272.

### Change Files

#### Page (R-10, R-11)

Code Source: `src/components/WeekOverviewPage.tsx` (as reshaped by #271)
Code Change Description: Build the agenda with `buildWeekAgenda` from the `useWeekPlan` output and render `<WeekCalendar>` below the cards. Add the minute `now` tick, paused while the document is hidden.

#### Opening a Task (R-8)

Code Source: `src/state/ProjectManagerContext.tsx:737` `setSelectedTask(id: string | null)`. Use `useNavigate` from `react-router-dom`.

## Notes

- The prototype `VariantBAgenda.tsx` on the local branch `prototype/week-calendar-grid` is a **visual reference only**. Don't copy its code (inline grouping logic, ad-hoc tooltip plumbing, `color-mix` scattered through JSX). Aim for cleaner components, with styling choices pulled into small helpers.
