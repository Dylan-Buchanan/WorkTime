# Research: Project Manager layout and feel (issue #4)

> **Target note.** The requested path `docs/issues/issue-4.md` does not exist and never has: issue markdown is
> deleted from `docs/issues/` when the issue closes (e.g. `issue-78.md` was removed in the commit that closed
> #78; tracked history reaches back to `issue-8.md`, and no `issue-4.md` was ever committed). The only issue #4
> in this repository is GitHub #4, **"Plan project manager"**, body
> "Plan how the layout and feel of the project manager should be", closed 2025-08-31 with the single comment
> "Planned out in ChatGPT". This document therefore researches the **current layout and feel of the Project
> Manager surface** (`/projects`). No acceptance criteria exist in the repo for #4, and the ChatGPT plan the
> close comment refers to is not committed anywhere in `src/`, `docs/`, or `docs/plans/`.

## Overview

The Project Manager is a single route, `/projects` (`src/App.tsx:98`), rendered by
`src/components/ProjectManager/ProjectManagerPage.tsx`. It is a three-pane, full-height workspace — a fixed
`w-64` project sidebar, a flexible view area, and a fixed `w-80` task inspector — with the sidebar and
inspector converted to overlay drawers below 1024 px and 1280 px respectively. Two view modes share the
center pane: a `@dnd-kit` board of five fixed-width `w-56` status columns and a flat, hairline-divided list.
A floating agent panel (bottom-right, `z-40`) and a permanently rendered debug counter strip sit on top of
that layout. All styling is stock Tailwind neutral/accent utilities that the theme layer remaps via CSS
variables; there are no semantic design tokens, no shared layout/card primitives, and no responsive
breakpoint classes inside the PM components themselves (layout switching is JavaScript `useMediaQuery`).

## Issue Context

- User/requested outcome: decide/plan how the project manager's layout and feel should be. The issue carries
  no further detail, no mockups, and no acceptance criteria; the planning artifact it references lives outside
  the repository.
- Current pain or bug: not stated by the issue. Observed from the code, the surface has drifted into
  duplicated and mismatched patterns (status lists repeated across board, list, and inspector; two
  `InlineEditable` copies; two progress-bar formulas; several competing surface shades; mixed
  indigo/violet/neutral accents), contains dead UI
  (`Clear filters` TODO, three unused skeleton components, an always-on `DebugInfo` strip), and exposes only a
  fraction of the filter/sort/grouping state the data model already stores.
- Scope classification, if known: Unknown. The issue predates the T0–T4 scheme (no classification block, no
  `Research Needed` section) and was closed without an implementation. Given that any real change here is a
  cross-file UI/state rework of a surface shared with the Timer page, it behaves like T3 work.

## Current Behavior

### Route, shell, and chrome

- `ProjectManagerPage` is route-lazy (`src/App.tsx:47-49`) and mounted only at `/projects`
  (`src/App.tsx:98`), inside `RequireAuth` → `AuthenticatedShell` → `ErrorBoundary`. There is no `/board`,
  `/projects/:id`, or deep-link route.
- The shell is `div.flex.flex-col.h-screen.overflow-hidden.bg-neutral-950.text-neutral-200.text-xs`
  (`src/App.tsx:190`) containing `TopNav` (`:191`), `UnsyncedBanner` (`:192`), and a
  `flex-1 min-h-0` outlet wrapper (`:193`). `TopNav` is a single wrapping row of links plus `SyncControls`
  and Sign out (`src/App.tsx:232-249`); the PM link is active on `pathname.startsWith("/projects")` (`:235`).
- There is **no page title, breadcrumb, or page-level heading** for the project manager. The toolbar is the
  top chrome. `ProjectManagerPage` does not render a loading or error branch; the only loading UI is the lazy
  chunk fallback (`src/App.tsx:70-74`), and the only error UI is quick-add `quickError` and the Google Calendar
  resume alert.
- Google Calendar OAuth return is consumed at mount and can force-select a pending task
  (`ProjectManagerPage.tsx:27-35`); a failure renders an amber alert row above the toolbar (`:95-100`).

### Page composition and the responsive model

`ProjectManagerPage.tsx:93-237` is a `flex flex-col h-full min-w-0` column:

1. Toolbar — `flex flex-wrap items-center gap-2 px-3 py-2 border-b border-neutral-800 text-xs` (`:101-178`).
2. Body row — `flex flex-1 min-h-0` (`:179`), containing sidebar rail, view area, inspector rail.
3. Sidebar drawer, inspector drawer (both `fixed inset-0 z-40`), `DebugInfo`, `AgentPanel`.

Rails and drawers are chosen in JS, not CSS. `useMediaQuery` (`src/hooks/useMediaQuery.ts:3-15`) supplies
`isLg = (min-width: 1024px)` and `isXl = (min-width: 1280px)` (`ProjectManagerPage.tsx:22-23`):

- `isLg` → inline `<div className="w-64 border-r border-neutral-800 p-2 flex flex-col min-h-0">` sidebar
  (`:180-184`); otherwise a left drawer `w-80 max-w-[85vw]` (`:203-218`) opened by a toolbar `Projects`
  button (`:102-112`).
- `isXl` → inline `<div className="w-80 border-l border-neutral-800 p-2 min-h-0">` inspector (`:197-201`);
  otherwise a right drawer `w-full max-w-md` (`:219-234`) opened by a toolbar `Task details` button
  (`:165-175`) and **auto-opened whenever `selectedTaskId` changes** (`:45-51`).
- Crossing a breakpoint force-closes the corresponding drawer (`:37-43`); drawer open state is local
  `useState`, never persisted.
- The center pane is `flex-1 min-w-0 p-2 overflow-hidden` (`:185`): page-level scrolling is disabled and
  every pane owns its own scroll container.
- Grep over `src/components/ProjectManager/**` finds **no `md:`/`lg:`/`xl:` utilities**; only `sm:` density
  tweaks exist (smaller paddings at ≥640 px, and two list columns hidden below `sm`).

### Toolbar

- Conditional project chip: dot + truncated name, `max-w-[8rem]`, background colour inline
  (`:113-123`).
- Quick add: one text input `flex-1 min-w-[10rem] bg-neutral-900 rounded px-2 py-1.5 sm:py-1` with placeholder
  `Quick add: Title @Project ^YYYY-MM-DD #tag !high` (`:124-137`) plus an `Add` button (`:139-146`). Parsing is
  `quickAddParse` (`src/state/ProjectManagerContext.tsx:124-191`), supporting `@project`, `^YYYY-MM-DD`,
  `#tag`, `!low|medium|high`, `Np`. Missing/invalid project names raise native `alert()` (`:66`, `:73`);
  failures render an inline `role="alert"` span (`:138`).
- Right cluster `ml-auto flex flex-wrap items-center gap-1` (`:147-177`): board-only all/selected-projects
  toggle (`:148-164`, `aria-pressed`, dot `bg-emerald-400` vs `bg-sky-400`), `<xl`-only `Task details` button,
  and `ViewSwitch` (`:176`, `:255-266`) — a two-button segmented control (`List` / `Board`, active
  `bg-neutral-700`, inactive with no hover style).
- Toolbar order changes with view mode: the all-projects toggle only exists in board mode, so the cluster's
  composition shifts when switching views.

### Project sidebar (`ProjectsSidebar.tsx`)

Root `flex h-full flex-col` (`:181`) with no root-level overflow; only the project list scrolls.

- Header (`:182-204`): `Projects` (`text-sm font-semibold`) + subcopy, and a `New Project` / `Cancel` button
  that is `bg-indigo-600 text-white` in create mode-off and `bg-neutral-800` while the form is open.
- Create form (`:205-266`): name input (placeholder `Project name`), eight `COLOR_PRESETS` swatches
  (`:7`, `h-7 w-7 rounded-full`), a custom `<input type="color">`, `Cancel` / `Create Project`.
- Active-project card (`:267-380`): `rounded-lg border border-neutral-800 bg-neutral-900 p-3`, colour dot +
  name + colour picker, workable hours with two custom listbox comboboxes (`ScheduleTimeSelect`,
  `:30-128`, `05:00`–`23:30` in 30-minute steps, 48 options, `z-30` popup, `max-h-44`), a seven-button
  weekday strip (`:318-333`), and a `grid-cols-3` action row `Rename` / `Archive` / `Delete`
  (`bg-red-700`) at `:335-378`. Rename uses `prompt()` (`:340`) and Delete uses `confirm()` (`:369`).
- Search (`:381-398`): local `useState` filter over project names only (not `ui.search`).
- Project list (`:399-460`): each row is a full-width button with dot, name, `done/total` count, and a
  `h-1` progress bar (`bg-neutral-700` track, `bg-neutral-400` fill, inline width). Selection replaces
  `selectedProjectIds` with a single id (`:424`). Archived projects collapse behind a
  `Show/Hide Archived (n)` toggle and render non-interactively (`:443-459`).
- Empty state renders only when there are zero projects (`:400-414`); a search with no matches renders a
  blank list with no message.
- At short viewport heights the non-scrolling header + form + active-project card + search can exceed the
  pane, because only the list has `overflow-y-auto`.

### Board view (`TasksBoardView.tsx`)

- Columns are a hard-coded `const columns: TaskStatus[] = ["Backlog", "Next", "In Progress", "Blocked", "Done"]`
  (`:9`). Column width is a constant `w-56` (`:122`); no resize, collapse, reorder, or per-column add.
- Rail: `flex gap-3 h-full overflow-x-auto app-scrollbar pt-2 pb-2` (`:90`). Five 14 rem columns plus
  `gap-3` total ≈ 1168 px, so the rail scrolls horizontally at any narrower width and there is no vertical
  page scroll (each column body scrolls: `:127`).
- Column (`:111-136`): `bg-neutral-900/40 rounded` + `ring-1 ring-inset ring-neutral-500` while droppable-over;
  header `text-[10px] uppercase tracking-wide` with a count (`:124-126`); body `space-y-2` of cards.
- Card (`:138-182`): `bg-neutral-800 shadow-sm border border-transparent hover:border-neutral-600 text-xs`,
  selected `ring-1 ring-neutral-400`. `onPointerDown` selects the task, so starting a drag also selects it
  (`:155`). Drag handle is a `div` containing `⋮` with `title="Drag"` and no accessible name (`:161-169`).
- Card content (`:184-222`): project dot (inline colour + a `border-black/30` ring), truncated title,
  `PriorityBadge` (red/amber/emerald pill with dot, `:224-253`), due chip (`MM-DD`, red when overdue),
  a `h-1` progress bar (`bg-neutral-700` track, `bg-neutral-400` fill, `workedPomos / estimatePomos`),
  and a `Xm / Yp / Zp` readout. Tags, links, checklist progress, `waiting`, and `relatedTo` are **not**
  surfaced on cards or list rows; tags/links/checklist appear only in the inspector, `waiting` only in the
  inspector (plus Timer/Today), and `relatedTo` nowhere.
- Drag pipeline (`:43-86`): sortable ids are `` `${status}:${task.id}` `` and droppable ids are raw status
  strings; collision is `pointerWithin` else `closestCenter` (`:15-18`); only a `PointerSensor` is registered
  (`:14`) — **no keyboard sensor**, so board reordering is not keyboard-operable. Cross-column drops call
  `moveTaskToStatus(id, status, index)` with an above/below midpoint test (`:59-72`); same-column drops call
  `reorderTasks(...)` using dnd-kit's sortable index (`:73-85`). A `DragOverlay` renders a `w-[13rem]` clone
  with a 200 ms drop animation (`:95-106`).
- Grouping ignores archived tasks (`:29`) but the cross-column index helper `tasksInStatus` filters by status
  only (`:38-41`), so archived tasks can influence insertion indices.
- Empty columns show `0` and a blank scroll region; there is no board-level empty state.

### List view (`TasksListView.tsx`)

- Root is `text-xs divide-y divide-neutral-800` (`:38`): no cards, no table header, no column labels.
- Rows (`:54-81`) are a CSS grid with a hard-coded template `16px minmax(0,1fr) auto auto auto auto`
  (`:57`), `px-3 py-2 hover:bg-neutral-800`, selected `bg-neutral-800` (identical to hover).
  Cells: status checkbox that flips Done ⇄ Backlog (`:59-65`), double-click inline title (`:66`, `:113-139`),
  `StatusChip` and `PriorityChip` native `<select>`s (`:85-111`), due chip `hidden sm:block` (`:69`), and a
  time/pomodoro readout `hidden sm:flex` (`:70-80`).
- Filtering applies only `ui.search` (title substring), the optional `filter` prop, and an OR across **all**
  `selectedProjectIds` (`:10-17`). `statusFilter`, `priorityFilter`, `tagFilter`, `dueFilter`, `sort`, and
  `listGrouping` are **not read here**.
- Empty state (`:18-35`): `EmptyState` titled `No tasks match filters` whose `Clear filters` button body is
  `/* TODO: clear filters */` — a no-op.
- `InlineAddTask` renders above the list only in list mode and only when a project is selected
  (`ProjectManagerPage.tsx:188`, `:268-309`); the board has no equivalent.

### Task inspector (`TaskInspector.tsx`)

One component, three mounts: the XL rail (`ProjectManagerPage.tsx:197-201`), the `<xl` drawer
(`:219-234`), and the Timer page's task-details panel (`src/components/TimerPanel.tsx:1014-1055`, rendered at
`:1048`). Any inspector change therefore alters the Timer surface too.

