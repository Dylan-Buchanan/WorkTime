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
| 1 | F-020 | - | - |
| 2 | F-021 | F-020 | Sequential |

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

## Open Questions

- The prototype has to confirm how far status colours may shift.
