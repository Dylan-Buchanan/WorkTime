# Title: Merge Project Manager Projects and Tasks per item in staging and on the client

## Issue Summary

Issue-291 stores Project Manager Projects and Tasks as their own records and merges them per record in `apply_staged_sync`. This issue moves the client to match: the staging record holds per-item Project and Task maps with their own Edit times and tombstones, the pull merge resolves each item separately, the push sends only the items that changed, and every Project Manager write stamps only the items whose values changed. It also makes reading the Project Manager pure, so loading a board stages nothing.

**Issues Required**: #292

**Feature**: F-014 · **Executor**: codex/gpt-6.3-astra · **Covers**: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-11, AC-13

## Requirements to Complete the Issue

1. R-1: `StagedOwnerRecord` and `SyncSnapshot` carry `pmProjects`, `pmTasks`, `pmMeta`, `pmMetaUpdatedAt`, per-item `pmProjectUpdatedAt` / `pmTaskUpdatedAt`, and `pmProjectTombstones` / `pmTaskTombstones` instead of `pmState` / `pmUpdatedAt`. Pulls return stored deletions in the tombstone maps. The staging schema version moves to 14, and the migration explodes any stored `pmState` into the maps in both the working copy and `lastSynced`, exactly as v10→v11 rewrote goal links on both sides. (AC-1, AC-4)
2. R-2: `mergePulledSnapshot` merges the two maps item by item, using each item's Edit time with the remote winning an exact tie, and merges `pmMeta` as the only singleton. A local-only item is kept; a remote-only item is adopted; a tombstone beats an older stored row and loses to a newer one; a local winner is re-stamped strictly after the remote so the re-push is accepted. The whole-document `mergeSingletonValue` call for `pmState` is removed. (AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-12)
3. R-3: `planEntries` emits `pm_project:<id>` and `pm_task:<id>` entries for changed items and tombstones, with the same acknowledged-stamp discipline as tasks; `pendingRecordKeys` and the Pending item count derive from the same entries. A full wipe does not delete Project Manager records (it already preserves PM). (AC-4, AC-7)
4. R-4: `savePMState(state)` keeps its current public signature. The data layer diffs the incoming `{projects, tasks, meta}` against the stored maps, writes only changed items with the item's own `updatedAt` (falling back to now), records a tombstone with `deletedAt` for each removed item, and leaves unchanged items and their stamps untouched. Removing the last Project does not create a replacement. (AC-7, AC-9, AC-13)
5. R-5: `loadPMState()` rebuilds `{projects, tasks, meta}` from the maps and never writes. `ProjectManagerContext.applyServerState` and `reloadStagedPM` keep working unchanged, including the existing guard that refuses to apply a reload during an unsaved local edit. (AC-8)
6. R-6: `normalizeState` stops inventing data on read: no `General` Project when `projects` is empty, no new checklist item IDs, no `now()` Edit times for missing `updatedAt`/`createdAt`, and no `meta.initializedAt` invention. Minting stays where a record is genuinely created (`createProject`, `createTaskLocal`, checklist add). `buildDefaultState` may keep its General Project for a brand-new account. (AC-13)
7. R-7: `discardPendingChanges` rebuilds the per-item maps from `lastSynced` and clears all pending stamps, tombstones, `fullWipe`, and `pendingCompletions` as it does now, so a discard leaves no PM item pending. (AC-11)
8. R-8: Settings, timer, habits, to-dos, goals, pets, energy, and GitHub repositories keep their merge and push behavior; the existing singleton tests for those domains stay green. (AC-11)

## Testing

- `src/lib/data/sync/merge.test.ts`: replace the PM singleton cases (`:928-1051`, `:2259-2282`) with the per-item matrix: different Projects/Tasks from each side both survive; same item takes the later Edit time; exact tie adopts the account's; local-only item kept; remote-only item adopted; tombstone vs newer edit both directions; a Project tombstone does not remove its Tasks; `pmMeta` stays singleton LWW; a full wipe never deletes PM items.
- `src/lib/data/staging/LocalStagingStore.test.ts`: v13→v14 migration explodes `pmState` into maps in the working copy and `lastSynced`; a record with no `pmState` migrates to empty maps; discard restores maps from `lastSynced` and clears pending PM entries.
- `src/lib/data/sync/SyncCoordinator.test.ts`: pull → merge → push order with PM items; a `rejected_older` PM item stays pending and field-merges on the next sync; two PM items changed in one sync push two entries.
- `src/state/ProjectManagerContext.test.tsx`: mounting with unchanged stored data writes nothing; updating one Task stamps one item and leaves the other items' stamps identical; deleting a Project tombstones it and leaves its Tasks' `projectId` untouched; a pull landing during an unsaved edit does not resurrect deleted items on the next save (`:374-384` behavior preserved).
- `src/lib/pm/` or a new `normalizeState` test: reading an empty stored state returns empty maps and does not add a Project, ids, or stamps; creating a Task with no Project still creates General once.
- `e2e/sync-two-surfaces.spec.ts`: extend the PM section (`:162-186`) so two Surfaces editing different Tasks converge with no Pending item left, and a stale Surface cannot drop a Task the other created.
- Run `pnpm run build`, `pnpm run lint`, `pnpm run test:unit`, and the integration suite.

## Context

### New Files

