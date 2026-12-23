# Title: Add the Palette picker to Appearance settings

## Issue Summary

Let the user choose a **Palette** in Settings › Appearance, below the Light, Dark, and System choice. It applies at once.

**Issues Required**: #306

**Feature**: F-020 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-4, AC-6

## Requirements to Complete the Issue

1. R-1: Label the existing control "Colour mode" on screen and in its legend. Its status line reads "Current colour mode: Dark" or "Current colour mode: Light (system)".
2. R-2: Below it, a "Your palette" radio group offers Default, Ocean, Forest, Ember, Rose, and Dusk, in that order, in a grid of two columns.
3. R-3: Each option shows its background, main accent, and second accent in the current Colour mode, with its name below.
4. R-4: The chosen option has a ring and a check mark. The keyboard focus is visible.
5. R-5: Choosing one applies it at once, stores it, and plays the same sound as the Colour mode choice.
6. R-6: The picker works while synced-data editing is locked, and follows a change made in another tab.
7. R-7: The section's note reads "Stored only in this browser or desktop app. System follows your device setting and updates live."

## Testing

Add to `src/components/SettingsPanel.test.tsx`:

- Six radios in order, with Default checked when nothing is stored.
- Choosing Forest checks it, writes `worktime:palette:v1`, and sets `data-look="forest"` on `<html>`.
- A `storage` event with `ocean` checks Ocean.
- Update the existing status text assertions for R-1.

By eye: the grid fits the 18 rem sidebar and the phone drawer, and the swatches are right in light and dark and while another Palette is active.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/components/SettingsPanel.test.tsx src/App.test.tsx`.

## Context

### New Files

#### `src/components/LookSwatch.tsx` (R-2 to R-4)

issue-311 uses the same tile for **Seasonal themes**, so take any look id.

```tsx
export function LookSwatch(props: {
    look: string; label: string; name: string; // radio group name
    theme: ResolvedTheme; checked: boolean; onSelect(): void;
}): React.JSX.Element
```

Put `data-look={look} data-theme={theme}` on the preview element only. The rules in `src/looks.css` then give it that look's colours: `bg-neutral-950`, `bg-indigo-600`, and `bg-violet-600`. `default` has no rules there, so inside another Palette it would show the wrong colours. Give it fixed ones:

| Mode | Background | Main | Second |
| --- | --- | --- | --- |
| Dark | `oklch(14.5% 0 none)` | `oklch(51.1% 0.262 276.966)` | `oklch(54.1% 0.281 293.009)` |
| Light | `oklch(98.5% 0 none)` | same | same |

Use a visually hidden radio input inside a label, like the Colour mode options. The browser then handles arrow keys.

### Remove Files

None.

### Change Files

#### Settings (R-1, R-2, R-5 to R-7)

Code Source: `src/components/SettingsPanel.tsx`
Code Change Description: Edit the Appearance section. It already has `data-surface-local` and `pointer-events-auto`, which R-6 needs. Move its content into a new `src/components/AppearanceSettings.tsx`, because issue-311, issue-313, and issue-316 all add to it.

## Notes

- Keep "theme" out of anything the user reads for light and dark. `GLOSSARY.md` calls it **Colour mode**.
