import { describe, it, expect } from "vitest";
import { normalizeState, quickAddParse } from "./ProjectManagerContext";

describe("quickAddParse", () => {
    it("parses a bare title", () => {
        const { task, projectName } = quickAddParse("Write the report");
        expect(task.title).toBe("Write the report");
        expect(projectName).toBeUndefined();
        expect(task.tags).toEqual([]);
    });

    it("parses project, tag, priority, estimate, and due date", () => {
        const { task, projectName } = quickAddParse(
            "Fix login bug @Main App #urgent !high 3p ^2026-08-15"
        );
        expect(task.title).toBe("Fix login bug");
        expect(projectName).toBe("Main App");
        expect(task.tags).toEqual(["urgent"]);
        expect(task.priority).toBe("High");
        expect(task.estimatePomos).toBe(3);
        expect(task.dueDate).toBe("2026-08-15");
    });

    it("supports multi-word project names", () => {
        const { projectName } = quickAddParse("Ship v2 @Product Backlog #dev");
        expect(projectName).toBe("Product Backlog");
    });

    it("ignores malformed tokens but keeps title", () => {
        const { task, projectName } = quickAddParse("Do thing @ bad ^notadate !extreme #");
        expect(task.title).toBe("Do thing");
        expect(task.priority).toBeUndefined();
        expect(task.dueDate).toBeUndefined();
        expect(task.tags).toEqual([]);
        // "@ bad" -> project name "bad" (parser accepts any non-empty @-candidate)
        expect(projectName).toBe("bad");
    });

    it("parses priority case-insensitively", () => {
        const { task } = quickAddParse("Ship !MEDIUM");
        expect(task.priority).toBe("Medium");
    });

    it("empty input yields empty title", () => {
        const { task } = quickAddParse("   ");
        expect(task.title).toBe("");
    });
});

