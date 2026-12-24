# Title: Draw the Scenes for the four Occasions

## Issue Summary

Add the Valentine's Day, Halloween, Thanksgiving, and Christmas **Scenes** in both styles, in light and dark.

**Issues Required**: #313

**Feature**: F-022 · **Executor**: opus-5.6 · **Covers**: AC-1, AC-10

## Requirements to Complete the Issue

1. R-1: Each **Occasion** has a `SceneDefinition` in `SCENES`, with the content and colours below.
2. R-2: Each Horizon has at least three layers of depth and a clear light source. Its main subjects stand in the outer thirds, because the timer column covers the middle.
3. R-3: Each Atmosphere uses soft shapes only, with no recognisable objects.
4. R-4: Light and dark are both designed: light is a bright day or sunset, dark is night.
5. R-5: Scenes fill any size from 700 by 400 to 2560 by 1440, and the low strip used below 760 px, without stretching, gaps, or seams.
6. R-6: An Occasion does not look like the **Season** around it. Christmas is not Winter with lights added, and Thanksgiving is not Fall.
7. R-7: Halloween is playful, not frightening: no blood, gore, or skulls. Christmas shows lights and trees, with no religious symbols.
8. R-8: Wheat and string lights are drawn still here. Keep the wheat stalks and the light positions in helpers that issue-318 can animate.

| Seasonal theme | Horizon | Atmosphere | Colours |
| --- | --- | --- | --- |
| Valentine's Day | Rolling hills at dusk, blossom trees, a low moon | Blush, pink, and plum bands | `#ffc9d8` `#ec8fae` `#b9557f` `#5a2348` `#ff8fb0` `#ffe0c9` |
| Halloween | Bare trees, a crooked house with lit windows, a large moon | Purple and violet bands with a pumpkin orange glow | `#bd86dc` `#754b99` `#492b68` `#1c1234` `#ff9a4c` `#ffd498` |
| Thanksgiving | A wheat field, a barn, a bare hedgerow, a low sun | Wheat, fig, and muted teal bands | `#f3d9a0` `#cfa45c` `#8a5a4a` `#43283c` `#e9b95a` `#ffe9b8` |
| Christmas | Snowy pines with string lights, a small lit village, stars | Pine and snow bands with berry and warm gold glows | `#9fd8c4` `#4f9a83` `#23614f` `#0f3329` `#f4fbff` `#ffd27a` |

The colours are, in order: sky, far, middle, near, detail, light. Halloween's are approved. The others are a starting point and may be tuned by eye. Christmas also uses berry, `#d8587e`, for some lights.

## Testing

- `src/lib/seasonalScenes/scenes.test.ts` covers the four new entries. If issue-314 has not added this file yet, add it as described there.
- By eye: the timer page and the Projects board at 1440 by 900, and the timer page at 390 px, for all four in both styles and modes. Attach the screenshots to the PR for the user's approval.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/lib/seasonalScenes src/components/seasonal`.

## Context

### New Files

- `src/lib/seasonalScenes/valentines.ts`, `halloween.ts`, `thanksgiving.ts`, `christmas.ts`

### Remove Files

None.

### Change Files

- `src/lib/seasonalScenes/index.ts`: register the four. If issue-314 is done, change `SCENES` to a full `Record`.
- `src/lib/seasonalScenes/draw.ts`: add shared helpers where two Scenes need them.

## Notes

- **Prototype:** commit `666b17b` on the branch `prototype/issue-170-seasonal-theming`. The branch is only on the maintainer's computer and is not on GitHub, so work from that clone. If `git show 666b17b` fails, stop and ask. Never merge the branch or delete it.
- Halloween is in the prototype: `/?variant=A&look=Halloween&strength=100`. Winter and Fall there are the quality bar. issue-313 says how to run it.
- `git show 666b17b:src/components/SeasonalPrototypeScene.tsx` has the drawings.
- The prototype's Projects screenshots named Halloween show Winter. Do not use them as a reference.
- The main accent is purple, so orange belongs in the Scene only.