None expected. If the diff logic in R-4 grows beyond a few helpers, put it in `src/lib/data/sync/pmRecords.ts` next to `cadenceEdits.ts` and unit test it there.

### Remove Files

None.

### Change Files

#### Staging shape and migration (R-1)

Code Source: `src/lib/data/staging/types.ts:62-90` (`SyncSnapshot`), `:141-236` (`StagedOwnerRecord`), `:238` (`STAGING_SCHEMA_VERSION`), `:963-1218` (`parseStagedOwnerRecord`), `:852-944` (`upgradeTimestamps`)

Code Description: PM is one `pmState: VersionedValue<SyncedPMState>` plus `pmUpdatedAt` on the record; the v12→v13 step canonicalises stamps on both the working and Last-synced copies.

Code Change Description: Add the eight new fields, bump the version to 14, and add a step that reads the old `pmState.value`/`lastSynced.pmState.value` and writes `pmProjects`/`pmTasks`/`pmMeta` plus their stamps on both sides. Canonicalise the new stamps in the same way v13 does so a format-only change is not a change. Keep the old fields out of the new record shape.

```ts
// shape, not the final type
pmProjects: Record<string, Project>;
pmProjectUpdatedAt: Record<string, string>;
pmProjectTombstones: Record<string, { id: string; deletedAt: string }>;
pmTasks: Record<string, PMTask>;
pmTaskUpdatedAt: Record<string, string>;
pmTaskTombstones: Record<string, { id: string; deletedAt: string }>;
pmMeta: {
    initializedAt: string;
}
```

#### Pull merge (R-2)

Code Source: `src/lib/data/sync/merge.ts:1163-1287` (`mergePulledSnapshot`), `:1239` (PM singleton), `:782-829` (`mergeSingletonValue`), `:838-902` (`mergeVersionedCollection`)

Code Description: `mergePulledSnapshot` calls `mergeSingletonValue<SyncedPMState>` for PM at `:1239` and in the full-wipe branch at `:1172`.

Code Change Description: Replace both PM calls with per-item merges over `pmProjects` and `pmTasks`. Match by item id only. Keep a local-only item, adopt a remote-only item, let a tombstone win only when its `deletedAt` is at or after the stored item's Edit time, and re-stamp a winning local item strictly after the remote (the `strictlyAfter` helper already used for tasks at `:262-272`). Merge `pmMeta` as a singleton.

#### Push plan and pending count (R-3)

Code Source: `src/lib/data/sync/merge.ts:1670-1696` (`pmEntry`), `:1704-1863` (`planEntries`), `:1872-1880` (`pendingRecordKeys`), `:1890-1899` (`buildPushPlan`)

Code Description: One `pmEntry` sends the whole document with a recovered stamp; the plan's PM entry is included when `pmUpdatedAt` differs from the baseline.

Code Change Description: Emit one upsert or tombstone per changed item and per tombstone, keyed `pm_project:<id>` and `pm_task:<id>`, each carrying its own acknowledged value and stamp. Include `pmMeta` as its own singleton entry. The pending count then follows the existing rule with no special case.

#### Writes stamp only what changed (R-4, R-5)

Code Source: `src/lib/data/StagedDataAccess.ts:971-977` (`savePMState`), `src/lib/data/DataAccess.ts` (`loadPMState`, `savePMState`)

Code Description: `savePMState` replaces `pmState` whole and sets `pmUpdatedAt = nowTimestamp(now)` on every call; the Project Manager context calls it from its save effect and from `StateSyncBridge`'s derived-field writes.

Code Change Description: Keep the signature. Read the stored maps, diff by deep-equal per item, write changed items with their own `updatedAt` (falling back to the write time), tombstone removed ids with `deletedAt`, and write `pmMeta` only when it changed. `loadPMState` rebuilds the document and performs no write.

#### Pure reads (R-6)

Code Source: `src/state/ProjectManagerContext.tsx:897-950` (`normalizeState` project and task normalization), `:1026` (`initializedAt`)

Code Description: `normalizeState` creates a `General` Project with `uuid()` when `projects` is empty, mints ids for checklist items, and stamps `createdAt`/`updatedAt`/`initializedAt` with `now()` when absent.

Code Change Description: Remove the invention from `normalizeState`: preserve ids and stamps as stored, assign checklist ids only when a checklist item is created, and let an empty board stay empty. Keep `buildDefaultState` and `createTaskLocal`'s General-project creation for genuinely new records.

#### Discard (R-7)

Code Source: `src/lib/data/staging/LocalStagingStore.ts:242-327` (`discardPendingChanges`)

Code Description: Rebuilds the record from `lastSynced`, including `pmState`.

Code Change Description: Rebuild `pmProjects`/`pmTasks`/`pmMeta` and their stamps from `lastSynced`, and clear the new tombstones. `petReminderMarks` stays untouched as today.

## Notes

- ADR-0005 records why the document stopped being the unit of conflict, including that a Project or Task now counts as one Pending item.
- Do not add per-field stamps to a Project Manager Task. It keeps one Edit time and wins or yields whole; the timer Task rows keep their field merge.
- The existing cross-Surface Pending item quirk in `docs/architecture.md:78` should be re-checked after this issue. If a title re-derivation still stages exactly one item, update the wording rather than the test.

- Part of the S-003 fix for #277: a stale Surface must not damage the account.