- No task: `h-full flex items-center justify-center text-xs text-neutral-500` → `Select a task` (`:100`).
- Root `flex flex-col h-full min-h-0 text-xs` (`:105-106`) with no landmark/role/name of its own.
- Header (`:107-168`): `px-4 py-3 border-b bg-neutral-900/30`; title is `InlineEditable`
  (`text-sm font-medium`, double-click to edit, commits on blur, no Enter/Escape, display div not focusable —
  `:364-390`); a wrapping control row of project/status/priority `<select>`s (`:110-129`) and the waiting
  control (segmented `Agent`/`Person` with `aria-pressed`, or a `Waiting` button, plus `Clear waiting`;
  `:130-166`; hidden for Done/archived, `:103`).
- Body (`:169`): `flex-1 min-h-0 app-scrollbar overflow-y-auto px-4 py-4 space-y-5`. Section order:
  `When` (`:170-222`, date input + Today/Tomorrow/Next Week links) → `Estimate & Time`
  (`:223-303`, `w-16` number input, `Spent Nm`, `Start`, and an indigo progress bar computed from
  `timeSpentMinutes / (estimatePomos*25)`) → `Calendar` (`:304-314`, only when a Google Calendar data access
  and app state exist) → `Details` (`:315-324`, textarea + tag editor + links editor) → `Checklist`
  (`:325-332`).
