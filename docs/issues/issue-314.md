# Title: Draw the Spring, Summer, and Fall Scenes

## Issue Summary

Add three **Scenes** in both styles, in light and dark, to the layer from issue-313.

**Issues Required**: #313

**Feature**: F-022 · **Executor**: opus-5.6 · **Covers**: AC-1, AC-10

## Requirements to Complete the Issue

1. R-1: Spring, Summer, and Fall each have a `SceneDefinition` in `SCENES`, with the content and colours below.
2. R-2: Each Horizon has at least three layers of depth and a clear light source. Its main subjects stand in the outer thirds, because the timer column covers the middle.
3. R-3: Each Atmosphere uses soft shapes only, with no recognisable objects.
4. R-4: Light and dark are both designed: light is a bright day, dark is dusk or night.
5. R-5: Water is drawn still here. Keep its shape in a helper that issue-317 can animate.
6. R-6: Scenes fill any size from 700 by 400 to 2560 by 1440, and the low strip used below 760 px, without stretching, gaps, or seams.
7. R-7: Each Scene can be told apart from the others at a glance.

| Seasonal theme | Horizon | Atmosphere | Colours |
| --- | --- | --- | --- |
| Spring | Green hills, flowering trees, a stream across the foreground | Mint and teal bands, a hint of blossom, a soft band of water at the bottom | `#94dec4` `#69b79d` `#388b83` `#195268` `#ff9bb6` `#fff1c0` |
| Summer | Calm sea, sandy shore with dune grass at both sides, high sun, a distant headland | Aqua and sand bands with a warm glow, a soft band of water at the bottom | `#a5e3ea` `#4fb3c8` `#1f7f9c` `#12455f` `#ffb48a` `#ffe3a1` |
| Fall | Rolling ridges covered in orange woods, low sun, a cabin | Amber, rust, and plum bands | `#ffd584` `#d99350` `#b65033` `#633038` `#fec04b` `#ffdf90` |

The colours are, in order: sky, far, middle, near, detail, light. Summer's are a starting point and may be tuned by eye.

## Testing

- `src/lib/seasonalScenes/scenes.test.ts`: for every entry in `SCENES`, both styles, light and dark, at 700x400, 1440x900, and 2560x1440, drawing on a recording fake context throws nothing, passes no `NaN`, and makes the same calls twice.
- By eye: the timer page and the Projects board at 1440 by 900, and the timer page at 390 px, for all three in both styles and modes. Attach the screenshots to the PR for the user's approval.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/lib/seasonalScenes src/components/seasonal`.

## Context

### New Files

- `src/lib/seasonalScenes/spring.ts`, `summer.ts`, `fall.ts`

### Remove Files

None.

### Change Files

- `src/lib/seasonalScenes/index.ts`: register the three.
- `src/lib/seasonalScenes/draw.ts`: add shared helpers where two Scenes need them.

## Notes

- **Prototype:** commit `666b17b` on the branch `prototype/issue-170-seasonal-theming`. The branch is only on the maintainer's computer and is not on GitHub, so work from that clone. If `git show 666b17b` fails, stop and ask. Never merge the branch or delete it.
- Fall is approved in the prototype and is the quality bar with Winter: `/?variant=A&look=Fall&strength=100`. Spring is there too. Summer is new. issue-313 says how to run it.
- `git show 666b17b:src/components/SeasonalPrototypeScene.tsx` has the drawings.
