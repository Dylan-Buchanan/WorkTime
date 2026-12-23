Summary: This repository implements a cross-platform Pomodoro-style time tracker with a Project Manager, task syncing, Goals, analytics, sounds, Supabase-backed data, and native integrations.

# WorkTime — Features & Workflows 🔧

## Overview

**WorkTime** is a Tauri + React + TypeScript desktop/web app for Pomodoro-style time tracking with integrated **Project Manager**, **Tasks**, **Goals**, **Analytics**, **Settings**, and **notifications/sounds**.

---

## Main UI pages & components 🔭

-   **Timer** — `src/components/TimerPanel.tsx` (main timer controls, start/pause/stop, task association)
-   **Task panel & sidebar** — `src/components/TaskPanel.tsx`, `src/components/ProjectManager/ProjectsSidebar.tsx` (quick add tasks, select active task; the timer page Task list defaults to Relevance, ordering each Project by Waiting, In Progress, Next, Backlog, no Status, Blocked, Done and Project groups by workable-now, Project priority, fewer remaining Work periods, and Project id, with a moon tooltip for Off hours Projects; a "Reset order" button appears beside the Sort menu while a saved Project arrangement exists, clearing it for every sort without changing the chosen sort or collapsed groups)
-   **Project Manager** — `src/components/ProjectManager/*` (includes `ProjectManagerPage.tsx`, `TasksBoardView.tsx`, `TasksListView.tsx`, `TaskInspector.tsx`)
-   **Analytics** — `src/components/AnalyticsPage.tsx` (charts and metrics powered by `recharts`)
-   **Goals** — `src/components/GoalsPage.tsx`, `src/components/goals/*` (trackers, period check-ins, deck preview, PowerPoint and tracker exports)
-   **Settings** — `src/components/SettingsPanel.tsx` (reset, preferences, agent BYOK key)
-   **Hooks & assets** — `src/hooks/useSounds.ts`, `src/assets/audio/`

---

## State & integration 🔗

-   Global app state & timer logic: `src/state/AppStateContext.tsx`
-   Project Manager state & APIs: `src/state/ProjectManagerContext.tsx`
-   Sync bridge: `src/state/StateSyncBridge.tsx` (propagates PM changes to persistence and task targets)
-   Application data: frontend-owned staging and Supabase sync through `src/lib/data/`, including goal trackers, goals, and check-ins; duplicate check-ins for the same goal and period reconcile, and the latest built-period marker never moves backwards except when a Cadence change resets it
-   Native shell: `src-tauri/` (Rust `main.rs`, `lib.rs`, `tauri.conf.json`) — only the opener and notification plugins; no native application-data path

---

## Features (with implementation hints) 🧩

-   **Pomodoro timer** (start/pause/stop, Work period logging) — `TimerPanel.tsx`, `AppStateContext.tsx`
-   **Projects & Tasks management** (create, board/list views, edit metadata) — `ProjectManager/*`
-   **Task estimate & sync** between PM and underlying task store — `StateSyncBridge.tsx`, `ProjectManagerContext.tsx`
-   **Analytics & reports** (time distribution, trends, filters) — `AnalyticsPage.tsx`
-   **Settings & reset** — `SettingsPanel.tsx`
-   **Agent BYOK settings** — `src/lib/agent/` and `SettingsPanel.tsx`; the frontend-only key uses the intentional `worktime:agent:apiKey` localStorage exception, while the selected OpenAI/DeepSeek provider uses `worktime:agent:provider`. Both are entered/configured separately in PWA and Tauri.
-   **Agent workflow undo snapshot** — `worktime:agent:projectSnapshot:v1` is an intentional surface-local localStorage exception outside the synced staging store. It keeps only the latest selected-project pre-workflow task snapshot for manual revert; deployed PWA and Tauri surfaces retain separate copies by origin.
-   **Sounds & notifications** — `useSounds.ts`, `@tauri-apps/plugin-notification`
-   **GitHub integration status & disconnect** — `GithubIntegrationCard.tsx` shows Connected, Needs reconnecting (GitHub rejected the stored token; Reconnect restarts OAuth), or Unverified (GitHub unreachable; Retry), using repository enumeration as the live check. Disconnect confirms, then the `github-oauth-exchange` `disconnect` action revokes the OAuth grant at GitHub and deletes the stored connection; `SupabaseGitHubDataAccess.disconnect()` re-reads settings to verify removal
-   **Hidden repositories** — each repository row in `GithubIntegrationCard.tsx` can be hidden and unhidden (with Undo after a hide). A Hidden repository is left out of the repository list, select-all, bulk sync, per-row Sync, and the External issue attach picker, while its selection and options are kept. The header shows "Hidden repositories (n)" with a page-local show-hidden toggle (off on every load) that reveals hidden repositories in their own section. The flag is the synced `github_repos.is_hidden` column, so it applies on every Surface
-   **Dev sample data** — `dev-data/data.json`

