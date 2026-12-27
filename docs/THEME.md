# Theming (Colour mode and Palettes)

WorkTime is themed with a **theme-relative palette**, not with per-class `dark:`
variants and not by renaming every color utility to a semantic token. This note
records the decision and the conventions so future components stay correct.

## Why this mechanism

- The app already used the stock Tailwind scales consistently: `neutral-950` is
  the furthest canvas, `900`/`800` are surfaces and raised surfaces, `400`/`500`
  are secondary text, `100`/`50` are inverted surfaces. Inverting the ramp keeps
  every contrast relationship the dark palette already had.
- Tailwind v4 emits color utilities as `var(--color-*)`, so a theme switch is a
  variable swap. That is a one-file change instead of ~1,600 class edits across
  64 components, and new components get theming for free.
- Per-class `dark:` variants would have required touching every color usage and
  every future one. A rename to semantic tokens (`bg-surface-1`, …) is the
  cleaner long-term name, but it is a very large mechanical diff; the variable
  layer makes that migration possible later without changing behavior.

## How it works

1. `index.html` sets `<html data-theme="dark" data-look="default">` and runs a tiny inline script
   before first paint. It reads the surface-local preference and writes the
   **resolved** theme (`light` | `dark`) to `data-theme`, plus the
   `meta[name="theme-color"]` content. A stored Light or System preference
   therefore never flashes the Dark default. It then reads the **Palette** in a
   separate `try` and writes `data-look`, so a failure there cannot stop the
   Colour mode.
2. `src/index.css` declares `@custom-variant dark (&:where([data-theme="dark"],
   [data-theme="dark"] *))`, so `dark:` utilities follow the resolved theme
   rather than the OS. It also sets `color-scheme` per theme so native controls
   and scrollbars match.
3. `[data-theme="light"]` mirrors the neutral ramp and the accent extremes.
   `:root` / `[data-theme="dark"]` keep Tailwind's default values.
4. `src/hooks/useThemePreference.ts` is mounted at the app root (`App.tsx`) and in
   the Settings panel. It subscribes to the preference store and to
   `prefers-color-scheme` (through `useMediaQuery`) and re-applies the resolved
   theme whenever either changes. `System` therefore updates live without a
   reload.
5. `src/hooks/useLook.ts` is mounted next to it in `App.tsx` and applies the
   Palette or Seasonal theme to `data-look`.

## Seasonal themes

The inline script in `index.html` repeats the storage keys, theme IDs, local date
ranges and Occasion priority from `src/lib/theme/` for first paint. Keep both
implementations in step. The look checks the date every visible minute and on
return to the page. A running Work period with time left holds the date until
pause, stop, completion or sign-out. Changing the Seasonal theme choice always
uses today. Date-driven look changes fade for one second unless motion is reduced.

In Automatic, a visible signed-in tab records each run's start on this Surface
before announcing it. A choice change in any tab records the result silently.
An Occasion also marks a Season that started earlier, so Winter can still be
announced after Christmas. The "until" date is always the last day the theme will
actually show, given the active switches. Christmas can shorten Thanksgiving to
Nov 30, and Thanksgiving can end Fall before Nov 30. Hide disables the switch and
Undo restores it. If storage fails, marks last for this launch.

## Looks

A look recolours the same variables a second time. `src/looks.css` holds one for
every Palette except Default and every Seasonal theme. Default has no rules there
and keeps the colours above.

Each look sets six `--look-*` inputs. Two shared rules, one for dark and one for
light, turn them into the full colour set. A third shared rule sets the timer
ring, and Forest, Spring, and Christmas override the break scale to `sky`:

| Input | Meaning |
| --- | --- |
| `--look-tint` | Hue of the neutral ramp |
| `--look-main`, `--look-main-c` | Hue and chroma of the main accent (the `indigo` scale) |
| `--look-second`, `--look-second-c` | Hue and chroma of the second accent (the `violet` scale) |
| `--look-shift` | Degrees added to the hue of `red`, `rose`, `amber`, `yellow`, `emerald`, `green`, and `orange`; at most 6 either way |

- **New colours must come from the existing scales.** Use the neutral, `indigo`,
  `violet`, and status scales above, so every look recolours them. A hex value or
  another scale stays the same in every look. That is right only for colours that
  must not change: Project, habit, and chart colours.
