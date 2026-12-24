import { useEffect, useRef, useSyncExternalStore } from "react";
import {
    applyLook,
    checkLookDay,
    getLookDay,
    palettePreference,
    resolveLook,
    resolveSeasonalTheme,
    seasonalPreference,
    subscribeToLookDay,
} from "../lib/theme";
import type { LookId, SeasonalThemeId } from "../lib/theme";
import { useMinuteTick } from "./useMinuteTick";
import { useThemePreference } from "./useThemePreference";

export interface LookState {
    /** The look painted right now. */
    look: LookId;
    /** The Seasonal theme showing, or null when the Palette shows. */
    seasonalTheme: SeasonalThemeId | null;
}

const LOOK_FADE_CLASS = "look-fading";
const LOOK_FADE_MS = 1000;
let fadeTimer: number | undefined;
let fadeLook: LookId | null = null;

/**
 * Ends the current fade, if any. The class is global, so one module-level
 * helper owns it and its timer.
 */
function endLookFade(root: HTMLElement): void {
    if (fadeTimer !== undefined) {
        window.clearTimeout(fadeTimer);
        fadeTimer = undefined;
    }
    fadeLook = null;
    root.classList.remove(LOOK_FADE_CLASS);
}

/**
 * Starts the one-second fade to `look`, or joins the active fade if another
 * useLook() instance already started it for the same look. Secondary instances
 * and their cleanups cannot restart, shorten, or remove another instance's fade.
 */
function startLookFade(root: HTMLElement, look: LookId): void {
    if (fadeLook === look && fadeTimer !== undefined) return;
    endLookFade(root);
    fadeLook = look;
    root.classList.add(LOOK_FADE_CLASS);
    fadeTimer = window.setTimeout(() => {
        fadeTimer = undefined;
        fadeLook = null;
        root.classList.remove(LOOK_FADE_CLASS);
    }, LOOK_FADE_MS);
}

/**
 * Applies this Surface's look (its Palette, or the Seasonal theme covering it)
 * at the document root and follows changes from this tab and others. Applying
 * is idempotent, so extra mounts are harmless.
 */
export const useLook = (): LookState => {
    const { resolvedTheme } = useThemePreference();
    const palette = useSyncExternalStore(palettePreference.subscribe, palettePreference.get);
    const choice = useSyncExternalStore(seasonalPreference.subscribe, seasonalPreference.get);
    const day = useSyncExternalStore(subscribeToLookDay, getLookDay);
    const look = resolveLook(palette, choice, day);

    const minute = useMinuteTick();
    useEffect(checkLookDay, [minute]);

    const previous = useRef({ day, look, choice, palette, resolvedTheme });
    useEffect(() => {
        const last = previous.current;
        previous.current = { day, look, choice, palette, resolvedTheme };
        const fade = last.day !== day && last.look !== look && last.choice === choice &&
            last.palette === palette && last.resolvedTheme === resolvedTheme &&
            !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        const root = document.documentElement;
        if (fade) startLookFade(root, look);
        else if (fadeLook !== look) endLookFade(root);
        applyLook(look, resolvedTheme);
    }, [day, look, choice, palette, resolvedTheme]);

    return { look, seasonalTheme: resolveSeasonalTheme(choice, day) };
};
