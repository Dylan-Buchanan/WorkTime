import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useAppState } from "../state/AppStateContext";
import { useSounds } from "../hooks/useSounds";
import { usePM } from "../state/ProjectManagerContext";
import { TaskInspector } from "./ProjectManager/TaskInspector";
import {
    EPSILON,
    buildProjectionBacklogs,
    collectEligibleProjectionTasks,
    computeElapsedSecs,
    computeActiveFractionComplete,
    formatDurationMinutes,
    formatMs,
    formatPomodoroCount,
    getLocalWeekWindow,
    toLocalDateKey,
    type ProjectionBacklog,
} from "../lib/timer";
import { useOptionalTodos } from "../state/TodoContext";
import { isProjectWorkableOnDate } from "../lib/projectSchedule";
import { addProjectedDuration, combinedProjectFinish, extendFinishForBlocks, FINISH_BLOCK_CAP_DAYS } from "../lib/projection";
import { projectScheduleItemBlocks } from "../lib/pets/projection";
import { CalendarDays, CalendarRange, Check, Clock3, Coffee, Info, ListTodo, Target } from "lucide-react";
import { TodaySurface } from "./TodaySurface";
import { WaitingBadge } from "./WaitingIndicator";
import { waitingOf } from "../lib/pm/waiting";
import { findPMTaskByAppTaskId } from "../lib/pm/workStart";
import {
    DEFAULT_QUICK_ADD_DRAFT,
    getQuickAddDraft,
    getTimerPageMode,
    setQuickAddDraft,
    setTimerPageMode,
    subscribeToQuickAddSession,
    type QuickAddDraft,
} from "../lib/pm/quickAddSession";
import { isWorkWindowLive, workStartOccupation } from "../lib/engine";
import { useTaskCompletion } from "../state/TaskCompletionContext";
import { useOptionalResumeMemo } from "../state/ResumeMemoContext";
import { useOptionalEnergy } from "../state/EnergyContext";
import { useOptionalPets } from "../state/PetContext";
import { useOptionalPetActivity } from "../state/PetActivityContext";
import { useCalendarBusy } from "../state/CalendarBusyContext";
import type { EnergyRatingPatch } from "../state/types";
import { getResumeNote } from "../lib/resume";
import { getTimerPanelVisibility, type TimerPanelVisibility } from "../lib/timerPage";
import { useTimerPanelVisibility } from "../hooks/useTimerPanelVisibility";
import { ResumeCard } from "./ResumeCard";
import { AgingTodosBanner } from "./AgingTodosBanner";
import { EnergyStartRow } from "./energy/EnergyStartRow";
import { LogEnergyChip } from "./energy/LogEnergyChip";

const DAILY_PROJECTED_FINISH_RULES = "Includes no due date and due today/overdue. Projects must be workable today. Unfinished tasks at or over estimate count as 1p remaining. Excludes future-due, Done, archived, and no-estimate.";
const WEEKLY_PROJECTED_FINISH_RULES = "Includes no due date, due today/overdue, and due later this week. Unfinished tasks at or over estimate count as 1p remaining. Excludes later-due, Done, archived, and no-estimate.";

/** Shared size for the timer action rows so every control lines up. */
const ACTION_BUTTON = "inline-flex min-w-[8.5rem] items-center justify-center rounded border px-4 py-2.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-300 disabled:cursor-not-allowed disabled:opacity-50";
const ACTION_SECONDARY = `${ACTION_BUTTON} border-neutral-700 bg-neutral-900 text-neutral-200 hover:bg-neutral-800`;
const ACTION_PRIMARY = `${ACTION_BUTTON} border-indigo-600 bg-indigo-600 text-white shadow-sm hover:bg-indigo-500`;
const ACTION_POSITIVE = `${ACTION_BUTTON} border-emerald-700 bg-emerald-950/40 text-emerald-200 hover:bg-emerald-900/50`;
const PANEL_TOGGLE = "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[10px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-300";
const PANEL_TOGGLE_SHOWN = `${PANEL_TOGGLE} bg-neutral-800 text-neutral-100 shadow-sm ring-1 ring-inset ring-neutral-500/15`;
const PANEL_TOGGLE_HIDDEN = `${PANEL_TOGGLE} text-neutral-500 hover:bg-neutral-500/[0.08] hover:text-neutral-300`;

type FinishProjection =
    | {
          hasWork: true;
          finishDate: Date;
          finishLabel: string;
          dayLabel: string;
          extendsPastWindow: boolean;
          totalPomodoros: number;
          dueTodayPomodoros: number;
          unscheduledPomodoros: number;
          dueThisWeekPomodoros: number;
          futureDuePomodoros: number;
          totalMinutes: number;
          workMinutes: number;
          breakMinutes: number;
      }
    | {
          hasWork: false;
          totalPomodoros: number;
          dueTodayPomodoros: number;
          unscheduledPomodoros: number;
          dueThisWeekPomodoros: number;
          futureDuePomodoros: number;
      };

interface ProjectionCardProps {
    projection: FinishProjection;
    scope: "daily" | "weekly";
}

