# Title: Sync: use one timestamp format everywhere so the same moment never looks like a change

## Issue Summary

PostgREST returns `timestamptz` values as `…T12:00:00.12+00:00` (trailing zeros dropped, sometimes microseconds), while the client writes `…T12:00:00.120Z` with `toISOString()`. Sync compares these as strings, so the same moment looks like a change. The clearest symptom: after this **Surface** pushes a habit or to-do, the **Last-synced copy** holds the `Z` form. The next pull returns `+00:00`, `mergeHabitRow` / `mergeTodoRow` see a difference, bump the **Edit time** by 1 ms (`strictlyAfter`) and re-push. That repeats on every sync, for every habit and to-do this **Surface** has edited, and it is the main cause of the **Pending item** count jumping (e.g. 27, then back to 2).

This issue makes every timestamp use one canonical format: UTC, ending in `Z`, with exactly 6 decimal places (microseconds, matching Postgres precision). Two canonical strings for the same moment are identical, and canonical strings sort in time order. Stored staging records are upgraded once.

Feature file: `docs/work/features/F-002-pending-count-you-can-trust.md`. Segment: S-001.

**Issues Required**: #239, #240, #241, #242, #243, #244 (F-001 ships first)

**Feature**: F-002 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-2, AC-3

## Requirements to Complete the Issue

1. R-1: A pure helper `canonicalTimestamp(value: string): string` converts any ISO-8601 timestamp (any offset, 0–9 fractional digits) to `YYYY-MM-DDTHH:MM:SS.ffffffZ`, preserving microseconds and truncating beyond 6 digits. It throws a typed error for unparseable input. Date-only values (`YYYY-MM-DD`) are never passed to it.
2. R-2: The pull canonicalizes every `timestamptz` column of every table before any `validate*` runs and before `pull()` reads row-level `updated_at`. Do this in one place: a per-table list of timestamp columns applied to raw rows in `page()` and to the `maybeSingle` singleton rows (settings, timer, PM). The research list is in Notes. `date` columns and `text` ids (e.g. `work_window_id`) are untouched. JSONB contents (timer, PM, goal `metric`/`planned`) come back verbatim and are not converted.
3. R-3: Every **Edit time** and timestamp the client writes for a synced field is canonical. That covers merge `now` stamps, `strictlyAfter`, #240's recovered **Edit time**, `StagedDataAccess` write stamps, and `updatedAt` / `createdAt` written into habit, to-do, pet, goal and energy values. Use a shared `nowTimestamp(date: Date)` that renders canonical form.
4. R-4: Timestamp ordering in sync compares canonical strings (or microsecond values). `timestampMs` / `Date.parse` must not be used for ordering, because they drop microseconds and turn distinct moments into ties. `strictlyAfter` returns the canonical moment 1 microsecond later.
5. R-5: A staging schema bump (`STAGING_SCHEMA_VERSION` 12 → 13) upgrades stored records on first load by converting every timestamp field to canonical form. That covers the `*UpdatedAt` stamp maps, tombstone `deletedAt`, journal `completedAt`, every `lastSynced` row and its `updatedAt`, and the timestamp fields inside local values listed in R-2/R-3. Values keep their meaning, no **Staged change** is lost, and a record that was not pending before the upgrade is not pending after it.
6. R-6: After a push and pull with no edits in between, habits and to-dos are not re-pushed (AC-3).

## Steps to Reproduce the Problem

1. On the local stack, edit a habit and sync.
2. Sync again without editing anything.
3. The second sync re-pushes the habit with an **Edit time** 1 ms later, and the badge briefly counts it.

## Testing

- New `src/lib/data/sync/timestamps.test.ts`:
  - `canonicalTimestamp` handles `+00:00`, `Z`, `-05:00`, 0/2/3/6/9 fractional digits, and throws on garbage.
  - Canonical strings sort in time order across the microsecond boundary.
  - `strictlyAfter` adds exactly 1 microsecond.
