import { describe, expect, it } from "vitest";
import type { PMTask, Project, Task } from "../state/types";
import { PRIORITY_RANK, WHATS_NEXT_EXCLUSION_PRECEDENCE, classifyWhatsNextAvailability, isWhatsNextCandidate, rankWhatsNext } from "./whatsNext";

// Wednesday 12 August 2026; the local week ends on Sunday 16 August.
const REFERENCE = new Date(2026, 7, 12, 9, 30);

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

function rank(overrides: {
    pmTasks: readonly PMTask[];
    backendTasks?: Readonly<Record<string, Task>>;
    projects?: Readonly<Record<string, Project>>;
    currentOccupantId?: string | null;
    reference?: Date;
}) {
    return rankWhatsNext({
        pmTasks: overrides.pmTasks,
        backendTasks: overrides.backendTasks ?? {},
        projects: overrides.projects ?? {},
        currentOccupantId: overrides.currentOccupantId ?? null,
        reference: overrides.reference ?? REFERENCE,
    });
}

describe("PRIORITY_RANK", () => {
    it("matches the task panel ordering", () => {
        expect(PRIORITY_RANK).toEqual({ High: 0, Medium: 1, Low: 2 });
    });
});

describe("one-per-tier promotion", () => {
    it("promotes a high-priority long task and a small low-priority task once each", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "long", title: "Long high task", priority: "High", estimatePomos: 8 }),
                pmTask({ id: "small", title: "Small low task", priority: "Low", estimatePomos: 1, dueDate: "2026-08-12" }),
            ],
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["small", "top-pick"],
            ["long", "quick-win"],
        ]);
        expect(result.continuation).toEqual([]);
    });

    it("never lets one candidate fill two slots", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "only-high", priority: "High", estimatePomos: 1, dueDate: "2026-08-12" }),
                pmTask({ id: "filler", priority: "Low", estimatePomos: 9 }),
            ],
        });

        expect(result.top.map((entry) => entry.task.id)).toEqual(["only-high", "filler"]);
        const allIds = [...result.top, ...result.continuation].map((entry) => entry.task.id);
        expect(new Set(allIds).size).toBe(allIds.length);
        expect(result.top.filter((entry) => entry.task.id === "only-high")).toHaveLength(1);
    });
});

describe("base comparator tiebreaks", () => {
    it("ranks priority first", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "medium", title: "A task", priority: "Medium", estimatePomos: 2 }),
                pmTask({ id: "high", title: "B task", priority: "High", estimatePomos: 2 }),
            ],
        });

        expect(result.top[0].task.id).toBe("high");
    });

    it("ranks due dates ascending with nulls last", () => {
        const nullsLast = rank({
            pmTasks: [
                pmTask({ id: "undated", estimatePomos: 2 }),
                pmTask({ id: "dated", estimatePomos: 2, dueDate: "2026-08-20" }),
            ],
        });
        expect(nullsLast.top[0].task.id).toBe("dated");

        const ascending = rank({
            pmTasks: [
                pmTask({ id: "later", estimatePomos: 2, dueDate: "2026-08-14" }),
                pmTask({ id: "earlier", estimatePomos: 2, dueDate: "2026-08-10" }),
            ],
        });
        expect(ascending.top[0].task.id).toBe("earlier");
    });

    it("ranks smaller remaining pomodoros before larger ones", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "large", estimatePomos: 3 }),
                pmTask({ id: "small", estimatePomos: 1 }),
            ],
        });

        expect(result.top[0].task.id).toBe("small");
    });

    it("ignores sortOrder and ranks title for no-Project Tasks", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "late-sort", title: "A task", estimatePomos: 2, sortOrder: 5 }),
                pmTask({ id: "early-sort", title: "Z task", estimatePomos: 2, sortOrder: 2 }),
            ],
        });

        expect(result.top[0].task.id).toBe("late-sort");
    });

    it("ranks title with a stable locale comparison", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "beta", title: "Beta", estimatePomos: 2 }),
                pmTask({ id: "alpha", title: "Alpha", estimatePomos: 2 }),
            ],
        });

        expect(result.top[0].task.id).toBe("alpha");
    });

    it("uses the id as the final tiebreak", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "b-task", title: "Same", estimatePomos: 2 }),
                pmTask({ id: "a-task", title: "Same", estimatePomos: 2 }),
            ],
        });

        expect(result.top[0].task.id).toBe("a-task");
    });

    it("breaks quick-win ties with the base comparator", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "top", title: "Top", priority: "High", estimatePomos: 10 }),
                pmTask({ id: "medium-tie", title: "Medium tie", priority: "Medium", estimatePomos: 2 }),
                pmTask({ id: "low-tie", title: "Low tie", priority: "Low", estimatePomos: 2 }),
            ],
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["top", "top-pick"],
            ["medium-tie", "quick-win"],
        ]);
    });

    it("breaks next-up ties with the sorted order", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "top", title: "Top", priority: "High", estimatePomos: 2 }),
                pmTask({ id: "quick", title: "Quick", priority: "Low", estimatePomos: 1 }),
                pmTask({ id: "due-medium", title: "Due medium", priority: "Medium", estimatePomos: 3, dueDate: "2026-08-12" }),
                pmTask({ id: "high-undated", title: "High undated", priority: "High", estimatePomos: 4 }),
            ],
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["due-medium", "top-pick"],
            ["quick", "quick-win"],
            ["top", "next-up"],
        ]);
    });
});

