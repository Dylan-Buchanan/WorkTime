# Architecture

Standing rules for how WorkTime is built. Domain terms are defined in `GLOSSARY.md`.

## Desktop and auth

- The browser PWA and Tauri webview share the Supabase-backed React app and authenticated routes. Application data goes through the frontend Supabase data access layer and timer behavior lives in the TypeScript engine.
- `src-tauri/` is the native startup shell and plugin configuration. Retain only the opener and notification plugins. Keep application data out of native `invoke` commands and native file paths.
- Mount `DataProvider`, `AppStateProvider`, `ProjectManagerProvider`, and `StateSyncBridge` inside the authenticated route shell. Public auth pages must never trigger authenticated data reads.
- Preserve the `notifyNow` entry point in `src/state/AppStateContext.tsx` and its Web Notification fallback.

## Timer and energy

- `src/lib/engine/` is the timer and task source of truth. Keep it pure. Supply timestamps and IDs through command inputs and leave I/O and network access outside the engine. Update its TypeScript tests whenever timer or task semantics change.
- A Work period has a fixed wall-clock span identified by `window_started_at`. Switching tasks joins that Work period and gives its remainder to the new task as a new Slice. Keep per-task partial resume state out of the engine. The `inProgressPomodoros` map is retired.
- Each Slice has a log row with a nullable `work_window_id`. The Today summary counts Work periods.
- Only the `StateSyncBridge` work-start observer (`src/lib/pm/workStart.ts`) moves a Backlog or Next Task to In Progress and clears `PMTask.waiting` on work start.
- Only `AppStateContext` command wrappers publish leave and enter transitions through `subscribeTimerTransitions`. Keep state diffs out of transition detection. Refresh, hydration, reconciliation, and natural Work completion stay silent. A locally applied break completion can publish an enter transition with reason `break-end` when it starts the next Work period. See `src/state/timerTransitions.ts`.
- `src/lib/energy/` contains the pure energy rules. `src/state/EnergyContext.tsx` owns start-time row creation through timer transitions and `setRating`. Reconciliation-driven starts get no energy row.

## Projected finish

The Timer page's **Projected finish** is worked out live on every render and is never stored. Its rules live in `src/lib/projectedFinish.ts`.

- **Busy time** and **Schedule item** blocks are unavailable time, not minutes added to the finish; overlapping unavailable time is counted once.
- Work goes into the free time inside **Working hours** and the **Project**'s workable hours. Due and overdue work goes first, then flexible work, ordered so work whose hours close soonest is placed first. A **Task** with no **Project** counts every day of the week, although the Week calendar plans it only Monday to Friday.
- The finish never passes **End of day**. Work that does not fit is reported as leftover due work periods in the amber warning, and a Work period may split only into pieces of at least 10 minutes.
- The card reads its meetings only from the shared **Busy time** source for today's **Working hours** window. A failed read keeps the last known **Busy time**; when a calendar is connected and nothing is usable, the card shows "Meetings not included".

## Goals and decks

- `src/components/GoalsPage.tsx` and `src/components/goals/` own the UI. Keep Goals, deck, evidence, and Goal tracker file logic in the pure layer under `src/lib/goals/`, alongside its unit tests. Browser export adapters also live under `src/lib/goals/`.
- Load browser-only `pptxgenjs` with a function-local dynamic import in the deck renderer. Keep it out of the entry chunk and out of static imports from `GoalsPage` and `DeckPreview`.
- Goal tracker file import always creates a new tracker with fresh IDs. Write `lastBuiltPeriodStart` only through `stampBuiltPeriod` after successful download initiation.
- A Goal tracker's Cadence and Cadence anchor change only through `changeTrackerCadence` (the **This period** editor); `updateTracker` rejects them. The remap logic is `src/lib/goals/cadenceEdit.ts`: the preview and the save run the same `planCadenceRemap`, and `resolveCadenceRemap` follows [ADR 0003](adr/0003-remap-check-ins-on-cadence-change.md). The save writes the Cadence, the Check-in moves, merges and deletes, and a cleared Built period in one `applyGoalCadenceEdit` call. That is the only path that moves `lastBuiltPeriodStart` backwards.
- A staged Cadence change on a tracker the server already holds is marked in `goalCadenceEdits`. Sync sends it through `apply_goal_cadence_edit` before the pull, as one operation checked against the reviewed Last-synced Check-ins (`src/lib/data/sync/cadenceEdits.ts`). If the server's Check-ins changed, nothing is written: the tracker and its Check-ins return to their Last-synced copies, the proposal is kept in `goalCadenceReviews` for the user to review again, and the rest of the sync continues. Check-in deletes exist only on this path; the per-record push still refuses goal tombstones.
- A Built period belongs to the Cadence and anchor it was built on. The pull merge and `apply_staged_sync` keep the later Built period only between rows on the same grid, and a Cadence change from another Surface replaces a local row's grid and Built period.

