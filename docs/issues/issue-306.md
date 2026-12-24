# Title: Add six Palettes that recolour the whole app from first paint

## Issue Summary

Every colour in the app comes from CSS variables that `data-theme` switches between light and dark. Add a second attribute, `data-look`, that recolours them for five new **Palettes**. Store the choice on this **Surface** and apply it before first paint. issue-308 adds the picker; until then a Palette is chosen by setting the storage key.

**Issues Required**: None

**Feature**: F-020 · **Executor**: opus-5.6 · **Covers**: AC-1 to AC-8 (except the picker), AC-10, AC-11, AC-12

## Requirements to Complete the Issue

1. R-1: `<html>` carries `data-look`. It is `default` in the static HTML. With `default`, every computed colour is the same as before this issue.
2. R-2: `src/looks.css` defines `ocean`, `forest`, `ember`, `rose`, and `dusk` with the values in Context, for light and dark.
3. R-3: The rules match any element with both `data-look` and `data-theme`, not only `<html>`. issue-308 nests them for swatches.
4. R-4: The inline script in `index.html` reads `worktime:palette:v1` and sets `data-look` before first paint. A missing or unknown value gives `default`.
5. R-5: `src/lib/theme/palette.ts` stores the Palette on this Surface. When storage is blocked or full, the choice lasts until the app closes and later reads do not lose it.
6. R-6: Changing the Palette or the **Colour mode** in one tab updates every open tab of the same browser. Clearing storage in another tab returns to the defaults.
7. R-7: `.theme-static` restores every variable that a look changes, so slide previews are the same in every Palette.
8. R-8: `meta[name="theme-color"]` follows the look and Colour mode once the app mounts. The inline script keeps its two current values.
9. R-9: An automated test checks the contrast and separation rules in Testing for every look except `default`, and picks up looks added later without changes.
10. R-10: Project colours, habit colours, and chart colours do not change.

## Testing

New `src/lib/theme/looks.test.ts`. Read `src/looks.css` as text, resolve `var()` and `calc()` for each look and mode, and convert OKLCH to sRGB in a test helper. For each look and mode:

| Rule | Limit |
| --- | --- |
| Neutral 100 to 500 as text on neutral 950, 900, 800 | at least 4.5:1 |
| Indigo and violet 200, 300, 400 as text on the same | at least 4.5:1 |
| White on indigo and violet 500, 600, 700 | at least 4.5:1 |
| Red, rose, amber, emerald 300 as text on neutral 950, 900, 800 | at least 4.5:1 |
| OKLab distance from indigo 400 and violet 400 to red, rose, and amber 400 | at least 0.10 |
| OKLab distance between indigo 400 and violet 400 | at least 0.10 |

The values below were checked against these rules and pass. If one fails, look for a conversion mistake first. If you still have to change a value, adjust lightness or chroma, not hue, and say so in the PR.

Also test:

- `palette.test.ts`: default, round trip, unknown value, storage that throws on write and then returns `null` on read (R-5), subscribe, and a `storage` event from another tab, including `key === null`.
- `themePreference.test.ts`: a `storage` event updates subscribers. Existing tests pass unchanged.
- `index.css.test.ts`: `.theme-static` contains every variable name that `looks.css` sets on indigo, violet, neutral, and the status hues (R-7).
- The inline script: run its text with `new Function` against a fake `window` and `document`, for every Palette, an unknown value, and storage that throws.

Look at every page in all five Palettes, light and dark, with `localStorage.setItem("worktime:palette:v1", "forest")` and a reload.

Run `pnpm install`, `pnpm run build`, `pnpm vitest run src/lib/theme src/hooks src/index.css.test.ts src/App.test.tsx`, and `pnpm test:pwa`.

## Context

### New Files

#### `src/looks.css` (R-1 to R-3)

Import it from `src/index.css` directly after `@import "tailwindcss"`. Keep the rules outside any `@layer`, so they win over Tailwind's theme layer.

Each look sets only these inputs:

| Look | `--look-tint` | `--look-main` | `--look-main-c` | `--look-second` | `--look-second-c` | `--look-shift` |
| --- | --- | --- | --- | --- | --- | --- |
| ocean | 235 | 240 | 0.13 | 190 | 0.10 | -6 |
| forest | 159 | 151 | 0.13 | 300 | 0.13 | -6 |
| ember | 45 | 40 | 0.10 | 200 | 0.09 | 5 |
| rose | 345 | 342 | 0.145 | 295 | 0.13 | -4 |
| dusk | 32 | 16 | 0.07 | 285 | 0.08 | 4 |

Two shared rules turn them into the full colour set:

```css
[data-look="ocean"] { --look-tint: 235; --look-main: 240; /* … */ }

[data-look]:not([data-look="default"])[data-theme="dark"] {
    --color-neutral-950: oklch(18% 0.034 var(--look-tint));
    --color-indigo-600: oklch(48% var(--look-main-c) var(--look-main));
    --color-violet-600: oklch(48% var(--look-second-c) var(--look-second));
    --color-red-400: oklch(70.4% 0.191 calc(22.216 + var(--look-shift)));
    /* … every step below … */
}
```

