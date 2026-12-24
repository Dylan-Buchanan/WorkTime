# Title: Add motion to the Spring, Summer, and Fall Scenes

## Issue Summary

Add water, petals, and leaves to the motion engine from issue-316.

**Issues Required**: #314, #316

**Feature**: F-023 · **Executor**: opus-5.6 · **Covers**: AC-1, AC-7, AC-9

## Requirements to Complete the Issue

1. R-1: Each Scene has a `drawMotion` that moves as below, in light and dark.
2. R-2: Water lines up with the still water drawn in issue-314 at every size. It flows without a visible loop or seam.
3. R-3: Speed and amount both have a visible effect. At the Work level the motion can be ignored; at the break level it is clearly livelier.
4. R-4: The limits in issue-316 R-8 hold for each Scene in both styles.

| Seasonal theme | Horizon | Atmosphere |
| --- | --- | --- |
| Spring | Streaks of light run along the stream. A few petals fall: 14 at full amount | The band of water shimmers and drifts, with the same petals |
| Summer | Waves roll slowly up the shore and slide back, with a thin line of foam. Glints on the sea | The band of water rises and falls slowly, with soft glints |
| Fall | Leaves fall, turning and swaying: 36 at full amount | The same leaves |

## Testing

- `src/lib/seasonalScenes/scenes.test.ts`: `drawMotion` for each Scene and style, at three sizes, at times 0, 10, and 3600 and amounts 0, 0.19, and 0.78, throws nothing and passes no `NaN`.
- Measure frame time as in issue-316 and give the numbers in the PR.
- By eye: watch each for a minute at the Work level and the break level, in both styles. Attach a short recording of each to the PR for the user's approval.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/lib/seasonalScenes src/components/seasonal`.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

- `src/lib/seasonalScenes/spring.ts`, `summer.ts`, `fall.ts`: add `drawMotion`.
- `src/lib/seasonalScenes/draw.ts`: a shared falling-piece helper for petals and leaves, and a shared water helper.

## Notes

- **Prototype:** commit `666b17b` on the branch `prototype/issue-170-seasonal-theming`. The branch is only on the maintainer's computer and is not on GitHub, so work from that clone. If `git show 666b17b` fails, stop and ask. Never merge the branch or delete it.
- Spring and Fall motion are approved in the prototype: `movement()` in `git show 666b17b:src/components/SeasonalPrototypeScene.tsx`. Summer is new.
