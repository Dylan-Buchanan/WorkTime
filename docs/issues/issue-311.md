# Title: Add Seasonal themes to Appearance settings

## Issue Summary

Let the user turn **Seasonal themes** off, make them automatic, or pick one, in Settings › Appearance below "Your palette". Explain what happens when a **Palette** is chosen while a Seasonal theme shows.

**Issues Required**: #308, #309, #310

**Feature**: F-021 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-2, AC-3, AC-4, AC-5, AC-15, AC-16, AC-17

## Requirements to Complete the Issue

1. R-1: A "Seasonal themes" radio group offers Off, Automatic, and Pick one, styled like Colour mode. Off is the default.
2. R-2: Automatic shows eight switches in the order of `SEASONAL_THEME_IDS`, each with its dates. The one showing now also says "Showing now".
3. R-3: Dates read "Dec 1 – Feb 28" with the real last day of February, and Thanksgiving's real dates. Each shows the run that contains today or the next one to come.
4. R-4: Pick one shows eight `LookSwatch` tiles in the same order. The first time, the one for today is chosen.
5. R-5: Every change applies at once, even during a **Work period**, and plays the same sound as Colour mode.
6. R-6: Choosing a Palette while a Seasonal theme shows saves it and shows a note below the swatches: "Saved. Winter is showing instead of Ocean." with a button "Use Ocean now".
7. R-7: The button sets the mode to Off and leaves the switches and the picked Seasonal theme alone.
8. R-8: The note goes away when a Palette starts to show, when the Appearance section closes, and when the user leaves the page. A new choice replaces it. It is announced to screen readers.
9. R-9: Everything works while synced-data editing is locked.

## Testing

New `src/components/AppearanceSettings.test.tsx`, with the system date set to Dec 28, 2026:

- Off by default, with no switches or tiles.
- Automatic sets `data-look="winter"` and marks Winter "Showing now". Winter reads "Dec 1 – Feb 28".
- With the date Nov 26, 2026, Thanksgiving reads "Nov 23 – Nov 29". With Dec 28, 2026, it reads "Nov 22 – Nov 28" for 2027.
- Turning Winter off sets `data-look` to the Palette.
- Pick one chooses Winter at first. Choose Fall, go to Off, and back to Pick one: Fall is still chosen.
- In Automatic, choosing Ocean keeps `data-look="winter"`, stores `ocean`, and shows the note. The button sets `data-look="ocean"`, and going back to Automatic brings back the same switches.
- With seasonal themes Off, choosing a Palette shows no note.

By eye: the section fits the 18 rem sidebar and the phone drawer.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/components src/lib/theme`.

## Context

### New Files

- `src/components/SeasonalThemeSettings.tsx`: the mode, the switches, and the tiles.

### Remove Files

None.

### Change Files

#### Appearance settings

Code Source: `src/components/AppearanceSettings.tsx` (from issue-308)
Code Change Description: Render the new component below the Palette group. Keep the note's Palette in component state, not in storage.

Use `Switch` from `src/components/Switch.tsx` with `description` for the dates and "Showing now". Use `withMode`, `withSwitch`, and `runOf` from `src/lib/theme/seasonal.ts`. Add a helper there for the next run:

```ts
/** The run that contains `day`, or the next one to start after it. */
export function currentOrNextRun(id: SeasonalThemeId, day: LocalDay): { start: LocalDay; end: LocalDay }
```

## Notes

- Christmas covers Dec 1 in Automatic, but the Thanksgiving switch still shows its full week.
