# Title: Let users reorder project groups in the Timer page's left panel, saved to the browser

## Tags

Complexity Classification: T1
Classification Reason: The change is a browser-only reordering preference confined to `src/components/TaskPanel.tsx`, which is rendered only from `App.tsx` (desktop `aside` and the mobile `Tasks & Settings` drawer) as a prop-less `<TaskPanel />`. The work is a new surface-local localStorage store (following `task_panel_sort_v1`, `src/lib/resume`, and `src/lib/todos/agingTodoDismissals.ts`), pure ordering logic over the existing decorated → sorted → grouped pipeline, up/down controls on the group headers, and unit tests in `TaskPanel.test.tsx` which already covers sort persistence and group collapse. No engine, Supabase, staging-store, or `Project.sortOrder` change.

Severity: Low
Severity Reason: Purely cosmetic panel ordering. A bug here can only produce a wrong group order or an ignored preference; no data loss, sync, timer, or task-completion behavior is touched, and removing the stored key is harmless.

Not blocked by research: ✅

## Issue Summary

The Timer page's left panel lists tasks grouped by project, but the project groups always render in an order the user cannot influence: the order the grouped tasks happen to be produced by the selected Sort option. There is no way to put the projects the user cares about at the top.

Project groups in that panel should be manually reorderable, and the chosen order should be remembered in the browser only (no Supabase/PM state save).

## Steps to Reproduce the Issue

1. Sign in and open the Timer page ("/").
2. Create PM tasks in at least three different projects so the left `Tasks` panel shows three project groups, plus at least one task with no project.
3. Observe that each group header only shows a chevron, colour dot, name, and task count — there are no controls to move a group, and the order is dictated entirely by the Sort dropdown.

## Requirements to Complete the Issue

1. R-1: Every real-project group header in the Timer page left panel shows up/down controls that move that group one position earlier or later. This applies to both the desktop `aside` and the mobile `Tasks & Settings` drawer, since both render `TaskPanel`.
2. R-2: Moving a group reorders the rendered groups immediately, and the new order is persisted to browser `localStorage` only. No Supabase write, no PM state/`Project.sortOrder` update, no staging-store write, and nothing synced.
3. R-3: The saved order is restored on remount and after a full page reload; the panel keeps using the saved order for the rest of the session and across route navigation.
4. R-4: Project groups use the manual order in every Sort mode. The Sort dropdown only orders tasks inside each group and never overrides the group order; the `Project` sort option must behave as a within-group ordering and must not re-alphabetise the groups.
5. R-5: The synthetic "No project" group is always rendered last and is not reorderable (its controls are absent). A real project can never be moved below it.
6. R-6: Reconciliation is defensive: project ids absent from the saved order (new projects) are appended after the ordered projects and before "No project"; saved ids that no longer exist, are archived, or have no visible tasks are ignored; duplicates and malformed/legacy stored values fall back to the current derived order instead of throwing.
7. R-7: Boundary states are handled: the first project's up control and the last project's down control are disabled (or hidden), and no-op clicks leave the stored order unchanged.
8. R-8: The controls are accessible and keyboard operable: each has a discernible label naming the project and direction, and activating it does not toggle the group's collapse state.
9. R-9: Existing behaviour is unchanged: group collapse (including the shared collapse session), task row activation, Complete routing, waiting dots, Quick add visibility, and the `task_panel_sort_v1` sort preference all keep working.

## Testing

- Extend `src/components/TaskPanel.test.tsx` using the existing `groupedTaskData()` fixture (two project groups plus "No project") and `groupToggle()` helper:
  - Clicking a group's down control swaps it with the next group and writes the expected order to the new localStorage key; the rendered order matches.
  - Unmounting and re-rendering restores the saved order (persistence across remount).
  - A saved order containing an unknown/stale project id and a project not present in the saved list reconciles to: known projects in saved order, new project appended, `__no_project__` last.
  - Invalid JSON, a non-array value, duplicates, or an empty stored value fall back to the derived order without throwing.
  - The "No project" group exposes no up/down controls, and the first project's up / last project's down control is disabled.
  - Changing the Sort dropdown to `priority`, `dueDate`, `estimateAsc`, `estimateDesc`, and `project` still renders groups in the saved manual order while task rows inside a group follow the selected sort.
  - Clicking an up/down control does not collapse or expand the group (collapse state unchanged) and does not activate a task row.
