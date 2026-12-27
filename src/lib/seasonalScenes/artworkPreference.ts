import { createSurfacePreference } from "../theme";
import type { SceneStyle } from ".";
import type { MotionSetting } from "./motionLevel";

export const ARTWORK_STORAGE_KEY = "worktime:artwork:v1";

export type Artwork = "full" | "subtle" | "off";

export interface ArtworkChoice {
    artwork: Artwork;
    sceneStyle: SceneStyle;
    motion: MotionSetting;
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

export const MOTION_OPTIONS: readonly { id: MotionSetting; label: string }[] = [
    { id: "on", label: "On" },
    { id: "breaks", label: "Breaks only" },
    { id: "off", label: "Off" },
];

export const DEFAULT_ARTWORK_CHOICE: ArtworkChoice = { artwork: "full", sceneStyle: "horizon", motion: "on" };

/** Each field falls back on its own, so a field added later keeps the stored ones. */
function parseChoice(raw: string): ArtworkChoice | null {
    let value: Partial<Record<keyof ArtworkChoice, unknown>> | null;
    try {
        value = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!value || typeof value !== "object") return null;
    const { artwork, sceneStyle, motion } = value;
    return {
        artwork: ARTWORK_OPTIONS.find(({ id }) => id === artwork)?.id ?? DEFAULT_ARTWORK_CHOICE.artwork,
        sceneStyle: SCENE_STYLE_OPTIONS.find(({ id }) => id === sceneStyle)?.id ?? DEFAULT_ARTWORK_CHOICE.sceneStyle,
        motion: MOTION_OPTIONS.find(({ id }) => id === motion)?.id ?? DEFAULT_ARTWORK_CHOICE.motion,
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
