# Title: Work out which Seasonal theme shows on any date

## Issue Summary

Add the date rules, the stored choice, and the function that decides which look shows. Apply it from first paint. The colours come in issue-310 and the settings in issue-311. A date change while the app is open comes in issue-312.

**Issues Required**: #306

**Feature**: F-021 · **Executor**: opus-5.6 · **Covers**: AC-1, AC-2, AC-3, AC-4, AC-5, AC-8, AC-18 (first paint, storage, open tabs)

## Requirements to Complete the Issue

1. R-1: `seasonOn` and `occasionsOn` follow the table in F-021, for any year, using the local calendar date.
2. R-2: Thanksgiving runs from the Monday to the Sunday around the fourth Thursday of November.
3. R-3: In Automatic, the first enabled **Occasion** for the date shows, with Christmas before Thanksgiving. Otherwise the **Season** shows if it is enabled. Otherwise the **Palette** shows.
4. R-4: In Pick one, the picked **Seasonal theme** shows whatever the date and switches. In Off, the Palette shows.
5. R-5: The choice is stored under `worktime:seasonal:v1` with the default `{ mode: "off", off: [], picked: null }`. Unknown ids are dropped, and an unusable value gives the default.
6. R-6: Changing the mode changes nothing else in the choice. The first change to Pick one, when `picked` is `null`, picks the Occasion or Season for today, ignoring the switches.
7. R-7: The inline script in `index.html` gives the same look as `resolveLook` for every choice and date.
8. R-8: `useLook` applies the resolved look, and updates at once when the choice changes in this tab or another.

## Testing

New `src/lib/theme/seasonal.test.ts`:

- Walk every day from 2024 to 2040. Each day has exactly one Season, and the Occasions match the table.
- Feb 29, 2028 is Winter. Halloween is Oct 15 to 31. Christmas is Dec 1 to 26.
- 2030: Thanksgiving is Nov 28, so Nov 25 to 30 show Thanksgiving and Dec 1 shows Christmas. With Christmas off, Dec 1 shows Thanksgiving and Dec 2 shows Winter.
- 2029: Thanksgiving is Nov 22, so Nov 19 to 25 show it and Nov 26 shows Fall.
- An Occasion off shows the Season. Both off show the Palette. All eight off show the Palette all year.
- R-6, including that `off` and `picked` survive Off, Automatic, Pick one, and back.
- Parsing: broken JSON, unknown mode, unknown ids, missing fields.

New `src/lib/theme/bootstrap.test.ts`: run the inline script with a fake `Date`, storage, and document. For every day of 2028 and 2030, compare `data-look` with `resolveLook` in Automatic with nothing off, with all Occasions off, and with Christmas and Fall off. Check Off, Pick one, and broken storage once each.

Run `pnpm install`, `pnpm run build`, `pnpm vitest run src/lib/theme src/hooks src/index.css.test.ts`, and `pnpm test:pwa`.

## Context

### New Files

#### `src/lib/theme/seasonal.ts` (R-1 to R-6)

```ts
/** Calendar order from Winter. Settings lists them in this order. */
export const SEASONAL_THEME_IDS = ["winter", "valentines", "spring", "summer", "fall", "halloween", "thanksgiving", "christmas"] as const;
export type SeasonalThemeId = (typeof SEASONAL_THEME_IDS)[number];
export type SeasonId = "winter" | "spring" | "summer" | "fall";
export type OccasionId = Exclude<SeasonalThemeId, SeasonId>;
export const SEASONAL_THEME_LABELS: Record<SeasonalThemeId, string>; // "Valentine's Day", …

export type SeasonalMode = "off" | "automatic" | "pick";
export interface SeasonalChoice {
    mode: SeasonalMode;
    off: SeasonalThemeId[];
    picked: SeasonalThemeId | null;
}
export const seasonalPreference: SurfacePreference<SeasonalChoice>;

/** Local calendar date, month 1 to 12. */
export interface LocalDay { year: number; month: number; day: number }
export function localDay(date: Date): LocalDay;

export function seasonOn(day: LocalDay): SeasonId;
/** In priority order: Christmas before Thanksgiving. Usually empty or one. */
export function occasionsOn(day: LocalDay): OccasionId[];
/** First and last day of the run that contains `day`. A Winter run crosses New Year. */
export function runOf(id: SeasonalThemeId, day: LocalDay): { start: LocalDay; end: LocalDay } | null;
export function resolveSeasonalTheme(choice: SeasonalChoice, day: LocalDay): SeasonalThemeId | null;

export function withMode(choice: SeasonalChoice, mode: SeasonalMode, day: LocalDay): SeasonalChoice;
export function withSwitch(choice: SeasonalChoice, id: SeasonalThemeId, on: boolean): SeasonalChoice;
```

Fourth Thursday: with `first` as the weekday of Nov 1 (Sunday is 0), it is `22 + ((4 - first + 7) % 7)`. Compare days as numbers, never as times, so daylight saving cannot matter.

#### `src/lib/theme/look.ts`

```ts
export type LookId = PaletteId | SeasonalThemeId;
export function resolveLook(palette: PaletteId, choice: SeasonalChoice, day: LocalDay): LookId;
```

#### `src/lib/theme/lookDate.ts` (R-8)

A small store for the date the look uses: `getLookDay()`, `refreshLookDay()`, and `subscribeToLookDay()`. It starts at today when the module loads. A change to the seasonal choice calls `refreshLookDay()` first, so the user's choice always uses today's date. issue-312 adds the timing rules.

### Remove Files

None.

### Change Files

#### First paint (R-7)

Code Source: `index.html`
Code Change Description: Add the seasonal rules to the inline script in plain ES5, like the rest of it. It repeats `seasonal.ts` on purpose, because it runs before any module loads. Say so in a comment that points at `bootstrap.test.ts`. If anything throws, keep the Palette.

#### Applying the look (R-8)

Code Source: `src/hooks/useLook.ts`
Code Change Description: Subscribe to the Palette, the seasonal choice, and the look date, and apply `resolveLook(...)`. Return `{ look, seasonalTheme }`, where `seasonalTheme` is `null` when the Palette shows.

#### Docs

Add the key to the Local storage table in `docs/architecture.md`.

## Notes

- Until issue-310 lands, a **Seasonal theme** shows plain fallback colours. That is expected. Nothing turns one on without the settings from issue-311.
