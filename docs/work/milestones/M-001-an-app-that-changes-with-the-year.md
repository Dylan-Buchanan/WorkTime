---
id: M-001
title: An app that changes with the year
scale: milestone
parent: none
depends_on: []
status: ready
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
| [ ] Always readable | Check every new **Palette** and **Seasonal theme** in light and dark. Default is exempt: it stays as it is today | Automated contrast check on the colour sets, then a visual pass over every page | Text 4.5:1 on solid surfaces; no unreadable text over a **Scene** | |
| [ ] Meaning survives | Compare **Blocked**, **Done**, warnings, and work and break in every look | User looks at the timer page and the Projects board | User can tell them apart at a glance | |
| [ ] The year is right | Step a test clock through a full year, including a year when Thanksgiving week reaches Dec 1 | Automated test | The right **Seasonal theme** on every day | |
| [ ] Every look approved | See Summer, Valentine's Day, Thanksgiving, Christmas, Ocean, Ember, and Rose, which were not in the prototype | User looks at each in the app, in light and dark, and in both **Scene** styles where it has one | User approves, with the prototype's Winter and Fall as the quality bar | |
| [ ] Calm enough to work in | Use a **Seasonal theme** with artwork and motion for real **Work periods** | User tries it | User approves | |

## Scope

### In

- Six preset **Palettes**.
- Eight **Seasonal themes**: four **Seasons** and four **Occasions**.
- A **Scene** in two styles behind every signed-in page, and motion on the timer page.
- Settings for all of it, in the Appearance section.

### Out

- Custom **Palettes** or a custom accent colour.
- Syncing appearance choices between **Surfaces**.
- A region or hemisphere setting. Dates are northern-hemisphere and US.
- Photos or other image files in **Scenes**.
- More **Occasions** than the four listed in F-021.
- Seasonal sounds, app icons, or exported decks.

## Segments

| Order | Segment | Goal (one line) |
| ----- | ------- | --------------- |
| 1 | S-004 ✓ | The user picks a **Palette**, and **Seasonal theme** colours follow the calendar |
| 2 | S-005 | Each **Seasonal theme** has a scene behind the app, with motion on the timer page |

## Prototype

The approved prototype is commit `666b17b` on the local branch `prototype/issue-170-seasonal-theming`. It is not on GitHub. Its Winter and Fall are the quality bar for the completion gate. Never merge it, and keep the branch until this milestone closes.

## Open Questions

- None

## Revisions

- 2026-12-23 — two **Scene** styles instead of one, and no image files (from F-022, after the prototype)
- 2026-12-23 — the contrast check covers new looks only, because Default misses 4.5:1 in places today (from F-020)
