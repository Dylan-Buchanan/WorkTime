# Title: Split overflowing review-deck slides into labelled parts

## Tags

Complexity Classification: T3
Classification Reason: The change alters the `DeckPlan` slide model (one recap per goal becomes a group of parts), adds per-kind overflow budgeting, and every ID-keyed consumer must learn group semantics: `refreshDeckDerivations`, the appendix roster, `setGoalPlacement`, `moveSlide`, thin warnings, the renderer, the polish diff, and the preview controls. It is contained to the pure deck layer and its UI, with no schema, sync, or persistence change, but it touches 7 production files and 5 heavily-pinned test suites.

Severity: Medium
Severity Reason: Overflowing slides make the exported review deck unreadable, which degrades a headline feature. Nothing is corrupted, persisted, or lost, and `fit: "shrink"` provides a partial workaround, so this is a quality/usability defect rather than a destructive one.

Not blocked by research: ❌

### Research Needed

- Derive deterministic per-kind text budgets from the fixed boxes in `src/lib/goals/deck/render.ts`: `bullets()` (0.65, 1.55, 12.03 × 5.3 at 24pt), recap's Did/Current column (5.7 × 2.15), Planned block (5.7 × 1.6), and details block (12.03 × 1.85), including multi-line misses/appendix entries with `(due …)` and `Reason:` lines.
- Enumerate every slide-ID consumer and settle the group contract: `copyChanges.ts` matching, `deckPolishWorkflow` slide parity, `DeckAppendixEntry.recapSlideId`, `slideIndexById`, `setGoalPlacement`'s duplicate-match throw, `DeckPreview` selection/`data-deck-slide-id`, and `fixWarning` targets.
- Confirm how the part subtitle fits above the recap status pill (`y 1.85`) and Did/Current columns (`y 2.65`), and above `bullets()` (`y 1.55`), without colliding with the exported title at `y 0.45`.
- Confirm what the polish workflow requires of slide count and titles so an agent pass round-trips split parts without dropping or renumbering content.
- Check how part copy survives `refreshDeckDerivations` for preview edits, given the existing clone-and-recompute path.

## Issue Summary

`buildDeckPlan` produces one slide per kind and one recap slide per goal. Every slide is rendered into a fixed box with `fit: "shrink"` (`src/lib/goals/deck/render.ts`), so when a recap, misses, next-plans, closing, or appendix slide holds a lot of text, PowerPoint shrinks it and still lets it overflow the page. The deck is then hard to read.

The deck plan should estimate whether each content slide's copy fits the slide, and when it does not, break that slide into consecutive parts. Parts show a `Part N of M` subtitle under the unchanged title, appear as real slides in the preview, and export as separate PowerPoint slides. Title and Progress slides never split, and slides that already fit stay exactly as they are.

## Steps to Reproduce the Issue

1. Open a goal tracker whose current period has several goals with long Did/Current copy and many planned items, plus several misses.
2. Select **Build deck** and open the preview; the recap and misses cards hold dense copy.
3. Export the deck and open the `.pptx`.
4. Observe that long text is shrunk and still runs past the slide's content area, so bullets are clipped or unreadably small instead of continuing on a new slide.

## Requirements to Complete the Issue

