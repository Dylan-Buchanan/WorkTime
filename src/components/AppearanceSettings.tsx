import React, { useEffect, useSyncExternalStore, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
    PALETTE_IDS,
    PALETTE_LABELS,
    SEASONAL_THEME_LABELS,
    THEME_PREFERENCE_OPTIONS,
    getLookDay,
    palettePreference,
    seasonalPreference,
    withMode,
    type PaletteId,
} from "../lib/theme";
import { useLook } from "../hooks/useLook";
import { useSounds } from "../hooks/useSounds";
import { useThemePreference } from "../hooks/useThemePreference";
import { LookSwatch } from "./LookSwatch";
import { SeasonalThemeSettings } from "./SeasonalThemeSettings";

export interface AppearanceSettingsProps {
    expanded?: boolean;
    onToggle?: () => void;
}

export const AppearanceSettings: React.FC<AppearanceSettingsProps> = ({
    expanded = true,
    onToggle = () => {},
}) => {
    const { preference: themePreference, resolvedTheme, setPreference: setThemePreference } = useThemePreference();
    const { seasonalTheme } = useLook();
    const storedPalette = useSyncExternalStore(palettePreference.subscribe, palettePreference.get);
    const { play } = useSounds();
    const [paletteNote, setPaletteNote] = useState<PaletteId | null>(null);
    const resolvedThemeLabel = THEME_PREFERENCE_OPTIONS.find((option) => option.id === resolvedTheme)?.label ?? "Dark";

    useEffect(() => {
        if (!expanded || seasonalTheme === null) setPaletteNote(null);
        else if (paletteNote !== null && paletteNote !== storedPalette) setPaletteNote(storedPalette);
    }, [expanded, paletteNote, seasonalTheme, storedPalette]);

    const usePaletteNow = () => {
        seasonalPreference.set(withMode(seasonalPreference.get(), "off", getLookDay()));
        play("pressSide");
        setPaletteNote(null);
    };

    return (
        <section data-surface-local className="pointer-events-auto rounded-md border border-neutral-800 bg-neutral-900/30">
            <button type="button" aria-expanded={expanded} aria-controls="settings-appearance-content" onClick={onToggle} className="flex w-full items-center gap-2 px-2 py-2 text-left text-[11px] font-medium text-neutral-300 hover:bg-neutral-800/40">
                {expanded ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                <span>Appearance</span>
            </button>
            <div id="settings-appearance-content" hidden={!expanded} className="space-y-2 p-2">
                <p className="text-[10px] text-neutral-500 leading-relaxed">
                    Stored only in this browser or desktop app. System follows your device setting and updates live.
                </p>
                <fieldset className="rounded border border-neutral-700 bg-neutral-950/40 p-1">
                    <legend className="px-1 text-[10px] font-medium text-neutral-400">Colour mode</legend>
                    <div className="grid grid-cols-3 gap-1">
                        {THEME_PREFERENCE_OPTIONS.map((option) => (
                            <label
                                key={option.id}
                                className={`flex cursor-pointer items-center justify-center rounded px-2 py-1.5 text-[10px] font-medium transition-colors focus-within:ring-1 focus-within:ring-indigo-400 ${themePreference === option.id ? "bg-indigo-600 text-white" : "text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"}`}
                            >
                                <input
                                    type="radio"
                                    name="theme-preference"
                                    value={option.id}
                                    checked={themePreference === option.id}
                                    onChange={() => { setThemePreference(option.id); play("pressSide"); }}
                                    className="sr-only"
                                />
                                {option.label}
                            </label>
                        ))}
                    </div>
                </fieldset>
                <p role="status" aria-live="polite" className="text-[10px] text-neutral-500">
                    Current colour mode: {resolvedThemeLabel}{themePreference === "system" ? " (system)" : ""}
                </p>
                <fieldset className="space-y-1">
                    <legend className="px-1 text-[10px] font-medium text-neutral-400">Your palette</legend>
                    <div className="grid grid-cols-2 gap-1.5">
                        {PALETTE_IDS.map((palette) => (
                            <LookSwatch
                                key={palette}
                                look={palette}
                                label={PALETTE_LABELS[palette]}
                                name="palette-preference"
                                theme={resolvedTheme}
                                checked={storedPalette === palette}
                                onSelect={() => {
                                    palettePreference.set(palette);
                                    play("pressSide");
                                    setPaletteNote(seasonalTheme ? palette : null);
                                }}
                            />
                        ))}
                    </div>
                    {paletteNote && paletteNote === storedPalette && seasonalTheme && (
                        <div role="status" aria-live="polite" className="mt-1 space-y-1 rounded border border-neutral-700 bg-neutral-950/40 p-1.5 text-[10px] text-neutral-300">
                            <p>Saved. {SEASONAL_THEME_LABELS[seasonalTheme]} is showing instead of {PALETTE_LABELS[paletteNote]}.</p>
                            <button
                                type="button"
                                onClick={usePaletteNow}
                                className="rounded bg-indigo-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-indigo-500"
                            >
                                {`Use ${PALETTE_LABELS[paletteNote]} now`}
                            </button>
                        </div>
                    )}
                </fieldset>
                <SeasonalThemeSettings />
            </div>
        </section>
    );
};
