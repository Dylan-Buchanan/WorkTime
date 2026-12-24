import React from "react";
import { Check } from "lucide-react";
import type { ResolvedTheme } from "../lib/theme";

const DEFAULT_PREVIEW_COLORS: Record<ResolvedTheme, { background: string; main: string; second: string }> = {
    dark: {
        background: "oklch(14.5% 0 none)",
        main: "oklch(51.1% 0.262 276.966)",
        second: "oklch(54.1% 0.281 293.009)",
    },
    light: {
        background: "oklch(98.5% 0 none)",
        main: "oklch(51.1% 0.262 276.966)",
        second: "oklch(54.1% 0.281 293.009)",
    },
};

export interface LookSwatchProps {
    look: string;
    label: string;
    /** Radio group name. */
    name: string;
    theme: ResolvedTheme;
    checked: boolean;
    onSelect(): void;
}

export function LookSwatch({ look, label, name, theme, checked, onSelect }: LookSwatchProps): React.JSX.Element {
    // Default has no rules in looks.css, so pin its preview colours instead of
    // letting an active Palette recolour the tile.
    const fixed = look === "default" ? DEFAULT_PREVIEW_COLORS[theme] : null;
    const previewStyle = fixed
        ? ({
              backgroundColor: fixed.background,
              "--color-neutral-950": fixed.background,
              "--color-indigo-600": fixed.main,
              "--color-violet-600": fixed.second,
          } as React.CSSProperties)
        : undefined;

    return (
        <label className={`group flex cursor-pointer flex-col gap-1 rounded-md p-1 text-center transition-colors focus-within:ring-2 focus-within:ring-indigo-400 ${checked ? "bg-neutral-800/60" : "hover:bg-neutral-800/40"}`}>
            <input
                type="radio"
                name={name}
                value={look}
                checked={checked}
                onChange={() => onSelect()}
                className="sr-only"
            />
            <span
                data-look={look}
                data-theme={theme}
                aria-hidden="true"
                style={previewStyle}
                className={`relative flex h-9 items-center justify-center gap-1.5 rounded bg-neutral-950 ${checked ? "ring-2 ring-indigo-400" : ""}`}
            >
                <span
                    className="h-4 w-4 rounded-full bg-indigo-600"
                    style={fixed ? { backgroundColor: fixed.main } : undefined}
                />
                <span
                    className="h-4 w-4 rounded-full bg-violet-600"
                    style={fixed ? { backgroundColor: fixed.second } : undefined}
                />
                {checked && (
                    <Check
                        size={12}
                        strokeWidth={3}
                        aria-hidden="true"
                        className="absolute right-1 top-1 text-neutral-50"
                    />
                )}
            </span>
            <span className={`text-[10px] font-medium ${checked ? "text-neutral-100" : "text-neutral-400 group-hover:text-neutral-200"}`}>
                {label}
            </span>
        </label>
    );
}
