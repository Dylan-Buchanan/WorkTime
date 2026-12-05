# Title: Week day chip model: To-do, overdue, aging and Done chips per day

## Issue Summary

The **Week calendar** shows **To-dos** and **Done** work as chips in each day's chip row. Add a pure function that decides, for each of the seven days in the viewed week, which chips appear and in what order. It covers To-dos due that day, overdue and **Aging to-dos** moved to today, Done **Tasks**, and checked-off To-do **Occurrences**. Also move the "which day was this completed" rule into one shared helper used by both Today's Done list and this model, so the two never disagree. Rendering is #276.

**Issues Required**: None (can be built in parallel with #272–#274)

**Feature**: F-011 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-8 (order)

## Requirements to Complete the Issue

1. R-1: `buildWeekDayChips(input)` is pure: no clock reads, no storage reads, and its input is never changed. It returns a `Record<dateKey, DayChip[]>` with an entry (possibly empty) for each of the seven date keys from `weekStartKey`.
2. R-2: **Due chips**: each unarchived To-do whose `dueDate` falls in the viewed week, on a day that's today or later, gives a `due` chip on that day. Only the pending Occurrence (`dueDate`) is used. Later Occurrences of a repeating rule are not projected.
3. R-3: **Overdue chips**: only when the viewed week contains today. Each unarchived To-do whose `dueDate` is before today gives an `overdue` chip on today, with `days` = whole local days from `dueDate` to today. It does not also appear on its original day. A To-do due today is `due`, not overdue.
4. R-4: **Aging chips**: only when the viewed week contains today. Each unarchived, undated To-do whose whole-day age (`todoAgeDays(createdAt, now)`) is 7 or more gives an `aging` chip on today, with `days` = that age. Use `AGING_TODO_FIRST_DAY` and ignore banner dismissals. Don't call `selectAgingUndatedTodos`, which applies them.
5. R-5: **Done Task chips**: each PM Task with `status === "Done"`, archived or not, whose completion day (R-7) is in the viewed week and not after today gives a `done-task` chip on that day.
6. R-6: **Done To-do chips**: each `TodoCompletion` whose To-do still exists and whose completion day (local date of `createdAt`) is in the viewed week gives a `done-todo` chip on that day, titled from the To-do.
7. R-7: **Shared completion day**: add `taskCompletedAt(task, backendTasks)` in `src/lib/today.ts` (or a small sibling module). It returns the backend `completed_at` for `task.appTaskId` when present, otherwise `task.completedAt`, otherwise `null`. Refactor `buildTodayDone` to use it, with no behaviour change.
8. R-8: **Order** within a day: `overdue` (most days first), `aging` (most days first), `due`, then `done-task` and `done-todo` together by completion time (earliest first). Ties fall back to title, then id, so the output is stable.
9. R-9: Skip To-dos with an unparseable `dueDate` or `createdAt`, and Tasks or completions with an unparseable timestamp. Titles fall back to "Untitled to-do" / "Untitled task".

## Testing

New `src/lib/weekDayChips.test.ts`, with a fixed `now` on a Wednesday:
- a To-do due Friday shows on Friday only
- a To-do due Monday (past) shows as `overdue` on Wednesday with `days: 2`, and nothing on Monday
- a To-do due today is `due`, not overdue
- an undated To-do aged 9 days is `aging` (9), and one aged 6 days doesn't show
- an aging To-do with a stored dismissal still shows (dismissals aren't an input)
- archived To-dos never show
- a weekly To-do shows only its pending `dueDate`, not its other weekdays
- viewing next week: no overdue or aging chips, but To-dos due next week show
- a Done Task with backend `completed_at` on Monday shows on Monday even when `completedAt` says Tuesday
- an archived Done Task still shows
- a To-do completion on Tuesday shows a `done-todo` chip on Tuesday
- the order within today is overdue, aging, due, Done
- the output is stable for the same input

`today.test.ts`: the existing `buildTodayDone` tests still pass after the refactor, plus one test for `taskCompletedAt` falling back to `completedAt`.

Run `pnpm install`, `pnpm run build`, and the touched tests.

## Context

### New Files

#### `src/lib/weekDayChips.ts`

```ts
export type DayChip =
    | { kind: "due"; id: string; todoId: string; title: string; dueDate: string; rule: TodoRule | null; estimate: number }
    | { kind: "overdue"; id: string; todoId: string; title: string; dueDate: string; rule: TodoRule | null; estimate: number; days: number }
    | { kind: "aging"; id: string; todoId: string; title: string; rule: null; estimate: number; days: number }
    | { kind: "done-task"; id: string; taskId: string; title: string; completedAt: string }
    | { kind: "done-todo"; id: string; todoId: string; title: string; completedAt: string };

export interface BuildWeekDayChipsInput {
    weekStartKey: string;               // Monday, local date key
    now: Date;
    todos: readonly Todo[];
    todoCompletions: readonly TodoCompletion[];
    pmTasks: readonly PMTask[];
    backendTasks: Readonly<Record<string, Task>>;
}

export function buildWeekDayChips(input: BuildWeekDayChipsInput): Record<string, DayChip[]>;
```

Chip ids should be stable: `todo:<id>`, `task:<id>`, `completion:<id>`.

### Change Files

#### Today's Done list (R-7)

Code Source: `src/lib/today.ts:189` `buildTodayDone(input)`

```ts
for (const task of input.pmTasks) {
    if (task.status !== "Done" || seen.has(task.id)) continue;
    const completedAt = (task.appTaskId && input.backendTasks[task.appTaskId]?.completed_at) || task.completedAt;
    if (!completedAt) continue;
```

Code Change Description: Replace the inline `completedAt` expression with `taskCompletedAt(task, input.backendTasks)` and export the helper.

### Helpers to reuse

- `todoAgeDays`, `AGING_TODO_FIRST_DAY`: `src/lib/todos/agingTodos.ts`
- `localDateKey`, `localDateFromKey`, `addLocalDays`, `compareLocalDates`: `src/lib/todos/calendar.ts`
- `toLocalDateKey`, `parseDueDateKey`: `src/lib/timer.ts`
- Types: `Todo`, `TodoCompletion`, `TodoRule` from `src/lib/todos/types.ts`; `PMTask`, `Task` from `src/state/types.ts`

## Notes

- To-dos never reserve time and are not inputs to the week plan (ADR 0004, S-002).
- Use "Occurrence", "Aging to-do" and "Done" as in `GLOSSARY.md`.