- `Section` (`:348-353`) is a `div` label (`text-[10px] uppercase tracking-wide`) plus content — not a heading
  and not referenced by `aria-labelledby`.
- Footer (`:334-343`): `Created`/`Updated` dates and an `Archive`/`Unarchive Task` button, `bg-neutral-900/30`.
- Everything is inline and writes immediately: there is no save/cancel, no draft task, and `updateTask` stamps
  `updatedAt` on every call (`ProjectManagerContext.tsx:687-695`).
- Checklist (`:475-527`, `ChecklistRows.tsx`, `ChecklistSortable.tsx`): open items, an `<hr>` divider
  (only when both zones are non-empty), done items with `line-through opacity-60`; a lazy-loaded sortable
  surface mounts only when a zone has more than one item (`:15`, `:482`, `:503-507`) with the static rows as
  Suspense fallback. Handles are `⠿` buttons labelled `Reorder {title}` (`ChecklistSortable.tsx:104-113`);
  cross-zone drops are ignored (`:45-49`).
- `GoogleCalendarTaskSection` (`:279-311`) is a nested `rounded border bg-neutral-950/40` sub-card with its own
  status pill, date/time drafts, `Push to Google` / `Resync` / `Unpush`, conflict and error alerts.

### Agent panel and debug strip

- `AgentPanel` renders only when a project is selected (`ProjectManagerPage.tsx:236`). Collapsed it is a
  violet floating pill `fixed bottom-5 right-5 z-40` (`AgentPanel.tsx:578`); expanded it is a
  `fixed bottom-5 right-5 z-40 w-[min(24rem,calc(100vw-2rem))] rounded-2xl border bg-neutral-950/95
  shadow-2xl backdrop-blur` section with a `max-h-[70vh]` scrolling body (`:582-589`). It auto-opens when the
  agent enters `reviewing`/`replanning` (`:258`). It is not a dialog, has no Escape/outside-click dismissal,
  no focus management, and shares `z-40` with both drawers while appearing later in DOM order, so it paints
  above the inspector drawer on narrow screens.
- `DebugInfo` (`ProjectManagerPage.tsx:242-253`) renders unconditionally between the body row and the agent
  panel: `Projects: n`, `Tasks: n`, `SelectedProj: …` in `text-[10px] text-neutral-500` with a top border.

### Sound, loading, and empty-state behavior

- Only `ProjectsSidebar` plays sounds (`useSounds`, `hover`/`pressSide` at `:134`, `:158-165`, `:189-445`);
  the board, list, inspector, and agent panel are silent.
- `EmptyState` (`EmptyState.tsx:8-18`) is used twice (sidebar zero-projects, list no-matches). `Skeletons.tsx`
  exports three skeletons that are **never rendered** — all three imports are commented out
  (`ProjectsSidebar.tsx:4`, `TasksListView.tsx:4`, `TaskInspector.tsx:13`). No PM surface shows a loading
  state while `ProjectManagerProvider` hydrates.

