---
id: F-002
title: A Pending item count you can trust
scale: feature
parent: S-001
depends_on: [F-001]
status: ready
executor: opus-5.5
adrs: []
---

# F-002 A Pending item count you can trust

## How It Works

The sync bar's badge shows exactly the records the next sync would send: one **Pending item** per record, no more and no less. **Edit times** are compared as moments, never as text, so the same moment written two ways is never a change. During a sync the badge doesn't flicker: it holds the count from before the sync started, adds any new local edits, and updates once the sync ends. A **Surface** that has never synced shows no number, and its status text says "Not synced yet".

## User Flows

1. **Editing habits and to-dos.** Edit two habits and a to-do, then sync. The badge shows 3 before the sync and stays at 3 while it runs, then drops to 0. The next sync uploads nothing, and the badge never rises above the number of records actually edited.
2. **Finishing a Work period offline.** A Work period finishes while offline. The badge shows 1 for it (plus any other edits). Once the server confirms it, that 1 goes away.
3. **Editing during a sync.** While a sync is running, edit a task. The badge goes up by 1 immediately and doesn't flicker as the sync works.
4. **New Surface.** On a **Surface** that has never synced, the badge shows no number and the status reads "Not synced yet". If edits were made, the unsynced-data banner and the desktop close warning still appear.

## Acceptance Criteria

- AC-1: Every timestamp downloaded from the server, and every **Edit time** the app writes, uses one format: UTC, ending in `Z`, with exactly 6 decimal places. Two **Edit times** for the same moment always compare equal.
- AC-2: The first load after the update converts this **Surface**'s stored timestamps to that format, once, without changing any value's meaning or losing a **Staged change**.
- AC-3: A habit or to-do uploaded by this **Surface** and downloaded unchanged is not uploaded again on the next sync.
- AC-4: The badge equals the number of records the next sync would send. A finished, unconfirmed **Work period** counts as 1, and its task, log and timer changes are not counted again. A pending full wipe counts as 1, plus each record that rides with it. Each failed record from F-001's "couldn't sync" warning still counts.
- AC-5: There is one pending rule in the code. The duplicate counters are removed.
- AC-6: Before the first sync, no number is shown and the status reads "Not synced yet". The unsynced-data banner and the desktop close warning still trigger when edits exist.
- AC-7: During a sync, the badge shows the pre-sync count plus records edited locally since the sync started. It changes only when a local edit happens or the sync ends.

## Edge Cases

- A timestamp from the server with more than 6 decimal places, or none, still converts to the canonical form.
- Another tab's sync arrives as a storage change during this tab's sync. Showing it as a change is acceptable; the badge settles when this sync ends.
- A record edited during a sync and then also sent by that sync counts once.

## UI and Behavior Details

- Before the first sync: no badge number, status text "Not synced yet".

## Out of Scope

- List screens saving only changed rows (F-C in S-001) and **Auto-sync** triggers (F-D).

## Decisions

- One rule decides what's pending: a record is a **Pending item** if, and only if, the next sync would send it. The badge and the upload share it.
- **Edit times** are converted to one format when downloaded and compared as moments.
- A finished **Work period** that the server hasn't confirmed yet counts as one **Pending item**, from when it ends until the server confirms it. A running or paused timer never counts. Its task, log and timer changes aren't counted separately.
- A pending full wipe counts as 1, plus each record that rides with it (habits, to-dos, pets, goals, PM).
- One timestamp format: UTC `Z` with 6 decimal places (keeps the server's microseconds). Stored data is upgraded once, through a staging schema version bump. This feature needs one; F-001's "no bump" rule was specific to F-001.
- Before the first sync, the banner and the desktop close warning use a separate "has unsynced work" check instead of the count.
- During a sync the badge only adds: it shows the records pending when the sync started plus records edited since. A local edit that removes pending work (for example reverting a value to its **Last-synced copy**, or deleting a task, which swaps its key for a tombstone key) can leave the badge one higher until the sync ends, when it shows the real count.

## Issues

| Order | Issue | Parallel / Sequential |
|---|---|---|
| 1 | issue-245 | Sequential |
| 2 | issue-246 | Sequential |
| 3 | issue-247 | Sequential (last) |

## Sketch

1. **One timestamp format** (AC-1, AC-2, AC-3)
2. **One pending rule** (AC-4, AC-5, AC-6)
3. **Steady badge during a sync** (AC-7)

All three use DeepSeek Flash, in order.

## Open Questions

- None
