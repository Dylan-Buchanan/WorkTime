import { describe, expect, it } from "vitest";
import type { PMTask, Project } from "../state/types";
import {
    MISSING_TASK_PRIORITY_RANK,
    TASK_PRIORITY_RANK,
    bottomPosition,
    compareManualOrder,
    projectRemainingWorkPeriods,
    remainingWorkPeriods,
    sortTasksForWeek,
    taskPriorityRank,
} from "./taskOrder";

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

function project(overrides: Partial<Project> = {}): Project {
    return {
        id: "project-1",
        name: "Project one",
        color: "#10B981",
        workableStart: "09:00",
        workableEnd: "17:00",
        workableDays: [1, 2, 3, 4, 5],
        isArchived: false,
        sortOrder: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        ...overrides,
    };
}

function ids(tasks: readonly PMTask[]): string[] {
    return tasks.map((task) => task.id);
}

describe("shared Task priority rank", () => {
    it("exports High 0, Medium 1, Low 2, and missing 3", () => {
        expect(TASK_PRIORITY_RANK).toEqual({ High: 0, Medium: 1, Low: 2 });
        expect(MISSING_TASK_PRIORITY_RANK).toBe(3);
        expect(taskPriorityRank({ priority: "High" })).toBe(0);
        expect(taskPriorityRank({ priority: "Medium" })).toBe(1);
        expect(taskPriorityRank({ priority: "Low" })).toBe(2);
        expect(taskPriorityRank(undefined)).toBe(3);
        expect(taskPriorityRank({ priority: undefined as any })).toBe(3);
    });
});

describe("remainingWorkPeriods", () => {
    it("is ceil(estimate - worked) with a floor of 1", () => {
        expect(remainingWorkPeriods(pmTask({ estimatePomos: 4, workedPomos: 1.5 }))).toBe(3);
        expect(remainingWorkPeriods(pmTask({ estimatePomos: 2, workedPomos: 0 }))).toBe(2);
        expect(remainingWorkPeriods(pmTask({ estimatePomos: 4, workedPomos: 4 }))).toBe(1);
        expect(remainingWorkPeriods(pmTask({ estimatePomos: 4, workedPomos: 6 }))).toBe(1);
    });

    it("counts a missing, zero, or negative estimate as 1 and rounds partial estimates up", () => {
        expect(remainingWorkPeriods(pmTask({ estimatePomos: undefined }))).toBe(1);
        expect(remainingWorkPeriods(pmTask({ estimatePomos: 0 }))).toBe(1);
        expect(remainingWorkPeriods(pmTask({ estimatePomos: -2 }))).toBe(1);
        expect(remainingWorkPeriods(pmTask({ estimatePomos: 2.2, workedPomos: 0 }))).toBe(3);
    });

    it("counts a negative or non-finite worked amount as 0", () => {
        expect(remainingWorkPeriods(pmTask({ estimatePomos: 2, workedPomos: -3 }))).toBe(2);
        expect(remainingWorkPeriods(pmTask({ estimatePomos: 2, workedPomos: Number.NaN }))).toBe(2);
    });
});

describe("compareManualOrder", () => {
    it("sorts by position, then createdAt, then id", () => {
        const tasks = [
            pmTask({ id: "z-late-position", sortOrder: 2, createdAt: "2026-01-01T00:00:00.000Z" }),
            pmTask({ id: "later", sortOrder: 0, createdAt: "2026-01-03T00:00:00.000Z" }),
            pmTask({ id: "b", sortOrder: 0, createdAt: "2026-01-01T00:00:00.000Z" }),
            pmTask({ id: "a", sortOrder: 0, createdAt: "2026-01-01T00:00:00.000Z" }),
            pmTask({ id: "oldest", sortOrder: 0, createdAt: "2025-12-31T00:00:00.000Z" }),
        ];

        expect(ids([...tasks].sort(compareManualOrder))).toEqual([
            "oldest",
            "a",
            "b",
            "later",
            "z-late-position",
        ]);
    });

    it("gives the same result for shuffled input", () => {
        const tasks = [
            pmTask({ id: "z", sortOrder: 2, createdAt: "2026-01-01T00:00:00.000Z" }),
            pmTask({ id: "b", sortOrder: 0, createdAt: "2026-01-02T00:00:00.000Z" }),
            pmTask({ id: "a", sortOrder: 0, createdAt: "2026-01-01T00:00:00.000Z" }),
            pmTask({ id: "c", sortOrder: 0, createdAt: "2026-01-01T00:00:00.000Z" }),
        ];
        const expected = ["a", "c", "b", "z"];
        const orders = [
            tasks,
            [...tasks].reverse(),
            [tasks[1], tasks[3], tasks[0], tasks[2]],
            [tasks[2], tasks[0], tasks[3], tasks[1]],
        ];

        for (const order of orders) {
            expect(ids([...order].sort(compareManualOrder))).toEqual(expected);
        }
    });

    it("compares ids by code unit rather than locale", () => {
        const sameTime = "2026-01-01T00:00:00.000Z";
        const tasks = [
            pmTask({ id: "a", sortOrder: 0, createdAt: sameTime }),
            pmTask({ id: "B", sortOrder: 0, createdAt: sameTime }),
        ];

        expect(ids([...tasks].sort(compareManualOrder))).toEqual(["B", "a"]);
    });
});