### Design-system precedent in newer pages

The PM surface predates a now-repeated pattern in Todo/Habits/Week/Goals that PM does not follow:

- **Page header band**: `<header className="flex flex-wrap items-center gap-3 border-b border-neutral-800
  bg-neutral-950/80 px-4 py-3 backdrop-blur">` with an `<h1 className="text-base font-semibold">` and a
  `text-[10px] text-neutral-500` subtitle (`TodosPage.tsx:230-234`, `HabitsPage.tsx:149-153`,
  `WeekOverviewPage.tsx:51-55`; Goals uses a larger `text-2xl` title, `GoalsPage.tsx:297-300`). PM has no
  header band and no `<h1>` at all; its toolbar starts immediately at the page root.
- **Centered content container**: `<main className="min-h-0 flex-1 overflow-auto p-4">` wrapping
  `mx-auto max-w-4xl`/`max-w-6xl`/`max-w-5xl` with `space-y-3/4/5` (`TodosPage.tsx:247-249`,
  `HabitsPage.tsx:189-193`, `WeekOverviewPage.tsx:63-64`, `GoalsPage.tsx:317-318`). PM spans the full
  viewport with `p-2` gutters and no max width.
- **Card recipe**: `rounded-lg border border-neutral-800 bg-neutral-900/60 p-3` (`WeekOverviewPage.tsx:71,99,129`,
  `GoalsPage.tsx:333`; `TodaySurface.tsx:48,99` uses `p-2`), with selection expressed as an accent border +
  ring (`TodosPage.tsx:367`, `TrackerRail.tsx:166`). PM uses bare `rounded` + `bg-neutral-800` board cards,
  divided list rows, and neutral ring/fill selection.
- **Metadata pills**: `border-neutral-500/15 bg-neutral-500/[0.08]` (`TodaySurface.tsx:287-293`, the recipe
  `docs/THEME.md` prescribes) versus PM's solid `bg-neutral-700/40` / `bg-neutral-800`.
- **Master-detail rail**: Goals renders `aside … w-64 border-r border-neutral-800 bg-neutral-900/30`
  (`GoalsPage.tsx:295-296`) and splits content with `xl:grid-cols-[minmax(0,1fr)_19rem]` (`:348-352`) —
  structurally close to the PM sidebar/inspector pair, but built with CSS breakpoints rather than JS media
  queries.
- **Modal mechanics**: the Goals mobile drawer implements focus trap, Escape, and focus restore
  (`GoalsPage.tsx:529-569`), and `SwitchSheet` provides the app's shared focus-trapped modal
  (`SwitchSheet.tsx:67-212`). The PM drawers and agent panel do not use either.
- **Empty states**: Todos/Habits use a dashed bordered card (`TodosPage.tsx:280`, `HabitsPage.tsx:258`),
  where PM's `EmptyState` is an unstyled `p-6 opacity-80` block.
- There is no shared `Card`, `PageHeader`, `Section`, or generic `Modal` component (`src/components/ui/` does
  not exist); layout recipes are copied class strings (e.g. `GoalsPage.tsx:41-46`, `ResumeCard.tsx:22`).

## Relevant Files And Entry Points

- `src/App.tsx:47-49` — route-lazy import of the PM page.
- `src/App.tsx:98` — the only PM route (`/projects`), inside the authenticated shell.
- `src/App.tsx:117-124` — `ProjectManagerRoute`, which injects `SupabaseGoogleCalendarDataAccess`.
- `src/App.tsx:190-193` — app shell height/overflow contract the page depends on.
- `src/components/ProjectManager/ProjectManagerPage.tsx:93-237` — full page composition, toolbar, rails, drawers, debug strip, agent panel mount.
- `src/components/ProjectManager/ProjectManagerPage.tsx:22-51` — JS breakpoint model, drawer auto-open/reset.
- `src/components/ProjectManager/ProjectManagerPage.tsx:255-309` — `ViewSwitch` and `InlineAddTask`.
- `src/components/ProjectManager/ProjectsSidebar.tsx:181-460` — sidebar layout, create form, active-project card, search, project list, archived section.
- `src/components/ProjectManager/ProjectsSidebar.tsx:30-128` — the custom `ScheduleTimeSelect` listbox (only Escape-aware control in the PM surface).
- `src/components/ProjectManager/TasksBoardView.tsx:9-108` — columns, drag pipeline, rail, overlay.
- `src/components/ProjectManager/TasksBoardView.tsx:111-253` — column, card, card content, priority badge.
- `src/components/ProjectManager/TasksListView.tsx:7-139` — filters, empty state, row grid, chips, inline title.
- `src/components/ProjectManager/TaskInspector.tsx:100-346` — inspector header, sections, footer.
- `src/components/ProjectManager/TaskInspector.tsx:364-527` — shared inline editor, tag/link editors, checklist.
- `src/components/ProjectManager/ChecklistRows.tsx:4-30` and `ChecklistSortable.tsx:24-117` — checklist zones, divider, sortable rows, announcements.
- `src/components/ProjectManager/AgentPanel.tsx:578-589` — floating pill/panel geometry.
- `src/components/ProjectManager/GoogleCalendarTaskSection.tsx:274-311` — inspector Calendar sub-card.
- `src/components/ProjectManager/EmptyState.tsx:8-18`, `Skeletons.tsx:3-24` — shared empty state, unused skeletons.
- `src/components/TimerPanel.tsx:1014-1055` — second mount of `TaskInspector`; shared blast radius.
- `src/state/types.ts:15` — `TaskStatus` union.
- `src/state/types.ts:42-70` — `PMTask` presentation-relevant fields.
- `src/state/types.ts:96-116` — `ProjectManagerState` including the full `ui` block.
- `src/state/ProjectManagerContext.tsx:43-75` — default state (including a seeded `General` project and default `ui`).
- `src/state/ProjectManagerContext.tsx:83-116` — exported context API.
- `src/state/ProjectManagerContext.tsx:252-354` — hydration, server slice save, local UI persistence.
- `src/state/ProjectManagerContext.tsx:687-799` — task/checklist/order/status mutations and view/filter setters.
- `src/state/ProjectManagerContext.tsx:864-1005` — `normalizeLocalUI` / `normalizeState` validation of the `ui` blob.
- `src/lib/data/StagedDataAccess.ts:469-480` — PM writes go to the local staging store, not the network.
- `supabase/migrations/20260801000000_foundation.sql:39-42,55,77-80` — `pm_state` is one JSONB row per owner with owner-scoped RLS.
- `src/index.css:16-220` — theme-relative palette (neutral ramp + accent mirroring) and `.theme-static`.
- `src/index.css:248-285` — `.app-scrollbar` thin scrollbar utility used by every PM scroll container.
- `docs/THEME.md` — palette conventions, "buttons need an explicit foreground", "don't use raw white/black for UI chrome".
- `src/components/TodosPage.tsx:230-249`, `src/components/HabitsPage.tsx:149-193`, `src/components/WeekOverviewPage.tsx:51-64` — the repeated header band + centered `max-w-*` container + card recipe PM lacks.
- `src/components/GoalsPage.tsx:529-569`, `src/components/SwitchSheet.tsx:67-212` — existing focus-trapped modal/drawer implementations.
- `src/index.css.test.ts:30-78` — pins the light-mode palette mirroring and `.theme-static` scope.
- `e2e/project-manager.spec.ts` and `e2e/responsive.spec.ts:53-87` — the DOM/interaction contracts around this surface.

