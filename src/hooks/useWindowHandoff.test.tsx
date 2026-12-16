import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useWindowHandoff } from "./useWindowHandoff";
import { timerTaskIdForPMTask } from "../lib/pm/taskLink";
import { makeActiveTimer, makeAppState } from "../test/mockTauri";

const contexts = vi.hoisted(() => ({ app: {} as any, pm: {} as any }));
vi.mock("../state/AppStateContext", () => ({ useAppState: () => contexts.app }));
vi.mock("../state/ProjectManagerContext", () => ({ usePM: () => contexts.pm }));
function backendTask(id: string, name: string, overrides: Record<string, unknown> = {}) {
    return {
        id, name, target_pomodoros: 2, completed_pomodoros: 0,
        created_at: "2026-01-01T05:00:00Z", completed_at: null, break_skips: 0, archived: false,
        ...overrides,
    };
}

beforeEach(() => {
    const state = makeAppState({ timer: makeActiveTimer({ paused: true }) });
    state.tasks = { b: backendTask("b", "Candidate") };
    contexts.app = {
        state,
        resumeTimer: vi.fn().mockResolvedValue(undefined),
        startTaskWork: vi.fn().mockResolvedValue("joined"),
        setActiveTask: vi.fn().mockResolvedValue(undefined),
        createTask: vi.fn(async (title: string) => backendTask("new-b", title)),
    };
    contexts.pm = {
        state: {
            projects: {},
            tasks: {
                candidate: {
                    id: "candidate", appTaskId: "b", title: "Candidate",
                    projectId: null, createdAt: "2026-01-01T00:00:00.000Z", estimatePomos: 2,
                },
            },
        },
        linkFailures: {},
        retryLink: vi.fn(),
        updateTask: vi.fn(),
    };
});
describe("useWindowHandoff", () => {
    it("marks the paused Work resume as a handoff before selecting", async () => {
        const { result } = renderHook(() => useWindowHandoff(vi.fn()));
        await act(async () => { result.current.select("candidate"); });
        expect(contexts.app.resumeTimer).toHaveBeenCalledExactlyOnceWith({ handoff: true });
        expect(contexts.app.startTaskWork).toHaveBeenCalledExactlyOnceWith("b");
    });

    it("awaits resume before joining and finishing the selection", async () => {
        let release!: () => void;
        contexts.app.resumeTimer.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
        const close = vi.fn();
        const { result } = renderHook(() => useWindowHandoff(close));
        await act(async () => { result.current.select("candidate"); });
        expect(contexts.app.resumeTimer).toHaveBeenCalledOnce();
        expect(contexts.app.startTaskWork).not.toHaveBeenCalled();
        await act(async () => { release(); });
        expect(contexts.app.startTaskWork).toHaveBeenCalledWith("b");
        expect(close).toHaveBeenCalledOnce();
    });
    it("cancels a pending create so the task is not handed over", async () => {
        contexts.pm.state.tasks.candidate.appTaskId = undefined;
        contexts.app.state.tasks = {};
        let release!: (value: unknown) => void;
        contexts.app.createTask.mockReturnValue(new Promise((resolve) => { release = resolve; }));
        const close = vi.fn();
        const { result } = renderHook(() => useWindowHandoff(close));
        await act(async () => { result.current.select("candidate"); });
        expect(result.current.busyTaskId).toBe("candidate");
        expect(contexts.app.createTask).toHaveBeenCalledOnce();
        act(() => result.current.cancel());
        await act(async () => { release(backendTask("new-b", "Candidate")); });
        await waitFor(() => expect(result.current.busyTaskId).toBeNull());
        expect(contexts.app.startTaskWork).not.toHaveBeenCalled();
        expect(close).not.toHaveBeenCalled();
    });
    it("links and starts a unique matching timer Task without creating another", async () => {
        contexts.pm.state.tasks.candidate.appTaskId = undefined;
        contexts.app.state.tasks = { match: backendTask("match", "Candidate") };
        const close = vi.fn();
        const { result } = renderHook(() => useWindowHandoff(close));
        await act(async () => { result.current.select("candidate"); });
        await waitFor(() => expect(contexts.app.startTaskWork).toHaveBeenCalledWith("match"));
        expect(contexts.app.createTask).not.toHaveBeenCalled();
        expect(contexts.pm.updateTask).toHaveBeenCalledWith("candidate", { appTaskId: "match" });
        expect(close).toHaveBeenCalledOnce();
    });
    it("creates one timer Task and starts it when an unlinked task has no match", async () => {
        contexts.pm.state.tasks.candidate.appTaskId = undefined;
        contexts.app.state.tasks = {};
        const close = vi.fn();
        const { result } = renderHook(() => useWindowHandoff(close));
        await act(async () => { result.current.select("candidate"); });
        await waitFor(() => expect(contexts.app.startTaskWork).toHaveBeenCalledWith("new-b"));
        expect(contexts.app.createTask).toHaveBeenCalledExactlyOnceWith("Candidate", 2, await timerTaskIdForPMTask("candidate"));
        expect(contexts.pm.updateTask).toHaveBeenCalledWith("candidate", { appTaskId: "new-b" });
        expect(close).toHaveBeenCalledOnce();
    });
    it("ignores a second selection while a start is in flight", async () => {
        contexts.pm.state.tasks.candidate.appTaskId = undefined;
        contexts.app.state.tasks = {};
        let release!: (value: unknown) => void;
        contexts.app.createTask.mockReturnValue(new Promise((resolve) => { release = resolve; }));
        const { result } = renderHook(() => useWindowHandoff(vi.fn()));
        await act(async () => { result.current.select("candidate"); result.current.select("candidate"); });
        expect(contexts.app.createTask).toHaveBeenCalledOnce();
        await act(async () => { release(backendTask("new-b", "Candidate")); });
    });
    it("does not hand over after dismissal during an awaited resume", async () => {
        let release!: () => void;
        contexts.app.resumeTimer.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
        const close = vi.fn();
        const { result } = renderHook(() => useWindowHandoff(close));
        await act(async () => { result.current.select("candidate"); });
        act(() => result.current.cancel());
        await act(async () => { release(); });
        expect(contexts.app.startTaskWork).not.toHaveBeenCalled();
        expect(close).not.toHaveBeenCalled();
    });
});