1. **R-1** — When a content slide's copy exceeds the slide's estimated text budget, `buildDeckPlan` emits consecutive parts, each within budget. Only `recap`, `misses`, `next-plans`, `closing`, and `appendix` slides are eligible; `title` and `progress` never split.
2. **R-2** — Every part shows a `Part N of M` subtitle directly beneath the slide title in both the in-app preview and the exported `.pptx`. The slide title text itself is unchanged.
3. **R-3** — A slide that fits stays a single slide: same title, no part subtitle, and its current slide ID.
4. **R-4** — Splits happen only between whole items and never inside one item: planned items, miss items, next plans, commitments, appendix entries, and the recap's Did/Current/miss-reason/evidence blocks each move as a unit and appear exactly once across the parts. An item that alone exceeds the budget occupies a part by itself and is left for the renderer to shrink.
5. **R-5** — Each recap part repeats the goal header so it reads on its own: goal title, status pill, project/achieved/slip/habit cues, and metric line.
6. **R-6** — Parts have unique, stable IDs. Recap parts use `recap:<goalId>:<n>` and keep their `goalId`, so `appendixEntriesByGoal` stays one entry per goal and the appendix roster lists each appendix goal once.
7. **R-7** — Hide, move (both the move buttons and drag reorder), and promote/demote apply to the whole group. Parts of a group stay contiguous and never interleave with another slide.
8. **R-8** — Pre-export warning targets and preview selection resolve a split group without error, and **Fix** on a goal warning selects the group's first part.
9. **R-9** — The talk-length estimate counts each original word once, and the visible-slide count includes every part.
10. **R-10** — Thin warnings are still emitted once per goal or slide, not once per part.
11. **R-11** — Splitting is computed at build/rebuild only. Preview edits never create, remove, or renumber parts, and rebuilding from the same inputs produces the same parts and IDs.
12. **R-12** — The optional polish pass still applies and reports copy changes for split slides, keeping slide parity and never silently dropping part content when polished text is longer.
13. **R-13** — Every part renders as its own PowerPoint slide with its own notes and suggested time, and hidden groups are excluded from the export exactly as hidden single slides are today.
14. **R-14** — `docs/FEATURES.md` describes the automatic part splitting in the review-deck entry.

## Testing

- `src/lib/goals/deck/plan.test.ts`:
    - Add coverage per eligible kind that an over-budget slide becomes the expected number of parts, in order, with the expected IDs.
    - Assert no item is lost or duplicated across parts, and that an oversized single item gets its own part.
    - Assert a fitting slide keeps its existing ID and does not gain parts.
    - Assert split recaps keep one `appendixEntriesByGoal` entry per goal and one roster line per goal.
    - Assert warnings are emitted once per group and the estimate's visible-slide/word totals are correct.
    - Assert rebuilding from identical inputs yields identical part IDs.
- `src/lib/goals/deck/render.test.ts` (uses the mocked `pptxgenjs` slide list):
    - Each part maps to one slide and the `Part N of M` subtitle is added beneath the title.
    - Unsplit slides keep their current render calls, and a hidden group emits no slides.
- `src/components/goals/DeckPreview.test.tsx`:
    - The part subtitle is visible; Hide hides every part; move buttons and drag move the group as a block; promote/demote moves all parts.
    - Editing a part's copy does not add, remove, or renumber parts.
- `src/lib/goals/deck/copyChanges.test.ts` and `src/lib/agent/deckPolishWorkflow.test.ts`: split slides still match by ID and a polish pass reports changes without dropping part content.
- Run `pnpm test:unit` and `pnpm run build`.

## Context

### New Files

None required.

### Change Files

#### Deck plan construction

Code Source: `src/lib/goals/deck/plan.ts`
Code Description: `buildDeckPlan` assembles exactly one slide of each kind plus one recap per included goal, then calls `refreshDeckDerivations`. Recap IDs are `recap:${goal.id}`.
Code Change Description: R-1, R-4, R-6, R-11 — measure each eligible slide after it is built and expand it into consecutive parts before the deck derivations run. Part creation must be deterministic and must not alter a slide that fits.

```ts
const slides: DeckSlide[] = [
    buildTitleSlide(...),
    ...recaps,
    buildMissesSlide(missItems),
    buildNextPlansSlide(nextPlanItems),
    buildProgressSlide(series),
    buildClosingSlide(commitments),
];
```

```ts
return {
    id: `recap:${goal.id}`,
    kind: "recap",
    title: goal.title,
    ...
};
```

#### Slide model

Code Source: `src/lib/goals/deck/types.ts`
Code Description: `DeckSlideBase` carries `id`, `kind`, `title`, `notes`, `suggestedSeconds`, and `isHidden`. Each kind adds its own content arrays. `DeckPlan` holds `slides`, `appendixEntriesByGoal`, `warnings`, and `estimate`.
Code Change Description: R-2, R-6 — slides need to carry their part position (`N` and `M`) so the preview and renderer can draw the subtitle and group them. Existing kind-specific fields stay unchanged.

```ts
export interface DeckSlideBase<K extends DeckSlideKind> {
    readonly id: string;
    readonly kind: K;
    title: string;
    notes: string;
    suggestedSeconds: number;
    isHidden: boolean;
}
```

#### Renderer

