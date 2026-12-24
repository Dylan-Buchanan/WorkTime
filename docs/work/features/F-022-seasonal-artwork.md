---
id: F-022
title: Seasonal artwork
scale: feature
parent: S-005
depends_on: [F-021]
status: ready
executor: gemini-4-neon-medium
adrs: []
---

# F-022 Seasonal artwork

## How It Works

Each **Seasonal theme** has a **Scene** behind the app, drawn in code, with a light and a dark version. The user picks one of two styles for all of them:

- **Horizon** (default): a landscape along the bottom with open sky above.
- **Atmosphere**: large soft shapes across the whole background, with little detail.

An **Artwork** setting controls the strength:

| Artwork | Timer page | Other signed-in pages |
| ------- | ---------- | --------------------- |
| Full (default) | The whole **Scene** at full strength | Faint, along the edges |
| Subtle | Faint, along the edges | Faint, along the edges |
| Off | None | None |

## User Flows

**Seeing a Scene.** In Winter the user opens the timer page and sees snowy mountains on both sides of the timer. On the Projects board only faint edges remain.

**Changing style.** The user switches Scene style to Atmosphere. The mountains become soft bands of winter colour. Every other **Seasonal theme** uses Atmosphere from then on.

**Turning it down.** The user sets Artwork to Subtle, then Off. The colours stay.

**Using a Palette.** The user sets Seasonal themes to Off. The **Scene** goes away, and the Artwork and Scene style settings hide.

## Acceptance Criteria

- AC-1: All eight **Seasonal themes** have a **Scene** in both styles, in light and dark.
- AC-2: The Artwork setting works as in the table. Faint means 24% of full strength.
- AC-3: Artwork and Scene style apply at once, belong to one **Surface**, reach other open tabs, and are kept when Seasonal themes is turned off and on.
- AC-4: **Palettes** never show a **Scene**, including when a **Season** is off in Automatic.
- AC-5: On the timer page the area behind the timer column stays clear and follows the column when the **Task** details panel opens. The sidebar has no **Scene** behind it.
- AC-6: Text on the bare background of every page stays readable over the faint edges.
- AC-7: A **Scene** stays still while a page scrolls. It never takes clicks, focus, or space, and screen readers ignore it.
- AC-8: Dialogs, drawers, the full-screen deck preview, the top bar, and the sign-in pages show no **Scene**.
- AC-9: In windows narrower than 760 px the **Scene** is a faint strip along the bottom 17%, on every page.
- AC-10: A **Scene** fills any window size without stretching, gaps, or seams.
- AC-11: When the **Seasonal theme** changes, its **Scene** changes with the colours, with the same timing.
- AC-12: With no **Scene** showing, layout and stacking are the same as before this feature.

## UI and Behavior Details

- The drawing style is simple, flat, and layered. The Winter and Fall in the prototype (commit `666b17b`, see S-005) set the quality bar.
- **Artwork** (Full, Subtle, Off) sits below the Seasonal themes control and shows only in Automatic or Pick one.
- **Scene style** (Horizon, Atmosphere) sits below Artwork and shows only when Artwork is not Off.

What each **Scene** contains:

| Seasonal theme | Horizon | Atmosphere colours |
| -------------- | ------- | ------------------ |
| Winter | Snowy mountains, pines, moon, lit cabin | Ice blue, slate, pale gold |
| Valentine's Day | Rolling hills at dusk, blossom trees, low moon | Blush, pink, plum |
| Spring | Green hills, flowering trees, a stream | Mint, teal, blossom pink |
| Summer | Sea and sandy shore, dune grass, high sun | Aqua, sand, warm coral |
| Fall | Orange woods on rolling ridges, low sun, cabin | Amber, rust, plum |
| Halloween | Bare trees, crooked house, large moon | Purple, violet, pumpkin orange |
| Thanksgiving | Wheat field, barn, bare hedgerow, low sun | Wheat, fig, muted teal |
| Christmas | Snowy pines with string lights, lit village | Pine, snow white, berry, warm gold |

## Out of Scope

- Motion (F-023).
- Photos and other image files, supplied or uploaded.
- A different style for each **Seasonal theme**.
- **Scenes** inside cards, empty states, or icons.

## Decisions

- **Both styles, one setting.** The user liked both in the prototype. Horizon is the default because it says which **Season** it is more clearly. The third style, Frame, was dropped.
- **Edges only outside the timer page.** Analytics, Goals, Projects, and Pet put text straight on the background.
- **No image files.** The drawn **Scenes** were good enough, and an image would have to fit two styles.
- **Always faint in narrow windows.** The timer column fills the screen there, so no area can stay clear.

## Issues

| Order | Issue | Depends on | Parallel / Sequential |
| ----- | ----- | ---------- | --------------------- |
| 1 | issue-313 | - | - |
| 2 | issue-314 | issue-313 | Sequential |
| 3 | issue-315 | issue-313 | Parallel |

## Dependency Check

Needs the **Seasonal themes** and settings from F-021, in the earlier segment. issue-314 and issue-315 add **Scenes** to the layer from issue-313. No cycles.

## Open Questions

- None
