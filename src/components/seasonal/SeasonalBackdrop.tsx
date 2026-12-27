import React, { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import { useLook } from "../../hooks/useLook";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useThemePreference } from "../../hooks/useThemePreference";
import type { SceneDefinition, SceneStyle } from "../../lib/seasonalScenes";
import { AVAILABLE_SCENES } from "../../lib/seasonalScenes/available";
import { artworkPreference } from "../../lib/seasonalScenes/artworkPreference";
import { STILL, motionLevel, type MotionLevel } from "../../lib/seasonalScenes/motionLevel";
import type { SeasonalThemeId } from "../../lib/theme";
import { useAppState } from "../../state/AppStateContext";

type SceneModule = typeof import("./SeasonalSceneCanvas");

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

/** At most 30 drawings a second, on a screen of any rate. */
const FRAME_MS = 1000 / 30;
/** The longest step in seconds, so motion never jumps after a pause in drawing. */
const MAX_STEP = 0.05;
const MAX_PIXEL_RATIO = 2;
/** Windows below 760 px show 28% as many pieces, in the strip that index.css sets up. */
const NARROW_QUERY = "(width < 760px)";
const NARROW_SHARE = 0.28;
/** Below this amount, just under the Work level, all pieces fade together. */
const FADE_BELOW = 18;
/** On the way to still, an amount too faint to see. */
const GONE_BELOW = 1;

interface SceneMotionProps {
    definition: SceneDefinition;
    sceneStyle: SceneStyle;
    light: boolean;
    className: string;
}

/**
 * The moving pieces of one Scene, on a canvas over its still drawing. The loop
 * keeps everything in refs, so drawing a frame never renders React.
 */
const SceneMotion: React.FC<SceneMotionProps> = ({ definition, sceneStyle, light, className }) => {
    const { state, remainingMs } = useAppState();
    const { motion } = useSyncExternalStore(artworkPreference.subscribe, artworkPreference.get);
    const share = useMediaQuery(NARROW_QUERY) ? NARROW_SHARE : 1;
    const target = motionLevel(motion, state?.timer ?? null, remainingMs());

    const ref = useRef<HTMLCanvasElement | null>(null);
    const latest = useRef({ definition, sceneStyle, light, share, target });
    const level = useRef<MotionLevel>(STILL);
    const time = useRef(0);
    const wake = useRef(() => {});

    useLayoutEffect(() => {
        latest.current = { definition, sceneStyle, light, share, target };
    });

    useLayoutEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;
        let frame = 0;
        let last: number | null = null;
        let due = 0;
        let width = 0;
        let height = 0;
        let fitted = "";

        const paint = () => {
            if (width === 0 || height === 0) return;
            const { definition, sceneStyle, light, share } = latest.current;
            const { amount } = level.current;
            ctx.clearRect(0, 0, width, height);
            canvas.style.opacity = String(Math.min(1, amount / FADE_BELOW));
            if (amount > 0) {
                definition.drawMotion?.(ctx, sceneStyle, { width, height, light, time: time.current, amount: (amount / 100) * share });
            }
        };
        const fit = () => {
            const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
            const size = `${canvas.clientWidth} ${canvas.clientHeight} ${ratio}`;
            if (size === fitted) return;
            fitted = size;
            width = canvas.clientWidth;
            height = canvas.clientHeight;
            // Setting the size also clears the canvas and resets its transform.
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(height * ratio);
            if (width > 0 && height > 0) ctx.scale(canvas.width / width, canvas.height / height);
            paint();
        };
        const stop = () => {
            cancelAnimationFrame(frame);
            frame = 0;
        };
        const step = (now: number) => {
            frame = requestAnimationFrame(step);
            // Screens tick a little early or late, so allow 2 ms.
            if (now < due - 2) return;
            due = due + FRAME_MS < now ? now + FRAME_MS : due + FRAME_MS;
            const dt = last === null ? 0 : Math.min(MAX_STEP, (now - last) / 1000);
            last = now;

            const { target } = latest.current;
            const ease = (from: number, to: number) => from + (to - from) * dt * 3;
            level.current = { speed: ease(level.current.speed, target.speed), amount: ease(level.current.amount, target.amount) };
            if (target.amount === 0 && level.current.amount < GONE_BELOW) {
                level.current = STILL;
                stop();
            }
            time.current += (dt * level.current.speed) / 50;
            paint();
        };
        wake.current = () => {
            const still = latest.current.target.amount === 0 && level.current.amount === 0;
            if (frame !== 0 || still || document.hidden) return;
            last = null;
            due = 0;
            frame = requestAnimationFrame(step);
        };
        const followVisibility = () => {
            if (document.hidden) stop();
            else wake.current();
        };

        fit();
        wake.current();
        const observer = new ResizeObserver(fit);
        observer.observe(canvas);
        // A move to a screen with another pixel ratio may keep the size.
        window.addEventListener("resize", fit);
        document.addEventListener("visibilitychange", followVisibility);
        return () => {
            stop();
            wake.current = () => {};
            observer.disconnect();
            window.removeEventListener("resize", fit);
            document.removeEventListener("visibilitychange", followVisibility);
        };
    }, []);

    useEffect(() => wake.current(), [target]);

    return <canvas ref={ref} data-testid="scene-motion" className={`absolute inset-0 h-full w-full ${className}`} />;
};

const FADE_CLASSES = { in: "scene-fade-in", out: "scene-fade-out" };

/**
 * The Scene layer behind the signed-in pages. It shares a grid cell with the
 * page content, so it has that size without taking space, and its negative
 * z-index keeps it above the shell's background and below everything else.
 */
export const SeasonalBackdrop: React.FC = () => {
    const { layers, sceneStyle, full } = useScene();
    const { resolvedTheme } = useThemePreference();
    const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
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
            {layers.map(({ theme, definition, fade }) => {
                const scene = {
                    definition,
                    sceneStyle,
                    light: resolvedTheme === "light",
                    className: fade ? FADE_CLASSES[fade] : "",
                };
                return (
                    <Fragment key={theme}>
                        <SeasonalSceneCanvas {...scene} />
                        {strength === "full" && !reducedMotion && definition.drawMotion && <SceneMotion {...scene} />}
                    </Fragment>
                );
            })}
        </div>
    );
};
