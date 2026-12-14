# Title: Redesign the Today card around the next task

## Issue Summary

Replace the Today card's chip header and always-open list stack with one calm card: a date header with the day's remaining Work periods, a NEXT TASK block, a full-width Start focus button, and a footer with today's focused time and habit circles. The full lists stay available behind a header chevron.

This is the whole of [#165](https://github.com/Dylan-Buchanan/WorkTime/issues/165).

**Issues Required**: None

**Feature**: F-012 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, AC-12, AC-13, AC-14, AC-15

## Requirements to Complete the Issue

1. **R-1** — Add `selectNextTask` to `src/lib/today.ts`. It returns the first due Task that is not Waiting, else the first due To-do Occurrence, else `null`.
2. **R-2** — Add `formatWorkPeriodCount` and `formatWorkPeriodProgress` to `src/lib/timer.ts`, rounding up to whole Work periods and pluralising correctly.
3. **R-3** — Rebuild the card shell in `TodaySurface.tsx`: header button (TODAY eyebrow, date, remaining count, chevron), notice, NEXT TASK block, Start focus button, expanded lists, footer (focused line, Habits circles).
4. **R-4** — Move Tasks, To-dos, Done today, and Work periods into the expander. Remove the Habits group. Rename the Pomodoros group and its copy to Work periods.
5. **R-5** — Implement the card states: idle, starting, Work period running ("Focusing"), break running ("On break"), nothing due ("Nothing left for today"), no habits, no Work periods, failed or blocked start.
6. **R-6** — Keep the `aria-label="Today"` region, the header button's accessible name containing "Today", and the `today-surface-content` id, so the Timer page's "Today view" toggle and existing queries keep working.
7. **R-7** — Update `TodaySurface.test.tsx` for the collapsed default (expand before row assertions) and add coverage for the new behaviour.
8. **R-8** — Keep every existing action working: complete a Task, complete a To-do, select a Task (inspector), start focus on a row, Waiting pinning, and the deferred-finalize hint.

## Steps to Reproduce the Problem

Not a bug. To see the current card: open the Timer page (`/`), and the Today card sits under the timer with a collapsible chip header; every list is inside it.

## Testing

- `src/lib/today.test.ts`: add `selectNextTask` cases — picks the first Task, skips a Waiting Task ahead of it, falls back to the first To-do when no Task is due, returns `null` for an empty overview, and does not mutate the input arrays.
- `src/lib/timer.test.ts`: add `formatWorkPeriodCount` cases (0, 1, 2, 2.4 → 3) and `formatWorkPeriodProgress` cases (1 of 1, 2 of 5, fractional remaining keeps one decimal).
- `src/components/TodaySurface.test.tsx`:
  - The collapsed card shows `TODAY`, today's date via `toLocaleDateString`, the remaining count, `NEXT TASK`, the next item title, the meta line, `Start focus`, the focused line, and the habits label.
  - The count is hidden when the remaining total is zero, and reads "1 work period left" for a single one.
  - The card is collapsed on first render: `Tasks`, `To-dos`, `Done today`, `Work periods` are absent until the header is pressed.
  - Pressing the header expands the lists above the footer and pressing again collapses them.
  - Expanding shows no `Habits` group heading.
  - A Waiting Task is not shown as the next task but still appears at the top of the expanded Tasks list.
  - With no Task due and a due To-do, the To-do is the next task and its title is not a button.
  - With nothing due, "Nothing left for today" shows and there is no `Start focus` button.
  - Start focus on the next Task opens the same flow as the row button (spy on `startTaskWork`), and on the next To-do it calls `startPomodoro`.
  - While a Work period runs the CTA reads "Focusing" and is not a button; while a break runs it reads "On break".
  - Pressing a habit circle toggles completion; the accessible name reports the habit and its state; the block is absent with no habits.
  - The focused line reads "No work periods yet today" at zero and `N work periods · Mm focused` otherwise.
- `src/components/TimerPanel.test.tsx` must still pass unchanged: `getByRole("region", { name: "Today" })`, the "Hide Today view" toggle, and the Today task selection tests.
- Run `pnpm run build` after the change, per `AGENTS.md`.

## Context

### Change Files

#### `src/lib/today.ts`

Add below `buildTodayOverview`. The input is the two lists the overview already builds, so the card needs no new data plumbing.

```ts
export type TodayNextEntry =
    | { kind: "task"; task: TodayTaskEntry }
    | { kind: "todo"; todo: TodayTodoEntry };

/**
 * The one item Today offers to start now: the first due Task that is not
 * Waiting, else the first due To-do Occurrence, else null.
 */
export function selectNextTask(input: {
    tasks: readonly TodayTaskEntry[];
    todos: readonly TodayTodoEntry[];
}): TodayNextEntry | null {
    const task = input.tasks.find((entry) => entry.waiting === null);
    if (task) return { kind: "task", task };
    const todo = input.todos[0];
    return todo ? { kind: "todo", todo } : null;
}
```

`TodayTaskEntry.waiting` is `PMTaskWaiting | null` and the existing `buildTodayTasks` sort already puts Waiting rows first (`today.ts:110-119`), so `find` walks past them.

#### `src/lib/timer.ts`

Add next to `formatPomodoroCount` (`timer.ts:219`). Remaining values are fractional while a Work period runs (`collectEligibleProjectionTasks` adds the active fraction), so both round up.

```ts
/** Whole Work periods as UI copy: 1 → "1 work period", 2.4 → "3 work periods". */
export function formatWorkPeriodCount(value: number): string {
    const whole = Number.isFinite(value) && value > EPSILON ? Math.ceil(value) : 0;
    return `${whole} ${whole === 1 ? "work period" : "work periods"}`;
}

/** "2 of 5 work periods left", for the expanded rows. */
export function formatWorkPeriodProgress(remaining: number, estimate: number): string {
    const left = Number.isFinite(remaining) && remaining > EPSILON
        ? (Math.abs(remaining - Math.round(remaining)) < 0.05 ? `${Math.round(remaining)}` : remaining.toFixed(1))
        : "0";
    const total = Number.isFinite(estimate) && estimate > EPSILON ? Math.ceil(estimate) : 0;
    return `${left} of ${total} ${total === 1 ? "work period" : "work periods"} left`;
}
```

#### `src/components/TodaySurface.tsx`

Current structure to replace: `TodaySurface.tsx:268-411`. Keep the data gathering (`buildTodayOverview` at 174-186), the handlers (194-255), and the `overview` destructure (257) as they are.

New shell, top to bottom:

```tsx
<section
    className="relative w-full overflow-hidden rounded-xl border border-neutral-800 bg-neutral-900 text-left shadow-lg shadow-black/10"
    aria-label="Today"
>
    <button
        type="button"
        onClick={toggleExpanded}
        aria-expanded={expanded}
        aria-controls={CONTENT_ID}
        className="flex w-full items-start gap-3 p-4 text-left transition-colors hover:bg-neutral-500/[0.05] focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60"
    >
        <span className="min-w-0 flex-1">
            <span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-emerald-300">Today</span>
            <span className="mt-1 block text-[11px] text-neutral-400">{todayLabel}</span>
        </span>
        {remainingTotal > EPSILON && (
            <span className="shrink-0 text-[10px] text-neutral-400">{formatWorkPeriodCount(remainingTotal)} left</span>
        )}
        <span className="mt-0.5 shrink-0 text-neutral-500" aria-hidden>
            {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </span>
    </button>
    {/* notice, next task block, CTA, expanded lists, footer */}
</section>
```

- `todayLabel` uses `new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })`. Today's card has no date today; add it.
- `remainingTotal = remainingPomodoros + todosRemainingPomodoros` (already destructured at 257).
- The next task block renders `nextEntry` from `selectNextTask({ tasks, todos })`:
  - heading `NEXT TASK` in the `GroupHeading` style (`TodaySurface.tsx:30-35`) without a count;
  - title at `text-lg font-semibold text-neutral-50`, a `<button>` on a Task calling `onSelectTask(task.id)` and a `<span>` on a To-do;
  - meta line at `text-[11px] text-neutral-400`: a 1.5-unit dot (`style={{ background: projectColor }}` or `bg-neutral-600`), the project name or `No project`, or `To-do` for a to-do, then `·`, then `${formatWorkPeriodCount(entry.remainingPomodoros)} left`, then an `Overdue` (`bg-amber-500/10 text-amber-300`) or `This week` (`bg-sky-500/10 text-sky-300`) pill when `bucket !== "today"`.
  - `No project` and the type label use `text-neutral-400`, not the amber the rows use.
- The CTA sits in `px-4 pb-4`:
  - idle: `inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-wait disabled:opacity-60`, `<Play size={16} />`, label `Start focus` / `Starting…`;
  - Work period running: a non-interactive `<p>` with the same size, `bg-neutral-800 text-neutral-400`, label `Focusing`;
  - break running: same, label `On break`;
  - nothing due: no CTA.
  - `workStartOccupation(timer)` already returns `"blocked"` for a running break and `"join"` for a running Work period; reuse it for the label choice and keep the existing blocked notice from `handleStartFocus` / `handleStartTodoFocus` (`TodaySurface.tsx:210-255`).
- The expanded lists keep the current markup from `TodaySurface.tsx:300-407`, moved inside the `expanded` block placed **above** the footer. Changes:
  - delete the Habits group (`377-388`);
  - rename the `Pomodoros` heading to `Work periods` and its empty text to `No work periods completed today.`;
  - replace `formatPomodoroCount(task.remainingPomodoros)` / `formatPomodoroCount(todo.remainingPomodoros)` row copy (`today.ts`-fed rows) with `formatWorkPeriodProgress(remaining, estimate)`, and the group heading counts with `${formatWorkPeriodCount(x)} left`;
  - drop `formatPomodoroCount` / `formatDurationMinutes` imports that become unused.
- Footer, always visible below the expanded block:

```tsx
<div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-800 px-4 py-3">
    <span className="text-[11px] text-neutral-400">
        {pomodoros.count === 0
            ? "No work periods yet today"
            : `${formatWorkPeriodCount(pomodoros.count)} · ${formatDurationMinutes(pomodoros.minutes)} focused`}
    </span>
    {habits.length > 0 && (
        <span className="flex flex-wrap items-center justify-end gap-2">
            <span className="text-[10px] text-neutral-500">Habits</span>
            {habits.map((habit) => (
                <button
                    key={habit.id}
                    type="button"
                    aria-pressed={habit.completed}
                    aria-label={`${habit.name} (${habit.frequency})${habit.completed ? ", completed" : ", not completed"}`}
                    title={habit.name}
                    onClick={() => handleToggleHabit(habit)}
                    className={`grid h-6 w-6 place-items-center rounded-full border-2 transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60 ${habit.completed ? "border-transparent text-white" : "bg-transparent text-transparent"}`}
                    style={habit.completed ? { backgroundColor: habit.color } : { borderColor: habit.color }}
                >
                    <Check size={12} aria-hidden />
                </button>
            ))}
        </span>
    )}
</div>
```

- Remove the now-unused `CalendarDays` import; keep `Check`, `ChevronDown`, `ChevronRight`, `Play`.
- Keep `HabitRow` deleted with the Habits group; keep `TaskRow`, `TodoRow`, `GroupHeading`, `EmptyGroup`.

#### `src/components/TodaySurface.test.tsx`

Every row assertion now needs the card expanded first. Add one helper near the top:

```ts
async function expandToday() {
    fireEvent.click(screen.getByRole("button", { name: /Today/ }));
    return screen.findByText("Work periods");
}
```

Update the fixed assertions:

- The chip strings `"4p this week"`, `"1/1 habits"`, `"1p · 25m"` (`TodaySurface.test.tsx:460-462`) and the empty chips (`675-677`) become the header count and footer line.
- The group-order assertion (`348-349`) drops `Habits` and renames `Pomodoros` to `Work periods`, after expanding.
- Tests that press `Start focus on <title>` must expand first.
- The header button query `getByRole("button", { name: /Today/ })` still matches.

#### `src/components/TimerPanel.tsx`

No change expected. The card is mounted at `TimerPanel.tsx:983` and the region label stays `Today`. Verify the "Today view" toggle tests still pass.

## Notes

- Do not change other surfaces' pomodoro wording: Analytics, the Timer page's "Focus progress" line, or `/todos`.
- Do not add the switch/What's next ranking to the next task choice.
- The card must stay usable at the Timer page's `max-w-md` width; do not widen the column.
- `GLOSSARY.md` needs no change: **Work period**, **Estimate**, **Waiting**, and **Today** already describe this behaviour.
