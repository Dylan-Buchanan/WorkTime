# Title: Data layer: save a batch of record changes instead of whole lists

## Issue Summary

Every list save in `DataAccess` takes the whole collection: `saveHabits(habits, completions)`, `saveTodos(todos, completions)`, `saveGoals(trackers, goals, checkIns)`, `savePetActivityRecords(records)` and the six `savePet*` collection methods. `StagedDataAccess` diffs that full set against the current staged record. It tombstones every staged row missing from the input and re-stamps every row that differs. A screen holding an outdated list (loaded before a sync brought in another **Surface**'s edits) therefore deletes rows it hasn't seen and overwrites newer values with a fresh **Edit time**.

This issue adds batch-change methods that apply only what the caller changed. It covers created records, field patches on existing records, and deletes (cascading to completions). Everything is applied in one `store.update` against the latest stored record. The old whole-list methods stay until #253 removes them, so screens can move over one at a time (#249–#252).

Feature file: `docs/work/features/F-003-lists-save-only-what-changed.md`. Segment: S-001.

**Issues Required**: #245, #246, #247 (F-002 ships first)

**Feature**: F-003 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-3, AC-4, AC-6

## Requirements to Complete the Issue

1. R-1: A generic change shape:

   ```ts
   export interface RecordChanges<T extends { id: string }> {
       create?: T[];
       patch?: Array<{ id: string; fields: Partial<T>; base: T }>;
       delete?: string[];
   }
   ```

   `base` is the caller's full copy, used only to recreate a record that is missing from the store (R-4).
2. R-2: New `DataAccess` methods, each applied in a single `store.update`:
   - `applyHabitChanges({ habits?, completions? })`
   - `applyTodoChanges({ todos?, completions? })`
   - `applyGoalChanges({ trackers?, goals?, checkIns? })`
   - `applyPetActivityChanges(changes)`
   - `applyPetCollectionChanges(kind, changes)` for schedule, nap, weight, training skill, fixation and notable event

   `savePetProfile` (single record) and `savePetReminderMarks` / energy methods are unchanged.
3. R-3: Semantics inside the update, per record:
   - **create:** write the value and stamp it.
   - **patch:** if the record exists, merge `fields` over the **current stored** value, and stamp only if the result differs.
   - **delete:** tombstone it.
   - **Untouched records:** neither the value nor the **Edit time** changes.
   - **Deleting a habit or to-do:** also tombstones its completions, with the same `habitId` / `todoId` provenance today's cascade writes (`StagedDataAccess.ts:522-534`).
   - **Stamps:** use F-002's canonical `nowTimestamp`, and keep the goal rule that a changed row's stamp is strictly after both its previous stamp and its **Last-synced copy** stamp (`:699-703`).
4. R-4: A patch for a record that is missing from the store (deleted by another **Surface** and merged in by a sync) recreates it as `{ ...base, ...fields }`, stamped now, and clears its tombstone. A completion create whose parent habit or to-do is missing, and isn't recreated in the same batch, is dropped.
5. R-5: Records whose value carries `updatedAt` (habits, to-dos, pets, goals) get the stamp written into the value as well, matching today's save behavior.
6. R-6: A shared pure helper `diffRecords<T>(previous: Record<string, T>, next: Record<string, T>): RecordChanges<T>` in `src/lib/data/recordChanges.ts`. It produces the creates, the field-level patches (only differing top-level fields, with `base = next[id]`) and the deletes between two snapshots. #249–#252 use it to turn a screen's state change into a batch.
7. R-7: `InMemoryDataAccess` implements the same methods with the same semantics.

## Testing

- New `src/lib/data/recordChanges.test.ts` for `diffRecords`: create, single-field patch, multi-field patch, delete, no-op (empty changes), nested object field (patched as a whole top-level field).
- `src/lib/data/StagedDataAccess.test.ts`, per collection type:
  - A patch only touches the listed fields. A concurrent field changed in the store survives.
  - Untouched records keep their stamps.
  - Deleting a habit tombstones its completions with provenance.
  - A patch on a missing record recreates it and clears the tombstone.
  - An orphan completion create is dropped.
  - An empty batch is a no-op and doesn't notify.
- `src/lib/data/InMemoryDataAccess.test.ts`: the same semantics.
- `pnpm test:unit` passes.

## Context

### New Files

- `src/lib/data/recordChanges.ts`: `RecordChanges<T>`, `diffRecords`, and a pure `applyRecordChanges(current, changes, stamp)` used by `StagedDataAccess`.

### Remove Files

None (#253 removes the old methods).

### Change Files

#### Interface (R-2)

Code Source: `src/lib/data/DataAccess.ts` (:138-166)

```ts
/** Full desired set, including archived trackers and achieved/dropped goals. */
saveGoals(trackers: GoalTracker[], goals: Goal[], checkIns: GoalCheckIn[]): Promise<void>;
saveHabits(habits: Habit[], completions: HabitCompletion[]): Promise<void>;
saveTodos(todos: Todo[], completions: TodoCompletion[]): Promise<void>;
savePetActivityRecords(records: PetActivityRecord[]): Promise<void>;
```

#### Staged implementation (R-3 to R-5)

Code Source: `src/lib/data/StagedDataAccess.ts` (`saveHabits` :491-545, `saveTodos` :560-590, `savePetActivityRecords` :607-637, `saveGoals` :685-721, `savePetCollection` :724-772)
Code Description: Today each method replaces the whole map after diffing (see `saveHabits`: `return { ...current, habits: nextHabits, ... }`).
Code Change Description: Add the `apply*Changes` methods next to them, reusing their stamp/tombstone/provenance logic, but starting from `current` and changing only the listed ids.
