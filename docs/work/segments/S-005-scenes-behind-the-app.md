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

Each **Seasonal theme** has its own scene behind the app. On the timer page the scene moves gently, and it is livelier on breaks.

## Feature Order

| Order | Feature | Depends on | Parallel / Sequential |
| ----- | ------- | ---------- | --------------------- |
| 1 | F-022 | F-021 | Sequential |
| 2 | F-023 | F-022 | Sequential |

## Dependency Check

This segment needs the **Seasonal themes** and settings from S-004. Motion follows artwork, because it animates the scenes. No cycles.

## Done When

- All eight scenes show in light and dark, with text readable on every page.
- Motion follows the timer, the Motion setting, and the device's reduced-motion setting.

## Orchestrator Notes

- The app shell paints a solid background (`src/App.tsx`, `AuthenticatedShell`), so artwork behind the pages needs that to change.
- Analytics, Goals, Projects, and Pet put text straight on the background. The timer page does too, including the time remaining.
- Offline caching skips files over 2 MB by default.

## Test Environment

- Start command (and how to stop it): `pnpm dev`; stop with Ctrl+C.
- Base URL / port: <http://localhost:3000>.
- Test accounts and fixtures: the local Supabase test user created by `supabase/seed.sql`.
- Seed / reset procedure: `supabase db reset`. Never run the seed against a hosted project. Appearance choices are in browser storage, so a new browser profile resets them.
- Surface type: web.

## Open Questions

- The prototype has to confirm artwork strength and which motions stay.
