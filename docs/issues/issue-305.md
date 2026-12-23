# Title: Mark Blocked Tasks with a red dot in the timer page task list

## Issue Summary

**Blocked** Tasks have no marker in the timer page task list. One that is also **Waiting** shows only the Waiting dot, so it looks like a Waiting Task at the bottom of the list. Show a red dot on every Blocked row, in place of the Waiting dot.

**Issues Required**: #304

**Feature**: F-019 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-18

## Requirements to Complete the Issue

1. R-1: A row whose `pmTask.status` is `"Blocked"` shows a red dot with `role="img"`, and `aria-label` and `title` set to "Blocked". This applies to every sort.
2. R-2: When the Task is also Waiting, only the red dot shows.
3. R-3: The row tooltip gains a "Blocked" line after the Estimate line. When the Task is also Waiting, the "Waiting on" line follows it.
4. R-4: Rows that are not Blocked look the same as before, and so does every other place that shows a Waiting dot.

## Testing

Add to `src/components/WaitingIndicator.test.tsx`: `BlockedDot` renders an image named "Blocked" with that `title`.

Add to `src/components/TaskPanel.test.tsx`:

- A Blocked Task shows the "Blocked" image, and its row `title` ends with `Estimate: 2 pomodoros\nBlocked`.
- A Task that is Blocked and Waiting on a person shows "Blocked" and no "Waiting on person" image, and its row `title` ends with `Blocked\nWaiting on person`.
- The first case also holds with the sort set to `dueDate`.
- The existing "TaskPanel waiting" tests pass unchanged.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/components/TaskPanel.test.tsx src/components/WaitingIndicator.test.tsx`.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### The dot (R-1)

Code Source: `src/components/WaitingIndicator.tsx`
Code Change Description: Add `BlockedDot` beside `WaitingDot`, with the same size.

```tsx
export function BlockedDot() {
    return (
        <span role="img" aria-label="Blocked" title="Blocked" className="h-2 w-2 shrink-0 rounded-full bg-red-500" />
    );
}
```

#### The row (R-1 to R-3)

Code Source: `src/components/TaskPanel.tsx`
Code Change Description: In the `group.items.map` callback, add `const blocked = pmTask?.status === "Blocked";`. Push "Blocked" to `tooltipParts` just before the existing "Waiting on" push, and replace the dot line:

```tsx
{blocked ? <BlockedDot /> : waiting && <WaitingDot waiting={waiting} />}
```

#### Docs

Add the Blocked dot to the "Waiting indicators" entry in `docs/FEATURES.md`.
