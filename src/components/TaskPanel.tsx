import React, { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useAppState } from "../state/AppStateContext";
import { useSounds } from "../hooks/useSounds";
import { usePM } from "../state/ProjectManagerContext";
import { PMTask, Project } from "../state/types";
import { ChevronDown, ChevronRight, ChevronUp, Moon } from "lucide-react";
import { useOptionalTodos } from "../state/TodoContext";
import { waitingOf } from "../lib/pm/waiting";
import { useTaskCompletion } from "../state/TaskCompletionContext";
import { findPMTaskByAppTaskId } from "../lib/pm/workStart";
import { useMinuteTick } from "../hooks/useMinuteTick";
import { compareRelevanceGroups, compareRelevanceRows } from "../lib/pm/taskPanelRelevance";
import { formatScheduleTime, isProjectWorkableNow, normalizeProjectSchedule } from "../lib/projectSchedule";
import { getTimerPageMode, subscribeToQuickAddSession } from "../lib/pm/quickAddSession";
import {
    getCollapsedTaskGroups,
    subscribeToTaskGroupCollapseSession,
    toggleTaskGroupCollapsed,
} from "../lib/pm/taskGroupCollapseSession";
import {
    applyTaskPanelProjectOrder,
    getTaskPanelProjectOrder,
    NO_PROJECT_GROUP_KEY,
    resetTaskPanelProjectOrder,
    saveTaskPanelProjectOrder,
    subscribeToTaskPanelProjectOrder,
} from "../lib/pm/taskPanelProjectOrder";
import { BlockedDot, WaitingDot } from "./WaitingIndicator";
import { projectRemainingWorkPeriods, taskPriorityRank } from "../lib/taskOrder";

export const TASK_SORT_LS_KEY = "task_panel_sort_v1";

export const TASK_SORT_OPTIONS = ["relevance", "project", "priority", "dueDate", "estimateAsc", "estimateDesc"] as const;
export type TaskSortOption = (typeof TASK_SORT_OPTIONS)[number];

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_LABELS: Readonly<Record<number, string>> = {
    0: "Sun",
    1: "Mon",
    2: "Tue",
    3: "Wed",
    4: "Thu",
    5: "Fri",
    6: "Sat",
};

function offHoursLabel(project: Project): string {
    const schedule = normalizeProjectSchedule(project);
    const days = WEEKDAY_ORDER
        .filter((day) => schedule.workableDays.includes(day))
        .map((day) => WEEKDAY_LABELS[day])
        .join(", ");
    return `Off hours: ${days}, ${formatScheduleTime(schedule.workableStart)} – ${formatScheduleTime(schedule.workableEnd)}`;
}

function loadSavedTaskSort(): TaskSortOption {
    try {
        const raw = window.localStorage.getItem(TASK_SORT_LS_KEY);
        if (!raw || raw === "default") return "relevance";
        return (TASK_SORT_OPTIONS as readonly string[]).includes(raw) ? (raw as TaskSortOption) : "relevance";
    } catch {
        return "relevance";
    }
}

function saveTaskSort(value: TaskSortOption): void {
    try {
        window.localStorage.setItem(TASK_SORT_LS_KEY, value);
    } catch {
        // local UI preference is best effort
    }
}