- `src/lib/data/SupabaseDataAccess.test.ts`: a pulled habit, task, to-do and settings row with `+00:00` timestamps comes out canonical, both in values and in the wrapper `updatedAt`. Date columns are unchanged.
- `src/lib/data/sync/merge.test.ts`: add `+00:00` fixtures. A habit pushed with a canonical stamp and pulled back with the same moment in `+00:00` form (pre-canonicalized by the transport) is not pushed again; the same for a to-do.
- `src/lib/data/staging/LocalStagingStore.test.ts` (or the staging migration tests): a v12 record holding `+00:00` and 3-digit `Z` timestamps loads as v13 with canonical timestamps, the same pending count, and identical values otherwise.
- `pnpm test:unit` and `pnpm test:integration` pass.

## Context

### New Files

#### Timestamp helpers (R-1, R-3, R-4)

`src/lib/data/sync/timestamps.ts`

```ts
/** UTC, 'Z', exactly 6 fractional digits. Throws InvalidTimestampError for unparseable input. */
export function canonicalTimestamp(value: string): string;
/** Renders a Date in canonical form (microseconds = 000). */
export function nowTimestamp(date: Date): string;
/** Negative, zero or positive, by moment. Inputs must be canonical. */
export function compareTimestamps(a: string, b: string): number;
/** The canonical moment exactly 1 microsecond after `value`. */
export function strictlyAfter(value: string): string;
```

### Remove Files

None.

### Change Files

#### Pull boundary (R-2)

Code Source: `src/lib/data/SupabaseDataAccess.ts` (`page`, ~:205; `pull`, which reads `row.updated_at` at ~:483, :495, :507, :527, :530, :551, :555, :560, :563; `validate*` at ~:218-350)
Code Change Description: Add `const TIMESTAMP_COLUMNS: Record<string, readonly string[]>` and canonicalize raw rows right after fetching.

```ts
private async page(table: string, ownerId: string, order: ...): Promise<any[]> {
    ...
    const chunk = response.data ?? [];
    rows.push(...chunk);
    ...
}
```

#### Merge ordering and stamps (R-3, R-4)

Code Source: `src/lib/data/sync/merge.ts` (`timestampMs` ~:132, `strictlyAfter` ~:148, `mergeTaskRow` / `mergeHabitRow` / `mergeTodoRow` stamp choices, every `now.toISOString()`), `src/lib/data/sync/timerCompletions.ts`, `src/lib/data/sync/SyncCoordinator.ts`, `src/lib/data/StagedDataAccess.ts` (about 22 `toISOString()` call sites across these files; check each one)
Code Change Description: Replace ordering by `timestampMs` with `compareTimestamps`, and stamp production with `nowTimestamp`. `timestampMs` may remain only where a millisecond number is genuinely needed (e.g. `isLiveTimer`).

#### Staging upgrade (R-5)

Code Source: `src/lib/data/staging/types.ts` (`STAGING_SCHEMA_VERSION` :217; `parseStagedOwnerRecord` and its version chain ~:719-979)
Code Change Description: Add 13 to the accepted versions and a v12 → v13 step, following the existing step pattern (e.g. the v10 → v11 goal-link migration documented at ~:728).

## Notes

Timestamp columns crossing the pull (from research; confirm against the migrations):
- **tasks:** `created_at`, `completed_at`, `updated_at`
- **pomodoro_logs:** `finished_at`
- **habits:** `created_at`, `updated_at`
- **habit_completions:** `created_at`, `updated_at`
- **todos:** `created_at`, `updated_at` (`due_date` is a date)
- **todo_completions:** `created_at`, `updated_at`
- **pet tables:** `created_at`, `updated_at`, plus:
  - activity: `occurred_at`, `schedule_occurrence_start`
  - nap: `started_at`, `ended_at`
  - weight: `measured_at`
  - skill and fixation: `resolved_at`
  - notable event: `occurred_at`
  - profile: `birth_date` is a date
- **goal_trackers:** `created_at`, `updated_at` (`cadence_anchor_at` and `last_built_period_start` are dates)
- **goals:** `achieved_at`, `dropped_at`, `created_at`, `updated_at`
- **goal_check_ins:** `created_at`, `updated_at` (`period_start` is a date)
- **energy_sessions:** `created_at`, `updated_at`
- **settings / timer_state / pm_state rows:** `updated_at`

The server stamps with `now()` at microsecond precision (column defaults, `coalesce(…, now())` in RPCs, the `touch_updated_at` trigger in `20260802000000_sync_metadata.sql:44-56`). That is why the canonical form keeps 6 digits.
