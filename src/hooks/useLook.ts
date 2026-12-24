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
        if (fade) root.classList.add("look-fading");
        applyLook(look, resolvedTheme);
        if (!fade) return;

        const finish = () => root.classList.remove("look-fading");
        const timeout = window.setTimeout(finish, 1000);
        return () => {
            window.clearTimeout(timeout);
            finish();
        };
    }, [day, look, choice, palette, resolvedTheme]);

    return { look, seasonalTheme: resolveSeasonalTheme(choice, day) };
};
