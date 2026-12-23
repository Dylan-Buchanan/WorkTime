# Title: Remove the "This week" projected finish card from the Timer page

## Issue Summary

The Timer page has a Today / This week switch above its projected finish card. The **Week calendar** has replaced the weekly version, so remove the switch, the weekly card, and the weekly calculation. The daily card keeps its current numbers; issue-154 changes those later.

**Issues Required**: None

**Feature**: F-017 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1 (except the day pill, which issue-154 removes), AC-16

## Requirements to Complete the Issue

1. R-1: The Today / This week switch and the weekly card are gone. The Timer page renders one projected finish card, in the same position and with the same sky-blue styling.
2. R-2: The "Later this week" chip is gone.
3. R-3: The card title reads "Projected finish" in both the has-work and no-work states.
4. R-4: The show/hide control's visible label is "Projected finish", and its `aria-label` and `title` are "Hide projected finish" / "Show projected finish".
5. R-5: The stored visibility is untouched: the key `worktime:timer-panels:v1` and its `{ projections, today }` shape do not change, so a user who hid the card still has it hidden.
6. R-6: The weekly backlog calculation is removed from `src/lib/timer.ts`. No daily value changes.
7. R-7: The card's root `<section>` has `aria-label="Projected finish"` in both states, so tests and screen readers can find it as a region.

## Testing

- `src/lib/timer.test.ts`, `describe("buildProjectionBacklogs")`: rename for the new function, keep every daily assertion, and delete the weekly ones. In the off-day test, drop `dueThisWeekPomodoros` from the expected object.
- `src/components/TimerPanel.test.tsx`:
  - Delete "includes later-this-week tasks in a distinct weekly projection", "moves the weekly finish label ten minutes later…", and "leaves the weekly finish label unchanged…".
  - In "projects Saturday work without counting the weekday project's running timer", delete the lines from the "This week" click onward and keep the daily assertions.
  - In "shows the daily empty state with future task = $futureTask", delete the "This week" click, its "Due now · 3p" assertion, and the click back to Today.
  - Replace "Daily projected finish" with "Projected finish". The show/hide control now has the same visible text, so query the card with `getByRole("region", { name: "Projected finish" })`.
  - In `describe("TimerPanel panel visibility")`, change the `projectionRange()` helper to `screen.queryByRole("region", { name: "Projected finish" })` and use the new button names.
  - Add one test: no button named "This week" exists on the Timer page.
- `src/lib/timerPage/timerPanelVisibility.test.ts` passes without edits (R-5).
- Run `pnpm install`, `pnpm run build`, `pnpm vitest run src/lib/timer.test.ts src/components/TimerPanel.test.tsx src/lib/timerPage`.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### The card and its switch (R-1, R-2, R-3, R-7)

Code Source: `src/components/TimerPanel.tsx`
Code Description: `ProjectionSwitcher` holds the daily/weekly scope and renders `ProjectionCard` with a `scope` prop that picks titles, messages, and a fuchsia theme.
Code Change Description:

- Delete `ProjectionSwitcher` and render `<ProjectionCard projection={finishProjection} />` where it was used.
- Remove the `scope` prop, `isWeekly`, the fuchsia theme, `WEEKLY_PROJECTED_FINISH_RULES`, and every weekly message. Keep the daily branch of each.
- Rename `DAILY_PROJECTED_FINISH_RULES` to `PROJECTED_FINISH_RULES`. Its text does not change here.
- Remove `dueThisWeekPomodoros` from `FinishProjection` and the chip that shows it.
- Remove the `CalendarRange` and `getLocalWeekWindow` imports once unused.

#### The projection memo (R-1, R-6)

Code Source: `src/components/TimerPanel.tsx`, `finishProjections`
Code Description: Returns `{ daily, weekly }`, calling `createProjection` once for each.
Code Change Description: Return one `FinishProjection | null` named `finishProjection`, equal to today's `daily` value: `createProjection(backlog, todayKey, dailyTimer)`. Leave `dailyTimer`, the pet blocks, and the finish calculation alone.

#### The backlog calculation (R-6)

Code Source: `src/lib/timer.ts`
Code Description: `buildProjectionBacklogs` returns daily and weekly backlogs.
Code Change Description: Replace it with the function below, which returns the old `daily` value. Delete `ProjectionBacklogs`, `dueThisWeekPomodoros`, and the `"thisWeek"` category in `addToBacklog`. Work due later this week still adds to `excludedFuturePomodoros`.
Files Using: `src/components/TimerPanel.tsx`, `src/lib/timer.test.ts`

```ts
export function buildProjectionBacklog(
    tasks: readonly ProjectionBacklogTask[],
    reference: Date,
    projects: Readonly<Record<string, Partial<ProjectSchedule>>>,
): ProjectionBacklog
```

#### The show/hide control (R-4, R-5)

Code Source: `src/components/TimerPanel.tsx`, the "Timer page panels" group
Code Change Description: Change only the visible text, `aria-label`, and `title`. Keep `togglePanelVisibility("projections")`.

#### Docs

Code Source: `docs/FEATURES.md`, "Hideable timer panels"
Code Change Description: Say the control is labelled "Projected finish". The rest is still true.

## Notes

- Keep `getLocalWeekWindow`, `DueScope`, `classifyDueScope`, and `getDailyProjectionScope`. `today.ts`, `weekPlan.ts`, and `whatsNext.ts` use some of them, and issue-154 uses `classifyDueScope`.
- Do not touch `src/lib/projection.ts`. issue-154 removes it.
- "May spill into tomorrow" and the day pill stay until issue-154, because the finish can still land on tomorrow until then.
