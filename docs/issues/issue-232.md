# Title: Allow re-anchoring a goal tracker's cadence from the This period heading

## Tags

Complexity Classification: T4
Classification Reason: Shifting the anchor re-derives every period for the tracker (`firstPeriod`, `periodAt`, `previousPeriod`, `nextPeriod`, `dueState`, `earlyDeckState` all follow it), so the change reaches the pure goals engine, the `GoalContext` state layer, the Goals page UI, the habit/deck/slip/export consumers, and the staged-sync SQL RPCs. Existing `GoalCheckIn` rows are persisted and keyed by `goalId + periodStart`, so they must be re-mapped, and `upsertCheckIns`/`reconcile` actively reject or dedupe re-keyed rows. Clearing `lastBuiltPeriodStart` must bypass four separate forward clamps, one of which is a `greatest()` guard in a Supabase RPC that needs a migration.

Severity: Medium
Severity Reason: A user who anchors a tracker on the wrong week is permanently stuck on that grid: the only current escape is recreating the tracker, which discards the goals and check-ins attached to it. Nothing crashes, no stored data is corrupt today, and a tracker created correctly is unaffected, but there is no non-destructive workaround for the affected users.

Not blocked by research: ❌

### Research Needed

The user-visible behaviour is clear, but the change cannot be judged correct until these semantics are settled, because each one determines the shape of the implementation:

- Decide what a backward anchor shift means given that `firstPeriod` (`src/lib/goals/periods.ts:222`) floors the first period at `max(createdOn, cadenceAnchorAt)`. An anchor earlier than `tracker.createdAt` does not necessarily produce an earlier first period, and `createdOn` itself is derived from `tracker.createdAt` in `goalGrid` (`periods.ts:212`). Establish whether that floor stays, changes, or is surfaced to the user.
- Decide what "any valid cadence date" means for `monthly-weekday`. `monthlyBoundary` (`periods.ts:81-88`) only models "first matching weekday of the month" plus a snap rule when the 1st falls on Monday or Tuesday, and the model has no ordinal week-of-month. Shifting a monthly grid therefore has no obvious meaning today.
- Decide the deterministic check-in re-mapping rule when the cadence kind or `intervalWeeks` changes: which new period an old `periodStart` maps onto, what happens to check-ins that fall before the new first period (`periodAt` returns `null` there), and how the same-goal collision case is presented and resolved.
- Establish how to clear `lastBuiltPeriodStart` end to end. It is currently clamped in four places: the `updateTracker` throw (`src/state/GoalContext.tsx:254`), `maximumKey` in `save` (`GoalContext.tsx:194-198`), `maximumKey` in `reconcile` (`GoalContext.tsx:116`), and `greatest(...)` in `supabase/migrations/20261031000000_goal_staged_sync_rpc.sql:67` and `supabase/migrations/20261114000000_goal_project_links.sql:80`. Determine how a reset works without weakening the forward guard for ordinary deck builds or other clients.
- Confirm which downstream consumers need behaviour assertions once the grid reshapes: `src/lib/goals/habitMetric.ts` (bucket maxima/minima derived from cadence), `src/lib/goals/deck/plan.ts`, `src/lib/goals/slips.ts`, and `src/lib/goals/goalSetFile.ts` round-tripping.
- Confirm whether any change to `GoalCadence`'s shape is required (for example an ordinal for `monthly-weekday`). If it is, the cadence is validated in `src/lib/goals/cadence.ts`, `src/lib/goals/goalSetFile.ts:108-127`, `src/lib/goals/factories.ts:51`, and the Supabase staged-sync RPC, so a shape change is a serialized-format change and not just a UI change.

## Issue Summary

