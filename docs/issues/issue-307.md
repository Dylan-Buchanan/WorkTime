# Title: Give work and break their own colours on the timer

## Issue Summary

The timer ring is a fixed indigo hex, so it ignores **Palettes**, and the break badge is always emerald, which is too close to a green main accent. Give both their own variables that a look can change.

**Issues Required**: #306

**Feature**: F-020 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-9

## Requirements to Complete the Issue

1. R-1: The ring uses `--timer-ring-work` during a **Work period** and `--timer-ring-break` during a **Short break** or **Long break**.
2. R-2: In Default both are `#6366F1`, in light and dark, as today.
3. R-3: In every other look the work ring is indigo 400 and the break ring is break 400.
4. R-4: The break badge uses new `break` colours. They equal emerald, except in `forest`, where they equal sky.
5. R-5: The work badge keeps its indigo classes, which already follow the main accent.
6. R-6: The "completed" badge, the Skip Break button, and every other emerald use stay as they are.

## Testing

- `src/components/TimerPanel.test.tsx`: the ring's background contains `--timer-ring-work` for a Work timer, and `--timer-ring-break` for both break kinds. A paused timer keeps the ring of its kind.
- `src/lib/theme/looks.test.ts`: for every look except `default`, in both modes, the OKLab distance between indigo 400 and break 400 is at least 0.12.
- `src/index.css.test.ts`: the Default ring values are `#6366F1`.
- By eye: start a Work period, then a break, in Default and Forest, light and dark.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/components/TimerPanel.test.tsx src/lib/theme src/index.css.test.ts`.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Variables (R-2 to R-4)

Code Source: `src/index.css`, `src/looks.css`

```css
/* index.css: makes bg-break-600, text-break-300 available */
@theme {
    --color-break-300: var(--color-emerald-300);
    --color-break-400: var(--color-emerald-400);
    --color-break-600: var(--color-emerald-600);
}
:root { --timer-ring-work: #6366F1; --timer-ring-break: #6366F1; }

/* looks.css, shared by every look except default */
[data-look]:not([data-look="default"]) {
    --timer-ring-work: var(--color-indigo-400);
    --timer-ring-break: var(--color-break-400);
}
[data-look="forest"] {
    --color-break-300: var(--color-sky-300);
    --color-break-400: var(--color-sky-400);
    --color-break-600: var(--color-sky-600);
}
```

#### Timer (R-1, R-4)

Code Source: `src/components/TimerPanel.tsx`
Code Change Description: In the progress ring's `conic-gradient`, replace `#6366F1` with the variable for `timer.kind`. In `kindBadge`, replace `bg-emerald-600/20 text-emerald-300` with `bg-break-600/20 text-break-300`.

## Notes

- issue-310 gives Spring and Christmas the sky break colours in the same way.
- The hex colours in `AnalyticsPage.tsx`, `Heatmap.tsx`, `PetHeroStatus.tsx`, and the Project and habit colour lists are meant to stay fixed.
