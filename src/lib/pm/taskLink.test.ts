import { describe, expect, it, vi } from "vitest";
import {
    ensureLinkedTimerTask,
    isTimerTaskLinkPending,
    matchesTaskLink,
    resolveTaskLink,
    resolveTodoTaskLink,
    timerTaskIdForPMTask,
    type TaskLinkPMTask,
    type TaskLinkTimerTask,
} from "./taskLink";

function pmTask(patch: Partial<TaskLinkPMTask & { estimatePomos?: number }> = {}): TaskLinkPMTask & { estimatePomos?: number } {
    return {
        id: "pm-1",
        title: "Write the report",
        projectId: "p1",
        createdAt: "2026-01-01T09:00:00.000Z",
        ...patch,
    };
}

function timerTask(patch: Partial<TaskLinkTimerTask> & { id: string }): TaskLinkTimerTask {
    return {
        name: "Write the report",
        created_at: "2026-01-01T10:00:00.000Z",
        archived: false,
        ...patch,
    };
}

describe("resolveTaskLink", () => {
    it("matches an existing appTaskId first, including an Archived timer Task", () => {
        const tasks = {
            linked: timerTask({ id: "linked", name: "Different title", archived: true, created_at: "2025-01-01T00:00:00.000Z" }),
            twin: timerTask({ id: "twin" }),
        };
        expect(resolveTaskLink({ pmTask: pmTask({ appTaskId: "linked" }), tasks })).toEqual({ kind: "linked", appTaskId: "linked" });
    });

    it("re-resolves a stale appTaskId instead of returning linked", () => {
        const tasks = { candidate: timerTask({ id: "candidate" }) };
        expect(resolveTaskLink({ pmTask: pmTask({ appTaskId: "missing" }), tasks })).toEqual({ kind: "unique", appTaskId: "candidate" });
    });

    it("matches by same Project, normalised title, and UTC creation day", () => {
        const tasks = {
            candidate: timerTask({
                id: "candidate",
                name: "  write   THE report  ",
                created_at: "2026-01-01T23:59:59.000Z",
                projectId: "p1",
            }),
        };
        expect(resolveTaskLink({ pmTask: pmTask({ title: "Write the report" }), tasks })).toEqual({ kind: "unique", appTaskId: "candidate" });
    });

    it("does not match the same title in a different Project", () => {
        const tasks = { candidate: timerTask({ id: "candidate", projectId: "p2" }) };
        expect(resolveTaskLink({ pmTask: pmTask(), tasks })).toEqual({ kind: "none" });
        const pmTasks = {
            "pm-1": pmTask(),
            "pm-other": pmTask({ id: "pm-other", projectId: "p2", appTaskId: "candidate" }),
        };
        expect(resolveTaskLink({ pmTask: pmTask(), tasks: { candidate: timerTask({ id: "candidate" }) }, pmTasks })).toEqual({ kind: "none" });
    });

    it("does not match the same title and Project on a different UTC creation day", () => {
        const tasks = {
            candidate: timerTask({ id: "candidate", created_at: "2026-01-02T00:00:01.000Z" }),
        };
        expect(resolveTaskLink({ pmTask: pmTask({ createdAt: "2026-01-01T23:59:59.000Z" }), tasks })).toEqual({ kind: "none" });
    });

    it("excludes Archived timer Tasks from title matching", () => {
        const tasks = { candidate: timerTask({ id: "candidate", archived: true }) };
        expect(resolveTaskLink({ pmTask: pmTask(), tasks })).toEqual({ kind: "none" });
    });

    it("returns ambiguous with sorted candidates when several match", () => {
        const tasks = {
            b: timerTask({ id: "b" }),
            a: timerTask({ id: "a" }),
        };
        expect(resolveTaskLink({ pmTask: pmTask(), tasks })).toEqual({ kind: "ambiguous", candidates: ["a", "b"] });
    });

    it("does not link a timer Task with no Project claimed by same-title same-day Tasks in two Projects", () => {
        const tasks = { t1: timerTask({ id: "t1" }) };
        const pmTasks = {
            a: pmTask({ id: "a", projectId: "p1" }),
            b: pmTask({ id: "b", projectId: "p2" }),
        };
        expect(resolveTaskLink({ pmTask: pmTasks.a, tasks, pmTasks })).toEqual({ kind: "none" });
        expect(resolveTaskLink({ pmTask: pmTasks.b, tasks, pmTasks })).toEqual({ kind: "none" });
    });

    it("links a timer Task with no Project when one Task in a Project claims it", () => {
        const tasks = { t1: timerTask({ id: "t1" }) };
        const pmTasks = {
            a: pmTask({ id: "a", projectId: "p1" }),
            other: pmTask({ id: "other", projectId: "p2", title: "Something else" }),
            later: pmTask({ id: "later", projectId: "p2", createdAt: "2026-01-02T09:00:00.000Z" }),
        };
        expect(resolveTaskLink({ pmTask: pmTasks.a, tasks, pmTasks })).toEqual({ kind: "unique", appTaskId: "t1" });
    });

    it("never matches a timer Task with no Project that another Task links", () => {
        const tasks = { t1: timerTask({ id: "t1" }) };
        const pmTasks = {
            a: pmTask({ id: "a", projectId: "p1" }),
            b: pmTask({ id: "b", projectId: null, title: "Renamed", appTaskId: "t1" }),
        };
        expect(resolveTaskLink({ pmTask: pmTasks.a, tasks, pmTasks })).toEqual({ kind: "none" });
    });

    it("does not count an Archived Project Manager Task as another claimant", () => {
        const t1 = timerTask({ id: "t1" });
        const t2 = timerTask({ id: "t2", created_at: "2026-01-01T11:00:00.000Z" });
        const pmTasks = {
            u1: pmTask({ id: "u1", projectId: "p1" }),
            u2: pmTask({ id: "u2", projectId: "p1", isArchived: true }),
        };
        expect(resolveTaskLink({ pmTask: pmTasks.u1, tasks: { t1 }, pmTasks })).toEqual({ kind: "unique", appTaskId: "t1" });
        expect(resolveTaskLink({ pmTask: pmTasks.u1, tasks: { t1, t2 }, pmTasks })).toEqual({ kind: "ambiguous", candidates: ["t1", "t2"] });
    });

    it("never resolves an unlinked Archived Project Manager Task to a candidate", () => {
        const tasks = { t1: timerTask({ id: "t1" }) };
        const archived = pmTask({ id: "u2", isArchived: true });
        expect(resolveTaskLink({ pmTask: archived, tasks, pmTasks: { u2: archived } })).toEqual({ kind: "none" });
    });

    it("never matches a timer Task already linked to an Archived Project Manager Task", () => {
        const tasks = { t1: timerTask({ id: "t1" }) };
        const pmTasks = {
            a: pmTask({ id: "a" }),
            retired: pmTask({ id: "retired", appTaskId: "t1", isArchived: true }),
        };
        expect(resolveTaskLink({ pmTask: pmTasks.a, tasks, pmTasks })).toEqual({ kind: "none" });
    });

    it("keeps an active Project Manager Task linked to an Archived timer Task", () => {
        const tasks = { t1: timerTask({ id: "t1", archived: true }) };
        const linked = pmTask({ appTaskId: "t1" });
        expect(resolveTaskLink({ pmTask: linked, tasks, pmTasks: { [linked.id]: linked } })).toEqual({ kind: "linked", appTaskId: "t1" });
    });

    it("returns none when no candidate matches and never mutates input", () => {
        const tasks = { other: timerTask({ id: "other", name: "Other", projectId: "p1" }) };
        const input = { pmTask: Object.freeze(pmTask()), tasks: Object.freeze(tasks) };
        const before = structuredClone(input);
        expect(resolveTaskLink(input)).toEqual({ kind: "none" });
        expect(input).toEqual(before);
    });
});