---

## Primary user workflows 🔁

1. **Create a project & add tasks**
    - Open Project Manager → Create project (`ProjectManagerPage.tsx`) → Add tasks (board/list) → task appears in PM state and sidebar
2. **Start a Work period**
    - Select a task in the sidebar → Start timer (`TimerPanel.tsx`) → the Work period completes and logs through frontend staging and Supabase sync
3. **Sync estimates / keep metadata consistent**
    - Edit a task estimate → `StateSyncBridge.tsx` propagates change → staged data and Supabase sync updated
4. **Inspect productivity**
    - Navigate to Analytics → apply filters → review charts and metrics (`AnalyticsPage.tsx`)

---

## Goals

-   **Trackers & cadence** — Group goals in a named tracker with a purpose, color, and every-n-weeks or monthly-weekday cadence. Periods follow an anchored local-date grid. Open **This period** to change an active tracker's Cadence or Cadence anchor: the editor previews the revised first and current Periods, moves saved Check-ins onto them, and asks you to move or discard Check-ins before the new first Period and to pick one Check-in (or **Keep all**) when several land in the same Period. Archive and reactivate trackers while keeping their goals and history; goals can be active, achieved, or dropped.
-   **Period check-ins** — Use the wizard to record an On track / At risk / Blocked Goal health, Did, Current, Planned items with optional due dates, focus, and a miss reason. “Did not do” compares earlier planned items with the current Did entries rather than adding a separate completion field.
-   **Project evidence** — Link a goal to a project to review completed-task suggestions with accept/reject checkboxes and a period hours rollup. Accepted evidence task IDs are saved with the check-in. Evidence is best effort: only tasks finalized through the timer are visible. For the open period, a fill button beside Current copies the project’s In Progress task titles into the field on demand, replacing whatever is there; past and future periods never offer today’s titles.
-   **Review decks** — Build a deck for the most recent completed period and preview it in the app. Dense content slides automatically continue onto numbered parts in the preview and PowerPoint export. Reorder Recaps, hide slides, edit text and speaker notes, or move Recaps to the Appendix. Thin-content warnings help identify gaps. Preview edits stay in memory for that deck build.
-   **PowerPoint export** — Download a `.pptx` with editable text, chart images, and speaker notes including suggested speaking seconds. The tracker is marked built only after download initiation succeeds. Export generation loads on demand in the browser/webview. Installed WebView2 download and editable text in PowerPoint were human-verified on 2026-11-01.
-   **Portable trackers** — Export tracker and goal definitions to a dated `goals-<tracker>-<YYYY-MM-DD>.json` download, then review an import before creating a new tracker and goals with fresh IDs. Version 2 matches project names locally, ignoring case and preserving whitespace. Archived projects count toward a match. The review flags names with zero or multiple local matches. An unresolved tracker project is cleared, and an unresolved goal override falls back to the tracker. Version 1 files must be re-exported with the current app. Check-in history, evidence selections, build markers, and current metric progress are not transferred.

---

## Waiting and task switching

