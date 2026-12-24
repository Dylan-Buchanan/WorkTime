---
id: F-020
title: Palettes
scale: feature
parent: S-004
depends_on: []
status: ready
executor: gemini-4-neon-medium
adrs: []
---

# F-020 Palettes

## How It Works

The user picks one of six **Palettes** in Settings › Appearance and the whole app recolours at once. **Colour mode** stays a separate choice, so every **Palette** has a light and a dark version.

| Palette | Character |
| ------- | --------- |
| Default | Today's look, unchanged |
| Ocean | Blue and teal |
| Forest | Green |
| Ember | Warm orange and clay |
| Rose | Pink and plum |
| Dusk | Warm and low-contrast, for comfort |

A **Palette** is more than an accent colour, because most of the app is grey:

- **Changes fully:** the tint of backgrounds, borders, and text; the main accent; the second accent, which marks agents.
- **Shifts slightly:** status colours, by at most 6 degrees of hue. Red stays clearly red.
- **Never changes:** **Project** and habit colours, chart colours, and exported decks with their slide previews.

## User Flows

**Choosing a Palette.** The user opens Settings › Appearance on the timer page and clicks Forest. The app turns green behind the settings. There is no Save button.

**Changing Colour mode.** With Forest chosen, the user switches from Dark to Light and sees the light version of Forest.

**Opening the app again.** The app opens in Forest from the first moment, with no flash of the Default colours. The sign-in pages are in Forest too.

**Two tabs.** The user picks Ember in one tab. Other open WorkTime tabs in that browser turn to Ember straight away.

## Acceptance Criteria

- AC-1: Six **Palettes** are offered, each with a light and a dark version. Default is chosen until the user picks another.
- AC-2: Default matches today's colours exactly in light and dark.
- AC-3: A **Palette** recolours every page, dialog, drawer, and message, and the sign-in pages.
- AC-4: The choice applies at once and is there from first paint on the next launch.
- AC-5: The choice belongs to one **Surface**. It is never synced and never counts as a **Staged change**.
- AC-6: A choice of **Palette** or **Colour mode** reaches every open tab of the same browser without a reload.
- AC-7: A missing or unreadable stored choice shows Default. When storage is blocked, the choice still works until the app closes.
- AC-8: **Project** colours, habit colours, chart colours, exported decks, and slide previews are the same in every **Palette**.
- AC-9: The **Work period** badge and ring use the main accent. The break badge and ring are green, or sky blue when the main accent is green or teal, as in Forest. In Default the ring stays as it is today, the same colour for both.
- AC-10: Errors, warnings, success, **Blocked**, and **Done** can be told apart at a glance in every **Palette**. Neither accent looks like a warning or an error.
- AC-11: Every **Palette** except Default meets the contrast levels in the M-001 Completion Gate.
- AC-12: The colour of the browser or window frame follows the **Palette** where it follows **Colour mode** today. It may settle just after launch.

## UI and Behavior Details

- The Appearance section starts with **Colour mode** (Light, Dark, System), then **Your palette**.
- **Your palette** is a grid of six swatches, each showing its background, main accent, and second accent with its name below. It fits the narrow timer page sidebar.
- The chosen swatch has a ring and a check mark, so the choice does not rely on colour alone.
- The swatches work as one radio group with arrow keys, and are usable while synced-data editing is locked, like **Colour mode** today.

## Out of Scope

- Custom **Palettes** and accent pickers.
- Hover previews.
- Artwork for **Palettes**.
- Reworking colours that carry several meanings today, beyond what AC-9 and AC-10 need.

## Decisions

- **Tint the greys, not only the accent.** An accent alone would hardly show.
- **Status colours keep their hue family**, so meaning never moves between looks.
- **Accents keep away from amber and red.** In the prototype (commit `666b17b`) a burnt orange button looked like a warning. Ember is a muted clay for this reason.
- **The second accent replaces violet.** Violet mostly marks agents, so agent items change colour but stay distinct.

## Issues

| Order | Issue | Depends on | Parallel / Sequential |
| ----- | ----- | ---------- | --------------------- |
| 1 | issue-306 | - | - |
| 2 | issue-307 | issue-306 | Sequential |
| 3 | issue-308 | issue-306 | Parallel |

## Dependency Check

First feature of the milestone. It depends on nothing. issue-307 and issue-308 both build on the colour sets in issue-306 and touch different files. No cycles.

## Open Questions

- None