describe("matchesTaskLink", () => {
    it("matches the normalised title and UTC creation day regardless of links", () => {
        const task = timerTask({ id: "t1", name: "  write THE   report " });
        expect(matchesTaskLink(pmTask(), task)).toBe(true);
        expect(matchesTaskLink(pmTask({ appTaskId: "t9" }), task)).toBe(true);
        expect(matchesTaskLink(pmTask({ projectId: null }), task)).toBe(true);
    });

    it("rejects a different title, a different UTC day or an Archived Project Manager Task", () => {
        const task = timerTask({ id: "t1" });
        expect(matchesTaskLink(pmTask({ title: "Other" }), task)).toBe(false);
        expect(matchesTaskLink(pmTask({ createdAt: "2026-01-02T00:00:00.000Z" }), task)).toBe(false);
        expect(matchesTaskLink(pmTask({ isArchived: true }), task)).toBe(false);
        expect(matchesTaskLink(pmTask({ createdAt: "not a date" }), task)).toBe(false);
    });

    it("requires the same Project only when the timer Task carries a Project hint", () => {
        expect(matchesTaskLink(pmTask({ projectId: "p1" }), timerTask({ id: "t1", projectId: "p1" }))).toBe(true);
        expect(matchesTaskLink(pmTask({ projectId: "p2" }), timerTask({ id: "t1", projectId: "p1" }))).toBe(false);
        expect(matchesTaskLink(pmTask({ projectId: null }), timerTask({ id: "t1", projectId: null }))).toBe(true);
    });
});

