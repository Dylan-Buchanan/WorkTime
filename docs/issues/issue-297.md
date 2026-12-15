# Title: Take the account source of truth in one action, with a per-item keep review

## Issue Summary

The notice from issue-295 says how many **Staged changes** the account has superseded but offers no way out except the old **Delete Changes**, which restores a **Last-synced copy** that can itself be behind and needs a typed confirmation. This issue adds **Take the account source of truth** — one press that discards every staged change and pulls fresh — removes Delete Changes, and adds the per-item review for the rare change worth keeping.

**Issues Required**: #292, #293, #296

**Feature**: F-016 · **Executor**: opencode-go/deepseek-v4.1-flash · **Covers**: AC-7, AC-8, AC-9, AC-10, AC-11, AC-13, AC-14

## Requirements to Complete the Issue

1. R-1: `takeAccountSourceOfTruth()` in the sync context discards every staged change on this Surface, pulls fresh from the account, advances `lastPulledAt`, and ends in the ordinary synced state. It never restores the Last-synced copy and never pushes a local value. It is one call with no confirmation dialog and no typed word. (AC-7, AC-8)
2. R-2: If the pull that follows the discard fails, the Surface stays on the account's last-known state rather than its old baseline, the lock does not return, and the existing "Sync failed" path reports it so the next Auto-sync retries. Taking again is equivalent to retrying. (AC-7)
3. R-3: The notice's primary action runs R-1 and clears `supersededChanges`; `lastPulledAt` is set; the notice disappears. Dismissing the notice leaves everything as it is and restores nothing. (AC-9, AC-10)
4. R-4: The notice's **Review** action opens a list from `supersededChanges`, one row per record, showing the entity name, what this Surface had, and what the account has. Each row offers "Use the account's" (default) and "Keep mine". (AC-9)
5. R-5: "Keep mine" re-stages the local value with an Edit time strictly after the account's, so the ordinary merge sends it and it wins per item, and removes that journal entry. "Use the account's" removes the entry and keeps the account's value. The rest of the journal is unaffected by either choice. (AC-9)
6. R-6: No Staged change is discarded without either Take or an explicit per-item "Use the account's". Closing the review, dismissing the notice, navigating away, and syncing again all preserve the journal and the staged values. (AC-10)
7. R-7: **Delete Changes** is removed: its button, its `confirm` modal and typed-confirmation state, its context method, and its tests. `discardPendingChanges` may remain as the internal step of R-1, but nothing in the UI can call a bare baseline restore. (AC-13)
8. R-8: Copy follows the glossary: "behind", "account source of truth", "staged change", "Take the account source of truth", "Keep mine", "Use the account's". No "stale", "out of date", "conflict", "merge conflict", or "discard all changes". (AC-14)

## Steps to Reproduce the Problem

1. Make a Surface behind (issue-295 steps) and edit a Task on it so a Staged change exists.
2. Open the sync bar. The notice names the superseded change. The only discard available is **Delete Changes**, which requires typing `confirm` and restores the Last-synced copy — which is also behind.
3. There is no action that says "take what the account has now", and no per-item choice.

## Testing

- `src/state/SyncContext.test.tsx`: `takeAccountSourceOfTruth` clears every staged change, sets `lastPulledAt`, pulls fresh, and leaves zero Pending items; it never calls push with a local value; a pull failure after discard leaves `lastPulledAt` unchanged but does not restore the discarded values; the notice count reaches zero; the old `discardPendingChanges` test (`:1090-1110`) is removed with the method.
- `src/lib/data/staging/LocalStagingStore.test.ts`: the store-level discard still rebuilds from `lastSynced` for internal use (`:218-288`), and taking the source of truth does not use that path — assert the pulled snapshot, not the baseline, is what the record ends on.
- `src/components/SyncControls.test.tsx`: Take is present only with superseded changes, runs with one press, and shows no typed confirmation; Dismiss changes nothing; Review opens the list; the removed Delete Changes assertions (`:291`) are deleted.
- New `src/components/SupersededChangesDialog.test.tsx`: one row per journal entry with both values; "Use the account's" removes the row; "Keep mine" re-stages with a later Edit time and removes the row; closing keeps the journal; the remaining count on the notice updates.
- `src/lib/data/sync/merge.test.ts`: a kept value is pushed and wins on the next merge; a taken value is not pushed.
- `e2e/sync-two-surfaces.spec.ts`: a behind Surface takes the account source of truth and shows the other Surface's Task and Project placement; a second run keeps one changed Task and syncs it.
- `pnpm run build`, `pnpm run lint`, `pnpm run test:unit`, integration suite.

