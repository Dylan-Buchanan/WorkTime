import React from "react";
import { Pin } from "lucide-react";
import type { AgendaEntry, AgendaItem } from "../../lib/weekAgenda";
import type { PMTask, Project } from "../../state/types";
import { usePM } from "../../state/ProjectManagerContext";
import type { AgendaTooltipBindings, AgendaTooltipContent } from "./AgendaTooltip";
import {
    AMBER_ENTRY_CLASS,
    careActivityLabel,
    formatDueDate,
    formatFreeMinutes,
    formatTime,
    formatTimeRange,
    formatWorkPeriods,
    LATE_OUTLINE_STYLE,
    NEUTRAL_ENTRY_CLASS,
    PAST_ENTRY_CLASS,
    WORK_ENTRY_CLASS,
    workEntryStyle,
    workTitleStyle,
} from "./agendaStyles";

export interface AgendaEntryViewProps {
    entry: AgendaEntry;
    bindTooltip: (content: AgendaTooltipContent) => AgendaTooltipBindings;
    onOpenTask: (taskId: string) => void;
}

function withPastState(entry: AgendaEntry, className: string): string {
    return entry.past ? `${className} ${PAST_ENTRY_CLASS}` : className;
}

function workStateLabel(entry: Extract<AgendaEntry, { kind: "work" }>): string {
    if (entry.late) return "Late";
    if (entry.pinned) return "Pinned";
    if (entry.running) return "Running";
    return "Planned";
}

const BreakEntryView: React.FC<{ entry: Extract<AgendaEntry, { kind: "break" }> }> = ({ entry }) => (
    <div
        aria-hidden="true"
        className={`h-2 rounded bg-neutral-500/10 ${entry.past ? PAST_ENTRY_CLASS : ""}`}
    />
);

const FreeEntryView: React.FC<{ entry: Extract<AgendaEntry, { kind: "free" }> }> = ({ entry }) => (
    <div className="rounded px-1.5 py-0.5 text-[9px] text-neutral-500">
        Free {formatFreeMinutes(entry.minutes)}
    </div>
);

const TickEntryView: React.FC<{
    entry: Extract<AgendaEntry, { kind: "tick" }>;
    bindTooltip: (content: AgendaTooltipContent) => AgendaTooltipBindings;
}> = ({ entry, bindTooltip }) => {
    const time = formatTime(entry.start);
    return (
        <div
            role="note"
            tabIndex={0}
            aria-label={`${entry.label}, ${time}`}
            className={`flex w-full min-w-0 items-center gap-1.5 rounded py-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-400 ${entry.past ? PAST_ENTRY_CLASS : ""}`}
            {...bindTooltip({
                title: entry.label,
                rows: [
                    { label: "Care activity", value: careActivityLabel(entry.activityType) },
                    { label: "Time", value: time },
                    { label: "Source", value: "Schedule item" },
                ],
            })}
        >
            <span aria-hidden="true" className="h-[3px] w-4 shrink-0 rounded-full bg-amber-500" />
            <span className="truncate text-[9px] text-amber-300">{entry.label}</span>
            <span className="ml-auto shrink-0 text-[9px] text-neutral-500">{time}</span>
        </div>
    );
};

const LookedUpEntryView: React.FC<
    Omit<AgendaEntryViewProps, "entry"> & {
        entry: Extract<AgendaEntry, { kind: "work" | "event" | "schedule" }>;
    }