const ProjectionCard: React.FC<ProjectionCardProps> = ({ projection, scope }) => {
    const [infoOpen, setInfoOpen] = useState(false);
    const isWeekly = scope === "weekly";
    const title = isWeekly ? "Weekly projected finish" : "Daily projected finish";
    const rules = isWeekly ? WEEKLY_PROJECTED_FINISH_RULES : DAILY_PROJECTED_FINISH_RULES;
    const rulesId = `${scope}-projected-finish-rules`;
    const ScopeIcon = isWeekly ? CalendarRange : CalendarDays;
    const theme = isWeekly
        ? {
              border: "border-fuchsia-400/20",
              glow: "bg-fuchsia-500/10",
              icon: "bg-fuchsia-400/10 text-fuchsia-300 ring-fuchsia-400/20",
              label: "text-fuchsia-300",
              bar: "bg-fuchsia-400",
              chip: "border-fuchsia-400/15 bg-fuchsia-400/5",
          }
        : {
              border: "border-sky-400/20",
              glow: "bg-sky-500/10",
              icon: "bg-sky-400/10 text-sky-300 ring-sky-400/20",
              label: "text-sky-300",
              bar: "bg-sky-400",
              chip: "border-sky-400/15 bg-sky-400/5",
          };

    if (!projection.hasWork) {
        const hasExcludedWork = projection.futureDuePomodoros > EPSILON;
        return (
            <section className={`relative w-full overflow-hidden rounded-xl border bg-neutral-900/75 p-4 text-left shadow-lg shadow-black/10 ${theme.border}`}>
                <div className={`pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full blur-3xl ${theme.glow}`} />
                <div className="relative flex items-start gap-3">
                    <div className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ring-1 ${hasExcludedWork ? "bg-amber-400/10 text-amber-300 ring-amber-400/20" : "bg-emerald-400/10 text-emerald-300 ring-emerald-400/20"}`}>
                        {hasExcludedWork ? <ScopeIcon size={17} aria-hidden /> : <Check size={17} aria-hidden />}
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className={`text-[10px] font-semibold uppercase tracking-[0.16em] ${theme.label}`}>{title}</div>
                        <div className="mt-1 text-sm leading-snug text-neutral-200">
                            {hasExcludedWork
                                ? isWeekly
                                    ? `No work due this week. ${formatPomodoroCount(projection.futureDuePomodoros)} later-due work remains outside this projection.`
                                    : `No work due today. ${formatPomodoroCount(projection.futureDuePomodoros)} future-due work remains outside this projection.`
                                : isWeekly ? "You're all caught up for this week. Great work!" : "You're all caught up for today. Great work!"}
                        </div>
                    </div>
                    <button
                        type="button"
                        className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-neutral-500 transition-colors hover:bg-neutral-500/10 hover:text-neutral-200"
                        onClick={() => setInfoOpen((open) => !open)}
                        aria-expanded={infoOpen}
                        aria-controls={rulesId}
                        aria-label="Info"
                    >
                        <Info size={14} aria-hidden />
                    </button>
                </div>
                {infoOpen && <div id={rulesId} className="relative mt-3 border-t border-neutral-500/15 pt-3 text-[10px] leading-relaxed text-neutral-500">{rules}</div>}
            </section>
        );
    }

    const focusPercent = projection.totalMinutes > 0 ? Math.min(100, Math.max(0, (projection.workMinutes / projection.totalMinutes) * 100)) : 0;

    return (
        <section className={`relative w-full overflow-hidden rounded-xl border bg-neutral-900/75 p-4 text-left shadow-lg shadow-black/10 ${theme.border}`}>
            <div className={`pointer-events-none absolute -right-8 -top-10 h-32 w-32 rounded-full blur-3xl ${theme.glow}`} />
            <div className="relative flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                    <div className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ring-1 ${theme.icon}`}>
                        <ScopeIcon size={17} aria-hidden />
                    </div>
                    <div>
                        <div className={`text-[10px] font-semibold uppercase tracking-[0.16em] ${theme.label}`}>{title}</div>
                        <div className="mt-0.5 text-[10px] text-neutral-500">{formatPomodoroCount(projection.totalPomodoros)} in scope</div>
                    </div>
                </div>
                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        className="grid h-7 w-7 place-items-center rounded-full text-neutral-500 transition-colors hover:bg-neutral-500/10 hover:text-neutral-200"
                        onClick={() => setInfoOpen((open) => !open)}
                        aria-expanded={infoOpen}
                        aria-controls={rulesId}
                        aria-label="Info"
                    >
                        <Info size={14} aria-hidden />
                    </button>
                </div>
            </div>

            <div className="relative mt-4 flex items-end justify-between gap-3">
                <div>
                    <div className="text-[10px] uppercase tracking-[0.14em] text-neutral-500">Finish by</div>
                    <div className="mt-0.5 text-3xl font-semibold tracking-tight text-neutral-50">{projection.finishLabel}</div>
                </div>
                <div className={`mb-1 rounded-full border px-2.5 py-1 text-[10px] font-medium ${theme.chip} ${theme.label}`}>{projection.dayLabel}</div>
            </div>

            <div className="relative mt-4">
                <div className="mb-1.5 flex items-center justify-between text-[10px] text-neutral-500">
                    <span className="inline-flex items-center gap-1"><Target size={11} aria-hidden /> Focus {formatDurationMinutes(projection.workMinutes)}</span>
                    <span className="inline-flex items-center gap-1"><Coffee size={11} aria-hidden /> Breaks {formatDurationMinutes(projection.breakMinutes)}</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-neutral-800" aria-label={`${Math.round(focusPercent)}% focus time`}>
                    <div className={`h-full rounded-full ${theme.bar}`} style={{ width: `${focusPercent}%` }} />
                </div>
                <div className="mt-1.5 flex items-center gap-1 text-[10px] text-neutral-500">
                    <Clock3 size={11} aria-hidden />
                    <span>{formatDurationMinutes(projection.totalMinutes)} total</span>
                </div>
            </div>

            <div className="relative mt-3 flex flex-wrap gap-1.5 text-[10px] text-neutral-400">
                {projection.dueTodayPomodoros > EPSILON && <span className="rounded-full border border-neutral-500/15 bg-neutral-500/[0.08] px-2 py-1">Due now · {formatPomodoroCount(projection.dueTodayPomodoros)}</span>}
                {projection.unscheduledPomodoros > EPSILON && <span className="rounded-full border border-neutral-500/15 bg-neutral-500/[0.08] px-2 py-1">Flexible · {formatPomodoroCount(projection.unscheduledPomodoros)}</span>}
                {projection.dueThisWeekPomodoros > EPSILON && <span className="rounded-full border border-neutral-500/15 bg-neutral-500/[0.08] px-2 py-1">Later this week · {formatPomodoroCount(projection.dueThisWeekPomodoros)}</span>}
            </div>
            {projection.extendsPastWindow && (
                <div className="relative mt-3 rounded-md bg-amber-400/5 px-2.5 py-1.5 text-[10px] text-amber-300/90 ring-1 ring-inset ring-amber-400/10">
                    {isWeekly ? "May spill into next week—consider reprioritizing." : "May spill into tomorrow—consider reprioritizing."}
                </div>
            )}
            {infoOpen && <div id={rulesId} className="relative mt-3 border-t border-neutral-500/15 pt-3 text-[10px] leading-relaxed text-neutral-500">{rules}</div>}
        </section>
    );
};

const ProjectionSwitcher: React.FC<{ projections: { daily: FinishProjection; weekly: FinishProjection } }> = ({ projections }) => {
    const [scope, setScope] = useState<"daily" | "weekly">("daily");
    const options = [
        { scope: "daily" as const, label: "Today", icon: CalendarDays, projection: projections.daily },
        { scope: "weekly" as const, label: "This week", icon: CalendarRange, projection: projections.weekly },
    ];

    return (
        <div className="w-full">
            <div className="mb-2 grid grid-cols-2 rounded-lg bg-neutral-900/80 p-1 ring-1 ring-inset ring-neutral-500/10" aria-label="Projection range">
                {options.map((option) => {
                    const selected = option.scope === scope;
                    const OptionIcon = option.icon;
                    return (
                        <button
                            key={option.scope}
                            type="button"
                            className={`flex items-center justify-center gap-2 rounded-md px-3 py-2 text-[11px] font-medium transition-all ${
                                selected
                                    ? option.scope === "daily"
                                        ? "bg-sky-400/10 text-sky-200 shadow-sm ring-1 ring-inset ring-sky-400/15"
                                        : "bg-fuchsia-400/10 text-fuchsia-200 shadow-sm ring-1 ring-inset ring-fuchsia-400/15"
                                    : "text-neutral-500 hover:bg-neutral-500/[0.08] hover:text-neutral-300"
                            }`}
                            onClick={() => setScope(option.scope)}
                            aria-pressed={selected}
                        >
                            <OptionIcon size={13} aria-hidden />
                            <span>{option.label}</span>
                            <span className="text-[9px] opacity-60">{formatPomodoroCount(option.projection.totalPomodoros)}</span>
                        </button>
                    );
                })}
            </div>
            <ProjectionCard scope={scope} projection={projections[scope]} />
        </div>
    );
};

