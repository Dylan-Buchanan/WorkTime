# Title: Add a "Reset order" button for the Project arrangement on the timer page

## Issue Summary

Pressing a Project's arrow in the timer page task list saves the place of every Project shown, and nothing in the app can undo that. Add a "Reset order" button that clears the **Project arrangement**, so the automatic order applies again.

**Issues Required**: #286

**Feature**: F-019 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-16, AC-17

## Requirements to Complete the Issue

1. R-1: Show a "Reset order" button on the same line as the Sort menu, after it, only while the saved Project order is not empty. This applies to every sort.
2. R-2: Pressing it calls `resetTaskPanelProjectOrder()`. The groups reorder at once and the button disappears. There is no confirmation.
3. R-3: After pressing it, move keyboard focus to the Sort menu, because the button is gone.
4. R-4: The chosen sort and the collapsed groups do not change, and no Task is activated.
5. R-5: Pressing an arrow again saves a new arrangement and the button comes back.

## Testing

Add to `describe("TaskPanel project group order")` in `src/components/TaskPanel.test.tsx`:

- With nothing saved, there is no "Reset order" button. After pressing "Move Alpha project down", there is.
- Pressing it restores the order `p-a`, `p-b`, No project, removes `TASK_PANEL_PROJECT_ORDER_STORAGE_KEY` from `localStorage`, hides the button, and focuses the Sort menu.
- After a reset and a remount, the automatic order still applies.
- It shows and works with the sort set to `dueDate`, and the sort is still `dueDate` afterwards.
- A collapsed group stays collapsed after a reset.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/components/TaskPanel.test.tsx`.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### The button (R-1 to R-4)

Code Source: `src/components/TaskPanel.tsx`
Code Change Description: Add a ref to the Sort `<select>`. After it, in the same flex row, render the button when `savedProjectOrder.length > 0`. `savedProjectOrder` already comes from `useSyncExternalStore`, so the panel updates by itself.

```tsx
<button
    type="button"
    onClick={() => {
        resetTaskPanelProjectOrder();
        sortSelectRef.current?.focus();
    }}
    className="shrink-0 rounded border border-neutral-700 px-2 py-1.5 sm:py-1 text-[10px] text-neutral-400 transition hover:bg-neutral-700/60 hover:text-neutral-200"
>
    Reset order
</button>
```

#### The reset (R-2)

Code Source: `src/lib/pm/taskPanelProjectOrder.ts`
Code Description: `resetTaskPanelProjectOrder()` already clears the cache and the stored value and tells the panel. Until now only tests used it.
Code Change Description: None.

#### Docs

Add the button to the "Task panel & sidebar" entry in `docs/FEATURES.md`.
