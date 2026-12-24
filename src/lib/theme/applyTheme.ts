import type { LookId } from "./look";
import { DEFAULT_PALETTE } from "./palette";
import { THEME_COLOR_BY_RESOLVED_THEME, type ResolvedTheme } from "./themePreference";

/** The attribute `src/index.css` keys the light palette off of. */
export const THEME_ATTRIBUTE = "data-theme";

/** The attribute `src/looks.css` keys each look off of. */
export const LOOK_ATTRIBUTE = "data-look";

export const THEME_COLOR_META_SELECTOR = 'meta[name="theme-color"]';

/** Browser frame colours: each look's neutral 950. */
export const THEME_COLOR_BY_LOOK: Record<string, Record<ResolvedTheme, string>> = {
    default: THEME_COLOR_BY_RESOLVED_THEME,
    ocean: { dark: "#02141e", light: "#edf9ff" },
    forest: { dark: "#03160c", light: "#eefaf3" },
    ember: { dark: "#1e0c05", light: "#fff4ee" },
    rose: { dark: "#1c0b15", light: "#fff3f9" },
    dusk: { dark: "#2b1713", light: "#fceeeb" },
    winter: { dark: "#04131f", light: "#eef8ff" },
    valentines: { dark: "#1d0b12", light: "#fff3f7" },
    spring: { dark: "#04160b", light: "#effaf2" },
    summer: { dark: "#181001", light: "#fbf6eb" },
    fall: { dark: "#1c0e02", light: "#fff5ec" },
    halloween: { dark: "#130e1f", light: "#f8f5ff" },
    thanksgiving: { dark: "#1a0f01", light: "#fdf6eb" },
    christmas: { dark: "#03160c", light: "#eefaf3" },
};

/**
 * The single writer of the theme-color meta after the app module loads
 * (`index.html` writes the defaults before first paint). It reads the look
 * from the document, so applying the theme and the look in either order gives
 * the same colour.
 */
function updateThemeColor(theme: ResolvedTheme, doc: Document): void {
    const attribute = doc.documentElement.getAttribute(LOOK_ATTRIBUTE);
    const look =
        attribute && Object.prototype.hasOwnProperty.call(THEME_COLOR_BY_LOOK, attribute) ? attribute : DEFAULT_PALETTE;
    doc.querySelector(THEME_COLOR_META_SELECTOR)?.setAttribute("content", THEME_COLOR_BY_LOOK[look][theme]);
}

/**
 * Applies a resolved theme to the document root. The same call runs from the
 * inline bootstrap in `index.html` (before first paint) and from the React
 * hook, so it must stay idempotent and side-effect free beyond the DOM.
 */
export function applyResolvedTheme(theme: ResolvedTheme, target?: Document): ResolvedTheme {
    const doc = target ?? (typeof document === "undefined" ? undefined : document);
    if (!doc) return theme;
    doc.documentElement.setAttribute(THEME_ATTRIBUTE, theme);
    updateThemeColor(theme, doc);
    return theme;
}

/** Applies a look to the document root. `theme` only picks the frame colour. */
export function applyLook(look: LookId, theme: ResolvedTheme, target?: Document): void {
    const doc = target ?? (typeof document === "undefined" ? undefined : document);
    if (!doc) return;
    const safe = Object.prototype.hasOwnProperty.call(THEME_COLOR_BY_LOOK, look) ? look : DEFAULT_PALETTE;
    doc.documentElement.setAttribute(LOOK_ATTRIBUTE, safe);
    updateThemeColor(theme, doc);
}
