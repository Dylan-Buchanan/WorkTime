import React, { useState } from "react";
import { Check, ChevronDown, ChevronRight, Play } from "lucide-react";
import { useAppState } from "../state/AppStateContext";
import { usePM } from "../state/ProjectManagerContext";
import { useHabits } from "../state/HabitContext";
import { useOptionalTodos } from "../state/TodoContext";
import {
    EPSILON,
    formatDurationMinutes,
    formatWorkPeriodCount,
    formatWorkPeriodProgress,
    computeActiveFractionComplete,
} from "../lib/timer";
import {
    buildTodayOverview,
    selectNextTask,
    type TodayTaskEntry,
    type TodayTodoEntry,
} from "../lib/today";
import { workStartOccupation } from "../lib/engine";
import { ensureLinkedTimerTask } from "../lib/pm/taskLink";
import { useSounds } from "../hooks/useSounds";
import { useTaskCompletion } from "../state/TaskCompletionContext";
import { WaitingDot } from "./WaitingIndicator";

const CONTENT_ID = "today-surface-content";

interface TodaySurfaceProps {
    /** Select the task in the project manager and open the task-details panel. */
    onSelectTask: (taskId: string) => void;
}

const GroupHeading: React.FC<{ children: React.ReactNode; count?: string }> = ({ children, count }) => (
    <div className="flex items-center justify-between gap-2">
        <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-neutral-400">{children}</h3>
        {count && <span className="text-[10px] text-neutral-500">{count}</span>}
    </div>
);

const EmptyGroup: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <p className="rounded-lg border border-dashed border-neutral-800 bg-neutral-950/40 px-2.5 py-2 text-[10px] text-neutral-500">{children}</p>
);

const TaskRow: React.FC<{
    task: TodayTaskEntry;
    starting: boolean;
    onSelectTask: (taskId: string) => void;
    onStartFocus: (task: TodayTaskEntry) => void;
    onCompleteTask: (task: TodayTaskEntry) => void;
}> = ({ task, starting, onSelectTask, onStartFocus, onCompleteTask }) => (
    <li className="flex items-start gap-2 rounded-lg border border-neutral-800 bg-neutral-900/60 p-2">
        <button
            type="button"
            aria-pressed={false}
            aria-label={`Complete ${task.title}`}
            onClick={() => void onCompleteTask(task)}
            className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded border border-neutral-600 text-transparent transition-colors hover:border-emerald-400/60 focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60"
        >
            <Check size={12} aria-hidden />
        </button>
        <button
            type="button"
            onClick={() => onSelectTask(task.id)}
            className="min-w-0 flex-1 rounded text-left transition-colors hover:text-neutral-50 focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60"
            aria-label={`Select ${task.title}`}
        >
            <span className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-[11px] font-medium text-neutral-100">{task.title}</span>
                {task.waiting && <WaitingDot waiting={task.waiting} />}
                {task.isActive && <span className="rounded-full bg-indigo-500/15 px-1.5 py-0.5 text-[9px] font-medium text-indigo-300">Running</span>}
                {task.bucket === "overdue" && <span className="rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-amber-300">Overdue</span>}
                {task.bucket === "thisWeek" && <span className="rounded-full bg-sky-500/10 px-1.5 py-0.5 text-[9px] text-sky-300">This week</span>}
            </span>
            <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-neutral-500">
                <span className="inline-flex min-w-0 items-center gap-1">
                    {task.projectColor && <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: task.projectColor }} aria-hidden />}
                    <span className={task.projectName ? "truncate" : "text-amber-300/90"}>{task.projectName ?? "No project"}</span>
                </span>
                <span aria-hidden>·</span>
                <span>{formatWorkPeriodProgress(task.remainingPomodoros, task.estimatePomos)}</span>
            </span>
        </button>
        <button
            type="button"
            onClick={() => onStartFocus(task)}
            disabled={starting}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-400/30 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20 disabled:cursor-wait disabled:opacity-60"
            aria-label={`Start focus on ${task.title}`}
        >
            <Play size={10} aria-hidden />
            {starting ? "Starting…" : "Focus"}
        </button>
    </li>
);