A goal tracker's period grid is derived from `GoalTracker.cadence` and `GoalTracker.cadenceAnchorAt`. The anchor is chosen once when the tracker is created (the "First period" select in `TrackerForm`, `src/components/GoalsPage.tsx:631-637`) and there is no way to change it afterwards: `updateTracker` (`src/state/GoalContext.tsx:253-264`) recomputes the anchor from today's date whenever the cadence rule changes and throws `RangeError("Cadence anchor must match the rule boundary")` if the caller supplies anything else.

So a user who accidentally schedules a tracker from the second week of the month instead of the first is stuck. Their only option is to delete and recreate the tracker, losing its goals and check-in history.

The "This period" label in the tracker's period spine (`src/components/GoalsPage.tsx:424`) should become a clickable control that opens a dialog for changing the tracker's cadence and its anchor: switching cadence kind, changing the interval, and shifting the schedule window forward or backward. Hovering the control should explain that the period schedule can be changed from there.

## Steps to Reproduce the Issue

Current user flow that exposes the gap:

1. Go to **Goals** and create a tracker, choosing a cadence (for example "Every 2 weeks" on Sunday) and a **First period** that lands in the second week of the month.
2. Add one or more goals and record a check-in for the open period.
3. Notice that the period boundaries are on the wrong week and try to correct them.
4. Try **Edit** on the tracker in the rail: the form shows cadence kind, N weeks, and weekday, but the **First period** select is only rendered for new trackers (`GoalsPage.tsx:631`), and saving a cadence change silently re-anchors the tracker to the next boundary after today (`GoalContext.tsx:259`).
5. The "This period" heading is static text and offers no way to change when the period is scheduled for.

## Requirements to Complete the Issue

1. **R-1** The "This period" label on an active tracker is an interactive control that is visually distinguishable as clickable in idle and hover/focus states, and remains identifiable as the period heading for assistive technology.
2. **R-2** Hovering or focusing that control renders a tooltip stating that the period schedule can be changed from it, following the existing tooltip pattern in the page (`role="tooltip"` with `aria-describedby`, `GoalsPage.tsx:301-311`).
3. **R-3** Activating the control opens an overlay dialog (`role="dialog"`, `aria-modal="true"`, labelled) that is dismissible with Escape and a close control, traps focus while open, returns focus to the trigger on close, and is not clipped or mis-sized by the page's scroller.
4. **R-4** The overlay shows the tracker's current cadence rule and a live preview of the resulting first period and current period ranges for the pending selection, so the user can see the effect before saving.
5. **R-5** The overlay can change the cadence rule itself: cadence kind and its parameters (weekday, and `intervalWeeks` from 1 upward) for both `every-n-weeks` and `monthly-weekday` trackers.
6. **R-6** The overlay can shift the schedule window forward and backward by whole cadence steps with no arbitrary step limit, and every chosen anchor is a valid occurrence of the chosen rule.
7. **R-7** Saving persists the chosen `cadence` and `cadenceAnchorAt` on the tracker without silently overriding the anchor, and the page reflects the new grid immediately (this-period range, countdown, due state, deck availability, check-in availability).
8. **R-8** Existing check-ins belonging to the tracker's goals are migrated onto the new grid instead of being orphaned. When the change would map more than one check-in for the same goal onto a single new period, saving is blocked until the user resolves each collision in the overlay by choosing which check-in survives or discarding the extras, and every surviving check-in keeps its goal and content.
9. **R-9** After a successful re-anchor the tracker's `lastBuiltPeriodStart` is null in local state and stays null after a sync round-trip, so a deck built on the old grid is not treated as built on the new one.
10. **R-10** Archived trackers show no trigger, and a failed save reports an error inside the overlay while leaving the tracker and check-ins unchanged (no partial writes).
11. **R-11** Existing behaviour is preserved: goal-set import still creates a brand-new tracker with a fresh anchor, `stampBuiltPeriod` remains the only path that advances the build stamp for ordinary deck exports, and the check-in wizard, due nudge, habit metric bucket limits, slip summary, and deck plan keep working on the re-anchored grid.

## Testing

