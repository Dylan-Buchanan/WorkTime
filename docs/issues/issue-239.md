# Title: Sync: store fractional Work period credit at full precision and ignore single-precision rounding

## Issue Summary

`public.tasks.completed_pomodoros` and `public.pomodoro_logs.duration_minutes` are Postgres `real` (single precision). The engine credits fractional **Work periods** in double precision, so a value like `0.1 + 0.2` (`0.30000000000000004`) comes back from Supabase as `0.3`. Sync then reports a difference between the local record and its **Last-synced copy**. The result is a phantom **Pending item** and, together with #231's other cause, a sync that stops with "differs from the baseline but has no updated_at stamp".

This issue migrates both columns, and every live `::real` cast, to `double precision`. It also makes record comparison treat these two fields as equal when they match at single precision, because rows already stored rounded are not rewritten. See ADR-0001 (`docs/adr/0001-full-precision-work-period-credit.md`).

Parent tracking issue: #231. Feature file: `docs/work/features/F-001-uploads-never-stall.md`.

**Issues Required**: None

**Feature**: F-001 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-3, AC-4

## Requirements to Complete the Issue

1. R-1: A new migration changes `public.tasks.completed_pomodoros` and `public.pomodoro_logs.duration_minutes` to `double precision`, keeping their existing defaults and `>= 0` checks.
2. R-2: The same migration recreates every **currently live** database function that casts these values with `::real` (at least `persist_transition`, `complete_timer` and `apply_staged_sync_without_todos`), using `::double precision`. Older migrations are not edited. After the migration, no live function definition contains `::real`.
3. R-3: Record comparison treats `completed_pomodoros` and `duration_minutes` as equal when `Math.fround(a) === Math.fround(b)`. This applies only to these two keys. Every other number still compares exactly.
4. R-4: R-3 applies everywhere sync compares records: `deepValuesEqual` / `canonicalJson` (used by `merge.ts`, `LocalStagingStore.ts`, `StagedDataAccess.ts`, `timerCompletions.ts`) **and** the per-field `!==` comparisons in `mergeTaskRow`.
5. R-5: Timer and task engine semantics are unchanged. The engine still credits in double precision; nothing rounds values before saving.

## Steps to Reproduce the Problem

1. On the local Supabase stack, sign in and sync once.
2. Credit a task fractional Work periods that add up to a value that isn't exact at single precision (e.g. interrupted sessions adding to `0.1 + 0.2`).
3. Sync, then sync again. The second sync still counts the task as pending, because the pulled `0.3` differs from the local `0.30000000000000004`.

## Testing

- `src/lib/data/staging/serialization.test.ts` (new, or add to the closest existing test file): `deepValuesEqual({ completed_pomodoros: 0.1 + 0.2 }, { completed_pomodoros: 0.3 })` is true; the same for `duration_minutes`; `deepValuesEqual({ target_pomodoros: 0.30000000000000004 }, { target_pomodoros: 0.3 })` stays false; values that differ at single precision (e.g. `1` vs `1.5`) stay unequal. Nested objects (a task inside a record map) still get the rule.
- `src/lib/data/sync/merge.test.ts`: `buildPushPlan` on a record whose task differs from the **Last-synced copy** only by `0.30000000000000004` vs `0.3` produces an empty plan; `mergeTaskRow` doesn't treat that field as changed on either side.
- `src/lib/data/staging/LocalStagingStore.test.ts`: such a task isn't counted by `pendingCount`.
- `pnpm test:integration` (local stack): a task upserted with `completed_pomodoros = 0.1 + 0.2` through `apply_staged_sync`, and a log with a fractional `duration_minutes` through `complete_timer`, read back exactly equal.
- `pnpm test:unit` passes.

## Context

### New Files

#### Migration (R-1, R-2)

`supabase/migrations/<timestamp after 20261115010000>_full_precision_work_period_credit.sql`

```sql
alter table public.tasks alter column completed_pomodoros type double precision;
alter table public.pomodoro_logs alter column duration_minutes type double precision;
-- then: create or replace each live function that contains ::real, copied from
-- its latest definition with ::real replaced by ::double precision.
```

Find each function's latest definition by searching `supabase/migrations` for its `create or replace function public.<name>` and taking the newest file. Known live casts are in `20261108000000_log_work_window_id.sql` (`persist_transition` :37, :65; `complete_timer` :150, :167; `apply_staged_sync_without_todos` :302, :333). Older files (`20260801020000`, `20260802010000`, `20260804000000`, `20260805000000`) also contain `::real`, so confirm whether any function they define is still live and not later replaced. Keep `security invoker`, `set search_path = ''` and the existing grants.

### Remove Files

None.

### Change Files

#### Comparison rule (R-3, R-4)

Code Source: `src/lib/data/staging/serialization.ts`
Code Description: `canonicalJson` builds key-sorted JSON; `deepValuesEqual` compares two values by it. It is the single comparison used by change detection, pending counting and merges.
Code Change Description: When serializing an object property named `completed_pomodoros` or `duration_minutes` whose value is a number, serialize `Math.fround(value)` instead. Export a small helper (e.g. `creditValuesEqual(a, b)`) for direct field comparisons. Update the file comment to cite ADR-0001.
Files Using: `src/lib/data/sync/merge.ts`, `src/lib/data/staging/LocalStagingStore.ts`, `src/lib/data/StagedDataAccess.ts`, `src/lib/data/sync/timerCompletions.ts`

```ts
export function canonicalJson(value: unknown): string {
    ...
    if (value !== null && typeof value === "object") {
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
    }
    ...
}
```

#### Per-field task merge (R-4)

Code Source: `src/lib/data/sync/merge.ts` (`mergeTaskRow`, ~:180-202)
Code Description: Three-way field merge for tasks; decides per field whether local and/or remote changed relative to the **Last-synced copy**.
Code Change Description: Replace the raw `!==` comparisons with a field comparison that uses the R-3 rule for `completed_pomodoros`.

```ts
for (const field of TASK_FIELDS) {
    const localChanged = base === undefined || localTask[field] !== base[field];
    const remoteChanged = base === undefined || remoteRow.value[field] !== base[field];
    ...
}
```

#### Pull conversion (reference only)

Code Source: `src/lib/data/SupabaseDataAccess.ts:229,239`
Code Description: The pull converts the columns with `Number(...)`. No change is needed; with `double precision` the value is exact.

## Notes

- Do not round in the engine (`src/lib/engine/timerCommands.ts`, `taskCommands.ts`). Engine tests already use `toBeCloseTo`.
- This issue alone doesn't remove the "no updated_at stamp" throw. #240 does.