describe("resolveTodoTaskLink", () => {
    const now = new Date("2026-05-06T15:00:00.000Z");

    it("matches a timer Task with the same normalised title and UTC day", () => {
        const tasks = {
            match: timerTask({ id: "match", name: "  Call   Sam ", created_at: "2026-05-06T01:00:00.000Z" }),
            archived: timerTask({ id: "archived", name: "Call Sam", created_at: "2026-05-06T01:00:00.000Z", archived: true }),
        };
        expect(resolveTodoTaskLink({ title: "call sam", now, tasks })).toEqual({ kind: "unique", appTaskId: "match" });
    });

    it("ignores other days and returns ambiguous or none", () => {
        const old = { old: timerTask({ id: "old", name: "Call Sam", created_at: "2026-05-05T23:59:59.000Z" }) };
        expect(resolveTodoTaskLink({ title: "Call Sam", now, tasks: old })).toEqual({ kind: "none" });
        const several = {
            b: timerTask({ id: "b", name: "Call Sam", created_at: "2026-05-06T02:00:00.000Z" }),
            a: timerTask({ id: "a", name: "Call Sam", created_at: "2026-05-06T03:00:00.000Z" }),
        };
        expect(resolveTodoTaskLink({ title: "Call Sam", now, tasks: several })).toEqual({ kind: "ambiguous", candidates: ["a", "b"] });
    });
});

