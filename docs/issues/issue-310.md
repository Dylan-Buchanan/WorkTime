# Title: Add colours for the eight Seasonal themes

## Issue Summary

Add eight looks to `src/looks.css`, in the way issue-306 added the **Palettes**. Only the inputs differ.

**Issues Required**: #306, #307

**Feature**: F-021 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-18 (colours, work and break, status colours, contrast)

## Requirements to Complete the Issue

1. R-1: `src/looks.css` defines the eight looks with exactly the values below.
2. R-2: `spring` and `christmas` use the sky break colours, in the same way as `forest`. The other six keep emerald.
3. R-3: The browser frame colour table has all eight looks.
4. R-4: Every look passes the rules in `src/lib/theme/looks.test.ts` without changes to those rules.

## Testing

- `pnpm vitest run src/lib/theme` passes, and its output shows the eight new looks were checked in light and dark.
- By eye: set `data-look` on `<html>` in the browser's developer tools to each id. Look at the timer page and the Projects board in light and dark. In Halloween the main buttons are purple and clearly different from the amber warnings.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/lib/theme src/index.css.test.ts`.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Inputs (R-1, R-2)

Code Source: `src/looks.css`

| Look | `--look-tint` | `--look-main` | `--look-main-c` | `--look-second` | `--look-second-c` | `--look-shift` | Break |
| --- | --- | --- | --- | --- | --- | --- | --- |
| winter | 244 | 242 | 0.145 | 300 | 0.145 | -5.6 | emerald |
| valentines | 355 | 345 | 0.145 | 290 | 0.13 | -4 | emerald |
| spring | 155 | 181 | 0.12 | 335 | 0.13 | -4.4 | sky |
| summer | 88 | 215 | 0.125 | 305 | 0.13 | 4 | emerald |
| fall | 65 | 40 | 0.12 | 328 | 0.13 | 4.8 | emerald |
| halloween | 298 | 300 | 0.15 | 195 | 0.10 | 6 | emerald |
| thanksgiving | 78 | 335 | 0.11 | 200 | 0.09 | 4 | emerald |
| christmas | 160 | 155 | 0.13 | 330 | 0.13 | 0 | sky |

#### Browser frame colours (R-3)

Code Source: `src/lib/theme/applyTheme.ts`

| Look | Dark | Light |
| --- | --- | --- |
| winter | `#04131f` | `#eef8ff` |
| valentines | `#1d0b12` | `#fff3f7` |
| spring | `#04160b` | `#effaf2` |
| summer | `#181001` | `#fbf6eb` |
| fall | `#1c0e02` | `#fff5ec` |
| halloween | `#130e1f` | `#f8f5ff` |
| thanksgiving | `#1a0f01` | `#fdf6eb` |
| christmas | `#03160c` | `#eefaf3` |

## Notes

- **Prototype:** commit `666b17b` on the branch `prototype/issue-170-seasonal-theming`. The branch is only on the maintainer's computer and is not on GitHub, so work from that clone. If `git show 666b17b` fails, stop and ask. Never merge the branch or delete it.
- The values were checked against the test's rules when they were chosen. If one fails, stop and report it instead of changing it.
- The prototype's colours are `palette()` in `git show 666b17b:src/components/SeasonalPrototype.tsx`. Of the eight, it has Winter, Spring, Fall, and Halloween.
- Halloween and Fall differ from the prototype on purpose: their buttons looked like warnings there.