export const TimerPanel: React.FC = () => {
    const app = useAppState();
    const { state, startWork, startTaskWork, skipBreak, remainingMs, error, pauseTimer, resumeTimer, isPaused, tick } = app;
    const stopWork = app.stopWork; // preserve existing functionality
    const { play } = useSounds();
    const { state: pmState, createTask, setSelectedTask, updateTask } = usePM();
    const todoContext = useOptionalTodos();
    const pmSelectedId = pmState.ui.selectedTaskId;
    const timerPageMode = useSyncExternalStore(subscribeToQuickAddSession, getTimerPageMode, getTimerPageMode);
    const quickAddDraft = useSyncExternalStore(subscribeToQuickAddSession, getQuickAddDraft, getQuickAddDraft);
    const { visibility: panelVisibility, setVisibility: setPanelVisibility } = useTimerPanelVisibility();
    const quickAddTitleRef = useRef<HTMLInputElement>(null);
    const quickAddSavingRef = useRef(false);
    const [quickAddSaving, setQuickAddSaving] = useState(false);
    const [quickAddStarting, setQuickAddStarting] = useState(false);
    const [quickAddError, setQuickAddError] = useState(false);
    const [quickAddNote, setQuickAddNote] = useState<{ title: string; projectName: string; appTaskId: string } | null>(null);
    const [detailsOpen, setDetailsOpen] = useState(false);
    const [todayDetailsTaskId, setTodayDetailsTaskId] = useState<string | null>(null);
    const todaySelectionStateRef = useRef<{ done: boolean; archived: boolean } | null>(null);
    const autoSelectedTaskRef = useRef<string | null>(null);
    const timer = state?.timer;
    const resumeMemo = useOptionalResumeMemo();
    const energy = useOptionalEnergy();
    const pets = useOptionalPets();
    const petActivity = useOptionalPetActivity();
    const calendar = useCalendarBusy();
    const petScheduleItemsMap = pets?.state.scheduleItems;
    const petNapsMap = pets?.state.naps;
    const petRecordsMap = petActivity?.state.records;
    const petScheduleItems = useMemo(
        () => petScheduleItemsMap ? Object.values(petScheduleItemsMap) : [],
        [petScheduleItemsMap],
    );
    const petNaps = useMemo(
        () => petNapsMap ? Object.values(petNapsMap) : [],
        [petNapsMap],
    );
    const petActivityRecords = useMemo(
        () => petRecordsMap ? Object.values(petRecordsMap) : [],
        [petRecordsMap],
    );
    const calendarBusyIntervals = calendar.snapshot.intervals;
    const startEnergyPatch = useRef<EnergyRatingPatch>({});
    const startFocus = async () => {
        if (!energy) {
            await startWork();
            return;
        }
        const disarm = energy.armStart({ ...startEnergyPatch.current });
        try {
            await startWork();
        } finally {
            disarm();
        }
    };
    const lastEnter = resumeMemo?.lastEnter;
    const notesVersion = resumeMemo?.notesVersion;
    const cardTaskId = timer?.kind === "Work" ? timer.task_id : state?.active_task;
    const cardTask = cardTaskId ? state?.tasks[cardTaskId] : undefined;
    const cardMemo = useMemo(() => lastEnter && cardTaskId ? getResumeNote(cardTaskId) : null,
        [lastEnter, cardTaskId, notesVersion]);
    const emptyCardDismissal = resumeMemo?.emptyCardDismissal;
    const cardWeight = lastEnter?.reason === "break-end" || (cardMemo && lastEnter &&
        Date.parse(lastEnter.at) - Date.parse(cardMemo.savedAt) > 2 * 60 * 60 * 1000) ? "dimmed-line" : "full";
    const showResumeCard = resumeMemo && lastEnter && cardTask && lastEnter.taskId === cardTask.id &&
        cardTask.completed_at === null && !cardTask.archived &&
        !findPMTaskByAppTaskId(pmState.tasks, cardTask.id)?.isArchived &&
        (cardMemo ? !cardMemo.dismissedAt : cardWeight === "full" &&
            state?.logs.some(log => log.task_id === cardTaskId && !log.was_break) &&
            !(emptyCardDismissal?.taskId === cardTask.id && emptyCardDismissal.at === lastEnter.at));
    // The resume card is this Surface's resume note trigger, a Surface-local
    // control: mark its root so it stays operable while synced-data editing is
    // locked. ResumeCard renders that root itself, so it is marked in place.
    const timerColumnRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        const card = timerColumnRef.current?.querySelector<HTMLElement>(":scope > section[data-task-id]");
        if (!card) return;
        card.setAttribute("data-surface-local", "");
        card.style.pointerEvents = "auto";
    });
    const waitingTask = timer?.kind === "Work" ? findPMTaskByAppTaskId(pmState.tasks, timer.task_id) : null;
    const waiting = waitingTask ? waitingOf(waitingTask) : null;
    const { openSwitchSheet } = useTaskCompletion();
    const ms = remainingMs();
    const isBreak = timer && timer.kind !== "Work";
    const workMinutesSetting = state?.settings?.work_minutes ?? 0;
    const activeWorkPlannedSecs = timer?.kind === "Work" ? Math.max(workMinutesSetting * 60, timer.planned_secs || 0) : 0;
    const activeRemainingSecs = timer?.kind === "Work" ? ms / 1000 : 0;
    const activeFractionComplete = computeActiveFractionComplete(timer, Date.now(), workMinutesSetting);

    // Planned total (stable) from backend; fallback to computed if missing
    const plannedSecs = timer?.planned_secs || (timer ? (new Date(timer.ends_at).getTime() - new Date(timer.started_at).getTime()) / 1000 : 0);

    // Elapsed seconds including accumulated (if paused/resumed) + current run segment
    const elapsedSecs = useMemo(() => timer?.kind === "Work"
        ? Math.max(0, activeWorkPlannedSecs - ms / 1000)
        : computeElapsedSecs(timer, Date.now(), plannedSecs), [timer, plannedSecs, activeWorkPlannedSecs, ms, tick]);

    const ringPlannedSecs = timer?.kind === "Work" ? activeWorkPlannedSecs : plannedSecs;
    const pct = ringPlannedSecs > 0 ? Math.min(1, Math.max(0, elapsedSecs / ringPlannedSecs)) : 0;

    const activeAppTaskId = timer?.task_id ?? state?.active_task ?? null;
    const activeAppTask = activeAppTaskId ? state?.tasks[activeAppTaskId] : null;
    const activeIsTodoTask = Boolean(activeAppTaskId && Object.values(todoContext?.state.todos ?? {})
        .some((todo) => todo.currentTaskId === activeAppTaskId));

    /** A Work occupant is finished when its backend task is completed or its PM twin is Done/archived.
     *  To-do-owned tasks never gain the completed presentation. */
    const occupantCompleted = useMemo(() => {
        if (timer?.kind !== "Work" || activeIsTodoTask) return false;
        if (cardTask?.completed_at != null) return true;
        const twin = findPMTaskByAppTaskId(pmState.tasks, timer.task_id);
        return Boolean(twin && (twin.status === "Done" || twin.isArchived));
    }, [timer, activeIsTodoTask, cardTask, pmState.tasks]);

    const linkedTask = useMemo(() => {
        if (!activeAppTaskId) return null;
        const tasks = Object.values(pmState.tasks);
        const linked = tasks.find((t) => t.appTaskId === activeAppTaskId);
        if (linked) return linked;
        if (activeAppTask?.name && !activeAppTask.archived && !activeIsTodoTask) {
            const normalized = activeAppTask.name.trim().toLowerCase();
            const byTitle = tasks.find((t) => t.title.trim().toLowerCase() === normalized);
            if (byTitle) return byTitle;
        }
        return null;
    }, [pmState.tasks, activeAppTaskId, activeAppTask?.name, activeIsTodoTask]);
    const linkedTaskId = linkedTask?.id ?? null;

    const inspectorTaskId = todayDetailsTaskId ?? linkedTaskId ?? pmSelectedId ?? null;
    const inspectorTask = inspectorTaskId && pmState.tasks[inspectorTaskId] ? pmState.tasks[inspectorTaskId] : null;
    const metadataTask = inspectorTask ?? linkedTask ?? null;

    const pmTaskProject = metadataTask?.projectId && pmState.projects[metadataTask.projectId] ? pmState.projects[metadataTask.projectId] : null;
    const unassigned = !!metadataTask && !pmTaskProject;
    const canShowDetails = Boolean(pmSelectedId || linkedTaskId || activeAppTaskId || todayDetailsTaskId);

    const openDetails = useCallback(() => {
        const targetId = linkedTaskId ?? pmSelectedId ?? null;
        if (targetId && targetId !== pmSelectedId) {
            setSelectedTask(targetId);
        }
        if (linkedTaskId && linkedTaskId !== pmSelectedId) {
            autoSelectedTaskRef.current = targetId;
        } else {
            autoSelectedTaskRef.current = null;
        }
        setTodayDetailsTaskId(null);
        setDetailsOpen(true);
    }, [pmSelectedId, linkedTaskId, setSelectedTask]);

    const closeDetails = useCallback(() => {
        const autoId = autoSelectedTaskRef.current;
        setDetailsOpen(false);
        setTodayDetailsTaskId(null);
        if (autoId && (!pmSelectedId || pmSelectedId === autoId)) {
            setSelectedTask(null);
        }
        autoSelectedTaskRef.current = null;
    }, [pmSelectedId, setSelectedTask]);

    /** Quick action from the today surface: select the task and reveal its details. */
    const selectTaskFromToday = useCallback((taskId: string) => {
        const task = pmState.tasks[taskId];
        todaySelectionStateRef.current = { done: task?.status === "Done", archived: Boolean(task?.isArchived) };
        setSelectedTask(taskId);
        autoSelectedTaskRef.current = null;
        setTodayDetailsTaskId(taskId);
        setDetailsOpen(true);
    }, [setSelectedTask, pmState.tasks]);

    const handleToggleDetails = useCallback(() => {
        if (detailsOpen) {
            closeDetails();
        } else {
            openDetails();
        }
    }, [detailsOpen, closeDetails, openDetails]);

    useEffect(() => {
        // The post-save note is intentionally React state, not session state:
        // it never stacks and any tab switch clears it.
        setQuickAddNote(null);
        if (timerPageMode === "quick-add") quickAddTitleRef.current?.focus();
    }, [timerPageMode]);

    useEffect(() => {
        // Quick add hides the Timer body, so a lingering details drawer would
        // be orphaned above the form.
        if (timerPageMode === "quick-add" && detailsOpen) closeDetails();
    }, [timerPageMode, detailsOpen, closeDetails]);

    useEffect(() => {
        const handleQuickAddShortcut = (event: KeyboardEvent) => {
            if (!event.altKey || event.code !== "KeyQ") return;
            event.preventDefault();
            setTimerPageMode(getTimerPageMode() === "timer" ? "quick-add" : "timer");
        };
        window.addEventListener("keydown", handleQuickAddShortcut);
        return () => window.removeEventListener("keydown", handleQuickAddShortcut);
    }, []);

    const updateQuickAddDraft = (patch: Partial<QuickAddDraft>) => {
        setQuickAddDraft({ ...getQuickAddDraft(), ...patch });
    };

    const togglePanelVisibility = (panel: keyof TimerPanelVisibility) => {
        const current = getTimerPanelVisibility();
        setPanelVisibility({ ...current, [panel]: !current[panel] });
    };

    const submitQuickAdd = async () => {
        if (quickAddSavingRef.current) return;
        const snapshot = getQuickAddDraft();
        const title = snapshot.title.trim();
        if (!title) return;
        quickAddSavingRef.current = true;
        setQuickAddSaving(true);
        setQuickAddError(false);
        try {
            const parsedEstimate = Number(snapshot.estimate);
            const estimatePomos = Number.isFinite(parsedEstimate) && parsedEstimate > 0
                ? Math.max(1, Math.floor(parsedEstimate))
                : 1;
            const created = await createTask(title, {
                projectId: snapshot.projectId,
                estimatePomos,
                description: snapshot.notes,
            });
            const project = snapshot.projectId ? pmState.projects[snapshot.projectId] : undefined;
            setQuickAddNote({ title: created.title || title, projectName: project?.name ?? "No Project", appTaskId: created.appTaskId ?? "" });
            setQuickAddDraft({ ...DEFAULT_QUICK_ADD_DRAFT });
            quickAddTitleRef.current?.focus();
            play("pressSide");
        } catch {
            setQuickAddError(true);
            quickAddTitleRef.current?.focus();
        } finally {
            quickAddSavingRef.current = false;
            setQuickAddSaving(false);
        }
    };

    const quickAddBlocked = workStartOccupation(timer ?? null) === "blocked";
    const canSubmitQuickAdd = quickAddDraft.title.trim().length > 0 && !quickAddSaving;

    const startQuickAddTimer = async () => {
        if (!quickAddNote?.appTaskId || quickAddBlocked) return;
        setQuickAddStarting(true);
        try {
            await startTaskWork(quickAddNote.appTaskId);
            play("startPomodoro");
            setTimerPageMode("timer");
        } catch {
            // startTaskWork surfaces failures through AppState.error.
        } finally {
            setQuickAddStarting(false);
        }
    };

    useEffect(() => {
        if (!detailsOpen) return;
        if (autoSelectedTaskRef.current && pmSelectedId && pmSelectedId !== autoSelectedTaskRef.current) {
            autoSelectedTaskRef.current = null;
        }
    }, [detailsOpen, pmSelectedId]);

    useEffect(() => {
        if (!canShowDetails && detailsOpen) {
            closeDetails();
        }
    }, [canShowDetails, detailsOpen, closeDetails]);

    useEffect(() => {
        if (!todayDetailsTaskId) return;
        const task = pmState.tasks[todayDetailsTaskId];
        const previous = todaySelectionStateRef.current;
        const next = { done: task?.status === "Done", archived: Boolean(task?.isArchived) };
        todaySelectionStateRef.current = next;
        if (task && !(next.done && !previous?.done) && !(next.archived && !previous?.archived)) return;
        setTodayDetailsTaskId(null);
        if (pmSelectedId === todayDetailsTaskId) setSelectedTask(null);
        if (!linkedTaskId && !activeAppTaskId && (!pmSelectedId || pmSelectedId === todayDetailsTaskId)) {
            setDetailsOpen(false);
        }
    }, [todayDetailsTaskId, pmState.tasks, pmSelectedId, linkedTaskId, activeAppTaskId, setSelectedTask]);

    useEffect(() => {
        if (!detailsOpen) return;
        // An explicit selection from the today surface owns the details panel
        // until the user closes it or opens details through the normal button.
        if (todayDetailsTaskId) return;
        if (!linkedTaskId) {
            if (autoSelectedTaskRef.current && (!pmSelectedId || pmSelectedId === autoSelectedTaskRef.current)) {
                setSelectedTask(null);
            }
            autoSelectedTaskRef.current = null;
            return;
        }
        if (pmSelectedId === linkedTaskId) {
            return;
        }
        setSelectedTask(linkedTaskId);
        autoSelectedTaskRef.current = linkedTaskId;
    }, [detailsOpen, pmSelectedId, linkedTaskId, setSelectedTask, todayDetailsTaskId]);

    const kindBadge = timer ? (
        <span
            className={`px-2 py-1 rounded text-[10px] font-medium tracking-wide ${timer.kind === "Work" ? "bg-indigo-600/20 text-indigo-300" : "bg-emerald-600/20 text-emerald-300"} ${
                isPaused ? "animate-pulse" : ""
            }`}
        >
            {isPaused ? "PAUSED" : timer.kind.toUpperCase()}
        </span>
    ) : null;

    const taskName = activeAppTask?.name ?? metadataTask?.title ?? (timer ? "Task" : null);
    const emptyDetailsMessage = pmSelectedId || linkedTaskId || activeAppTaskId ? "Syncing task details…" : "Select or start a task to view details.";

    // Schedule item blocks only change once a minute, so they are memoized on a
    // minute bucket instead of being rebuilt on every one-second timer tick.
    // The clock is still read inside the memo: a record logged this minute must
    // fulfil its item on the next render instead of waiting for the bucket roll.
    const blockMinute = Math.floor(Date.now() / 60000);
    const projectionStartOfDay = state?.settings?.start_of_day;
    const projectionEndOfDay = state?.settings?.end_of_day;
    const petBlocks = useMemo(() => {
        if (!projectionStartOfDay || !projectionEndOfDay) return [];
        const now = new Date();
        return projectScheduleItemBlocks({
            now,
            scheduleItems: petScheduleItems,
            activityRecords: petActivityRecords,
            naps: petNaps,
            busyIntervals: calendarBusyIntervals,
            startOfDay: projectionStartOfDay,
            endOfDay: projectionEndOfDay,
            rangeStart: now,
            rangeEnd: new Date(now.getTime() + (FINISH_BLOCK_CAP_DAYS + 1) * 24 * 60 * 60 * 1000),
        });
    }, [blockMinute, petScheduleItems, petActivityRecords, petNaps, calendarBusyIntervals, projectionStartOfDay, projectionEndOfDay]);

    const finishProjections = useMemo<{ daily: FinishProjection; weekly: FinishProjection } | null>(() => {
        if (!state?.settings) return null;
        const settings = state.settings;
        const workMinutes = settings.work_minutes;
        if (!Number.isFinite(workMinutes) || workMinutes <= 0) return null;

        const backendTasks = state.tasks || {};
        const pmTasks = Object.values(pmState.tasks || {});
        const projectionStart = new Date();
        const todayKey = toLocalDateKey(projectionStart);
        const weekEndKey = getLocalWeekWindow(projectionStart).endKey;
        const workMs = workMinutes * 60000;
        const shortBreakMs = (settings.short_break_minutes || 0) * 60000;
        const longBreakMs = (settings.long_break_minutes || 0) * 60000;
        const segmentLength = Math.max(1, settings.segment_length || 1);
        const eligibleTasks = collectEligibleProjectionTasks({
            pmTasks,
            backendTasks,
            projects: pmState.projects,
            activeWorkTaskId: timer?.kind === "Work" ? timer.task_id : null,
            activeWorkFraction: activeFractionComplete,
        });

        const backlogs = buildProjectionBacklogs(eligibleTasks, projectionStart, pmState.projects);
        const activeProjectId = timer?.kind === "Work" && linkedTask?.appTaskId === timer.task_id ? linkedTask.projectId : null;
        const activeProject = activeProjectId ? pmState.projects[activeProjectId] : undefined;
        const dailyTimer = activeProject && !isProjectWorkableOnDate(activeProject, projectionStart) ? null : timer;

        const createProjection = (backlog: ProjectionBacklog, windowEndKey: string, activeTimer: typeof timer): FinishProjection => {
            const totalRemaining = backlog.totalPomodoros;
            if (totalRemaining <= EPSILON) return {
                hasWork: false,
                totalPomodoros: 0,
                dueTodayPomodoros: backlog.dueTodayOrOverduePomodoros,
                unscheduledPomodoros: backlog.unscheduledPomodoros,
                dueThisWeekPomodoros: backlog.dueThisWeekPomodoros,
                futureDuePomodoros: backlog.excludedFuturePomodoros,
            };

            let totalMs = 0;
            let futurePomodoros = totalRemaining;
            let cycleCount = state.current_cycle_pomodoros || 0;

            if (activeTimer) {
                if (ms > 0) totalMs += ms;
                if (activeTimer.kind === "Work") {
                    const remainingFraction = activeWorkPlannedSecs > 0 ? Math.min(1, Math.max(0, activeRemainingSecs / activeWorkPlannedSecs)) : 0;
                    futurePomodoros = Math.max(0, futurePomodoros - remainingFraction);
                    cycleCount += 1;
                    if (futurePomodoros > EPSILON) {
                        const takeLong = cycleCount >= segmentLength;
                        totalMs += takeLong ? longBreakMs : shortBreakMs;
                        if (takeLong) cycleCount = 0;
                    }
                } else if (activeTimer.kind === "LongBreak") {
                    cycleCount = 0;
                }
            }

            let future = futurePomodoros;
            while (future > EPSILON) {
                const chunk = Math.min(1, future);
                totalMs += chunk * workMs;
                future -= chunk;
                if (future > EPSILON) {
                    if (chunk >= 1 - EPSILON) {
                        cycleCount += 1;
                        const takeLong = cycleCount >= segmentLength;
                        totalMs += takeLong ? longBreakMs : shortBreakMs;
                        if (takeLong) cycleCount = 0;
                    } else {
                        totalMs += shortBreakMs;
                    }
                }
            }

            const assignedWorkloads = [...backlog.remainingByProject.entries()]
                .filter(([projectId]) => projectId !== null)
                .map(([projectId, remaining]) => ({ durationMs: totalMs * (remaining / totalRemaining), schedule: pmState.projects[projectId!] }));
            let finishDate = combinedProjectFinish(projectionStart, assignedWorkloads);
            const unassignedRemaining = backlog.remainingByProject.get(null) ?? 0;
            if (unassignedRemaining > EPSILON) {
                const unassignedFinish = addProjectedDuration(projectionStart, totalMs * (unassignedRemaining / totalRemaining), settings.end_of_day);
                if (unassignedFinish > finishDate) finishDate = unassignedFinish;
            }
            if (petBlocks.length > 0) finishDate = extendFinishForBlocks(projectionStart, finishDate, petBlocks);
            const finishDayKey = toLocalDateKey(finishDate);
            const extendsPastWindow = finishDayKey > windowEndKey;
            const dayLabelFormatter = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
            const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

            const totalMinutes = totalMs / 60000;
            const workMinutesTotal = totalRemaining * workMinutes;

            return {
                hasWork: true,
                finishDate,
                finishLabel: timeFormatter.format(finishDate),
                dayLabel: finishDayKey === todayKey ? "Today" : dayLabelFormatter.format(finishDate),
                extendsPastWindow,
                totalPomodoros: totalRemaining,
                dueTodayPomodoros: backlog.dueTodayOrOverduePomodoros,
                unscheduledPomodoros: backlog.unscheduledPomodoros,
                dueThisWeekPomodoros: backlog.dueThisWeekPomodoros,
                futureDuePomodoros: backlog.excludedFuturePomodoros,
                totalMinutes,
                workMinutes: workMinutesTotal,
                breakMinutes: Math.max(0, totalMinutes - workMinutesTotal),
            };
        };

        return {
            daily: createProjection(backlogs.daily, todayKey, dailyTimer),
            weekly: createProjection(backlogs.weekly, weekEndKey, timer),
        };
    }, [state?.settings, state?.tasks, state?.current_cycle_pomodoros, pmState.tasks, pmState.projects, timer, ms, tick, activeWorkPlannedSecs, activeRemainingSecs, activeFractionComplete, linkedTask, petBlocks]);

    const activePomodoroSummary = useMemo(() => {
        if (!activeAppTaskId) return null;
        const backend = activeAppTask ?? (activeAppTaskId && state?.tasks ? state.tasks[activeAppTaskId] : null);
        const pmLinked = linkedTask && linkedTask.appTaskId === activeAppTaskId ? linkedTask : null;

        const target = (() => {
            if (pmLinked && typeof pmLinked.estimatePomos === "number") {
                return pmLinked.estimatePomos;
            }
            if (backend) return backend.target_pomodoros;
            return 0;
        })();

        if (!Number.isFinite(target) || target <= EPSILON) return null;

        const backendCompleted = backend?.completed_pomodoros ?? 0;
        let completed = backendCompleted;
        if (pmLinked && typeof pmLinked.workedPomos === "number") {
            completed = Math.max(completed, pmLinked.workedPomos);
        }

        const withActive = Math.max(0, completed, backendCompleted + activeFractionComplete);
        const remaining = Math.max(0, target - withActive);

        return {
            target,
            completed: withActive,
            remaining,
        };
    }, [activeAppTaskId, activeAppTask, state?.tasks, linkedTask, activeFractionComplete]);

    return (
        <div className="w-full min-h-full flex">
            <div className="min-w-0 flex-1 flex flex-col items-center p-4 sm:p-6 text-center select-none relative">
                <div ref={timerColumnRef} className="my-auto min-w-0 flex flex-col items-center gap-6 max-w-md w-full">
                    <AgingTodosBanner
                        todos={todoContext?.state.todos}
                        completions={todoContext?.state.completions}
                        enabled={Boolean(todoContext?.hydrated)}
                    />
                    <div className="flex w-full items-center justify-between gap-3">
                        <div className="inline-flex items-center gap-0.5 rounded-lg bg-neutral-900/80 p-0.5 ring-1 ring-inset ring-neutral-500/10" aria-label="Timer page mode">
                            {([
                                { mode: "timer" as const, label: "Timer" },
                                { mode: "quick-add" as const, label: "Quick add" },
                            ]).map((option) => {
                                const selected = timerPageMode === option.mode;
                                return (
                                    <button
                                        key={option.mode}
                                        type="button"
                                        className={`rounded-md px-2.5 py-1 text-[10px] font-medium transition-colors ${
                                            selected
                                                ? "bg-neutral-800 text-neutral-100 shadow-sm ring-1 ring-inset ring-neutral-500/15"
                                                : "text-neutral-500 hover:text-neutral-300"
                                        }`}
                                        aria-pressed={selected}
                                        onClick={() => setTimerPageMode(option.mode)}
                                    >
                                        {option.label}
                                    </button>
                                );
                            })}
                        </div>
                        {timerPageMode === "quick-add" && timer && (
                            <span className="shrink-0 text-[11px] font-medium tabular-nums text-neutral-400" aria-label="Time remaining">
                                {formatMs(ms)}
                            </span>
                        )}
                        {timerPageMode === "timer" && (
                            // Panel visibility is Surface-local: it stays operable while synced-data editing is locked.
                            <div data-surface-local className="pointer-events-auto flex shrink-0 items-center gap-0.5 rounded-lg bg-neutral-900/80 p-0.5 ring-1 ring-inset ring-neutral-500/10" role="group" aria-label="Timer page panels">
                                <button
                                    type="button"
                                    className={panelVisibility.projections ? PANEL_TOGGLE_SHOWN : PANEL_TOGGLE_HIDDEN}
                                    aria-label={panelVisibility.projections ? "Hide projections" : "Show projections"}
                                    aria-pressed={panelVisibility.projections}
                                    title={panelVisibility.projections ? "Hide projections" : "Show projections"}
                                    onClick={() => togglePanelVisibility("projections")}
                                >
                                    <CalendarDays size={12} aria-hidden />
                                    <span className="hidden sm:inline">Projections</span>
                                </button>
                                <button
                                    type="button"
                                    className={panelVisibility.today ? PANEL_TOGGLE_SHOWN : PANEL_TOGGLE_HIDDEN}
                                    aria-label={panelVisibility.today ? "Hide Today view" : "Show Today view"}
                                    aria-pressed={panelVisibility.today}
                                    title={panelVisibility.today ? "Hide Today view" : "Show Today view"}
                                    onClick={() => togglePanelVisibility("today")}
                                >
                                    <ListTodo size={12} aria-hidden />
                                    <span className="hidden sm:inline">Today view</span>
                                </button>
                            </div>
                        )}
                    </div>
                    {timerPageMode === "timer" ? (
                    <>
                    <div className="flex flex-col items-center gap-3">
                        <div className="relative w-52 h-52 sm:w-64 sm:h-64 md:w-72 md:h-72">
                            {/* Progress ring */}
                            <div
                                className="absolute inset-0 rounded-full"
                                style={{
                                    background: timer ? `conic-gradient(#6366F1 ${pct * 100}%, var(--color-neutral-800) ${pct * 100}%)` : "var(--color-neutral-800)",
                                    transition: "background 0.6s linear",
                                }}
                                aria-hidden
                            />
                            <div className="absolute inset-1.5 rounded-full bg-neutral-950 border border-neutral-800 flex items-center justify-center">
                                <span className="text-4xl sm:text-5xl md:text-6xl font-semibold tabular-nums tracking-tight">{timer ? formatMs(ms) : "READY"}</span>
                            </div>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap justify-center">
                            {kindBadge}
                            {waiting && waitingTask && <WaitingBadge waiting={waiting} nowMs={Date.now()} onClear={() => updateTask(waitingTask.id, { waiting: null })} />}
                            {taskName && (
                                <span className="px-2 py-1 rounded bg-neutral-800 text-[10px] max-w-55 truncate" title={taskName}>
                                    {taskName}
                                </span>
                            )}
                            {occupantCompleted && (
                                <span className="px-2 py-1 rounded bg-emerald-600/20 text-[10px] font-medium tracking-wide text-emerald-300">
                                    Completed
                                </span>
                            )}
                            {pmTaskProject && (
                                <span className="inline-flex items-center gap-1 px-2 py-1 rounded bg-neutral-800 text-[10px]">
                                    <span className="w-2 h-2 rounded-full" style={{ background: pmTaskProject.color }} />
                                    {pmTaskProject.name}
                                </span>
                            )}
                            {unassigned && <span className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-[10px]">No Project</span>}
                            {canShowDetails && (
                                <button
                                    className={`px-3 py-2 sm:px-2 sm:py-1 rounded border border-neutral-700 text-[10px] uppercase tracking-wide transition-colors ${
                                        detailsOpen ? "bg-neutral-800" : "bg-neutral-900/60 hover:bg-neutral-800/70"
                                    }`}
                                    onMouseEnter={() => play("hover")}
                                    onClick={() => {
                                        handleToggleDetails();
                                        play("pressSide");
                                    }}
                                    aria-expanded={detailsOpen}
                                    aria-controls="timer-task-details-panel"
                                >
                                    {detailsOpen ? "Hide Details" : "Task Details"}
                                </button>
                            )}
                            {!timer && !taskName && <span className="text-[10px] text-neutral-500">Select or create a task</span>}
                        </div>
                        {(error ?? energy?.error) && <div className="text-red-400 text-[10px] font-medium">{error ?? energy?.error}</div>}
                        {timer && (
                            <div className="text-[10px] text-neutral-500">
                                {/* Show elapsed/planned minutes */}
                                {Math.round(elapsedSecs / 60)}m / {Math.round(ringPlannedSecs / 60)}m
                            </div>
                        )}
                    </div>
                    {showResumeCard && <ResumeCard key={`${cardTask.id}:${lastEnter.at}`} taskId={cardTask.id}
                        taskName={cardTask.name} memo={cardMemo} weight={cardWeight} enteredAt={lastEnter.at}
                        onAdd={() => resumeMemo.openMemo(cardTask.id)}
                        onDismiss={() => {
                            if (cardMemo) resumeMemo.dismissNote(cardTask.id);
                            else resumeMemo.dismissEmptyCard(cardTask.id);
                        }} />}
                    <div className="flex flex-col items-center gap-2 text-xs">
                        {energy && <LogEnergyChip />}
                        {isWorkWindowLive(timer ?? null, new Date()) && (
                            <div className="flex flex-wrap justify-center gap-2">
                                <button type="button" className={`${ACTION_BUTTON} border-amber-700 bg-amber-950/40 text-amber-200 hover:bg-amber-900/50`} disabled={!waitingTask} title={!waitingTask ? "This timer task has no linked project-manager task to mark waiting." : undefined} onClick={(event) =>  { event.currentTarget.focus(); openSwitchSheet("waiting"); }}>Waiting</button>
                                <button type="button" className={`${ACTION_BUTTON} border-sky-700 bg-sky-950/40 text-sky-200 hover:bg-sky-900/50`} onClick={(event) =>  { event.currentTarget.focus(); openSwitchSheet("switch"); }}>Switch</button>
                            </div>
                        )}
                        <div className="flex flex-wrap justify-center gap-2">
                            {!timer && (
                                <div className="flex w-full flex-col items-center gap-3">
                                    {energy && (
                                        <EnergyStartRow onExplicitChange={(explicit) => { startEnergyPatch.current = explicit; }} />
                                    )}
                                    <button
                                        className={ACTION_PRIMARY}
                                        onMouseEnter={() => play("hover")}
                                        onClick={() => {
                                            void startFocus();
                                            play("startPomodoro");
                                        }}
                                    >
                                        Start Focus
                                    </button>
                                </div>
                            )}
                            {occupantCompleted && (
                                <button
                                    className={ACTION_PRIMARY}
                                    onMouseEnter={() => play("hover")}
                                    onClick={(event) => {
                                        event.currentTarget.focus();
                                        openSwitchSheet("switch");
                                        play("pressSide");
                                    }}
                                >
                                    Pick next
                                </button>
                            )}
                            {timer && !isPaused && ms > 0 && !occupantCompleted && (
                                <button
                                    className={ACTION_SECONDARY}
                                    onMouseEnter={() => play("hover")}
                                    onClick={() => {
                                        void pauseTimer().catch(() => {});
                                        play("pressSide");
                                    }}
                                >
                                    Pause
                                </button>
                            )}
                            {timer && isPaused && !occupantCompleted && (
                                <button
                                    className={ACTION_SECONDARY}
                                    onMouseEnter={() => play("hover")}
                                    onClick={() => {
                                        void resumeTimer().catch(() => {});
                                        play("pressSide");
                                    }}
                                >
                                    Resume
                                </button>
                            )}
                            {timer && !isPaused && ms === 0 && (
                                <button
                                    className={ACTION_POSITIVE}
                                    onClick={() => { void app.completeTimer(); play("pressSide"); }}
                                >
                                    Retry Transition
                                </button>
                            )}
                            {timer && timer.kind === "Work" && ms > 0 && (
                                <button
                                    className={`${ACTION_BUTTON} border-rose-800 bg-rose-950/30 text-rose-200 hover:bg-rose-900/40`}
                                    onMouseEnter={() => play("hover")}
                                    onClick={() => {
                                        stopWork();
                                        play("pressSide");
                                    }}
                                >
                                    End focus
                                </button>
                            )}
                            {isBreak && timer && ms > 0 && !isPaused && (
                                <button
                                    className={ACTION_POSITIVE}
                                    onMouseEnter={() => play("hover")}
                                    onClick={() => {
                                        skipBreak();
                                        play("pressSide");
                                    }}
                                >
                                    Skip Break
                                </button>
                            )}
                        </div>
                    </div>
                    {activePomodoroSummary && (
                        <div className="w-full text-[11px] text-neutral-400 bg-neutral-900/50 border border-neutral-800 rounded-md px-3 py-2">
                            Focus progress: <span className="text-neutral-200 font-medium">{formatPomodoroCount(activePomodoroSummary.completed)}</span> done ·
                            <span className="text-neutral-200 font-medium"> {formatPomodoroCount(activePomodoroSummary.remaining)}</span> left
                            <span className="text-neutral-600"> (goal {formatPomodoroCount(activePomodoroSummary.target)})</span>
                        </div>
                    )}
                    {panelVisibility.projections && finishProjections && (
                        <ProjectionSwitcher projections={finishProjections} />
                    )}
                    {panelVisibility.today && <TodaySurface onSelectTask={selectTaskFromToday} />}
                    {/* Accessible linear progress */}
                    {/* Removed redundant bottom progress bar */}
                    </>
                    ) : (
                        <div className="w-full select-text text-left">
                            <form
                                aria-label="Quick add task"
                                className="flex flex-col gap-3 rounded-xl border border-neutral-700/70 bg-neutral-900/75 p-4 shadow-lg shadow-black/10"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    void submitQuickAdd();
                                }}
                                onKeyDown={(event) => {
                                    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                                        event.preventDefault();
                                        void submitQuickAdd();
                                    }
                                }}
                            >
                                <label className="flex flex-col gap-1">
                                    <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-neutral-400">Title</span>
                                    <input
                                        ref={quickAddTitleRef}
                                        value={quickAddDraft.title}
                                        onChange={(event) => updateQuickAddDraft({ title: event.target.value })}
                                        placeholder="What needs doing?"
                                        className="rounded-md border border-neutral-700 bg-neutral-800/60 px-2.5 py-2 text-xs text-neutral-100 placeholder:text-neutral-500 focus:outline-none focus:ring-1 focus:ring-emerald-400/60"
                                    />
                                </label>
                                <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-2">
                                    <label className="flex min-w-0 flex-col gap-1">
                                        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-neutral-400">Project</span>
                                        <select
                                            value={quickAddDraft.projectId ?? ""}
                                            onChange={(event) => updateQuickAddDraft({ projectId: event.target.value || null })}
                                            className="min-w-0 rounded-md border border-neutral-700 bg-neutral-800/60 px-2 py-2 text-[11px] text-neutral-100 focus:outline-none focus:ring-1 focus:ring-emerald-400/60"
                                        >
                                            <option value="">No Project</option>
                                            {Object.values(pmState.projects)
                                                .filter((project) => !project.isArchived)
                                                .map((project) => (
                                                    <option key={project.id} value={project.id}>{project.name}</option>
                                                ))}
                                        </select>
                                    </label>
                                    <label className="flex flex-col gap-1">
                                        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-neutral-400">Estimate</span>
                                        <input
                                            type="number"
                                            min={1}
                                            value={quickAddDraft.estimate}
                                            onChange={(event) => updateQuickAddDraft({ estimate: event.target.value })}
                                            className="rounded-md border border-neutral-700 bg-neutral-800/60 px-1 py-2 text-center text-[11px] text-neutral-100 focus:outline-none focus:ring-1 focus:ring-emerald-400/60"
                                        />
                                    </label>
                                </div>
                                <div className="flex flex-col items-start gap-2">
                                    <button
                                        type="button"
                                        aria-expanded={quickAddDraft.notesOpen}
                                        onClick={() => updateQuickAddDraft({ notesOpen: !quickAddDraft.notesOpen })}
                                        className="rounded text-[10px] font-medium text-neutral-400 transition-colors hover:text-neutral-200 focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60"
                                    >
                                        {quickAddDraft.notesOpen ? "Hide notes" : "Add notes"}
                                    </button>
                                    {quickAddDraft.notesOpen && (
                                        <textarea
                                            aria-label="Notes"
                                            value={quickAddDraft.notes}
                                            onChange={(event) => updateQuickAddDraft({ notes: event.target.value })}
                                            rows={3}
                                            placeholder="Notes…"
                                            className="w-full resize-y rounded-md border border-neutral-700 bg-neutral-800/60 px-2.5 py-2 text-xs text-neutral-100 placeholder:text-neutral-500 focus:outline-none focus:ring-1 focus:ring-emerald-400/60"
                                        />
                                    )}
                                </div>
                                {quickAddError && <p role="alert" className="text-[10px] font-medium text-red-400">Could not add task.</p>}
                                <button
                                    type="submit"
                                    disabled={!canSubmitQuickAdd}
                                    className="rounded-md border border-emerald-700 bg-emerald-950/40 px-3 py-2 text-[11px] font-medium text-emerald-200 transition-colors hover:bg-emerald-900/50 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                    {quickAddSaving ? "Adding…" : "Add task"}
                                </button>
                            </form>
                            {quickAddNote && (
                                <div role="status" className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-400/20 bg-emerald-400/5 p-3">
                                    <p className="min-w-0 flex-1 text-[11px] text-neutral-200">
                                        Added "{quickAddNote.title}" to {quickAddNote.projectName}
                                    </p>
                                    <button
                                        type="button"
                                        onClick={() => void startQuickAddTimer()}
                                        disabled={quickAddBlocked || quickAddStarting || !quickAddNote.appTaskId}
                                        title={quickAddBlocked
                                            ? `A break is running. Finish or skip it before starting focus on “${quickAddNote.title}”.`
                                            : undefined}
                                        className="shrink-0 rounded border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1.5 text-[10px] font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                        Start timer
                                    </button>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
            {detailsOpen && (
                <div
                    className="md:hidden fixed inset-0 z-30 bg-black/50"
                    onClick={closeDetails}
                    aria-hidden
                />
            )}
            <aside
                className={
                    "overflow-hidden bg-neutral-950/95 backdrop-blur " +
                    "md:relative md:z-auto md:self-stretch md:translate-x-0 md:transition-[width] md:duration-200 md:ease-out " +
                    (detailsOpen ? "md:w-80 md:border-l md:border-neutral-800 " : "md:w-0 md:pointer-events-none ") +
                    "max-md:fixed max-md:inset-y-0 max-md:right-0 max-md:z-40 max-md:w-[min(20rem,100vw)] max-md:shadow-2xl max-md:transition-transform max-md:duration-200 max-md:ease-out " +
                    (detailsOpen ? "max-md:translate-x-0" : "max-md:translate-x-full max-md:pointer-events-none")
                }
                id="timer-task-details-panel"
                aria-hidden={!detailsOpen}
            >
                {detailsOpen && (
                    <div className="flex flex-col h-full min-h-0">
                        <div className="flex items-center justify-between px-4 py-2.5 border-b border-neutral-800 bg-neutral-900/40">
                            <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Task details</span>
                            <button
                                className="text-[10px] px-2.5 py-1.5 rounded bg-neutral-800 text-neutral-200 hover:bg-neutral-700 transition-colors"
                                onMouseEnter={() => play("hover")}
                                onClick={() => {
                                    closeDetails();
                                    play("pressSide");
                                }}
                                title="Close details"
                            >
                                Close
                            </button>
                        </div>
                        {unassigned && (
                            <div className="px-4 py-2 text-[10px] leading-relaxed bg-amber-500/10 text-amber-200 border-b border-amber-500/30">
                                This task isn't assigned to a project yet. Use the selector below to organize it or keep it standalone.
                            </div>
                        )}
                        <div className="flex-1 min-h-0 overflow-y-auto app-scrollbar">
                            {inspectorTask ? (
                                <TaskInspector key={inspectorTask.id} />
                            ) : (
                                <div className="h-full flex items-center justify-center px-6 text-[11px] text-neutral-500">{emptyDetailsMessage}</div>
                            )}
                        </div>
                    </div>
                )}
            </aside>
        </div>
    );
};