Lightness in percent:

| Step | 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Neutral, dark | 97 | 94 | 90 | 85 | 80 | 74 | 56 | 41 | 32 | 25 | 18 |
| Neutral, light | 19 | 23 | 28 | 33 | 39 | 43 | 62 | 79 | 91 | 95.5 | 97.5 |
| Accent, dark | 97 | 94 | 89 | 83 | 77 | 54 | 48 | 42 | 37 | 30 | 23 |
| Accent, light | 21 | 29 | 34 | 40 | 44 | 51 | 47 | 41 | 36 | 92 | 96 |

- Neutral chroma is 0.034 in dark and 0.016 in light, with hue `--look-tint`.
- Indigo is the main accent and violet the second. Chroma is the look's own value for steps 50 to 800, and 0.048 for 900 and 950.
- Dusk overrides neutral 800, 900, 950: 35, 28, 23 in dark; 90, 94, 96 in light.
- Status hues are red, rose, amber, yellow, emerald, green, and orange. For steps 50 to 950, keep the value the app uses today in that Colour mode and add `--look-shift` to its hue. Take dark values and steps 500 to 800 from `node_modules/tailwindcss/theme.css`, and the light 100 to 400, 900, and 950 values from `src/index.css`.
- In light only, step 300 is darker so small text stays readable: red `49% 0.205 27.5`, rose `49.5% 0.215 16.9`, amber `47.5% 0.137 49`, emerald `47.5% 0.11 165.6`, before the shift.
- Sky, lime, and fuchsia do not change.
- Set `--app-link` to `var(--color-indigo-300)` and `--app-link-hover` to `var(--color-indigo-200)`.

#### `src/lib/theme/surfacePreference.ts` and `palette.ts` (R-5, R-6)

`surfacePreference.ts` is a small shared store. issue-309 and issue-313 use it too.

```ts
export interface SurfacePreference<T> {
    get(): T;
    set(value: T): void;
    subscribe(listener: (value: T) => void): () => void;
}
export function createSurfacePreference<T>(options: {
    key: string;
    fallback: T;
    parse(raw: string): T | null;   // null means unusable: use the fallback
    serialize(value: T): string;
}): SurfacePreference<T>
```

After a failed write, `get()` returns the in-memory value until a write succeeds. Listen for `storage` on `window` while there is at least one subscriber.

```ts
export const PALETTE_IDS = ["default", "ocean", "forest", "ember", "rose", "dusk"] as const;
export type PaletteId = (typeof PALETTE_IDS)[number];
export const PALETTE_LABELS: Record<PaletteId, string>;
export const palettePreference: SurfacePreference<PaletteId>;
```

#### `src/hooks/useLook.ts` (R-1, R-8)

Mount it in `App` next to `useThemePreference()`. It applies the Palette with `applyLook(look, theme)` in `src/lib/theme/applyTheme.ts`. issue-309 extends it for **Seasonal themes**.

### Remove Files

None.

### Change Files

#### Browser frame colour (R-8)

Code Source: `src/lib/theme/applyTheme.ts`
Code Change Description: `applyLook` sets `data-look` and the meta colour. `applyResolvedTheme` must not put the Default colour back when both run, so let one function own the meta tag.

| Look | Dark | Light |
| --- | --- | --- |
| default | `#0a0a0a` | `#fafafa` |
| ocean | `#02141e` | `#edf9ff` |
| forest | `#03160c` | `#eefaf3` |
| ember | `#1e0c05` | `#fff4ee` |
| rose | `#1c0b15` | `#fff3f9` |
| dusk | `#2b1713` | `#fceeeb` |

#### Colour mode across tabs (R-6)

Code Source: `src/lib/theme/themePreference.ts`
Code Change Description: Add the `storage` listener. Keep the key, the exports, and their behaviour. Do not move it to the new store.

#### Fixed content (R-7)

Code Source: `src/index.css` (`.theme-static`)
Code Change Description: Add the steps it leaves out today: neutral 500, and 50 and 500 to 800 for indigo, violet, and the status hues, plus orange. Use Tailwind's original values.

#### First paint (R-4)

Code Source: `index.html`, `scripts/verify-pwa-build.mjs`
Code Change Description: Add `data-look="default"` to `<html>`. Read the Palette in its own `try`, so a failure cannot stop the Colour mode. Add `data-look="default"` and `worktime:palette:v1` to the markers the build check looks for.

#### Docs

Update `docs/THEME.md` with the look layer, its inputs, and the rule that new colours must come from the existing scales. Add the key to the Local storage table in `docs/architecture.md`.

## Notes

- **Prototype:** commit `666b17b` on the branch `prototype/issue-170-seasonal-theming`. The branch is only on the maintainer's computer and is not on GitHub, so work from that clone. If `git show 666b17b` fails, stop and ask. Never merge the branch or delete it.
- The approved prototype is `git show 666b17b:src/components/SeasonalPrototype.tsx` (`palette()`). The numbers above replace its numbers: several failed contrast or looked like warnings.
- Default misses 4.5:1 in a few places today. Leave it.
