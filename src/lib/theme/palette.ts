import { createSurfacePreference, type SurfacePreference } from "./surfacePreference";

/** The inline script in `index.html` repeats this key and these ids. */
export const PALETTE_STORAGE_KEY = "worktime:palette:v1";

export const PALETTE_IDS = ["default", "ocean", "forest", "ember", "rose", "dusk"] as const;

export type PaletteId = (typeof PALETTE_IDS)[number];

export const DEFAULT_PALETTE: PaletteId = "default";

export const PALETTE_LABELS: Record<PaletteId, string> = {
    default: "Default",
    ocean: "Ocean",
    forest: "Forest",
    ember: "Ember",
    rose: "Rose",
    dusk: "Dusk",
};

export function isPaletteId(value: string | null): value is PaletteId {
    return (PALETTE_IDS as readonly (string | null)[]).includes(value);
}

/** The Palette chosen on this Surface. */
export const palettePreference: SurfacePreference<PaletteId> = createSurfacePreference<PaletteId>({
    key: PALETTE_STORAGE_KEY,
    fallback: DEFAULT_PALETTE,
    parse: (raw) => (isPaletteId(raw) ? raw : null),
    serialize: (palette) => palette,
});