## Context

### New Files

- `src/components/SupersededChangesDialog.tsx` — the per-item review (R-4, R-5).

### Remove Files

None. Remove the Delete Changes JSX and state inside `SyncControls.tsx` and its tests rather than deleting a file.

### Change Files

#### Take the account source of truth (R-1, R-2)

Code Source: `src/state/SyncContext.tsx:729-730` (`discardPendingChanges`), `:756` (context value), `src/lib/data/StagedDataAccess.ts:1196-1198`, `src/lib/data/staging/LocalStagingStore.ts:242-327`

Code Description: `discardPendingChanges` rewrites the record from `lastSynced` and resets every pending stamp; the context exposes it directly to the UI.

Code Change Description: Add `takeAccountSourceOfTruth` that calls the store discard and then runs a sync whose plan is empty, so it pulls and pushes nothing. Do not expose the bare discard in the context value any more.

```ts
// shape
const takeAccountSourceOfTruth = async () => {
    await store.discardPendingChanges(ownerId);
    await sync({ reason: "take-account-source" }); // pulls; pushes nothing
};
```

#### Remove Delete Changes (R-7)

Code Source: `src/components/SyncControls.tsx:113-135` (button), `:193-198` (confirm state), `:243-263` (modal), `src/state/SyncContext.tsx:729-730, 756`, `src/components/SyncControls.test.tsx:291`, `src/state/SyncContext.test.tsx:1090-1110`

Code Description: A red button disabled unless `hasUnsyncedWork`, opening a modal that requires typing `confirm`, then restoring the baseline.

Code Change Description: Remove all of it. The notice from issue-295 is the only entry point to a discard, and Take is the only discard.

#### Notice actions and review (R-3…R-6)

Code Source: `src/components/SyncControls.tsx` (notice from issue-295), `src/lib/data/sync/merge.ts` (`supersededChanges` journal)

Code Description: Issue-295 adds the notice and the journal; the actions are placeholders until this issue.

Code Change Description: Wire **Take the account source of truth** and **Review**. The review reads the journal, shows both values per row, and writes back through the data layer: remove one entry, or re-stage one local value with `strictlyAfter(accountValue.updatedAt)` (the helper already used for task merges at `merge.ts:262-272`).

#### Copy (R-8)

Code Source: `src/components/SyncControls.tsx`, `src/components/SupersededChangesDialog.tsx`, `GLOSSARY.md` (**Account source of truth**, **Behind**)

Code Description: Existing copy says "Delete Changes", "staged changes", "last synced data".

Code Change Description: Replace with the glossary wording. "Last-synced copy" stays available as a debugging term in code, never in the UI.

## Notes

- Take must not simply run the current Delete Changes and then sync: after a discard the Surface's `lastSynced` is still behind, so the pull has to be the thing that fills it. The sync after the discard does that, and because every record now matches its baseline there is nothing to push.
- Re-staging a kept value must use the account's Edit time plus one microsecond, never the device clock. A phone with a slow clock would otherwise lose the value it just chose to keep.
- The journal is per owner and per Surface. Taking on one Surface does not clear another's.
- This issue is the last of S-003. After it, the manual path is: open a behind Surface, wait for the pull, take or review. The automatic path is F-014 and F-015 doing their job.

- Part of the S-003 fix for #277: a stale Surface must not damage the account.