## Data Flow Or Control Flow

1. `App` mounts `ProjectManagerProvider` inside `AuthenticatedShell` (`src/App.tsx:176`), above all routes, so
   PM state exists before `/projects` is visited.
2. On hydration the provider reads device-local UI preferences from `localStorage["pm_state_v1"]`
   (`ProjectManagerContext.tsx:17`, `:275-284`) and the staged server slice via `data.loadPMState()`
   (`:286-316`), then reconciles: projects/tasks/meta come from the server slice, `ui` stays local, and
   `selectedProjectIds` is filtered against existing projects with a fallback to the first project
   (`:256-273`). With no server state, `buildDefaultState()` supplies a single `General` project
   (`:43-75`).
3. Any state change serialises `{projects, tasks, meta}` and writes it to the staging store
   (`:318-345` → `StagedDataAccess.savePMState`, `:469-475`); UI-only changes write `{ui}` to `pm_state_v1`
   (`:347-354`). Nothing reaches Supabase until an explicit `SyncProvider` sync.
4. `/projects` renders: breakpoint hooks decide rails vs drawers, `selectedProjectIds[0]` becomes
   `activeProjectId` (`ProjectManagerPage.tsx:24`), and the selected view mode picks board vs list.
5. Board: `Object.values(state.tasks)` → filter archived → filter by project when
   `!boardShowAllTasks` → bucket by status → sort by `sortOrder` (`TasksBoardView.tsx:21-37`). A drop calls
   `moveTaskToStatus` (renumbers the whole target column, stamps `updatedAt`) or `reorderTasks` (writes
   `sortOrder` within a status) (`ProjectManagerContext.tsx:742-780`); the state change then re-enters step 3.
6. List: the same collection is filtered by `ui.search` + `selectedProjectIds` (OR semantics) and sorted
   globally by `sortOrder`; cell edits call `updateTask` per keystroke/change.
7. Selecting a task writes `ui.selectedTaskId` (`:737-741`). At `≥xl` the inspector rail re-renders; below
   `xl` the selection effect opens the right drawer (`ProjectManagerPage.tsx:45-51`).
8. Inspector edits call `updateTask` (whole-task merge + `updatedAt`, with waiting/completion invariants
   applied at `ProjectManagerContext.tsx:692-693`). Checklist reorder goes through `reorderChecklist`, which
   is a no-op unless the task is still selected (`:696-705`). `Start` creates/links a timer task and routes
   to `/` (`TaskInspector.tsx:250-285`).
9. Quick add → `quickAddParse` → project lookup by name (native `alert` on miss) → `createTask` →
   `setFilters({selectedTaskId})` (`ProjectManagerPage.tsx:54-91`).
10. UI preferences (view mode, filters, board toggle, selection) persist to `pm_state_v1` and are re-validated
    on read by `normalizeLocalUI` (`ProjectManagerContext.tsx:864-888`), so any new UI-state field needs a
    matching normalisation branch to survive reload.

## Important Contracts And Constraints

- **Status vocabulary and order are hard-coded in several places**: the `TaskStatus` union (`types.ts:15`), the board
  `columns` array (`TasksBoardView.tsx:9`), the list `statuses` constant (`TasksListView.tsx:85`), and the
  inspector `<select>` literals (`TaskInspector.tsx:121`), plus the `normalizeState`/`normalizeLocalUI`
  allow-lists (`ProjectManagerContext.tsx:867`, `:914`). Statuses and column order are not user-configurable.
- **`selectedProjectIds[0]` is the "active project"** everywhere: toolbar chip, sidebar active card, inline add,
  agent panel availability, and board filtering (`ProjectManagerPage.tsx:24`, `TasksBoardView.tsx:19-20`,
  `ProjectsSidebar.tsx:135`). Selection is always written as a one-element array
  (`ProjectsSidebar.tsx:172`, `:424`), even though the type is an array and the list view ORs across all ids.
- **Board and list filter differently today** — board = single project unless `boardShowAllTasks`; list =
  OR across every selected id, plus `ui.search`. Preserving or deliberately unifying this is a product decision.
