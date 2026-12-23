---
id: S-005
title: Scenes behind the app
scale: segment
parent: M-001
depends_on: [S-004]
status: draft
executor: gemini-4-neon-medium
adrs: []
---

# S-005 Scenes behind the app

## Goal

Each **Seasonal theme** has its own **Scene** behind the app, in the style the user prefers. On the timer page it moves gently, and it is livelier on breaks.

## Feature Order

| Order | Feature | Depends on | Parallel / Sequential |
| ----- | ------- | ---------- | --------------------- |
| 1 | F-022 | F-021 | Sequential |
| 2 | F-023 | F-022 | Sequential |

## Dependency Check

This segment needs the **Seasonal themes** and settings from S-004. Motion follows artwork, because it animates the scenes. No cycles.

## Done When

- All eight **Scenes** show in both styles, in light and dark, with text readable on every page.
- Motion follows the timer, the Motion setting, and the device's reduced-motion setting.

## Orchestrator Notes

- One PR for the segment. Issue order is in each feature file.
- The approved prototype is commit `666b17b` on the local branch `prototype/issue-170-seasonal-theming`. Its Winter and Fall are the quality bar. Its code is throwaway: reuse the drawing ideas, not the structure. Never merge it, and do not delete the branch until M-001 closes.
- Its Projects screenshots named Halloween show Winter. Look at Halloween in the running prototype instead.
- Analytics, Goals, Projects, and Pet put text straight on the background. The timer page does too, including the time remaining.

## Test Environment

- Start command (and how to stop it): `pnpm dev`; stop with Ctrl+C.
- Base URL / port: <http://localhost:3000>.
- Test accounts and fixtures: the local Supabase test user created by `supabase/seed.sql`.
- Seed / reset procedure: `supabase db reset`. Never run the seed against a hosted project. Appearance choices are in browser storage, so a new browser profile resets them.
- Surface type: web.

## Open Questions

- None
