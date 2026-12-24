# Title: Add Scene motion that follows the timer, starting with snow

## Issue Summary

Move the **Scene** gently on the timer page: slow and sparse during a **Work period**, livelier on breaks. Add the Motion setting, and Winter's snow as the first motion.

**Issues Required**: #313

**Feature**: F-023 · **Executor**: opus-5.6 · **Covers**: AC-1 (Winter), AC-2 to AC-10

## Requirements to Complete the Issue

1. R-1: The level comes from the timer and the setting:

   | Timer | On | Breaks only | Off |
   | --- | --- | --- | --- |
   | Work, running, with time left | speed 18, amount 19 | still | still |
   | **Short break** or **Long break**, running, with time left | speed 72, amount 78 | speed 72, amount 78 | still |
   | Paused, finished, or no timer | speed 48, amount 55 | still | still |

2. R-2: Changing level eases over about one second. Going still fades the moving pieces out over the same time, then stops drawing.
3. R-3: Motion runs only on `/`, with Artwork Full, and only where the Scene has motion.
4. R-4: Nothing moves while the device asks for reduced motion. A change to that applies without a reload.
5. R-5: Drawing stops while the page is hidden. On return it continues from where it was, with no jump or burst.
6. R-6: The moving canvas sits below the clear column from issue-313, so nothing shows behind the timer column.
7. R-7: Below 760 px, motion stays in the faint strip and uses 28% of the amount.
8. R-8: Drawing runs at up to 30 frames per second and averages under 4 ms per frame at 1440 by 900 with a pixel ratio of 2, at the break level. It does not cause React to re-render.
9. R-9: Settings shows Motion (On, Breaks only, Off) below Scene style when Seasonal themes is not Off. On is the default.
10. R-10: With Artwork Subtle or Off, Motion is disabled and says "Needs Artwork set to Full". With reduced motion it is disabled and says "Your device is set to reduce motion". Reduced motion wins when both apply. The stored choice does not change.
11. R-11: Winter snow falls in both styles.

## Testing

- `src/lib/seasonalScenes/motionLevel.test.ts`: every cell of the R-1 table, a paused Work timer, a paused break, and a Work timer with no time left.
- `src/components/seasonal/SeasonalBackdrop.test.tsx`, with a fake `requestAnimationFrame`: no frames when still, hidden, on another page, with Subtle, or with reduced motion. After 60 seconds hidden, the next step moves time by at most 0.05 seconds.
- `src/components/AppearanceSettings.test.tsx`: R-9 and R-10.
- Measure R-8 in the browser's performance panel over 10 seconds and give the number in the PR.
- By eye: run a Work period, pause it, resume, and take a break. The change between levels is smooth.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/lib/seasonalScenes src/components`.

## Context

### New Files

#### `src/lib/seasonalScenes/motionLevel.ts` (R-1)

```ts
export type MotionSetting = "on" | "breaks" | "off";
export interface MotionLevel { speed: number; amount: number } // 0 to 100
export const STILL: MotionLevel;
export function motionLevel(setting: MotionSetting, timer: ActiveTimer | null, remainingMs: number): MotionLevel;
```

### Remove Files

None.

### Change Files

#### Drawing (R-2, R-5 to R-8, R-11)

Code Source: `src/lib/seasonalScenes/index.ts`, `src/components/seasonal/SeasonalBackdrop.tsx`

```ts
export interface MotionFrame extends SceneFrame {
    /** Seconds of motion so far, already scaled by speed: time += dt * speed / 50. */
    time: number;
    /** 0 to 1. Scales how many pieces show, and fades the last one in and out. */
    amount: number;
}
export interface SceneDefinition {
    drawScene(ctx: CanvasRenderingContext2D, style: SceneStyle, frame: SceneFrame): void;
    drawMotion?(ctx: CanvasRenderingContext2D, style: SceneStyle, frame: MotionFrame): void;
}
```

- Use a second canvas, with the same size and mask as the first.
- Keep the current and target level in refs. Move the current one by `(target - current) * dt * 3`, and cap `dt` at 0.05 seconds.
- Work out positions from `time` and `noise(i)`, so no piece needs its own state.
- Snow at full amount is 160 flakes, 1 to 3.8 px in radius, drifting sideways as they fall.

#### Setting (R-9, R-10)

Code Source: `src/lib/seasonalScenes/artworkPreference.ts`, `src/components/AppearanceSettings.tsx`
Code Change Description: Add `motion: MotionSetting` to the stored record. A record saved without it reads as `on`.

#### Docs

Add "Motion" to `docs/THEME.md`: the levels, when it stops, and how to add motion to a Scene.

## Notes

- **Prototype:** commit `666b17b` on the branch `prototype/issue-170-seasonal-theming`. The branch is only on the maintainer's computer and is not on GitHub, so work from that clone. If `git show 666b17b` fails, stop and ask. Never merge the branch or delete it.
- The approved motion is `movement()` and `Scene` in `git show 666b17b:src/components/SeasonalPrototypeScene.tsx`. The levels are its defaults, which the user approved.
- `useAppState()` gives `state.timer`, `remainingMs()`, and `tick`.