- **The `ui` block already models filters/sorting that no control writes**: `listGrouping`, `statusFilter`,
  `tagFilter`, `priorityFilter`, `search`, `showArchived`, `sort`, `dueFilter`, `boardShowAllTasks`
  (`types.ts:99-112`). Only `view`, `selectedProjectId`/`selectedTaskId`, `boardShowAllTasks`, and (read-only)
  `search` are consumed. New controls must go through `setFilters`/`setListGrouping` and the normalisers.
- **`pm_state_v1` is device-local and UI-only**; it must not be moved into the staging store or synced
  (AGENTS.md). The staging store deliberately leaves it alone
  (`src/lib/data/staging/LocalStagingStore.ts:31`, asserted in `LocalStagingStore.test.ts:1218-1227`).
- **Server PM state is one whole-row JSONB document per owner** (`pm_state`), so every save rewrites all
  projects/tasks/meta and syncs whole-row. Layout preferences cannot live there without becoming
  cross-device state. The sync RPC applies whole-document last-write-wins gated on
  `excluded.updated_at > public.pm_state.updated_at`
  (`supabase/migrations/20260802010000_staged_sync_rpc.sql:368-378`), and the push plan sends the entire
  `SyncedPMState` whenever it differs.
- **The theme layer remaps the neutral ramp**, so `bg-neutral-950/900/800/700` are canvas/surface/raised/hover
  by role; accent tints (`100-400`) and deep chips (`900-950`) mirror in light mode while solid fills
  (`500-800`) stay absolute. `docs/THEME.md` additionally says not to use raw `white`/`black` for chrome
  (scrims excepted) and that solid accent buttons must carry an explicit foreground.
- **Only ten accent families are light-mode safe**: `emerald, amber, red, indigo, sky, violet, rose, green,
  yellow, fuchsia` are mirrored at the extremes (`src/index.css:66-141`); `blue, purple, teal, cyan, pink,
  orange, lime, slate, zinc, gray, stone` are not remapped and stay dark-tuned. `tailwind.config.js` is inert
  (Tailwind v4 without `@config`) and there is no `@theme` block, so no custom radius/shadow/font tokens exist.
  `src/index.css.test.ts:30-78` asserts the mirroring and the `.theme-static` scope, so palette changes fail
  tests by design.
- **`TaskInspector` is shared with the Timer page** (`TimerPanel.tsx:1048`) and is covered by Timer tests; any
  inspector restyle changes `/` as well as `/projects`.
- **e2e depends on layout-adjacent hooks**: `[data-status]` and `[data-taskid]` on board columns/cards and
  `[title="Drag"]` on the card handle (`TasksBoardView.tsx:121,154,166`; `e2e/project-manager.spec.ts:219-251`),
  `.overflow-y-auto` as the checklist scroll container (`TaskInspector.tsx:169`; `spec.ts:178`),
  `role="separator"` for the checklist divider (`ChecklistRows.tsx:8`; `TaskInspector.test.tsx:114`),
  `aria-label="Reorder {title}"` handles, drawer `role="dialog"` names `Projects`/`Task details`, and the
  `DebugInfo` strings `Projects: n` / `Tasks: n` (`spec.ts:25-26,52`; `responsive.spec.ts:62,76`).
- **PM behavioural invariants** that layout work must not disturb: work start advances status to In Progress
  and clears `waiting` only through `StateSyncBridge`/`src/lib/pm/workStart.ts`; `waiting` is orthogonal to
  status and cleared for Done/archived; `completedAt` is stamped on transition into Done; drag/reorder writes
  `sortOrder` per status; `updatedAt` is stamped by mutations except checklist reorder.
- **`sortOrder` is not always a clean per-column index.** `createTaskLocal` assigns it as the task count in
  that status (`ProjectManagerContext.tsx:586`), `moveTaskToStatus` reindexes only the target column and does
  not compact the source column (`:762-777`), and the agent path calls `reorderTasks` **without**
  `withinStatus` (`src/lib/agent/applyTaskChange.ts:53-56`), so a global mixed-status sequence can be
  written. The board sorts per column by `sortOrder` (`TasksBoardView.tsx:37`) while the list sorts the whole
  collection by the same number (`TasksListView.tsx:36`), so equal values across statuses interleave.
- **Unassigned tasks are invisible while a project is selected.** `ensureMetadataForAppTask` creates PM rows
  with `projectId: null` (`ProjectManagerContext.tsx:714-721`); the list requires a matching `projectId` when
  any project is selected (`TasksListView.tsx:16`) and the board requires equality with `activeProjectId`
  (`TasksBoardView.tsx:30-33`). Default state always selects a project (`:1007-1012`). There is no
  "unassigned" bucket and no archived-task view (`ui.showArchived` has no consumer; the sidebar's archived
  toggle is for projects only).
- **`selectedTaskId` is shared with the Timer page and is not reconciled on load**: `TimerPanel` reads, sets,
  and clears it (`TimerPanel.tsx:256-258`, `:351-391`), while `applyServerState` reconciles only
  `selectedProjectIds` (`ProjectManagerContext.tsx:262-266`), so a stale task id from another account or a
  deleted task can persist.
- **Bundle constraint**: `@dnd-kit` (board and checklist) arrives with the lazy `/projects` chunk; PM code must
  not be pulled into the entry chunk (`src/App.tsx:45-49` comment).

## Existing Tests And Validation

- `src/components/ProjectManager/TaskInspector.test.tsx:111-117` — one row per checklist zone, a
  `role="separator"` divider, no sortable surface or reorder handles until the lazy chunk resolves.
- `...:119-146` — checkbox/add/reorder independence, exact persisted checklist array order, Enter-to-add
  position, zone re-derivation on toggle.
- `...:148-168` — reorder on Done/archived tasks, cross-zone and unknown drops are no-ops, `Updated` text
  unchanged, order survives unmount/remount.
- `...:170-193` — a stale `onDragEnd` from a previous inspector mount must not mutate state.
- `...:196-246` — waiting control names, `aria-pressed`, `since` preservation/clearing, absence for Done/archived.
- `...:249-279` — single `Start` button, disabled while pending, one create on double-click, break path creates
  nothing and logs.