export const TaskPanel: React.FC = () => {
    const { state, createTask, setActiveTask } = useAppState();
    const { state: pmState } = usePM();
    const { completeTask, completeAppTask } = useTaskCompletion();
    const todoContext = useOptionalTodos();
    const { play } = useSounds();
    const [name, setName] = useState("");
    const [targetInput, setTargetInput] = useState("4");
    const [sortOption, setSortOption] = useState<TaskSortOption>(loadSavedTaskSort);
    const sortSelectRef = useRef<HTMLSelectElement>(null);
    const minute = useMinuteTick();
    const collapsedGroups = useSyncExternalStore(
        subscribeToTaskGroupCollapseSession,
        getCollapsedTaskGroups,
        getCollapsedTaskGroups,
    );
    const timerPageMode = useSyncExternalStore(subscribeToQuickAddSession, getTimerPageMode, getTimerPageMode);
    const savedProjectOrder = useSyncExternalStore(
        subscribeToTaskPanelProjectOrder,
        getTaskPanelProjectOrder,
        getTaskPanelProjectOrder,
    );
    const tasks = Object.values(state?.tasks || {}).filter((t) => !t.archived);
    const todoTaskIds = useMemo(() => new Set(Object.values(todoContext?.state.todos ?? {})
        .map((todo) => todo.currentTaskId).filter((id): id is string => Boolean(id))), [todoContext?.state.todos]);

    const pmTasksByAppTaskId = useMemo(() => {
        const map: Record<string, PMTask> = {};
        Object.values(pmState.tasks || {}).forEach((pmTask) => {
            if (pmTask.appTaskId) {
                map[pmTask.appTaskId] = pmTask;
            }
        });
        return map;
    }, [pmState.tasks]);

    // Fallback mapping by normalized title for unlinked tasks,
    // so the panel reflects PM estimates even before linkage exists
    const pmTasksByTitle = useMemo(() => {
        const map: Record<string, PMTask> = {};
        Object.values(pmState.tasks || {})
            .filter((pm) => !pm.isArchived)
            .forEach((pm) => {
                const key = pm.title?.trim().toLowerCase();
                if (!key) return;
                // Prefer tasks with appTaskId linkage if duplicates exist; otherwise keep the first seen
                const existing = map[key];
                if (!existing) {
                    map[key] = pm;
                } else if (!existing.appTaskId && pm.appTaskId) {
                    map[key] = pm;
                } else if (!existing.appTaskId && !pm.appTaskId) {
                    // If both unlinked, prefer the most recently updated
                    const a = new Date(existing.updatedAt).getTime();
                    const b = new Date(pm.updatedAt).getTime();
                    if (b > a) map[key] = pm;
                }
            });
        return map;
    }, [pmState.tasks]);

    const decoratedTasks = useMemo(() => {
        return tasks.map((task, index) => {
            const pmTask = pmTasksByAppTaskId[task.id] || (!todoTaskIds.has(task.id) ? pmTasksByTitle[task.name?.trim().toLowerCase()] : undefined);
            const project = pmTask?.projectId ? pmState.projects[pmTask.projectId] : undefined;
            const projectName = pmTask ? (pmTask.projectId ? project?.name || "Unknown project" : "No project") : "No project";
            const dueTimestamp = pmTask?.dueDate ? (Number.isNaN(Date.parse(pmTask.dueDate)) ? null : new Date(pmTask.dueDate).getTime()) : null;
            const estimate = pmTask?.estimatePomos ?? task.target_pomodoros;
            const priorityRank = taskPriorityRank(pmTask);
            const projectId = pmTask?.projectId ?? NO_PROJECT_GROUP_KEY;
            const projectColor = project?.color ?? "#52525b";
            const groupLabel = projectId === NO_PROJECT_GROUP_KEY ? "No project" : projectName;

            return {
                task,
                pmTask,
                projectName,
                dueTimestamp,
                estimate,
                priorityRank,
                index,
                projectId,
                projectColor,
                groupLabel,
            };
        });
    }, [tasks, pmTasksByAppTaskId, pmTasksByTitle, pmState.projects, todoTaskIds]);

    const sortedTasks = useMemo(() => {
        if (sortOption === "relevance") {
            return [...decoratedTasks].sort((a, b) => compareRelevanceRows(
                { pmTask: a.pmTask, index: a.index },
                { pmTask: b.pmTask, index: b.index },
            ));
        }
        const withSort = [...decoratedTasks];
        if (sortOption === "project") {
            withSort.sort((a, b) => {
                const aUnknown = a.projectName === "No project";
                const bUnknown = b.projectName === "No project";
                if (aUnknown && !bUnknown) return 1;
                if (!aUnknown && bUnknown) return -1;
                const cmp = a.projectName.localeCompare(b.projectName, undefined, {
                    sensitivity: "base",
                });
                return cmp !== 0 ? cmp : a.index - b.index;
            });
        } else if (sortOption === "priority") {
            withSort.sort((a, b) => {
                if (a.priorityRank !== b.priorityRank) {
                    return a.priorityRank - b.priorityRank;
                }
                return a.index - b.index;
            });
        } else if (sortOption === "dueDate") {
            withSort.sort((a, b) => {
                if (a.dueTimestamp === null && b.dueTimestamp === null) {
                    return a.index - b.index;
                }
                if (a.dueTimestamp === null) return 1;
                if (b.dueTimestamp === null) return -1;
                if (a.dueTimestamp !== b.dueTimestamp) {
                    return a.dueTimestamp - b.dueTimestamp;
                }
                return a.index - b.index;
            });
        } else if (sortOption === "estimateAsc") {
            withSort.sort((a, b) => {
                if (a.estimate !== b.estimate) {
                    return a.estimate - b.estimate;
                }
                return a.index - b.index;
            });
        } else if (sortOption === "estimateDesc") {
            withSort.sort((a, b) => {
                if (a.estimate !== b.estimate) {
                    return b.estimate - a.estimate;
                }
                return a.index - b.index;
            });
        }
        return withSort;
    }, [decoratedTasks, sortOption]);

    const groupedTasks = useMemo(() => {
        void minute;
        const reference = new Date();
        const remainingWorkByProject = projectRemainingWorkPeriods(Object.values(pmState.tasks || {}));
        const map = new Map<
            string,
            {
                key: string;
                label: string;
                color: string;
                items: Array<(typeof sortedTasks)[number]>;
                offHoursTitle: string | null;
            }
        >();
        const orderedGroups: Array<{
            key: string;
            label: string;
            color: string;
            items: Array<(typeof sortedTasks)[number]>;
            offHoursTitle: string | null;
        }> = [];

        sortedTasks.forEach((entry) => {
            const key = entry.projectId;
            let group = map.get(key);
            if (!group) {
                group = {
                    key,
                    label: entry.groupLabel,
                    color: entry.projectColor,
                    items: [] as Array<(typeof sortedTasks)[number]>,
                    offHoursTitle: null,
                };
                map.set(key, group);
                orderedGroups.push(group);
            }
            group.items.push(entry);
        });

        const relevanceContext = {
            projects: pmState.projects,
            remainingWorkByProject,
            reference,
        };
        const relevanceGroups = sortOption === "relevance"
            ? [...orderedGroups].sort((a, b) => compareRelevanceGroups(
                { key: a.key },
                { key: b.key },
                relevanceContext,
            ))
            : orderedGroups;
        const orderedGroupsWithOffHours = applyTaskPanelProjectOrder(relevanceGroups, savedProjectOrder).map((group) => {
            const groupProject = sortOption === "relevance" && group.key !== NO_PROJECT_GROUP_KEY
                ? pmState.projects[group.key]
                : undefined;
            const offHoursTitle = groupProject && !isProjectWorkableNow(groupProject, reference)
                ? offHoursLabel(groupProject)
                : null;
            return { ...group, offHoursTitle };
        });
        return orderedGroupsWithOffHours;
    }, [sortedTasks, savedProjectOrder, sortOption, pmState.projects, pmState.tasks, minute]);

    const realGroupKeys = useMemo(
        () => groupedTasks.filter((group) => group.key !== NO_PROJECT_GROUP_KEY).map((group) => group.key),
        [groupedTasks],
    );

    const toggleGroup = useCallback((groupKey: string) => {
        toggleTaskGroupCollapsed(groupKey);
    }, []);

    const moveGroup = useCallback((groupKey: string, direction: -1 | 1) => {
        const keys = groupedTasks
            .filter((group) => group.key !== NO_PROJECT_GROUP_KEY)
            .map((group) => group.key);
        const from = keys.indexOf(groupKey);
        const to = from + direction;
        if (from < 0 || to < 0 || to >= keys.length) return;
        [keys[from], keys[to]] = [keys[to], keys[from]];
        saveTaskPanelProjectOrder(keys);
    }, [groupedTasks]);

    const sanitizeTarget = (raw: string): number => {
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) {
            return 1;
        }
        const rounded = Math.round(parsed);
        return Math.max(1, rounded);
    };

    const commitTargetInput = (rawValue?: string) => {
        const source = rawValue ?? targetInput;
        const normalized = sanitizeTarget(source);
        const normalizedString = String(normalized);
        if (source !== normalizedString) {
            setTargetInput(normalizedString);
        } else if (rawValue !== undefined && rawValue !== targetInput) {
            setTargetInput(rawValue);
        }
        return normalized;
    };

    return (
        <div className="space-y-3">
            <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Tasks</h3>
                <span className="text-[10px] text-neutral-500">{tasks.length}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wide text-neutral-500">Sort</span>
                <select
                    ref={sortSelectRef}
                    value={sortOption}
                    onChange={(e) => {
                        const value = e.target.value as TaskSortOption;
                        setSortOption(value);
                        saveTaskSort(value);
                    }}
                    className="flex-1 bg-neutral-800/60 border border-neutral-700 rounded px-2 py-1.5 sm:py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500"
                >
                    <option value="relevance">Relevance</option>
                    <option value="project">Project</option>
                    <option value="priority">Importance</option>
                    <option value="dueDate">Due date</option>
                    <option value="estimateAsc">Estimate (asc)</option>
                    <option value="estimateDesc">Estimate (desc)</option>
                </select>
                {savedProjectOrder.length > 0 && (
                    <button
                        type="button"
                        onClick={() => {
                            resetTaskPanelProjectOrder();
                            sortSelectRef.current?.focus();
                        }}
                        className="shrink-0 rounded border border-neutral-700 px-2 py-1.5 sm:py-1 text-[10px] text-neutral-400 transition hover:bg-neutral-700/60 hover:text-neutral-200"
                    >
                        Reset order
                    </button>
                )}
            </div>
            {timerPageMode === "timer" && <form
                onSubmit={async (e) => {
                    e.preventDefault();
                    if (!name.trim()) return;
                    try {
                        const normalizedTarget = commitTargetInput(targetInput);
                        await createTask(name.trim(), normalizedTarget);
                        play("pressSide");
                        setName("");
                        setTargetInput(String(normalizedTarget));
                    } catch (err) {
                        console.error("Failed to create task", err);
                    }
                }}
                className="flex flex-wrap gap-2 border border-neutral-700 rounded-md bg-neutral-900/40 p-2"
            >
                <input
                    value={name}
                    placeholder="Task name"
                    onChange={(e) => setName(e.target.value)}
                    className="flex-1 min-w-[8rem] bg-neutral-800/60 border border-neutral-700 rounded px-2 py-1.5 sm:py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
                <input
                    type="number"
                    min={1}
                    value={targetInput}
                    onChange={(e) => setTargetInput(e.target.value)}
                    onBlur={(e) => {
                        commitTargetInput(e.target.value);
                    }}
                    className="w-14 bg-neutral-800/60 border border-neutral-700 rounded px-1 py-1.5 sm:py-1 text-[11px] text-center focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
                <button type="submit" onMouseEnter={() => play("hover")} className="px-3 py-1.5 sm:px-2 sm:py-1 text-[11px] rounded bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white transition-colors">
                    Add
                </button>
            </form>}
            <div className="space-y-2">
                {groupedTasks.map((group) => {
                    const collapsed = collapsedGroups[group.key] ?? false;
                    const isRealProject = group.key !== NO_PROJECT_GROUP_KEY;
                    const offHoursTitle = group.offHoursTitle;
                    const position = realGroupKeys.indexOf(group.key);
                    const canMoveUp = isRealProject && position > 0;
                    const canMoveDown = isRealProject && position >= 0 && position < realGroupKeys.length - 1;
                    return (
                        <div
                            key={group.key}
                            data-group-key={group.key}
                            className="border border-neutral-700 rounded-md bg-neutral-900/40"
                        >
                            <div className="flex w-full items-center gap-1 px-2 py-2 transition hover:bg-neutral-800/60">
                                <button
                                    type="button"
                                    onClick={() => toggleGroup(group.key)}
                                    aria-expanded={!collapsed}
                                    className="flex min-w-0 flex-1 items-center gap-2 text-left text-[11px] font-medium uppercase tracking-wide text-neutral-300"
                                >
                                    {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: group.color }} aria-hidden />
                                    <span className="min-w-0 flex-1 truncate">{group.label}</span>
                                    {offHoursTitle && (
                                        <span role="img" aria-label={offHoursTitle} title={offHoursTitle}>
                                            <Moon size={11} className="text-neutral-500 shrink-0" aria-hidden />
                                        </span>
                                    )}
                                    <span className="text-[10px] text-neutral-500">{group.items.length}</span>
                                </button>
                                {isRealProject && (
                                    <div className="flex items-center gap-0.5">
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                moveGroup(group.key, -1);
                                            }}
                                            disabled={!canMoveUp}
                                            aria-label={`Move ${group.label} up`}
                                            className="flex h-6 w-6 items-center justify-center rounded border border-neutral-700 text-neutral-400 transition hover:border-neutral-600 hover:bg-neutral-700/60 hover:text-neutral-200 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:border-neutral-700 disabled:hover:bg-transparent disabled:hover:text-neutral-400"
                                        >
                                            <ChevronUp size={12} aria-hidden />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                moveGroup(group.key, 1);
                                            }}
                                            disabled={!canMoveDown}
                                            aria-label={`Move ${group.label} down`}
                                            className="flex h-6 w-6 items-center justify-center rounded border border-neutral-700 text-neutral-400 transition hover:border-neutral-600 hover:bg-neutral-700/60 hover:text-neutral-200 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:border-neutral-700 disabled:hover:bg-transparent disabled:hover:text-neutral-400"
                                        >
                                            <ChevronDown size={12} aria-hidden />
                                        </button>
                                    </div>
                                )}
                            </div>
                            {!collapsed && (
                                <ul className="space-y-1 px-2 pb-2">
                                    {group.items.map(({ task: t, projectName, pmTask, estimate, dueTimestamp }) => {
                                        const waiting = pmTask ? waitingOf(pmTask) : null;
                                        const blocked = pmTask?.status === "Blocked";
                                        const dueLabel = dueTimestamp ? new Date(dueTimestamp).toLocaleDateString() : null;
                                        const tooltipParts: string[] = [];
                                        if (pmTask) {
                                            tooltipParts.push(`Project: ${projectName}`);
                                            if (pmTask.priority) tooltipParts.push(`Priority: ${pmTask.priority}`);
                                            if (dueLabel) tooltipParts.push(`Due: ${dueLabel}`);
                                        } else {
                                            tooltipParts.push("Project: No project");
                                        }
                                        tooltipParts.push(`Estimate: ${estimate} pomodoros`);
                                        if (blocked) tooltipParts.push("Blocked");
                                        if (waiting) tooltipParts.push(`Waiting on ${waiting.type}`);
                                        const active = state?.active_task === t.id;
                                        const renderKey = `${t.id}:${pmTask?.estimatePomos ?? ""}:${pmTask?.priority ?? ""}:${pmTask?.projectId ?? ""}:${pmTask?.dueDate ?? ""}`;
                                        return (
                                            <li
                                                key={renderKey}
                                                title={tooltipParts.join("\n") || undefined}
                                                onClick={() => {
                                                    void setActiveTask(t.id).catch(() => undefined);
                                                    play("pressSide");
                                                }}
                                                className={`group flex items-center gap-2 rounded border border-transparent px-2 py-1.5 text-[11px] transition hover:border-neutral-700 hover:bg-neutral-800/50 ${
                                                    active ? "bg-neutral-800/60 border-neutral-700" : ""
                                                }`}
                                            >
                                                <span className="flex-1 truncate">
                                                    {t.name} ({Math.round(t.completed_pomodoros * 10) / 10}/{pmTask?.estimatePomos ?? t.target_pomodoros})
                                                </span>
                                                {active && <span className="rounded bg-indigo-600 px-1.5 py-0.5 text-[9px] font-medium tracking-wide text-white">ACTIVE</span>}
                                                {blocked ? <BlockedDot /> : waiting && <WaitingDot waiting={waiting} />}
                                                {active && !t.completed_at && (
                                                    <button
                                                        onMouseEnter={() => play("hover")}
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            const twin = findPMTaskByAppTaskId(pmState.tasks, t.id);
                                                            void (twin ? completeTask(twin.id) : completeAppTask(t.id)).catch(() => undefined);
                                                            play("completeTask");
                                                        }}
                                                        className="rounded bg-emerald-600 px-2.5 py-1 text-[10px] text-white transition hover:bg-emerald-500 active:bg-emerald-700"
                                                    >
                                                        Complete
                                                    </button>
                                                )}
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};
