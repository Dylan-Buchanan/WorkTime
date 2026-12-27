import React, { useEffect, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import { useLook } from "../../hooks/useLook";
import { useThemePreference } from "../../hooks/useThemePreference";
import type { SceneDefinition, SceneStyle } from "../../lib/seasonalScenes";
import { artworkPreference } from "../../lib/seasonalScenes/artworkPreference";
import type { SeasonalThemeId } from "../../lib/theme";

type SceneModule = typeof import("./SeasonalSceneCanvas");

/**
 * Seasonal themes that have a drawing in the lazy scene module. Keep in step
 * with SCENES, so a drawing-less Seasonal theme never fetches that module.
 */
const AVAILABLE_SCENES: ReadonlySet<SeasonalThemeId> = new Set<SeasonalThemeId>(["winter"]);

// The drawings load the first time a Seasonal theme with one shows, then stay.
let sceneModule: SceneModule | null = null;
let loading = false;
const moduleListeners = new Set<() => void>();

function loadSceneModule(): void {
    if (sceneModule || loading) return;
    loading = true;
    import("./SeasonalSceneCanvas")
        .then((loaded) => {
            sceneModule = loaded;
            moduleListeners.forEach((listener) => listener());
        })
        // Without its drawings the app still works. The next change tries again.
        .catch(() => undefined)
        .finally(() => {
            loading = false;
        });
}

function subscribeToSceneModule(listener: () => void): () => void {
    moduleListeners.add(listener);
    return () => void moduleListeners.delete(listener);
}

function hasDrawing(theme: SeasonalThemeId | null, loaded: SceneModule | null): boolean {
    if (theme === null) return false;
    return loaded ? Boolean(loaded.SCENES[theme]) : AVAILABLE_SCENES.has(theme);
}

/** As long as the `look-fading` transition and the `scene-fade` animations in index.css. */
const FADE_MS = 1000;

interface Shown {
    theme: SeasonalThemeId | null;
    /** The Seasonal theme fading out, during a fade. */
    leaving: SeasonalThemeId | null;
    fading: boolean;
}

interface SceneLayer {
    theme: SeasonalThemeId;
    definition: SceneDefinition;
    fade: "in" | "out" | null;
}

export interface SceneState {
    /** The Scenes to draw, back to front. Two during a fade, and none when nothing shows. */
    layers: SceneLayer[];
    sceneStyle: SceneStyle;
    /** A Scene shows at full strength on the timer page. */
    full: boolean;
}

/** The Scene that shows now. It follows the look, including its one-second fade. */
export function useScene(): SceneState {
    const { seasonalTheme } = useLook();
    const { artwork, sceneStyle } = useSyncExternalStore(artworkPreference.subscribe, artworkPreference.get);
    const loaded = useSyncExternalStore(subscribeToSceneModule, () => sceneModule);
    const [shown, setShown] = useState<Shown>({ theme: seasonalTheme, leaving: null, fading: false });

    // useLook's own effect runs first, so its class already says whether this
    // change fades. Until then the previous Scene stays.
    useEffect(() => {
        const fading = document.documentElement.classList.contains("look-fading");
        setShown((last) => last.theme === seasonalTheme
            ? last
            : { theme: seasonalTheme, leaving: fading ? last.theme : null, fading });
    }, [seasonalTheme]);

    useEffect(() => {
        if (!shown.fading) return;
        const timer = window.setTimeout(() => setShown({ theme: shown.theme, leaving: null, fading: false }), FADE_MS);
        return () => window.clearTimeout(timer);
    }, [shown]);

    const wanted = artwork !== "off"
        && (hasDrawing(shown.theme, loaded) || hasDrawing(shown.leaving, loaded));
    useEffect(() => {
        if (wanted) loadSceneModule();
    }, [wanted, shown.theme]);

    const layers: SceneLayer[] = [];
    const add = (theme: SeasonalThemeId | null, fade: SceneLayer["fade"]) => {
        const definition = theme && loaded?.SCENES[theme];
        if (definition) layers.push({ theme, definition, fade });
    };
    if (wanted) {
        add(shown.leaving, "out");
        add(shown.theme, shown.fading ? "in" : null);
    }
    return { layers, sceneStyle, full: artwork === "full" && layers.length > 0 };
}

const FADE_CLASSES = { in: "scene-fade-in", out: "scene-fade-out" };

/**
 * The Scene layer behind the signed-in pages. It shares a grid cell with the
 * page content, so it has that size without taking space, and its negative
 * z-index keeps it above the shell's background and below everything else.
 */
export const SeasonalBackdrop: React.FC = () => {
    const { layers, sceneStyle, full } = useScene();
    const { resolvedTheme } = useThemePreference();
    const onTimerPage = useLocation().pathname === "/";
    if (!sceneModule || layers.length === 0) return null;

    const { SeasonalSceneCanvas } = sceneModule;
    const strength = full && onTimerPage ? "full" : "faint";
    return (
        <div
            aria-hidden="true"
            data-testid="seasonal-backdrop"
            data-strength={strength}
            className={`scene-backdrop pointer-events-none relative -z-10 col-start-1 row-start-1 overflow-hidden ${
                // The timer page's sidebar is w-72.
                onTimerPage ? "lg:ml-72" : ""
            }`}
        >
            {layers.map(({ theme, definition, fade }) => (
                <SeasonalSceneCanvas
                    key={theme}
                    definition={definition}
                    sceneStyle={sceneStyle}
                    light={resolvedTheme === "light"}
                    className={fade ? FADE_CLASSES[fade] : ""}
                />
            ))}
        </div>
    );
};