## Week overview

The **Week overview** is a live projection, not stored reservations: every render recomputes the **Work blocks** from current state, following [ADR 0004](adr/0004-week-calendar-is-a-live-projection.md). The engine is `src/lib/engine/weekPlan.ts`, and the page gathers its data in `src/components/weekOverview/useWeekPlan.ts`.

- **Busy time** from timed calendar events and **Schedule item** blocks are anchors placed first, as are pinned Work blocks from pushed Google Calendar events and the running **Work period**.
- Every Google Calendar read goes through the shared cached source (`src/lib/calendar/calendarCache.ts`), so the plan, the Pet page, the agent and the integration card see the same events and keep working when a refresh fails. The cache is Surface-local; see Local storage.
- The Pet page, the Timer page's projected finish, and the Week calendar share one **Schedule item** occurrence projection (`src/lib/pets/projection.ts`), so they agree on when items block time.
- Tasks then take the earliest free time in the overlap of **Working hours** and the Project's workable hours, in **Week order** from `sortTasksForWeek`.
- Invalid stored **Working hours** (not `HH:MM`, or not ending after they start) fall back to one shared 09:00–17:00 window for both Pet and Week placement, never an empty day.
- Breaks count as occupied time. A **Work period** may split across gaps, days, or the end of workable hours, and each piece is at least 10 minutes.
- **Blocked**, **Waiting**, and prerequisite-blocked Tasks go to the Unplaced tray.
- The plan stops 13 weeks after the current week.

## What's next

**What's next** ranks eligible **Tasks** in `src/lib/whatsNext.ts`; the Switch sheet shows the result.

- **Tasks** that can be worked on now come first: no **Project**, or the reference time is inside the **Project**'s workable hours with at least 10 minutes left before they close. Closed **Project** hours lower a **Task**'s rank; they never hide or exclude it, and **Projects** not workable on the day stay excluded. **Busy time** affects every **Task** equally, so it never changes the order.
- Then **Project** group: **Projects** with a **Project priority** (lower goes first), then **Projects** without one, then no **Project**. Between **Projects**, fewer total remaining **Work periods** goes first, then the lower **Project** id.
- Within a **Project**, **Status** runs In Progress, Next, Backlog, then **Manual order** (`compareManualOrder`). **Tasks** with no **Project** skip **Manual order** and compare by **Status**, due date, **Task** priority, remaining **Work periods**, title, and id.
- The **Top pick** is the first candidate with an **Estimate**. The **Quick win** stays in the first remaining candidate's **Project** group and takes its smallest remaining **Work periods**, ignoring **Status** and **Manual order**; no-**Project** **Tasks** form one last group. **Next up** is the first remaining estimated **Task** that is High priority or due by the end of this week.
- Other options keep the continuation order, including Backlog-first **Status** and un-estimated **Tasks** last.

## Project Manager

