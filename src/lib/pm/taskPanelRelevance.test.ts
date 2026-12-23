import { describe, expect, it } from "vitest";
import type { PMTask, Project } from "../../state/types";
import { compareRelevanceGroups, compareRelevanceRows } from "./taskPanelRelevance";

const REFERENCE = new Date(2026, 7, 12, 12, 0, 0, 0); // Wednesday noon
const CREATED = "2026-01-01T00:00:00.000Z";

function pmTask(overrides: Partial<PMTask> = {}): PMTask {
    return {
        id: "task",
        title: "Task",
        projectId: "p",
        status: "In Progress",
        priority: "Medium",
        timeSpentMinutes: 0,
        tags: [],
        links: [],
        checklist: [],
        sortOrder: 0,
        isArchived: false,
        createdAt: CREATED,
        updatedAt: CREATED,
        relatedTo: [],
        ...overrides,
    };
}

function project(overrides: Partial<Project> = {}): Project {
    return {
        id: "p",
        name: "Project",
        color: "#6366f1",
        workableStart: "09:00",
        workableEnd: "17:00",
        workableDays: [1, 2, 3, 4, 5],
        isArchived: false,
        sortOrder: 0,
        createdAt: CREATED,
        updatedAt: CREATED,
        ...overrides,
    };
}

function offHoursProject(overrides: Partial<Project> = {}): Project {
    return project({ workableDays: [6], ...overrides });
}

function row(pmTaskValue: PMTask | undefined, index: number) {
    return { pmTask: pmTaskValue, index };
}

function orderRows(rows: Array<ReturnType<typeof row>>): number[] {
    return [...rows].sort(compareRelevanceRows).map((entry) => entry.index);
}

function orderGroups(keys: string[], projects: Record<string, Project>, remaining: Record<string, number> = {}) {
    const remainingWorkByProject = new Map(Object.entries(remaining));
    return [...keys]
        .sort((a, b) => compareRelevanceGroups(
            { key: a },
            { key: b },
            { projects, remainingWorkByProject, reference: REFERENCE },
        ));
}

describe("compareRelevanceRows", () => {
    it("orders all buckets: Waiting, In Progress, Next, Backlog, no pmTask, Blocked, Done", () => {
        const rows = [
            row(pmTask({ id: "done", status: "Done" }), 0),
            row(pmTask({ id: "backlog", status: "Backlog" }), 1),
            row(pmTask({ id: "blocked", status: "Blocked" }), 2),
            row(undefined, 3),
            row(pmTask({ id: "waiting", status: "In Progress", waiting: { type: "agent", since: CREATED } }), 4),
            row(pmTask({ id: "next", status: "Next" }), 5),
            row(pmTask({ id: "in-progress", status: "In Progress" }), 6),
        ];
        const ordered = [...rows].sort(compareRelevanceRows).map((entry) => entry.pmTask?.id ?? "none");
        expect(ordered).toEqual(["waiting", "in-progress", "next", "backlog", "none", "blocked", "done"]);
    });

    it("counts a Task that is both Blocked and Waiting as Blocked", () => {
        const blockedWaiting = pmTask({
            id: "blocked-waiting",
            status: "Blocked",
            waiting: { type: "agent", since: CREATED },
        });
        const rows = [
            row(pmTask({ id: "backlog", status: "Backlog" }), 0),
            row(blockedWaiting, 1),
            row(pmTask({ id: "waiting-backlog", status: "Backlog", waiting: { type: "person", since: CREATED } }), 2),
        ];
        expect(orderRows(rows).map((index) => rows[index].pmTask?.id)).toEqual([
            "waiting-backlog",
            "backlog",
            "blocked-waiting",
        ]);
    });

    it("orders Waiting Tasks among themselves by Status: In Progress, Next, Backlog", () => {
        const rows = [
            row(pmTask({ id: "waiting-backlog", status: "Backlog", waiting: { type: "agent", since: CREATED } }), 0),
            row(pmTask({ id: "waiting-in-progress", status: "In Progress", waiting: { type: "agent", since: CREATED } }), 1),
            row(pmTask({ id: "waiting-next", status: "Next", waiting: { type: "agent", since: CREATED } }), 2),
        ];
        expect(orderRows(rows)).toEqual([1, 2, 0]);
    });

    it("orders remaining ties by Manual order, ignoring priority and due date", () => {
        const rows = [
            row(pmTask({ id: "position-2", sortOrder: 2, priority: "High", dueDate: "2026-01-01" }), 0),
            row(pmTask({ id: "position-0", sortOrder: 0, priority: "Low", dueDate: "2026-12-01" }), 1),
            row(pmTask({ id: "position-1", sortOrder: 1, priority: "Medium", dueDate: "2026-06-01" }), 2),
        ];
        expect(orderRows(rows)).toEqual([1, 2, 0]);
    });

    it("breaks tied position by older createdAt, then lower id", () => {
        const older = pmTask({ id: "z", sortOrder: 0, createdAt: "2026-01-01T00:00:00.000Z" });
        const newer = pmTask({ id: "a", sortOrder: 0, createdAt: "2026-02-01T00:00:00.000Z" });
        expect(orderRows([row(newer, 0), row(older, 1)])).toEqual([1, 0]);

        const sameTimeA = pmTask({ id: "a", sortOrder: 0, createdAt: CREATED });
        const sameTimeB = pmTask({ id: "b", sortOrder: 0, createdAt: CREATED });
        expect([row(sameTimeB, 0), row(sameTimeA, 1)].sort(compareRelevanceRows).map((entry) => entry.pmTask?.id))
            .toEqual(["a", "b"]);
    });

    it("keeps Tasks with no pmTask in stored index order", () => {
        const rows = [row(undefined, 2), row(undefined, 0), row(undefined, 1)];
        expect(orderRows(rows)).toEqual([0, 1, 2]);
    });
});

