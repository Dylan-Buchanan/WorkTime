---
id: F-023
title: Seasonal motion
scale: feature
parent: S-005
depends_on: [F-022]
status: ready
executor: gemini-4-neon-medium
adrs: []
---

# F-023 Seasonal motion

## How It Works

On the timer page the **Scene** moves gently. It is calm while the user focuses and livelier on breaks, so a break feels like a small reward.

| Seasonal theme | Horizon | Atmosphere |
| -------------- | ------- | ---------- |
| Winter | Falling snow | Same |
| Valentine's Day | A few drifting hearts | Same |
| Spring | A running stream, with occasional petals | A soft moving band of water, with petals |
| Summer | Gentle waves on a shoreline | A soft moving band of water |
| Fall | Falling leaves | Same |
| Halloween | Drifting fog, with an occasional bat | Same |
| Thanksgiving | Sparse leaves and swaying wheat | Sparse leaves |
| Christmas | Light snow and softly twinkling lights | Light snow and blurred glows |

A **Motion** setting offers On (default), Breaks only, and Off:

| Timer | On | Breaks only |
| ----- | -- | ----------- |
| **Work period** running | Slow and sparse | Still |
| Break running | Livelier | Livelier |
| Paused, or nothing running | In between | Still |

The prototype (commit `666b17b`, see S-005) settled these levels:

| Level | Speed | Amount |
| ----- | ----- | ------ |
| Slow and sparse | 18 | 19 |
| In between | 48 | 55 |
| Livelier | 72 | 78 |

## User Flows

**A day in Winter.** Snow falls steadily while no timer runs. The user starts a **Work period** and it thins to a few slow flakes. On the break it picks up again.

**Too distracting.** The user sets Motion to Breaks only. The **Scene** is still until the next break.

**Reduced motion.** The device asks for reduced motion. The **Scene** is still, and the Motion setting says why.

## Acceptance Criteria

- AC-1: Each **Seasonal theme** moves as in the first table.
- AC-2: Motion follows the timer and the setting as in the second table, and eases between speeds instead of jumping.
- AC-3: Motion appears only on the timer page, and only when Artwork is Full.
- AC-4: Nothing moves behind the timer column. In narrow windows motion stays inside the faint strip along the bottom, which text may pass over.
- AC-5: When the device asks for reduced motion, nothing moves, and this follows a change without a reload.
- AC-6: Motion stops while the window or tab is hidden, and resumes without a jump or a burst.
- AC-7: Motion never slows the timer, typing, or scrolling. Drawing takes under 4 ms per frame on average at 1440 by 900.
- AC-8: Nothing flashes. Twinkling lights fade slowly.
- AC-9: Windows narrower than 760 px show 28% as many moving pieces.
- AC-10: The setting applies at once, belongs to one **Surface**, and reaches other open tabs.

## UI and Behavior Details

- **Motion** sits below **Scene style** and shows only in Automatic or Pick one. When Artwork is Subtle or Off it is disabled, with "Needs Artwork set to Full".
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
| 1 | issue-316 | - | - |
| 2 | issue-317 | issue-316 | Sequential |
| 3 | issue-318 | issue-316 | Parallel |

## Dependency Check

Animates the **Scenes** from F-022. issue-317 and issue-318 add motion to the engine from issue-316. No cycles.

## Open Questions

- None
