# Title: Goal check-in: replace the automatic Currently working on prefill with a manual fill button

## Tags

Complexity Classification: T2
Classification Reason: Contained to the goal check-in wizard, the evidence panel, its tests, and one docs entry; no schema, engine, sync, or data-model change. The only structural wrinkle is that in-progress evidence is currently computed inside `GoalEvidencePanel` while the new button lives in `CheckInWizard`.

Severity: Low
Severity Reason: Purely a data-entry ergonomics complaint. Nothing is corrupted today (the prefill only writes to an unsaved draft), and the field can already be cleared by hand; the harm is unwanted text on most check-ins.

Not blocked by research: ✅

## Issue Summary

When the check-in wizard opens for the current period, every goal card with a resolved project link silently writes the project's In Progress task titles into the **Currently working on** (`current`) field. For goals that are not really about the linked project's In Progress tasks, this boilerplate has to be deleted on nearly every check-in.

The prefill should stop being automatic. Instead, each goal card should get a button beside the "Currently working on" header that the user presses to fill the field with those task titles, so filling is an explicit choice.

## Steps to Reproduce the Issue

1. Create a goal tracker with an active goal linked (or inheriting) to a project that has at least one PM task in **In Progress**.
2. Open the goal tracker page and start a check-in for the open period.
3. Observe that **Currently working on** for that goal is already populated with the In Progress task titles (`Alpha, Beta`) without any user action.
4. Switch the check-in period to a past period and back to the open period; note the automatic write happens again.

## Requirements to Complete the Issue

1. **R-1** — Opening the check-in wizard (any goal, any period) no longer writes anything into `current`. A new or unedited draft's Currently working on field starts empty unless the stored check-in already has a value.
2. **R-2** — Each goal card in the currently open period renders a fill button next to the "Currently working on" header. Pressing it replaces the whole `current` value with the resolved project's In Progress task titles joined with `", "` (the existing `evidencePrefillText` format).
3. **R-3** — The fill button is not rendered when the selected period is not the currently open period (past or future), matching the existing rule that those periods never take today's In Progress titles.
4. **R-4** — The fill button is not rendered when the goal has no resolvable project link, or when that project has no In Progress tasks.
5. **R-5** — Pressing the button always replaces the field content, including hand-typed text, and updates the draft's `updatedAt` like other edits. Nothing is written until the user saves the check-ins.
6. **R-6** — The Evidence section no longer renders the read-only `In Progress: …` line or the `Refresh suggestions` button. The completed-task suggestion checkboxes, the `N tasks done · Xh` rollup, and the broken-project message are unchanged.
7. **R-7** — The habit metric strip's `Insert into Current` behavior is unchanged (append with duplicate guard), and using either path leaves slip comparison (`did`/`planned`) untouched.
8. **R-8** — Stored check-ins still load their saved `current` value, and a check-in that was previously auto-prefilled keeps whatever was saved.
9. **R-9** — No automatic write path to `current` remains in the evidence panel, and the ref bookkeeping that existed only to support the first-open prefill / freeze / refresh cycle is gone rather than left dead.
10. **R-10** — `docs/FEATURES.md` describes the manual fill instead of the auto-prefill/freeze/Refresh suggestions behavior.

## Testing

- In `src/components/goals/CheckInWizard.test.tsx`:
    - Rewrite the "prefills current from In Progress tasks…" test (around line 752) to assert the field stays empty on open, then becomes `Alpha, Beta` after pressing the new fill button.
    - Add a test that pressing the button after typing over the field replaces the typed text with `Alpha, Beta`.
    - Rewrite the past-period test (around line 782) to assert no fill button is rendered for the past period and `current` stays empty.
    - Add a case for a goal with no project link (and one whose project has no In Progress tasks) asserting the fill button is absent.
    - Update the habit-metric interaction test (around line 1033) so it no longer expects an auto-prefilled `current`.
- In `src/components/goals/GoalEvidencePanel.test.tsx`:
    - Replace the prefill/freeze/never-overwrite/past-period/re-baseline tests with assertions that mounting the panel never writes `current` and that the `In Progress:` line and `Refresh suggestions` button are gone.
    - Keep the checkbox toggle, hours rollup, and broken-project tests unchanged.
- `src/lib/goals/evidence.test.ts` — `evidencePrefillText` remains the text formatter; keep its existing coverage.
- Run `pnpm test:unit` (goals wizard/panel suites) and `pnpm run build`.

## Context

### Change Files

#### Check-in wizard card body