describe("compareRelevanceGroups", () => {
    it("puts workable Projects above Off hours Projects even with worse priority", () => {
        const projects = {
            "p-workable": project({ id: "p-workable", priority: 5 }),
            "p-off": offHoursProject({ id: "p-off", priority: 0 }),
        };
        expect(orderGroups(["p-off", "p-workable"], projects)).toEqual(["p-workable", "p-off"]);
    });

    it("orders by Project priority with priority 0 first and blank last", () => {
        const projects = {
            "p-3": project({ id: "p-3", priority: 3 }),
            "p-blank": project({ id: "p-blank" }),
            "p-0": project({ id: "p-0", priority: 0 }),
        };
        expect(orderGroups(["p-3", "p-blank", "p-0"], projects)).toEqual(["p-0", "p-3", "p-blank"]);
    });

    it("orders tied priorities by fewer remaining Work periods", () => {
        const projects = {
            "p-8": project({ id: "p-8", priority: 1 }),
            "p-3": project({ id: "p-3", priority: 1 }),
        };
        expect(orderGroups(["p-8", "p-3"], projects, { "p-8": 8, "p-3": 3 })).toEqual(["p-3", "p-8"]);
    });

    it("breaks fully tied Projects by lower Project id", () => {
        const projects = {
            "p-b": project({ id: "p-b", priority: 1 }),
            "p-a": project({ id: "p-a", priority: 1 }),
        };
        expect(orderGroups(["p-b", "p-a"], projects, { "p-b": 2, "p-a": 2 })).toEqual(["p-a", "p-b"]);
    });

    it("orders all Off hours Projects by priority", () => {
        const projects = {
            "p-5": offHoursProject({ id: "p-5", priority: 5 }),
            "p-0": offHoursProject({ id: "p-0", priority: 0 }),
        };
        expect(orderGroups(["p-5", "p-0"], projects)).toEqual(["p-0", "p-5"]);
    });

    it("treats an Archived Project as having no priority", () => {
        const projects = {
            "p-archived": project({ id: "p-archived", priority: 0, isArchived: true }),
            "p-live": project({ id: "p-live", priority: 9 }),
        };
        expect(orderGroups(["p-archived", "p-live"], projects)).toEqual(["p-live", "p-archived"]);
    });

    it("treats a missing Project as having no priority and never Off hours", () => {
        const projects = {
            "p-off": offHoursProject({ id: "p-off", priority: 0 }),
        };
        expect(orderGroups(["p-off", "p-missing"], projects)).toEqual(["p-missing", "p-off"]);
    });
});
