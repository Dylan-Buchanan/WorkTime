import type { SeasonalThemeId } from "../theme";

/**
 * Seasonal themes that have a drawing in the lazy scene module. Keep in step
 * with SCENES in index.ts until all eight Seasonal themes have a Scene, so a
 * drawing-less Seasonal theme never fetches that module. Once every Seasonal
 * theme has a Scene, remove this list in favour of a theme !== null check.
 */
export const AVAILABLE_SCENES: Set<SeasonalThemeId> = new Set<SeasonalThemeId>(["winter", "spring", "summer", "fall"]);
