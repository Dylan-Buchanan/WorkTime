import type { PaletteId } from "./palette";
import { resolveSeasonalTheme, type LocalDay, type SeasonalChoice, type SeasonalThemeId } from "./seasonal";

export type LookId = PaletteId | SeasonalThemeId;

/** The inline script in `index.html` repeats this; `bootstrap.test.ts` compares them. */
export function resolveLook(palette: PaletteId, choice: SeasonalChoice, day: LocalDay): LookId {
    return resolveSeasonalTheme(choice, day) ?? palette;
}
