import React, { useSyncExternalStore } from "react";
import {
    SEASONAL_THEME_IDS,
    SEASONAL_THEME_LABELS,
    getLookDay,
    localDay,
    resolveSeasonalTheme,
    seasonalPreference,
    subscribeToLookDay,
    withMode,
    withSwitch,
} from "../lib/theme";
import {
    currentOrNextRun,
    type LocalDay,
    type SeasonalChoice,
    type SeasonalMode,
} from "../lib/theme/seasonal";
import { useThemePreference } from "../hooks/useThemePreference";
import { useSounds } from "../hooks/useSounds";
import { LookSwatch } from "./LookSwatch";
import { Switch } from "./Switch";

const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const MODE_OPTIONS: readonly { id: SeasonalMode; label: string }[] = [
    { id: "off", label: "Off" },
    { id: "automatic", label: "Automatic" },
    { id: "pick", label: "Pick one" },
];

function formatDay({ month, day }: LocalDay): string {
    return `${MONTH_LABELS[month - 1]} ${day}`;
}

function formatRun({ start, end }: { start: LocalDay; end: LocalDay }): string {
    return `${formatDay(start)} – ${formatDay(end)}`;
}

export const SeasonalThemeSettings: React.FC = () => {
    const choice = useSyncExternalStore(seasonalPreference.subscribe, seasonalPreference.get);
    const day = useSyncExternalStore(subscribeToLookDay, getLookDay);
    const { resolvedTheme } = useThemePreference();
    const { play } = useSounds();
    const showing = resolveSeasonalTheme(choice, day);

    const apply = (next: SeasonalChoice) => {
        seasonalPreference.set(next);
        play("pressSide");
    };

    return (
        <fieldset className="rounded border border-neutral-700 bg-neutral-950/40 p-1">
            <legend className="px-1 text-[10px] font-medium text-neutral-400">Seasonal themes</legend>
            <div className="grid grid-cols-3 gap-1">
                {MODE_OPTIONS.map((option) => (
                    <label
                        key={option.id}
                        className={`flex cursor-pointer items-center justify-center rounded px-2 py-1.5 text-[10px] font-medium transition-colors focus-within:ring-1 focus-within:ring-indigo-400 ${choice.mode === option.id ? "bg-indigo-600 text-white" : "text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"}`}
                    >
                        <input
                            type="radio"
                            name="seasonal-theme-mode"
                            value={option.id}
                            checked={choice.mode === option.id}
                            onChange={() => apply(withMode(choice, option.id, localDay(new Date())))}
                            className="sr-only"
                        />
                        {option.label}
                    </label>
                ))}
            </div>
            {choice.mode === "automatic" && (
                <div className="mt-1">
                    {SEASONAL_THEME_IDS.map((id) => (
                        <Switch
                            key={id}
                            label={SEASONAL_THEME_LABELS[id]}
                            description={`${formatRun(currentOrNextRun(id, day))}${showing === id ? " · Showing now" : ""}`}
                            checked={!choice.off.includes(id)}
                            onChange={(on) => apply(withSwitch(choice, id, on))}
                        />
                    ))}
                </div>
            )}
            {choice.mode === "pick" && (
                <div className="mt-1 grid grid-cols-2 gap-1.5">
                    {SEASONAL_THEME_IDS.map((id) => (
                        <LookSwatch
                            key={id}
                            look={id}
                            label={SEASONAL_THEME_LABELS[id]}
                            name="seasonal-theme-pick"
                            theme={resolvedTheme}
                            checked={choice.picked === id}
                            onSelect={() => apply({ ...choice, mode: "pick", picked: id })}
                        />
                    ))}
                </div>
            )}
        </fieldset>
    );
};
