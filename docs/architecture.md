# Architecture

Standing rules for how WorkTime is built. Domain terms are defined in `GLOSSARY.md`.

## Sync

### Pending items and Edit times

- One rule decides what is pending: a record is a **Pending item** if, and only if, the next sync would send it. The badge and the upload share that rule.
- A finished **Work period** the server hasn't confirmed counts as one **Pending item** until it does. Its task, log and timer changes are not counted separately. A running or paused timer never counts.
- A pending full wipe counts as one, plus each record it carries (habits, to-dos, pets, goals, **Project Manager**).
- **Edit times** use one format: UTC ending in `Z` with six decimal places. Downloaded times are converted once when stored, and comparisons are between moments, never strings.
- Before the first sync, show no count and the status "Not synced yet". The unsynced-data banner and the desktop close warning use a separate "has unsynced work" check instead of the count.
- During a sync the badge only adds: it holds the records pending when the sync started plus records edited since, then shows the real count when the sync ends. An edit that removes pending work can leave it one high until the sync ends.

### Upload and merge

- The upload function saves each record on its own. It reports two lists: rejected as older (no warning; field-merged on the next sync) and failed (named warning). Only accepted records advance the **Last-synced copy**. Checks that apply to the whole upload still fail the sync.
- Record rows merge field by field, on top of the latest stored record: different fields both survive, and the same field goes to the later **Edit time**.
- **Settings**, the **Timer** state and the **Project Manager** document stay whole-value last-write-wins: when another **Surface** saved a newer copy, the newer copy wins. A per-task **Project Manager** merge is a follow-up, not current behavior.
- Editing a record another **Surface** just deleted brings it back: the newer action wins.
- After a cross-**Surface** **Task** edit, each **Surface** may briefly show one **Pending item** until its next sync, because its whole-value **Project Manager** title is re-derived after it adopts the other **Surface**'s newer document. This is accepted behavior and the e2e test asserts it; do not treat it as a defect.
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