- **Timer ring and break colours are deliberate exceptions.** The break scale
  (`--color-break-300`/`400`/`600`) is a separate accent for break chips and the
  break timer ring: it follows `emerald` by default, and Forest, Spring, and
  Christmas override all three steps to `sky`. The shared
  `[data-look]:not([data-look="default"])` rule sets `--timer-ring-work` to
  `indigo-400` and `--timer-ring-break` to `break-400`, so the timer follows the
  main and break accents of the selected look (Palette or Seasonal theme).
  Default keeps the previous fixed
  `#6366F1` for both rings. These are exceptions to the bullet above on purpose:
  the timer ring must keep its exact historical hex in Default while following a
  look elsewhere, and the break accent gets an explicit override in Forest,
  Spring, and Christmas rather than a hue shift so break stays distinct from the
  shifted status scales.
- The rules match any element with both `data-look` and `data-theme`, not only
  `<html>`. `default` has no rules, so nesting it inside another look does not
  bring the Default colours back.
- Keep `looks.css` outside any `@layer`, so it wins over Tailwind's theme layer.
- A rule for one look must match the specificity of the shared rules to override
  them, as Dusk's surfaces do.
- `.theme-static` must restore every variable that `looks.css` sets.
- `src/lib/theme/looks.test.ts` finds every look in the file and checks its
  contrast and how far apart its accents and status colours are.

## Scenes

A **Seasonal theme** can have a **Scene**, drawn in code behind the signed-in pages.
A **Palette** never has one. `src/components/seasonal/SeasonalBackdrop.tsx` is the
layer, and `src/lib/seasonalScenes/` holds the drawings. The drawings load the
first time a Seasonal theme that has a Scene shows with Artwork set to Full or
Subtle. Artwork Off draws nothing and does not load the drawings.

**The layer.** The shell in `App.tsx` is `isolate`, and the layer shares a grid cell
with the page content at `-z-10`. That puts it above the shell's background and below
everything else. Do not position the page content or give it a z-index: its dialogs
could then no longer cover the top bar. The layer is `aria-hidden`, ignores the
pointer, and stays still while a page scrolls.

**Strengths.** Artwork (Full, Subtle, Off), Scene style (Horizon, Atmosphere), and
Motion are stored together under `worktime:artwork:v1`. They are kept while Seasonal
themes is Off.

| Where | Artwork Full | Artwork Subtle |
| --- | --- | --- |
| Timer page | Full strength | 24%, along the edges |
| Other signed-in pages | 24%, along the edges | 24%, along the edges |
| Any page below 760 px | 24%, in a strip along the bottom 17% | The same strip |

On the timer page the layer starts to the right of the sidebar from 1024 px. At full
strength the timer column gets `.scene-clear-column`, which covers the Scene behind it
with the canvas colour and fades out at the sides.

**Changes.** When the look fades because the date changed, the old and new Scenes
cross-fade over the same second. Every other change is instant.

**Adding a Scene:**

1. Add `src/lib/seasonalScenes/<theme>.ts` with a `SceneDefinition`. Its `drawScene`
   draws both styles, in light and dark, over the look's canvas colour. Use `winter.ts`
   as the model.
2. Use the helpers in `draw.ts`. For variety use `noise(i)`, never `Math.random`, so
   the drawing comes out the same every time.
3. Size details from the frame's width and height. Check a wide window and a short
   strip, such as 390 by 120.
4. Add it to `SCENES` in `index.ts` and to `AVAILABLE_SCENES` in `available.ts`, and
   keep both in step. All eight Seasonal themes are in both now. `AVAILABLE_SCENES` is
   the lightweight check the backdrop makes before it loads the drawings, so a Seasonal
   theme missing from it never loads its drawing.

## Motion

On the timer page a Scene can move over its still drawing. `motionLevel()` in
`src/lib/seasonalScenes/motionLevel.ts` picks the level from the timer and the Motion
setting. Off is always still.

| Timer | On (default) | Breaks only |
| --- | --- | --- |
| Work period running, with time left | speed 18, amount 19 | Still |
| Short break or Long break running, with time left | speed 72, amount 78 | speed 72, amount 78 |
| Paused, finished, or no timer | speed 48, amount 55 | Still |

A new level eases in over about a second. Going still fades the pieces out over the
same time, and then drawing stops. Windows below 760 px use 28% of the amount, inside
the strip along the bottom.

