---
id: F-022
title: Seasonal artwork
scale: feature
parent: S-005
depends_on: [F-021]
status: draft
executor: gemini-4-neon-medium
adrs: []
---

# F-022 Seasonal artwork

## How It Works

Each **Seasonal theme** has a scene behind the app, with a light and a dark version. An **Artwork** setting controls its strength:

| Artwork | Timer page | Other signed-in pages |
| ------- | ---------- | --------------------- |
| Full (default) | The whole scene | Faint, along the edges |
| Subtle | Faint, along the edges | Faint, along the edges |
| Off | None | None |

Scenes are drawn in code. A **Seasonal theme** can use a supplied image for its whole scene on the timer page instead.

## User Flows

**Seeing a scene.** In Fall the user opens the timer page and sees a full scene around the timer. On the Projects board, only faint edges remain.

**Turning it down.** The user sets Artwork to Subtle, then Off. The Fall colours stay.

**Using a Palette.** The user sets Seasonal themes to Off. The scene goes away and the Artwork setting hides.

## Acceptance Criteria

- AC-1: All eight **Seasonal themes** have a scene in light and dark, at both strengths.
- AC-2: The Artwork setting works as in the table, applies at once, belongs to one **Surface**, and reaches other open tabs.
- AC-3: **Palettes** never show artwork, including when a **Season** is off in Automatic.
- AC-4: The area around the timer digits and controls stays clear. Text on the bare background of any page meets the contrast levels in the M-001 Completion Gate.
- AC-5: Artwork stays still while a page scrolls. It never takes clicks, focus, or space, and screen readers ignore it.
- AC-6: Dialogs, drawers, the full-screen deck preview, and the sign-in pages show no artwork.
- AC-7: On phones and narrow windows the scene is a low strip along the bottom.
- AC-8: Scenes fit any window size without stretching, gaps, or visible seams.
- AC-9: Artwork works offline. When a supplied image cannot load, the drawn scene shows.
- AC-10: When the **Seasonal theme** changes, its artwork changes with the colours, with the same timing.

## UI and Behavior Details

- The style is simple, flat, and layered. It uses the colours of its **Seasonal theme**.
- **Artwork** sits below the Seasonal themes control and appears only when that is Automatic or Pick one.

## Out of Scope

- Motion (F-023).
- Letting the user upload an image.
- Artwork inside cards, empty states, or icons.

## Decisions

- **Edges only outside the timer page.** Analytics, Goals, Projects, and Pet put text straight on the background.
- **Drawn first, image optional.** All eight can ship without waiting for images.

## Issues

| Order | Issue | Depends on | Parallel / Sequential |
| ----- | ----- | ---------- | --------------------- |

## Dependency Check

Needs the **Seasonal themes** and settings from F-021, in the earlier segment. No cycles.

## Sketch

1. Background layer, Artwork setting, image option, and one scene.
2. Remaining **Season** scenes.
3. **Occasion** scenes.

## Open Questions

- The prototype has to settle the composition of the scenes and both strengths.
