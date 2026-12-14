# Title: Detect a behind Surface, lock editing until the pull lands, and report superseded changes

## Issue Summary

Nothing today knows that a **Surface** is behind until it has already pulled and merged, so a phone can be edited for minutes against week-old data. This issue adds the account's last-change marker and the Surface's last-pull time, a cheap preflight read that decides "behind" before the full sync, an edit lock with a spinner while the behind Surface pulls, and a notice that counts the **Staged changes** the account had already superseded.

**Issues Required**: #292, #293

**Feature**: F-016 · **Executor**: opus-5.5 · **Covers**: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-9, AC-12

## Requirements to Complete the Issue

1. R-1: The account records when it last changed, per owner, in a new `public.sync_account_state` row (`owner_id` primary key, `last_changed_at timestamptz not null`). `apply_staged_sync` updates it once per call that accepted at least one write, deletion, `pm_meta` write, or full wipe. Rejected-only calls do not advance it. Direct table writes outside the RPC (GitHub repositories, Google Calendar preferences) do not advance it; they are a different domain and not part of app-data sync. (AC-1)
2. R-2: Each Surface stores `lastPulledAt` on its staging record, advanced at the end of every successful sync — after the push, not at the pull — so a Surface that was the last writer is never behind. Bootstrap sets it when the first pull succeeds. It is not part of the synced snapshot and never counts as a Staged change. (AC-1)
3. R-3: A single-row read of the marker is exposed as `fetchAccountLastChangedAt()` separate from the full pull. On mount, and on focus or visibility return, the sync bar compares it with `lastPulledAt` and shows "This Surface is N days behind" without waiting for the full sync. First sync after sign-in is an initialization, not behind. (AC-2, AC-3)
4. R-4: While a behind Surface is pulling, synced-data editing is unavailable throughout the authenticated content, and a spinner in the sync bar says "Updating to the account source of truth…". The sync bar itself stays visible, and the Surface-local preferences (appearance, sound, resume note, panel state, calendar cache) remain operable and are never counted or discarded. Ordinary **Auto-sync** on a current Surface never locks. (AC-4, AC-12)
5. R-5: The lock lifts when the pull succeeds. If the pull fails, the lock lifts immediately and the sync bar says the Surface may be behind; it does not keep the app locked or retry behind the lock. Retries continue through the existing Auto-sync retry rules. (AC-5, AC-6)
6. R-6: The merge records every local Staged value that lost to a newer account value in a `supersededChanges` journal on the staging record, one entry per record with the entity, the local value, the account value, and when it was superseded. Entries clear when the Surface takes the account source of truth, when the same record is edited again, and when the item is confirmed on a later sync. (AC-9)
7. R-7: Once the pull lands, the sync bar shows an amber notice — "N of your changes were replaced by newer account changes" — only when the journal is non-empty, with **Take the account source of truth** as the primary action (issue-296) and **Review** as the secondary. Dismissing keeps the current state and restores nothing. A Surface with no superseded changes shows no notice. (AC-9)
8. R-8: The wording is exactly "behind", "account source of truth", "staged change", and "may be behind". It never uses "stale", "out of date", "conflict", or "merge conflict". (AC-14 is issue-296's copy pass; this issue must not introduce the wrong words.)

## Steps to Reproduce the Problem

1. Sign in on a desktop and a phone, then stop using the phone for several days while the desktop keeps syncing.
2. Open the phone. It renders its week-old board and accepts edits immediately; nothing says it is behind.
3. Edit a Task on the phone before the startup sync finishes, then sync. The merge has to reconcile an edit made against data the user never saw, with no notice.
4. There is no point at which the app says "this Surface is behind" and no lock to prevent editing while it catches up.

## Testing

- `integration/localFirstSync.integration.test.ts`: `apply_staged_sync` advances `sync_account_state.last_changed_at` on an accepted upsert, an accepted tombstone, a `pm_meta` write, and a full wipe; a call whose rows are all `rejected_older` does not advance it; two owners have separate rows.
- `src/lib/data/sync/SyncCoordinator.test.ts`: `lastPulledAt` advances after a successful push, so a Surface that just pushed is not behind; a pull-only sync advances it; a failed sync leaves it unchanged; the merge writes `supersededChanges` for a task, a Project Manager item, and a whole-value singleton that lost, and none when the local value won.
- `src/lib/data/StagedDataAccess.test.ts`: `fetchAccountLastChangedAt` issues one read and no writes; a behind comparison uses moments, not strings.
- `src/state/SyncContext.test.tsx`: mount reads the marker before the full sync; a stale Surface sets `isBehind`; the content lock is true while pulling and false after success; a failed pull clears the lock and sets "may be behind"; an ordinary Auto-sync on a current Surface never sets the lock.
- New or extended `src/components/SyncControls.test.tsx`: behind text shows relative time; the spinner replaces the Sync data button while the lock is on; the notice shows the count, is absent at zero, and its Dismiss does not discard anything; the disabled content is inert but the surface-local controls still work.
- `e2e/sync-two-surfaces.spec.ts`: make one Surface's `lastPulledAt` old, edit the other, open the first, and assert the behind state, the lock, the unlock, and the notice count.
- `pnpm run build`, `pnpm run lint`, `pnpm run test:unit`, integration suite.

## Context

### New Files

- `supabase/migrations/20261215000000_sync_account_state.sql` — the marker table, RLS (owner-only select), and the `apply_staged_sync` update at the end of the accept path. Next timestamp after the issue-291 migration.

### Remove Files

None. Do not remove **Delete Changes** here; that is issue-296.

### Change Files

#### Marker (R-1)

Code Source: `supabase/migrations/20261201010000_per_record_staged_sync.sql:106-896` (the RPC body), `:896` (return)

Code Description: The RPC tracks `v_rejected` and `v_failed` and returns them; there is no per-owner clock.

Code Change Description: Add `sync_account_state`, and just before the return, `insert ... on conflict (owner_id) do update set last_changed_at = greatest(...)` once if any write in this call succeeded. Track a boolean `v_changed` set by each successful branch rather than inferring from `v_rejected` alone.

```sql
insert into public.sync_account_state (owner_id, last_changed_at)
values (v_owner, now())
on conflict (owner_id) do update set last_changed_at = excluded.last_changed_at;
```

#### Last pull time (R-2)

Code Source: `src/lib/data/staging/types.ts:141-236` (`StagedOwnerRecord`), `src/lib/data/sync/SyncCoordinator.ts:339-419` (`syncOnce`), `:388-402` (push + commit)

Code Description: The record has per-record Edit times and `lastSynced`, but no clock for "when did this Surface last catch up".

Code Change Description: Add `lastPulledAt: string | null` to the staging record (schema 15 if issue-292 already took 14; keep one bump per migration), set it in `syncOnce` after `commitAcknowledgedPush` and after a successful pull when there is nothing to push, and never include it in the snapshot or the push plan.

#### Preflight and behind state (R-3)

Code Source: `src/lib/data/SupabaseDataAccess.ts:643-669` (pull), `src/lib/data/DataAccess.ts` (interface), `src/state/SyncContext.tsx:313-495` (triggers), `:549` (bootstrap)

Code Description: Every trigger calls the full sync; there is no cheap read and no `isBehind` state.

Code Change Description: Add `fetchAccountLastChangedAt(): Promise<string | null>` (one `maybeSingle` read), and a `SyncContext` state machine with `isBehind`, `preflightPending`, and `lockActive`. Run the preflight on mount, focus, and visibility; when behind, set the lock and start the sync immediately. When not behind, run the ordinary sync and no lock.

```ts
// comparison is by moment, not string
const isBehind = !!lastPulledAt && !!accountLastChangedAt &&
    compareTimestamps(accountLastChangedAt, lastPulledAt) > 0;
```

#### Lock and spinner (R-4, R-5)

Code Source: `src/App.tsx` (authenticated shell), `src/components/SyncControls.tsx:113-135` (sync bar)

Code Description: The sync bar shows status and the Sync data / Delete Changes buttons; pages are always interactive.

Code Change Description: While `lockActive`, make the authenticated page content inert (`inert` or `aria-disabled` plus pointer-events) but keep the sync bar and the surface-local preference controls usable. The sync bar replaces its buttons with the spinner and the behind line. On a failed pull, clear the lock and set the "may be behind" message through the existing sync-error channel so it does not compete with "Sync failed".

#### Superseded journal (R-6, R-7)

Code Source: `src/lib/data/sync/merge.ts:1163-1287` (merge), `:231-273` (`mergeTaskRow`), `:451-463` (habit branch), `:594-602` (to-do branch)

Code Description: Each merge branch silently chooses the later value; nothing records the loser. Whole-value singletons decide at `:782-829`.

Code Change Description: When a local staged value exists and the remote wins, append to `supersededChanges` with the entity, id, local value, account value, and time. Clear an entry when the item is edited again or accepted on a later sync. Keep the journal out of `lastSynced` and out of the push.

```ts
interface SupersededChange {
    key: string;              // "task:<id>", "pm_task:<id>", "settings", ...
    localValue: unknown;
    accountValue: unknown;
    supersededAt: string;
}
```

## Notes

- The preflight read is deliberately separate from `pull`: the point is to know before editing, and pulling 21 tables to answer one boolean defeats it. If the preflight fails for network reasons, the Surface is not behind (it cannot be known) and the ordinary sync proceeds with its existing retry rules.
- `lastPulledAt` must be advanced by the push too. That is the answer to "the Surface I use most is up to date": after its own successful push, the account's last change is its own, and it is not behind.
- Keep the journal bounded: one entry per record key, latest wins.
- The lock is not a modal and not dismissible. It has no cancel, because cancelling would leave the Surface behind with no way to catch up.

- Part of the S-003 fix for #277: a stale Surface must not damage the account.