**When it stops.** Motion needs the timer page, Artwork Full, and a Scene with
`drawMotion`. The device's reduced-motion setting always wins and applies live. In
Settings, Motion is then disabled and says why, and the stored choice stays. Drawing
also stops while the page is hidden, and continues from where it was.

**How it draws.** `SceneMotion` in `SeasonalBackdrop.tsx` puts a second canvas over the
still one, inside the same layer, so the mask and `.scene-clear-column` cover it too. It
draws at most 30 times a second and keeps its state in refs, so a frame never renders
React. One step is at most 0.05 seconds.

**Adding motion to a Scene:**

1. Add `drawMotion` to its `SceneDefinition`. The canvas is already cleared. Draw only
   the pieces that move, for both styles, in light and dark.
2. Work out every position from `time` and `noise(i)`, and keep no state. `time` already
   includes the speed: `time += dt * speed / 50`.
3. Show the full number of pieces times `amount`, and fade the last one by the part left
   over, so pieces do not pop in and out. `fallingSnow` in `draw.ts` is the model. The
   same file shares `fallingPieces` (petals or leaves), `risingWater` (soft water), and
   `twinkle` (twinkling lights).
4. Let pieces wrap outside the frame. Keep the average under 4 ms a frame at 1440 by 900
   with a pixel ratio of 2, at the break level.

## Palette conventions

- **Neutral is a surface ramp, not a literal gray.** Light mode mirrors it
  (`950 ↔ 50`, `900 ↔ 100`, `800 ↔ 200`, `700 ↔ 300`, `600 ↔ 400`; `500` is
  unchanged). Write neutral classes by role: `bg-neutral-950` for the canvas,
  `bg-neutral-900` for a surface, `border-neutral-800` for a border,
  `text-neutral-200` for primary text, `text-neutral-400/500` for secondary
  text.
- **Accent scales mirror only at the extremes.** Tints (`100`–`400`) and deep
  chips (`900`/`950`) mirror, so `bg-emerald-950 text-emerald-200` becomes a
  pale chip with dark text. Solid fills (`500`–`800`, e.g.
  `bg-indigo-600 text-white`) stay absolute, so buttons look the same in both
  themes.
- **Absolute-color scopes.** Content that must mirror an exported artifact — the
  goals deck slide canvas — carries `.theme-static`, which restores the original
  palette. Use it on the smallest possible element.
- **Don't use raw `white`/`black` for UI chrome.** `text-white` is fine on a
  solid accent fill or an inline project/habit color. Subtle overlays use
  theme-relative neutrals (`border-neutral-500/15`, `bg-neutral-500/[0.08]`,
  `hover:bg-neutral-500/10`) instead of `border-white/5`, `bg-white/[0.03]`, and
  `hover:bg-white/5`. Modal scrims stay `bg-black/NN`.
- **Inline SVG/chart colors** use the theme variables
  (`var(--color-neutral-800)`, `var(--color-neutral-950)`) rather than hex
  literals. Chart series colors are intentionally absolute.
- **Buttons need an explicit foreground.** A solid accent background must carry
  `text-white` (or `text-black` on light accents such as amber). Relying on the
  inherited body color breaks one of the two themes.

## Preference storage

`src/lib/theme/themePreference.ts` mirrors the surface-local Agent API key
pattern: a versioned key (`worktime:theme:v1`), injectable storage, safe
`defaultStorage()`, get/set/clear, subscribe, and an isolated store factory.
Storage failures fall back to the in-memory preference instead of failing the
selection.

A `storage` event brings a change from another tab of the same browser. Clearing
storage there returns to the default.

The Palette is stored the same way under `worktime:palette:v1`.
`src/lib/theme/palette.ts` builds it on `createSurfacePreference` in
`surfacePreference.ts`, a small store for Surface-local choices. After a failed
write it keeps the choice in memory until a write succeeds or another tab changes
the key. A missing or unknown value gives Default.

Artwork, Scene style, and Motion share one record under `worktime:artwork:v1`, built on the
same store in `src/lib/seasonalScenes/artworkPreference.ts`. A missing or unknown field
gives that field's default.