describe("next-up due-soon scope (D4)", () => {
    function pool(dueDate?: string): readonly PMTask[] {
        return [
            pmTask({ id: "high-top", title: "High top", priority: "High", estimatePomos: 2, dueDate: "2026-08-12" }),
            pmTask({ id: "quick", title: "Quick", priority: "Low", estimatePomos: 1, dueDate: "2026-08-13" }),
            pmTask({ id: "candidate", title: "Candidate", priority: "Medium", estimatePomos: 4, dueDate }),
        ];
    }

    it("promotes a task due later this week", () => {
        const result = rank({ pmTasks: pool("2026-08-14") });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["high-top", "top-pick"],
            ["quick", "quick-win"],
            ["candidate", "next-up"],
        ]);
    });

    it("does not promote a medium-priority task due next week", () => {
        const result = rank({ pmTasks: pool("2026-08-19") });

        expect(result.top.map((entry) => entry.task.id)).toEqual(["high-top", "quick"]);
        expect(result.continuation.map((entry) => entry.task.id)).toEqual(["candidate"]);
    });

    it("promotes a high-priority undated task", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "high-top", title: "High top", priority: "High", estimatePomos: 2 }),
                pmTask({ id: "quick", title: "Quick", priority: "Low", estimatePomos: 1 }),
                pmTask({ id: "candidate", title: "Candidate", priority: "High", estimatePomos: 4 }),
            ],
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["high-top", "top-pick"],
            ["quick", "quick-win"],
            ["candidate", "next-up"],
        ]);
    });
});