Code Source: `src/lib/goals/deck/render.ts`
Code Description: `renderDeck` renders one PowerPoint slide per plan slide. `text()` draws a text box at a fixed position/size; `bullets()` draws the 24pt list at `0.65, 1.55, 12.03 × 5.3`; `recap()` draws the goal title at `y 1.3`, status pill at `y 1.85`, Did/Current at `y 2.65`, Planned heading at `y 2.65`/items `y 3.2`, and details at `y 5.05`. All use `fit: "shrink"`.
Code Change Description: R-2, R-13 — draw the `Part N of M` subtitle under the existing slide title (which is drawn at `y 0.45`, size 36) on every part, without moving the existing content boxes into a collision on recap slides where the status pill sits at `y 1.85`.

```ts
function bullets(slide: Slide, lines: string[], x = 0.65, y = 1.55, w = 12.03, h = 5.3) {
    if (lines.length === 0) return;
    slide.addText(lines.map(line => ({ text: line, options: { bullet: { indent: 22 }, breakLine: true } })), {
        x, y, w, h, fontFace: "Arial", fontSize: 24, color: TEXT,
        margin: 0, valign: "top", paraSpaceAfter: 16, fit: "shrink",
    });
}
```

```ts
for (const source of plan.slides) {
    if (source.isHidden || (source.kind === "recap" && source.placement === "appendix")) continue;
    const slide = presentation.addSlide();
    ...
}
```

#### Deck preview

Code Source: `src/components/goals/DeckPreview.tsx`
Code Description: Renders every plan slide as a card with editable title/body/notes and per-slide controls: `Hide slide`, `Move up`/`Move down` (recaps only), and `Promote to appendix`/`Demote to body` (recaps only). It builds `recapByGoalId` from `slide.goalId`, `visibleRecapIds` for drag sorting, and `fixWarning` resolves warning targets to a slide ID.
Code Change Description: R-2, R-7, R-8, R-11 — show the part subtitle in the card, and make every control operate on the slide's part group rather than one card: hide all parts, move the group as a block, promote/demote all parts, and select the first part from a warning. Editing a card must not re-run splitting.

```tsx
const recapByGoalId = new Map(recapSlides.map(slide => [slide.goalId, slide]));
const visibleRecapIds = visibleSlides.filter(isRecapSlide).map(slide => slide.id);
```

#### Appendix and warning derivations

Code Source: `src/lib/goals/deck/plan.ts`
Code Description: `refreshDeckDerivations` rebuilds retained appendix entries keyed by `goalId` and collects roster entries from recaps with `placement === "appendix"`. `setGoalPlacement` throws on duplicate recap matches for a goal ID. `findThinWarnings` groups misses by goal and iterates recaps.
Code Change Description: R-6, R-7, R-10 — these paths must treat parts as one goal group: one appendix entry per goal, one roster line per goal, promotion/demotion affecting all parts, and warnings deduplicated per group.

```ts
const matches = plan.slides
    .map((slide, index) => slide.kind === "recap" && slide.goalId === goalId ? index : -1)
    .filter(index => index >= 0);
if (matches.length === 0) throw new RangeError(`Unknown deck goal: ${goalId}`);
if (matches.length > 1) throw new RangeError(`Duplicate deck goal: ${goalId}`);
```

#### Copy-change diff and polish

Code Source: `src/lib/goals/deck/copyChanges.ts`, `src/lib/agent/deckPolishWorkflow.ts`
Code Description: `findDeckCopyChanges` matches slides by ID and field label. The polish workflow sends the plan to an agent and requires the returned slide set to line up.
Code Change Description: R-12 — split parts must round-trip through polish with stable IDs and slide parity, so the diff reports changes on parts instead of dropping them.

#### Feature documentation

Code Source: `docs/FEATURES.md`
Code Description: Line 65 describes review decks as building, previewing, reordering, hiding, editing, and promoting recaps to the appendix.
Code Change Description: R-14 — add that over-long slides are automatically split into labelled parts.

## Notes

- `fit: "shrink"` in `render.ts` is why the current overflow is silent: PowerPoint scales the text but does not stop it from extending past the box.
- Keeping fitting slides untouched protects the existing inventory assertions in `plan.test.ts` (`ids(plan)` expects `recap:<goalId>`) and the render tests that assert one slide per plan slide.
