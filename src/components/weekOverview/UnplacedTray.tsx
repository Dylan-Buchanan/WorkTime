import React from "react";
import type { WeekPlan, WeekPlanUnplacedReason } from "../../lib/engine/weekPlan";
import { usePM } from "../../state/ProjectManagerContext";
import { weekStartDate } from "../../lib/calendar/calendarWeek";

const REASON_LABELS: Record<WeekPlanUnplacedReason, string> = {
    blocked: "Blocked",
    waiting: "Waiting",
    prerequisite: "Waiting on prerequisite",
};

function formatCutOffDate(horizonWeekStartKey: string): string {
    const sunday = weekStartDate(horizonWeekStartKey);
    sunday.setDate(sunday.getDate() + 6);
    return sunday.toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
    });
}

export interface UnplacedTrayProps {
    unplaced: WeekPlan["unplaced"];
    cutOff: WeekPlan["cutOff"];
    horizonWeekStartKey: string;
    onOpenTask: (taskId: string) => void;
}

/**
 * Blocked, Waiting and prerequisite-gated Tasks that the plan could not place,
 * plus the note for Tasks left beyond the 13-week horizon.
 */
export const UnplacedTray: React.FC<UnplacedTrayProps> = ({
    unplaced,
    cutOff,
    horizonWeekStartKey,
    onOpenTask,
}) => {
    const { state } = usePM();

    if (unplaced.length === 0 && cutOff.length === 0) return null;

    return (
        <details open className="rounded-lg border border-neutral-800 bg-neutral-900/60">
            <summary className="cursor-pointer list-none px-3 py-2 text-xs font-semibold text-neutral-200 [&::-webkit-details-marker]:hidden">
                Unplaced ({unplaced.length})
            </summary>
            <div className="space-y-1 border-t border-neutral-800 p-2">
                {cutOff.length > 0 && (
                    <p className="px-1 py-1 text-[11px] text-neutral-400">
                        Plan continues beyond {formatCutOffDate(horizonWeekStartKey)}
                    </p>
                )}
                {unplaced.length > 0 && (
                    <ul className="space-y-1">
                        {unplaced.map((item) => {
                            const task = state.tasks[item.taskId];
                            const project = task?.projectId ? state.projects[task.projectId] : undefined;
                            const title = task?.title ?? item.taskId;
                            return (
                                <li key={item.taskId}>
                                    <button
                                        type="button"
                                        className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-xs transition hover:bg-neutral-800/60"
                                        onClick={() => onOpenTask(item.taskId)}
                                    >
                                        <span
                                            aria-hidden="true"
                                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                                            style={{ backgroundColor: project?.color ?? "#525252" }}
                                        />
                                        <span className={`truncate ${task ? "text-neutral-200" : "text-neutral-500"}`}>
                                            {title}
                                        </span>
                                        <span className="ml-auto shrink-0 text-[10px] text-neutral-500">
                                            {REASON_LABELS[item.reason]}
                                        </span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>
        </details>
    );
};
