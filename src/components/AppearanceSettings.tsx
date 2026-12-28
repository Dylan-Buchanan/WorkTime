import React, { useEffect, useId, useSyncExternalStore, useState } from "react";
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
import {
    ARTWORK_OPTIONS,
    MOTION_OPTIONS,
    SCENE_STYLE_OPTIONS,
    artworkPreference,
    type ArtworkChoice,
} from "../lib/seasonalScenes/artworkPreference";
import { useLook } from "../hooks/useLook";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useSounds } from "../hooks/useSounds";
import { useThemePreference } from "../hooks/useThemePreference";
import { LookSwatch } from "./LookSwatch";
import { SeasonalThemeSettings } from "./SeasonalThemeSettings";

export interface AppearanceSettingsProps {
    expanded?: boolean;
    onToggle?: () => void;
}

interface ChoiceGroupProps<T extends string> {
    legend: string;
    /** Radio group name. */
    name: string;
    options: readonly { id: T; label: string }[];
    value: T;
    onSelect(id: T): void;
    /** Why the group cannot be used now. It disables the group and shows below it. */
    disabledReason?: string | null;
}

function ChoiceGroup<T extends string>({ legend, name, options, value, onSelect, disabledReason }: ChoiceGroupProps<T>): React.JSX.Element {
    const reasonId = useId();
    return (
        <fieldset
            disabled={Boolean(disabledReason)}
            aria-describedby={disabledReason ? reasonId : undefined}
            className="group rounded border border-neutral-700 bg-neutral-950/40 p-1"
        >
            <legend className="px-1 text-[10px] font-medium text-neutral-400">{legend}</legend>
            <div className="grid auto-cols-fr grid-flow-col gap-1 group-disabled:pointer-events-none group-disabled:opacity-50">
                {options.map((option) => (
                    <label
                        key={option.id}
                        className={`flex cursor-pointer items-center justify-center rounded px-2 py-1.5 text-[10px] font-medium transition-colors focus-within:ring-1 focus-within:ring-indigo-400 ${value === option.id ? "bg-indigo-600 text-white" : "text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"}`}
                    >
                        <input
                            type="radio"
                            name={name}
                            value={option.id}
                            checked={value === option.id}
                            onChange={() => onSelect(option.id)}
                            className="sr-only"
                        />
                        {option.label}
                    </label>
                ))}
            </div>
            {disabledReason && <p id={reasonId} className="px-1 pt-1 text-[10px] text-neutral-400">{disabledReason}</p>}
        </fieldset>
    );
}

export const AppearanceSettings: React.FC<AppearanceSettingsProps> = ({
    expanded = true,
    onToggle = () => {},
}) => {
    const { preference: themePreference, resolvedTheme, setPreference: setThemePreference } = useThemePreference();
    const { seasonalTheme } = useLook();
    const storedPalette = useSyncExternalStore(palettePreference.subscribe, palettePreference.get);
    const seasonalMode = useSyncExternalStore(seasonalPreference.subscribe, seasonalPreference.get).mode;
    const artworkChoice = useSyncExternalStore(artworkPreference.subscribe, artworkPreference.get);
    const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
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

    const applyArtwork = (change: Partial<ArtworkChoice>) => {
        artworkPreference.set({ ...artworkPreference.get(), ...change });
        play("pressSide");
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
                <ChoiceGroup
                    legend="Colour mode"
                    name="theme-preference"
                    options={THEME_PREFERENCE_OPTIONS}
                    value={themePreference}
                    onSelect={(preference) => { setThemePreference(preference); play("pressSide"); }}
                />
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
                {seasonalMode !== "off" && (
                    <ChoiceGroup
                        legend="Artwork"
                        name="artwork"
                        options={ARTWORK_OPTIONS}
                        value={artworkChoice.artwork}
                        onSelect={(artwork) => applyArtwork({ artwork })}
                    />
                )}
                {seasonalMode !== "off" && artworkChoice.artwork !== "off" && (
                    <ChoiceGroup
                        legend="Scene style"
                        name="scene-style"
                        options={SCENE_STYLE_OPTIONS}
                        value={artworkChoice.sceneStyle}
                        onSelect={(sceneStyle) => applyArtwork({ sceneStyle })}
                    />
                )}
                {seasonalMode !== "off" && (
                    <ChoiceGroup
                        legend="Motion"
                        name="scene-motion"
                        options={MOTION_OPTIONS}
                        value={artworkChoice.motion}
                        onSelect={(motion) => applyArtwork({ motion })}
                        disabledReason={reducedMotion ? "Your device is set to reduce motion"
                            : artworkChoice.artwork !== "full" ? "Needs Artwork set to Full" : null}
                    />
                )}
            </div>
        </section>
    );
};