- `src/components/ProjectManager/GoogleCalendarTaskSection.test.tsx` — push/conflict/resync/unpush/reconnect
  flows, exact button names, `role="alert"`/`role="status"` copy, stale-status residue.
- `src/state/ProjectManagerContext.test.tsx:578-653` — `moveTaskToStatus` and `reorderTasks` ordering
  semantics (insert/middle/append) at the state level, not through the DOM.
- `src/state/ProjectManagerContext.test.tsx:273-541` — hydration, `pm_state_v1` legacy restore, staged save
  failures, stale reload, no default seed before bootstrap, server-selection reconciliation.
- `src/state/ProjectManagerContext.test.tsx:655-775` — waiting normalisation, clearing on Done/archive/move.
- `src/state/ProjectManagerContext.test.ts:4-200` — `quickAddParse` and `normalizeState` (including the default
  `General` project and `ui.view === "list"`).
- `src/state/AgentApprovalContext.test.tsx` — the de-facto `AgentPanel` suite (open button, setup copy, mode
  buttons, progress live region, revert/conflict flows).
- `src/lib/pm/*.test.ts` — `checklistOrder`, `completion`, `waiting`, `waitingDuration`, `workStart`,
  `quickAddSession`, `taskGroupCollapseSession`.
- `e2e/project-manager.spec.ts:5-38` — create project, quick add, debug counters, staged-then-sync backend write.
- `e2e/project-manager.spec.ts:40-54` — unknown `@project` warns and creates nothing.
- `e2e/project-manager.spec.ts:56-104` — cross-column drag above a target and onto an empty column, persisted
  `status`/`sortOrder`, layout stable after reload.
- `e2e/project-manager.spec.ts:106-196` — checklist reorder with keyboard, mouse, and touch; scroll-while-
  dragging; persistence; same rows visible in the Timer page inspector.
- `e2e/responsive.spec.ts:53-87` — 375×700: no horizontal overflow, Projects drawer, New Project inside the
  drawer, inspector drawer auto-opens, Close works, reopen via `Task details`.
- `src/index.css.test.ts:30-78` — light-mode palette mirroring, `.theme-static` scope, `color-scheme`, and the
  `index.html` theme bootstrap; palette edits are test-coupled.
- Commands: `pnpm test:unit` (vitest, jsdom; `vitest.config.ts:12-18`), `pnpm test:e2e`
  (`playwright.config.ts`, requires local Supabase), `pnpm test:integration`, `pnpm lint`, `pnpm build`.
  `src/test/setup.ts:16-27` pins `matchMedia` to `matches:false`, so unit tests always render the mobile branch.
- **Not covered**: `ProjectManagerPage`, `ProjectsSidebar`, `TasksListView`, `TasksBoardView`, `EmptyState`,
  `Skeletons`, and `ViewSwitch` have no unit tests at all; no test asserts column widths, rail widths,
  colours, density, dark/light contrast, same-column board reorder, the below-midpoint insertion branch,
  the all-projects toggle, list-view editing, filters, the agent panel geometry, or any desktop-width
  `/projects` render. No visual/screenshot regression suite exists.

## Risks, Edge Cases, And Unknowns

- **The issue's intent is unrecorded.** #4 has no acceptance criteria, no mockups, and its plan lives in a
  ChatGPT conversation not committed to the repo. Any "layout and feel" requirement is therefore new product
  input, not a rediscovered spec.
- **Accessibility gaps in the current feel**: drawers assert `aria-modal="true"` with no focus trap, initial
  focus, focus restore, `inert` background, or Escape handler (`ProjectManagerPage.tsx:203-234`; the only
  Escape listener in the PM surface is the schedule listbox, `ProjectsSidebar.tsx:59`), even though
  `GoalsPage.tsx:529-569` and `SwitchSheet.tsx:67-212` already implement that pattern in this app;
  `aria-controls` points
  at ids that only exist while open (`:107`, `:170`); the board is pointer-only (no keyboard sensor,
  `TasksBoardView.tsx:14`) and its cards are clickable `div`s; the list checkbox has no label; the inspector
  has no heading/landmark; title editing is double-click-only; tag/link remove buttons have no accessible name;
  checkboxes are unstyled with no visible focus ring.
- **Nested scroll/overflow model is brittle**: page `overflow-hidden`, five independent scroll containers
  (board rail, each column body, list wrapper, sidebar list, inspector body), and a sidebar whose non-scrolling
  header can overflow at short heights (`ProjectsSidebar.tsx:181-399`). The e2e checklist drag test locates the
  scroll area by `.overflow-y-auto` filtered to the element containing the drag handle and taking `.last()`
  (`e2e/project-manager.spec.ts:178`), so adding another matching ancestor changes what it grabs.
- **Overlay stacking**: `AgentPanel` (fixed, `z-40`), the two drawers (`fixed`, `z-40`), the Timer details
  panel (`max-md:z-40`), and the schedule listbox (`z-30`) share a small z-index range; DOM order currently
  decides who wins. Nothing tests it.
- **Duplicated logic that a redesign will touch in multiple places**: `InlineEditable` exists twice
  (`TaskInspector.tsx:364-390`, `TasksListView.tsx:113-139`); the status list in four files; the priority list
  three times; progress bars twice with different formulas and colours
  (`TaskInspector.tsx:287-302` indigo, `TasksBoardView.tsx:209-213` neutral, `ProjectsSidebar.tsx:437-439`
  neutral); drawer chrome three times (`ProjectManagerPage.tsx:203-218`, `:219-234`, `App.tsx:286-303`).
