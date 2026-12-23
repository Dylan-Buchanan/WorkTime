---
id: F-023
title: Seasonal motion
scale: feature
parent: S-005
depends_on: [F-022]
status: draft
executor: gemini-4-neon-medium
adrs: []
---

# F-023 Seasonal motion

## How It Works

On the timer page the scene moves gently. It is calm while the user focuses and livelier on breaks, so a break feels like a small reward.

| Seasonal theme | Motion |
| -------------- | ------ |
| Winter | Falling snow |
| Valentine's Day | A few drifting hearts |
| Spring | A running stream, with occasional petals |
| Summer | Gentle waves on a shoreline |
| Fall | Falling leaves |
| Halloween | Drifting fog, with an occasional bat |
| Thanksgiving | Sparse leaves and swaying wheat |
| Christmas | Light snow and softly twinkling lights |

A **Motion** setting offers On (default), Breaks only, and Off:

| Timer | On | Breaks only |
| ----- | -- | ----------- |
| **Work period** running | Slow and sparse | Still |
| Break running | Livelier | Livelier |
| Paused, or nothing running | Livelier | Still |

## User Flows

**A day in Winter.** Snow falls steadily while no timer runs. The user starts a **Work period** and it thins to a few slow flakes. On the break it picks up again.

**Too distracting.** The user sets Motion to Breaks only. The scene is still until the next break.

**Reduced motion.** The device asks for reduced motion. The scene is still, and the Motion setting says why.

## Acceptance Criteria

- AC-1: Each **Seasonal theme** moves as in the first table. Snow, leaves, and water are required.
- AC-2: Motion follows the timer and the setting as in the second table, and eases between speeds instead of jumping.
- AC-3: Motion appears only on the timer page, and only when Artwork is Full.
- AC-4: Nothing moves behind the timer digits, controls, or text.
- AC-5: When the device asks for reduced motion, nothing moves, and this follows a change without a reload.
- AC-6: Motion stops while the window or tab is hidden, and resumes without a jump or a burst.
- AC-7: Motion never slows the timer, typing, or scrolling.
- AC-8: Nothing flashes. Twinkling lights fade slowly.
- AC-9: Phones and narrow windows show fewer moving pieces.
- AC-10: The setting applies at once, belongs to one **Surface**, and reaches other open tabs.

## UI and Behavior Details

- **Motion** sits below **Artwork** and appears with it. When Artwork is Subtle or Off it is disabled, with "Needs Artwork set to Full".
- With reduced motion it is disabled, with "Your device is set to reduce motion".

## Out of Scope

- Motion on other pages.
- Sound.
- Reacting to the pointer.

## Decisions

- **Calm during focus.** Movement at the edge of vision pulls attention, but hiding it for every **Work period** would hide it most of the day.
- **The device's reduced-motion setting always wins.**

## Issues

| Order | Issue | Depends on | Parallel / Sequential |
| ----- | ----- | ---------- | --------------------- |

## Dependency Check

Animates the scenes from F-022. No cycles.

## Sketch

1. Motion rules and setting, with snow.
2. Remaining **Season** motion: petals and stream, waves, leaves.
3. **Occasion** motion.

## Open Questions

- The prototype has to settle speeds and amounts, and which motions stay.