describe("normalizeState", () => {
    it("round-trips completedAt without backfilling legacy Done tasks", () => {
        const completedAt = "2026-08-12T08:00:00.000Z";
        const first = normalizeState({ tasks: {
            done: { id: "done", title: "Done", status: "Done", completedAt },
            reopened: { id: "reopened", title: "Reopened", status: "Backlog", completedAt },
            legacy: { id: "legacy", title: "Legacy", status: "Done" },
        } });
        const restored = normalizeState(JSON.parse(JSON.stringify(first)));
        expect(restored.tasks.done.completedAt).toBe(completedAt);
        expect(restored.tasks.reopened.completedAt).toBe(completedAt);
        expect(restored.tasks.legacy.completedAt).toBeUndefined();
    });
    it("returns a valid default state when given nothing", () => {
        const s = normalizeState(null);
        expect(Object.keys(s.projects).length).toBe(1);
        expect(Object.values(s.projects)[0].name).toBe("General");
        expect(s.tasks).toEqual({});
        expect(s.ui.view).toBe("list");
        expect(s.ui.selectedProjectIds).toHaveLength(1);
        expect(s.ui.selectedProjectIds[0]).toBe(Object.keys(s.projects)[0]);
        expect(Object.values(s.projects)[0]).toMatchObject({ workableStart: "09:00", workableEnd: "17:00", workableDays: [1, 2, 3, 4, 5] });
    });

    it("coerces invalid statuses and priorities", () => {
        const s = normalizeState({
            projects: { p1: { id: "p1", name: "P", color: "#fff", isArchived: false, sortOrder: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" } },
            tasks: {
                t1: {
                    id: "t1",
                    title: "x",
                    projectId: "p1",
                    status: "Bogus" as any,
                    priority: "Urgent" as any,
                    tags: ["a", 5 as any],
                    links: "notarray" as any,
                    timeSpentMinutes: "abc" as any,
                    createdAt: "2026-01-01T00:00:00Z",
                    updatedAt: "2026-01-01T00:00:00Z",
                } as any,
            },
        } as any);
        expect(s.tasks.t1.status).toBe("Backlog");
        expect(s.tasks.t1.priority).toBe("Medium");
        expect(s.tasks.t1.tags).toEqual(["a"]);
        expect(s.tasks.t1.links).toEqual([]);
        expect(s.tasks.t1.timeSpentMinutes).toBe(0);
    });

    it("normalizes persisted task due-date timestamps for every PM surface", () => {
        const s = normalizeState({
            projects: { p1: { id: "p1", name: "P", color: "#fff", isArchived: false, sortOrder: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" } },
            tasks: {
                t1: {
                    id: "t1", title: "Imported", projectId: "p1", status: "Backlog", priority: "Medium",
                    dueDate: "2026-08-20T00:00:00Z", tags: [], links: [], checklist: [], relatedTo: [],
                    timeSpentMinutes: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
                },
            },
        });

        expect(s.tasks.t1.dueDate).toBe("2026-08-20");
    });

    it("preserves empty timestamps", () => {
        const s = normalizeState({
            projects: { p1: { id: "p1", name: "P", color: "#fff", isArchived: false, sortOrder: 0, createdAt: "", updatedAt: "" } },
        } as any);
        const p = s.projects.p1;
        expect(p.createdAt).toBe("");
        expect(p.updatedAt).toBe(p.createdAt);
    });

    it("normalizes invalid project scheduling and preserves valid values", () => {
        const invalid = normalizeState({ projects: { p1: { id: "p1", workableStart: "18:00", workableEnd: "09:00", workableDays: [9] } } } as any);
        expect(invalid.projects.p1).toMatchObject({ workableStart: "09:00", workableEnd: "17:00", workableDays: [1, 2, 3, 4, 5] });
        const valid = normalizeState({ projects: { p1: { id: "p1", workableStart: "07:30", workableEnd: "15:00", workableDays: [6, 2, 2] } } } as any);
        expect(valid.projects.p1).toMatchObject({ workableStart: "07:30", workableEnd: "15:00", workableDays: [2, 6] });
    });

    it("normalizes Project priority on load", () => {
        const base = { id: "p1", name: "P", color: "#fff", isArchived: false, sortOrder: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };

        for (const priority of [0, 42, 99]) {
            const s = normalizeState({ projects: { p1: { ...base, priority } } } as any);
            expect(s.projects.p1.priority).toBe(priority);
        }

        for (const priority of [-1, 100, 1.5, "3", null, Number.NaN]) {
            const s = normalizeState({ projects: { p1: { ...base, priority } } } as any);
            expect(s.projects.p1.priority).toBeUndefined();
            expect("priority" in s.projects.p1).toBe(false);
        }
    });

    it("leaves a Project without a priority untouched", () => {
        const s = normalizeState({
            projects: {
                p1: { id: "p1", name: "P", color: "#fff", isArchived: false, sortOrder: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
            },
        } as any);
        expect(s.projects.p1).not.toHaveProperty("priority");
    });

    it("filters selectedProjectIds to existing projects and defaults when empty", () => {
        const s = normalizeState({
            projects: {
                p1: { id: "p1", name: "P", color: "#fff", isArchived: false, sortOrder: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
                p2: { id: "p2", name: "P2", color: "#eee", isArchived: false, sortOrder: 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
            },
            ui: { selectedProjectIds: ["p2", "ghost"] } as any,
        } as any);
        expect(s.ui.selectedProjectIds).toEqual(["p2"]);

        const empty = normalizeState({
            projects: {},
            ui: { selectedProjectIds: [] } as any,
        } as any);
        expect(empty.ui.selectedProjectIds).toEqual([]);
        expect(empty.projects).toEqual({});
        expect(empty.meta).toEqual({});
    });

    it("does not mint checklist ids or Edit times and resolves a missing Project", () => {
        const state = normalizeState({ tasks: { t: { projectId: "gone", checklist: [{ title: "Review" }] } } });
        expect(state.tasks.t.projectId).toBeNull();
        expect(state.tasks.t.checklist[0]).not.toHaveProperty("id");
        expect(state.tasks.t).not.toHaveProperty("updatedAt");
        expect(state.tasks.t).not.toHaveProperty("createdAt");
    });

    it("clamps estimatePomos to at least 1", () => {
        const s = normalizeState({
            projects: { p1: { id: "p1", name: "P", color: "#fff", isArchived: false, sortOrder: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" } },
            tasks: {
                t1: {
                    id: "t1",
                    title: "x",
                    projectId: "p1",
                    status: "Backlog",
                    priority: "Medium",
                    estimatePomos: 0.4,
                    createdAt: "2026-01-01T00:00:00Z",
                    updatedAt: "2026-01-01T00:00:00Z",
                } as any,
            },
        } as any);
        expect(s.tasks.t1.estimatePomos).toBe(1);
    });

    it("normalizes waiting and enforces the Done/archived invariant on load", () => {
        const since = "2026-11-08T09:00:00.000Z";
        const s = normalizeState({
            projects: { p1: { id: "p1", name: "P", color: "#fff", isArchived: false, sortOrder: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" } },
            tasks: {
                missing: { id: "missing", title: "Missing", projectId: "p1" },
                explicitNull: { id: "explicitNull", title: "Null", projectId: "p1", waiting: null },
                agent: { id: "agent", title: "Agent", projectId: "p1", waiting: { type: "agent", since } },
                person: { id: "person", title: "Person", projectId: "p1", status: "Blocked", waiting: { type: "person", since } },
                extra: { id: "extra", title: "Extra", projectId: "p1", waiting: { type: "agent", since, reason: "why" } },
                unknownType: { id: "unknownType", title: "Unknown", projectId: "p1", waiting: { type: "robot", since } },
                nonObject: { id: "nonObject", title: "Non object", projectId: "p1", waiting: "agent" },
                missingSince: { id: "missingSince", title: "Missing since", projectId: "p1", waiting: { type: "agent" } },
                badSince: { id: "badSince", title: "Bad since", projectId: "p1", waiting: { type: "agent", since: "not-a-date" } },
                done: { id: "done", title: "Done", projectId: "p1", status: "Done", waiting: { type: "agent", since } },
                archived: { id: "archived", title: "Archived", projectId: "p1", status: "In Progress", isArchived: true, waiting: { type: "person", since } },
            },
        } as any);

        Object.values(s.tasks).forEach((task) => expect(task.waiting).not.toBeUndefined());
        expect(s.tasks.missing.waiting).toBeNull();
        expect(s.tasks.explicitNull.waiting).toBeNull();
        expect(s.tasks.agent.waiting).toEqual({ type: "agent", since });
        expect(s.tasks.person.waiting).toEqual({ type: "person", since });
        expect(s.tasks.person.status).toBe("Blocked");
        expect(s.tasks.extra.waiting).toEqual({ type: "agent", since });
        expect(Object.keys(s.tasks.extra.waiting!)).toEqual(["type", "since"]);
        expect(s.tasks.unknownType.waiting).toBeNull();
        expect(s.tasks.nonObject.waiting).toBeNull();
        expect(s.tasks.missingSince.waiting).toBeNull();
        expect(s.tasks.badSince.waiting).toBeNull();
        expect(s.tasks.done.waiting).toBeNull();
        expect(s.tasks.archived.waiting).toBeNull();
    });
});