describe("board order and workable-now ranking", () => {
    const mainProject = project({ id: "main", priority: 0 });
    const MAIN = { main: mainProject };

    it("lets Manual order beat remaining work within a Project and Status", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "position-zero", projectId: "main", sortOrder: 0, estimatePomos: 3 }),
                pmTask({ id: "position-one", projectId: "main", sortOrder: 1, estimatePomos: 1 }),
            ],
            projects: MAIN,
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["position-zero", "top-pick"],
            ["position-one", "quick-win"],
        ]);
    });

    it("lets Manual order beat deadline and Task priority", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "position-zero", projectId: "main", sortOrder: 0, priority: "Low", estimatePomos: 2 }),
                pmTask({ id: "position-one", projectId: "main", sortOrder: 1, priority: "High", estimatePomos: 1, dueDate: "2026-08-12" }),
            ],
            projects: MAIN,
        });

        expect(result.top[0].task.id).toBe("position-zero");
    });

    it("breaks a tied Manual order position by the older Task", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "newer", projectId: "main", sortOrder: 0, createdAt: "2026-01-02T00:00:00.000Z", estimatePomos: 1 }),
                pmTask({ id: "older", projectId: "main", sortOrder: 0, createdAt: "2026-01-01T00:00:00.000Z", estimatePomos: 1 }),
            ],
            projects: MAIN,
        });

        expect(result.top[0].task.id).toBe("older");
    });

    it("lets Status beat length within a Project", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "backlog-short", projectId: "main", status: "Backlog", estimatePomos: 1 }),
                pmTask({ id: "next-long", projectId: "main", status: "Next", estimatePomos: 5 }),
            ],
            projects: MAIN,
        });

        expect(result.top[0].task.id).toBe("next-long");
    });

    it("ranks In Progress before Next within a Project", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "next", projectId: "main", status: "Next", estimatePomos: 1 }),
                pmTask({ id: "progress", projectId: "main", status: "In Progress", estimatePomos: 5 }),
            ],
            projects: MAIN,
        });

        expect(result.top[0].task.id).toBe("progress");
    });

    it("lets Project priority beat Status", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "priority-zero-backlog", projectId: "zero", status: "Backlog", estimatePomos: 1 }),
                pmTask({ id: "priority-five-progress", projectId: "five", status: "In Progress", estimatePomos: 5 }),
            ],
            projects: {
                zero: project({ id: "zero", priority: 0 }),
                five: project({ id: "five", priority: 5 }),
            },
        });

        expect(result.top[0].task.id).toBe("priority-zero-backlog");
    });

    it("orders Project priorities zero, then three, then blank", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "blank", projectId: "blank", estimatePomos: 1 }),
                pmTask({ id: "three", projectId: "three", estimatePomos: 1 }),
                pmTask({ id: "zero", projectId: "zero", estimatePomos: 1 }),
            ],
            projects: {
                blank: project({ id: "blank" }),
                three: project({ id: "three", priority: 3 }),
                zero: project({ id: "zero", priority: 0 }),
            },
        });

        expect(result.top.map((entry) => entry.task.id)).toEqual(["zero", "three"]);
        expect(result.continuation.map((entry) => entry.task.id)).toEqual(["blank"]);
    });

    it("breaks equal Project priority by fewer total remaining Work periods", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "eight-left", projectId: "heavy", estimatePomos: 8 }),
                pmTask({ id: "three-left", projectId: "light", estimatePomos: 3 }),
            ],
            projects: {
                heavy: project({ id: "heavy", priority: 1 }),
                light: project({ id: "light", priority: 1 }),
            },
        });

        expect(result.top[0].task.id).toBe("three-left");
    });

    it("breaks a complete Project tie by lower Project id", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "task-b", projectId: "b", estimatePomos: 2 }),
                pmTask({ id: "task-a", projectId: "a", estimatePomos: 2 }),
            ],
            projects: {
                a: project({ id: "a", priority: 1 }),
                b: project({ id: "b", priority: 1 }),
            },
        });

        expect(result.top[0].task.id).toBe("task-a");
    });

    it("totals remaining Work periods over every Task in the Project", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "a-estimated", projectId: "a", estimatePomos: 1 }),
                pmTask({ id: "a-occupant", projectId: "a", estimatePomos: 1 }),
                pmTask({ id: "b-estimated", projectId: "b", estimatePomos: 1 }),
            ],
            projects: {
                a: project({ id: "a", priority: 1 }),
                b: project({ id: "b", priority: 1 }),
            },
            currentOccupantId: "a-occupant",
        });

        expect(result.top[0].task.id).toBe("b-estimated");
    });

    it("counts an Archived Project as having no priority", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "archived-priority-zero", projectId: "archived", estimatePomos: 1 }),
                pmTask({ id: "live-priority-five", projectId: "five", estimatePomos: 1 }),
            ],
            projects: {
                archived: project({ id: "archived", priority: 0, isArchived: true }),
                five: project({ id: "five", priority: 5 }),
            },
        });

        expect(result.top[0].task.id).toBe("live-priority-five");
    });

    it("puts no Project after a Project without priority", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "no-project", projectId: null, priority: "High", dueDate: "2026-08-12", estimatePomos: 2 }),
                pmTask({ id: "blank-project", projectId: "blank", status: "Backlog", estimatePomos: 2 }),
            ],
            projects: { blank: project({ id: "blank" }) },
        });

        expect(result.top[0].task.id).toBe("blank-project");
    });

    it("orders no-Project Tasks by Status, due date, priority, remaining, title, and id, ignoring sortOrder", () => {
        const first = (pmTasks: readonly PMTask[]) => rank({ pmTasks }).top[0]?.task.id;

        expect(first([
            pmTask({ id: "backlog", status: "Backlog", estimatePomos: 1 }),
            pmTask({ id: "next", status: "Next", estimatePomos: 1 }),
        ])).toBe("next");
        expect(first([
            pmTask({ id: "in-progress", status: "In Progress", estimatePomos: 1 }),
            pmTask({ id: "next", status: "Next", estimatePomos: 1 }),
        ])).toBe("in-progress");
        expect(first([
            pmTask({ id: "undated", estimatePomos: 1 }),
            pmTask({ id: "dated", dueDate: "2026-08-12", estimatePomos: 1 }),
        ])).toBe("dated");
        expect(first([
            pmTask({ id: "later", dueDate: "2026-08-14", estimatePomos: 1 }),
            pmTask({ id: "earlier", dueDate: "2026-08-12", estimatePomos: 1 }),
        ])).toBe("earlier");
        expect(first([
            pmTask({ id: "low", priority: "Low", estimatePomos: 1 }),
            pmTask({ id: "high", priority: "High", estimatePomos: 1 }),
        ])).toBe("high");
        expect(first([
            pmTask({ id: "large", estimatePomos: 3 }),
            pmTask({ id: "small", estimatePomos: 1 }),
        ])).toBe("small");
        expect(first([
            pmTask({ id: "beta", title: "Beta", estimatePomos: 1 }),
            pmTask({ id: "alpha", title: "Alpha", estimatePomos: 1 }),
        ])).toBe("alpha");
        expect(first([
            pmTask({ id: "b-task", title: "Same", estimatePomos: 1 }),
            pmTask({ id: "a-task", title: "Same", estimatePomos: 1 }),
        ])).toBe("a-task");
        expect(first([
            pmTask({ id: "late-sort", title: "Alpha", sortOrder: 5, estimatePomos: 1 }),
            pmTask({ id: "early-sort", title: "Beta", sortOrder: 0, estimatePomos: 1 }),
        ])).toBe("late-sort");
    });

    it("lowers a Project whose hours have closed", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "closed-top-priority", projectId: "closed", estimatePomos: 1 }),
                pmTask({ id: "open-low-priority", projectId: "open", estimatePomos: 5 }),
            ],
            projects: {
                closed: project({ id: "closed", priority: 0, workableEnd: "17:00" }),
                open: project({ id: "open", priority: 5, workableEnd: "21:00" }),
            },
            reference: new Date(2026, 7, 12, 17, 30),
        });

        expect(result.top[0].task.id).toBe("open-low-priority");
    });

    it("lowers a Project that has not opened yet", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "priority-zero-not-open", projectId: "not-open", estimatePomos: 1 }),
                pmTask({ id: "priority-five-open", projectId: "open", estimatePomos: 5 }),
            ],
            projects: {
                "not-open": project({ id: "not-open", priority: 0, workableStart: "09:00" }),
                open: project({ id: "open", priority: 5, workableStart: "07:00" }),
            },
            reference: new Date(2026, 7, 12, 8, 0),
        });

        expect(result.top[0].task.id).toBe("priority-five-open");
    });

    it("treats the opening time as inclusive", () => {
        const projects = {
            priorityZero: project({ id: "priorityZero", priority: 0, workableStart: "09:00" }),
            earlier: project({ id: "earlier", priority: 5, workableStart: "07:00" }),
        };
        const pmTasks = [
            pmTask({ id: "priority-zero", projectId: "priorityZero", estimatePomos: 1 }),
            pmTask({ id: "earlier-open", projectId: "earlier", estimatePomos: 1 }),
        ];
        const before = rank({ pmTasks, projects, reference: new Date(2026, 7, 12, 8, 59) });
        const atOpen = rank({ pmTasks, projects, reference: new Date(2026, 7, 12, 9, 0) });

        expect(before.top[0].task.id).toBe("earlier-open");
        expect(atOpen.top[0].task.id).toBe("priority-zero");
    });

    it("requires at least ten minutes before closing", () => {
        const projects = {
            closing: project({ id: "closing", priority: 0, workableEnd: "17:00" }),
            later: project({ id: "later", priority: 5, workableEnd: "18:00" }),
        };
        const pmTasks = [
            pmTask({ id: "closing-soon", projectId: "closing", estimatePomos: 1 }),
            pmTask({ id: "open-later", projectId: "later", estimatePomos: 1 }),
        ];
        const atTenMinutes = rank({ pmTasks, projects, reference: new Date(2026, 7, 12, 16, 50) });
        const atNineMinutes = rank({ pmTasks, projects, reference: new Date(2026, 7, 12, 16, 51) });

        expect(atTenMinutes.top[0].task.id).toBe("closing-soon");
        expect(atNineMinutes.top[0].task.id).toBe("open-later");
    });

    it("keeps normal order when every Project is closed", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "priority-zero-backlog", projectId: "zero", status: "Backlog", estimatePomos: 1 }),
                pmTask({ id: "priority-five-progress", projectId: "five", status: "In Progress", estimatePomos: 5 }),
            ],
            projects: {
                zero: project({ id: "zero", priority: 0 }),
                five: project({ id: "five", priority: 5 }),
            },
            reference: new Date(2026, 7, 12, 23, 0),
        });

        expect(result.top.map((entry) => entry.task.id)).toEqual([
            "priority-zero-backlog",
            "priority-five-progress",
        ]);
    });

    it("ranks a no-Project Task above a closed Project Task", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "no-project", projectId: null, priority: "Low", estimatePomos: 5 }),
                pmTask({ id: "closed-priority-zero", projectId: "zero", priority: "High", estimatePomos: 1 }),
            ],
            projects: { zero: project({ id: "zero", priority: 0 }) },
            reference: new Date(2026, 7, 12, 23, 0),
        });

        expect(result.top[0].task.id).toBe("no-project");
    });

    it("keeps Quick win inside the first remaining Project group", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "top", projectId: "zero", sortOrder: 0, estimatePomos: 2 }),
                pmTask({ id: "zero-eight", projectId: "zero", sortOrder: 1, estimatePomos: 8 }),
                pmTask({ id: "five-one", projectId: "five", sortOrder: 0, estimatePomos: 1 }),
            ],
            projects: {
                zero: project({ id: "zero", priority: 0 }),
                five: project({ id: "five", priority: 5 }),
            },
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["top", "top-pick"],
            ["zero-eight", "quick-win"],
        ]);
    });

    it("ignores Status and Manual order inside the Quick win Project group", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "top", projectId: "main", status: "In Progress", sortOrder: 0, estimatePomos: 2 }),
                pmTask({ id: "next-four", projectId: "main", status: "Next", sortOrder: 1, estimatePomos: 4 }),
                pmTask({ id: "backlog-one", projectId: "main", status: "Backlog", sortOrder: 2, estimatePomos: 1 }),
            ],
            projects: MAIN,
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["top", "top-pick"],
            ["backlog-one", "quick-win"],
        ]);
    });

    it("moves Quick win to the next Project when the first only had the Top pick", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "top", projectId: "zero", estimatePomos: 2 }),
                pmTask({ id: "five-long", projectId: "five", sortOrder: 0, estimatePomos: 5 }),
                pmTask({ id: "five-short", projectId: "five", sortOrder: 1, estimatePomos: 1 }),
            ],
            projects: {
                zero: project({ id: "zero", priority: 0 }),
                five: project({ id: "five", priority: 5 }),
            },
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["top", "top-pick"],
            ["five-short", "quick-win"],
        ]);
    });

    it("picks Next up as the first remaining High or due-soon estimated Task", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "top", projectId: "main", sortOrder: 0, estimatePomos: 2 }),
                pmTask({ id: "quick", projectId: "main", sortOrder: 1, estimatePomos: 1 }),
                pmTask({ id: "medium-undated", projectId: "main", sortOrder: 2, priority: "Medium", estimatePomos: 3 }),
                pmTask({ id: "due-friday", projectId: "main", sortOrder: 3, priority: "Medium", dueDate: "2026-08-14", estimatePomos: 4 }),
            ],
            projects: MAIN,
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["top", "top-pick"],
            ["quick", "quick-win"],
            ["due-friday", "next-up"],
        ]);
    });

    it("never fills a top slot with an un-estimated Task", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "no-estimate", projectId: "main", sortOrder: 0 }),
                pmTask({ id: "estimated", projectId: "main", sortOrder: 1, estimatePomos: 2 }),
            ],
            projects: MAIN,
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([["estimated", "top-pick"]]);
        expect(result.continuation.map((entry) => entry.task.id)).toEqual(["no-estimate"]);
    });
});

