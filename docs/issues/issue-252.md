# Title: Goals: save only the records that changed

## Issue Summary

The goals screen state saves its whole collection to the data layer on every change. When the screen holds an outdated copy (a sync brought in another **Surface**'s edits, and the screen's reload was skipped because a save was pending or had failed), that whole-list save deletes records the screen hasn't seen. It also re-stamps unchanged-but-different records with a fresh **Edit time**, so their outdated values win. After a failed save, the screen stops reloading and resends the outdated list after every sync.

This issue moves the goals screen state onto the batch-change methods from #248: it sends only what the user changed, as field patches applied on top of the latest stored record.

Feature file: `docs/work/features/F-003-lists-save-only-what-changed.md`. Segment: S-001.

**Issues Required**: #248

**Feature**: F-003 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-2, AC-5, AC-6, AC-7

## Requirements to Complete the Issue

1. R-1: Every save computes `diffRecords(lastSaved, next)` (#248) per collection and sends the result through the matching `apply*Changes` method. An empty diff sends nothing. The whole-list save method is no longer called from this context.
2. R-2: `lastSaved` advances only after the batch resolves. The screen then reloads from the data layer, and on every `revision` bump while no batch is in flight. The "skip reload because state differs from last saved" guard is removed. A pending batch is the only reason to defer a reload, and the deferred reload runs as soon as that batch resolves.
3. R-3: If a batch fails, the context reloads from the data layer (discarding the failed edit), keeps the existing `console.warn` / error surface, and never resends that edit on a later `revision` bump.
4. R-4: Local-only UI state (`localStorage` UI keys) is unchanged.
5. R-5: `reorderGoals` and `reorderTrackers` patch only records whose position changed. Ties sort by creation time.
6. R-6: Goal tracker import (`GoalSetActions.tsx`) sends one batch of creates with fresh IDs (never merge or replace, per AGENTS.md). The check-in wizard sends one batch. The check-in natural-key replace is one batch (delete the old id, create the new one). `stampBuiltPeriod` stays the only writer of `lastBuiltPeriodStart`, as a patch.
7. R-7: The reread-and-`reconcile` step before saving (:109-135) is removed. Field patches against the latest stored record make it unnecessary.

## Testing

- Update the reload / no-restage tests in src/state/GoalContext.test.tsx (:141, :210, :250, :292, :353) to the new contract.
- New context tests, using `StagedDataAccess` over a real `LocalStagingStore`:
  - **Outdated list:** a record merged into the store (simulating a sync) isn't deleted or overwritten by the screen's next save.
  - **Field patch:** editing one field while the store holds a newer value of another field keeps both.
  - **Failed save:** with a data layer whose apply rejects once, the context reloads and the edit isn't resent after the next `revision` bump.
  - **Reorder** (where applicable): only moved records get new **Edit times**.
- `pnpm test:unit` passes.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Screen state

Code Source: src/state/GoalContext.tsx
Code Description: Relevant sites: save :189-203 with reconcile :109-135, persist/saveCheckIns :331, :336, stampBuiltPeriod, reorderGoals :303-311, reorderTrackers :312-330, check-in natural-key replace :288-290; callers src/components/goals/GoalSetActions.tsx:144-178 (tracker import) and src/components/goals/CheckInWizard.tsx:228.
Code Change Description: Replace whole-collection saves with `diffRecords` + `apply*Changes`, and simplify the reload guard as in R-2 and R-3.