describe("bottomPosition", () => {
    it("returns 0 for an empty Status", () => {
        expect(bottomPosition({}, "Next")).toBe(0);
        expect(bottomPosition({
            backlog: pmTask({ id: "backlog", status: "Backlog", sortOrder: 4 }),
        }, "Next")).toBe(0);
    });

    it("returns the highest position plus 1 when positions have gaps", () => {
        const tasks = {
            zero: pmTask({ id: "zero", status: "Next", sortOrder: 0 }),
            seven: pmTask({ id: "seven", status: "Next", sortOrder: 7 }),
            other: pmTask({ id: "other", status: "Backlog", sortOrder: 20 }),
        };

        expect(bottomPosition(tasks, "Next")).toBe(8);
    });

    it("counts Archived Tasks", () => {
        const tasks = {
            active: pmTask({ id: "active", status: "Next", sortOrder: 2 }),
            archived: pmTask({ id: "archived", status: "Next", sortOrder: 9, isArchived: true }),
        };

        expect(bottomPosition(tasks, "Next")).toBe(10);
    });

    it("ignores exceptId", () => {
        const tasks = {
            active: pmTask({ id: "active", status: "Next", sortOrder: 2 }),
            excluded: pmTask({ id: "excluded", status: "Next", sortOrder: 7 }),
        };

        expect(bottomPosition(tasks, "Next", "excluded")).toBe(3);
        expect(bottomPosition({
            excluded: tasks.excluded,
        }, "Next", "excluded")).toBe(0);
    });
});

