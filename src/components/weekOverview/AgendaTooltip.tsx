import React, { useCallback, useEffect, useState } from "react";

export interface AgendaTooltipRow {
    label: string;
    value: string;
}

export interface AgendaTooltipContent {
    title: string;
    rows: readonly AgendaTooltipRow[];
}

export interface AgendaTooltipState extends AgendaTooltipContent {
    left: number;
    top: number;
}

export interface AgendaTooltipBindings {
    onMouseEnter: React.MouseEventHandler<HTMLElement>;
    onMouseLeave: React.MouseEventHandler<HTMLElement>;
    onFocus: React.FocusEventHandler<HTMLElement>;
    onBlur: React.FocusEventHandler<HTMLElement>;
}

export interface AgendaTooltipControl {
    tooltip: AgendaTooltipState | null;
    /** Handlers that open the shared tooltip for one piece of content. */
    bind: (content: AgendaTooltipContent) => AgendaTooltipBindings;
    hide: () => void;
}

const TOOLTIP_EDGE = 8;
const TOOLTIP_GAP = 6;
const TOOLTIP_WIDTH = 248;

function positionFor(target: HTMLElement): { left: number; top: number } {
    if (typeof window === "undefined") return { left: TOOLTIP_EDGE, top: TOOLTIP_EDGE };
    const rect = target.getBoundingClientRect();
    const furthestLeft = Math.max(TOOLTIP_EDGE, window.innerWidth - TOOLTIP_WIDTH - TOOLTIP_EDGE);
    return {
        left: Math.min(Math.max(TOOLTIP_EDGE, rect.left), furthestLeft),
        top: rect.bottom + TOOLTIP_GAP,
    };
}

/**
 * Anchors one shared tooltip element to the entry under the pointer or the
 * keyboard focus. It closes on scroll, resize, mouse leave and blur.
 */
export function useAgendaTooltip(): AgendaTooltipControl {
    const [tooltip, setTooltip] = useState<AgendaTooltipState | null>(null);
    const hide = useCallback(() => setTooltip(null), []);
    const show = useCallback((target: HTMLElement, content: AgendaTooltipContent) => {
        setTooltip({ ...content, ...positionFor(target) });
    }, []);

    const bind = useCallback(
        (content: AgendaTooltipContent): AgendaTooltipBindings => ({
            onMouseEnter: (event) => show(event.currentTarget, content),
            onMouseLeave: hide,
            onFocus: (event) => show(event.currentTarget, content),
            onBlur: hide,
        }),
        [hide, show],
    );

    const open = tooltip !== null;
    useEffect(() => {
        if (!open) return;
        window.addEventListener("scroll", hide, true);
        window.addEventListener("resize", hide);
        return () => {
            window.removeEventListener("scroll", hide, true);
            window.removeEventListener("resize", hide);
        };
    }, [open, hide]);

    return { tooltip, bind, hide };
}

export interface AgendaTooltipProps {
    tooltip: AgendaTooltipState | null;
}

/** The single shared tooltip element used by the Week calendar and its chips. */
export const AgendaTooltip: React.FC<AgendaTooltipProps> = ({ tooltip }) => {
    if (!tooltip) return null;
    return (
        <div
            role="tooltip"
            className="pointer-events-none fixed z-50 w-[248px] rounded-md border border-neutral-700 bg-neutral-900 p-2 text-neutral-200 shadow-xl"
            style={{ left: tooltip.left, top: tooltip.top }}
        >
            <p className="text-[11px] font-semibold">{tooltip.title}</p>
            <dl className="mt-1 space-y-0.5">
                {tooltip.rows.map((row) => (
                    <div key={row.label} className="flex justify-between gap-2 text-[10px]">
                        <dt className="text-neutral-500">{row.label}</dt>
                        <dd className="text-right">{row.value}</dd>
                    </div>
                ))}
            </dl>
        </div>
    );
};
