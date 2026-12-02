---
id: F-004
title: Auto-sync that actually runs
scale: feature
parent: S-001
depends_on: [F-001, F-002]
status: ready
executor: opus-5.5
adrs: []
---

# F-004 Auto-sync that actually runs

## How It Works

**Staged changes** reach the account's shared data on their own, without the user switching windows. **Auto-sync** runs:
- 30 seconds after the last local change (each change restarts the wait, with a 2-minute ceiling);
- every 10 minutes while the page is visible;
- when the connection comes back;
- as a follow-up when changes were made during a running sync;
- on the existing triggers: startup, focus, becoming visible, and close.

Brief problems are retried quietly. "Sync failed" appears only when the user needs to act.

## User Flows

1. **Editing without switching windows.** Edit a task and keep working. About 30 seconds later the change syncs on its own. Keep editing steadily, and a sync still happens at least every 2 minutes.
2. **Going offline.** The connection drops. The sync bar shows a muted "Offline — will sync when reconnected" and no error. When the connection returns, a sync runs on its own.
3. **A brief server hiccup.** One **Auto-sync** fails with a network error. It retries at about 5 s, 30 s and 2 min without showing anything. Only if all of them fail does "Sync failed" appear.
4. **Upload worked, timer step didn't.** The bar shows amber "Synced. A finished Work period couldn't be confirmed yet and will retry." and the badge updates.
5. **Closing the desktop app.** Closing during a waiting retry syncs immediately instead of waiting.
6. **Deleting changes.** The Delete Changes confirmation names up to 10 **Pending items**, then "and N more".

## Acceptance Criteria

- AC-1: A local edit starts a 30 s wait, and each later local edit restarts it. A sync runs when the wait ends, or 2 min after the first edit in an unbroken run. Writes made by sync itself, and changes arriving from other tabs, never start or restart the wait.
- AC-2: While the page is visible, an **Auto-sync** runs every 10 min. Hidden pages don't run it. Becoming visible runs the existing visibility sync.
- AC-3: The `online` event triggers a sync.
- AC-4: If a local edit happened while a sync was running, one follow-up sync runs after it ends.
- AC-5: Two tabs never sync at once. An automatic sync in a tab skips while another tab holds the sync lock. A manual sync waits for the lock, then runs.
- AC-6: Errors are classified:
  - network errors and request timeouts are brief problems;
  - an expired login token triggers a session refresh;
  - offline is never reported as "reauthenticate";
  - each server request has a 20 s limit.
- AC-7: **Auto-sync** retries brief problems at about 5 s, 30 s and 2 min, silently. Offline shows the muted status and stops retrying until reconnect. "Sync failed" shows for manual syncs immediately, and for **Auto-sync** only after retries run out. It stays until the next successful sync.
- AC-8: Closing the app or pressing Sync data cancels any waiting retry and syncs immediately.
- AC-9: A sync whose push succeeded but whose timer-completion step failed updates the badge and shows the amber partial-success message instead of "Sync failed".
- AC-10: The Delete Changes confirmation lists up to 10 **Pending items** by name, then "and N more".
- AC-11: A manual check on the desktop app records whether minimizing reports the page as hidden. Either result is acceptable (Q61).

## Edge Cases

- A close that arrives while a sync is running gets that sync's result without the retry delays.
- Timers are cleared on sign-out, unmount and once the close dialog is open.
- The 60 s watchdog stays as a last-resort UI message.

## UI and Behavior Details

- Offline: muted (neutral) text "Offline — will sync when reconnected".
- Partial success: amber text "Synced. A finished Work period couldn't be confirmed yet and will retry."
- Retries in progress: no visible change beyond the existing "Syncing…" during each attempt.

## Out of Scope

- Desktop-specific window events or a tray icon.

## Decisions

- Triggers:
  - 30 s after the last local change, restarted by each change, with a 2-minute ceiling.
  - Every 10 minutes while the page is visible. A minimized or hidden-to-tray desktop window counts as hidden.
  - On reconnect.
  - A follow-up sync for changes made mid-sync.
  - The existing triggers stay.
- A browser-wide lock means two tabs never sync at once.
- **Auto-sync** retries network errors and timeouts at about 5 s, 30 s and 2 min. An expired login token leads to a session refresh. Offline shows a muted "Offline — will sync when reconnected". "Sync failed" shows only for manual syncs or once retries run out.
- A push that succeeded but whose timer completion step failed updates the count and says only the completion didn't finish.
- The Delete Changes confirmation (type "confirm") also lists up to 10 **Pending items** it will discard, then "and N more".
- "Hidden" is the page's own visibility state. The desktop app has no tray; if a minimized window still reports visible, the 10-minute sync keeps running (accepted).
- Closing the app and manual syncs never wait on a retry.
- Each server request has a 20 s limit; running out counts as a brief network problem. (Edge Function calls: 2 minutes, see below.)
- User decision (2026-12-01): Supabase Edge Function calls (`/functions/v1/` — the integrations and invite-signup) get a 2-minute limit instead; every other Supabase request keeps 20 s.
- User decision (2026-12-01): Cloudflare 521, 522, 523, 524 and 530 responses from PostgREST are transport failures, retried quietly like 502/503/504/520; offline still wins.
- Sync lock: an automatic sync skips while another tab syncs (tabs share one store); a manual sync waits, then runs.
- Partial success shows amber "Synced. A finished Work period couldn't be confirmed yet and will retry." and still counts 1 **Pending item**.
- Offline stops retries until reconnect. Once retries run out, "Sync failed" stays until the next success, and ordinary triggers keep trying.

## Issues

| Order | Issue | Parallel / Sequential |
|---|---|---|
| 1 | issue-254 | Sequential |
| 2 | issue-255 | Sequential |
| 3 | issue-256 | Sequential |
| 4 | issue-257 | Sequential |
| 5 | issue-258 | Parallel (any time within F-004) |

## Sketch

1. Sort errors correctly (AC-6)
2. Report partial success (AC-9)
3. Auto-sync triggers and cross-tab lock (AC-1 to AC-5, AC-11)
4. Quiet retries and offline status (AC-7, AC-8)
5. Delete Changes lists items (AC-10)

1 → 4 sequential; 5 any time. All DeepSeek Flash.

## Open Questions

- None
