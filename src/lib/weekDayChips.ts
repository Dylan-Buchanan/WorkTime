import type { PMTask, Task } from "../state/types";
import type { Todo, TodoCompletion, TodoRule } from "./todos/types";
import { AGING_TODO_FIRST_DAY, todoAgeDays } from "./todos/agingTodos";
import { addLocalDays, localDateFromKey, localDateKey } from "./todos/calendar";
import { parseDueDateKey, toLocalDateKey } from "./timer";
import { taskCompletedAt } from "./today";

export type DayChip =
    | { kind: "due"; id: string; todoId: string; title: string; dueDate: string; rule: TodoRule | null; estimate: number }
    | { kind: "overdue"; id: string; todoId: string; title: string; dueDate: string; rule: TodoRule | null; estimate: number; days: number }
    | { kind: "aging"; id: string; todoId: string; title: string; rule: null; estimate: number; days: number }
    | { kind: "done-task"; id: string; taskId: string; title: string; completedAt: string }
    | { kind: "done-todo"; id: string; todoId: string; title: string; completedAt: string };

export interface BuildWeekDayChipsInput {
    weekStartKey: string;
    now: Date;
    todos: readonly Todo[];
    todoCompletions: readonly TodoCompletion[];
    pmTasks: readonly PMTask[];
    backendTasks: Readonly<Record<string, Task>>;
}

const MS_PER_DAY = 86_400_000;
const DAYS_IN_WEEK = 7;

const CHIP_KIND_RANK: Record<DayChip["kind"], number> = {
    overdue: 0,
    aging: 1,
    due: 2,
    "done-task": 3,
    "done-todo": 3,
};

function weekDayKeys(weekStartKey: string): string[] {
    const keys: string[] = [];
    let cursor = localDateFromKey(weekStartKey);
    for (let index = 0; index < DAYS_IN_WEEK; index += 1) {
        keys.push(localDateKey(cursor));
        if (index < DAYS_IN_WEEK - 1) cursor = addLocalDays(cursor, 1);
    }
    return keys;
}

/** Whole local days between two valid date keys, stable across DST shifts. */
function wholeDaysBetween(fromKey: string, toKey: string): number | null {
    try {
        const from = localDateFromKey(fromKey);
        const to = localDateFromKey(toKey);
        return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
    } catch {
        return null;
    }
}

function compareChips(left: DayChip, right: DayChip): number {
    const kindDelta = CHIP_KIND_RANK[left.kind] - CHIP_KIND_RANK[right.kind];
    if (kindDelta !== 0) return kindDelta;

    if (left.kind === "overdue" && right.kind === "overdue" && left.days !== right.days) {
        return right.days - left.days;
    }
    if (left.kind === "aging" && right.kind === "aging" && left.days !== right.days) {
        return right.days - left.days;
    }
    if (
        (left.kind === "done-task" || left.kind === "done-todo")
        && (right.kind === "done-task" || right.kind === "done-todo")
    ) {
        const completedDelta = Date.parse(left.completedAt) - Date.parse(right.completedAt);
        if (completedDelta !== 0) return completedDelta;
    }

    return left.title.localeCompare(right.title) || left.id.localeCompare(right.id);
}

/**
 * Decides the To-do, overdue, Aging to-do and Done chips for each day of the
 * viewed week. Pure: the caller supplies the reference date and every source
 * of state, and the input is never changed.
 */
export function buildWeekDayChips(input: BuildWeekDayChipsInput): Record<string, DayChip[]> {
    const dayKeys = weekDayKeys(input.weekStartKey);
    const weekKeys = new Set(dayKeys);
    const todayKey = toLocalDateKey(input.now);
    const includesToday = weekKeys.has(todayKey);
    const chipsByDay = new Map<string, DayChip[]>(dayKeys.map((key) => [key, []]));

    const push = (dayKey: string, chip: DayChip): void => {
        chipsByDay.get(dayKey)?.push(chip);
    };

    for (const todo of input.todos) {
        if (todo.isArchived) continue;
        const ageDays = todoAgeDays(todo.createdAt, input.now);
        if (ageDays === null) continue;
        const title = todo.title || "Untitled to-do";

        if (todo.dueDate) {
            const dueKey = parseDueDateKey(todo.dueDate);
            if (!dueKey) continue;
            if (dueKey < todayKey) {
                if (!includesToday) continue;
                const days = wholeDaysBetween(dueKey, todayKey);
                if (days === null || days <= 0) continue;
                push(todayKey, {
                    kind: "overdue", id: `todo:${todo.id}`, todoId: todo.id, title,
                    dueDate: dueKey, rule: todo.rule ?? null, estimate: todo.estimate, days,
                });
                continue;
            }
            if (!weekKeys.has(dueKey)) continue;
            push(dueKey, {
                kind: "due", id: `todo:${todo.id}`, todoId: todo.id, title,
                dueDate: dueKey, rule: todo.rule ?? null, estimate: todo.estimate,
            });
            continue;
        }

        if (!includesToday) continue;
        if (ageDays < AGING_TODO_FIRST_DAY) continue;
        push(todayKey, {
            kind: "aging", id: `todo:${todo.id}`, todoId: todo.id, title,
            rule: null, estimate: todo.estimate, days: ageDays,
        });
    }

    const seenTasks = new Set<string>();
    for (const task of input.pmTasks) {
        if (task.status !== "Done" || seenTasks.has(task.id)) continue;
        const completedAt = taskCompletedAt(task, input.backendTasks);
        if (!completedAt) continue;
        const completed = new Date(completedAt);
        if (Number.isNaN(completed.getTime())) continue;
        seenTasks.add(task.id);

        const dayKey = toLocalDateKey(completed);
        if (!weekKeys.has(dayKey) || dayKey > todayKey) continue;
        push(dayKey, {
            kind: "done-task", id: `task:${task.id}`, taskId: task.id,
            title: task.title || "Untitled task", completedAt,
        });
    }

    // Archived To-dos are intentionally included, because one-off To-dos archive themselves on check-off.
    const todosById = new Map(input.todos.map((todo) => [todo.id, todo]));
    for (const completion of input.todoCompletions) {
        const todo = todosById.get(completion.todoId);
        if (!todo) continue;
        const completed = new Date(completion.createdAt);
        if (Number.isNaN(completed.getTime())) continue;

        const dayKey = toLocalDateKey(completed);
        if (!weekKeys.has(dayKey) || dayKey > todayKey) continue;
        push(dayKey, {
            kind: "done-todo", id: `completion:${completion.id}`, todoId: todo.id,
            title: todo.title || "Untitled to-do", completedAt: completion.createdAt,
        });
    }

    const result: Record<string, DayChip[]> = {};
    for (const key of dayKeys) {
        result[key] = (chipsByDay.get(key) ?? []).sort(compareChips);
    }
    return result;
}
