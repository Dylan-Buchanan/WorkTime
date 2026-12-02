---
id: F-005
title: Readable Review deck slides
scale: feature
parent: none
depends_on: []
status: ready
executor: opus-5.5
adrs: []
---

# F-005 Readable Review deck slides

## How It Works

When a **Review deck** is built, content that would overcrowd a slide continues onto consecutive **Slide parts**. Each part starts with the same title and shows its position beneath it in the preview and PowerPoint export.

## User Flows

1. Build a **Review deck** with a dense **Recap**. See the **Goal** header on every part and its content spread across those parts.
2. Edit or polish the copy, reorder the **Recap**, or hide it. The parts retain their numbers and move or hide together.
3. Move the **Recap** to the **Appendix**. The roster lists the **Goal** once. Return it to the body to see all its parts and edits again.
4. Select **Fix** on a pre-export warning to reach the relevant part. Export the visible slides with separate speaker notes and suggested time for each.

## Acceptance Criteria

- AC-1 — Overcrowded Recap, Misses, Next plans, Closing, and Appendix slides split at build time. Title, Progress, and slides that fit keep their existing form. Identical build inputs produce the same parts and identities.
- AC-2 — Content moves in whole items. Each item appears once across the parts of its original slide. Every **Recap** part repeats the **Goal** title, **Goal health**, applicable cues, and **Goal metric**.
- AC-3 — Each part displays `Part N of M` below the title in the preview and PowerPoint. Each visible part exports with its own notes and suggested time.
- AC-4 — Hide, show, move buttons, and drag reorder keep parts together. Each **Goal** moved to the **Appendix** appears once in the roster and retains its full **Recap** for a return to the body.
- AC-5 — Warnings appear once per affected **Goal** or slide. **Fix** opens the first **Recap** part for a body **Goal**, the roster slide containing an **Appendix** **Goal**, or the first Misses part containing the **Goal**'s miss without a reason.
- AC-6 — Editing and polish preserve each part's identity and content placement. Titles, body copy, and notes can be edited independently, and the polish report identifies the affected parts.
- AC-7 — The talk-length estimate counts each visible part and its per-slide allowance. Repeated titles and **Goal** headers count once, and each part's own body copy and notes contribute to its time.
- AC-8 — The feature guide describes automatic splitting.

## Edge Cases

- A single oversized item stands alone and uses PowerPoint's shrink-to-fit. Copy made longer in the preview or by polish also uses shrink-to-fit on its existing part.
- Built **Appendix** parts keep their numbering and copy through placement changes. Extra roster entries go on the last part. When every **Goal** leaves the roster, the whole **Appendix** is omitted from preview and export until a **Goal** returns.
- If the build has no **Appendix**, sending a **Goal** there in preview creates a single roster slide.

## UI and Behavior Details

Parts are separate preview slides, with a numbered subtitle and independently editable speaker notes. The **Appendix** keeps all built numbers while it has any roster entries, even when some parts have no entries.

## Decisions

The **Recap** remains one summary per **Goal**. **Slide parts** are the numbered slides that carry it when its content needs more room. The same part behavior applies to the other eligible content slides.

## Issues

| Order | Issue | Parallel / Sequential |
|---|---|---|
| 1 | [issue-235](../../issues/issue-235.md) | Sequential |

## Open Questions

- None
