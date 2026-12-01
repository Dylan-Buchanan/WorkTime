# Title: Data layer: remove whole-list saves and prove the stale-list race is gone

## Issue Summary

After #249–#252, no screen calls the whole-list save methods (`saveHabits`, `saveTodos`, `saveGoals`, `savePetActivityRecords`, `savePetScheduleItems`, `savePetNapRecords`, `savePetWeightEntries`, `savePetTrainingSkills`, `savePetFixations`, `savePetNotableEvents`). This issue removes them from `DataAccess`, `StagedDataAccess` and `InMemoryDataAccess`. It moves the remaining test setups that seed data through them onto the batch methods or a test helper, and adds an integration test reproducing the race that motivated F-003.

Feature file: `docs/work/features/F-003-lists-save-only-what-changed.md`. Segment: S-001.

**Issues Required**: #249, #250, #251, #252

**Feature**: F-003 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-8, AC-9

## Requirements to Complete the Issue

1. R-1: The ten whole-list save methods are removed from the `DataAccess` interface and both implementations. `savePetProfile`, `savePetReminderMarks`, the energy methods and `savePMState` stay.
2. R-2: No production code references the removed methods (`rg "saveHabits|saveTodos|saveGoals|savePet(ActivityRecords|ScheduleItems|NapRecords|WeightEntries|TrainingSkills|Fixations|NotableEvents)" src` finds only test-helper code, if any).
3. R-3: Test setups that seeded data through the removed methods use a single test helper, e.g. `seedCollections(data, { habits, todos, goals, … })` built on the `apply*Changes` creates. There are many such calls, e.g. `GoalsPage.test.tsx` (~103), `PetPage.test.tsx` (~59), `CheckInWizard.test.tsx` (~52), and `InMemoryDataAccess.test.ts` (19).
4. R-4: Tests that asserted whole-list semantics are rewritten against the batch semantics or deleted where the behavior no longer exists. These include "structural omission tombstones", "repeated identical full-set saves" and "unchanged history in every payload" (`StagedDataAccess.test.ts` :799, :867, :902, :941, :1030, :1071, :1144; `goalsFoundation.test.tsx` :80, :103, :163, :187, :306; `GoalContext.test.tsx` :141, :210).
5. R-5: An integration test reproduces F-003 User Flow 1. Using `StagedDataAccess`, a `SyncCoordinator` with a fake remote and the habits context, a pull that adds H2 and renames H1 lands between the user's tick and its save. Afterwards the store holds H2 (not tombstoned), H1's new name, and the tick, and the next push carries only the tick.
6. R-6: The integration tests in `integration/localFirstSync.integration.test.ts` (:402, :602, :677) are updated to the batch API and pass against the local stack.

## Testing

- `pnpm test:unit` passes.
- `pnpm test:integration` passes on the local Supabase stack.
- The R-5 test fails if `HabitContext` is temporarily switched back to sending the whole list (sanity check, done locally, not committed).

## Context

### New Files

- A test helper (e.g. `src/test/seedCollections.ts`, or next to existing test utilities) for R-3.

### Remove Files

None.

### Change Files

#### Interface and implementations (R-1)

Code Source: `src/lib/data/DataAccess.ts` (:138-166), `src/lib/data/StagedDataAccess.ts` (`saveHabits` :491-545, `saveTodos` :560-590, `savePetActivityRecords` :607-637, `saveGoals` :685-721, `savePetCollection` :724-772 and its six wrappers), `src/lib/data/InMemoryDataAccess.ts` (:306-452)
Code Change Description: Delete the methods. Keep any private stamp/tombstone helpers that the `apply*Changes` methods from #248 reuse.
