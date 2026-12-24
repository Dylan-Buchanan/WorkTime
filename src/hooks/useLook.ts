import { useEffect, useSyncExternalStore } from "react";
import {
    applyLook,
    getLookDay,
    palettePreference,
    resolveLook,
    resolveSeasonalTheme,
    seasonalPreference,
    subscribeToLookDay,
} from "../lib/theme";
import type { LookId, PaletteId, SeasonalThemeId } from "../lib/theme";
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

    useEffect(() => {
        // issue-310 widens applyLook to every look in parallel; issue-312 removes this cast.
        applyLook(look as PaletteId, resolvedTheme);
    }, [look, resolvedTheme]);

    return { look, seasonalTheme: resolveSeasonalTheme(choice, day) };
};
