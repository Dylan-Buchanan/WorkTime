import { describe, expect, it, vi } from "vitest";
import type { PMTask, Task } from "../../state/types";
import { InMemoryDataAccess } from "../data/InMemoryDataAccess";
import { getResumeNote, saveResumeNote } from "../resume";
import { findDuplicateGroups, resolveDuplicateGroup, type DuplicateState } from "./duplicates";

const date = "2026-01-02T01:00:00Z";
const note = { whereIAm: "Draft", nextAction: "Review", savedAt: date };
const timer: Task = {
    id: "timer", name: "Plan", created_at: date, completed_at: null, archived: false,
    target_pomodoros: 3, completed_pomodoros: 2, break_skips: 0,
};

function task(id: string, patch: Partial<PMTask> = {}): PMTask {
    return {
        id, title: "Plan work", projectId: null, status: "Next", priority: "Medium",
        workedPomos: 2, timeSpentMinutes: 50, tags: [], links: [], checklist: [], relatedTo: [],
        sortOrder: 0, isArchived: false, createdAt: date, updatedAt: date, ...patch,
    };
}

function state(...tasks: PMTask[]): DuplicateState {
    return {
        pmTasks: Object.fromEntries(tasks.map(t => [t.id, t])), projects: {}, todos: {},
        tasks: { timer, other: { ...timer, id: "other" }, old: { ...timer, id: "old", archived: true } },
        logs: [{ id: "log", task_id: "timer", finished_at: date, was_break: false, break_skipped: false, duration_minutes: 25 }],
    };
}