- `src/lib/goals/periods.test.ts` / `src/lib/goals/cadence.test.ts`: cover the anchor-shift semantics that research settles, including a shift earlier than `createdOn`, a fresh anchor across a year boundary, and the `monthly-weekday` case. Existing grid tests must keep passing unchanged.
- A new pure-engine unit test beside `src/lib/goals/periods.ts`: assert the check-in re-mapping rule for interval changes in both directions, for a cadence-kind change, and for a same-goal collision (no silent data loss, deterministic ordering).
- `src/state/GoalContext.test.tsx`: assert `updateTracker` accepts a deliberate anchor that is a valid cadence occurrence, still rejects a non-occurrence and a `lastBuiltPeriodStart` patch, migrates the tracker's check-ins, clears the stamp, and refuses to write when a collision is unresolved. Update or replace the existing assertion at `GoalContext.test.tsx:130` that currently expects an arbitrary anchor to throw.
- `src/components/GoalsPage.test.tsx`: assert the "This period" heading is a button, that hovering/focusing it exposes the tooltip text, that opening the overlay traps/restores focus and closes on Escape, that the preview updates as cadence and anchor change, that the collision resolution UI blocks saving until resolved, and that an error renders without mutating the tracker.
- Integration test against local Supabase (`integration/`): assert the stamp clearing survives the staged-sync RPC round-trip rather than being restored by `greatest(...)`, and that migrated check-in rows persist with the new `period_start` values.
- `e2e/overlay-geometry.spec.ts` (or a sibling spec): assert the new overlay covers the viewport and is not clipped by an ancestor, following the existing containing-block guard for `backdrop-filter`/`transform` ancestors described in that file.
- Manual check with `pnpm supabase:start`: re-anchor a tracker that already has check-ins, then reload and run a sync to confirm the grid, check-ins, and deck-built state survive.

## Context

### New Files

