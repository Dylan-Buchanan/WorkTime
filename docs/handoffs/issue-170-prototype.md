# Handoff: seasonal theming prototype (issue #170)

Build a throwaway prototype that lets the user judge colours, artwork, and motion before M-001 is implemented. Use the `prototype` skill, UI branch, on the existing pages.

## Read first

- `GLOSSARY.md`, the Appearance and Timer terms
- `docs/work/milestones/M-001-an-app-that-changes-with-the-year.md`
- `docs/work/features/`: F-020, F-021, F-022, F-023. These hold every decision made so far. Do not reopen them.
- `docs/THEME.md`, for how colours work today

## Questions to answer

1. **Composition:** which way of arranging a scene looks best and stays out of the way?
2. **Artwork strength:** how strong is Full on the timer page, and how faint are the edges elsewhere?
3. **Motion:** how fast and how much during a **Work period**, on a break, and when idle? Is it calm enough to work beside?
4. **Status colours:** how far can they shift and still read at a glance?
5. **Hard cases:** does Halloween stay readable, does Forest keep work and break apart, and is Dusk still legible?

## What to build

Work on the real timer page (`/`) and Projects board (`/projects`), in light and dark.

**Three variants**, switched with `?variant=`. Each arranges the scene differently:

- **A, Horizon:** a landscape along the bottom, with open space above
- **B, Frame:** elements reach in from the corners and sides, with a clear middle
- **C, Atmosphere:** large soft shapes across the whole background, with little detail

**Looks**, each working in all three variants where it has a scene:

| Look | Kind | Motion |
| ---- | ---- | ------ |
| Winter | **Season** | Falling snow |
| Fall | **Season** | Falling leaves |
| Spring | **Season** | A running stream, with occasional petals |
| Halloween | **Occasion** | Drifting fog, with an occasional bat |
| Forest | **Palette** | None, and no scene |
| Dusk | **Palette** | None, and no scene |

Also include today's look, for comparison.

**A floating control panel** with:

- variant, look, and light or dark
- Artwork: Full, Subtle, Off, plus a strength slider
- motion speed and amount sliders, with separate values for work, break, and idle
- status colour shift, from none to strong
- simulated timer state: work, break, paused, idle

The panel shows all current values as text with a Copy button, so the user can send back the exact settings they liked. It can be collapsed.

## Rules

- Branch `prototype/issue-170-seasonal-theming` from `docs/issue-170-seasonal-theming`. Commit there. Do not push or merge it.
- Read-only for user data. The simulated timer state changes only colours and motion. It never starts, stops, or records a real **Work period**.
- Keep everything in memory or the URL. Do not add storage keys.
- Mark the code as a prototype and keep it out of production builds.
- Draw scenes in code. Do not add dependencies or download images.
- Motion stops when the window is hidden and when the device asks for reduced motion. Offer an override for reduced motion in the panel, off by default, so it can still be judged.
- Do not build the real settings, date rules, messages, or the other four **Seasonal themes**.
- No tests or polish beyond what is needed to judge the look.

## Running it

- `pnpm dev`, then <http://localhost:3000>. Sign in with the local Supabase test user from `supabase/seed.sql`.
- To reset the local data: `supabase db reset`. Never use a hosted project.

## Finish with

- The command and links to open each variant on both pages.
- Screenshots of each variant on both pages, light and dark, for at least Winter and Halloween.
- Anything that made a decision in F-020 to F-023 hard or impossible, with the file and AC number.

Do not edit the work files. The user's verdict goes back into them in the planning session.
