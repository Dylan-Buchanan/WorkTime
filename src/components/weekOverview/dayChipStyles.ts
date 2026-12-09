import type { DayChip } from "../../lib/weekDayChips";

const BASE_CHIP_CLASS =
    "inline-flex min-w-0 max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-1.5 text-[9px] leading-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-400";

const KIND_CLASS: Record<DayChip["kind"], string> = {
    due: "border-neutral-700 bg-neutral-900 text-neutral-200 hover:bg-neutral-800",
    overdue: "border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25",
    aging: "border-violet-500/40 bg-violet-500/15 text-violet-200 hover:bg-violet-500/25",
    "done-task": "border-transparent bg-transparent text-neutral-500 hover:text-neutral-300",
    "done-todo": "border-transparent bg-transparent text-neutral-500 hover:text-neutral-300",
};

/** The pill classes for one day-chip kind. Colours follow docs/THEME.md. */
export function dayChipClass(kind: DayChip["kind"]): string {
    return `${BASE_CHIP_CLASS} ${KIND_CLASS[kind]}`;
}

/** Done titles are struck through; every title truncates instead of wrapping. */
export function dayChipTitleClass(kind: DayChip["kind"]): string {
    return kind === "done-task" || kind === "done-todo" ? "truncate line-through" : "truncate";
}