const TodoRow: React.FC<{
    todo: TodayTodoEntry;
    starting: boolean;
    onComplete: (todo: TodayTodoEntry) => Promise<void>;
    onStartFocus: (todo: TodayTodoEntry) => Promise<void>;
}> = ({ todo, starting, onComplete, onStartFocus }) => (
    <li className="flex items-start gap-2 rounded-lg border border-neutral-800 bg-neutral-900/60 p-2">
        <button
            type="button"
            aria-pressed={false}
            aria-label={`Complete ${todo.title}`}
            onClick={() => void onComplete(todo)}
            className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded border border-neutral-600 text-transparent transition-colors hover:border-emerald-400/60 focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60"
        >
            <Check size={12} aria-hidden />
        </button>
        <div className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-[11px] font-medium text-neutral-100">{todo.title}</span>
                {todo.isActive && <span className="rounded-full bg-indigo-500/15 px-1.5 py-0.5 text-[9px] font-medium text-indigo-300">Running</span>}
                {todo.bucket === "overdue" && <span className="rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-amber-300">Overdue</span>}
                {todo.bucket === "thisWeek" && <span className="rounded-full bg-sky-500/10 px-1.5 py-0.5 text-[9px] text-sky-300">This week</span>}
            </span>
            <span className="mt-1 block text-[10px] text-neutral-500">
                {formatWorkPeriodProgress(todo.remainingPomodoros, todo.estimatePomos)}
            </span>
        </div>
        <button
            type="button"
            aria-label={`Start focus on ${todo.title}`}
            onClick={() => void onStartFocus(todo)}
            disabled={starting}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-400/30 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20 disabled:cursor-wait disabled:opacity-60"
        >
            <Play size={10} aria-hidden />
            {starting ? "Starting…" : "Focus"}
        </button>
    </li>
);

