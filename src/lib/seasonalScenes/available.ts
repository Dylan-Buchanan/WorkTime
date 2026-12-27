import type { SeasonalThemeId } from "../theme";

/**
 * Seasonal themes that have a drawing in the lazy scene module, which is all
 * eight. Keep in step with SCENES in index.ts. The backdrop reads this list
 * before it loads that module.
 */
export const AVAILABLE_SCENES: Set<SeasonalThemeId> = new Set<SeasonalThemeId>([
    "winter", "valentines", "spring", "summer", "fall", "halloween", "thanksgiving", "christmas",
]);
