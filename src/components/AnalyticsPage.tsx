import React, { useMemo, useState, useCallback } from "react";
import { useAppState } from "../state/AppStateContext";
import { usePM } from "../state/ProjectManagerContext";
import {
    BarChart,
    Bar,
    XAxis,
    YAxis,
    Tooltip,
    ResponsiveContainer,
    CartesianGrid,
    Legend,
} from "recharts";
import {
    AnalyticsFilters,
    STREAK_MIN_POMODOROS,
    addDaysToKey,
    applyDeepOnly,
    buildDailyTrend,
    buildHourHeatmap,
    buildProjectPareto,
    computeCapacityForecast,
    computeMetrics,
    filterLogs,
    localNoonFromKey,
    rangeBoundsFromKeys,
    type TaskMeta,
} from "../lib/analytics";
import { toLocalDateKey } from "../lib/timer";
import { isWorkWindowLive, windowStartedAt } from "../lib/engine/core";
import { filterEnergyEntries, type EnergyAnalyticsFilters } from "../lib/energy/analytics";
import { useOptionalEnergy } from "../state/EnergyContext";
import { MultiSelect } from "./MultiSelect";
import { Heatmap } from "./analytics/Heatmap";
import { WellbeingSection } from "./analytics/WellbeingSection";

export { MultiSelect } from "./MultiSelect";
import { useTodos } from "../state/TodoContext";
import { computeTodoCompletionMetrics } from "../lib/todos";

const DEFAULT_SETTINGS = { work_minutes: 25, short_break_minutes: 5, long_break_minutes: 15 };
const DEFAULT_RANGE_DAYS = 56;

function isDateKey(value: string): boolean {
    return localNoonFromKey(value) !== null;
}