- Run `pnpm test:unit` and confirm the existing TaskPanel sort-persistence, Quick add, waiting, and group-collapse tests still pass.
- Manually verify in the app: reorder groups on desktop, reload the page and confirm the order survives; open the mobile drawer width (<1024px) and confirm the same order and controls; confirm the Projects page sidebar order is unaffected.

## Context

For each change referenced in this section, relate it to a requirement from above using `R-#` formatting.

### New Files

A small surface-local preference module for the saved project order (for example `src/lib/pm/taskPanelProjectOrder.ts`). It should follow the existing store precedents: a synchronous `get`/`subscribe` shape like `src/lib/pm/taskGroupCollapseSession.ts`, backed by `window.localStorage` with `try/catch` and a `reset...` helper for tests, and a pure function that applies a saved id list to the current group keys. No exact signature is mandated; the requirements above define the behaviour.

It must stay Timer-panel-only and must not be added to the staging store or synced.

### Remove Files

None.

### Change Files

#### Group construction and ordering

Code Source: `src/components/TaskPanel.tsx`

Code Description: Task rows are decorated with a project identity, sorted by the `Sort` dropdown, then folded into groups in first-occurrence order:

```ts
const projectId = pmTask?.projectId ?? "__no_project__";
const projectColor = project?.color ?? "#52525b";
const groupLabel = projectId === "__no_project__" ? "No project" : projectName;
```

```ts
const orderedGroups: Array<{ key: string; label: string; color: string; items: ... }> = [];
sortedTasks.forEach((entry) => { /* push into map, record first-seen order */ });
return orderedGroups;
```

The `project` sort option currently sorts groups by `projectName` with "No project" last.

Code Change Description: R-2, R-4, R-5, R-6 — after grouping, apply the saved manual order to the group array, keeping `__no_project__` pinned last and appending unseen project ids after the ordered ones. Persist the new order on move.

Files Using: only `App.tsx` (`MainLayout` desktop `aside` and the mobile drawer).

#### Group header controls

Code Source: `src/components/TaskPanel.tsx` (group render block, ~lines 302-373)

Code Description: Each group header is currently a single full-width `<button>` that toggles collapse:

```tsx
<button type="button" onClick={() => toggleGroup(group.key)} className="flex w-full items-center gap-2 ...">
    {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: group.color }} aria-hidden />
    <span className="flex-1">{group.label}</span>
    <span className="text-[10px] text-neutral-500">{group.items.length}</span>
</button>
```

Collapse state comes from `src/lib/pm/taskGroupCollapseSession.ts` via `useSyncExternalStore` and is shared across the two panel instances.

Code Change Description: R-1, R-7, R-8, R-9 — add up/down controls to the header for real projects only, with `e.stopPropagation()` so they never toggle collapse, disabled at the boundaries, and an accessible name per control. Icons already available from `lucide-react` (`ChevronUp`, `ChevronDown`).

#### Persistence documentation

Code Source: `AGENTS.md`

Code Description: The "per-owner localStorage staging store" paragraph enumerates every permitted surface-local localStorage exception (theme, resume, sound, aging to-do banner, agent snapshots) and states that everything else under `pm_state_v1`/auth stays outside the staging store.

Code Change Description: R-2 — add the new timer-panel project-order key to that enumeration with a one-line statement that it must not be synced, added to `Settings`, or written to the staging store.

### Notes

- Confirmed with the reporter: up/down controls (not drag and drop), groups always use the manual order in every Sort mode, "No project" is pinned last, and the scope is the Timer page panel only — the Projects page sidebar and other surfaces keep their current order.
- `Project.sortOrder` exists in `src/state/types.ts` but there is no reorder command in `src/state/ProjectManagerContext.tsx` (`sortOrder` is only assigned as `Object.keys(state.projects).length` on create), and `src/components/ProjectManager/ProjectsSidebar.tsx` simply lists `Object.values(state.projects)`. This issue deliberately leaves both untouched.
- The existing `task_panel_sort_v1` key in `TaskPanel.tsx` is the closest precedent: a plain browser-local UI preference written with `try/catch`, reset in `beforeEach` by `localStorage.clear()` in `TaskPanel.test.tsx`. Like that key, the new key is per browser profile, not per signed-in owner.
- `TaskPanel` is imported statically in `App.tsx` and therefore lives in the entry chunk; the up/down control needs no new dependency, so the existing route-level code-splitting plan for heavy libraries is unaffected.