describe("continuation list", () => {
    it("dedupes against the top slots and puts un-estimated tasks last", () => {
        const projects = {
            main: project({ id: "main", priority: 0 }),
        };
        const result = rank({
            pmTasks: [
                pmTask({ id: "top-pick", title: "Top pick", projectId: "main", sortOrder: 0, priority: "High", estimatePomos: 3 }),
                pmTask({ id: "quick-win", title: "Quick win", projectId: "main", sortOrder: 1, priority: "Low", estimatePomos: 1 }),
                pmTask({ id: "next-up", title: "Next up", projectId: "main", sortOrder: 2, priority: "Medium", estimatePomos: 5, dueDate: "2026-08-13" }),
                pmTask({ id: "due-later", title: "Due later", projectId: "main", sortOrder: 3, priority: "Medium", estimatePomos: 2, dueDate: "2026-08-20" }),
                pmTask({ id: "undated", title: "Undated", projectId: "main", sortOrder: 4, priority: "Medium", estimatePomos: 4 }),
                pmTask({ id: "unknown-high", title: "Unknown high", projectId: "main", sortOrder: 5, priority: "High" }),
                pmTask({ id: "unknown-medium", title: "Unknown medium", projectId: "main", sortOrder: 6, priority: "Medium" }),
            ],
            projects,
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["top-pick", "top-pick"],
            ["quick-win", "quick-win"],
            ["next-up", "next-up"],
        ]);
        expect(result.continuation.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["due-later", null],
            ["undated", null],
            ["unknown-high", null],
            ["unknown-medium", null],
        ]);
        expect(result.continuation.slice(-2).map((entry) => entry.remainingPomodoros)).toEqual([0, 0]);

        const allIds = [...result.top, ...result.continuation].map((entry) => entry.task.id);
        expect(new Set(allIds).size).toBe(allIds.length);
    });

    it("never puts an un-estimated task in the top slots", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "estimated", estimatePomos: 2 }),
                pmTask({ id: "unestimated", priority: "High" }),
            ],
        });

        expect(result.top.map((entry) => entry.task.id)).toEqual(["estimated"]);
        expect(result.continuation.map((entry) => entry.task.id)).toEqual(["unestimated"]);
        expect(result.continuation[0].remainingPomodoros).toBe(0);
    });

    it("groups by project sortOrder regardless of input order", () => {
        const projects = {
            promoted: project({ id: "promoted", name: "Promoted", priority: 0, sortOrder: 0 }),
            alpha: project({ id: "alpha", name: "Alpha", sortOrder: 1 }),
            beta: project({ id: "beta", name: "Beta", sortOrder: 2 }),
        };
        const pmTasks = [
            pmTask({ id: "b-low", title: "B low", projectId: "beta", estimatePomos: 6 }),
            pmTask({ id: "a-low", title: "A low", projectId: "alpha", estimatePomos: 4 }),
            pmTask({ id: "b-mid", title: "B mid", projectId: "beta", estimatePomos: 5 }),
            pmTask({ id: "a-mid", title: "A mid", projectId: "alpha", estimatePomos: 3 }),
            pmTask({ id: "b-top", title: "B top", projectId: "promoted", sortOrder: 1, estimatePomos: 2 }),
            pmTask({ id: "a-top", title: "A top", projectId: "promoted", sortOrder: 0, estimatePomos: 1 }),
        ];
        const result = rank({ pmTasks, projects });

        expect(result.continuation.map((entry) => entry.task.id)).toEqual([
            "a-mid",
            "a-low",
            "b-mid",
            "b-low",
        ]);
    });

    it("orders statuses within a project as Backlog, Next, In Progress", () => {
        const projects = {
            promoted: project({ id: "promoted", name: "Promoted", priority: 0, sortOrder: 2 }),
            work: project({ id: "work", name: "Work", sortOrder: 1 }),
        };
        const result = rank({
            pmTasks: [
                pmTask({ id: "work-progress", projectId: "work", status: "In Progress", estimatePomos: 5 }),
                pmTask({ id: "work-next", projectId: "work", status: "Next", estimatePomos: 6 }),
                pmTask({ id: "work-backlog", projectId: "work", status: "Backlog", estimatePomos: 7 }),
                pmTask({ id: "promoted-top", projectId: "promoted", sortOrder: 0, estimatePomos: 1 }),
                pmTask({ id: "promoted-quick", projectId: "promoted", sortOrder: 1, estimatePomos: 2 }),
                pmTask({ id: "promoted-other", projectId: "promoted", sortOrder: 2, estimatePomos: 8 }),
            ],
            projects,
        });

        expect(result.continuation.map((entry) => entry.task.id)).toEqual([
            "work-backlog",
            "work-next",
            "work-progress",
            "promoted-other",
        ]);
    });

    it("orders remaining pomodoros ascending within a project and status", () => {
        const projects = {
            promoted: project({ id: "promoted", name: "Promoted", sortOrder: 0 }),
            work: project({ id: "work", name: "Work", sortOrder: 1 }),
        };
        const result = rank({
            pmTasks: [
                pmTask({ id: "work-large", projectId: "work", estimatePomos: 4 }),
                pmTask({ id: "work-small", projectId: "work", estimatePomos: 1.5 }),
                pmTask({ id: "work-medium", projectId: "work", estimatePomos: 3 }),
                pmTask({ id: "promoted-top", projectId: "promoted", estimatePomos: 0.5 }),
                pmTask({ id: "promoted-quick", projectId: "promoted", estimatePomos: 1 }),
            ],
            projects,
        });

        expect(result.continuation.map((entry) => [entry.task.id, entry.remainingPomodoros])).toEqual([
            ["work-small", 1.5],
            ["work-medium", 3],
            ["work-large", 4],
        ]);
    });

    it("puts No project tasks after every project group", () => {
        const projects = {
            promoted: project({ id: "promoted", name: "Promoted", sortOrder: 0 }),
            work: project({ id: "work", name: "Work", sortOrder: 1 }),
        };
        const result = rank({
            pmTasks: [
                pmTask({ id: "no-project", projectId: null, estimatePomos: 3 }),
                pmTask({ id: "work-task", projectId: "work", estimatePomos: 5 }),
                pmTask({ id: "promoted-top", projectId: "promoted", estimatePomos: 1 }),
                pmTask({ id: "promoted-quick", projectId: "promoted", estimatePomos: 2 }),
            ],
            projects,
        });

        expect(result.continuation.map((entry) => entry.task.id)).toEqual([
            "work-task",
            "no-project",
        ]);
    });

    it("keeps un-estimated tasks last even when their project sorts first", () => {
        const projects = {
            promoted: project({ id: "promoted", name: "Promoted", sortOrder: 0 }),
            early: project({ id: "early", name: "Early", sortOrder: 1 }),
            late: project({ id: "late", name: "Late", sortOrder: 10 }),
        };
        const result = rank({
            pmTasks: [
                pmTask({ id: "late-estimated", projectId: "late", estimatePomos: 5 }),
                pmTask({ id: "early-unestimated", projectId: "early" }),
                pmTask({ id: "promoted-top", projectId: "promoted", estimatePomos: 1 }),
                pmTask({ id: "promoted-quick", projectId: "promoted", estimatePomos: 2 }),
            ],
            projects,
        });

        expect(result.continuation.map((entry) => entry.task.id)).toEqual([
            "late-estimated",
            "early-unestimated",
        ]);
    });

    it("produces the same continuation order for shuffled input", () => {
        const projects = {
            alpha: project({ id: "alpha", name: "Alpha", sortOrder: 1 }),
            beta: project({ id: "beta", name: "Beta", sortOrder: 2 }),
        };
        const pmTasks = [
            pmTask({ id: "a-next", projectId: "alpha", status: "Next", estimatePomos: 4 }),
            pmTask({ id: "b-backlog", projectId: "beta", status: "Backlog", estimatePomos: 2.5 }),
            pmTask({ id: "a-backlog", projectId: "alpha", status: "Backlog", estimatePomos: 3 }),
            pmTask({ id: "b-next", projectId: "beta", status: "Next", estimatePomos: 6 }),
            pmTask({ id: "a-progress", projectId: "alpha", status: "In Progress", estimatePomos: 5 }),
            pmTask({ id: "a-unestimated", projectId: "alpha" }),
            pmTask({ id: "b-unestimated", projectId: "beta" }),
        ];
        const forward = rank({ pmTasks, projects });
        const reversed = rank({ pmTasks: [...pmTasks].reverse(), projects });
        const rotated = rank({ pmTasks: [...pmTasks.slice(3), ...pmTasks.slice(0, 3)], projects });

        expect(reversed.continuation).toEqual(forward.continuation);
        expect(rotated.continuation).toEqual(forward.continuation);
    });
});