Code Source: `src/components/goals/CheckInWizard.tsx`
Code Description: Renders one card per active goal. `patchDraft(goalId, patch)` updates a draft in `drafts` state; `insertCurrent(goalId, text)` appends with a duplicate guard (used by the habit strip). The Currently working on field is a `<label>` wrapping the textarea (lines 338-340).
Code Change Description: R-1, R-2, R-3, R-4, R-5 — stop relying on the panel to seed `current`, and add a header row with the fill button and the field. The label currently wraps the textarea, so pressing a nested button would interact with the label; the header must be separated from the field (the textarea already has `aria-label={\`Current for ${goal.title}\``, which both tests and accessibility rely on, so keep that attribute).

```tsx
<label className="grid gap-1">Currently working on
    <textarea className={control} aria-label={`Current for ${goal.title}`} value={draft.current} onChange={event => patchDraft(goal.id, { current: event.target.value })} />
</label>
```

```tsx
const insertCurrent = (goalId: string, text: string) => {
    const updatedAt = new Date().toISOString();
    setDrafts(previous => {
        const row = previous[goalId];
        if (!row || row.current.includes(text)) return previous;
        return {
            ...previous,
            [goalId]: { ...row, current: row.current === "" ? text : `${row.current}\n${text}`, updatedAt },
        };
    });
};
```

The wizard already computes `resolvedProjectId` per goal (line 274) and gates the panel on it (line 305), and the panel is keyed `${goal.id}:${activePeriod.periodStart}` so it remounts on a period switch. `editingOpenPeriod` (line 136) and `current` (line 133) are already available for the open-period gate in R-3.

#### Evidence panel

Code Source: `src/components/goals/GoalEvidencePanel.tsx`
Code Description: Builds evidence from `usePM()` / `useAppState()` and owns the auto-prefill. The refs `frozenRef`, `lastSeenRef`, `prefilledRef`, `boundPeriodRef`, `overwritablePrefillRef` and the three effects at lines 68-117 exist to write `current` once on first open, freeze after a manual edit, and re-baseline on period and project changes. `refresh()` backs the `Refresh suggestions` button.
Code Change Description: R-1, R-6, R-9 — delete the prefill effects, the freeze/refresh refs, `refresh()`, the `In Progress: …` line (line 170), and the `Refresh suggestions` button (line 171). Keep `buildGoalEvidence`, the checkbox toggling, the summary rollup, and the broken-project branch.

```tsx
const text = evidencePrefillText(evidence.inProgress);
prefilledRef.current = text;
overwritablePrefillRef.current = null;
onChange({ current: text });
```

```tsx
{evidence.inProgress.length > 0 && <div className="flex flex-wrap items-center gap-2">
    <p className="text-xs text-neutral-500">In Progress: {evidencePrefillText(evidence.inProgress)}</p>
    <button type="button" className={button} onClick={refresh}>Refresh suggestions</button>
</div>}
```

The `onChange` prop type is `Partial<Pick<GoalCheckIn, "did" | "current" | "evidenceTaskIds">>`; after R-6 the panel may only patch `evidenceTaskIds`, and the in-progress titles for the header button (R-2) must be reachable from the wizard — today they are computed only inside this panel.

#### Evidence selector

Code Source: `src/lib/goals/evidence.ts`
Code Description: `buildGoalEvidence` derives `inProgress` from PM tasks with status `"In Progress"`, sorted by `sortOrder` then title then id. `evidencePrefillText(items)` joins titles with `", "`.
Code Change Description: R-2, R-4 — reuse both as-is; `evidencePrefillText` stays the single formatter for the filled text and the empty string it returns is the natural "nothing to fill" signal.

```ts
export function evidencePrefillText(items: readonly EvidenceInProgressItem[]): string {
    return items.map(item => item.title).join(", ");
}
```

#### Feature documentation

Code Source: `docs/FEATURES.md`
Code Description: Line 64 (Goals → Project evidence) currently states: "In Progress task titles can prefill an empty Current field for the open period; manual edits freeze the prefill until an explicit Refresh suggestions action."
Code Change Description: R-10 — describe the explicit fill button and drop the freeze/Refresh suggestions wording.

### New Files

None.

## Notes

- `src/lib/goals/evidence.test.ts` line 287 covers `evidencePrefillText`; it stays relevant because the formatter is reused for the manual fill.
- The habit strip's own `Insert into Current` button (`src/components/goals/HabitMetricStrip.tsx`) is deliberately left alone; only its now-misleading "prefill" interaction test needs updating.
