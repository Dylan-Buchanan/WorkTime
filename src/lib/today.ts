import type { Habit, HabitCompletion, HabitFrequency, PMTask, PMTaskWaiting, PomodoroLogEntry, Project, Task } from "../state/types";
import type { Todo, TodoCompletion } from "./todos/types";
import { waitingOf } from "./pm/waiting";
import { countWorkWindows } from "./workWindows";
import { getBucketKey, isHabitCompleted } from "./habits";
import { isProjectWorkableOnDate, type ProjectSchedule } from "./projectSchedule";
import {
    EPSILON,
    collectEligibleProjectionTasks,
    getLocalWeekWindow,
    parseDueDateKey,
    toLocalDateKey,
    type ProjectionEligibilityInput,
} from "./timer";

export type TodayTaskBucket = "overdue" | "today" | "thisWeek";

export interface TodayTaskEntry {
    id: string;
    title: string;
    projectId: string | null;
    projectName: string | null;
    projectColor: string | null;
    appTaskId: string | null;
    dueDate: string | null;
    dueKey: string | null;
    bucket: TodayTaskBucket;
    estimatePomos: number;
    workedPomos: number;
    remainingPomodoros: number;
    isActive: boolean;
    waiting: PMTaskWaiting | null;
}

export interface TodayTaskList {
    tasks: TodayTaskEntry[];
    remainingPomodoros: number;
}

export interface BuildTodayTasksInput extends ProjectionEligibilityInput {
    reference: Date;
}

const BUCKET_ORDER: Record<TodayTaskBucket, number> = {
    overdue: 0,
    today: 1,
    thisWeek: 2,
};

/**
 * The Today agenda scope: overdue, due today, and due later this week.
 * Unscheduled and future work are excluded. Project workability gates only
 * overdue and today rows; this-week rows stay visible regardless of schedule.
 */
export function getTodayDueScope(
    dueDate: string | null | undefined,
    project: Partial<ProjectSchedule> | undefined,
    reference: Date,
): TodayTaskBucket | null {
    const dueKey = parseDueDateKey(dueDate);
    if (!dueKey) return null;
    const todayKey = toLocalDateKey(reference);
    const weekEndKey = getLocalWeekWindow(reference).endKey;
    if (dueKey < todayKey) {
        return project === undefined || isProjectWorkableOnDate(project, reference) ? "overdue" : null;
    }
    if (dueKey === todayKey) {
        return project === undefined || isProjectWorkableOnDate(project, reference) ? "today" : null;
    }
    if (dueKey <= weekEndKey) return "thisWeek";
    return null;
}

function toTodayTask(
    entry: ReturnType<typeof collectEligibleProjectionTasks>[number],
    projects: Readonly<Record<string, Project>>,
    bucket: TodayTaskBucket,
): TodayTaskEntry {
    const project = entry.projectId ? projects[entry.projectId] : undefined;

    return {
        id: entry.task.id,
        title: entry.task.title || "Untitled task",
        projectId: entry.projectId,
        projectName: project?.name ?? null,
        projectColor: project?.color ?? null,
        appTaskId: entry.task.appTaskId ?? null,
        dueDate: entry.dueDate,
        dueKey: entry.dueKey,
        bucket,
        estimatePomos: entry.estimatePomos,
        workedPomos: entry.workedPomos,
        remainingPomodoros: entry.remainingPomodoros,
        isActive: entry.isActive,
        waiting: waitingOf(entry.task),
    };
}

/**
 * The tasks the Today agenda lists: overdue, due today, and due later this week.
 */
export function buildTodayTasks(input: BuildTodayTasksInput): TodayTaskList {
    const tasks: TodayTaskEntry[] = [];
    for (const entry of collectEligibleProjectionTasks(input)) {
        const project = entry.projectId ? input.projects[entry.projectId] : undefined;
        const bucket = getTodayDueScope(entry.dueDate, project, input.reference);
        if (bucket !== null) tasks.push(toTodayTask(entry, input.projects, bucket));
    }

    tasks.sort((left, right) => {
        const waitingDelta = Number(right.waiting !== null) - Number(left.waiting !== null);
        if (waitingDelta !== 0) return waitingDelta;
        const bucketDelta = BUCKET_ORDER[left.bucket] - BUCKET_ORDER[right.bucket];
        if (bucketDelta !== 0) return bucketDelta;
        const leftKey = left.dueKey ?? "9999-12-31";
        const rightKey = right.dueKey ?? "9999-12-31";
        if (leftKey !== rightKey) return leftKey < rightKey ? -1 : 1;
        return left.title.localeCompare(right.title) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
    });

    const remainingPomodoros = tasks.reduce((total, task) => total + task.remainingPomodoros, 0);
    return { tasks, remainingPomodoros };
}

export interface TodayDoneEntry {
    kind: "task" | "todo";
    key: string;
    id: string;
    title: string;
    completedAt: string;
    appTaskId: string | null;
}

