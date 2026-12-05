# Title: Edit Project priority in Project Manager and show it in the Project list

## Issue Summary

Let the user set or clear a **Project**'s **Project priority** (0–99, lower goes first) from the Active project panel in **Project Manager**. Show a `P<n>` badge next to each prioritised Project in the sidebar's Project list.

**Issues Required**: #261

**Feature**: F-007 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-3, AC-4

## Requirements to Complete the Issue

1. R-1: The Active project panel has a "Priority" row directly under the Workable hours and days block, styled like that block (small uppercase label, `text-[11px]` value).
2. R-2: The row has a narrow number input (`min=0`, `max=99`, `step=1`, `aria-label="Project priority"`) showing the current value, or empty when there's none.
3. R-3: Typing a whole number from 0 to 99 saves it with `updateProject(id, { priority })`. Emptying the input saves no priority. An out-of-range or non-integer entry is not saved, and the input goes back to the stored value on blur.
4. R-4: A clear (×) button (`aria-label="Clear project priority"`) appears only when a priority is set. Clicking it removes the priority.
5. R-5: The hint text under the row reads: "Lower goes first on the Week calendar. Blank = after all prioritised projects."
6. R-6: In the active Project list, each Project with a priority shows a small muted badge `P<n>` (including `P0`) after its name and before its done/total count. The list order is unchanged. Archived Projects show no badge.
7. R-7: Switching the active Project shows that Project's value, not the previous one's.

## Testing

- New `src/components/ProjectManager/ProjectsSidebar.test.tsx`, following the setup in the sibling component tests (`TaskInspector.test.tsx`):
  - entering `3` saves priority 3 and shows `P3` in the list
  - entering `0` shows `P0`
  - the clear button removes the priority and the badge
  - entering `100` or `-1` doesn't save, and blur restores the stored value
  - switching the active Project updates the field
  - the list order doesn't change when priorities are set
- Run `pnpm install`, `pnpm run build`, and the new test file.

## Context

### Change Files

#### Active project panel (R-1 to R-5, R-7)

Code Source: `src/components/ProjectManager/ProjectsSidebar.tsx` (Active project panel, about lines 267–335)
Code Description: Edits colour, workable hours (`TIME_OPTIONS` selects) and workable days (weekday toggle buttons) through `updateProject(activeProject.id, patch)`.
Code Change Description: Add the Priority row after the workable days grid's closing `</div>`, inside the same `space-y-3 border-t` block. Keep a local draft string for the input, reset it from `activeProject.priority` when `activeProject.id` or the stored value changes, and check it with `normalizeProjectPriority` from `src/lib/projectPriority.ts` (added in #261) before saving.

```tsx
<div className="grid grid-cols-7 gap-1">
    {WEEKDAYS.map((day) => { /* ... */ })}
</div>
```

#### Project list badge (R-6)

Code Source: `src/components/ProjectManager/ProjectsSidebar.tsx:430-436`
Code Change Description: Insert the badge between the name and the done count.

```tsx
<span className="flex-1 truncate">{p.name}</span>
<span className="text-[10px] opacity-60">
    {done}/{tasks.length}
</span>
```

## Notes

- `updateProject` in `src/state/ProjectManagerContext.tsx` re-normalizes `priority` after #261, so the component's own check is for user feedback, not data safety.