describe("pool shapes", () => {
    it("returns a pool of one once with an empty continuation", () => {
        const result = rank({ pmTasks: [pmTask({ id: "only", estimatePomos: 2 })] });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([["only", "top-pick"]]);
        expect(result.continuation).toEqual([]);
    });

    it("returns an explicit empty result for an empty pool", () => {
        expect(rank({ pmTasks: [] })).toEqual({ top: [], continuation: [] });
    });

    it("returns the explicit empty result when every task is ineligible", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "done", status: "Done", estimatePomos: 2 }),
                pmTask({ id: "blocked", status: "Blocked", estimatePomos: 2 }),
            ],
        });

        expect(result).toEqual({ top: [], continuation: [] });
    });
});

describe("estimates", () => {
    it("floors only a non-positive remainder to one for over-worked tasks", () => {
        const byPmWorked = rank({
            pmTasks: [pmTask({ id: "pm-over", estimatePomos: 2, workedPomos: 3 })],
        });
        expect(byPmWorked.top[0].remainingPomodoros).toBe(1);

        const backend = backendTask({ id: "over-app", completed_pomodoros: 3 });
        const byBackendWorked = rank({
            pmTasks: [pmTask({ id: "backend-over", estimatePomos: 2, appTaskId: backend.id })],
            backendTasks: { [backend.id]: backend },
        });
        expect(byBackendWorked.top[0].remainingPomodoros).toBe(1);
    });

    it("keeps a fractional remainder instead of raising it to one", () => {
        const result = rank({
            pmTasks: [pmTask({ id: "fractional", estimatePomos: 3, workedPomos: 2.5 })],
        });

        expect(result.top[0].remainingPomodoros).toBe(0.5);
    });

    it("floors an over-worked task to one", () => {
        const result = rank({
            pmTasks: [pmTask({ id: "over", estimatePomos: 2, workedPomos: 5 })],
        });

        expect(result.top[0].remainingPomodoros).toBe(1);
    });

    it("lets a fractional remainder win quick-win over a full pomodoro", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "top", title: "Top", priority: "High", estimatePomos: 8 }),
                pmTask({ id: "fractional", title: "Fractional", priority: "Medium", estimatePomos: 3, workedPomos: 2.5 }),
                pmTask({ id: "whole", title: "Whole", priority: "Low", estimatePomos: 1 }),
            ],
        });

        expect(result.top.map((entry) => [entry.task.id, entry.tier])).toEqual([
            ["top", "top-pick"],
            ["fractional", "quick-win"],
        ]);
        expect(result.top[1].remainingPomodoros).toBe(0.5);
        expect(result.continuation.map((entry) => [entry.task.id, entry.remainingPomodoros])).toEqual([
            ["whole", 1],
        ]);
    });

    it("falls back to the backend target when the PM estimate is absent", () => {
        const backend = backendTask({ id: "target-app", target_pomodoros: 3, completed_pomodoros: 1 });
        const result = rank({
            pmTasks: [pmTask({ id: "target", appTaskId: backend.id })],
            backendTasks: { [backend.id]: backend },
        });

        expect(result.top[0].task.id).toBe("target");
        expect(result.top[0].remainingPomodoros).toBe(2);
    });

    it("treats a zero or absent estimate as un-estimated", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "zero", estimatePomos: 0 }),
                pmTask({ id: "absent" }),
            ],
        });

        expect(result.top).toEqual([]);
        expect(result.continuation.map((entry) => [entry.task.id, entry.remainingPomodoros])).toEqual([
            ["absent", 0],
            ["zero", 0],
        ]);
    });
});