describe("ensureLinkedTimerTask", () => {
    function input(patch: Partial<Parameters<typeof ensureLinkedTimerTask>[0]> = {}) {
        const createTimerTask = vi.fn(async (title: string) => ({ id: `created-${title}` }));
        const writeLink = vi.fn();
        return {
            createTimerTask,
            writeLink,
            value: {
                pmTask: pmTask(),
                pmTasks: {},
                tasks: {},
                createTimerTask,
                writeLink,
                ...patch,
            } as Parameters<typeof ensureLinkedTimerTask>[0],
        };
    }

    it("starts a linked Task without creating or writing", async () => {
        const linked = timerTask({ id: "linked" });
        const setup = input({
            pmTask: pmTask({ id: "ensure-linked", appTaskId: "linked" }),
            pmTasks: { "ensure-linked": pmTask({ id: "ensure-linked", appTaskId: "linked" }) },
            tasks: { linked },
        });
        await expect(ensureLinkedTimerTask(setup.value)).resolves.toEqual({ appTaskId: "linked", created: false });
        expect(setup.createTimerTask).not.toHaveBeenCalled();
        expect(setup.writeLink).not.toHaveBeenCalled();
    });

    it("links a unique match without creating", async () => {
        const candidate = timerTask({ id: "candidate" });
        const setup = input({
            pmTask: pmTask({ id: "ensure-unique", appTaskId: "missing" }),
            tasks: { candidate },
        });
        await expect(ensureLinkedTimerTask(setup.value)).resolves.toEqual({ appTaskId: "candidate", created: false });
        expect(setup.createTimerTask).not.toHaveBeenCalled();
        expect(setup.writeLink).toHaveBeenCalledExactlyOnceWith("candidate");
    });

    it("creates one timer Task and writes its link when none matches", async () => {
        const setup = input({
            pmTask: pmTask({ id: "ensure-none", title: "Fresh task", estimatePomos: 2.8 }),
        });
        const id = await timerTaskIdForPMTask("ensure-none");
        await expect(ensureLinkedTimerTask(setup.value)).resolves.toEqual({ appTaskId: "created-Fresh task", created: true });
        expect(setup.createTimerTask).toHaveBeenCalledExactlyOnceWith("Fresh task", 2, id);
        expect(setup.writeLink).toHaveBeenCalledExactlyOnceWith("created-Fresh task");
    });

    it("creates a deterministic timer Task for an unlinked Archived Task despite a same-title same-day match", async () => {
        const archived = pmTask({ id: "ensure-archived", isArchived: true });
        const id = await timerTaskIdForPMTask(archived.id);
        const setup = input({
            pmTask: archived,
            pmTasks: { [archived.id]: archived },
            tasks: { t1: timerTask({ id: "t1" }) },
        });
        setup.createTimerTask.mockResolvedValue({ id });
        await expect(ensureLinkedTimerTask(setup.value)).resolves.toEqual({ appTaskId: id, created: true });
        expect(setup.createTimerTask).toHaveBeenCalledExactlyOnceWith(archived.title, 1, id);
        expect(setup.writeLink).toHaveBeenCalledExactlyOnceWith(id);
    });

    it("does nothing for an ambiguous match", async () => {
        const tasks = {
            b: timerTask({ id: "b" }),
            a: timerTask({ id: "a" }),
        };
        const setup = input({ pmTask: pmTask({ id: "ensure-ambiguous" }), tasks });
        await expect(ensureLinkedTimerTask(setup.value)).rejects.toThrow(/several timer Tasks/);
        expect(setup.createTimerTask).not.toHaveBeenCalled();
        expect(setup.writeLink).not.toHaveBeenCalled();
    });

    it("coalesces concurrent starts of the same Project Manager Task", async () => {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const createTimerTask = vi.fn(async () => {
            await gate;
            return { id: "created-once" };
        });
        const writeLink = vi.fn();
        const value = {
            pmTask: pmTask({ id: "ensure-concurrent", title: "Only once" }),
            pmTasks: {},
            tasks: {},
            createTimerTask,
            writeLink,
        } as Parameters<typeof ensureLinkedTimerTask>[0];
        const first = ensureLinkedTimerTask(value);
        const second = ensureLinkedTimerTask(value);
        release();
        await expect(Promise.all([first, second])).resolves.toEqual([
            { appTaskId: "created-once", created: true },
            { appTaskId: "created-once", created: true },
        ]);
        expect(createTimerTask).toHaveBeenCalledOnce();
        expect(writeLink).toHaveBeenCalledOnce();
    });
    it("derives a deterministic UUIDv5 timer Task id from the Project Manager Task id", async () => {
        const first = await timerTaskIdForPMTask("pm-deterministic");
        expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        await expect(timerTaskIdForPMTask("pm-deterministic")).resolves.toBe(first);
        await expect(timerTaskIdForPMTask("pm-other")).resolves.not.toBe(first);
    });

    it("links the existing deterministic timer Task, Archived included, instead of creating", async () => {
        const id = await timerTaskIdForPMTask("ensure-existing");
        const setup = input({
            pmTask: pmTask({ id: "ensure-existing", title: "Started elsewhere" }),
            tasks: { [id]: timerTask({ id, name: "Started elsewhere", archived: true }) },
        });
        await expect(ensureLinkedTimerTask(setup.value)).resolves.toEqual({ appTaskId: id, created: false });
        expect(setup.createTimerTask).not.toHaveBeenCalled();
        expect(setup.writeLink).toHaveBeenCalledExactlyOnceWith(id);
    });

    it("reports a created timer Task as link-pending until its link is written", async () => {
        const id = await timerTaskIdForPMTask("ensure-pending");
        const seen: boolean[] = [];
        const setup = input({
            pmTask: pmTask({ id: "ensure-pending", title: "Pending link" }),
            createTimerTask: vi.fn(async () => {
                seen.push(isTimerTaskLinkPending(id));
                return { id };
            }),
            writeLink: vi.fn(() => { seen.push(isTimerTaskLinkPending(id)); }),
        });
        await ensureLinkedTimerTask(setup.value);
        expect(seen).toEqual([true, true]);
        expect(isTimerTaskLinkPending(id)).toBe(false);
    });

    it("gives independent helper instances (two Surfaces) the same timer Task id", async () => {
        // Each module instance has its own in-flight map, like two Surfaces.
        // Coalescing alone would let both create; the derived id makes them one.
        vi.resetModules();
        const surfaceA = await import("./taskLink");
        vi.resetModules();
        const surfaceB = await import("./taskLink");
        expect(surfaceA.ensureLinkedTimerTask).not.toBe(surfaceB.ensureLinkedTimerTask);
        const created: string[] = [];
        const make = () => ({
            pmTask: pmTask({ id: "ensure-two-surfaces", title: "Shared start" }),
            pmTasks: {},
            tasks: {},
            createTimerTask: vi.fn(async (_title: string, _target: number, id: string) => {
                created.push(id);
                return { id };
            }),
            writeLink: vi.fn(),
        });
        const [a, b] = await Promise.all([
            surfaceA.ensureLinkedTimerTask(make()),
            surfaceB.ensureLinkedTimerTask(make()),
        ]);
        expect(created).toHaveLength(2);
        expect(new Set(created).size).toBe(1);
        expect(a.appTaskId).toBe(b.appTaskId);
        expect(a.appTaskId).toBe(await timerTaskIdForPMTask("ensure-two-surfaces"));
    });
});
