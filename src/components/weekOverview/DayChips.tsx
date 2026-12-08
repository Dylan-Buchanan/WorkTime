import React, { useEffect, useState } from "react";
import { Check, Circle } from "lucide-react";
import { useNavigate } from "react-router-dom";
import type { DayChip } from "../../lib/weekDayChips";
import { localDateFromKey } from "../../lib/todos/calendar";
import { formatTodoRule } from "../../lib/todos/format";
import { useTodos } from "../../state/TodoContext";
import { AgendaTooltip, useAgendaTooltip, type AgendaTooltipContent, type AgendaTooltipRow } from "./AgendaTooltip";
import { dayChipClass, dayChipTitleClass } from "./dayChipStyles";
import { useOpenTaskInProjects } from "./useOpenTaskInProjects";

const MAX_VISIBLE_CHIPS = 4;

export interface DayChipsProps {
    chips: readonly DayChip[];
    /** The viewed week, so an expanded row collapses when the week changes. */
    weekStartKey: string;
}

function formatDate(key: string): string {
    try {
        const date = localDateFromKey(key);
        const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
        const month = date.toLocaleDateString(undefined, { month: "short" });
        return `${weekday} ${date.getDate()} ${month}`;
    } catch {
        return key;
    }
}

function formatTimeOfDay(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
    const time = date.toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    });
    return `${weekday} ${time}`;
}

function countLabel(days: number, unit: "overdue" | "waiting"): string {
    return `${days}d ${unit}`;
}

function countValue(days: number, unit: "overdue" | "waiting"): string {
    return `${days} ${days === 1 ? "day" : "days"} ${unit}`;
}

function chipState(chip: DayChip): string {
    switch (chip.kind) {
        case "overdue":
            return countValue(chip.days, "overdue");
        case "aging":
            return countValue(chip.days, "waiting");
        case "done-task":
        case "done-todo":
            return `Done ${formatTimeOfDay(chip.completedAt)}`;
        default:
            return `due ${formatDate(chip.dueDate)}`;
    }
}

function chipTooltip(chip: DayChip): AgendaTooltipContent {
    if (chip.kind === "done-task" || chip.kind === "done-todo") {
        return {
            title: chip.title,
            rows: [{ label: "Done", value: formatTimeOfDay(chip.completedAt) }],
        };
    }

    const rows: AgendaTooltipRow[] = [];
    if (chip.kind === "due" || chip.kind === "overdue") {
        rows.push({ label: "Due", value: formatDate(chip.dueDate) });
    } else {
        rows.push({ label: "Due", value: "No date" });
    }
    if (chip.rule && chip.rule.type !== "one-off") {
        rows.push({ label: "Repeat", value: formatTodoRule(chip.rule) });
    }
    rows.push({ label: "Estimate", value: String(chip.estimate) });
    if (chip.kind === "overdue") {
        rows.push({ label: "Overdue", value: countValue(chip.days, "overdue") });
    } else if (chip.kind === "aging") {
        rows.push({ label: "Waiting", value: countValue(chip.days, "waiting") });
    }
    return { title: chip.title, rows };
}

function chipIcon(chip: DayChip): React.ReactNode {
    if (chip.kind === "done-task" || chip.kind === "done-todo") {
        return <Check size={9} aria-hidden="true" className="shrink-0" />;
    }
    if (chip.kind === "due") {
        return <Circle size={7} aria-hidden="true" className="shrink-0" />;
    }
    return null;
}

/**
 * The To-do, overdue, Aging to-do and Done chips of one Week-calendar day.
 * The chips are read-only links to where the item lives (ADR 0004).
 */
export const DayChips: React.FC<DayChipsProps> = ({ chips, weekStartKey }) => {
    const { tooltip, bind } = useAgendaTooltip();
    const { setSelectedTodo } = useTodos();
    const openTask = useOpenTaskInProjects();
    const navigate = useNavigate();
    const [expanded, setExpanded] = useState(false);

    useEffect(() => {
        setExpanded(false);
    }, [weekStartKey]);

    const hiddenCount = Math.max(0, chips.length - MAX_VISIBLE_CHIPS);
    const visibleChips = expanded ? chips : chips.slice(0, MAX_VISIBLE_CHIPS);

    const openChip = (chip: DayChip): void => {
        if (chip.kind === "done-task") {
            openTask(chip.taskId);
            return;
        }
        setSelectedTodo(chip.todoId);
        navigate("/todos");
    };

    return (
        <>
            {visibleChips.map((chip) => (
                <button
                    key={chip.id}
                    type="button"
                    aria-label={`${chip.title}, ${chipState(chip)}`}
                    className={dayChipClass(chip.kind)}
                    onClick={() => openChip(chip)}
                    {...bind(chipTooltip(chip))}
                >
                    {chipIcon(chip)}
                    <span className={`min-w-0 ${dayChipTitleClass(chip.kind)}`}>{chip.title}</span>
                    {(chip.kind === "overdue" || chip.kind === "aging") && (
                        <span className="shrink-0 opacity-80">{countLabel(chip.days, chip.kind === "overdue" ? "overdue" : "waiting")}</span>
                    )}
                </button>
            ))}
            {hiddenCount > 0 && (
                <button
                    type="button"
                    className="shrink-0 rounded-full px-1.5 text-[9px] leading-4 text-neutral-400 hover:bg-neutral-500/10 hover:text-neutral-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-400"
                    onClick={() => setExpanded((value) => !value)}
                >
                    {expanded ? "Show less" : `+${hiddenCount} more`}
                </button>
            )}
            <AgendaTooltip tooltip={tooltip} />
        </>
    );
};
