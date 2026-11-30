# WorkTime repository guidance

WorkTime is a Windows Tauri desktop app with a React/Vite frontend. Domain vocabulary is defined in `GLOSSARY.md`; use its terms in code, docs, and issues. The browser PWA and Tauri webview share the Supabase-backed React application and authenticated routes. The Tauri backend is a slim native shell containing only the opener and notification plugins; application data and timer behavior live in the frontend Supabase data access layer and pure TypeScript engine.

## Project basics

- `src/` contains React routes, auth, contexts, shared state types, display helpers, and frontend tests.
- `src/lib/engine/` is the pure TypeScript timer/task source of truth. It has no I/O, network, wall-clock, or random-ID dependencies in command inputs.
- `src/lib/energy/` contains pure energy rules; `src/state/EnergyContext.tsx` owns start-time row creation via timer transitions and setRating; reconciliation-driven starts get no row.
- Goals lives in `src/components/GoalsPage.tsx` and `src/components/goals/`; `src/lib/goals/**` contains the pure goals/deck/evidence/goal-tracker-file layer with pure unit tests, plus browser export adapters.
- `pptxgenjs` is browser-only: keep its runtime load a function-local dynamic import in the deck renderer, never in the entry chunk or a static import of `GoalsPage`/`DeckPreview`.
- Goal tracker import always creates a new tracker with fresh IDs; never merge or replace. Write `lastBuiltPeriodStart` only through `stampBuiltPeriod` after successful download initiation.
- A Work period is a fixed wall-clock span identified by `window_started_at`; switching tasks partway through joins that Work period and hands the remainder to the new task as a new Slice. Never re-introduce per-task partial resume state (the retired `inProgressPomodoros` map).
- Moving a Backlog/Next Task to In Progress and clearing `PMTask.waiting` on work start happen only in the single `StateSyncBridge` work-start observer (`src/lib/pm/workStart.ts`); do not advance status or clear waiting from individual start paths.
- Work period logs (one row per Slice) carry the nullable `work_window_id`; the Today summary counts Work periods, not Slices.
- Timer leave/enter transitions are published only by `AppStateContext` command wrappers via `subscribeTimerTransitions` (types in `src/state/timerTransitions.ts`); never derive them from state diffs, and keep refresh, hydration, reconciliation, and natural completion silent.
- `src-tauri/` contains only the native Tauri startup shell and retained plugin configuration.
- `e2e/` contains Playwright tests against the real React app and local Supabase.
- `supabase/` contains the schema/RLS migration, local Auth configuration, invite-signup Edge Function, and setup notes.
- `public/` contains PWA install artwork and the Cloudflare Pages SPA fallback.

Do not add Tauri `invoke` data paths, service-role credentials, invite codes, or push/background-sync behavior. Keep service-role keys and `SIGNUP_INVITE_CODE` server-only. Browser configuration may use only `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and the public recovery origin `VITE_PUBLIC_APP_URL`.

The per-owner localStorage staging store (`worktime:staging:v1:*`, implemented in `src/lib/data/staging/`) is the only general application-data persistence exception. It is frontend-owned, holds only the owner's local app/PM state plus sync metadata, and must not be replaced by Tauri `invoke`/file paths or moved server-side. The agent's surface-local pre-workflow snapshot (`worktime:agent:projectSnapshot:v1`) is the scoped undo exception, and its completed Start-of-Day handoff (`worktime:agent:startOfDayPlan:v1`) is the scoped End-of-Day comparison exception; neither key may be synced. The surface-local appearance preference (`worktime:theme:v1`, implemented in `src/lib/theme/`) is the scoped theming exception; it must not be synced, added to `Settings`, or written to the staging store. The surface-local resume note (`worktime:resume:v1`, implemented in `src/lib/resume/`) is the scoped resume-note exception; it must not be synced, added to `Settings`, or written to the staging store. The surface-local sound preference (`worktime:sound:v1`, implemented in `src/lib/sound/`) is the scoped sound exception; it must not be synced, added to `Settings`, or written to the staging store. The surface-local aging to-do banner dismissals (`worktime:todo-banner:v1`, implemented in `src/lib/todos/agingTodoDismissals.ts`) are the scoped aging-banner dismissal exception; they must not be synced, added to `Settings`, or written to the staging store. The surface-local Timer panel project-group order (`worktime:task-panel-project-order:v1`, implemented in `src/lib/pm/taskPanelProjectOrder.ts`) is the scoped project-order exception; it must not be synced, added to `Settings`, or written to the staging store. The surface-local timer page panel visibility (`worktime:timer-panels:v1`, implemented in `src/lib/timerPage/`) is the scoped timer-page layout exception; it must not be synced, added to `Settings`, or written to the staging store. Everything under `pm_state_v1` (UI-only) and the GoTrue `sb-...-auth-token` key remains outside the staging store.

## Environment and Supabase

Production web and Tauri builds require all three public Vite variables. Development may omit `VITE_PUBLIC_APP_URL`, in which case recovery uses the current browser origin. The canonical production value must be an origin without a path or trailing slash.

Docker Desktop is required for local Supabase:

```powershell
pnpm supabase:start
pnpm supabase:status
pnpm supabase:serve
```

## Updating and testing

After dependency or source changes, run `pnpm install` and `pnpm run build`. Before completion, use the smallest relevant checks:

- `pnpm test:unit` — Vitest frontend, auth, context, and pure-engine tests.
- `pnpm test:pwa` — production build plus generated manifest/service-worker/mobile metadata checks; provide the required public env.
- `pnpm test:platform` — static checks for the slim native shell, retained capabilities, local `dist` packaging, and workflow cleanup.
- `pnpm test:integration` — local Supabase configuration/data checks; requires the local stack.
- `pnpm test:e2e` — Playwright against local Supabase and the served invite function; requires Chromium and the local stack.
- `pnpm test:all` — unit, PWA, platform, integration, and E2E coverage.
- `pnpm tauri build` — explicit Windows packaging smoke gate; requires all public Vite variables and should produce an MSI under `src-tauri/target/release/bundle/msi/`.

Keep `DataProvider`, `AppStateProvider`, `ProjectManagerProvider`, and `StateSyncBridge` behind the authenticated route shell. Public auth pages must not trigger authenticated data reads. Preserve the existing notification entry point and its Web Notification fallback, and do not change timer/task semantics without updating the TypeScript engine tests.
