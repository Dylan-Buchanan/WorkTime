# Title: Allow re-anchoring a goal tracker's cadence from the This period heading

**Feature**: F-006 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8

## Tags

Complexity Classification: T4
Classification Reason: Shifting the Cadence anchor re-derives every Period for the Goal tracker, so the change reaches the pure Goals layer, `GoalContext`, the Goals page, downstream consumers, and the staged-sync RPC. The change must move Check-ins keyed by `goalId + periodStart` and clear `lastBuiltPeriodStart` in the same operation. The current reconciliation and per-record sync paths handle those records independently.

Severity: Medium
Severity Reason: A user who anchors a tracker on the wrong week is permanently stuck on that grid: the only current escape is recreating the tracker, which discards the goals and check-ins attached to it. Nothing crashes, no stored data is corrupt today, and a tracker created correctly is unaffected, but there is no non-destructive workaround for the affected users.

Not blocked by research: ✅

## Approved Design

The [F-006 feature](../work/features/F-006-change-goal-tracker-cadence.md#acceptance-criteria) defines the editor, date selection, Check-in review, and Sync behaviour. [ADR 0003](../adr/0003-remap-check-ins-on-cadence-change.md) defines what **Keep all** combines.

## Issue Summary

A Goal tracker’s Period grid is derived from `GoalTracker.cadence` and `GoalTracker.cadenceAnchorAt`. The user chooses the anchor at creation with the **First period** control in `TrackerForm`. Later, `updateTracker` in `src/state/GoalContext.tsx` recomputes the anchor from today’s date whenever the Cadence rule changes and rejects an explicit anchor that differs from the computed one.

So a user who accidentally schedules a tracker from the second week of the month instead of the first is stuck. Their only option is to delete and recreate the tracker, losing its goals and check-in history.

The "This period" label in the tracker's period spine (`src/components/GoalsPage.tsx:424`) should become a clickable control that opens a dialog for changing the tracker's cadence and its anchor: switching cadence kind, changing the interval, and shifting the schedule window forward or backward. Hovering the control should explain that the period schedule can be changed from there.

## Steps to Reproduce the Issue

Current user flow that exposes the gap:

1. Go to **Goals** and create a tracker, choosing a cadence (for example "Every 2 weeks" on Sunday) and a **First period** that lands in the second week of the month.
2. Add one or more goals and record a check-in for the open period.
3. Notice that the period boundaries are on the wrong week and try to correct them.
4. Try **Edit** on the tracker in the rail. The form shows cadence kind, N weeks, and weekday. **First period** appears only for new trackers, and saving a Cadence change anchors it to the next boundary after today.
5. The "This period" heading is static text and offers no way to change when the period is scheduled for.

## Requirements to Complete the Issue

1. **R-1** The "This period" label on an active tracker is an interactive control that is visually distinguishable as clickable in idle and hover/focus states, and remains identifiable as the period heading for assistive technology.
2. **R-2** Hovering or focusing that control renders a tooltip stating that the period schedule can be changed from it, following the existing tooltip pattern in the page (`role="tooltip"` with `aria-describedby`, `GoalsPage.tsx:301-311`).
3. **R-3** Activating the control opens an overlay dialog (`role="dialog"`, `aria-modal="true"`, labelled) that is dismissible with Escape and a close control, traps focus while open, returns focus to the trigger on close, and is not clipped or mis-sized by the page's scroller.
4. **R-4** Derive the proposed Cadence anchor, first Period, and current Period preview with the same functions used after saving. Use the actual first Period start wherever the page labels that date.
5. **R-5** Move cadence kind, weekday, and `intervalWeeks` editing for existing Goal trackers into the overlay. Keep Cadence selection in the new-tracker form.
6. **R-6** Use `isCadenceOccurrence` for anchor validation. For every-N-weeks, support any matching weekday as an anchor and whole-Period stepping. For monthly-weekday, use the existing boundary for each starting month. Follow AC-3 for the anchor suggestion on rule changes.
7. **R-7** Saving persists the chosen `cadence` and `cadenceAnchorAt` on the tracker without silently overriding the anchor, and the page reflects the new grid immediately (this-period range, countdown, due state, deck availability, check-in availability).
8. **R-8** Compute one Check-in migration plan for the preview and save. It must represent Check-ins before the revised first Period, manual survivors, and **Keep all** merges under AC-4 and AC-5. Validate that plan before changing storage and preserve uniqueness by `goalId + periodStart`.
9. **R-9** After a successful re-anchor the tracker's `lastBuiltPeriodStart` is null in local state and stays null after a sync round-trip, so a deck built on the old grid is not treated as built on the new one.
10. **R-10** Archived trackers show no trigger, and a failed save reports an error inside the overlay while leaving the tracker and check-ins unchanged (no partial writes).
11. **R-11** Existing behaviour is preserved: goal-set import still creates a brand-new tracker with a fresh anchor, `stampBuiltPeriod` remains the only path that advances the build stamp for ordinary deck exports, and the check-in wizard, due nudge, habit metric bucket limits, slip summary, and deck plan keep working on the re-anchored grid.
12. **R-12** Stage the Cadence change and its Check-in changes as a single operation. Apply it atomically on Sync against the reviewed Check-ins. Report a stale review separately so the rest of the Sync can continue.

## Testing

- `src/lib/goals/periods.test.ts` / `src/lib/goals/cadence.test.ts`: cover an anchor earlier than `createdOn`, switching alternating weeks, a year boundary, and the `monthly-weekday` case. Existing grid tests must keep passing unchanged.
- Pure Goals layer tests beside `src/lib/goals/periods.ts`: cover interval changes in both directions, a cadence-kind change, a Goal created mid-Period, and Check-ins before the revised first Period. Assert that manual resolution and **Keep all** produce one Check-in per Goal and Period, with deterministic merge order and the field values specified in ADR 0003.
- `src/state/GoalContext.test.tsx`: assert the explicit Cadence edit accepts a deliberate anchor that is a valid cadence occurrence and rejects a non-occurrence. Cover the atomic Check-in moves and Built period reset, an unresolved preview, and a failed local save. Assert that ordinary `updateTracker` calls still reject direct writes to `lastBuiltPeriodStart`.
- `src/components/GoalsPage.test.tsx`: assert that **This period** opens the dialog, hover/focus exposes the tooltip, and the dialog traps/restores focus and closes on Escape. Cover the live preview, manual and bulk resolution, and error reporting when a save fails.
- Integration test against local Supabase (`integration/`): assert that the Built period reset and migrated `period_start` values survive a staged-sync round-trip. For a Check-in changed on another Surface, assert that Sync holds the whole Cadence edit for review and accepts unrelated records.
- Exercise Check-in and Review deck availability, habit metric bucket limits, Slip history, and Goal tracker file round-tripping with the revised Periods.
- `e2e/overlay-geometry.spec.ts` (or a sibling spec): assert the new overlay covers the viewport and is not clipped by an ancestor, following the existing containing-block guard for `backdrop-filter`/`transform` ancestors described in that file.
- Manual check with `pnpm supabase:start`: re-anchor a tracker that already has check-ins, then reload and run a sync to confirm the grid, check-ins, and deck-built state survive.

## Context

### New Files

Follow the [Goals and decks guidance](../architecture.md#goals-and-decks). Put re-anchoring and Check-in re-mapping logic and its unit tests in the pure Goals layer next to `src/lib/goals/periods.ts`. Put the dialog under `src/components/goals/`. Add a migration against the active staged-sync RPC. File names and signatures are implementation choices.

### Remove Files

None.

### Change Files

#### Static "This period" heading (R-1, R-2, R-3)

Code Source: `src/components/GoalsPage.tsx`
Code Description: The tracker's period spine renders "This period" as a plain heading next to the current period range. The whole spine block is already rendered only for non-archived trackers.
Code Change Description: Make the label an interactive control with a hover/focus tooltip, and open the cadence overlay from it.
Files Using: nothing else consumes this heading.

```tsx
// src/components/GoalsPage.tsx:422-426
<div data-goals-slot="check-in-entry" data-tracker-id={tracker.id} className="order-1 space-y-3 p-4 sm:p-5 xl:order-3">
    <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-indigo-200/80">This period</h3>
        {checkInCurrent && <time dateTime={checkInCurrent.periodStart} className="text-xs text-neutral-400">{periodRangeLabel(checkInCurrent)}</time>}
    </div>
```

The active-tracker condition that makes R-10 free — `src/components/GoalsPage.tsx:407`:

```tsx
{!tracker.isArchived && <div className={`order-2 flex flex-col border-b border-neutral-800 xl:col-start-2 xl:row-span-2 xl:row-start-1 xl:border-b-0 xl:border-l ${dueTracker ? "bg-amber-950/10" : "bg-neutral-950/40"}`}>
```

Existing tooltip pattern to follow — `src/components/GoalsPage.tsx:301-311`:

```tsx
<span className="relative inline-flex" onMouseEnter={() => setIntroOpen(true)} onMouseLeave={() => setIntroOpen(false)}>
    <button type="button" aria-label="About goal trackers" aria-describedby={GOALS_INTRO_ID} ... >
        <Info size={15} aria-hidden />
    </button>
    <span id={GOALS_INTRO_ID} role="tooltip" hidden={!introOpen} className="absolute left-1/2 top-full z-20 ...">
        {GOALS_INTRO}
    </span>
</span>
```

Existing clickable-text affordance in the same page — `GoalsPage.tsx:727`: `className="text-left hover:underline"`.

Overlay mounting constraint — `src/components/GoalsPage.tsx:465-475`:

```tsx
{/* Inline in the page flow, not an overlay: the only scroller on this page is <main>, so a wizard mounted outside it is clipped
    and its later goals are unreachable. */}
```

`TrackerDrawer` (`GoalsPage.tsx:529-568`) already implements Escape handling, a focus trap, and focus return to the trigger, and is mounted at the page root rather than inside `<main>`.

#### The anchor override that blocks the whole feature (R-6, R-7)

Code Source: `src/state/GoalContext.tsx`
Code Description: `updateTracker` derives the anchor itself and rejects any caller-supplied anchor that differs, so a deliberate shift cannot be expressed.
Code Change Description: Add an awaited Cadence edit path that takes the chosen anchor and reviewed Check-in migration plan. Keep ordinary tracker metadata edits on `updateTracker`.
Files Using: `src/components/GoalsPage.tsx` (tracker edit save), `archiveTracker` in `GoalContext`, `src/components/goals/TrackerRail.tsx`, `src/components/goals/GoalSetActions.tsx`.

```ts
// src/state/GoalContext.tsx · updateTracker
const updateTracker: GoalContextValue["updateTracker"] = (id, patch) => {
    if ("lastBuiltPeriodStart" in patch) throw new RangeError("Use stampBuiltPeriod to change the build key");
    const previous = stateRef.current.trackers[id];
    if (!previous) throw new RangeError("Unknown goal tracker");
    const cadence = normalizeGoalCadence(patch.cadence ?? previous.cadence);
    const changed = !same(cadence, previous.cadence);
    const anchor = changed ? firstPeriodCandidates(cadence, today(new Date()), 1)[0].periodStart : previous.cadenceAnchorAt;
    if (patch.cadenceAnchorAt !== undefined && patch.cadenceAnchorAt !== anchor) throw new RangeError("Cadence anchor must match the rule boundary");
    const row: GoalTracker = { ...previous, ...patch, name: (patch.name ?? previous.name).trim(), cadence, cadenceAnchorAt: anchor, id, createdAt: previous.createdAt, updatedAt: new Date().toISOString() };
    if (!isGoalTracker(row)) throw new RangeError("Invalid goal tracker");
    mutate(current => ({ ...current, trackers: { ...current.trackers, [id]: row } }));
};
```

The contract is pinned by tests and by `GoalContextValue` in `src/state/GoalContext.tsx`:

```ts
updateTracker(id: string, patch: Partial<Omit<GoalTracker, "id" | "createdAt" | "lastBuiltPeriodStart">>): void;
```

```ts
// src/state/GoalContext.test.tsx · tracker validation
expect(() => api.updateTracker(set.tracker.id, { cadenceAnchorAt: "2020-01-01" })).toThrow(RangeError);
```

Existing anchor validation to reuse is in `createTracker` in `src/state/GoalContext.tsx` and `isCadenceOccurrence` in `src/lib/goals/periods.ts`:

```ts
export function isCadenceOccurrence(rule: GoalCadence, key: LocalDateKey): boolean
```

```ts
const { cadenceAnchorAt: anchor = firstPeriodCandidates(input.cadence, today(now), 1)[0].periodStart } = input;
if (input.cadenceAnchorAt !== undefined && !isCadenceOccurrence(input.cadence, anchor)) {
    throw new RangeError("Cadence anchor must be a cadence occurrence");
}
```

#### Period derivation, the `createdOn` floor, and the monthly model (R-4, R-6)

Code Source: `src/lib/goals/periods.ts`
Code Description: Every period is derived from the anchor. `firstPeriod` floors at the later of the anchor and the tracker's creation date, and `monthlyBoundary` models only "first matching weekday of the month" with a snap when the 1st is a Monday or Tuesday.
Code Change Description: The overlay's preview and the persisted grid must both come from these functions, and backward shifts must behave predictably against the creation floor.
Files Using: `src/components/GoalsPage.tsx`, `src/components/goals/CheckInWizard.tsx`, `src/components/goals/DeckEntry.tsx`, `src/components/goals/TrackerRail.tsx`, `src/components/goals/GoalDueNudge.tsx`, `src/lib/goals/deck/plan.ts`, `src/lib/goals/habitMetric.ts`, `src/lib/goals/slips.ts`.

```ts
// src/lib/goals/periods.ts:212-229
export function goalGrid(tracker: GoalTracker): GoalGridInput {
    return {
        cadence: normalizeGoalCadence(tracker.cadence),
        cadenceAnchorAt: tracker.cadenceAnchorAt,
        createdOn: dateKey(new Date(tracker.createdAt)),
        isArchived: tracker.isArchived,
        lastBuiltPeriodStart: tracker.lastBuiltPeriodStart,
    };
}

export function firstPeriod(grid: GoalGridInput): GoalPeriod {
    const cadence = normalizeGoalCadence(grid.cadence);
    const anchor = parseKey(grid.cadenceAnchorAt);
    const floor = compareLocalDates(parseKey(grid.createdOn), anchor) >= 0
        ? grid.createdOn
        : grid.cadenceAnchorAt;
    return boundaryOnOrAfter(cadence, anchor, floor);
}
```

```ts
// src/lib/goals/periods.ts:80-88 — no ordinal week-of-month exists
function monthlyBoundary(year: number, month: number, weekday: Weekday): Date {
    const first = localDateAtNoon(year, month, 1);
    const day = first.getDay();
    const shift = day === 1 || day === 2
        ? -((day - weekday + 7) % 7)
        : (weekday - day + 7) % 7;
    return addLocalDays(first, shift);
}
```

`periodAt` returns `null` for a date before the first period (`periods.ts:231-248`), which is how check-ins can fall off the new grid.

#### Check-in identity and re-mapping (R-8)

Code Source: `src/state/GoalContext.tsx`, `src/state/types.ts`
Code Description: Check-ins are identified by `goalId + periodStart`. Re-keying an existing row id to a new `periodStart` is rejected, and reconciliation dedupes by that natural key.
Code Change Description: Apply the reviewed Check-in moves, merges, and deletions as a batch alongside the tracker update. Inspect `rekeyCheckIns`, `reconcile`, and the natural-key upsert in the active RPC for assumptions about retaining the row at the destination. A move into a key vacated by another Check-in must preserve the reviewed content and still produce one row for the key.
Files Using: `src/components/goals/CheckInWizard.tsx`, `src/components/goals/DeckPreview.tsx`, `src/lib/goals/deck/plan.ts`, `src/lib/goals/slips.ts`, `integration/` sync tests.

```ts
// src/state/types.ts:380-393
export interface GoalCheckIn {
    id: string;
    goalId: string;
    periodStart: LocalDateKey;
    ...
}
```

```ts
// src/state/GoalContext.tsx · upsertCheckIns
const upsertCheckIns: GoalContextValue["upsertCheckIns"] = rows => {
    if (!rows.every(isGoalCheckIn) || rows.some(row => !stateRef.current.goals[row.goalId])) throw new RangeError("Invalid goal check-in");
    mutate(previous => {
        const checkIns = { ...previous.checkIns };
        for (const row of rows) {
            const existing = Object.values(checkIns).find(candidate => pair(candidate) === pair(row));
            if (existing) delete checkIns[existing.id];
            const next = { ...clone(row), id: existing?.id ?? row.id };
            if (checkIns[next.id] && pair(checkIns[next.id]) !== pair(next)) throw new RangeError("Check-in ID belongs to a different natural key");
            checkIns[next.id] = next;
        }
        return { ...previous, checkIns };
    });
};
```

`pair` in `GoalContext.tsx` uses the natural key `JSON.stringify([row.goalId, row.periodStart])`. `reconcile` applies the same key against the staged baseline.

#### The Built period reset crosses local storage and Sync (R-9, R-12)

Code Source: `src/state/GoalContext.tsx`, `src/lib/data/StagedDataAccess.ts`, `src/lib/data/sync/merge.ts`, `supabase/migrations/20261201010000_per_record_staged_sync.sql`
Code Description: `reconcile`, `write`, and the ordinary save in `GoalContext` clamp `lastBuiltPeriodStart` forward. `StagedDataAccess` rejects a backward move, the sync merge chooses the latest date, and the active RPC uses `greatest(...)`. The RPC normally upserts tracker and Check-in rows independently.
Code Change Description: Tie the reset to the explicit Cadence edit so it survives each boundary. Preserve the forward guard for ordinary `stampBuiltPeriod` writes. Stage the reviewed inputs with the operation and validate them when applying it to the latest server state, so a Check-in edited or added on another Surface can send the whole operation back for review. Keep the remaining upload on its existing per-record path.
Files Using: `src/components/GoalsPage.tsx` (`exportDeck` → `stampBuiltPeriod`), `src/components/goals/DeckEntry.tsx`, `src/lib/data/SupabaseDataAccess.ts`.

```sql
-- supabase/migrations/20261201010000_per_record_staged_sync.sql:823
last_built_period_start=greatest(public.goal_trackers.last_built_period_start,excluded.last_built_period_start)
```

Update the [Goals and decks architecture guide](../architecture.md#goals-and-decks) with the explicit reset path when the implementation lands.

#### Cadence editing UI that already exists (R-5)

Code Source: `src/components/GoalsPage.tsx`
Code Description: `TrackerForm` already renders cadence kind, N weeks, and weekday selects and, for new trackers only, a "First period" candidate select built from `firstPeriodCandidates`.
Code Change Description: Move existing-tracker rule editing to the overlay and add anchor selection. Keep the rule and first-Period controls when creating a tracker.
Files Using: `src/state/GoalContext.tsx` (`NewGoalTrackerInput`, `createTracker`).

```tsx
// src/components/GoalsPage.tsx:615-637
<label className="grid gap-1">Cadence<select className={control} value={kind} onChange={event => {
    setKind(event.target.value as typeof kind);
    setSelectedStart("");
}}>
    <option value="every-n-weeks">Every N weeks</option><option value="monthly-weekday">Monthly weekday</option>
</select></label>
{kind === "every-n-weeks" && <label className="grid gap-1">Every N weeks<input className={`${control} w-24`} type="number" min="1" step="1" value={interval} ... /></label>}
<label className="grid gap-1">Weekday<select className={control} value={weekday} ...>
    {weekdays.map((day, index) => <option key={day} value={index}>{day}</option>)}
</select></label>
{!tracker && <label className="grid gap-1">First period<select className={control} value={selected?.periodStart ?? ""} ...>
    {candidates.map(({ periodStart, period }) => <option key={periodStart} value={periodStart}> ... </option>)}
</select></label>}
```

The cadence summary the overlay must keep in step — `src/components/GoalsPage.tsx:366-368`:

```tsx
<span className="rounded-full border border-neutral-700 bg-neutral-900/60 px-2.5 py-1 text-xs text-neutral-300">{tracker.cadence.kind === "monthly-weekday"
    ? `Monthly on ${weekdays[tracker.cadence.weekday]}`
    : `Every ${weekIntervalLabel(tracker.cadence.intervalWeeks)} on ${weekdays[tracker.cadence.weekday]}`}</span>
```

The anchor is also displayed to the user as prose — `src/components/GoalsPage.tsx:433`:

```tsx
<p className="text-sm text-neutral-400">First period started on <time dateTime={tracker.cadenceAnchorAt}>{tracker.cadenceAnchorAt}</time>.</p>
```

#### Cadence shape and serialization (R-5, R-11)

Code Source: `src/lib/goals/cadence.ts`, `src/lib/goals/goalSetFile.ts`
Code Description: The cadence shape is strictly validated in memory and in the goal-set file format, and the Supabase RPCs persist `cadence`/`cadence_anchor_at` directly.
Code Change Description: Reuse the existing `GoalCadence` shape and keep Goal tracker files compatible.
Files Using: `src/lib/goals/factories.ts`, `src/lib/goals/habitMetric.ts`, `supabase/migrations/20261201010000_per_record_staged_sync.sql`.

```ts
// src/state/types.ts:331-333
export type GoalCadence =
    | { kind: "every-n-weeks"; weekday: Weekday; intervalWeeks: number }
    | { kind: "monthly-weekday"; weekday: Weekday };
```

```ts
// src/lib/goals/goalSetFile.ts:108-127
function readCadence(value: unknown): GoalCadence {
    if (!isPlainObject(value)) invalid("tracker cadence must be an object");
    if (value.kind === "monthly-weekday") {
        requireKeys(value, MONTHLY_KEYS, "tracker cadence");
        return { kind: "monthly-weekday", weekday: readWeekday(value.weekday, "tracker cadence weekday") };
    }
    ...
```

## Notes

- `GoalSetActions` import uses `src/lib/goals/goalSetFile.ts` to create a new Goal tracker with fresh IDs and a fresh anchor. Keep re-anchoring on the existing-tracker edit path.
