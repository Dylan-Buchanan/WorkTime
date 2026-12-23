---
id: S-004
title: Colours that change with the year
scale: segment
parent: M-001
depends_on: []
status: draft
executor: gemini-4-neon-medium
adrs: []
---

# S-004 Colours that change with the year

## Goal

The user recolours the whole app with a **Palette**, and can let **Seasonal themes** take over by date. This is complete and useful without any artwork.

## Feature Order

| Order | Feature | Depends on | Parallel / Sequential |
| ----- | ------- | ---------- | --------------------- |

## Dependency Check

Seasonal themes follow Palettes, because both use the same colour sets and a **Season** that is off falls back to the user's **Palette**. No cycles.

## Done When

- Every **Palette** and **Seasonal theme** recolours every page in light and dark.
- The right **Seasonal theme** shows on every day of the year in Automatic.
- With no choice made, the app looks as it does today.

## Orchestrator Notes

- `docs/THEME.md` describes the colour system this extends. Update it with the work.
- The app must show the right colours on first paint. `index.html` applies the **Colour mode** before React loads, and `scripts/verify-pwa-build.mjs` checks for it.

## Test Environment

- Start command (and how to stop it): `pnpm dev`; stop with Ctrl+C.
- Base URL / port: <http://localhost:3000>.
- Test accounts and fixtures: the local Supabase test user created by `supabase/seed.sql`.
- Seed / reset procedure: `supabase db reset`. Never run the seed against a hosted project. Appearance choices are in browser storage, so a new browser profile resets them.
- Surface type: web.

## Sketch

**Palettes**

- Default (today's look, unchanged), Ocean (blue and teal), Forest (green), Ember (warm orange and clay), Rose (pink and plum), Dusk (warm and low-contrast).
- Changes fully: background tint, main accent, second accent. The second accent replaces violet, which mostly marks agents.
- Shifts slightly: status colours. Red stays clearly red.
- Never changes: **Project** colours, chart colours, exported decks.
- The **Work period** colour follows the main accent. Work and break stay clearly different in every look, above all in Forest and Christmas.
- Sign-in pages get the colours.
- Rough issues: colour sets and first paint; hardcoded colours and hues with two meanings; the picker.

**Seasonal themes**

| Seasonal theme | Kind | Dates |
| -------------- | ---- | ----- |
| Winter | **Season** | Dec 1 to the end of February |
| Spring | **Season** | Mar 1 to May 31 |
| Summer | **Season** | Jun 1 to Aug 31 |
| Fall | **Season** | Sep 1 to Nov 30 |
| Valentine's Day | **Occasion** | Feb 8 to 14 |
| Halloween | **Occasion** | Oct 15 to 31 |
| Thanksgiving | **Occasion** | Monday to Sunday of the week holding the fourth Thursday of November; Christmas wins on Dec 1 |
| Christmas | **Occasion** | Dec 1 to 26 |

- Modes: Off (default), Automatic, Pick one.
- Automatic has a switch for each of the eight, all on at first. An **Occasion** that is off shows the **Season** underneath. A **Season** that is off shows the user's **Palette**.
- Appearance section, top to bottom: **Colour mode**, Your palette, Seasonal themes, then Artwork and Motion (S-005). Choices apply at once.
- Picking a **Palette** while a **Seasonal theme** shows saves it and says "Winter is showing. Ocean returns when it ends." **Hide Winter** turns off that switch, or sets the mode to Off when the user picked Winter.
- A date change waits for the running **Work period** to end, then fades over about a second. With no **Work period** running it happens at midnight. Opening the app shows the right look straight away.
- In Automatic, one message per change: "Halloween is here until Oct 31", with **Hide**. It never repeats on later launches.
- Rough issues: calendar and choice rules; eight colour sets; settings; date change and message.

## Open Questions

- The prototype has to confirm how far status colours may shift.
