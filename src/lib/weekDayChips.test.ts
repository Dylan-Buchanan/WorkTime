import { describe, expect, it } from "vitest";
import type { PMTask, Task } from "../state/types";
import type { LocalDateKey, Todo, TodoCompletion } from "./todos/types";
import { buildWeekDayChips, type BuildWeekDayChipsInput, type DayChip } from "./weekDayChips";

const NOW = new Date(2026, 11, 9, 10);
const WEEK = "2026-12-07";
const WEEK_KEYS = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"];

function at(day: number, hour = 9, month = 11): string {
    return new Date(2026, month, day, hour).toISOString();
}

function todo(overrides: Partial<Todo> = {}): Todo {
    return {
        id: "todo",
        title: "To-do",
        rule: null,
        dueDate: null,
        estimate: 1,
        currentTaskId: null,
        position: 0,
        isArchived: false,
        createdAt: at(1),
        updatedAt: at(1),
        ...overrides,
    };
}

function pmTask(overrides: Partial<PMTask> = {}): PMTask {
    return {
        id: "pm-task",
        title: "Task",
        projectId: null,
        status: "Backlog",
        priority: "Medium",
        timeSpentMinutes: 0,
        tags: [],
        links: [],
        checklist: [],
        sortOrder: 0,
        isArchived: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        relatedTo: [],
        ...overrides,
    };
}

function backendTask(overrides: Partial<Task> = {}): Task {
    return {
        id: "app-task",
        name: "App task",
        target_pomodoros: 1,
        completed_pomodoros: 0,
        created_at: "2026-01-01T00:00:00.000Z",
        completed_at: null,
        break_skips: 0,
        archived: false,
        ...overrides,
    };
}

function todoCompletion(todoId: string, createdAt: string, id = "completion"): TodoCompletion {
    return { id, todoId, bucket: "bucket", createdAt, updatedAt: createdAt };
}

function build(overrides: Partial<BuildWeekDayChipsInput> = {}): Record<string, DayChip[]> {
    return buildWeekDayChips({
        weekStartKey: WEEK,
        now: NOW,
        todos: [],
        todoCompletions: [],
        pmTasks: [],
        backendTasks: {},
        ...overrides,
    });
}

/** Every chip in the week, for order-independent assertions. */
function chipsOf(result: Record<string, DayChip[]>) {
    return Object.values(result).flat();
}