All of these preferences are **per surface** and deliberately outside `Settings`,
`settings.data`, the staging store, and every synced key. The [local storage
rules](architecture.md#local-storage) record their keys as scoped theming
exceptions. The defaults when nothing is stored are **Dark** and the Default
Palette, so existing users see no change.

## Browser / PWA chrome

The manifest keeps the dark `theme_color` / `background_color` because Dark is
the default install experience. Only the live `meta[name="theme-color"]` follows
the look and the resolved theme (`#0a0a0a` / `#fafafa` in Default). One function in
`src/lib/theme/applyTheme.ts` owns the tag; a look's value is its neutral 950. The
inline script writes only the Default values, so the frame settles once the app
mounts. `scripts/verify-pwa-build.mjs` asserts the static default attributes and
the bootstrap script are present in the built HTML.

## Accepted limits

- `color-mix()` opacity modifiers have a hardcoded dark fallback in the compiled
  CSS. Every current browser and Tauri's WebView2 support `color-mix()`; only
  very old engines would see the dark fallback for translucent surfaces.
- OS-drawn UI (native `<select>` popups, scrollbars) follows `color-scheme` but
  its exact rendering is platform-controlled. `PetTimePicker` still documents
  that limit.
- The exported `.pptx` deck keeps its own palette; only the preview chrome
  follows the app theme.

## Tests

- `src/lib/theme/themePreference.test.ts` — defaults, round-trip, corrupt values,
  storage-throw resilience, subscribe, other tabs, System resolution, document
  application.
- `src/lib/theme/palette.test.ts` — Palette defaults and round-trip, and the shared
  store's failed writes, subscribers, and other tabs.
- `src/lib/theme/looks.test.ts` — contrast, colour separation, work/break ring
  separation, and frame colours for every look.
- `src/lib/theme/seasonal.test.ts` — date rules across every day from 2024 to
  2040, Occasion priority and clipping, switches, modes, preference parsing, and
  the look date.
- `src/lib/theme/seasonalAnnouncements.test.ts` — announcing once per run,
  underlying Seasons, the last day Thanksgiving and Fall show, and leaving marks
  alone outside Automatic.
- `src/lib/theme/bootstrap.test.ts` — the inline script matches `resolveLook`
  every day in 2028 and 2030, stored choices, and blocked storage.
- `src/hooks/useLook.test.tsx` — `data-look` and the frame colour, live and from
  other tabs, Seasonal themes over the Palette, date changes and new choices, and
  a shared fade that survives a second consumer unmounting.
- `src/hooks/useThemePreference.test.tsx` — startup application, stored Light,
  immediate flip, live System changes, listener cleanup.
- `src/components/SettingsPanel.test.tsx` — Appearance section, Colour mode
  options, label, and status, Dark default, apply-on-select, System announcement,
  the six-Palette picker, apply-on-select, and cross-tab storage events.
- `src/components/AppearanceSettings.test.tsx` — Seasonal settings and note:
  Automatic switches, Pick one, saving a Palette while a Seasonal theme shows,
  Use now, a held look date, and cross-tab Palette changes. Also when Artwork and
  Scene style show, that their values survive turning Seasonal themes off and on, and
  when Motion shows and why it is disabled.
- `src/lib/seasonalScenes/artworkPreference.test.ts` — Artwork, Scene style, and Motion
  defaults, round trip, unusable values, and other tabs.
- `src/lib/seasonalScenes/motionLevel.test.ts` — the Motion level for every timer state
  and setting.
- `src/lib/seasonalScenes/scenes.test.ts` — every Scene in both styles and Colour modes at
  several sizes, repeatable drawings, `drawMotion` for all eight Scenes, the shapes and
  details that motion follows, and the light `twinkle` helper at least two real seconds
  per fade at speed 100.
- `src/components/seasonal/SeasonalBackdrop.test.tsx` — when a Scene shows and how
  strongly, redraws, cross-fades, loading on demand, and repeatable Winter drawings. Also when
  motion draws, its easing, frame rate, and return from a hidden page, and Winter's snow.
- `e2e/overlay-geometry.spec.ts` and `e2e/responsive.spec.ts` — overlays above a Scene,
  and the layer's size, strength, and clear timer column at three widths.
- `src/components/SeasonalThemeController.test.tsx` — holding until Work ends,
  stops, pauses, or signs out, midnight fade timing, announcements, Hide/Undo,
  visibility catch-up, reduced motion, and blocked storage.
- `src/components/TimerPanel.test.tsx` — timer ring tokens for Work, Short break,
  and Long break including paused, and break badge colours.
- `src/index.css.test.ts` — dark variant wiring, `color-scheme`, full neutral and
  accent mirroring, Default timer ring `#6366F1`, `.theme-static` restoration, and
  the `index.html` bootstrap.
