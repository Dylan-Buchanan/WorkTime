import { createSurfacePreference } from "../theme";
import type { SceneStyle } from ".";

export const ARTWORK_STORAGE_KEY = "worktime:artwork:v1";

export type Artwork = "full" | "subtle" | "off";

export interface ArtworkChoice {
    artwork: Artwork;
    sceneStyle: SceneStyle;
}

export const ARTWORK_OPTIONS: readonly { id: Artwork; label: string }[] = [
    { id: "full", label: "Full" },
    { id: "subtle", label: "Subtle" },
    { id: "off", label: "Off" },
];

export const SCENE_STYLE_OPTIONS: readonly { id: SceneStyle; label: string }[] = [
    { id: "horizon", label: "Horizon" },
    { id: "atmosphere", label: "Atmosphere" },
];

export const DEFAULT_ARTWORK_CHOICE: ArtworkChoice = { artwork: "full", sceneStyle: "horizon" };

/** Each field falls back on its own, so a field added later keeps the stored ones. */
function parseChoice(raw: string): ArtworkChoice | null {
    let value: Partial<Record<keyof ArtworkChoice, unknown>> | null;
    try {
        value = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!value || typeof value !== "object") return null;
    const { artwork, sceneStyle } = value;
    return {
        artwork: ARTWORK_OPTIONS.find(({ id }) => id === artwork)?.id ?? DEFAULT_ARTWORK_CHOICE.artwork,
        sceneStyle: SCENE_STYLE_OPTIONS.find(({ id }) => id === sceneStyle)?.id ?? DEFAULT_ARTWORK_CHOICE.sceneStyle,
    };
}

// React compares snapshots by identity, so equal stored text must read as the
// same object.
let lastParsed: { raw: string; choice: ArtworkChoice | null } | undefined;

/** How Scenes show on this Surface. It is kept while Seasonal themes is Off. */
export const artworkPreference = createSurfacePreference<ArtworkChoice>({
    key: ARTWORK_STORAGE_KEY,
    fallback: DEFAULT_ARTWORK_CHOICE,
    parse: (raw) => {
        if (lastParsed?.raw !== raw) lastParsed = { raw, choice: parseChoice(raw) };
        return lastParsed.choice;
    },
    serialize: (choice) => JSON.stringify(choice),
});