describe("buildWeekDayChips", () => {
    it("returns exactly seven day keys, empty where nothing falls, and leaves the input untouched", () => {
        const input: BuildWeekDayChipsInput = {
            weekStartKey: WEEK,
            now: NOW,
            todos: [todo({ id: "friday", title: "Write spec", dueDate: "2026-12-11" })],
            todoCompletions: [todoCompletion("friday", at(7, 8), "monday")],
            pmTasks: [pmTask({ id: "done", status: "Done", completedAt: at(7, 9) })],
            backendTasks: {},
        };
        const before = structuredClone(input);
        const result = buildWeekDayChips(input);

        expect(Object.keys(result)).toEqual(WEEK_KEYS);
        expect(result["2026-12-08"]).toEqual([]);
        expect(result["2026-12-11"]).toHaveLength(1);
        expect(input).toEqual(before);
    });

    it("puts a to-do due Friday on Friday only", () => {
        const result = build({ todos: [todo({ id: "friday", title: "Call dentist", dueDate: "2026-12-11" })] });

        expect(chipsOf(result)).toEqual([
            { kind: "due", id: "todo:friday", todoId: "friday", title: "Call dentist",
                dueDate: "2026-12-11", rule: null, estimate: 1 },
        ]);
        expect(result["2026-12-11"]).toHaveLength(1);
        expect(result["2026-12-07"]).toEqual([]);
    });

    it("moves a to-do due Monday to today as overdue with whole local days", () => {
        const result = build({ todos: [todo({ id: "rent", title: "Pay rent", dueDate: "2026-12-07", estimate: 2 })] });

        expect(result["2026-12-07"]).toEqual([]);
        expect(result["2026-12-09"]).toEqual([
            { kind: "overdue", id: "todo:rent", todoId: "rent", title: "Pay rent",
                dueDate: "2026-12-07", rule: null, estimate: 2, days: 2 },
        ]);
    });

    it("counts a to-do due today as due, not overdue", () => {
        const result = build({ todos: [todo({ id: "today", dueDate: "2026-12-09" })] });

        expect(result["2026-12-09"]).toEqual([
            { kind: "due", id: "todo:today", todoId: "today", title: "To-do",
                dueDate: "2026-12-09", rule: null, estimate: 1 },
        ]);
    });

    it("shows undated to-dos aged 7 or more days as aging on today", () => {
        const result = build({
            todos: [
                todo({ id: "old", title: "Sort receipts", createdAt: at(30, 9, 10), estimate: 2 }),
                todo({ id: "young", title: "Fresh", createdAt: at(3) }),
            ],
        });

        expect(chipsOf(result)).toEqual([
            { kind: "aging", id: "todo:old", todoId: "old", title: "Sort receipts",
                rule: null, estimate: 2, days: 9 },
        ]);
    });

    it("shows an aging chip at exactly AGING_TODO_FIRST_DAY whole days", () => {
        const result = build({
            todos: [todo({ id: "boundary", title: "Boundary", createdAt: at(2) })],
        });

        expect(result["2026-12-09"]).toEqual([
            { kind: "aging", id: "todo:boundary", todoId: "boundary", title: "Boundary",
                rule: null, estimate: 1, days: 7 },
        ]);
    });

    it("shows an aging to-do even when it carries a stored dismissal, because dismissals are not an input", () => {
        const dismissed = { ...todo({ id: "dismissed", title: "Dismissed" }), dismissedAt: at(8) } as Todo;

        expect(chipsOf(build({ todos: [dismissed] }))).toEqual([
            { kind: "aging", id: "todo:dismissed", todoId: "dismissed", title: "Dismissed",
                rule: null, estimate: 1, days: 8 },
        ]);
    });

    it("never shows archived to-dos", () => {
        const result = build({
            todos: [
                todo({ id: "archived-due", dueDate: "2026-12-11", isArchived: true }),
                todo({ id: "archived-overdue", dueDate: "2026-12-07", isArchived: true }),
                todo({ id: "archived-aging", createdAt: at(30, 9, 10), isArchived: true }),
            ],
        });

        expect(chipsOf(result)).toEqual([]);
    });

    it("keeps a done-todo chip for an archived to-do completed inside the viewed week", () => {
        const result = build({
            todos: [todo({ id: "archived-done", title: "Archived errand", dueDate: "2026-12-11", isArchived: true })],
            todoCompletions: [todoCompletion("archived-done", at(8, 20), "archived-completion")],
        });

        expect(result["2026-12-08"]).toEqual([
            { kind: "done-todo", id: "completion:archived-completion", todoId: "archived-done",
                title: "Archived errand", completedAt: at(8, 20) },
        ]);
        expect(chipsOf(result)).toHaveLength(1);
    });

    it("shows only a repeating to-do's pending occurrence, not its other weekdays", () => {
        const result = build({
            todos: [todo({ id: "weekly", title: "Water plants", dueDate: "2026-12-11",
                rule: { type: "weekly", weekdays: [1, 3, 5] } })],
        });

        expect(result["2026-12-07"]).toEqual([]);
        expect(result["2026-12-09"]).toEqual([]);
        expect(result["2026-12-11"]).toEqual([
            { kind: "due", id: "todo:weekly", todoId: "weekly", title: "Water plants",
                dueDate: "2026-12-11", rule: { type: "weekly", weekdays: [1, 3, 5] }, estimate: 1 },
        ]);
    });

    it("shows no overdue or aging chips in a future week but keeps that week's due to-dos", () => {
        const result = build({
            weekStartKey: "2026-12-14",
            todos: [
                todo({ id: "overdue", dueDate: "2026-12-07" }),
                todo({ id: "old", createdAt: at(30, 9, 10) }),
                todo({ id: "next-week", title: "Next week", dueDate: "2026-12-16" }),
            ],
        });

        expect(result["2026-12-16"]).toEqual([
            { kind: "due", id: "todo:next-week", todoId: "next-week", title: "Next week",
                dueDate: "2026-12-16", rule: null, estimate: 1 },
        ]);
        expect(chipsOf(result)).toHaveLength(1);
    });

    it("keeps whole-day counts stable across a DST change and returns exactly seven keys", () => {
        const result = buildWeekDayChips({
            weekStartKey: "2024-03-11",
            now: new Date(2024, 2, 13, 10),
            todos: [
                todo({ id: "dst-old", title: "Older", dueDate: "2024-03-09" }),
                todo({ id: "dst-recent", title: "Recent", dueDate: "2024-03-11" }),
            ],
            todoCompletions: [],
            pmTasks: [],
            backendTasks: {},
        });

        expect(Object.keys(result)).toEqual([
            "2024-03-11", "2024-03-12", "2024-03-13", "2024-03-14", "2024-03-15", "2024-03-16", "2024-03-17",
        ]);
        expect(result["2024-03-13"]).toEqual([
            { kind: "overdue", id: "todo:dst-old", todoId: "dst-old", title: "Older",
                dueDate: "2024-03-09", rule: null, estimate: 1, days: 4 },
            { kind: "overdue", id: "todo:dst-recent", todoId: "dst-recent", title: "Recent",
                dueDate: "2024-03-11", rule: null, estimate: 1, days: 2 },
        ]);
    });

    it("uses the backend completion day for a Done Task even when the PM stamp says another day", () => {
        const backend = backendTask({ id: "app-task", completed_at: at(7, 9) });
        const result = build({
            pmTasks: [pmTask({ id: "linked", title: "Ship it", status: "Done", appTaskId: "app-task", completedAt: at(8, 9) })],
            backendTasks: { "app-task": backend },
        });

        expect(result["2026-12-07"]).toEqual([
            { kind: "done-task", id: "task:linked", taskId: "linked", title: "Ship it", completedAt: at(7, 9) },
        ]);
        expect(chipsOf(result)).toHaveLength(1);
    });

    it("keeps an archived Done Task on its completion day", () => {
        const result = build({
            pmTasks: [pmTask({ id: "archived", title: "Old win", status: "Done", isArchived: true, completedAt: at(7, 9) })],
        });

        expect(result["2026-12-07"]).toEqual([
            { kind: "done-task", id: "task:archived", taskId: "archived", title: "Old win", completedAt: at(7, 9) },
        ]);
    });

    it("does not show a Done Task completed after today within the viewed week", () => {
        const result = build({
            pmTasks: [pmTask({ id: "future", status: "Done", completedAt: at(11, 9) })],
        });

        expect(chipsOf(result)).toEqual([]);
    });

    it("puts a checked-off to-do occurrence on the local day of its completion", () => {
        const result = build({
            todos: [todo({ id: "plants", title: "Water plants", dueDate: "2026-12-11" })],
            todoCompletions: [todoCompletion("plants", at(8, 20), "tuesday")],
        });

        expect(result["2026-12-08"]).toEqual([
            { kind: "done-todo", id: "completion:tuesday", todoId: "plants", title: "Water plants", completedAt: at(8, 20) },
        ]);
        expect(result["2026-12-11"]).toHaveLength(1);
    });

    it("does not show a Done To-do completed after today within the viewed week", () => {
        const result = build({
            todos: [todo({ id: "future-done", title: "Future", createdAt: at(8) })],
            todoCompletions: [todoCompletion("future-done", at(11, 9), "future")],
        });

        expect(chipsOf(result)).toEqual([]);
    });

    it("ignores a completion whose to-do is missing", () => {
        const result = build({
            todos: [],
            todoCompletions: [todoCompletion("missing", at(8), "orphan")],
        });

        expect(chipsOf(result)).toEqual([]);
    });

    it("orders today as overdue, aging, due, then Done by completion time", () => {
        const result = build({
            todos: [
                todo({ id: "overdue-young", title: "Pay rent", dueDate: "2026-12-07" }),
                todo({ id: "overdue-old", title: "Older rent", dueDate: "2026-12-04" }),
                todo({ id: "aging-young", title: "Sort receipts", createdAt: at(30, 9, 10) }),
                todo({ id: "aging-old", title: "Sort older receipts", createdAt: at(27, 9, 10) }),
                todo({ id: "due-today", title: "Call dentist", dueDate: "2026-12-09" }),
            ],
            pmTasks: [
                pmTask({ id: "done-8", title: "Task at eight", status: "Done", completedAt: at(9, 8) }),
                pmTask({ id: "done-7", title: "Task at seven", status: "Done", completedAt: at(9, 7) }),
            ],
            todoCompletions: [todoCompletion("due-today", at(9, 9), "done-9")],
        });

        expect(result["2026-12-09"].map((chip) => chip.id)).toEqual([
            "todo:overdue-old", "todo:overdue-young", "todo:aging-old", "todo:aging-young", "todo:due-today",
            "task:done-7", "task:done-8", "completion:done-9",
        ]);
    });

    it("breaks Done ties by title and then id", () => {
        const result = build({
            pmTasks: [
                pmTask({ id: "b", title: "Beta", status: "Done", completedAt: at(9, 8) }),
                pmTask({ id: "a2", title: "Alpha", status: "Done", completedAt: at(9, 8) }),
                pmTask({ id: "a1", title: "Alpha", status: "Done", completedAt: at(9, 8) }),
            ],
        });

        expect(result["2026-12-09"].map((chip) => chip.id)).toEqual(["task:a1", "task:a2", "task:b"]);
    });

    it("skips a to-do with a valid due date but an unparseable creation timestamp", () => {
        const result = build({
            todos: [
                todo({ id: "bad-created-due", title: "Bad created due", dueDate: "2026-12-11", createdAt: "not-a-date" }),
                todo({ id: "bad-created-overdue", title: "Bad created overdue", dueDate: "2026-12-07", createdAt: "not-a-date" }),
            ],
        });

        expect(chipsOf(result)).toEqual([]);
    });

    it("skips unparseable to-do, task and completion timestamps", () => {
        const result = build({
            todos: [
                todo({ id: "bad-due", dueDate: "not-a-date" as LocalDateKey }),
                todo({ id: "bad-created", createdAt: "not-a-date" }),
            ],
            pmTasks: [pmTask({ id: "bad-task", status: "Done", completedAt: "not-a-date" })],
            todoCompletions: [todoCompletion("bad-created", "not-a-date")],
        });

        expect(chipsOf(result)).toEqual([]);
    });

    it("falls back to Untitled titles", () => {
        const result = build({
            todos: [todo({ id: "untitled-due", title: "", dueDate: "2026-12-11" })],
            pmTasks: [pmTask({ id: "untitled-task", title: "", status: "Done", completedAt: at(7, 9) })],
            todoCompletions: [todoCompletion("untitled-due", at(8), "untitled-completion")],
        });

        expect(chipsOf(result).map((chip) => chip.title).sort()).toEqual([
            "Untitled task", "Untitled to-do", "Untitled to-do",
        ]);
    });

    it("is stable for the same input", () => {
        const input: BuildWeekDayChipsInput = {
            weekStartKey: WEEK,
            now: NOW,
            todos: [
                todo({ id: "rent", title: "Pay rent", dueDate: "2026-12-07" }),
                todo({ id: "receipts", title: "Sort receipts", createdAt: at(30, 9, 10) }),
            ],
            todoCompletions: [todoCompletion("rent", at(8), "done")],
            pmTasks: [pmTask({ id: "ship", title: "Ship", status: "Done", completedAt: at(8, 9) })],
            backendTasks: {},
        };

        expect(buildWeekDayChips(input)).toEqual(buildWeekDayChips(input));
    });
});