- The timer page Task panel's **Relevance** order lives in `src/lib/pm/taskPanelRelevance.ts`: within a **Project** it orders **Waiting**, In Progress, Next, Backlog, Tasks with no **Status**, **Blocked**, and **Done**, breaking ties with **Manual order**. **Project** groups put workable-now first using `isProjectWorkableNow` in `src/lib/projectSchedule.ts`, the one workable-now rule shared with **What's next**, then lower **Project priority** (blank and **Archived** last), fewer remaining **Work periods**, and lower **Project** id. A **Project arrangement** keeps its saved positions, and a **Project** placed by hand never moves because of its hours or priority; one arrow press saves the place of every **Project** in the list, and the automatic order stays off for all of them until the arrangement is reset. "No project" follows the same rules, including **Manual order** (unlike **What's next**), and stays last. An **Off hours** **Project** shows a moon with its workable days and hours under **Relevance** only.
- A **Task**'s **Task link** to its timer Task is part of the Task. Repair a missing or stale link by matching Project, normalised title, and creation day: exactly one match links silently, and zero or several matches go to the duplicate review instead of creating a Task.
- Duplicate resolution is a user action only; no load, sync, merge, or repair path merges, archives, or deletes a duplicate. Resolving folds the retired Task's Project Manager metadata into the keeper and leaves the retired Task **Archived**. Its log rows stay with it because log rows are immutable, and the Archived view is the undo. Recommend the Task with more work history, but the user's choice always wins.
- The duplicate review is a list in the Project Manager, not a prompt; it never blocks a sync or an edit.
- **Manual order** is `compareManualOrder`: `sortOrder` ascending, then `createdAt` ascending, then `id` ascending, using `<` and `>`. A **Status** change without a drag, and a new **Task**, take `bottomPosition` and write only that **Task**.

## Local storage

The frontend-owned, per-owner staging store (`worktime:staging:v1:*`, implemented in `src/lib/data/staging/`) is the only general application-data persistence exception. It holds only the owner's local app and Project Manager state plus sync metadata. Keep the store in frontend localStorage and keep the UI-only `pm_state_v1` state and GoTrue `sb-...-auth-token` key outside it.

The agent's pre-workflow snapshot (`worktime:agent:projectSnapshot:v1`) is a Surface-local undo exception. Its completed Start-of-Day handoff (`worktime:agent:startOfDayPlan:v1`) is a Surface-local exception for End-of-Day comparison. Both stay outside sync.

Keep these Surface-local keys outside sync, `Settings`, and the staging store.

| Purpose | Key | Implementation |
| --- | --- | --- |
| Appearance preference | `worktime:theme:v1` | `src/lib/theme/` |
| **Palette** | `worktime:palette:v1` | `src/lib/theme/palette.ts` |
| **Seasonal theme** choice | `worktime:seasonal:v1` | `src/lib/theme/seasonal.ts` |
| Artwork, **Scene** style, and Motion | `worktime:artwork:v1` | `src/lib/seasonalScenes/artworkPreference.ts` |
| **Seasonal theme** announcement dates | `worktime:seasonal-announced:v1` | `src/lib/theme/seasonalAnnouncements.ts` |
| Resume note | `worktime:resume:v1` | `src/lib/resume/` |
| Sound preference | `worktime:sound:v1` | `src/lib/sound/` |
| Aging to-do banner dismissals | `worktime:todo-banner:v1` | `src/lib/todos/agingTodoDismissals.ts` |
| Timer panel project-group order | `worktime:task-panel-project-order:v1` | `src/lib/pm/taskPanelProjectOrder.ts` |
| Timer page panel visibility | `worktime:timer-panels:v1` | `src/lib/timerPage/` |
| Google Calendar busy time and events cache | `worktime:calendar-cache:v1` | `src/lib/calendar/calendarCache.ts` |

## Sync

### Pending items and Edit times

- One rule decides what is pending: a record is a **Pending item** if, and only if, the next sync would send it. The badge and the upload share that rule.
- A finished **Work period** the server hasn't confirmed counts as one **Pending item** until it does. Its task, log and timer changes are not counted separately. A running or paused timer never counts.
- A pending full wipe counts as one, plus each record it carries (habits, to-dos, pets, goals, **Project Manager**).
- **Edit times** use one format: UTC ending in `Z` with six decimal places. Downloaded times are converted once when stored, and comparisons are between moments, never strings.
- Before the first sync, show no count and the status "Not synced yet". The unsynced-data banner and the desktop close warning use a separate "has unsynced work" check instead of the count.
- During a sync the badge only adds: it holds the records pending when the sync started plus records edited since, then shows the real count when the sync ends. An edit that removes pending work can leave it one high until the sync ends.

### Upload and merge

- The upload function saves each record on its own. It reports two lists: rejected as older (no warning, merged on the next sync) and failed (named warning). Only accepted records advance the **Last-synced copy**. Checks that apply to the whole upload still fail the sync.
- Outside the **Project Manager**, record rows merge field by field, on top of the latest stored record: different fields both survive, and the same field goes to the later **Edit time**.
- **Settings** and the **Timer** state stay whole-value last-write-wins: when another **Surface** saved a newer copy, the newer copy wins. Each **Project** and **Task** in the **Project Manager** merges on its own **Edit time**, per [ADR 0005](adr/0005-project-manager-merges-per-task-and-project.md): Project Manager state is stored per record like the other lists, and the `{projects, tasks, meta}` document exists only in memory.
- Editing a record another **Surface** just deleted brings it back: the newer action wins.
- After a cross-**Surface** **Task** edit, deriving a changed title stages only that **Task** in the **Project Manager**. Auto-sync clears the **Pending item** when the account accepts it.
- No backward compatibility with older installed desktop apps is needed. Database functions may change signatures freely.

### List saves

- Habits, to-dos, pets, goals and other lists save a batch of record changes: records to add or update, and records to delete (a parent's delete includes its completions). The batch is applied all at once against the latest stored data.
- An edit sends only its changed fields. Whole-list save methods do not exist; do not reintroduce them.
- If a save fails, the list reloads from stored data and the existing error shows. The failed edit is not resent; the user redoes it.
- Reordering saves exactly the records whose position number changed. Positions stay whole numbers. Equal positions from concurrent reorders sort by creation time everywhere.

### Auto-sync

- **Auto-sync** runs:
  - 30 s after the last local change, restarted by each change, with a 2-minute ceiling.
  - Every 10 minutes while the page is visible. Visibility is the page's own state; there is no tray, and a minimized desktop window that still reports visible keeps the 10-minute sync (accepted).
  - When the connection returns.
  - As a follow-up when a local edit happened during a sync.
  - On the existing triggers: startup, focus, becoming visible, and close.
- Sync writes, and changes arriving from other tabs, never start or restart the debounce.
- A browser-wide lock means two tabs never sync at once: an automatic sync skips while another tab holds the lock; a manual sync waits, then runs.
- Requests have fixed limits: 20 s for every Supabase request, except `/functions/v1/` Edge Function calls (integrations and invite-signup), which get 2 minutes. Running out counts as a brief network problem.
- Cloudflare 521, 522, 523, 524 and 530 responses from PostgREST are transport failures, retried quietly like 502/503/504/520; offline still wins.
- **Auto-sync** retries brief network errors and timeouts at about 5 s, 30 s and 2 min, silently. An expired login token triggers a session refresh. Offline shows the muted "Offline — will sync when reconnected" and stops retries until reconnect.
- "Sync failed" shows immediately for a manual sync, and for **Auto-sync** only once retries run out. It stays until the next successful sync; ordinary triggers keep trying.
- Closing the app or pressing Sync data cancels a waiting retry and syncs immediately.
- A sync whose push succeeded but whose timer-completion step failed shows amber "Synced. A finished Work period couldn't be confirmed yet and will retry.", updates the badge, and keeps 1 **Pending item**.

### Behind and taking the account source of truth

- A **Surface** is **Behind** when the account's last change is later than its last pull; its own push advances the last pull, so the last writer is never **Behind**.
- Only being **Behind** locks editing synced data: while a **Behind** Surface pulls, synced data stays unavailable until the pull succeeds. Ordinary **Auto-sync** on a current Surface never locks, because being offline is not being **Behind** and cannot be known. A failed pull unlocks and reports "may be behind" instead of leaving the app locked.
- The sync bar's notice is the entry point, never a prompt; nothing blocks on the user's answer. **Take the account source of truth** is the only discard action: one press discards every **Staged change** and pulls fresh, with no typed confirmation. **Delete Changes** is removed, not hidden.
