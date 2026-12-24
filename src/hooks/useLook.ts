import { useEffect, useSyncExternalStore } from "react";
import { applyLook, palettePreference } from "../lib/theme";
import type { PaletteId } from "../lib/theme";
import { useThemePreference } from "./useThemePreference";

export interface LookState {
    /** The look painted right now. */
    look: PaletteId;
}

/**
 * Applies this Surface's Palette at the document root and follows changes from
 * this tab and others. Applying is idempotent, so extra mounts are harmless.
 */
export const useLook = (): LookState => {
    const { resolvedTheme } = useThemePreference();
    const look = useSyncExternalStore(palettePreference.subscribe, palettePreference.get);

    useEffect(() => {
        applyLook(look, resolvedTheme);
    }, [look, resolvedTheme]);

    return { look };
};