describe("project resolution and workability", () => {
    it("includes a missing project with a null projectId and excludes non-workable projects", () => {
        const result = rank({
            pmTasks: [
                pmTask({ id: "workable", projectId: "weekday", estimatePomos: 1 }),
                pmTask({ id: "missing", projectId: "gone", estimatePomos: 2 }),
                pmTask({ id: "off-today", projectId: "weekend", estimatePomos: 1 }),
            ],
            projects: {
                weekday: project({ id: "weekday", workableDays: [1, 2, 3, 4, 5] }),
                weekend: project({ id: "weekend", workableDays: [0, 6] }),
            },
        });

        expect(result.top.map((entry) => entry.task.id)).toEqual(["workable", "missing"]);
        expect(result.top.find((entry) => entry.task.id === "missing")?.projectId).toBeNull();
        expect(result.top.find((entry) => entry.task.id === "workable")?.projectId).toBe("weekday");
        expect(result.continuation).toEqual([]);
    });
});

describe("exclusions", () => {
    it("drops Done, Blocked, archived, waiting, occupant, and finished backend tasks", () => {
        const completed = backendTask({ id: "completed-app", completed_at: "2026-08-11T10:00:00.000Z" });
        const archived = backendTask({ id: "archived-app", archived: true });
        const result = rank({
            pmTasks: [
                pmTask({ id: "done", status: "Done", estimatePomos: 2 }),
                pmTask({ id: "blocked", status: "Blocked", estimatePomos: 2 }),
                pmTask({ id: "archived", isArchived: true, estimatePomos: 2 }),
                pmTask({ id: "waiting", estimatePomos: 2, waiting: { type: "agent", since: "2026-08-11T10:00:00.000Z" } }),
                pmTask({ id: "occupant", estimatePomos: 2 }),
                pmTask({ id: "completed", appTaskId: completed.id, estimatePomos: 2 }),
                pmTask({ id: "finished-backend", appTaskId: archived.id, estimatePomos: 2 }),
                pmTask({ id: "kept", estimatePomos: 1 }),
            ],
            backendTasks: { [completed.id]: completed, [archived.id]: archived },
            currentOccupantId: "occupant",
        });

        expect(result.top.map((entry) => entry.task.id)).toEqual(["kept"]);
        expect(result.continuation).toEqual([]);
    });
});