export const TodaySurface: React.FC<TodaySurfaceProps> = ({ onSelectTask }) => {
    const { state, startTaskWork, createTask, pendingFinalizeTaskIds } = useAppState();
    const { state: pmState, updateTask } = usePM();
    const { completeTask } = useTaskCompletion();
    const habitContext = useHabits();
    const todoContext = useOptionalTodos();
    const { play } = useSounds();
    const [expanded, setExpanded] = useState(false);
    const [doneOpen, setDoneOpen] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [startingTaskId, setStartingTaskId] = useState<string | null>(null);
    const [startingTodoId, setStartingTodoId] = useState<string | null>(null);

    const timer = state?.timer ?? null;
    const activeFraction = computeActiveFractionComplete(timer, Date.now(), state?.settings?.work_minutes ?? 0);
    const overview = buildTodayOverview({
        pmTasks: Object.values(pmState.tasks),
        backendTasks: state?.tasks ?? {},
        projects: pmState.projects,
        activeWorkTaskId: timer?.kind === "Work" ? timer.task_id : null,
        activeWorkFraction: activeFraction,
        reference: new Date(),
        habits: Object.values(habitContext.state.habits),
        completions: Object.values(habitContext.state.completions),
        logs: state?.logs ?? [],
        todos: Object.values(todoContext?.state.todos ?? {}),
        todoCompletions: Object.values(todoContext?.state.completions ?? {}),
    });

    const toggleExpanded = () => {
        setExpanded((open) => !open);
        setNotice(null);
        play("pressSide");
    };

    const handleToggleHabit = (habit: (typeof overview.habits)[number]) => {
        play("pressSide");
        if (habit.completed) habitContext.uncheckCompletion(habit.id, habit.bucket);
        else habitContext.checkCompletion(habit.id, habit.bucket);
    };

    const handleCompleteTask = async (task: TodayTaskEntry) => {
        updateTask(task.id, { status: "Done" });
        play("completeTask");
        try {
            await completeTask(task.id);
        } catch {
            setNotice(`Couldn't finish “${task.title}” on the timer.`);
        }
    };

    const handleStartFocus = async (task: TodayTaskEntry) => {
        if (workStartOccupation(timer) === "blocked") {
            setNotice(`A break is running. Finish or skip it before starting focus on “${task.title}”.`);
            return;
        }
        setNotice(null);
        setStartingTaskId(task.id);
        try {
            const latestTask = pmState.tasks[task.id];
            if (!latestTask) throw new Error("This task is no longer available.");
            const { appTaskId } = await ensureLinkedTimerTask({
                pmTask: latestTask,
                pmTasks: pmState.tasks,
                tasks: state?.tasks ?? {},
                createTimerTask: (title, target, id) => createTask(title, target, id),
                writeLink: (id) => updateTask(latestTask.id, { appTaskId: id }),
            });
            await startTaskWork(appTaskId);
            play("startPomodoro");
        } catch (error) {
            setNotice(error instanceof Error && error.message ? error.message : "Unable to start focus.");
        } finally {
            setStartingTaskId(null);
        }
    };

    const handleCompleteTodo = async (todo: TodayTodoEntry) => {
        play("completeTask");
        setNotice(null);
        try { await todoContext?.completeTodoFromAgenda(todo.id); }
        catch (error) {
            setNotice(error instanceof Error && error.message ? error.message : "Unable to complete the to-do.");
        }
    };

    const handleStartTodoFocus = async (todo: TodayTodoEntry) => {
        if (workStartOccupation(timer) === "blocked") {
            setNotice(`A break is running. Finish or skip it before starting focus on “${todo.title}”.`);
            return;
        }
        setNotice(null);
        setStartingTodoId(todo.id);
        try {
            await todoContext?.startPomodoro(todo.id);
            play("startPomodoro");
        } catch (error) {
            setNotice(error instanceof Error && error.message ? error.message : "Unable to start focus.");
        } finally { setStartingTodoId(null); }
    };

    const { tasks, todos, done, remainingPomodoros, todosRemainingPomodoros, habits, pomodoros } = overview;
    // Done is newest first; only that occurrence receives a deferred hint.
    const latestTodoDone = new Map<string, string>();
    for (const entry of done) {
        if (entry.kind === "todo" && !latestTodoDone.has(entry.id)) latestTodoDone.set(entry.id, entry.key);
    }
    const isPendingTodo = (id: string, key: string) => {
        const linked = todoContext?.deferredTodoTasks[id];
        return latestTodoDone.get(id) === key && !!linked && pendingFinalizeTaskIds.includes(linked);
    };

    const nextEntry = selectNextTask({ tasks, todos });
    const remainingTotal = remainingPomodoros + todosRemainingPomodoros;
    const todayLabel = new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    const occupation = workStartOccupation(timer);
    const startingNext = nextEntry?.kind === "task"
        ? startingTaskId === nextEntry.task.id
        : nextEntry?.kind === "todo"
            ? startingTodoId === nextEntry.todo.id
            : false;
    const handleStartNext = () => {
        if (!nextEntry) return;
        if (nextEntry.kind === "task") void handleStartFocus(nextEntry.task);
        else void handleStartTodoFocus(nextEntry.todo);
    };

    return (
        <section className="relative w-full overflow-hidden rounded-xl border border-neutral-800 bg-neutral-900 text-left shadow-lg shadow-black/10" aria-label="Today">
            <button
                type="button"
                onClick={toggleExpanded}
                aria-expanded={expanded}
                aria-controls={CONTENT_ID}
                className="flex w-full items-start gap-3 p-4 text-left transition-colors hover:bg-neutral-500/[0.05] focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60"
            >
                <span className="min-w-0 flex-1">
                    <span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-emerald-300">Today</span>
                    <span className="mt-1 block text-[11px] text-neutral-400">{todayLabel}</span>
                </span>
                {remainingTotal > EPSILON && (
                    <span className="shrink-0 pt-0.5 text-[10px] text-neutral-400">{formatWorkPeriodCount(remainingTotal)} left</span>
                )}
                <span className="mt-0.5 shrink-0 text-neutral-500" aria-hidden>
                    {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </span>
            </button>

            {notice && (
                <p role="status" className="mx-4 mb-3 rounded-md bg-amber-400/5 px-2.5 py-1.5 text-[10px] text-amber-300/90 ring-1 ring-inset ring-amber-400/10">
                    {notice}
                </p>
            )}

            <div className="px-4">
                {nextEntry ? (
                    <>
                        <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-neutral-400">Next task</h3>
                        <div className="mt-2">
                            {nextEntry.kind === "task" ? (
                                <button
                                    type="button"
                                    onClick={() => onSelectTask(nextEntry.task.id)}
                                    title="Open task details"
                                    className="block max-w-full truncate rounded text-left text-lg font-semibold text-neutral-50 transition-colors hover:text-emerald-200 focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60"
                                >
                                    {nextEntry.task.title}
                                </button>
                            ) : (
                                <span className="block max-w-full truncate text-lg font-semibold text-neutral-50">{nextEntry.todo.title}</span>
                            )}
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-neutral-400">
                                {nextEntry.kind === "task" ? (
                                    <>
                                        <span
                                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${nextEntry.task.projectColor ? "" : "bg-neutral-600"}`}
                                            style={nextEntry.task.projectColor ? { background: nextEntry.task.projectColor } : undefined}
                                            aria-hidden
                                        />
                                        <span className="min-w-0 truncate">{nextEntry.task.projectName ?? "No project"}</span>
                                    </>
                                ) : (
                                    <>
                                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-neutral-600" aria-hidden />
                                        <span>To-do</span>
                                    </>
                                )}
                                <span aria-hidden>·</span>
                                <span>{formatWorkPeriodCount(nextEntry.kind === "task" ? nextEntry.task.remainingPomodoros : nextEntry.todo.remainingPomodoros)} left</span>
                                {(nextEntry.kind === "task" ? nextEntry.task.bucket : nextEntry.todo.bucket) === "overdue" && (
                                    <span className="rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-amber-300">Overdue</span>
                                )}
                                {(nextEntry.kind === "task" ? nextEntry.task.bucket : nextEntry.todo.bucket) === "thisWeek" && (
                                    <span className="rounded-full bg-sky-500/10 px-1.5 py-0.5 text-[9px] text-sky-300">This week</span>
                                )}
                            </div>
                        </div>
                    </>
                ) : (
                    <p className="pb-4 text-lg font-semibold text-neutral-100">Nothing left for today</p>
                )}
            </div>

            {nextEntry && (
                <div className="px-4 pt-4 pb-4">
                    {occupation === "join" ? (
                        <p className="flex w-full items-center justify-center gap-2 rounded-lg bg-neutral-800 px-4 py-3 text-sm font-semibold text-neutral-400">Focusing</p>
                    ) : occupation === "blocked" ? (
                        <p className="flex w-full items-center justify-center gap-2 rounded-lg bg-neutral-800 px-4 py-3 text-sm font-semibold text-neutral-400">On break</p>
                    ) : (
                        <button
                            type="button"
                            onClick={handleStartNext}
                            disabled={startingNext}
                            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:cursor-wait disabled:opacity-60"
                        >
                            <Play size={16} aria-hidden />
                            {startingNext ? "Starting…" : "Start focus"}
                        </button>
                    )}
                </div>
            )}

            {expanded && (
                <div id={CONTENT_ID} className="app-scrollbar relative max-h-[min(65vh,32rem)] overflow-y-auto border-t border-neutral-800 px-4 pb-3">
                    <div className="mt-3 space-y-2">
                        <GroupHeading count={tasks.length > 0 ? `${formatWorkPeriodCount(remainingPomodoros)} left` : undefined}>Tasks</GroupHeading>
                        {tasks.length === 0 ? (
                            <EmptyGroup>Nothing left for today!</EmptyGroup>
                        ) : (
                            <ul className="space-y-1.5">
                                {tasks.map((task) => (
                                    <TaskRow
                                        key={task.id}
                                        task={task}
                                        starting={startingTaskId === task.id}
                                        onSelectTask={onSelectTask}
                                        onStartFocus={(entry) => void handleStartFocus(entry)}
                                        onCompleteTask={handleCompleteTask}
                                    />
                                ))}
                            </ul>
                        )}
                    </div>

                    <div className="mt-4 space-y-2">
                        <GroupHeading count={todos.length > 0 ? `${formatWorkPeriodCount(todosRemainingPomodoros)} left` : undefined}>To-dos</GroupHeading>
                        {todos.length === 0 ? (
                            <EmptyGroup>No to-dos due.</EmptyGroup>
                        ) : (
                            <ul className="space-y-1.5">
                                {todos.map((todo) => <TodoRow key={todo.id} todo={todo} starting={startingTodoId === todo.id} onComplete={handleCompleteTodo} onStartFocus={handleStartTodoFocus} />)}
                            </ul>
                        )}
                    </div>

                    {done.length > 0 && (
                        <div className="mt-4 space-y-2">
                            <button
                                type="button"
                                aria-expanded={doneOpen}
                                onClick={() => setDoneOpen((open) => !open)}
                                className="flex w-full items-center justify-between gap-2 rounded text-[10px] font-semibold uppercase tracking-[0.14em] text-neutral-400 focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60"
                            >
                                <span>Done today ({done.length})</span>
                                {doneOpen ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
                            </button>
                            {doneOpen && (
                                <ul className="space-y-1.5">
                                    {done.map((entry) => (
                                        <li key={entry.key} className="flex items-center gap-2 rounded-lg border border-neutral-800 bg-neutral-900/60 p-2">
                                            <span aria-hidden className="grid h-5 w-5 shrink-0 place-items-center rounded border border-transparent bg-emerald-500 text-white">
                                                <Check size={12} />
                                            </span>
                                            {entry.kind === "task" ? (
                                                <button
                                                    type="button"
                                                    aria-label={`Select ${entry.title}`}
                                                    onClick={() => onSelectTask(entry.id)}
                                                    className="min-w-0 truncate rounded text-left text-[11px] text-neutral-400 line-through hover:text-neutral-200 focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60"
                                                >{entry.title}</button>
                                            ) : (
                                                <span className="min-w-0 truncate text-[11px] text-neutral-400 line-through">{entry.title}</span>
                                            )}
                                            {(entry.kind === "task" ? entry.appTaskId && pendingFinalizeTaskIds.includes(entry.appTaskId) : isPendingTodo(entry.id, entry.key)) && (
                                                <span className="shrink-0 text-[10px] text-neutral-500">finishing after this pomodoro</span>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )}

                    <div className="mt-4 space-y-2">
                        <GroupHeading count={pomodoros.count > 0 ? `${formatWorkPeriodCount(pomodoros.count)} · ${formatDurationMinutes(pomodoros.minutes)}` : undefined}>Work periods</GroupHeading>
                        {pomodoros.count === 0 ? (
                            <EmptyGroup>No work periods completed today.</EmptyGroup>
                        ) : (
                            <ul className="space-y-1">
                                {pomodoros.sessions.map((session) => (
                                    <li key={session.id} className="flex items-center gap-2 rounded-lg border border-neutral-800 bg-neutral-900/40 px-2.5 py-1.5 text-[10px]">
                                        <span className="tabular-nums text-neutral-400">
                                            {new Date(session.finishedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                                        </span>
                                        <span className="min-w-0 flex-1 truncate text-neutral-300" title={session.taskTitle}>{session.taskTitle}</span>
                                        <span className="shrink-0 text-neutral-500">{formatDurationMinutes(session.durationMinutes)}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-800 px-4 py-3">
                <span className="text-[11px] text-neutral-400">
                    {pomodoros.count === 0
                        ? "No work periods yet today"
                        : `${formatWorkPeriodCount(pomodoros.count)} · ${formatDurationMinutes(pomodoros.minutes)} focused`}
                </span>
                {habits.length > 0 && (
                    <span className="flex flex-wrap items-center justify-end gap-2">
                        <span className="text-[10px] text-neutral-500">Habits</span>
                        {habits.map((habit) => (
                            <button
                                key={habit.id}
                                type="button"
                                aria-pressed={habit.completed}
                                aria-label={`${habit.name} (${habit.frequency})${habit.completed ? ", completed" : ", not completed"}`}
                                title={habit.name}
                                onClick={() => handleToggleHabit(habit)}
                                className={`grid h-6 w-6 place-items-center rounded-full border-2 transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/60 ${habit.completed ? "border-transparent text-white" : "bg-transparent text-transparent"}`}
                                style={habit.completed ? { backgroundColor: habit.color } : { borderColor: habit.color }}
                            >
                                <Check size={12} aria-hidden />
                            </button>
                        ))}
                    </span>
                )}
            </div>
        </section>
    );
};