-   **Fixed Work period** — A Work period is a fixed wall-clock span. Switching to another task partway through hands the remainder to the new task as a new Slice instead of restarting the timer; starting work on another task joins a live Work period, while a break still refuses. The per-task partial-progress resume map is retired. The discard button is now labelled “End focus”.
-   **Automatic In Progress** — Starting work on a Backlog or Next task moves it to In Progress from every start path.
-   **Waiting state** — A task can be marked Waiting on an agent or a person from the TaskInspector Waiting toggle. Waiting is separate from status, and clears when the task is marked Done, archived, or becomes the active task.
-   **Waiting indicators** — The timer pill shows a WAITING · AGENT / PERSON badge with an × to clear it. Task lists and Today show waiting dots, and waiting tasks are pinned to the top of Today. The timer page Task list also shows a red Blocked dot on every Blocked row, in place of the Waiting dot when both apply.
-   **What's next** — A ranking suggests a **Top pick**, a **Quick win**, and **Next up**, with other options listed below. Workable-now Tasks come first (closed Project hours lower a Task's rank but never hide or exclude it). Then Project priority, Status (In Progress, Next, Backlog), and Manual order decide; Tasks with no Project come last and compare by Status, due date, Task priority, remaining Work periods, title, and id. The Quick win stays in the first remaining Project group and picks its smallest Task, ignoring Status and Manual order; Next up is the first remaining estimated Task that is High priority or due by the end of this week.
-   **Switch and Waiting sheet** — The timer page's Switch and Waiting buttons open an overlay sheet that hands the running Work period to another task in two clicks.
-   **Hideable timer panels** — Two controls beside the Timer / Quick add switch hide the projected-finish card (labelled "Projected finish") and the Today work view independently. The choice is stored per browser in the surface-local, unsynced `worktime:timer-panels:v1` key, so a fresh profile shows both blocks.
-   **Work-period-aware logs** — Work period logs (one row per Slice) carry a `work_window_id` (migration `20261108000000_log_work_window_id.sql`), and the Today summary counts Work periods rather than Slices.
-   **Upgrade note** — Users with a saved partial Work period resume position lose only that resume position on upgrade (staging schema v10). Work periods already credited are untouched. The Today summary now counts a switched Work period once.

---

## Projected finish

-   **Daily card** — The Timer page's Projected finish card answers when today's work will really be done, using the shared `projectFinish` rules from `src/lib/projectedFinish.ts`. It is worked out live and never stored.
-   **Meetings and Schedule items** — Google Calendar **Busy time** and pet **Schedule item** blocks are unavailable time, not added minutes. Overlapping blocks count once, a Work period splits only into pieces of at least 10 minutes, and breaks are cut short by unavailable time. Only Busy time feeds the Meetings figure; all-day, declined, “Free”, Task-pushed, and unselected-calendar events do not count.
-   **Working hours and ordering** — Work fits inside Working hours and each Project's workable hours. Due and overdue work goes first by soonest closing hours, then flexible work. Before Start of day work counts from Start of day; after End of day the card reads “Your day ended at” followed by the End of day time.
-   **End of day and warning** — The finish never passes End of day. Leftover due work shows the amber warning “About N work periods due today may not get finished.” with N rounded up; flexible work never triggers it. When only flexible work remains and none fits, the card shows “No more work fits today.” in neutral style.
-   **Breakdown and calendar trouble** — The breakdown shows Focus, Breaks, and Meetings (hidden at zero) and their total. A failed calendar read silently keeps the last known meetings for today; when a calendar is connected but nothing is usable, the card shows “Meetings not included”. Not connected shows no note.

---

## Resume notes

-   **Resume note prompt** — Pausing, ending focus (also available while paused), or switching with elapsed work opens a short sheet asking “Where I am”, “Next action”, and “Open question or blocker (optional)”, 140 characters each. Enter saves and Escape or Skip abandons. The timer action has already happened, so abandoning never changes timer state.
-   **Switch context** — A switch frame also shows the incoming task's note, or “Starting fresh” when it has none.
-   **Show, don't re-ask** — A Resume note saved after a pause appears read-only with Edit on the following switch, and End focus after that note asks nothing.
-   **Resume card** — Above the timer buttons after Resume, Start, or switching into a task, the card shows the current note and its age. It becomes a dimmed one-line reminder after a break ends or when the note is older than two hours. A task with prior work but no note shows “No note from your last exit” with Add note. Dismiss hides the card, finished and archived tasks never show it, and a cold load never shows it.
-   **End-of-Day brief** — Each remaining task's next action and blocker are quoted verbatim in the brief, and notes saved before local midnight are ignored.
-   **Local-only storage** — Notes live in the surface-local, unsynced `worktime:resume:v1` key, with one current note per task.