Unknown until the research above settles the semantics. Follow the [Goals and decks guidance](../architecture.md#goals-and-decks). Put re-anchoring and check-in re-mapping logic and its unit tests in the pure Goals layer next to `src/lib/goals/periods.ts`. Put the dialog under `src/components/goals/`. File names and signatures are implementation choices.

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
Code Change Description: A re-anchor must be able to persist a chosen anchor; a cadence change must no longer silently re-anchor to "the next boundary after today".
Files Using: `src/components/GoalsPage.tsx:330` (tracker edit save), `archiveTracker`/`setGoalLifecycle` paths via `updateTracker`, `src/components/goals/TrackerRail.tsx`, `src/components/goals/GoalSetActions.tsx`.

```ts
// src/state/GoalContext.tsx:253-264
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

The contract is pinned by tests and by the public interface — `src/state/GoalContext.tsx:43`:

```ts
updateTracker(id: string, patch: Partial<Omit<GoalTracker, "id" | "createdAt" | "lastBuiltPeriodStart">>): void;
```

```ts
// src/state/GoalContext.test.tsx:130
expect(() => api.updateTracker(set.tracker.id, { cadenceAnchorAt: "2020-01-01" })).toThrow(RangeError);
```

Existing anchor validation to reuse — `src/state/GoalContext.tsx:242-252` and `src/lib/goals/periods.ts:134-143`:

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
Code Change Description: Migrating check-ins onto the new grid must go through a path that can re-key rows and that reports same-goal collisions instead of silently dropping a row.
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
// src/state/GoalContext.tsx:283-296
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

`pair` (`GoalContext.tsx:63`) is the natural key: `JSON.stringify([row.goalId, row.periodStart])`. `reconcile` (`GoalContext.tsx:109-135`) applies the same key against the staged baseline.

#### `lastBuiltPeriodStart` is clamped forward in four places (R-9)

Code Source: `src/state/GoalContext.tsx`, `supabase/migrations/20261031000000_goal_staged_sync_rpc.sql`, `supabase/migrations/20261114000000_goal_project_links.sql`
Code Description: The build stamp can advance but never retreat: the state layer rejects it in a patch, uses `maximumKey` on save and reconcile, and the RPCs use `greatest(...)`.
Code Change Description: Clearing the stamp on re-anchor must survive all four, without weakening the forward guard for ordinary builds.
Files Using: `src/components/GoalsPage.tsx` (`exportDeck` → `stampBuiltPeriod`), `src/components/goals/DeckEntry.tsx`, `src/lib/data/SupabaseDataAccess.ts:142,411`.

```ts
// src/state/GoalContext.tsx:189-198
const save = useCallback((stamp?: { trackerId: string; periodStart: LocalDateKey }): Promise<void> => enqueue(async () => {
    ...
    if (stamp) {
        const tracker = next.trackers[stamp.trackerId];
        if (!tracker) throw new RangeError("Unknown goal tracker");
        next.trackers[tracker.id] = { ...tracker, lastBuiltPeriodStart: maximumKey(tracker.lastBuiltPeriodStart, stamp.periodStart), updatedAt: new Date().toISOString() };
    }
    ...
```

```ts
// src/state/GoalContext.tsx:116 — reconcile
next.trackers[row.id] = { ...clone(tracker), lastBuiltPeriodStart: maximumKey(tracker.lastBuiltPeriodStart, staged.trackers[row.id]?.lastBuiltPeriodStart ?? null) };
```

```sql
-- supabase/migrations/20261031000000_goal_staged_sync_rpc.sql:67 (same pattern at 20261114000000_goal_project_links.sql:80)
last_built_period_start=greatest(public.goal_trackers.last_built_period_start,excluded.last_built_period_start)
```

`stampBuiltPeriod` is the only sanctioned writer today — `src/state/GoalContext.tsx:332-335`.

#### Cadence editing UI that already exists (R-5)

Code Source: `src/components/GoalsPage.tsx`
Code Description: `TrackerForm` already renders cadence kind, N weeks, and weekday selects and, for new trackers only, a "First period" candidate select built from `firstPeriodCandidates`.
Code Change Description: The overlay needs the same rule editing for existing trackers plus a shift control; the form's new-tracker-only "First period" select is the precedent for the candidate list.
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
Code Change Description: Any change to the shape of `GoalCadence` must be threaded through all of these; a pure UI-only change avoids the format work.
Files Using: `src/lib/goals/factories.ts:51`, `src/lib/goals/habitMetric.ts:115,168,186`, `supabase/migrations/20261031000000_goal_staged_sync_rpc.sql:64-67`.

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

- Scope was confirmed with the repo owner: check-ins are migrated rather than orphaned, both cadence kinds are editable, the trigger is always shown for active trackers, shift range is any valid cadence date, check-in collisions require manual resolution, and `lastBuiltPeriodStart` is cleared.
- The creation-floor interaction is worth checking by hand before committing to a UI: with `every-n-weeks` interval 2 anchored `2026-11-08` and a tracker created `2026-11-10`, the first period is `2026-11-22`; re-anchoring to `2026-11-01` yields `2026-11-15`, not `2026-11-01`, because `firstPeriod` floors at `createdOn`. The overlay should show the resulting first period so the user is not surprised.
- Shifting the anchor earlier than existing check-ins can leave those check-ins before the new first period, where `periodAt` returns `null`. That is a distinct case from the same-period collision and needs its own decision and copy.
- `GoalSetActions` import always creates a new tracker with fresh IDs and a fresh anchor (`src/lib/goals/goalSetFile.ts:330`); re-anchoring must not touch that path.
- No goals e2e spec exists today (`e2e/` has analytics, auth, habits, helpers, overlay-geometry, pets-sync, project-manager, responsive, resume-notes, timer), so overlay layout coverage would be a new spec or an addition to `overlay-geometry.spec.ts`.