describe("determinism", () => {
    const tasks: readonly PMTask[] = [
        pmTask({ id: "a", title: "Alpha", priority: "High", estimatePomos: 4, dueDate: "2026-08-13" }),
        pmTask({ id: "b", title: "Beta", priority: "Medium", estimatePomos: 1 }),
        pmTask({ id: "c", title: "Gamma", priority: "Low", estimatePomos: 2, dueDate: "2026-08-14" }),
        pmTask({ id: "d", title: "Delta", priority: "Medium", estimatePomos: 3 }),
        pmTask({ id: "e", title: "Epsilon", priority: "High" }),
        pmTask({ id: "f", title: "Zeta", priority: "Low", estimatePomos: 2, dueDate: "2026-08-14" }),
    ];

    it("returns deep-equal output for repeated calls", () => {
        expect(rank({ pmTasks: tasks })).toEqual(rank({ pmTasks: tasks }));
    });

    it("does not depend on input array order", () => {
        const forward = rank({ pmTasks: tasks });
        const reversed = rank({ pmTasks: [...tasks].reverse() });
        const rotated = rank({ pmTasks: [...tasks.slice(3), ...tasks.slice(0, 3)] });

        expect(reversed).toEqual(forward);
        expect(rotated).toEqual(forward);
    });
});


it("keeps a malformed waiting object eligible through normalization", () => {
    const malformed = { type: "robot", since: REFERENCE.toISOString() } as unknown as PMTask["waiting"];
    const result = rank({ pmTasks: [pmTask({ waiting: malformed, estimatePomos: 1 })] });
    expect(result.top.map(c => c.task.id)).toEqual(["pm-task"]);
});

function classify(overrides: {
    pmTasks: readonly PMTask[];
    backendTasks?: Readonly<Record<string, Task>>;
    projects?: Readonly<Record<string, Project>>;
    currentOccupantId?: string | null;
    reference?: Date;
}) {
    return classifyWhatsNextAvailability({
        pmTasks: overrides.pmTasks,
        backendTasks: overrides.backendTasks ?? {},
        projects: overrides.projects ?? {},
        currentOccupantId: overrides.currentOccupantId ?? null,
        reference: overrides.reference ?? REFERENCE,
    });
}

