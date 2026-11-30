import React from "react";
import type { Goal, GoalCheckIn, GoalTracker } from "../../state/types";
import type { PeriodBounds } from "../../lib/goals/periods";
import { buildGoalEvidence, formatEvidenceHours } from "../../lib/goals/evidence";
import { resolveGoalProject } from "../../lib/goals/projectLink";
import { usePM } from "../../state/ProjectManagerContext";
import { useAppState } from "../../state/AppStateContext";

export interface GoalEvidencePanelProps {
    goal: Goal;
    tracker: GoalTracker;
    checkIn: GoalCheckIn;
    period: PeriodBounds;
    onChange: (patch: Partial<Pick<GoalCheckIn, "evidenceTaskIds">>) => void;
}

/**
 * Read-only project evidence for one goal card. The effective project comes from
 * the shared resolver, so an inheriting goal follows its tracker. Suggestions are
 * explicit accept/reject checkboxes; nothing in this panel writes the Current
 * field (the wizard's fill button is the only In Progress copy path).
 */
export const GoalEvidencePanel: React.FC<GoalEvidencePanelProps> = ({ goal, tracker, checkIn, period, onChange }) => {
    const pm = usePM();
    const { state: appState } = useAppState();
    const { projectId } = resolveGoalProject(goal, tracker);

    const evidence = buildGoalEvidence({
        goal,
        tracker,
        checkIn,
        period,
        projects: Object.values(pm.state.projects),
        pmTasks: Object.values(pm.state.tasks),
        backendTasks: appState ? Object.values(appState.tasks) : [],
        logs: appState?.logs ?? [],
    });

    if (projectId === null) return null;

    const toggle = (pmTaskId: string, checked: boolean) => {
        const ids = checkIn.evidenceTaskIds;
        onChange({
            evidenceTaskIds: checked
                ? (ids.includes(pmTaskId) ? [...ids] : [...ids, pmTaskId])
                : ids.filter(id => id !== pmTaskId),
        });
    };

    const summaryParts: string[] = [];
    if (evidence.completedTaskCount > 0) {
        summaryParts.push(`${evidence.completedTaskCount} ${evidence.completedTaskCount === 1 ? "task" : "tasks"} done`);
    }
    if (evidence.hoursMinutes > 0) summaryParts.push(formatEvidenceHours(evidence.hoursMinutes));

    return <section aria-label={`Evidence for ${goal.title}`} className="space-y-2 rounded-md border border-neutral-800/70 bg-neutral-950/20 p-3">
        <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-400">Evidence</h4>
            {summaryParts.length > 0 && <p className="ml-auto text-xs text-neutral-400">{summaryParts.join(" · ")}</p>}
        </div>
        {evidence.brokenProject
            ? <p className="text-xs text-neutral-500">Linked project no longer exists - evidence is unavailable.</p>
            : <>
                {evidence.completedTasks.length > 0 && <ul className="space-y-1">
                    {evidence.completedTasks.map(item => <li key={item.pmTaskId}>
                        <label className="flex flex-wrap items-center gap-2 text-sm text-neutral-300">
                            <input
                                type="checkbox"
                                checked={item.accepted}
                                aria-label={`Evidence ${item.title} for ${goal.title}`}
                                onChange={event => toggle(item.pmTaskId, event.target.checked)}
                            />
                            <span>{item.title}</span>
                            <span className="text-xs text-neutral-500">{item.completedOn}</span>
                        </label>
                    </li>)}
                </ul>}
                <p className="text-xs text-neutral-500">Best effort: only tasks finalized through the timer appear here.</p>
            </>}
    </section>;
};