describe("sortTasksForWeek", () => {
    it("orders by Status: In Progress, Next, Backlog, Blocked, Done", () => {
        const tasks = [
            pmTask({ id: "done", status: "Done" }),
            pmTask({ id: "blocked", status: "Blocked" }),
            pmTask({ id: "backlog", status: "Backlog" }),
            pmTask({ id: "next", status: "Next" }),
            pmTask({ id: "in-progress", status: "In Progress" }),
        ];

        expect(ids(sortTasksForWeek(tasks, {}))).toEqual([
            "in-progress",
            "next",
            "backlog",
            "blocked",
            "done",
        ]);
    });

    it("lets Project priority beat Status", () => {
        const projects = {
            prioritised: project({ id: "prioritised", priority: 0 }),
        };
        const tasks = [
            pmTask({ id: "no-project-in-progress", projectId: null, status: "In Progress" }),
            pmTask({ id: "prioritised-backlog", projectId: "prioritised", status: "Backlog" }),
        ];

        expect(ids(sortTasksForWeek(tasks, projects))).toEqual([
            "prioritised-backlog",
            "no-project-in-progress",
        ]);
    });

    it("lets Status beat Task priority", () => {
        const tasks = [
            pmTask({ id: "backlog-high", status: "Backlog", priority: "High" }),
            pmTask({ id: "next-low", status: "Next", priority: "Low" }),
        ];

        expect(ids(sortTasksForWeek(tasks, {}))).toEqual(["next-low", "backlog-high"]);
    });

    it("lets Project priority beat Task priority", () => {
        const projects = {
            low: project({ id: "low", priority: 5 }),
            high: project({ id: "high", priority: 1 }),
        };
        const tasks = [
            pmTask({ id: "low-project-high-task", projectId: "low", priority: "High", status: "Next" }),
            pmTask({ id: "high-project-low-task", projectId: "high", priority: "Low", status: "Next" }),
        ];

        expect(ids(sortTasksForWeek(tasks, projects))).toEqual([
            "high-project-low-task",
            "low-project-high-task",
        ]);
    });

    it("orders Task priority High, Medium, Low", () => {
        const tasks = [
            pmTask({ id: "low", priority: "Low" }),
            pmTask({ id: "high", priority: "High" }),
            pmTask({ id: "medium", priority: "Medium" }),
        ];

        expect(ids(sortTasksForWeek(tasks, {}))).toEqual(["high", "medium", "low"]);
    });

    it("puts no-priority, no-Project, missing-Project, and archived-Project Tasks last", () => {
        const projects = {
            prioritised: project({ id: "prioritised", priority: 0 }),
            unprioritised: project({ id: "unprioritised" }),
            archived: project({ id: "archived", priority: 0, isArchived: true }),
        };
        const tasks = [
            pmTask({ id: "no-project", projectId: null }),
            pmTask({ id: "archived-project", projectId: "archived" }),
            pmTask({ id: "missing-project", projectId: "ghost" }),
            pmTask({ id: "unprioritised-project", projectId: "unprioritised" }),
            pmTask({ id: "prioritised-project", projectId: "prioritised" }),
        ];

        const sorted = sortTasksForWeek(tasks, projects);
        expect(sorted[0].id).toBe("prioritised-project");
        expect(sorted.slice(1).map((task) => task.id).sort()).toEqual([
            "archived-project",
            "missing-project",
            "no-project",
            "unprioritised-project",
        ]);
    });

    it("sums remaining Work periods per Project, ignoring Blocked, Waiting, Done, and Archived Tasks", () => {
        const waitingSince = "2026-01-02T00:00:00.000Z";
        const tasks = [
            pmTask({ id: "a-main", projectId: "a", status: "Next", estimatePomos: 2, sortOrder: 5 }),
            pmTask({ id: "a-blocked", projectId: "a", status: "Blocked", estimatePomos: 10 }),
            pmTask({
                id: "a-waiting",
                projectId: "a",
                status: "Backlog",
                estimatePomos: 5,
                waiting: { type: "person", since: waitingSince },
            }),
            pmTask({ id: "a-done", projectId: "a", status: "Done", estimatePomos: 7 }),
            pmTask({ id: "a-archived", projectId: "a", status: "Backlog", estimatePomos: 9, isArchived: true }),
            pmTask({ id: "b-backlog", projectId: "b", status: "Backlog", estimatePomos: 2 }),
        ];

        // Project A has 2 remaining Work periods; Project B has 2.
        expect(projectRemainingWorkPeriods(tasks).get("a")).toBe(2);
        expect(projectRemainingWorkPeriods(tasks).get("b")).toBe(2);
    });

    it("orders fewer remaining Work periods in the Project before Status", () => {
        const projects = {
            a: project({ id: "a", priority: 2 }),
            b: project({ id: "b", priority: 2 }),
        };
        const tasks = [
            pmTask({ id: "a-backlog", projectId: "a", status: "Backlog", estimatePomos: 1 }),
            pmTask({ id: "b-in-progress", projectId: "b", status: "In Progress", estimatePomos: 3 }),
        ];

        expect(ids(sortTasksForWeek(tasks, projects))).toEqual(["a-backlog", "b-in-progress"]);
    });

    it("falls through to Task priority when Project priority and remaining work are equal", () => {
        const projects = {
            a: project({ id: "a", priority: 3 }),
            b: project({ id: "b", priority: 3 }),
        };
        const tasks = [
            pmTask({ id: "a-low", projectId: "a", status: "Next", priority: "Low", estimatePomos: 2 }),
            pmTask({ id: "b-high", projectId: "b", status: "Next", priority: "High", estimatePomos: 2 }),
        ];

        expect(ids(sortTasksForWeek(tasks, projects))).toEqual(["b-high", "a-low"]);
    });

    it("orders due date earliest first, with no date last", () => {
        const tasks = [
            pmTask({ id: "late", dueDate: "2026-08-20" }),
            pmTask({ id: "no-date", title: "Alpha no due" }),
            pmTask({ id: "early", dueDate: "2026-08-10" }),
            pmTask({ id: "bad-date", title: "Beta bad due", dueDate: "not-a-date" }),
        ];

        expect(ids(sortTasksForWeek(tasks, {}))).toEqual(["early", "late", "no-date", "bad-date"]);
    });

    it("ignores the Task's remaining Work periods", () => {
        const tasks = [
            pmTask({ id: "four", estimatePomos: 4, sortOrder: 0 }),
            pmTask({ id: "one", estimatePomos: 1, sortOrder: 1 }),
        ];

        expect(ids(sortTasksForWeek(tasks, {}))).toEqual(["four", "one"]);
    });

    it("falls back to sortOrder, then case-insensitive title, then id", () => {
        const tasks = [
            pmTask({ id: "z", title: "beta", sortOrder: 2 }),
            pmTask({ id: "b", title: "alpha", sortOrder: 2 }),
            pmTask({ id: "a", title: "alpha", sortOrder: 2 }),
            pmTask({ id: "c", title: "Alpha", sortOrder: 2 }),
            pmTask({ id: "f", title: "zzz", sortOrder: 1 }),
        ];

        expect(ids(sortTasksForWeek(tasks, {}))).toEqual(["f", "a", "b", "c", "z"]);
    });

    it("returns a new array without mutating the input", () => {
        const tasks = [
            pmTask({ id: "backlog", status: "Backlog" }),
            pmTask({ id: "in-progress", status: "In Progress" }),
        ];
        const before = [...tasks];

        const sorted = sortTasksForWeek(tasks, {});

        expect(sorted).not.toBe(tasks);
        expect(tasks).toEqual(before);
        expect(ids(sorted)).toEqual(["in-progress", "backlog"]);
    });
});
