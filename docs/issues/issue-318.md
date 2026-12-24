# Title: Add motion to the four Occasion Scenes

## Issue Summary

Add hearts, fog and a bat, wheat, and lights to the motion engine from issue-316.

**Issues Required**: #315, #316

**Feature**: F-023 · **Executor**: opus-5.6 · **Covers**: AC-1, AC-7, AC-8, AC-9

## Requirements to Complete the Issue

1. R-1: Each Scene has a `drawMotion` that moves as below, in light and dark.
2. R-2: Wheat and lights line up with the still ones drawn in issue-315 at every size.
3. R-3: Speed and amount both have a visible effect. At the Work level the motion can be ignored; at the break level it is clearly livelier.
4. R-4: Nothing flashes. A light takes at least two seconds to fade each way, at any speed, and lights do not fade together.
5. R-5: The limits in issue-316 R-8 hold for each Scene in both styles.

| Seasonal theme | Horizon | Atmosphere |
| --- | --- | --- |
| Valentine's Day | Small hearts drift upwards and fade: 12 at full amount | The same hearts |
| Halloween | Low fog drifts sideways. One bat crosses about every 21 seconds of motion time | The same fog and bat |
| Thanksgiving | Wheat sways in slow waves. Leaves fall: 14 at full amount | The leaves only |
| Christmas | Snow falls: 80 flakes at full amount. String lights and windows twinkle softly | The same snow, with large blurred glows that brighten and dim |

## Testing

- `src/lib/seasonalScenes/scenes.test.ts`: `drawMotion` for each Scene and style, at three sizes, at times 0, 10, and 3600 and amounts 0, 0.19, and 0.78, throws nothing and passes no `NaN`.
- A unit test for the light helper: at speed 100, brightness never goes from lowest to highest in under two real seconds.
- Measure frame time as in issue-316 and give the numbers in the PR. Fog is the most likely to be slow.
- By eye: watch each for a minute at the Work level and the break level, in both styles. Attach a short recording of each to the PR for the user's approval.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/lib/seasonalScenes src/components/seasonal`.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

- `src/lib/seasonalScenes/valentines.ts`, `halloween.ts`, `thanksgiving.ts`, `christmas.ts`: add `drawMotion`.
- `src/lib/seasonalScenes/draw.ts`: reuse the falling-piece helper if issue-317 has added it.
- `src/lib/seasonalScenes/winter.ts`: move the snow into a shared helper so Christmas can use it.

## Notes

- **Prototype:** commit `666b17b` on the branch `prototype/issue-170-seasonal-theming`. The branch is only on the maintainer's computer and is not on GitHub, so work from that clone. If `git show 666b17b` fails, stop and ask. Never merge the branch or delete it.
- Halloween motion is approved in the prototype: `movement()` in `git show 666b17b:src/components/SeasonalPrototypeScene.tsx`.
- Motion time runs at `speed / 50`, so at speed 100 one motion second is half a real second. R-4 is about real time.