describe("possible duplicates", () => {
    it("groups unlinked Tasks by Project, normalized title and UTC day", () => {
        const input = state(task("a"), task("b", { title: " PLAN   work ", createdAt: "2026-01-01T21:00:00-05:00" }),
            task("c"), task("d", { projectId: "p" }), task("e", { createdAt: "2026-01-02T01:00:00+02:00" }),
            task("f", { isArchived: true }), task("g", { title: "Different" }));
        expect(findDuplicateGroups(input).map(g => g.members.map(m => m.pmTaskId))).toEqual([["a", "b", "c"]]);
        expect(findDuplicateGroups(state(task("a")))).toEqual([]);
        expect(findDuplicateGroups(state(task("a"), task("b", { projectId: "p" })))).toEqual([]);
    });

    it("groups shared links across Projects and excludes different, lone and Archived Tasks", () => {
        const input = state(task("a", { appTaskId: "timer" }), task("b", { appTaskId: "timer", title: "Other", projectId: "p" }),
            task("c", { appTaskId: "other" }), task("d"), task("e", { appTaskId: "old" }), task("f", { appTaskId: "old" }));
        input.resumeNotes = { timer: note };
        const groups = findDuplicateGroups(input);
        expect(groups).toHaveLength(1);
        expect(groups[0].members.map(m => [m.pmTaskId, m.hasResumeNote])).toEqual([["a", true], ["b", true]]);
        expect(findDuplicateGroups(state())).toEqual([]);
    });

    it("folds unlinked history by moment, retaining Done, Estimate and the first available Resume note", () => {
        const later = "2026-01-01T22:00:00.000001-03:00";
        const input = state(task("a", { lastWorkedAt: date }), task("b", {
            status: "Done", completedAt: date, estimatePomos: 5, lastWorkedAt: later,
        }), task("c", { estimatePomos: 9 }));
        input.resumeNotes = { b: note };
        const before = structuredClone(input);
        const next = resolveDuplicateGroup(input, findDuplicateGroups(input)[0].key, "a");
        expect(next.pmTasks.a).toMatchObject({ workedPomos: 6, timeSpentMinutes: 150, lastWorkedAt: later,
            estimatePomos: 5, status: "Done", completedAt: date, isArchived: false });
        expect(next.resumeNotes.a).toEqual(note);
        expect(next.pmTasks.b.isArchived && next.pmTasks.c.isArchived).toBe(true);
        expect(findDuplicateGroups(next)).toEqual([]);
        expect(input).toEqual(before);
    });

    it("keeps the keeper's own completion, Estimate and Resume note", () => {
        const input = state(task("a", { status: "Done", completedAt: date, estimatePomos: 1 }),
            task("b", { status: "Done", completedAt: "2026-01-03T00:00:00Z", estimatePomos: 4 }));
        input.resumeNotes = { a: note, b: { ...note, nextAction: "Other" } };
        const next = resolveDuplicateGroup(input, findDuplicateGroups(input)[0].key, "a");
        expect(next.pmTasks.a).toMatchObject({ completedAt: date, estimatePomos: 1 });
        expect(next.resumeNotes.a).toEqual(note);
    });

    it("counts shared work once, keeps links and never edits timer history or To-dos", () => {
        const input = state(task("a", { appTaskId: "timer" }), task("b", {
            appTaskId: "timer", estimatePomos: 3, lastWorkedAt: date, status: "Done", completedAt: date,
        }));
        input.todos.t = { id: "t", title: "Plan", currentTaskId: "timer", rule: null, dueDate: null,
            isArchived: false, position: 0, estimate: 1, createdAt: date, updatedAt: date };
        const before = structuredClone(input);
        const next = resolveDuplicateGroup(input, findDuplicateGroups(input)[0].key, "a");
        expect(next.pmTasks.a).toMatchObject({ workedPomos: 2, timeSpentMinutes: 50, estimatePomos: 3,
            appTaskId: "timer", lastWorkedAt: date, status: "Done", completedAt: date });
        expect(next.pmTasks.b).toEqual({ ...input.pmTasks.b, isArchived: true });
        expect(next).toMatchObject({ tasks: before.tasks, todos: before.todos, logs: before.logs });
        expect(input).toEqual(before);
    });

    it("archives only the retired unlinked Task when same-named timer Tasks have no metadata", () => {
        const input = state(task("u1", { projectId: "p1", sortOrder: 0 }), task("u2", { projectId: "p1", sortOrder: 1 }));
        input.tasks = {
            t1: { ...timer, id: "t1", name: "Plan work" },
            t2: { ...timer, id: "t2", name: "Plan work", created_at: "2026-01-02T03:00:00Z" },
        };
        input.todos.t = { id: "t", title: "Plan work", currentTaskId: "t2", rule: null, dueDate: null,
            isArchived: false, position: 0, estimate: 1, createdAt: date, updatedAt: date };
        const before = structuredClone(input);
        const next = resolveDuplicateGroup(input, findDuplicateGroups(input)[0].key, "u1");
        expect(next.pmTasks.u2).toEqual({ ...input.pmTasks.u2, isArchived: true });
        expect(next.pmTasks.u1.isArchived).toBe(false);
        expect(next.pmTasks.u1.appTaskId).toBeUndefined();
        expect(Object.keys(next.pmTasks).sort()).toEqual(["u1", "u2"]);
        expect(next).toMatchObject({ tasks: before.tasks, todos: before.todos, logs: before.logs });
        expect(findDuplicateGroups(next)).toEqual([]);
    });

    it("rejects an invalid keeper or a changed set of members", () => {
        const input = state(task("a"), task("b"));
        const key = findDuplicateGroups(input)[0].key;
        expect(() => resolveDuplicateGroup(input, key, "c")).toThrow();
        input.pmTasks.c = task("c");
        expect(() => resolveDuplicateGroup(input, key, "a")).toThrow();
    });

    it("copies a Surface-local Resume note on Keep and notifies exactly once", async () => {
        const data = new InMemoryDataAccess();
        await data.savePMState({ projects: {}, tasks: { a: task("a"), b: task("b") }, meta: { initializedAt: date } });
        saveResumeNote("b", note);
        const listener = vi.fn();
        data.subscribe(listener);
        const [group] = await data.loadDuplicateGroups();
        expect(listener).not.toHaveBeenCalled();
        expect(getResumeNote("a")).toBeNull();
        await data.resolveTaskDuplicate(group.key, "a");
        expect(getResumeNote("a")).toEqual(note);
        expect(await data.loadDuplicateGroups()).toEqual([]);
        expect(listener).toHaveBeenCalledTimes(1);
    });
});
