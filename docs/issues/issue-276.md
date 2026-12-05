# Title: Week calendar day chips: To-do, overdue, aging and Done chips in each day's chip row

## Issue Summary

Render the chips from `buildWeekDayChips` (#275) in the day-chip row slot that #273 leaves under each column header of the **Week calendar**. To-do chips are coloured by kind (due, overdue, aging). Done chips are struck through. Rows with many chips collapse behind "+N more". Each chip has a tooltip and opens its To-do or Task. Nothing can be checked off here: the calendar is read-only (ADR 0004).

**Issues Required**: #273, #275

**Feature**: F-011 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-7, AC-8, AC-9, AC-10, AC-11, AC-12

## Requirements to Complete the Issue

1. R-1: **Wiring**: the Week overview page builds the chips with `buildWeekDayChips` from `useTodos()` (`state.todos`, `state.completions`), `usePM()` (Tasks), `useAppState()` (backend tasks), the viewed `weekStartKey`, and the page's minute `now` from #273. Pass each day's chips into that column's chip-row slot, after the all-day event chips.
2. R-2: **Chip styles**, small pills that truncate the title and never wrap:
   - `due`: neutral surface with a border and a small circle icon (`lucide-react` `Circle`)
   - `overdue`: rose tint, rose text, the title, then "Nd overdue"
   - `aging`: violet tint, violet text, the title, then "Nd waiting"
   - `done-task` / `done-todo`: muted text, struck through, with a `Check` icon
   Keep these in one small style helper, not spread through the JSX.
3. R-3: **Overflow**: show at most 4 To-do and Done chips per day (all-day events aren't counted). If there are more, show a "+N more" button that expands that day's row in place, and a "Show less" button to collapse it. Expansion state is per day and resets when the viewed week changes.
4. R-4: **Click-through**:
   - `due`, `overdue`, `aging` and `done-todo` chips call `setSelectedTodo(todoId)` and navigate to `/todos`.
   - `done-task` chips select the Task in Project Manager and navigate to `/projects`, through the same `useOpenTaskInProjects()` hook as Work blocks (#273/#274).
   - Chips are buttons with an accessible name (title + state, e.g. "Pay rent, 2 days overdue").
5. R-5: **Tooltips**, using #273's shared `AgendaTooltip`, on hover and on focus:
   - To-do chips: title; "Due Mon 7 Dec" or "No date"; the repeat rule from `formatTodoRule` (omit for one-off and undated); "Estimate N"; and "N days overdue" or "N days waiting" where it applies
   - Done chips: title and "Done Tue 14:05"
6. R-6: **Live**: chips rebuild on the minute tick and whenever To-dos, completions or Tasks change. No separate timer.
7. R-7: Colours follow `docs/THEME.md`. Check both light and dark themes.

## Testing

`WeekCalendar.test.tsx` (or a new `DayChips.test.tsx`), rendering from fixture chips:
- each chip kind renders with its label: "2d overdue", "9d waiting", the struck-through Done title
- the order in the row is all-day events, overdue, aging, due, Done
- 6 chips show 4 and "+2 more", which expands and collapses
- clicking an overdue chip calls `setSelectedTodo` and navigates to `/todos`
- clicking a `done-task` chip selects the Task and navigates to `/projects`
- tooltips show on hover and on focus with the fields above

`WeekOverviewPage.test.tsx`: with injected To-do and Task data, a To-do due on the viewed week's Friday appears in Friday's chip row.

Check both themes manually with `pnpm dev` at `/week`. Run `pnpm install`, `pnpm run build`, and the touched tests.

## Context

### New Files

- `src/components/weekOverview/DayChips.tsx`: the chip list, chip renderer, overflow toggle and style helper.

### Change Files

#### Page (R-1, R-6)

Code Source: `src/components/WeekOverviewPage.tsx` (as reshaped by #271, #273 and #274)
Code Change Description: Compute `buildWeekDayChips(...)` in a `useMemo` keyed on the To-do state, Tasks, backend tasks, `weekStartKey` and `now`. Pass the chips to `<WeekCalendar>`.

#### Week calendar chip row (R-1)

Code Source: `src/components/weekOverview/WeekCalendar.tsx` (#273 R-3: the day-chip row takes a `children`/slot prop)
Code Change Description: Render `<DayChips chips={chipsByDay[dateKey]} />` in each column's slot.

#### Selecting a To-do (R-4)

Code Source: `src/state/TodoContext.tsx:380`

```ts
const setSelectedTodo = (selected: string | null) => setState((previous) => ({ ...previous, ui: { selected } }));
```

`TodosPage` reads `state.ui.selected` to highlight the card. Get it through `useTodos()`, then `useNavigate()` to `/todos`.

#### Rule text (R-5)

Code Source: `src/lib/todos/format.ts:45` `formatTodoRule(rule)`. It returns "Every Mon", "Monthly on …", and so on.

## Notes

- Don't add complete or check-off actions to chips (ADR 0004).
- The prototype branch `prototype/week-calendar-grid` has no chips, and its code isn't to be copied anyway.
- Use "To-do", "Occurrence", "Aging to-do" and "Done" as in `GLOSSARY.md`.
