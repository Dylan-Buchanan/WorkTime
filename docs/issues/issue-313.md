# Title: Add the Scene layer, its settings, and the Winter Scene

## Issue Summary

Add a layer behind the signed-in pages that draws the **Scene** of the current **Seasonal theme**. Add the Artwork and Scene style settings, and draw Winter in both styles as the model for the rest.

**Issues Required**: #311, #312

**Feature**: F-022 · **Executor**: opus-5.6 · **Covers**: AC-1 (Winter), AC-2 to AC-12

## Requirements to Complete the Issue

1. R-1: `SeasonalBackdrop` draws the Scene for `seasonalTheme` from `useLook`. With no Seasonal theme, no drawing for it, or Artwork Off, it renders nothing.
2. R-2: It sits below the page content and above the shell's background. It does not cover the top bar, the banner under it, or anything that opens over the page.
3. R-3: On `/` with Artwork Full it is at full strength. On `/` with Subtle, and on every other page, it is at 24% and masked to the edges.
4. R-4: On `/` at 1024 px and wider it starts to the right of the sidebar.
5. R-5: On `/` at full strength, the timer column has a solid background in the canvas colour that fades out at its sides. It moves with the column when the **Task** details panel opens. The column is not covered while Artwork is not Full.
6. R-6: Below 760 px, on every page, the Scene is at 24% in a strip along the bottom 17%, fading out upwards.
7. R-7: The Scene redraws when its size, the look, the Colour mode, or the style changes. It is sharp on high-density screens, up to a pixel ratio of 2.
8. R-8: The layer is `aria-hidden`, ignores the pointer, and does not scroll with the page.
9. R-9: When the look fades (issue-312), the old and new Scenes fade over the same second. Other changes are instant.
10. R-10: Artwork (`full`, `subtle`, `off`) and Scene style (`horizon`, `atmosphere`) are stored under `worktime:artwork:v1`, with `full` and `horizon` as defaults. Motion joins this record in issue-316.
11. R-11: Settings shows Artwork below the Seasonal themes control when the mode is not Off, and Scene style below it when Artwork is not Off. Both work while synced-data editing is locked.
12. R-12: Winter has both styles, in light and dark.
13. R-13: The layer's code loads only when a Scene shows.

## Testing

- `src/lib/seasonalScenes/artworkPreference.test.ts`: defaults, round trip, and an unusable value.
- `src/components/seasonal/SeasonalBackdrop.test.tsx`: nothing for a Palette, for Off, and for a Seasonal theme with no drawing. Full strength only on `/` with Full. Hidden from screen readers.
- `src/components/AppearanceSettings.test.tsx`: when each control shows (R-11), and that values survive turning Seasonal themes off and on.
- `e2e/overlay-geometry.spec.ts`: with Winter picked, a dialog, the mobile drawers, the sync popover, a toast, and the Week tooltip still appear above the page and take clicks. Run the existing cases with a Scene and without one.
- `e2e/responsive.spec.ts`: a Scene adds no horizontal scrolling on `/` at 390, 800, and 1440 px, with the Task details panel open and closed.
- By eye, in both styles, light and dark: every page at 1440 px, and `/`, `/analytics`, `/goals`, `/projects`, `/pet` at 390 px. All text stays easy to read.

Run `pnpm install`, `pnpm run build`, `pnpm vitest run src/components src/lib`, and the two Playwright specs.

## Context

### New Files

#### `src/lib/seasonalScenes/index.ts` (R-1, R-12)

```ts
export type SceneStyle = "horizon" | "atmosphere";
export interface SceneFrame { width: number; height: number; light: boolean }
export interface SceneDefinition {
    drawScene(ctx: CanvasRenderingContext2D, style: SceneStyle, frame: SceneFrame): void;
}
/** issue-314 and issue-315 fill in the rest. Make it a full Record when both are done. */
export const SCENES: Partial<Record<SeasonalThemeId, SceneDefinition>>;
```

- `src/lib/seasonalScenes/draw.ts`: shared helpers such as ovals, polygons, glows, ridges, trees, soft bands, and a seeded `noise(i)`. Drawings must come out the same every time, so never use `Math.random`.
- `src/lib/seasonalScenes/winter.ts`
- `src/lib/seasonalScenes/artworkPreference.ts`, built with `createSurfacePreference`

#### `src/components/seasonal/SeasonalBackdrop.tsx` (R-1 to R-9)

One canvas for the still Scene. Use a `ResizeObserver`. issue-316 adds a second canvas on top.

### Remove Files

None.

### Change Files

#### Stacking (R-2)

Code Source: `src/App.tsx` (`AuthenticatedShell`)
Code Change Description: Do not give the page content a z-index or make it positioned: that would trap its dialogs or cover the top bar's popover. Use the shell as the stacking context, and a grid cell to give the layer the size of the content area:

```tsx
<div className="isolate flex flex-col h-screen overflow-hidden bg-neutral-950 text-neutral-200 text-xs">
    <TopNav />
    <UnsyncedBanner />
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
        <SeasonalBackdrop />  {/* relative -z-10 col-start-1 row-start-1 */}
        <SyncLockedContent>…</SyncLockedContent>  {/* col-start-1 row-start-1 */}
    </div>
</div>
```

The negative z-index puts the layer above the shell's background and below everything else. If a check in Testing shows a stacking problem, change this structure, not the overlays.

#### Clear area (R-5)

Code Source: `src/components/TimerPanel.tsx` (the `flex-1` element that wraps `timerColumnRef`)
Code Change Description: Add a class only while a full-strength Scene shows. The column is at most 448 px wide.

```css
.scene-clear-column {
    background: linear-gradient(to right, transparent calc(50% - 410px), var(--color-neutral-950) calc(50% - 224px),
        var(--color-neutral-950) calc(50% + 224px), transparent calc(50% + 410px));
}
```

#### Edge mask (R-3)

```css
mask-image: linear-gradient(90deg, black, transparent 25%, transparent 75%, black), linear-gradient(0deg, black, transparent 19%);
```

#### Settings (R-11)

Code Source: `src/components/AppearanceSettings.tsx`

#### Docs

Add the key to the Local storage table in `docs/architecture.md`. Add "Scenes" to `docs/THEME.md`: the layer, the strengths, and how to add a Scene.

## Notes

- **Prototype:** commit `666b17b` on the branch `prototype/issue-170-seasonal-theming`. The branch is only on the maintainer's computer and is not on GitHub, so work from that clone. If `git show 666b17b` fails, stop and ask. Never merge the branch or delete it.
- Start from the approved drawings: `git show 666b17b:src/components/SeasonalPrototypeScene.tsx`, functions `horizon()` and `atmosphere()`. Winter must look at least as good. Rewrite the code for this structure. `frame()` was rejected.
- To see it running: `git worktree add ../WorkTime-prototype 666b17b`. There, copy in the main checkout's local env file, run `pnpm install` and `pnpm dev`, sign in, and open `/?variant=A&look=Winter&strength=100` for Horizon and `variant=C` for Atmosphere.