export interface TodayTodoEntry {
    id: string; title: string;
    dueDate: string | null; dueKey: string | null;
    bucket: TodayTaskBucket;
    estimatePomos: number; workedPomos: number; remainingPomodoros: number;
    currentTaskId: string | null;
    isActive: boolean;
}

export interface BuildTodayTodosInput {
    todos: readonly Todo[];
    backendTasks: Readonly<Record<string, Task>>;
    reference: Date;
    activeWorkTaskId?: string | null;
    activeWorkFraction?: number;
}

/** Lists due occurrences without completing or rolling them. */
export function buildTodayTodos(input: BuildTodayTodosInput): { todos: TodayTodoEntry[]; remainingPomodoros: number } {
    const positions = new Map(input.todos.map((todo) => [todo.id, todo.position]));
    const todos: TodayTodoEntry[] = [];
    for (const todo of input.todos) {
        if (todo.isArchived) continue;
        const bucket = getTodayDueScope(todo.dueDate, undefined, input.reference);
        if (bucket === null) continue;
        const linked = todo.currentTaskId ? input.backendTasks[todo.currentTaskId] : undefined;
        const isActive = Boolean(todo.currentTaskId) && todo.currentTaskId === input.activeWorkTaskId;
        let worked = linked?.completed_pomodoros ?? 0;
        if (isActive) worked = Math.max(worked, (linked?.completed_pomodoros ?? 0) + Math.min(1, Math.max(0, input.activeWorkFraction ?? 0)));
        const remaining = todo.estimate - worked;
        todos.push({
            id: todo.id, title: todo.title || "Untitled to-do",
            dueDate: todo.dueDate, dueKey: parseDueDateKey(todo.dueDate), bucket,
            estimatePomos: todo.estimate, workedPomos: worked,
            remainingPomodoros: remaining > EPSILON ? remaining : 1,
            currentTaskId: todo.currentTaskId, isActive,
        });
    }
    todos.sort((left, right) => BUCKET_ORDER[left.bucket] - BUCKET_ORDER[right.bucket]
        || (left.dueKey ?? "").localeCompare(right.dueKey ?? "")
        || (positions.get(left.id) ?? 0) - (positions.get(right.id) ?? 0)
        || left.title.localeCompare(right.title)
        || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    return { todos, remainingPomodoros: todos.reduce((total, todo) => total + todo.remainingPomodoros, 0) };
}

export interface BuildTodayDoneInput {
    pmTasks: readonly PMTask[];
    backendTasks: Readonly<Record<string, Task>>;
    reference: Date;
    todos?: readonly Todo[];
    todoCompletions?: readonly TodoCompletion[];
}

/**
 * The completion stamp a Task was finished at: its backend `completed_at`
 * when linked and present, otherwise its Project Manager stamp, otherwise null.
 */
export function taskCompletedAt(task: PMTask, backendTasks: Readonly<Record<string, Task>>): string | null {
    const backendCompletedAt = task.appTaskId ? backendTasks[task.appTaskId]?.completed_at : null;
    if (backendCompletedAt) return backendCompletedAt;
    return task.completedAt || null;
}

/** Completed tasks and to-do occurrences on the reference local date, including archived work. */
export function buildTodayDone(input: BuildTodayDoneInput): TodayDoneEntry[] {
    const todayKey = toLocalDateKey(input.reference);
    const seen = new Set<string>();
    const done: TodayDoneEntry[] = [];
    for (const task of input.pmTasks) {
        if (task.status !== "Done" || seen.has(task.id)) continue;
        const completedAt = taskCompletedAt(task, input.backendTasks);
        if (!completedAt) continue;
        const completed = new Date(completedAt);
        if (Number.isNaN(completed.getTime()) || toLocalDateKey(completed) !== todayKey) continue;
        seen.add(task.id);
        done.push({
            kind: "task",
            key: `task:${task.id}`,
            id: task.id,
            title: task.title || "Untitled task",
            completedAt,
            appTaskId: task.appTaskId ?? null,
        });
    }
    const todos = new Map((input.todos ?? []).map((todo) => [todo.id, todo]));
    for (const completion of input.todoCompletions ?? []) {
        const todo = todos.get(completion.todoId);
        const completed = new Date(completion.createdAt);
        if (!todo || Number.isNaN(completed.getTime()) || toLocalDateKey(completed) !== todayKey) continue;
        done.push({ kind: "todo", key: `todo:${completion.id}`, id: todo.id,
            title: todo.title || "Untitled to-do", completedAt: completion.createdAt, appTaskId: null });
    }
    return done.sort((left, right) => Date.parse(right.completedAt) - Date.parse(left.completedAt)
        || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
}

export interface TodayHabitEntry {
    id: string;
    name: string;
    color: string;
    frequency: HabitFrequency;
    /** The current-period bucket the completion state refers to. */
    bucket: string;
    completed: boolean;
}

export interface BuildTodayHabitsInput {
    habits: readonly Habit[];
    completions: readonly Pick<HabitCompletion, "habitId" | "bucket">[];
    reference: Date;
}

/**
 * Habits due in the current period. Weekly and monthly habits use their current
 * week/month bucket and stay in the list so the day is not silently incomplete.
 */
export function buildTodayHabits(input: BuildTodayHabitsInput): TodayHabitEntry[] {
    return input.habits
        .filter((habit) => !habit.isArchived)
        .slice()
        .sort((left, right) => left.position - right.position || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
        .map((habit) => {
            const bucket = getBucketKey(input.reference, habit.frequency);
            return {
                id: habit.id,
                name: habit.name || "Untitled habit",
                color: habit.color,
                frequency: habit.frequency,
                bucket,
                completed: isHabitCompleted(input.completions, habit.id, bucket),
            };
        });
}

export interface TodayPomodoroSession {
    id: string;
    taskId: string;
    taskTitle: string;
    durationMinutes: number;
    finishedAt: string;
}

export interface TodayPomodoroSummary {
    count: number;
    minutes: number;
    sessions: TodayPomodoroSession[];
}

export interface BuildTodayPomodorosInput {
    logs: readonly PomodoroLogEntry[];
    backendTasks?: Readonly<Record<string, Task>>;
    pmTasks?: readonly PMTask[];
    reference: Date;
}

/**
 * Completed focus work whose local `finished_at` date is today. Breaks are
 * excluded, and pomodoros are counted as work windows via the same
 * `countWorkWindows` rule the analytics page uses.
 */
export function buildTodayPomodoros(input: BuildTodayPomodorosInput): TodayPomodoroSummary {
    const todayKey = toLocalDateKey(input.reference);
    const titleByAppTask = new Map<string, string>();
    for (const pmTask of input.pmTasks ?? []) {
        if (!pmTask.appTaskId) continue;
        const title = pmTask.title?.trim();
        if (title && !titleByAppTask.has(pmTask.appTaskId)) titleByAppTask.set(pmTask.appTaskId, title);
    }

    const sessions: TodayPomodoroSession[] = [];
    const dayLogs: PomodoroLogEntry[] = [];
    for (const log of input.logs) {
        if (log.was_break) continue;
        const finished = new Date(log.finished_at);
        if (Number.isNaN(finished.getTime())) continue;
        if (toLocalDateKey(finished) !== todayKey) continue;
        const duration = Number.isFinite(log.duration_minutes) ? Math.max(0, log.duration_minutes) : 0;
        dayLogs.push(log);
        sessions.push({
            id: log.id,
            taskId: log.task_id,
            taskTitle: titleByAppTask.get(log.task_id) ?? input.backendTasks?.[log.task_id]?.name ?? "Unassigned task",
            durationMinutes: duration,
            finishedAt: log.finished_at,
        });
    }

    sessions.sort((left, right) => new Date(right.finishedAt).getTime() - new Date(left.finishedAt).getTime());

    const minutes = sessions.reduce((total, session) => total + session.durationMinutes, 0);
    // Count windows, not rows: logs sharing a work_window_id are one pomodoro; logs without one stand alone.
    return { count: countWorkWindows(dayLogs), minutes, sessions };
}

export interface TodayOverview {
    tasks: TodayTaskEntry[];
    todos: TodayTodoEntry[];
    todosRemainingPomodoros: number;
    done: TodayDoneEntry[];
    remainingPomodoros: number;
    habits: TodayHabitEntry[];
    habitsCompleted: number;
    pomodoros: TodayPomodoroSummary;
}

export interface BuildTodayOverviewInput extends BuildTodayTasksInput {
    todos?: readonly Todo[];
    todoCompletions?: readonly TodoCompletion[];
    habits: readonly Habit[];
    completions: readonly Pick<HabitCompletion, "habitId" | "bucket">[];
    logs: readonly PomodoroLogEntry[];
}

export type TodayNextEntry =
    | { kind: "task"; task: TodayTaskEntry }
    | { kind: "todo"; todo: TodayTodoEntry };

/**
 * The one item Today offers to start now: the first due Task that is not
 * Waiting, else the first due To-do Occurrence, else null.
 */
export function selectNextTask(input: {
    tasks: readonly TodayTaskEntry[];
    todos: readonly TodayTodoEntry[];
}): TodayNextEntry | null {
    const task = input.tasks.find((entry) => entry.waiting === null);
    if (task) return { kind: "task", task };
    const todo = input.todos[0];
    return todo ? { kind: "todo", todo } : null;
}

/** One call that assembles everything the today surface renders. */
export function buildTodayOverview(input: BuildTodayOverviewInput): TodayOverview {
    const taskList = buildTodayTasks(input);
    const todoList = buildTodayTodos({ ...input, todos: input.todos ?? [] });
    const habits = buildTodayHabits(input);
    const pomodoros = buildTodayPomodoros(input);
    return {
        tasks: taskList.tasks,
        todos: todoList.todos,
        todosRemainingPomodoros: todoList.remainingPomodoros,
        done: buildTodayDone(input),
        remainingPomodoros: taskList.remainingPomodoros,
        habits,
        habitsCompleted: habits.filter((habit) => habit.completed).length,
        pomodoros,
    };
}