> = ({ entry, bindTooltip, onOpenTask }) => {
    const { state } = usePM();
    const task: PMTask | undefined = entry.kind === "work" ? state.tasks[entry.taskId] : undefined;
    const project: Project | undefined = task?.projectId ? state.projects[task.projectId] : undefined;

    if (entry.kind === "work") {
        const title = task?.title ?? entry.taskId;
        const range = formatTimeRange(entry.start, entry.end);
        const accent = project?.color;
        const tooltip: AgendaTooltipContent = {
            title,
            rows: [
                { label: "Project", value: project?.name ?? "No Project" },
                { label: "Time", value: range },
                { label: "Work periods", value: `${formatWorkPeriods(entry.workPeriods)} WP` },
                { label: "Due", value: formatDueDate(task?.dueDate) },
                { label: "State", value: workStateLabel(entry) },
            ],
        };
        return (
            <button
                type="button"
                aria-label={`${title}, ${range}`}
                className={withPastState(entry, WORK_ENTRY_CLASS)}
                style={{ ...workEntryStyle(accent), ...(entry.late ? LATE_OUTLINE_STYLE : {}) }}
                onClick={() => onOpenTask(entry.taskId)}
                {...bindTooltip(tooltip)}
            >
                <span
                    className="block truncate pr-8 text-[10px] font-medium leading-tight"
                    style={workTitleStyle(accent)}
                >
                    {title}
                </span>
                <span className="block truncate text-[9px] leading-tight text-neutral-500">
                    {range} · {formatWorkPeriods(entry.workPeriods)} WP
                </span>
                {(entry.late || entry.pinned) && (
                    <span className="absolute right-0.5 top-0.5 flex items-center gap-0.5">
                        {entry.late && (
                            <span className="rounded-sm bg-red-600 px-1 text-[8px] font-semibold leading-[13px] text-white">
                                Late
                            </span>
                        )}
                        {entry.pinned && (
                            <Pin
                                size={10}
                                aria-label="Pinned"
                                style={workTitleStyle(accent)}
                            />
                        )}
                    </span>
                )}
                {entry.running && (
                    <>
                        <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 animate-pulse rounded-[5px] border-2 border-indigo-400 motion-reduce:animate-none"
                        />
                        <span className="absolute bottom-0.5 right-0.5 rounded-sm bg-indigo-600 px-1 text-[8px] font-semibold leading-[13px] text-white">
                            Now
                        </span>
                    </>
                )}
            </button>
        );
    }

    if (entry.kind === "event") {
        const range = formatTimeRange(entry.start, entry.end);
        return (
            <div
                role="note"
                tabIndex={0}
                aria-label={`${entry.title}, ${range}`}
                className={withPastState(entry, NEUTRAL_ENTRY_CLASS)}
                {...bindTooltip({
                    title: entry.title,
                    rows: [
                        { label: "Time", value: range },
                        { label: "Source", value: "Google Calendar" },
                    ],
                })}
            >
                <span className="block truncate text-[10px] font-medium leading-tight text-neutral-200">
                    {entry.title}
                </span>
                <span className="block truncate text-[9px] leading-tight text-neutral-500">{range}</span>
            </div>
        );
    }

    const range = formatTimeRange(entry.start, entry.end);
    return (
        <div
            role="note"
            tabIndex={0}
            aria-label={`${entry.label}, ${range}`}
            className={withPastState(entry, AMBER_ENTRY_CLASS)}
            {...bindTooltip({
                title: entry.label,
                rows: [
                    { label: "Care activity", value: careActivityLabel(entry.activityType) },
                    { label: "Time", value: range },
                    { label: "Source", value: "Schedule item" },
                ],
            })}
        >
            <span className="block truncate text-[10px] font-medium leading-tight text-amber-200">
                {entry.label}
            </span>
            <span className="block truncate text-[9px] leading-tight text-neutral-500">{range}</span>
        </div>
    );
};

/** One agenda entry, rendered by kind. */
export const AgendaEntryView: React.FC<AgendaEntryViewProps> = ({ entry, bindTooltip, onOpenTask }) => {
    if (entry.kind === "break") return <BreakEntryView entry={entry} />;
    if (entry.kind === "free") return <FreeEntryView entry={entry} />;
    if (entry.kind === "tick") return <TickEntryView entry={entry} bindTooltip={bindTooltip} />;
    return <LookedUpEntryView entry={entry} bindTooltip={bindTooltip} onOpenTask={onOpenTask} />;
};

export interface AgendaItemViewProps {
    item: AgendaItem;
    bindTooltip: (content: AgendaTooltipContent) => AgendaTooltipBindings;
    onOpenTask: (taskId: string) => void;
}

function entryNode(
    entry: AgendaEntry,
    bindTooltip: (content: AgendaTooltipContent) => AgendaTooltipBindings,
    onOpenTask: (taskId: string) => void,
): React.ReactNode {
    return <AgendaEntryView key={entry.id} entry={entry} bindTooltip={bindTooltip} onOpenTask={onOpenTask} />;
}

/** One entry, or an overlap group laid out side by side or stacked in a bracket. */
export const AgendaItemView: React.FC<AgendaItemViewProps> = ({ item, bindTooltip, onOpenTask }) => {
    if (item.kind !== "overlap") {
        return entryNode(item, bindTooltip, onOpenTask);
    }

    if (item.layout === "side-by-side") {
        return (
            <div className="flex items-stretch gap-1" data-overlap-layout="side-by-side">
                {item.entries.map((entry) => (
                    <div key={entry.id} className="min-w-0 flex-1">
                        {entryNode(entry, bindTooltip, onOpenTask)}
                    </div>
                ))}
            </div>
        );
    }

    return (
        <div
            className="rounded border border-neutral-800 pb-1 pl-1.5 pr-1 pt-3"
            data-overlap-layout="stacked"
        >
            <p className="-mt-2.5 mb-1 text-[8px] font-medium uppercase tracking-wide text-neutral-500">
                Overlapping
            </p>
            <div className="space-y-1">
                {item.entries.map((entry) => entryNode(entry, bindTooltip, onOpenTask))}
            </div>
        </div>
    );
};