describe("switch availability classification", () => {
    // Saturday 15 August 2026: a project scheduled Friday only is not workable.
    const SATURDAY = new Date(2026, 7, 15, 9, 30);
    const FRIDAY_ONLY = project({ id: "friday-only", workableDays: [5] });
    const FRIDAY_ONLY_PROJECTS: Readonly<Record<string, Project>> = { [FRIDAY_ONLY.id]: FRIDAY_ONLY };
    const OCCUPANT_ID = "occupant";

    const EMPTY_COUNTS = {
        "backend-closed": 0,
        blocked: 0,
        waiting: 0,
        "project-not-workable": 0,
    };

    function waitingTask(overrides: Partial<PMTask> = {}): PMTask {
        return pmTask({ waiting: { type: "person", since: "2026-08-14T09:00:00.000Z" }, ...overrides });
    }

    it("publishes the frozen reason precedence", () => {
        expect(WHATS_NEXT_EXCLUSION_PRECEDENCE).toEqual([
            "backend-closed",
            "blocked",
            "waiting",
            "project-not-workable",
        ]);
    });

    it("reports nothing at all when only the occupant exists", () => {
        const result = classify({
            pmTasks: [pmTask({ id: OCCUPANT_ID })],
            currentOccupantId: OCCUPANT_ID,
        });

        expect(result).toEqual({
            hasAnything: false,
            hasWorkable: false,
            counts: EMPTY_COUNTS,
            dominantReason: null,
        });
    });

    it("reports nothing at all when every other task is archived or Done", () => {
        const result = classify({
            pmTasks: [
                pmTask({ id: OCCUPANT_ID }),
                pmTask({ id: "done", status: "Done" }),
                pmTask({ id: "archived", isArchived: true }),
            ],
            currentOccupantId: OCCUPANT_ID,
        });

        expect(result).toEqual({
            hasAnything: false,
            hasWorkable: false,
            counts: EMPTY_COUNTS,
            dominantReason: null,
        });
    });

    it("reports tasks that exist but are only in projects not workable on the reference date", () => {
        const result = classify({
            pmTasks: [
                pmTask({ id: OCCUPANT_ID }),
                pmTask({ id: "a", projectId: FRIDAY_ONLY.id }),
                pmTask({ id: "b", projectId: FRIDAY_ONLY.id }),
            ],
            projects: FRIDAY_ONLY_PROJECTS,
            currentOccupantId: OCCUPANT_ID,
            reference: SATURDAY,
        });

        expect(result.hasAnything).toBe(true);
        expect(result.hasWorkable).toBe(false);
        expect(result.counts).toEqual({ ...EMPTY_COUNTS, "project-not-workable": 2 });
        expect(result.dominantReason).toBe("project-not-workable");
    });

    it("matches the contract worked example (A..F plus the occupant O)", () => {
        const result = classify({
            pmTasks: [
                pmTask({ id: "a", status: "Blocked", projectId: FRIDAY_ONLY.id }),
                pmTask({ id: "b", waiting: { type: "agent", since: "2026-08-14T09:00:00.000Z" } }),
                pmTask({ id: "c", projectId: FRIDAY_ONLY.id }),
                pmTask({ id: "d", projectId: FRIDAY_ONLY.id }),
                pmTask({ id: "e", status: "Done" }),
                pmTask({ id: "f", isArchived: true }),
                pmTask({ id: OCCUPANT_ID }),
            ],
            projects: FRIDAY_ONLY_PROJECTS,
            currentOccupantId: OCCUPANT_ID,
            reference: SATURDAY,
        });

        expect(result).toEqual({
            hasAnything: true,
            hasWorkable: false,
            counts: {
                "backend-closed": 0,
                blocked: 1,
                waiting: 1,
                "project-not-workable": 2,
            },
            dominantReason: "project-not-workable",
        });
    });

    it("counts a task matching several filters once, in the first matching bucket", () => {
        const completed = backendTask({ id: "completed-app", completed_at: "2026-08-14T10:00:00.000Z" });
        const result = classify({
            pmTasks: [
                pmTask({
                    id: "multi",
                    status: "Blocked",
                    projectId: FRIDAY_ONLY.id,
                    appTaskId: completed.id,
                    waiting: { type: "person", since: "2026-08-14T09:00:00.000Z" },
                }),
            ],
            backendTasks: { [completed.id]: completed },
            projects: FRIDAY_ONLY_PROJECTS,
            reference: SATURDAY,
        });

        expect(result.counts).toEqual({ ...EMPTY_COUNTS, "backend-closed": 1 });
        expect(result.dominantReason).toBe("backend-closed");
        expect(Object.values(result.counts).reduce((total, count) => total + count, 0)).toBe(1);
    });

    it("breaks a dominant-reason tie by precedence order", () => {
        const result = classify({
            pmTasks: [
                pmTask({ id: "blocked", status: "Blocked" }),
                waitingTask({ id: "waiting" }),
            ],
        });

        expect(result.counts).toEqual({ ...EMPTY_COUNTS, blocked: 1, waiting: 1 });
        expect(result.dominantReason).toBe("blocked");
    });

    it("reports availability and no dominant reason when a workable candidate exists", () => {
        const result = classify({
            pmTasks: [
                pmTask({ id: OCCUPANT_ID }),
                pmTask({ id: "blocked", status: "Blocked" }),
                pmTask({ id: "workable" }),
            ],
            currentOccupantId: OCCUPANT_ID,
        });

        expect(result.hasAnything).toBe(true);
        expect(result.hasWorkable).toBe(true);
        expect(result.dominantReason).toBeNull();
        expect(result.counts).toEqual({ ...EMPTY_COUNTS, blocked: 1 });
    });

    const mixedTasks: readonly PMTask[] = [
        pmTask({ id: OCCUPANT_ID }),
        pmTask({ id: "workable" }),
        pmTask({ id: "blocked", status: "Blocked" }),
        waitingTask({ id: "waiting" }),
        pmTask({ id: "off-schedule", projectId: FRIDAY_ONLY.id }),
        pmTask({ id: "done", status: "Done" }),
        pmTask({ id: "archived", isArchived: true }),
    ];

    it("does not depend on pmTasks order", () => {
        const forward = classify({
            pmTasks: mixedTasks,
            projects: FRIDAY_ONLY_PROJECTS,
            currentOccupantId: OCCUPANT_ID,
            reference: SATURDAY,
        });
        const reversed = classify({
            pmTasks: [...mixedTasks].reverse(),
            projects: FRIDAY_ONLY_PROJECTS,
            currentOccupantId: OCCUPANT_ID,
            reference: SATURDAY,
        });

        expect(reversed).toEqual(forward);
    });

    it("agrees with isWhatsNextCandidate on every task in a mixed sample", () => {
        const input = {
            pmTasks: mixedTasks,
            backendTasks: {},
            projects: FRIDAY_ONLY_PROJECTS,
            currentOccupantId: OCCUPANT_ID,
            reference: SATURDAY,
        };
        const result = classifyWhatsNextAvailability(input);

        const anything = mixedTasks.filter((task) => task.id !== OCCUPANT_ID && !task.isArchived && task.status !== "Done");
        const accepted = anything.filter((task) => isWhatsNextCandidate(task, input));
        const rejected = anything.filter((task) => !isWhatsNextCandidate(task, input));
        const counted = Object.values(result.counts).reduce((total, count) => total + count, 0);

        // An accepted task is never counted, and every rejected task is counted once.
        expect(counted).toBe(rejected.length);
        expect(counted + accepted.length).toBe(anything.length);
        expect(result.hasAnything).toBe(anything.length > 0);
        expect(result.hasWorkable).toBe(accepted.length > 0);
    });

    it("is driven by the supplied reference, not the wall clock", () => {
        const tasks: readonly PMTask[] = [pmTask({ id: "friday-task", projectId: FRIDAY_ONLY.id })];
        // Friday 14 August 2026 23:59:59 versus Saturday 15 August 2026 00:00:01.
        const justBeforeMidnight = classify({
            pmTasks: tasks,
            projects: FRIDAY_ONLY_PROJECTS,
            reference: new Date(2026, 7, 14, 23, 59, 59),
        });
        const justAfterMidnight = classify({
            pmTasks: tasks,
            projects: FRIDAY_ONLY_PROJECTS,
            reference: new Date(2026, 7, 15, 0, 0, 1),
        });

        expect(justBeforeMidnight).toEqual({
            hasAnything: true,
            hasWorkable: true,
            counts: EMPTY_COUNTS,
            dominantReason: null,
        });
        expect(justAfterMidnight).toEqual({
            hasAnything: true,
            hasWorkable: false,
            counts: { ...EMPTY_COUNTS, "project-not-workable": 1 },
            dominantReason: "project-not-workable",
        });
    });
});