- **Surface palette drifts by pane**: sidebar uses indigo primaries (`ProjectsSidebar.tsx:191,259,327`), the
  inspector indigo progress (`TaskInspector.tsx:290`), the agent panel violet (`AgentPanel.tsx:578,582`), the
  calendar section violet/amber/emerald (`GoogleCalendarTaskSection.tsx:280-311`), and the board/list are
  neutral-only. Four card/surface recipes coexist: `bg-neutral-800` board cards, `bg-neutral-900/40` board
  columns, `bg-neutral-900/30` inspector header/footer, and `bg-neutral-900` sidebar cards.
- **Dead or misleading UI**: no-op `Clear filters` (`TasksListView.tsx:24-31`), unused skeletons, unused
  `InspectorSkeleton` import, `committingRef` written but never read (`TaskInspector.tsx:38,69,83-85`), the
  always-on `DebugInfo` strip which e2e asserts by text, archived projects rendered as non-clickable `<div>`s
  (`ProjectsSidebar.tsx:450-455`), and `Project.sortOrder` persisted but never used to order projects
  (`ProjectsSidebar.tsx:138-140` renders insertion order). `archiveProject`, `ensureProjectByName`,
  `setListGrouping`, and `refreshPM` are exported but have no UI caller.
- **`pm_state_v1` is a global, not owner-scoped, key**: it is never cleared on sign-out or owner change
  (`src/App.tsx:155-164` resets only the session-only Timer stores), and there is no `storage` listener for it,
  so two tabs can hold divergent UI preferences and a stale `selectedTaskId`/selection can survive an account
  switch.
- **The "next task" top pick is not driven by status column order.** `rankWhatsNext`
  (`src/lib/whatsNext.ts:226-250,299-300`) ranks by priority, due date, remaining pomodoros, then
  `sortOrder`/title/id, and treats `Backlog` and `Next` as equally eligible; column order is not an input.
  (Open issue #224 asks for project status column order to be included, which confirms it is not implemented.)
- **`reorderTasks` mutates task objects in place** (`ProjectManagerContext.tsx:745-751` writes
  `t.sortOrder`/`t.updatedAt` on objects taken from a shallow copy) — state identity changes only via the new
  `tasks` map. Any layout/memoisation work must not assume immutable task objects from this path.
- **`moveTaskToStatus` renumbers all non-archived-or-archived siblings** in the target status
  (`:762-777` filters by status only), and the board's `tasksInStatus` does the same (`TasksBoardView.tsx:38-41`),
  so archived tasks can influence drop indices invisibly.
- **Adding filter/sort controls means extending persisted UI state**: `normalizeLocalUI`
  (`ProjectManagerContext.tsx:864-888`) and `normalizeState`'s `ui` branch (`:971-1005`) silently fall back to
  defaults for unknown values, so new fields must be added in both places or they reset on reload.
- **Native blocking dialogs**: `prompt()` for rename and `confirm()` for delete (`ProjectsSidebar.tsx:340,369`)
  are the only project-rename/delete affordances, and e2e's missing-project test installs a `dialog` handler
  (`project-manager.spec.ts:44`) — a redesign that replaces alerts must update that expectation.
- **Mobile board is a horizontal scroller of 14 rem columns** with the inspector drawer overlaying it and the
  agent pill on top; `responsive.spec.ts:53-87` asserts only "no horizontal document overflow", which the
  horizontal rail satisfies while individual columns may still be clipped.
- **Unit tests always run the mobile branch** because `matchMedia` is stubbed to `false` (`src/test/setup.ts:16-27`);
  desktop-only layout regressions cannot be caught by the component tests as configured.
- Unknowns to resolve before requirements: whether #4 intends a visual refresh only or also new information
  architecture (grouping, filters, calendar/timeline views); whether the desktop rails should stay fixed-width;
  whether `listGrouping`/`sort`/`dueFilter` are meant to ship as controls (they have no consumers today);
  whether the agent panel should dock rather than float; whether the debug strip is intended to remain; and
  whether the Timer page's inspector mount is in scope.

## Downstream Guidance

- Requirements should account for: the absence of any recorded acceptance criteria for #4 (scope must be
  stated explicitly rather than inferred); the fixed status vocabulary/order and the `selectedProjectIds[0]`
  active-project model; the device-local, unsynced nature of `pm_state_v1` and the whole-row `pm_state` JSONB;
  the shared `TaskInspector` used by both `/projects` and `/`; the theme rule that colour must be expressed
  through the remapped neutral/accent utilities (and only the ten mirrored accent families are light-mode
  safe); and the e2e hooks (`data-status`, `data-taskid`,
  `[title="Drag"]`, `.overflow-y-auto`, `role="separator"`, drawer dialog names, `DebugInfo` counters) that
  currently function as the only layout contract.
- Planning should consider: the four-pane render path with JS breakpoints (`isLg` 1024, `isXl` 1280) and two
  overlay drawers; the five independent scroll containers and the z-40 overlay cluster; the duplicated
  status/priority/editor/progress patterns that a consistent "feel" would need to reconcile; the established
  header-band / centered-container / `rounded-lg border bg-neutral-900/60` card / accent-ring selection
  recipes in Todos, Habits, Week, Goals and Today that PM does not currently follow; the existing
  focus-trapped modal implementations in `GoalsPage` and `SwitchSheet`; the unreachable
  `ui` filter/sort fields and the two normalisation functions they would have to pass through; the two
  existing empty states and the absence of any rendered loading skeleton; and validation via
  `pnpm test:unit`, `pnpm test:e2e` (needs local Supabase), `pnpm lint`, and `pnpm build`, noting that
  component tests only exercise the mobile branch and that `src/index.css.test.ts` pins the palette.
- Do not include: new persisted keys or synced layout preferences (would need an AGENTS.md exception and would
  fight the whole-row `pm_state` model); changes to status semantics, work-start/waiting/completion invariants,
  or `pm_state_v1` scope; re-introducing a per-task partial-resume or per-pane collapse map; moving `@dnd-kit`
  or other PM-only dependencies into the entry chunk; and opportunistic refactors of the Timer page or the
  Goals/Habits surfaces just because they share utilities.