export const AnalyticsPage: React.FC = () => {
    const { state: app } = useAppState();
    const { state: pm } = usePM();
    const { state: todoState } = useTodos();
    const energy = useOptionalEnergy();
    // The page re-renders every second (app tick), so "today" follows the clock.
    const todayKey = toLocalDateKey(new Date());
    // `toKey: null` means "through today" and follows the live day.
    const [rangeKeys, setRangeKeys] = useState<{ fromKey: string; toKey: string | null }>(() => ({
        fromKey: addDaysToKey(toLocalDateKey(new Date()), -DEFAULT_RANGE_DAYS),
        toKey: null,
    }));
    const fromKey = rangeKeys.fromKey;
    const toKey = rangeKeys.toKey ?? todayKey;
    const range = useMemo(() => rangeBoundsFromKeys(fromKey, toKey), [fromKey, toKey]);
    const [orderedFromKey, orderedToKey] = fromKey <= toKey ? [fromKey, toKey] : [toKey, fromKey];
    const [includeBreaks, setIncludeBreaks] = useState(false);
    const [workHoursOnly, setWorkHoursOnly] = useState(false);
    const [deepOnly, setDeepOnly] = useState(false);
    const [selectedProjects, setSelectedProjects] = useState<string[]>(
        () => pm.ui.selectedProjectIds
    );
    const [tagFilter, setTagFilter] = useState<string[]>([]);
    const [statusFilter, setStatusFilter] = useState<string[]>([]);

    const projectOptions = useMemo(
        () =>
            Object.values(pm.projects)
                .filter((p) => !p.isArchived)
                .map((p) => ({ value: p.id, label: p.name })),
        [pm.projects]
    );
    // Selecting every project means "all": no project filter, so work on tasks
    // without a project (or on archived projects) is still counted.
    const effectiveProjectIds = useMemo(() => {
        const known = selectedProjects.filter((id) => pm.projects[id]);
        const allSelected = projectOptions.length > 0 && projectOptions.every((o) => known.includes(o.value));
        return allSelected ? [] : known;
    }, [selectedProjects, projectOptions, pm.projects]);

    const filters: AnalyticsFilters = useMemo(
        () => ({
            from: range.from,
            to: range.to,
            projectIds: effectiveProjectIds,
            includeBreaks,
            workHoursOnly,
            deepOnly,
            tags: tagFilter,
            statuses: statusFilter,
        }),
        [range, effectiveProjectIds, includeBreaks, workHoursOnly, deepOnly, tagFilter, statusFilter]
    );

    const projectByAppTask: Record<string, string | null> = useMemo(() => {
        const map: Record<string, string | null> = {};
        Object.values(pm.tasks).forEach((t) => {
            if (t.appTaskId) map[t.appTaskId] = t.projectId;
        });
        return map;
    }, [pm.tasks]);

    const taskMetaByAppTask: Record<string, TaskMeta> = useMemo(() => {
        const map: Record<string, TaskMeta> = {};
        Object.values(pm.tasks).forEach((t) => {
            if (t.appTaskId)
                map[t.appTaskId] = {
                    tags: t.tags,
                    status: t.status,
                    projectId: t.projectId,
                };
        });
        return map;
    }, [pm.tasks]);

    const allLogs = app?.logs;
    const focusLogs = useMemo(
        () => filterLogs(allLogs, filters, projectByAppTask, taskMetaByAppTask),
        [allLogs, filters, projectByAppTask, taskMetaByAppTask]
    );

    // Deep-only keeps focus rows in back-to-back windows; breaks follow "Include breaks".
    const filtered = useMemo(
        () => (deepOnly ? applyDeepOnly(focusLogs) : focusLogs),
        [focusLogs, deepOnly]
    );

    const settings = app?.settings ?? DEFAULT_SETTINGS;
    const timer = app?.timer ?? null;
    const activeWindowId = timer && isWorkWindowLive(timer, new Date()) ? windowStartedAt(timer) : null;

    // Metrics (recomputed when the day rolls over so "today" and the streak stay current)
    const metrics = useMemo(
        () =>
            computeMetrics(filtered, settings, new Date(), {
                allLogs: allLogs ?? [],
                activeWindowId,
                range,
            }),
        [filtered, settings, allLogs, activeWindowId, range, todayKey]
    );

    const todoMetrics = useMemo(() => {
        const completions = Object.values(todoState.completions);
        return computeTodoCompletionMetrics(completions, range.from, range.to, new Date());
    }, [range, todoState.completions, todayKey]);

    // Daily trend: one bar per local day of the range.
    const trendData = useMemo(
        () =>
            buildDailyTrend(
                filtered,
                orderedFromKey,
                orderedToKey,
                Object.values(todoState.completions).map((c) => c.createdAt)
            ),
        [filtered, orderedFromKey, orderedToKey, todoState.completions]
    );

    // Heatmap (weekday vs hour) focused minutes
    const heatmap = useMemo(() => buildHourHeatmap(filtered), [filtered]);

    // Wellbeing: energy entries are session-scoped, so only the date range and
    // the work-hours filter apply. Never joined against pomodoro logs.
    const energyEntries = useMemo(
        () => Object.values(energy?.entries ?? {}),
        [energy?.entries]
    );
    const wellbeingFilters: EnergyAnalyticsFilters = useMemo(
        () => ({ from: range.from, to: range.to, workHoursOnly }),
        [range, workHoursOnly]
    );
    const wellbeingEntries = useMemo(
        () => filterEnergyEntries(energyEntries, wellbeingFilters),
        [energyEntries, wellbeingFilters]
    );
    const averageEnergy = useMemo(() => {
        const values = wellbeingEntries
            .map((e) => e.energy)
            .filter((v): v is number => v !== null);
        if (values.length === 0) return null;
        return values.reduce((a, b) => a + b, 0) / values.length;
    }, [wellbeingEntries]);
    const identityFiltersActive =
        effectiveProjectIds.length > 0 ||
        tagFilter.length > 0 ||
        statusFilter.length > 0 ||
        deepOnly;

    // Project Pareto (unmapped work is its own "No project" row, so totals reconcile)
    const projectNames = useMemo(() => {
        const names: Record<string, string> = {};
        Object.values(pm.projects).forEach((p) => (names[p.id] = p.name));
        return names;
    }, [pm.projects]);
    const pareto = useMemo(
        () => buildProjectPareto(filtered, projectByAppTask, projectNames),
        [filtered, projectByAppTask, projectNames]
    );

    const workableDays = useMemo(
        () =>
            new Set(
                (effectiveProjectIds.length > 0 ? effectiveProjectIds : Object.keys(pm.projects)).flatMap(
                    (id) => pm.projects[id]?.workableDays ?? []
                )
            ),
        [effectiveProjectIds, pm.projects]
    );
    const capacity = useMemo(
        () => computeCapacityForecast(filtered, orderedFromKey, orderedToKey, new Date(), workableDays),
        [filtered, orderedFromKey, orderedToKey, workableDays, todayKey]
    );

    const scrollTo = useCallback((id: string) => {
        document
            .getElementById(id)
            ?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }, []);

    const allTags = useMemo(
        () =>
            Array.from(new Set(Object.values(pm.tasks).flatMap((t) => t.tags))),
        [pm.tasks]
    );
    const allStatuses = useMemo(
        () => Array.from(new Set(Object.values(pm.tasks).map((t) => t.status))),
        [pm.tasks]
    );

    const finishedWindows = metrics.completed + metrics.interrupted;
    const qualityItems = useMemo(() => {
        const colorFor = (
            val: number,
            green: [number, number],
            yellow: [number, number]
        ) => {
            if (val >= green[0] && val <= green[1]) return "text-green-400";
            if (val >= yellow[0] && val <= yellow[1]) return "text-yellow-400";
            return "text-red-400";
        };
        return [
            {
                id: "completion",
                label: "Completion Rate",
                text: `${Math.round(metrics.completionRate * 100)}% (${metrics.completed}/${finishedWindows})`,
                color: colorFor(metrics.completionRate, [0.85, 1.1], [0.7, 0.85]),
            },
            {
                id: "interrupt",
                label: "Interruption Rate",
                text: `${Math.round(metrics.interruptionRate * 100)}% (${metrics.interrupted}/${finishedWindows})`,
                color: colorFor(1 - metrics.interruptionRate, [0.7, 1.1], [0.5, 0.7]),
            },
            {
                id: "break",
                label: "Break Discipline",
                text: `${Math.round(metrics.breakDiscipline * 100)}%`,
                color: colorFor(metrics.breakDiscipline, [0.8, 1.1], [0.6, 0.8]),
            },
        ];
    }, [metrics, finishedWindows]);

    const workMinutes = settings.work_minutes || 25;
    const scopeNote = metrics.rangeIncludesToday ? undefined : "In range";
    return (
        <div className="flex flex-col h-full min-w-0">
            <div className="sticky top-0 z-10 bg-neutral-950/80 backdrop-blur border-b border-neutral-800 p-3 flex flex-wrap gap-x-3 gap-y-2 text-xs">
                <div className="flex flex-col">
                    <label className="text-[10px] opacity-60" htmlFor="analytics-from">From</label>
                    <input
                        id="analytics-from"
                        type="date"
                        value={fromKey}
                        max={toKey}
                        onChange={(e) => {
                            const value = e.target.value;
                            if (!isDateKey(value)) return;
                            setRangeKeys((r) => ({ ...r, fromKey: value }));
                        }}
                        className="bg-neutral-900 rounded px-2 py-1"
                    />
                </div>
                <div className="flex flex-col">
                    <label className="text-[10px] opacity-60" htmlFor="analytics-to">To</label>
                    <input
                        id="analytics-to"
                        type="date"
                        value={toKey}
                        min={fromKey}
                        onChange={(e) => {
                            const value = e.target.value;
                            if (!isDateKey(value)) return;
                            // Picking today keeps the range end following the live day.
                            setRangeKeys((r) => ({ ...r, toKey: value === toLocalDateKey(new Date()) ? null : value }));
                        }}
                        className="bg-neutral-900 rounded px-2 py-1"
                    />
                </div>
                <label className="flex items-center gap-1">
                    <input
                        type="checkbox"
                        checked={includeBreaks}
                        onChange={(e) => setIncludeBreaks(e.target.checked)}
                    />{" "}
                    <span>Include breaks</span>
                </label>
                <label className="flex items-center gap-1">
                    <input
                        type="checkbox"
                        checked={workHoursOnly}
                        onChange={(e) => setWorkHoursOnly(e.target.checked)}
                    />{" "}
                    <span>Work hours</span>
                </label>
                <label className="flex items-center gap-1">
                    <input
                        type="checkbox"
                        checked={deepOnly}
                        onChange={(e) => setDeepOnly(e.target.checked)}
                    />{" "}
                    <span>Deep only</span>
                </label>
                <MultiSelect
                    label="Projects"
                    minWidth="min-w-[120px]"
                    options={projectOptions}
                    value={selectedProjects}
                    onChange={setSelectedProjects}
                />
                <MultiSelect
                    label="Tags"
                    minWidth="min-w-[100px]"
                    options={allTags.map((t) => ({ value: t, label: t }))}
                    value={tagFilter}
                    onChange={setTagFilter}
                />
                <MultiSelect
                    label="Statuses"
                    minWidth="min-w-[100px]"
                    options={allStatuses.map((s) => ({ value: s, label: s }))}
                    value={statusFilter}
                    onChange={setStatusFilter}
                />
            </div>
            <div
                className="p-4 overflow-auto flex-1 space-y-8 text-xs"
                id="analytics-root"
            >
                <section>
                    <h2 className="text-sm font-semibold mb-2">Overview</h2>
                    <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3">
                        <MetricCard
                            title="Pomodoros"
                            onNavigate={() => scrollTo("daily-trend")}
                            primary={`${metrics.periodCount}`}
                            secondary={scopeNote ?? `Today: ${metrics.todayCount}`}
                        />
                        <MetricCard
                            title="Focused Minutes"
                            onNavigate={() => scrollTo("daily-trend")}
                            primary={`${Math.round(metrics.periodMinutes)}`}
                            secondary={scopeNote ?? `Today: ${Math.round(metrics.todayMinutes)}`}
                        />
                        <MetricCard
                            title="Completion Rate"
                            onNavigate={() => scrollTo("quality-panel")}
                            primary={`${Math.round(metrics.completionRate * 100)}%`}
                            secondary={`(${metrics.completed}/${finishedWindows})`}
                        />
                        <MetricCard
                            title="Interruption Rate"
                            onNavigate={() => scrollTo("quality-panel")}
                            primary={`${Math.round(metrics.interruptionRate * 100)}%`}
                            secondary={`(${metrics.interrupted}/${finishedWindows})`}
                        />
                        <MetricCard
                            title="Avg Focus Length"
                            onNavigate={() => scrollTo("daily-trend")}
                            primary={`${metrics.avgFocusLength.toFixed(1)}`}
                            secondary="mins / pomodoro"
                        />
                        <MetricCard
                            title="Streak"
                            onNavigate={() => scrollTo("streaks")}
                            primary={`${metrics.streak}`}
                            secondary={`days · best ${metrics.longestStreak}`}
                        />
                        <MetricCard
                            title="To-dos Completed"
                            onNavigate={() => scrollTo("daily-trend")}
                            primary={`${todoMetrics.inRange}`}
                            secondary={scopeNote ?? `Today: ${todoMetrics.today}`}
                        />
                        <MetricCard
                            title="To-do Streak"
                            onNavigate={() => scrollTo("streaks")}
                            primary={`${todoMetrics.streak}`}
                            secondary="days"
                        />
                        <MetricCard
                            title="Wellbeing"
                            onNavigate={() => scrollTo("wellbeing")}
                            primary={
                                averageEnergy === null
                                    ? "—"
                                    : averageEnergy.toFixed(1)
                            }
                            secondary={`${wellbeingEntries.length} check-ins`}
                        />
                    </div>
                    <p className="mt-2 text-[10px] text-neutral-500" data-testid="analytics-definitions">
                        Totals cover the selected range ({orderedFromKey} to {orderedToKey}); days run from local
                        midnight to midnight. A pomodoro is one work window: switching tasks inside a window does
                        not start a new one, and older sessions logged before windows were tracked count one each.
                        Project, tag and status filters apply to each task slice: a pomodoro split across tasks
                        contributes only its matching minutes. Tasks without a project are left out while a project
                        filter is active.
                    </p>
                </section>
                <section id="daily-trend" className="space-y-2">
                    <h2 className="text-sm font-semibold">Daily Trend</h2>
                    <p className="text-[10px] text-neutral-500" data-testid="trend-total">
                        {Math.round(metrics.periodMinutes)} focus mins across {metrics.periodCount} pomodoros
                        {includeBreaks ? "" : " · break bars appear when Include breaks is on"}
                    </p>
                    <div className="h-56 bg-neutral-900 rounded p-2">
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={trendData}>
                                <CartesianGrid
                                    strokeDasharray="3 3"
                                    stroke="var(--color-neutral-800)"
                                />
                                <XAxis
                                    dataKey="date"
                                    hide={trendData.length > 120}
                                />
                                <YAxis />
                                <Tooltip
                                    contentStyle={{
                                        background: "var(--color-neutral-950)",
                                        color: "var(--color-neutral-200)",
                                        border: "1px solid var(--color-neutral-700)",
                                        fontSize: 12,
                                    }}
                                />
                                <Legend
                                    formatter={(value) => (
                                        <span style={{ color: "var(--color-neutral-300)" }}>{value}</span>
                                    )}
                                />
                                <Bar
                                    dataKey="focusMins"
                                    stackId="a"
                                    fill="#6366F1"
                                    name="Focus"
                                />
                                <Bar
                                    dataKey="breakMins"
                                    stackId="a"
                                    fill="#10B981"
                                    name="Break"
                                />
                                <Bar dataKey="todoCompletions" fill="#F59E0B" name="To-dos" />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </section>
                <section id="heatmap" className="space-y-2">
                    <h2 className="text-sm font-semibold">
                        Hour-of-Day Heatmap
                    </h2>
                    <p className="text-[10px] text-neutral-500">
                        Focus minutes by the local weekday and hour each task slice finished.
                    </p>
                    <Heatmap
                        matrix={heatmap.matrix}
                        max={heatmap.max}
                        cellTitle={(d, h, v) =>
                            `${d} ${h}:00 - ${Math.round(v ?? 0)} mins`
                        }
                        cellLabel={(d, h, v) =>
                            `${d} hour ${h} ${Math.round(v ?? 0)} minutes`
                        }
                    />
                </section>
                <WellbeingSection
                    entries={energyEntries}
                    filters={wellbeingFilters}
                    identityFiltersActive={identityFiltersActive}
                />
                <section id="project-pareto" className="space-y-2">
                    <h2 className="text-sm font-semibold">
                        Project Pareto
                    </h2>
                    <div className="bg-neutral-900 rounded p-3 overflow-auto">
                        <table className="w-full text-[10px]">
                            <thead>
                                <tr className="text-neutral-400">
                                    <th className="text-left p-1">Project</th>
                                    <th className="text-right p-1">Minutes</th>
                                    <th className="text-right p-1">
                                        Cumulative%
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {pareto.rows.map((r) => (
                                    <tr key={r.id}>
                                        <td className="p-1">{r.project}</td>
                                        <td className="p-1 text-right">
                                            {Math.round(r.mins)}
                                        </td>
                                        <td
                                            className={`p-1 text-right ${
                                                r.cumulativePct <= 80
                                                    ? "text-green-400"
                                                    : ""
                                            }`}
                                        >
                                            {r.cumulativePct.toFixed(1)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                            <tfoot>
                                <tr className="text-neutral-400 border-t border-neutral-800">
                                    <td className="p-1">Total</td>
                                    <td className="p-1 text-right" data-testid="pareto-total">
                                        {Math.round(pareto.total)}
                                    </td>
                                    <td className="p-1" />
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                </section>
                <section id="quality-panel" className="space-y-2">
                    <h2 className="text-sm font-semibold">
                        Quality & Planning
                    </h2>
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                        {qualityItems.map((q) => (
                            <div
                                key={q.id}
                                className={`bg-neutral-900 rounded p-3 flex flex-col gap-1 ${q.color}`}
                            >
                                <span className="text-[10px] uppercase tracking-wide opacity-70">
                                    {q.label}
                                </span>
                                <span className="text-lg font-semibold">
                                    {q.text}
                                </span>
                            </div>
                        ))}
                    </div>
                    <p className="text-[10px] text-neutral-500">
                        A pomodoro is completed when all of its logged time reaches 95% of your {workMinutes}-minute
                        work length; one that stopped short is interrupted. Switching tasks or pausing inside a
                        window never counts as an interruption, and completion is judged on the whole window even
                        when filters show only part of it.
                        {metrics.inProgress > 0 ? " The pomodoro still running is in progress and not rated yet." : ""}{" "}
                        Break Discipline is the share of completed pomodoros followed by a taken break within 20% of
                        your short or long break length, checked whether or not Include breaks is on.
                    </p>
                </section>
                <section id="streaks" className="space-y-2">
                    <h2 className="text-sm font-semibold">
                        Streaks & Capacity
                    </h2>
                    <div className="bg-neutral-900 rounded p-3 flex flex-col gap-2">
                        <div className="text-[11px]">
                            Current streak: <strong>{metrics.streak}</strong> days · longest in range:{" "}
                            <strong>{metrics.longestStreak}</strong> days
                        </div>
                        <div className="text-[10px] text-neutral-500">
                            A streak day has at least {STREAK_MIN_POMODOROS} completed pomodoros. The current streak
                            counts back from the end of the range; today only joins it once it qualifies.
                        </div>
                        <div className="text-[11px]">To-do completion streak: <strong>{todoMetrics.streak}</strong> days</div>
                        <div className="text-[11px]" data-testid="capacity-forecast">
                            Forecast focus capacity, next {capacity.horizonDays} days:{" "}
                            <strong>{Math.round(capacity.minutes)} mins</strong> (~
                            {(capacity.minutes / 60).toFixed(1)} hrs)
                        </div>
                        <div className="text-[10px] text-neutral-500">
                            Your average focus minutes for each weekday in this range (every date counts, including
                            days with no focus), summed over the upcoming days your selected projects can be worked.
                        </div>
                    </div>
                </section>
            </div>
        </div>
    );
};

const MetricCard: React.FC<{
    title: string;
    primary: string;
    secondary?: string;
    onNavigate?: () => void;
}> = ({ title, primary, secondary, onNavigate }) => (
    <button
        onClick={onNavigate}
        className="bg-neutral-900 rounded p-3 flex flex-col gap-1 text-left focus:outline-none focus:ring-2 focus:ring-indigo-500"
        tabIndex={0}
        aria-label={`${title} ${primary} ${secondary || ""}`}
    >
        <span className="text-[10px] uppercase opacity-60 tracking-wide">
            {title}
        </span>
        <span className="text-lg font-semibold">{primary}</span>
        {secondary && (
            <span className="text-[10px] opacity-70">{secondary}</span>
        )}
    </button>
);

export default AnalyticsPage;