it.each(["Done", "Blocked", "archived", "waiting", "project", "backend-completed", "backend-archived"])("revalidates %s eligibility after an awaited resume", async (kind) => {
    let release!: () => void;
    contexts.app.resumeTimer.mockReturnValue(new Promise<void>(r => { release = r; }));
    const { result, rerender } = renderHook(() => useWindowHandoff(vi.fn()));
    await act(async () => { result.current.select("candidate"); });
    const task = contexts.pm.state.tasks.candidate;
    if (kind === "Done" || kind === "Blocked") task.status = kind;
    if (kind === "archived") task.isArchived = true;
    if (kind === "waiting") task.waiting = { type: "agent", since: new Date().toISOString() };
    if (kind === "project") { task.projectId = "p"; contexts.pm.state.projects.p = { workableDays: [(new Date().getDay() + 1) % 7] }; }
    if (kind.startsWith("backend")) contexts.app.state.tasks.b = { completed_at: kind === "backend-completed" ? new Date().toISOString() : null, archived: kind === "backend-archived" };
    rerender();
    await act(async () => { release(); });
    expect(contexts.app.startTaskWork).not.toHaveBeenCalled();
    expect(result.current.error).toMatch(/no longer eligible/i);
    expect(result.current.busyTaskId).toBeNull();
});

it("revalidates an unlinked task after its timer Task is prepared", async () => {
    contexts.pm.state.tasks.candidate.appTaskId = undefined;
    contexts.app.state.tasks = {};
    let release!: (value: unknown) => void;
    contexts.app.createTask.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    const { result } = renderHook(() => useWindowHandoff(vi.fn()));
    await act(async () => { result.current.select("candidate"); });
    contexts.pm.state.tasks.candidate.status = "Done";
    await act(async () => { release(backendTask("new-b", "Candidate")); });
    await waitFor(() => expect(result.current.busyTaskId).toBeNull());
    expect(contexts.app.startTaskWork).not.toHaveBeenCalled();
    expect(result.current.error).toMatch(/no longer eligible/i);
});
