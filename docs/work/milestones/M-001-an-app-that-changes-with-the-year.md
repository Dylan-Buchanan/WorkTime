---
id: M-001
title: An app that changes with the year
scale: milestone
parent: none
depends_on: []
status: draft
executor: none
adrs: []
---

# M-001 An app that changes with the year

GitHub issue: #170.

## End State

WorkTime is open all day and always looks the same. After this milestone it stays fresh and can be made personal:

- The user chooses a **Palette** for the whole app.
- The user can let **Seasonal themes** follow the calendar, keep one they like, or leave them off.
- A **Seasonal theme** brings its own colours, a scene behind the app, and gentle motion on the timer page.

What wins when these goals conflict, in order: the app stays easy to read, it stays fresh, it can be customized, it is comfortable to look at.

Nothing changes for a user who does not ask for it. Every choice belongs to one **Surface** and is never synced.

## Completion Gate

| Check | What to be done | How to test | Threshold | Verified by |
| ----- | --------------- | ----------- | --------- | ----------- |
| [ ] Nothing changes unasked | Open the app with no appearance choices stored, and with only a stored **Colour mode** | Compare every page with the version before this milestone | No visible difference | |
| [ ] Always readable | Check every **Palette** and **Seasonal theme** in light and dark | Automated contrast check on the colour sets, then a visual pass over every page | Body text 4.5:1, large text and controls 3:1 | |
| [ ] Meaning survives | Compare **Blocked**, **Done**, warnings, and work and break in every look | User looks at the timer page and the Projects board | User can tell them apart at a glance | |
| [ ] The year is right | Step a test clock through a full year, including a year when Thanksgiving week reaches Dec 1 | Automated test | The right **Seasonal theme** on every day | |
| [ ] Calm enough to work in | Use a **Seasonal theme** with artwork and motion for real **Work periods** | User tries it | User approves | |

## Scope

### In

- Six preset **Palettes**.
- Eight **Seasonal themes**: four **Seasons** and four **Occasions**.
- Artwork behind every signed-in page, and motion on the timer page.
- Settings for all of it, in the Appearance section.

### Out

- Custom **Palettes** or a custom accent colour.
- Syncing appearance choices between **Surfaces**.
- A region or hemisphere setting. Dates are northern-hemisphere and US.
- More **Occasions** than the four listed in S-004.
- Seasonal sounds, app icons, or exported decks.

## Segments

| Order | Segment | Goal (one line) |
| ----- | ------- | --------------- |
| 1 | S-004 | The user picks a **Palette**, and **Seasonal theme** colours follow the calendar |
| 2 | S-005 | Each **Seasonal theme** has a scene behind the app, with motion on the timer page |

## Sketch

- S-004: Palettes; Seasonal themes.
- S-005: Seasonal artwork; Seasonal motion.

## Open Questions

- A throwaway prototype has to confirm the colour shifts, artwork strength, and motion before any file here becomes `ready`.

## Revisions

- None
