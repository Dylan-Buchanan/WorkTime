import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { ProjectManagerProvider, usePM } from "./ProjectManagerContext";
import { AppStateProvider, useAppState } from "./AppStateContext";
import { SyncProvider } from "./SyncContext";
import { TauriCloseProvider } from "./TauriCloseContext";
import StateSyncBridge from "./StateSyncBridge";
import { DataProvider } from "./DataContext";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import type { SyncOptions, SyncResult } from "../lib/data/DataAccess";
import { stagingKey } from "../lib/data/staging/LocalStagingStore";
import { makeActiveTimer, makeAppState } from "../test/mockTauri";
import type { PMTask, Task, TaskPriority, TaskStatus } from "./types";
import { TaskInspector } from "../components/ProjectManager/TaskInspector";
import { timerTaskIdForPMTask } from "../lib/pm/taskLink";

const OWNER = "owner-1";

function PMProbe({ onCreated }: { onCreated?: (task: PMTask) => void }) {
    const { state, createProject, createTask, quickAddParse } = usePM();
    return <div>
        <div data-testid="project-count">{Object.keys(state.projects).length}</div>
        <div data-testid="task-count">{Object.keys(state.tasks).length}</div>
        <div data-testid="hydrated">{state.meta.initializedAt.length > 0 ? "yes" : "no"}</div>
        <button onClick={() => { const project = createProject("Alpha"); void createTask("First task", { projectId: project.id }); }}>add</button>
        <button onClick={async () => {
            const task = await createTask("Quick task", { ...quickAddParse("Quick task #dev 2p").task });
            onCreated?.(task);
        }}>quick</button>
    </div>;
}

function BridgeProbe() {
    const { state, updateTask, deleteProject } = usePM();
    return <div>
        <div data-testid="pm-task-count">{Object.keys(state.tasks).length}</div>
        <div data-testid="pm-task-estimate">{state.tasks.pt1?.estimatePomos}</div>
        <button onClick={() => deleteProject("p1")}>delete-project</button>
        <button onClick={() => updateTask("pt1", { estimatePomos: 8 })}>estimate-8</button>
    </div>;
}

function wrap(data: InMemoryDataAccess, children: React.ReactNode) {
    return (
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId={OWNER}>
                    <AppStateProvider>
                        <ProjectManagerProvider><StateSyncBridge />{children}</ProjectManagerProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>
    );
}

function wrapWithoutBridge(data: InMemoryDataAccess, children: React.ReactNode) {
    return (
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId={OWNER}>
                    <AppStateProvider>
                        <ProjectManagerProvider>{children}</ProjectManagerProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>
    );
}

function serverState(projectIds: string[]) {
    const projects: Record<string, any> = {};
    projectIds.forEach((id) => {
        projects[id] = { id, name: id.toUpperCase(), color: "#fff", isArchived: false, sortOrder: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };
    });
    return { projects, tasks: {}, meta: { initializedAt: "2026-01-01T00:00:00Z" } };
}

function makePMTask(overrides: Partial<PMTask>): PMTask {
    return {
        id: "pt",
        title: "Task",
        projectId: null,
        status: "Backlog" as TaskStatus,
        priority: "Medium" as TaskPriority,
        timeSpentMinutes: 0,
        workedPomos: 0,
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

type WorkStartControls = { pm: ReturnType<typeof usePM>; app: ReturnType<typeof useAppState> };

function WorkStartProbe({ onChange }: { onChange: (controls: WorkStartControls) => void }) {
    const pm = usePM();
    const app = useAppState();
    useLayoutEffect(() => onChange({ pm, app }), [pm, app, onChange]);
    return <div data-testid="work-start-status">{pm.state.tasks.pt1?.status ?? "missing"}</div>;
}

function InspectorLocation() {
    return <div data-testid="inspector-location">{useLocation().pathname}</div>;
}

async function renderWorkStart(data: InMemoryDataAccess, options: { withoutBridge?: boolean; inspector?: boolean } = {}) {
    let current!: WorkStartControls;
    const children = <>
        <WorkStartProbe onChange={(value) => { current = value; }} />
        {options.inspector && <MemoryRouter initialEntries={["/projects"]}><TaskInspector /><InspectorLocation /></MemoryRouter>}
    </>;
    const view = render(options.withoutBridge ? wrapWithoutBridge(data, children) : wrap(data, children));
    await waitFor(() => {
        expect(current.app.state).not.toBeNull();
        expect(current.pm.state.meta.initializedAt).toBe("2026-01-01T00:00:00Z");
    });
    return { ...view, get current() { return current; } };
}

function workStartBackend(patch: Partial<Task> = {}): Task {
    return { id: "bt1", name: "Work task", target_pomodoros: 4, completed_pomodoros: 0,
        created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false, ...patch };
}

async function workStartData(status: TaskStatus = "Backlog") {
    const data = new InMemoryDataAccess(makeAppState({ tasks: { bt1: workStartBackend() }, active_task: "bt1" }));
    await data.savePMState({ projects: {}, tasks: { pt1: makePMTask({ id: "pt1", title: "Work task", appTaskId: "bt1", status, estimatePomos: 4 }) }, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
    return data;
}

/**
 * In-memory DataAccess that reports uninitialized until the first sync, so the
 * PM save effect's `initialized` gate can be exercised in isolation.
 */
class UninitializedDataAccess extends InMemoryDataAccess {
    private bootstrapped = false;
    override isInitialized(): boolean {
        return this.bootstrapped;
    }
    override async sync(options: SyncOptions): Promise<SyncResult> {
        this.bootstrapped = true;
        return super.sync(options);
    }
}

class DelayedReloadDataAccess extends InMemoryDataAccess {
    loadCalls = 0;
    releaseReload!: () => void;
    private readonly reloadGate = new Promise<void>((resolve) => {
        this.releaseReload = resolve;
    });

    override async loadPMState() {
        const call = ++this.loadCalls;
        const snapshot = await super.loadPMState();
        if (call === 2) await this.reloadGate;
        return snapshot;
    }
}

beforeEach(() => localStorage.clear());

it("creates and restores a PM task in isolation without timer transition events", async () => {
    const data = await workStartData();
    await data.startWorkTimer();
    const original = structuredClone(data.store.state.timer);
    const restore = vi.spyOn(data, "setActiveTask");
    const view = await renderWorkStart(data, { withoutBridge: true });
    const listener = vi.fn();
    const unsubscribe = view.current.app.subscribeTimerTransitions(listener);
    await act(async () => { await view.current.pm.createTask("Another task"); });
    expect(restore).toHaveBeenCalledWith("bt1");
    expect(view.current.app.state?.timer).toEqual(original);
    expect(Object.values(view.current.pm.state.tasks).some(task => task.title === "Another task")).toBe(true);
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
});

/** Waits for the mount-time PM reads (hydration + staged reload) to settle. */
async function waitForPMSettled(loadSpy: ReturnType<typeof vi.spyOn>) {
    await waitFor(() => expect(loadSpy).toHaveBeenCalledTimes(2));
}

describe("ProjectManagerContext completion stamps", () => {
    it("stamps updateTask Done, preserves title edits and reopening, and restamps re-completion", async () => {
        const data = await workStartData();
        const view = await renderWorkStart(data, { withoutBridge: true });
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(new Date("2026-08-12T08:00:00Z"));
            await act(async () => view.current.pm.updateTask("pt1", { status: "Done" }));
            const first = view.current.pm.state.tasks.pt1.completedAt;
            expect(first).toBe("2026-08-12T08:00:00.000Z");
            expect(view.current.pm.state.tasks.pt1.updatedAt).toBe(first);
            vi.setSystemTime(new Date("2026-08-12T09:00:00Z"));
            await act(async () => view.current.pm.updateTask("pt1", { title: "Edited Done task" }));
            expect(view.current.pm.state.tasks.pt1.completedAt).toBe(first);
            await act(async () => view.current.pm.updateTask("pt1", { status: "Backlog" }));
            expect(view.current.pm.state.tasks.pt1.completedAt).toBe(first);
            await act(async () => view.current.pm.updateTask("pt1", { status: "Done" }));
            expect(view.current.pm.state.tasks.pt1.completedAt).toBe("2026-08-12T09:00:00.000Z");
            await waitFor(async () => expect((await data.loadPMState())?.tasks.pt1.completedAt).toBe("2026-08-12T09:00:00.000Z"));
        } finally { vi.useRealTimers(); }
    });

    it("stamps only the moving task on moveTaskToStatus into Done", async () => {
        const data = await workStartData();
        const seed = (await data.loadPMState())!;
        await data.savePMState({ ...seed, tasks: { ...seed.tasks, legacy: makePMTask({ id: "legacy", status: "Done" }) } });
        const view = await renderWorkStart(data, { withoutBridge: true });
        await act(async () => view.current.pm.moveTaskToStatus("pt1", "Done", 0));
        const moving = view.current.pm.state.tasks.pt1;
        expect(moving.status).toBe("Done");
        expect(moving.completedAt).toBe(moving.updatedAt);
        expect(Number.isNaN(Date.parse(moving.completedAt!))).toBe(false);
        expect(view.current.pm.state.tasks.legacy.completedAt).toBeUndefined();
    });

    it("keeps an explicit completedAt in the updateTask patch", async () => {
        const view = await renderWorkStart(await workStartData(), { withoutBridge: true });
        const completedAt = "2026-08-11T20:00:00.000Z";
        await act(async () => view.current.pm.updateTask("pt1", { status: "Done", completedAt }));
        expect(view.current.pm.state.tasks.pt1.completedAt).toBe(completedAt);
    });

    it.each([undefined, "2026-08-11T20:00:00.000Z"])("stamps newly created Done tasks with caller stamp %s", async (completedAt) => {
        const view = await renderWorkStart(await workStartData(), { withoutBridge: true });
        await act(async () => { await view.current.pm.createTask("Created Done", { status: "Done", completedAt }); });
        const stored = Object.values(view.current.pm.state.tasks).find((task) => task.title === "Created Done")!;
        expect(stored.status).toBe("Done");
        expect(stored.completedAt).toBe(completedAt ?? stored.updatedAt);
    });

    it.each([undefined, "2026-08-11T20:00:00.000Z"])("stamps the linked-dedupe creation branch with caller stamp %s", async (completedAt) => {
        const data = await workStartData();
        const view = await renderWorkStart(data, { withoutBridge: true });
        const original = data.createTask.bind(data);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        let backendId!: string;
        const create = vi.spyOn(data, "createTask").mockImplementation(async (...args) => {
            const result = await original(...args);
            backendId = result.value.id;
            await gate;
            return result;
        });
        let pending!: Promise<PMTask>;
        act(() => { pending = view.current.pm.createTask("Deduped Done", { status: "Done", completedAt }); });
        await waitFor(() => expect(create).toHaveBeenCalledOnce());
        await waitFor(() => expect(backendId).toBeTruthy());
        await act(async () => { view.current.pm.ensureMetadataForAppTask(backendId, { title: "Bridge metadata" }); });
        await act(async () => { release(); await pending; });
        const matches = Object.values(view.current.pm.state.tasks).filter((task) => task.appTaskId === backendId);
        expect(matches).toHaveLength(1);
        expect(matches[0].title).toBe("Deduped Done");
        expect(matches[0].status).toBe("Done");
        expect(matches[0].completedAt).toBe(completedAt ?? matches[0].updatedAt);
    });

    it("mirrors the backend completion timestamp into PM state", async () => {
        const data = await workStartData();
        const completedAt = "2026-08-12T08:00:00.000Z";
        data.store.state.tasks.bt1.completed_at = completedAt;
        const view = await renderWorkStart(data);
        await waitFor(() => expect(view.current.pm.state.tasks.pt1).toMatchObject({ status: "Done", completedAt }));
    });
});

describe("ProjectManagerContext", () => {
    it("hydrates a default state and persists only the local UI slice", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <PMProbe />));
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        // The rendered default shows the General project; the UI slice is saved
        // locally while the server slice is never seeded from a null remote.
        expect(JSON.parse(localStorage.getItem("pm_state_v1")!).ui).toBeTruthy();
        expect(Number(screen.getByTestId("project-count").textContent)).toBeGreaterThan(0);
        expect(await data.loadPMState()).toBeNull();
    });

    it("restores only UI from legacy localStorage while server slices come from DataAccess", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        localStorage.setItem("pm_state_v1", JSON.stringify({ projects: { old: { name: "Old" } }, ui: { search: "saved" } }));
        render(wrap(data, <PMProbe />));
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        expect(JSON.parse(localStorage.getItem("pm_state_v1")!).ui.search).toBe("saved");
        // Legacy localStorage projects are ignored; no server slice is staged.
        expect(await data.loadPMState()).toBeNull();
        expect(Number(screen.getByTestId("project-count").textContent)).toBe(1);
    });

    it("stages PM edits locally and immediately with no debounce and no sync", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const saveSpy = vi.spyOn(data, "savePMState");
        const loadSpy = vi.spyOn(data, "loadPMState");
        render(wrap(data, <PMProbe />));
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        await waitForPMSettled(loadSpy);
        const syncBefore = data.syncCalls.length;
        saveSpy.mockClear();
        await act(async () => screen.getByText("add").click());
        // The local stage happens inside the same act: no 750ms debounce timer.
        expect(saveSpy).toHaveBeenCalled();
        expect(await data.loadPMState()).not.toBeNull();
        // PM edits never trigger a sync; only SyncProvider's bootstrap exists.
        expect(data.syncCalls.length).toBe(syncBefore);
        expect(data.syncCalls.filter((c) => c.reason === "bridge")).toHaveLength(0);
    });

    it("keeps a failed PM save in memory across an unrelated revision", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const loadSpy = vi.spyOn(data, "loadPMState");
        const saveSpy = vi.spyOn(data, "savePMState");
        render(wrap(data, <PMProbe />));
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        await waitForPMSettled(loadSpy);

        saveSpy.mockRejectedValueOnce(new Error("quota"));
        await act(async () => screen.getByText("add").click());
        await waitFor(() => expect(screen.getByTestId("task-count")).toHaveTextContent("1"));

        await act(async () => {
            await data.updateSettings({ ...data.store.state.settings, work_minutes: 30 });
        });
        expect(screen.getByTestId("task-count")).toHaveTextContent("1");
    });

    it("mounts without saving and deletes only the Project", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const task = makePMTask({ id: "pt1", projectId: "p1", estimatePomos: 4 });
        await data.savePMState({ ...serverState(["p1"]), tasks: { pt1: task } });
        const save = vi.spyOn(data, "savePMState");
        render(wrapWithoutBridge(data, <BridgeProbe />));
        await waitFor(() => expect(screen.getByTestId("pm-task-estimate")).toHaveTextContent("4"));
        expect(save).not.toHaveBeenCalled();
        await act(async () => screen.getByText("delete-project").click());
        expect((await data.loadPMState())?.tasks.pt1).toEqual(JSON.parse(JSON.stringify(task)));
        expect(Object.keys((await data.loadPMState())!.projects)).toHaveLength(0);
    });

    it("does not resurrect an unrelated Task deleted during an unsaved edit", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const task = makePMTask({ id: "pt1", projectId: "p1", estimatePomos: 4 });
        const board = { ...serverState(["p1"]), tasks: { pt1: task } };
        await data.savePMState({ ...board, tasks: { ...board.tasks, gone: makePMTask({ id: "gone" }) } });
        render(wrapWithoutBridge(data, <BridgeProbe />));
        await waitFor(() => expect(screen.getByTestId("pm-task-estimate")).toHaveTextContent("4"));
        vi.spyOn(data, "savePMState").mockRejectedValueOnce(new Error("quota"));
        await act(async () => screen.getByText("estimate-8").click());
        await act(async () => { await data.savePMState(board); });
        await waitFor(async () => expect((await data.loadPMState())?.tasks.pt1.estimatePomos).toBe(8));
        expect((await data.loadPMState())?.tasks.gone).toBeUndefined();
    });

    it("keeps a local PM edit when a stale staged reload finishes", async () => {
        const data = new DelayedReloadDataAccess(makeAppState());
        await data.savePMState({
            ...serverState(["p1"]),
            tasks: { pt1: makePMTask({ id: "pt1", projectId: "p1", estimatePomos: 4 }) },
        });
        render(wrapWithoutBridge(data, <BridgeProbe />));
        await waitFor(() => expect(screen.getByTestId("pm-task-estimate")).toHaveTextContent("4"));
        await waitFor(() => expect(data.loadCalls).toBe(2));

        await act(async () => screen.getByText("estimate-8").click());
        expect(screen.getByTestId("pm-task-estimate")).toHaveTextContent("8");

        await act(async () => {
            data.releaseReload();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(screen.getByTestId("pm-task-estimate")).toHaveTextContent("8");
        expect((await data.loadPMState())?.tasks.pt1?.estimatePomos).toBe(8);
    });

    it("does not seed a default PM state before a successful bootstrap pull", async () => {
        const data = new UninitializedDataAccess(makeAppState());
        const saveSpy = vi.spyOn(data, "savePMState");
        render(wrap(data, <PMProbe />));
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        // The default renders but is never staged: hydration does not seed, and
        // the save effect is gated until the store bootstrap initializes.
        expect(saveSpy).not.toHaveBeenCalled();
        expect(await data.loadPMState()).toBeNull();
    });

    it("createProject and createTask update state", async () => {
        const data = new InMemoryDataAccess(makeAppState(), { createTaskId: () => "app-task" });
        const loadSpy = vi.spyOn(data, "loadPMState");
        render(wrap(data, <PMProbe />));
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        await waitForPMSettled(loadSpy);
        await act(async () => screen.getByText("add").click());
        await waitFor(() => expect(Number(screen.getByTestId("task-count").textContent)).toBeGreaterThan(0));
    });

    it("creates a task through the General project fallback", async () => {
        const data = new InMemoryDataAccess(makeAppState(), { createTaskId: () => "app-task" });
        await data.savePMState(serverState([]));
        const loadSpy = vi.spyOn(data, "loadPMState");
        const onCreated = vi.fn();
        render(wrap(data, <PMProbe onCreated={onCreated} />));
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        await waitForPMSettled(loadSpy);
        expect(screen.getByTestId("project-count")).toHaveTextContent("0");
        await act(async () => screen.getByText("quick").click());
        expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: expect.any(String) }));
        await waitFor(() => expect(screen.getByTestId("project-count")).toHaveTextContent("1"));
        expect(Object.values((await data.loadPMState())!.projects)[0].name).toBe("General");
        await waitFor(() => expect(Number(screen.getByTestId("task-count").textContent)).toBeGreaterThan(0));
    });
});

function SnapshotProbe() {
    const {
        state,
        captureAgentSnapshot,
        getAgentSnapshot,
        revertAgentSnapshot,
        updateTask,
    } = usePM();
    const [confirmationToken, setConfirmationToken] = useState<string>();
    const [result, setResult] = useState("none");
    const current = state.tasks.pt1;
    return <div>
        <div data-testid="snapshot-title">{current?.title ?? "missing"}</div>
        <div data-testid="snapshot-result">{result}</div>
        <div data-testid="stored-snapshot">{getAgentSnapshot()?.projectId ?? "none"}</div>
        <button onClick={() => { captureAgentSnapshot(); setResult("captured"); }}>capture-snapshot</button>
        <button onClick={() => updateTask("pt1", { title: "Changed" })}>change-snapshot-task</button>
        <button onClick={() => {
            const next = revertAgentSnapshot();
            setResult(next.status);
            if (next.status === "conflicts") setConfirmationToken(next.confirmationToken);
        }}>preview-revert</button>
        <button onClick={() => setResult(revertAgentSnapshot(confirmationToken).status)}>confirm-revert</button>
    </div>;
}

describe("ProjectManagerContext agent snapshot revert", () => {
    it("surfaces timestamp conflicts before restoring through the staged PM state", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState({
            projects: serverState(["p1"]).projects,
            tasks: { pt1: makePMTask({ id: "pt1", title: "Original", projectId: "p1" }) },
            meta: { initializedAt: "2026-01-01T00:00:00Z" },
        });
        render(wrapWithoutBridge(data, <SnapshotProbe />));
        await waitFor(() => expect(screen.getByTestId("snapshot-title")).toHaveTextContent("Original"));

        await act(async () => screen.getByText("capture-snapshot").click());
        expect(screen.getByTestId("stored-snapshot")).toHaveTextContent("p1");
        expect(localStorage.getItem("worktime:agent:projectSnapshot:v1")).not.toBeNull();

        await act(async () => screen.getByText("change-snapshot-task").click());
        expect(screen.getByTestId("snapshot-title")).toHaveTextContent("Changed");
        await act(async () => screen.getByText("preview-revert").click());
        expect(screen.getByTestId("snapshot-result")).toHaveTextContent("conflicts");
        expect(screen.getByTestId("snapshot-title")).toHaveTextContent("Changed");

        await act(async () => screen.getByText("confirm-revert").click());
        expect(screen.getByTestId("snapshot-result")).toHaveTextContent("reverted");
        expect(screen.getByTestId("snapshot-title")).toHaveTextContent("Original");
        await waitFor(async () => expect((await data.loadPMState())?.tasks.pt1?.title).toBe("Original"));
    });
});

function SelectionProbe() {
    const { state } = usePM();
    return <div>
        <div data-testid="hydrated">{state.meta.initializedAt.length > 0 ? "yes" : "no"}</div>
        <div data-testid="selected">{state.ui.selectedProjectIds.join(",")}</div>
        <div data-testid="search">{state.ui.search}</div>
    </div>;
}

describe("ProjectManagerContext server selection reconciliation", () => {
    it("drops local selections absent from the server and keeps the rest", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(serverState(["p1", "p2"]));
        localStorage.setItem("pm_state_v1", JSON.stringify({ ui: { selectedProjectIds: ["ghost", "p2"], search: "keep" } }));
        render(
            <TauriCloseProvider>
                <DataProvider dataAccess={data}>
                    <SyncProvider ownerId={OWNER}>
                        <AppStateProvider><ProjectManagerProvider><SelectionProbe /></ProjectManagerProvider></AppStateProvider>
                    </SyncProvider>
                </DataProvider>
            </TauriCloseProvider>,
        );
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        expect(screen.getByTestId("selected").textContent).toBe("p2");
        expect(screen.getByTestId("search").textContent).toBe("keep");
    });

    it("falls back to the first server project when every selection is gone", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(serverState(["p1", "p2"]));
        localStorage.setItem("pm_state_v1", JSON.stringify({ ui: { selectedProjectIds: ["ghost"] } }));
        render(
            <TauriCloseProvider>
                <DataProvider dataAccess={data}>
                    <SyncProvider ownerId={OWNER}>
                        <AppStateProvider><ProjectManagerProvider><SelectionProbe /></ProjectManagerProvider></AppStateProvider>
                    </SyncProvider>
                </DataProvider>
            </TauriCloseProvider>,
        );
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        expect(screen.getByTestId("selected").textContent).toBe("p1");
    });
});

describe("ProjectManagerContext reload and lifecycle", () => {
    it("does not restage a suppress-once reload from a storage/sync revision", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(serverState(["p1"]));
        render(wrap(data, <PMProbe />));
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        const saveSpy = vi.spyOn(data, "savePMState");
        await data.savePMState(serverState(["p1", "p2"]));
        saveSpy.mockClear();
        act(() => {
            window.dispatchEvent(new StorageEvent("storage", { key: stagingKey(OWNER), newValue: "{}" }));
        });
        await waitFor(() => expect(screen.getByTestId("project-count")).toHaveTextContent("2"));
        // The reloaded slice is never written back into the store.
        expect(saveSpy).not.toHaveBeenCalled();
    });

    it("reloads the PM view after a storage/sync revision", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(serverState(["p1", "p2", "p3"]));
        render(wrap(data, <PMProbe />));
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        expect(screen.getByTestId("project-count")).toHaveTextContent("3");
        await data.savePMState(serverState(["p1"]));
        act(() => {
            window.dispatchEvent(new StorageEvent("storage", { key: stagingKey(OWNER), newValue: "{}" }));
        });
        await waitFor(() => expect(screen.getByTestId("project-count")).toHaveTextContent("1"));
    });

    it("does not read or write PM state on window focus or visibility", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const loadSpy = vi.spyOn(data, "loadPMState");
        const saveSpy = vi.spyOn(data, "savePMState");
        render(wrap(data, <PMProbe />));
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        // Wait for hydration + the post-hydration staged reload to settle so a
        // mount-time read never lands after the clear below.
        await waitForPMSettled(loadSpy);
        loadSpy.mockClear();
        saveSpy.mockClear();
        act(() => window.dispatchEvent(new Event("focus")));
        act(() => document.dispatchEvent(new Event("visibilitychange")));
        // SyncProvider owns lifecycle triggers; PM registers no own listeners,
        // so neither a PM read nor a PM write happens on focus.
        expect(loadSpy).not.toHaveBeenCalled();
        expect(saveSpy).not.toHaveBeenCalled();
    });

    it("preserves the staged PM slice across an app reset", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(serverState(["p1"]));
        const before = await data.loadPMState();
        await data.resetAppState();
        expect(await data.loadPMState()).toEqual(before);
    });
});

function MoveProbe() {
    const { state, moveTaskToStatus, reorderTasks } = usePM();
    const order = (status: TaskStatus) =>
        Object.values(state.tasks)
            .filter((t) => t.status === status)
            .sort((a, b) => a.sortOrder - b.sortOrder)
            .map((t) => t.id)
            .join(",");
    return <div>
        <div data-testid="backlog-order">{order("Backlog")}</div>
        <div data-testid="next-order">{order("Next")}</div>
        <div data-testid="done-order">{order("Done")}</div>
        <button onClick={() => moveTaskToStatus("t2", "Done", 1)}>move-t2-done</button>
        <button onClick={() => moveTaskToStatus("t1", "Next", 1)}>move-t1-next</button>
        <button onClick={() => moveTaskToStatus("t4", "Backlog")}>move-t4-backlog</button>
        <button onClick={() => reorderTasks(["t3", "t1", "t2"], "Backlog")}>reorder-backlog</button>
    </div>;
}

function boardSeed() {
    return {
        projects: serverState(["p1"]).projects,
        tasks: {
            t1: makePMTask({ id: "t1", title: "A", projectId: "p1", status: "Backlog", sortOrder: 0 }),
            t2: makePMTask({ id: "t2", title: "B", projectId: "p1", status: "Backlog", sortOrder: 1 }),
            t3: makePMTask({ id: "t3", title: "C", projectId: "p1", status: "Backlog", sortOrder: 2 }),
            t4: makePMTask({ id: "t4", title: "D", projectId: "p1", status: "Next", sortOrder: 0 }),
            t5: makePMTask({ id: "t5", title: "E", projectId: "p1", status: "Next", sortOrder: 1 }),
            t6: makePMTask({ id: "t6", title: "F", projectId: "p1", status: "Done", sortOrder: 0 }),
            t7: makePMTask({ id: "t7", title: "G", projectId: "p1", status: "Done", sortOrder: 1 }),
        },
        meta: { initializedAt: "2026-01-01T00:00:00Z" },
    };
}

describe("ProjectManagerContext board ordering persistence", () => {
    it("moveTaskToStatus inserts at a target index and persists sibling ordering", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(boardSeed());
        render(wrapWithoutBridge(data, <MoveProbe />));
        await waitFor(() => expect(screen.getByTestId("backlog-order")).toHaveTextContent("t1,t2,t3"));

        await act(async () => screen.getByText("move-t2-done").click());

        // In-memory order reflects the cross-column move at index 1, and the
        // source column keeps its relative ordering.
        expect(screen.getByTestId("done-order").textContent).toBe("t6,t2,t7");
        expect(screen.getByTestId("backlog-order").textContent).toBe("t1,t3");
        // The recomputed sibling ordering is persisted, not just the status.
        await waitFor(async () => {
            const persisted = (await data.loadPMState())?.tasks;
            expect(persisted?.t2?.status).toBe("Done");
            expect(persisted?.t2?.sortOrder).toBe(1);
            expect(persisted?.t6?.sortOrder).toBe(0);
            expect(persisted?.t7?.sortOrder).toBe(2);
            expect(persisted?.t1?.sortOrder).toBe(0);
            expect(persisted?.t3?.sortOrder).toBe(2);
        });
    });

    it("moveTaskToStatus honors a middle index in the target column", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(boardSeed());
        render(wrapWithoutBridge(data, <MoveProbe />));
        await waitFor(() => expect(screen.getByTestId("backlog-order")).toHaveTextContent("t1,t2,t3"));

        await act(async () => screen.getByText("move-t1-next").click());

        expect(screen.getByTestId("next-order").textContent).toBe("t4,t1,t5");
        await waitFor(async () => {
            const persisted = (await data.loadPMState())?.tasks;
            expect(persisted?.t1?.status).toBe("Next");
            expect(persisted?.t1?.sortOrder).toBe(1);
            expect(persisted?.t4?.sortOrder).toBe(0);
            expect(persisted?.t5?.sortOrder).toBe(2);
        });
    });

    it("moveTaskToStatus without an index appends to the target column", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(boardSeed());
        render(wrapWithoutBridge(data, <MoveProbe />));
        await waitFor(() => expect(screen.getByTestId("backlog-order")).toHaveTextContent("t1,t2,t3"));

        await act(async () => screen.getByText("move-t4-backlog").click());

        expect(screen.getByTestId("backlog-order").textContent).toBe("t1,t2,t3,t4");
        await waitFor(async () => {
            const persisted = (await data.loadPMState())?.tasks;
            expect(persisted?.t4?.status).toBe("Backlog");
            expect(persisted?.t4?.sortOrder).toBe(3);
        });
    });

    it("reorderTasks persists within-column ordering", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(boardSeed());
        render(wrapWithoutBridge(data, <MoveProbe />));
        await waitFor(() => expect(screen.getByTestId("backlog-order")).toHaveTextContent("t1,t2,t3"));

        await act(async () => screen.getByText("reorder-backlog").click());

        expect(screen.getByTestId("backlog-order").textContent).toBe("t3,t1,t2");
        await waitFor(async () => {
            const persisted = (await data.loadPMState())?.tasks;
            expect(persisted?.t1?.sortOrder).toBe(1);
            expect(persisted?.t2?.sortOrder).toBe(2);
            expect(persisted?.t3?.sortOrder).toBe(0);
        });
    });
});

describe("ProjectManagerContext Manual order", () => {
    async function orderData(tasks: Record<string, Partial<PMTask>>) {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState({
            projects: {},
            tasks: Object.fromEntries(Object.entries(tasks).map(([id, patch]) => [id, makePMTask({ id, ...patch })])),
            meta: { initializedAt: "2026-01-01T00:00:00Z" },
        });
        return data;
    }

    it("updateTask with a new Status moves the Task to the bottom without renumbering siblings", async () => {
        const data = await orderData({
            moving: { status: "Next", sortOrder: 0, updatedAt: "2026-01-01T00:00:00.000Z" },
            source: { status: "Next", sortOrder: 5, updatedAt: "2026-01-02T00:00:00.000Z" },
            targetStart: { status: "In Progress", sortOrder: 0, updatedAt: "2026-01-03T00:00:00.000Z" },
            targetGap: { status: "In Progress", sortOrder: 7, updatedAt: "2026-01-04T00:00:00.000Z" },
        });
        const view = await renderWorkStart(data, { withoutBridge: true });
        const siblings = ["source", "targetStart", "targetGap"];
        const before = Object.fromEntries(siblings.map((id) => [id, {
            sortOrder: view.current.pm.state.tasks[id].sortOrder,
            updatedAt: view.current.pm.state.tasks[id].updatedAt,
        }]));

        await act(async () => { view.current.pm.updateTask("moving", { status: "In Progress" }); });

        const after = view.current.pm.state.tasks;
        expect(after.moving).toMatchObject({ status: "In Progress", sortOrder: 8 });
        for (const id of siblings) expect(after[id]).toMatchObject(before[id]);
        await waitFor(async () => {
            const persisted = (await data.loadPMState())?.tasks;
            expect(persisted?.moving).toMatchObject({ status: "In Progress", sortOrder: 8 });
            for (const id of siblings) expect(persisted?.[id]).toMatchObject(before[id]);
        });
    });

    it("updateTask with the same Status or without a Status keeps sortOrder", async () => {
        const data = await orderData({
            moving: { status: "Next", sortOrder: 3, updatedAt: "2026-01-01T00:00:00.000Z" },
            sibling: { status: "Next", sortOrder: 8, updatedAt: "2026-01-02T00:00:00.000Z" },
        });
        const view = await renderWorkStart(data, { withoutBridge: true });

        await act(async () => { view.current.pm.updateTask("moving", { status: "Next" }); });
        expect(view.current.pm.state.tasks.moving.sortOrder).toBe(3);

        await act(async () => { view.current.pm.updateTask("moving", { title: "Renamed" }); });
        expect(view.current.pm.state.tasks.moving.sortOrder).toBe(3);
        await waitFor(async () => expect((await data.loadPMState())?.tasks.moving.sortOrder).toBe(3));
    });

    it("updateTask with both status and sortOrder keeps the given sortOrder", async () => {
        const data = await orderData({
            moving: { status: "Next", sortOrder: 0 },
            sibling: { status: "In Progress", sortOrder: 5, updatedAt: "2026-01-02T00:00:00.000Z" },
        });
        const view = await renderWorkStart(data, { withoutBridge: true });

        await act(async () => { view.current.pm.updateTask("moving", { status: "In Progress", sortOrder: 2 }); });

        expect(view.current.pm.state.tasks.moving).toMatchObject({ status: "In Progress", sortOrder: 2 });
        expect(view.current.pm.state.tasks.sibling).toMatchObject({
            sortOrder: 5,
            updatedAt: "2026-01-02T00:00:00.000Z",
        });
    });

    it("recordWorkStart on a Next Task puts it at the bottom of In Progress", async () => {
        const data = await orderData({
            pt1: { status: "Next", sortOrder: 0, updatedAt: "2026-01-01T00:00:00.000Z" },
            running: { status: "In Progress", sortOrder: 7, updatedAt: "2026-01-02T00:00:00.000Z" },
        });
        const view = await renderWorkStart(data, { withoutBridge: true });
        const at = "2026-11-08T12:00:00.000Z";

        await act(async () => { view.current.pm.recordWorkStart("pt1", at); });

        expect(view.current.pm.state.tasks.pt1).toMatchObject({
            status: "In Progress",
            sortOrder: 8,
            waiting: null,
            updatedAt: at,
        });
        expect(view.current.pm.state.tasks.running).toMatchObject({
            sortOrder: 7,
            updatedAt: "2026-01-02T00:00:00.000Z",
        });
        await waitFor(async () => {
            const persisted = (await data.loadPMState())?.tasks;
            expect(persisted?.pt1).toMatchObject({ status: "In Progress", sortOrder: 8, waiting: null });
            expect(persisted?.running).toMatchObject({ sortOrder: 7, updatedAt: "2026-01-02T00:00:00.000Z" });
        });
    });

    it("recordWorkStart on a Waiting In Progress Task clears Waiting and keeps sortOrder", async () => {
        const since = "2026-11-08T09:00:00.000Z";
        const data = await orderData({
            pt1: {
                status: "In Progress",
                sortOrder: 3,
                waiting: { type: "agent", since },
                updatedAt: "2026-01-01T00:00:00.000Z",
            },
            sibling: { status: "In Progress", sortOrder: 7, updatedAt: "2026-01-02T00:00:00.000Z" },
        });
        const view = await renderWorkStart(data, { withoutBridge: true });
        const at = "2026-11-08T12:00:00.000Z";

        await act(async () => { view.current.pm.recordWorkStart("pt1", at); });

        expect(view.current.pm.state.tasks.pt1).toMatchObject({
            status: "In Progress",
            sortOrder: 3,
            waiting: null,
            updatedAt: at,
        });
        expect(view.current.pm.state.tasks.sibling).toMatchObject({
            sortOrder: 7,
            updatedAt: "2026-01-02T00:00:00.000Z",
        });
    });

    it("createTask in a column with positions 0 and 7 gets 8", async () => {
        const data = await orderData({
            zero: { status: "Next", sortOrder: 0 },
            seven: { status: "Next", sortOrder: 7 },
        });
        const view = await renderWorkStart(data, { withoutBridge: true });

        await act(async () => { await view.current.pm.createTask("New Next Task", { status: "Next" }); });

        const created = Object.values(view.current.pm.state.tasks).find((task) => task.title === "New Next Task");
        expect(created).toMatchObject({ status: "Next", sortOrder: 8 });
        await waitFor(async () => {
            const persisted = Object.values((await data.loadPMState())?.tasks ?? {}).find((task) => task.title === "New Next Task");
            expect(persisted).toMatchObject({ status: "Next", sortOrder: 8 });
        });
    });

    it("moveTaskToStatus with tied siblings inserts at the index shown on the board", async () => {
        const data = await orderData({
            moving: { status: "Next", sortOrder: 0 },
            late: { status: "In Progress", sortOrder: 0, createdAt: "2026-01-02T00:00:00.000Z" },
            early: { status: "In Progress", sortOrder: 0, createdAt: "2026-01-01T00:00:00.000Z" },
        });
        const view = await renderWorkStart(data, { withoutBridge: true });

        await act(async () => { view.current.pm.moveTaskToStatus("moving", "In Progress", 1); });

        const after = view.current.pm.state.tasks;
        expect(after.moving).toMatchObject({ status: "In Progress", sortOrder: 1 });
        expect(after.early.sortOrder).toBe(0);
        expect(after.late.sortOrder).toBe(2);
        await waitFor(async () => {
            const persisted = (await data.loadPMState())?.tasks;
            expect(persisted?.moving).toMatchObject({ status: "In Progress", sortOrder: 1 });
            expect(persisted?.early.sortOrder).toBe(0);
            expect(persisted?.late.sortOrder).toBe(2);
        });
    });
});

describe("ProjectManagerContext waiting flag", () => {
    function WaitingProbe() {
        const { state, updateTask, archiveTask, moveTaskToStatus } = usePM();
        const snapshot = Object.fromEntries(
            Object.values(state.tasks).map((task) => [
                task.id,
                { status: task.status, isArchived: task.isArchived, waiting: task.waiting ?? null },
            ]),
        );
        return <div>
            <div data-testid="waiting-state">{JSON.stringify(snapshot)}</div>
            <button onClick={() => updateTask("pt1", { status: "Done" })}>done-pt1</button>
            <button onClick={() => archiveTask("pt2")}>archive-pt2</button>
            <button onClick={() => updateTask("pt3", { isArchived: true })}>archive-patch-pt3</button>
            <button onClick={() => moveTaskToStatus("pt4", "Done")}>move-done-pt4</button>
            <button onClick={() => updateTask("pt5", { waiting: { type: "agent", since: "2026-11-08T10:00:00.000Z" } })}>set-agent-pt5</button>
            <button onClick={() => updateTask("pt5", { waiting: { type: "person", since: "2026-11-08T10:00:00.000Z" } })}>set-person-pt5</button>
        </div>;
    }

    const since = "2026-11-08T09:00:00.000Z";

    function waitingState() {
        return JSON.parse(screen.getByTestId("waiting-state").textContent || "{}") as Record<string, {
            status: TaskStatus;
            isArchived: boolean;
            waiting: { type: "agent" | "person"; since: string } | null;
        }>;
    }

    function waitingSeed(overrides: Record<string, Partial<PMTask>> = {}) {
        const base: Record<string, Partial<PMTask>> = {
            pt1: { id: "pt1", title: "Done path", waiting: { type: "agent", since } },
            pt2: { id: "pt2", title: "Archive helper", waiting: { type: "agent", since } },
            pt3: { id: "pt3", title: "Archive patch", waiting: { type: "agent", since } },
            pt4: { id: "pt4", title: "Move path", waiting: { type: "agent", since } },
            pt5: { id: "pt5", title: "Persist path" },
        };
        return {
            projects: {},
            tasks: Object.fromEntries(Object.entries({ ...base, ...overrides }).map(([id, patch]) => [id, makePMTask(patch)])),
            meta: { initializedAt: "2026-01-01T00:00:00Z" },
        };
    }

    it("normalizes waiting on load and clears it for Done and archived tasks", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(waitingSeed({
            pt1: { id: "pt1", title: "Done path", status: "Done", waiting: { type: "agent", since } },
            pt2: { id: "pt2", title: "Archive helper", status: "In Progress", isArchived: true, waiting: { type: "person", since } },
            pt3: { id: "pt3", title: "Blocked path", status: "Blocked", waiting: { type: "person", since } },
            pt4: { id: "pt4", title: "Malformed path", waiting: { type: "robot", since } as any },
            pt5: { id: "pt5", title: "Bad since", waiting: { type: "agent", since: "not-a-date" } },
        }));
        render(wrapWithoutBridge(data, <WaitingProbe />));
        await waitFor(() => expect(waitingState().pt1?.status).toBe("Done"));
        const state = waitingState();
        expect(state.pt1.waiting).toBeNull();
        expect(state.pt2.waiting).toBeNull();
        expect(state.pt3).toMatchObject({ status: "Blocked", waiting: { type: "person", since } });
        expect(state.pt4.waiting).toBeNull();
        expect(state.pt5.waiting).toBeNull();
    });

    it("clears waiting immediately on every Done and archive write path", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(waitingSeed());
        render(wrapWithoutBridge(data, <WaitingProbe />));
        await waitFor(() => expect(waitingState().pt1?.waiting).toEqual({ type: "agent", since }));

        await act(async () => screen.getByText("done-pt1").click());
        await act(async () => screen.getByText("archive-pt2").click());
        await act(async () => screen.getByText("archive-patch-pt3").click());
        await act(async () => screen.getByText("move-done-pt4").click());

        const state = waitingState();
        expect(state.pt1).toMatchObject({ status: "Done", waiting: null });
        expect(state.pt2).toMatchObject({ isArchived: true, waiting: null });
        expect(state.pt3).toMatchObject({ isArchived: true, waiting: null });
        expect(state.pt4).toMatchObject({ status: "Done", waiting: null });
        await waitFor(async () => {
            const persisted = (await data.loadPMState())?.tasks;
            expect(persisted?.pt1).toMatchObject({ status: "Done", waiting: null });
            expect(persisted?.pt2).toMatchObject({ isArchived: true, waiting: null });
            expect(persisted?.pt3).toMatchObject({ isArchived: true, waiting: null });
            expect(persisted?.pt4).toMatchObject({ status: "Done", waiting: null });
        });
    });

    it("persists a waiting flag and restores it after a provider reload", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(waitingSeed());
        const first = render(wrapWithoutBridge(data, <WaitingProbe />));
        await waitFor(() => expect(waitingState().pt5?.waiting).toBeNull());

        await act(async () => screen.getByText("set-person-pt5").click());
        expect(waitingState().pt5.waiting).toEqual({ type: "person", since: "2026-11-08T10:00:00.000Z" });
        await waitFor(async () => expect((await data.loadPMState())?.tasks.pt5?.waiting).toEqual({
            type: "person",
            since: "2026-11-08T10:00:00.000Z",
        }));

        first.unmount();
        render(wrapWithoutBridge(data, <WaitingProbe />));
        await waitFor(() => expect(waitingState().pt5?.waiting).toEqual({
            type: "person",
            since: "2026-11-08T10:00:00.000Z",
        }));
    });

    it("switching the waiting type keeps the original since", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(waitingSeed());
        render(wrapWithoutBridge(data, <WaitingProbe />));
        await waitFor(() => expect(waitingState().pt5?.waiting).toBeNull());

        await act(async () => screen.getByText("set-agent-pt5").click());
        await act(async () => screen.getByText("set-person-pt5").click());
        expect(waitingState().pt5.waiting).toEqual({ type: "person", since: "2026-11-08T10:00:00.000Z" });
    });
});

describe("StateSyncBridge", () => {
    it("keeps the link and Edit time when the timer archives a Task after Project Manager reloads", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(serverState([]));
        const create = vi.spyOn(data, "createTask");
        const view = await renderWorkStart(data);
        const completedAt = "2026-01-01T11:00:00Z";
        const linked = makePMTask({
            id: "pt1", title: "Work task", status: "Done", completedAt, estimatePomos: 4, appTaskId: "bt1",
        });
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const fetchState = data.fetchState.bind(data);
        vi.spyOn(data, "fetchState").mockImplementationOnce(async () => {
            const snapshot = await fetchState();
            await gate;
            return snapshot;
        });
        await act(async () => {
            data.store.state.tasks.bt1 = workStartBackend({ completed_at: completedAt, archived: false });
            await data.savePMState({ ...serverState([]), tasks: { pt1: linked } });
        });
        expect(view.current.app.state?.tasks.bt1).toBeUndefined();
        expect(view.current.pm.state.tasks.pt1).toMatchObject({ appTaskId: "bt1", updatedAt: linked.updatedAt });
        await act(async () => { release(); });
        expect(view.current.app.state?.tasks.bt1.archived).toBe(true);
        expect(view.current.pm.state.tasks.pt1).toMatchObject({ appTaskId: "bt1", updatedAt: linked.updatedAt });
        expect(create).not.toHaveBeenCalled();
    });

    it("links an unlinked PM Task to exactly one matching timer Task on load without creating duplicates", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend({ name: "Matching task", created_at: "2026-01-01T10:00:00Z" }) },
        }));
        await data.savePMState({ ...serverState([]), tasks: { pt1: makePMTask({ id: "pt1", title: "Matching task", estimatePomos: 4 }) } });
        const create = vi.spyOn(data, "createTask");
        const view = await renderWorkStart(data);
        await waitFor(() => expect(view.current.pm.state.tasks.pt1.appTaskId).toBe("bt1"));
        expect(create).not.toHaveBeenCalled();
        expect(Object.keys(data.store.state.tasks)).toEqual(["bt1"]);
        expect(Object.keys(view.current.pm.state.tasks)).toEqual(["pt1"]);
        expect(view.current.pm.linkingTaskIds.size).toBe(0);
        expect(view.current.pm.linkFailures).toEqual({});
    });

    it("leaves an ambiguous unlinked PM Task alone and creates nothing", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: {
                t1: workStartBackend({ id: "t1", name: "Twin task", created_at: "2026-01-01T09:00:00Z" }),
                t2: workStartBackend({ id: "t2", name: "Twin task", created_at: "2026-01-01T11:00:00Z" }),
            },
        }));
        await data.savePMState({ ...serverState([]), tasks: { pt1: makePMTask({ id: "pt1", title: "Twin task", estimatePomos: 4 }) } });
        const create = vi.spyOn(data, "createTask");
        const view = await renderWorkStart(data);
        await waitFor(() => expect(view.current.app.state?.tasks.t1).toBeTruthy());
        await act(async () => { await view.current.app.refresh(); });
        expect(view.current.pm.state.tasks.pt1.appTaskId).toBeUndefined();
        expect(create).not.toHaveBeenCalled();
        expect(Object.keys(view.current.pm.state.tasks)).toEqual(["pt1"]);
        expect(Object.keys(data.store.state.tasks).sort()).toEqual(["t1", "t2"]);
    });

    it("clears and re-resolves a stale appTaskId on load", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend({ name: "Repaired task", created_at: "2026-01-01T10:00:00Z" }) },
        }));
        await data.savePMState({ ...serverState([]), tasks: { pt1: makePMTask({ id: "pt1", title: "Repaired task", appTaskId: "gone", estimatePomos: 4 }) } });
        const view = await renderWorkStart(data);
        await waitFor(() => expect(view.current.pm.state.tasks.pt1.appTaskId).toBe("bt1"));
        expect(Object.keys(data.store.state.tasks)).toEqual(["bt1"]);
        expect(Object.keys(view.current.pm.state.tasks)).toEqual(["pt1"]);
    });

    it("clears a stale appTaskId with no match without creating a timer Task", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState({ ...serverState([]), tasks: { pt1: makePMTask({ id: "pt1", title: "Orphan task", appTaskId: "gone", estimatePomos: 4 }) } });
        const create = vi.spyOn(data, "createTask");
        const view = await renderWorkStart(data);
        await waitFor(() => expect(view.current.pm.state.tasks.pt1.appTaskId).toBeUndefined());
        expect(create).not.toHaveBeenCalled();
        expect(Object.keys(data.store.state.tasks)).toHaveLength(0);
        expect(Object.keys(view.current.pm.state.tasks)).toEqual(["pt1"]);
    });

    it("repairs a stale Task link after overlapping AppState fetches finish newest first", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePMState(serverState([]));
        const view = await renderWorkStart(data);
        const initialRevision = view.current.app.snapshotRevision;
        const snapshot = await data.fetchState();
        let releaseOlder!: () => void;
        vi.spyOn(data, "fetchState").mockImplementationOnce(() => new Promise(resolve => {
            releaseOlder = () => resolve(snapshot);
        }));
        const older = view.current.app.refresh();

        // Hold the incoming Task until both app reads finish so repair cannot run early.
        const incoming = { ...serverState([]), tasks: { pt1: makePMTask({ id: "pt1", appTaskId: "gone" }) } };
        let releaseTask!: () => void;
        vi.spyOn(data, "loadPMState").mockImplementationOnce(() => new Promise(resolve => {
            releaseTask = () => resolve(incoming);
        }));
        await act(async () => data.savePMState(incoming));
        expect(view.current.app.snapshotRevision).toBeGreaterThan(initialRevision);
        await act(async () => { releaseOlder(); await older; });
        await act(async () => releaseTask());

        expect(view.current.pm.state.tasks.pt1.appTaskId).toBeUndefined();
        expect(Object.keys(data.store.state.tasks)).toHaveLength(0);
    });

    it("keeps a PM Task linked to an Archived timer Task on load", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend({ name: "Archived task", archived: true, created_at: "2026-01-01T10:00:00Z" }) },
        }));
        await data.savePMState({
            ...serverState([]),
            tasks: { pt1: makePMTask({ id: "pt1", title: "Archived task", appTaskId: "bt1", estimatePomos: 4 }) },
        });
        const create = vi.spyOn(data, "createTask");
        const view = await renderWorkStart(data);
        await waitFor(() => expect(view.current.pm.state.tasks.pt1).toBeTruthy());
        await act(async () => { await view.current.app.refresh(); });
        expect(view.current.pm.state.tasks.pt1.appTaskId).toBe("bt1");
        expect(create).not.toHaveBeenCalled();
        expect(Object.keys(view.current.pm.state.tasks)).toEqual(["pt1"]);
    });

    it("does not link an unlinked PM Task by title alone from the active task", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend({ name: "Shared title", created_at: "2026-01-02T10:00:00Z" }) },
            active_task: "bt1",
        }));
        await data.savePMState({
            ...serverState([]),
            tasks: {
                linked: makePMTask({ id: "linked", title: "Old title", appTaskId: "bt1", createdAt: "2026-01-01T00:00:00.000Z" }),
                unlinked: makePMTask({ id: "unlinked", title: "Shared title", createdAt: "2026-01-01T00:00:00.000Z" }),
            },
        });
        const view = await renderWorkStart(data);
        await waitFor(() => expect(view.current.pm.state.tasks.linked.title).toBe("Shared title"));
        await act(async () => { await view.current.app.refresh(); });
        expect(view.current.pm.state.tasks.unlinked.appTaskId).toBeUndefined();
        expect(Object.values(view.current.pm.state.tasks).filter((task) => task.appTaskId === "bt1")).toHaveLength(1);
    });

    it("links at most one of two same-title same-day PM Tasks in different Projects to a timer Task", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend({ name: "Shared title", created_at: "2026-01-01T10:00:00Z" }) },
        }));
        await data.savePMState({
            ...serverState(["p1", "p2"]),
            tasks: {
                a: makePMTask({ id: "a", title: "Shared title", projectId: "p1" }),
                b: makePMTask({ id: "b", title: "Shared title", projectId: "p2" }),
            },
        });
        const create = vi.spyOn(data, "createTask");
        const view = await renderWorkStart(data);
        await waitFor(() => expect(Object.keys(view.current.pm.state.tasks)).toEqual(expect.arrayContaining(["a", "b"])));
        await act(async () => { await view.current.app.refresh(); });
        const tasks = view.current.pm.state.tasks;
        expect(Object.values(tasks).filter((task) => task.appTaskId === "bt1").length).toBeLessThanOrEqual(1);
        expect(tasks.a.appTaskId).toBeUndefined();
        expect(tasks.b.appTaskId).toBeUndefined();
        expect(tasks.a.isArchived).toBe(false);
        expect(tasks.b.isArchived).toBe(false);
        expect(create).not.toHaveBeenCalled();
        expect(Object.keys(data.store.state.tasks)).toEqual(["bt1"]);
    });

    it("copies derived progress from the linked timer Task when load repairs a link", async () => {
        const finishedAt = "2026-01-01T11:00:00.000Z";
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend({ name: "Repaired", created_at: "2026-01-01T10:00:00Z", completed_pomodoros: 2 }) },
            logs: [{ id: "l1", task_id: "bt1", duration_minutes: 25, finished_at: finishedAt, was_break: false, break_skipped: false }],
        }));
        await data.savePMState({
            ...serverState(["p1"]),
            tasks: { pt1: makePMTask({ id: "pt1", title: "Repaired", projectId: "p1", workedPomos: 0, timeSpentMinutes: 0 }) },
        });
        const view = await renderWorkStart(data);
        const workMinutes = data.store.state.settings.work_minutes;
        await waitFor(() => expect(view.current.pm.state.tasks.pt1).toMatchObject({
            appTaskId: "bt1", workedPomos: 2, timeSpentMinutes: 2 * workMinutes, lastWorkedAt: finishedAt,
        }));
    });

    it("writes derived progress fields only to linked Tasks whose values differ", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend({ name: "Synced", created_at: "2026-01-01T10:00:00Z" }) },
        }));
        await data.savePMState({
            ...serverState([]),
            tasks: {
                pt1: makePMTask({
                    id: "pt1", title: "Synced", appTaskId: "bt1", estimatePomos: 4,
                    workedPomos: 0, timeSpentMinutes: 0, updatedAt: "2026-01-01T00:00:00.000Z",
                }),
                pt2: makePMTask({
                    id: "pt2", title: "Unrelated", createdAt: "2025-01-01T00:00:00.000Z",
                    updatedAt: "2026-01-01T00:00:00.000Z",
                }),
            },
        });
        const loadSpy = vi.spyOn(data, "loadPMState");
        const view = await renderWorkStart(data);
        await waitForPMSettled(loadSpy);
        const saveSpy = vi.spyOn(data, "savePMState");
        await act(async () => { await view.current.app.refresh(); });
        expect(view.current.pm.state.tasks.pt1.updatedAt).toBe("2026-01-01T00:00:00.000Z");
        expect(view.current.pm.state.tasks.pt2.updatedAt).toBe("2026-01-01T00:00:00.000Z");
        expect(saveSpy).not.toHaveBeenCalled();
    });

    it("creates one PM Task when ensureMetadataForAppTask runs twice for the same app task", async () => {
        const createdAt = "2026-01-01T10:00:00Z";
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend({ name: "Dup guard", created_at: createdAt }) },
        }));
        await data.savePMState({ projects: {}, tasks: {}, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
        const view = await renderWorkStart(data, { withoutBridge: true });
        await act(async () => {
            view.current.pm.ensureMetadataForAppTask("bt1", { title: "Dup guard", estimatePomos: 4, createdAt });
            view.current.pm.ensureMetadataForAppTask("bt1", { title: "Dup guard", estimatePomos: 4, createdAt });
        });
        expect(Object.values(view.current.pm.state.tasks).filter((task) => task.appTaskId === "bt1")).toHaveLength(1);
        expect(Object.keys(view.current.pm.state.tasks)).toHaveLength(1);
    });

    it("links an existing PM Task from ensureMetadataForAppTask instead of creating another", async () => {
        const createdAt = "2026-01-01T10:00:00Z";
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend({ name: "Synced task", created_at: createdAt }) },
        }));
        await data.savePMState({
            ...serverState(["p1"]),
            tasks: { pt1: makePMTask({ id: "pt1", title: "Synced task", projectId: "p1", estimatePomos: 4 }) },
        });
        const view = await renderWorkStart(data, { withoutBridge: true });
        await act(async () => {
            view.current.pm.ensureMetadataForAppTask("bt1", { title: "Synced task", estimatePomos: 2, createdAt });
        });
        expect(Object.keys(view.current.pm.state.tasks)).toEqual(["pt1"]);
        expect(view.current.pm.state.tasks.pt1).toMatchObject({ appTaskId: "bt1", estimatePomos: 2 });
    });

    describe("legacy unlinked duplicates", () => {
        const day = "2026-01-01";
        const legacyTimer = (id: string, hour: string) => workStartBackend({ id, name: "Legacy work", created_at: `${day}T${hour}:00:00Z` });

        async function renderLegacy(timerIds: string[], pmTasks: Record<string, PMTask>) {
            const hours = ["09", "11"];
            const data = new InMemoryDataAccess(makeAppState({
                tasks: Object.fromEntries(timerIds.map((id, index) => [id, legacyTimer(id, hours[index])])),
            }));
            await data.savePMState({ ...serverState(["p1"]), tasks: pmTasks });
            const create = vi.spyOn(data, "createTask");
            const view = await renderWorkStart(data);
            await waitFor(() => expect(Object.keys(view.current.app.state?.tasks ?? {})).toHaveLength(timerIds.length));
            await waitFor(() => expect(Object.keys(view.current.pm.state.tasks).sort()).toEqual(Object.keys(pmTasks).sort()));
            await act(async () => { await view.current.app.refresh(); });
            return { data, create, view };
        }

        const unlinked = (id: string, patch: Partial<PMTask> = {}) =>
            makePMTask({ id, title: "Legacy work", projectId: "p1", createdAt: `${day}T08:00:00.000Z`, ...patch });

        it("mints no PM Task for two timer Tasks matching the kept Task after resolution", async () => {
            const { data, create, view } = await renderLegacy(["t1", "t2"], {
                u1: unlinked("u1"), u2: unlinked("u2", { isArchived: true, sortOrder: 1 }),
            });
            expect(Object.keys(view.current.pm.state.tasks).sort()).toEqual(["u1", "u2"]);
            expect(view.current.pm.state.tasks.u1.isArchived).toBe(false);
            expect(view.current.pm.state.tasks.u1.appTaskId).toBeUndefined();
            expect(view.current.pm.state.tasks.u2.isArchived).toBe(true);
            expect(view.current.pm.state.tasks.u2.appTaskId).toBeUndefined();
            expect(create).not.toHaveBeenCalled();
            expect(Object.values(data.store.state.tasks).map((task) => [task.id, task.archived])).toEqual([["t1", false], ["t2", false]]);
            expect(Object.keys((await data.loadPMState())?.tasks ?? {}).sort()).toEqual(["u1", "u2"]);
        });

        it("links the kept Task to a single matching timer Task without minting", async () => {
            const { view } = await renderLegacy(["t1"], {
                u1: unlinked("u1"), u2: unlinked("u2", { isArchived: true, sortOrder: 1 }),
            });
            await waitFor(() => expect(view.current.pm.state.tasks.u1.appTaskId).toBe("t1"));
            expect(Object.keys(view.current.pm.state.tasks).sort()).toEqual(["u1", "u2"]);
            expect(view.current.pm.state.tasks.u2.appTaskId).toBeUndefined();
        });

        it("leaves an active Task unlinked when an Archived Task holds the link during bridge repair", async () => {
            const { view } = await renderLegacy(["t1"], {
                a: unlinked("a", { appTaskId: "t1", isArchived: true }),
                b: unlinked("b", { sortOrder: 1 }),
            });
            expect(view.current.pm.state.tasks.a.appTaskId).toBe("t1");
            expect(view.current.pm.state.tasks.b.appTaskId).toBeUndefined();
        });

        it("accepts the trade-off that a second timer Task with the same normalised title and UTC day gets no new Project Manager Task", async () => {
            const { data, view } = await renderLegacy(["t1"], {
                p: unlinked("p", { appTaskId: "t1" }),
            });
            data.store.state.tasks.t2 = { ...legacyTimer("t2", "11"), name: "  LEGACY   work " };
            await act(async () => { await view.current.app.refresh(); });
            expect(view.current.app.state?.tasks.t2.id).toBe("t2");
            expect(Object.keys(view.current.pm.state.tasks)).toEqual(["p"]);
            expect(view.current.pm.state.tasks.p.appTaskId).toBe("t1");
        });

        it("mints no PM Task while two unlinked duplicates await review", async () => {
            const { create, view } = await renderLegacy(["t1", "t2"], {
                u1: unlinked("u1"), u2: unlinked("u2", { sortOrder: 1 }),
            });
            expect(Object.keys(view.current.pm.state.tasks).sort()).toEqual(["u1", "u2"]);
            expect(view.current.pm.state.tasks.u1.appTaskId).toBeUndefined();
            expect(view.current.pm.state.tasks.u2.appTaskId).toBeUndefined();
            expect(create).not.toHaveBeenCalled();
        });

        it("mints no PM Task for a later same-day timer Task and never relinks the Archived Task", async () => {
            const { view } = await renderLegacy(["t1", "t2"], {
                u1: unlinked("u1", { appTaskId: "t1" }), u2: unlinked("u2", { isArchived: true, sortOrder: 1 }),
            });
            expect(Object.keys(view.current.pm.state.tasks).sort()).toEqual(["u1", "u2"]);
            expect(view.current.pm.state.tasks.u1.appTaskId).toBe("t1");
            expect(view.current.pm.state.tasks.u2.isArchived).toBe(true);
            expect(view.current.pm.state.tasks.u2.appTaskId).toBeUndefined();
        });
    });

    it.each([false, true])("baselines a persisted running Work timer without advancing Backlog (bridge mounts after load=%s)", async (mountAfterLoad) => {
        const data = await workStartData();
        data.store.state.timer = makeActiveTimer({ task_id: "bt1" });
        let current!: WorkStartControls;
        function BaselineBridge() {
            const [mounted, setMounted] = useState(!mountAfterLoad);
            return <>
                <button onClick={() => setMounted(true)}>mount-bridge</button>
                {mounted && <StateSyncBridge />}
            </>;
        }
        render(wrapWithoutBridge(data, <>
            <WorkStartProbe onChange={(value) => { current = value; }} />
            <BaselineBridge />
        </>));
        expect(current.app.state).toBeNull();
        await waitFor(() => {
            expect(current.app.state?.timer?.task_id).toBe("bt1");
            expect(current.pm.state.tasks.pt1?.status).toBe("Backlog");
        });
        if (mountAfterLoad) await act(async () => { screen.getByText("mount-bridge").click(); });
        await act(async () => { await current.app.refresh(); });
        expect(current.pm.state.tasks.pt1.status).toBe("Backlog");
        expect((await data.loadPMState())?.tasks.pt1.status).toBe("Backlog");
    });

    it("preserves persisted agent waiting through the running baseline and rerenders, then advances on stop/start", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend() }, active_task: "bt1",
            timer: makeActiveTimer({ task_id: "bt1" }),
        }));
        await data.savePMState({
            projects: {},
            tasks: { pt1: makePMTask({
                id: "pt1", title: "Work task", appTaskId: "bt1", estimatePomos: 4,
                status: "Backlog", waiting: { type: "agent", since: "2026-01-01T00:00:00Z" },
            }) },
            meta: { initializedAt: "2026-01-01T00:00:00Z" },
        });
        const expected = { status: "Backlog", waiting: { type: "agent", since: "2026-01-01T00:00:00Z" } };
        const view = await renderWorkStart(data);
        expect(view.current.pm.state.tasks.pt1).toMatchObject(expected);
        await act(async () => { view.current.pm.updateTask("pt1", { title: "Renamed work task" }); });
        await act(async () => { await view.current.app.refresh(); });
        await act(async () => { view.current.app.pauseTimer(); });
        await waitFor(() => expect(view.current.app.state?.timer?.paused).toBe(true));
        await act(async () => { view.current.app.resumeTimer(); });
        await waitFor(() => expect(view.current.app.state?.timer?.paused).toBe(false));
        expect(view.current.pm.state.tasks.pt1).toMatchObject(expected);
        expect((await data.loadPMState())?.tasks.pt1).toMatchObject(expected);

        await act(async () => { await view.current.app.stopWork(); });
        await waitFor(() => expect(view.current.app.state?.timer).toBeNull());
        expect(view.current.pm.state.tasks.pt1).toMatchObject(expected);
        await act(async () => { await view.current.app.startTaskWork("bt1"); });
        await waitFor(() => expect(view.current.pm.state.tasks.pt1).toMatchObject({ status: "In Progress", waiting: null }));
        await waitFor(async () => expect((await data.loadPMState())?.tasks.pt1).toMatchObject({ status: "In Progress", waiting: null }));
    });

    it.each<TaskStatus>(["Backlog", "Next", "In Progress", "Blocked", "Done"])("applies work-start status rules to %s through the real providers", async (status) => {
        const data = await workStartData(status);
        const view = await renderWorkStart(data);
        await act(async () => { await view.current.app.startTaskWork("bt1"); });
        const expected = status === "Backlog" || status === "Next" ? "In Progress" : status;
        await waitFor(() => expect(screen.getByTestId("work-start-status")).toHaveTextContent(expected));
        await waitFor(async () => expect((await data.loadPMState())?.tasks.pt1.status).toBe(expected));
    });

    it("clears waiting but keeps Blocked when work starts on a waiting Blocked task", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend() }, active_task: "bt1",
        }));
        const since = "2026-11-08T09:00:00.000Z";
        await data.savePMState({
            projects: {},
            tasks: { pt1: makePMTask({
                id: "pt1", title: "Blocked task", appTaskId: "bt1", status: "Blocked", estimatePomos: 4,
                waiting: { type: "agent", since },
            }) },
            meta: { initializedAt: "2026-01-01T00:00:00Z" },
        });
        const view = await renderWorkStart(data);
        expect(view.current.pm.state.tasks.pt1).toMatchObject({ status: "Blocked", waiting: { type: "agent", since } });

        await act(async () => { await view.current.app.startTaskWork("bt1"); });
        await waitFor(() => expect(view.current.pm.state.tasks.pt1).toMatchObject({ status: "Blocked", waiting: null }));
        await waitFor(async () => expect((await data.loadPMState())?.tasks.pt1).toMatchObject({ status: "Blocked", waiting: null }));
    });

    it("covers timer-page startWork and persists the status through savePMState and provider reload", async () => {
        const data = await workStartData();
        const saveSpy = vi.spyOn(data, "savePMState");
        const view = await renderWorkStart(data);
        saveSpy.mockClear();
        await act(async () => { await view.current.app.startWork(); });
        await waitFor(() => expect(screen.getByTestId("work-start-status")).toHaveTextContent("In Progress"));
        await waitFor(() => expect(saveSpy).toHaveBeenCalledWith(expect.objectContaining({
            tasks: expect.objectContaining({ pt1: expect.objectContaining({ status: "In Progress" }) }),
        })));
        view.unmount();
        // Reload without the observer so the assertion can only pass because
        // savePMState stored the advanced status before the first unmount.
        await renderWorkStart(data, { withoutBridge: true });
        expect(screen.getByTestId("work-start-status")).toHaveTextContent("In Progress");
    });

    it("preserves a manual override and new waiting flag through pause/resume, then re-applies after stop/start", async () => {
        const data = await workStartData();
        const view = await renderWorkStart(data);
        await act(async () => { await view.current.app.startTaskWork("bt1"); });
        await waitFor(() => expect(view.current.pm.state.tasks.pt1.status).toBe("In Progress"));
        const waiting = { type: "person" as const, since: new Date().toISOString() };
        await act(async () => { view.current.pm.updateTask("pt1", { status: "Next", waiting }); });
        await act(async () => { view.current.app.pauseTimer(); });
        await waitFor(() => expect(view.current.app.state?.timer?.paused).toBe(true));
        await act(async () => { view.current.app.resumeTimer(); });
        await waitFor(() => expect(view.current.app.state?.timer?.paused).toBe(false));
        expect(view.current.pm.state.tasks.pt1).toMatchObject({ status: "Next", waiting });

        await act(async () => { await view.current.app.stopWork(); });
        await waitFor(() => expect(view.current.app.state?.timer).toBeNull());
        expect(view.current.pm.state.tasks.pt1.status).toBe("Next");
        await act(async () => { await view.current.app.startTaskWork("bt1"); });
        await waitFor(() => expect(view.current.pm.state.tasks.pt1).toMatchObject({ status: "In Progress", waiting: null }));
    });

    it("advances a late-arriving PM row exactly once for a pending occupancy", async () => {
        // Timer and task metadata can arrive in separate provider snapshots.
        const data = new InMemoryDataAccess(makeAppState(), { createTaskId: () => "bt1" });
        await data.savePMState({ projects: {}, tasks: {}, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
        const view = await renderWorkStart(data);
        expect(Object.keys(view.current.pm.state.tasks)).toHaveLength(0);
        // Open a new occupancy after the baseline, before its PM row arrives.
        await act(async () => {
            data.store.state.timer = makeActiveTimer({ task_id: "bt1" });
            await view.current.app.refresh();
        });
        expect(view.current.app.state?.timer?.task_id).toBe("bt1");
        await act(async () => {
            await data.createTask("Late metadata", 4);
            await view.current.app.refresh();
        });
        await waitFor(() => {
            const tasks = Object.values(view.current.pm.state.tasks);
            expect(tasks).toHaveLength(1);
            expect(tasks[0]).toMatchObject({ appTaskId: "bt1", status: "In Progress" });
        });
        const pmId = Object.values(view.current.pm.state.tasks)[0].id;
        await act(async () => { view.current.pm.updateTask(pmId, { status: "Backlog" }); });
        await act(async () => { await view.current.app.refresh(); });
        expect(view.current.pm.state.tasks[pmId].status).toBe("Backlog");
    });

    it("observes task switches and new window ids without downgrading the outgoing task", async () => {
        const data = await workStartData();
        data.store.state.tasks.bt2 = workStartBackend({ id: "bt2", name: "Blocked task" });
        const pm = (await data.loadPMState())!;
        await data.savePMState({ ...pm, tasks: { ...pm.tasks, pt2: makePMTask({
            id: "pt2", title: "Blocked task", appTaskId: "bt2", status: "Blocked", estimatePomos: 4,
            waiting: { type: "agent", since: "2026-01-01T00:00:00Z" },
        }) } });
        const view = await renderWorkStart(data);
        await act(async () => { await view.current.app.startTaskWork("bt1"); });
        await waitFor(() => expect(view.current.pm.state.tasks.pt1.status).toBe("In Progress"));
        // Feed the snapshots #173 will produce, without depending on its engine
        // changes being present in this lane's worktree.
        const window = view.current.app.state!.timer!;
        await act(async () => {
            data.store.state.timer = { ...window, task_id: "bt2" };
            await view.current.app.refresh();
        });
        await waitFor(() => expect(view.current.pm.state.tasks.pt2).toMatchObject({ status: "Blocked", waiting: null }));
        expect(view.current.pm.state.tasks.pt1.status).toBe("In Progress");
        await act(async () => { view.current.pm.updateTask("pt1", { status: "Next" }); });
        await act(async () => {
            data.store.state.timer = { ...window, task_id: "bt1", window_started_at: "2026-11-08T12:00:00.000Z" };
            await view.current.app.refresh();
        });
        await waitFor(() => expect(view.current.pm.state.tasks.pt1.status).toBe("In Progress"));
        await act(async () => { view.current.pm.updateTask("pt1", { status: "Next" }); });
        await act(async () => {
            data.store.state.timer = { ...window, window_started_at: "2026-11-08T13:00:00.000Z" };
            await view.current.app.refresh();
        });
        await waitFor(() => expect(view.current.pm.state.tasks.pt1.status).toBe("In Progress"));
        expect(view.current.pm.state.tasks.pt2.status).toBe("Blocked");
    });

    it("preserves status and a bridge progress patch emitted in the same render as work starts", async () => {
        const now = new Date(Date.now() - 2 * 60_000);
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: workStartBackend({ completed_pomodoros: 0.5 }) }, active_task: "bt1",
        }), { now: () => now });
        await data.savePMState({ projects: {}, tasks: { pt1: makePMTask({
            id: "pt1", title: "Work task", appTaskId: "bt1", estimatePomos: 4,
            workedPomos: 0.5, timeSpentMinutes: 12.5,
        }) }, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
        const view = await renderWorkStart(data);
        await act(async () => { await view.current.app.startTaskWork("bt1"); });
        await waitFor(() => expect(view.current.pm.state.tasks.pt1).toMatchObject({
            status: "In Progress", estimatePomos: 4, workedPomos: 0.58, timeSpentMinutes: 14.5,
        }));
        await waitFor(async () => expect((await data.loadPMState())?.tasks.pt1).toMatchObject({
            status: "In Progress", workedPomos: 0.58, timeSpentMinutes: 14.5,
        }));
    });

    it.each(["patch-first", "start-first"])("composes link/estimate/progress and work-start patches in one tick (%s)", async (order) => {
        const data = await workStartData();
        const view = await renderWorkStart(data, { withoutBridge: true });
        const at = "2026-11-08T12:00:00.000Z";
        await act(async () => {
            const { updateTask, recordWorkStart } = view.current.pm;
            const patch = () => updateTask("pt1", { appTaskId: "new-link", estimatePomos: 7, workedPomos: 1.5, dueDate: "2026-11-09" });
            if (order === "patch-first") patch();
            recordWorkStart("pt1", at);
            if (order === "start-first") patch();
        });
        expect(view.current.pm.state.tasks.pt1).toMatchObject({
            status: "In Progress", appTaskId: "new-link", estimatePomos: 7, workedPomos: 1.5, dueDate: "2026-11-09",
        });
        if (order === "patch-first") expect(view.current.pm.state.tasks.pt1.updatedAt).toBe(at);
    });

    it("avoids PM writes and timestamp changes for unchanged or missing work-start rows", async () => {
        const data = await workStartData("Blocked");
        const loadSpy = vi.spyOn(data, "loadPMState");
        const view = await renderWorkStart(data, { withoutBridge: true });
        await waitForPMSettled(loadSpy);
        const saveSpy = vi.spyOn(data, "savePMState");
        const original = view.current.pm.state;
        await act(async () => {
            view.current.pm.recordWorkStart("pt1");
            view.current.pm.recordWorkStart("missing");
        });
        expect(view.current.pm.state).toBe(original);
        expect(saveSpy).not.toHaveBeenCalled();
    });

    it("routes linked inspector Start through startTaskWork with the existing id", async () => {
        const data = await workStartData();
        const view = await renderWorkStart(data, { inspector: true });
        await act(async () => { view.current.pm.setSelectedTask("pt1"); });
        const startSpy = vi.spyOn(view.current.app, "startTaskWork");
        const createSpy = vi.spyOn(data, "createTask");
        await act(async () => { screen.getByRole("button", { name: "Start", exact: true }).click(); });
        expect(startSpy).toHaveBeenCalledExactlyOnceWith("bt1");
        await waitFor(() => expect(screen.getByTestId("work-start-status")).toHaveTextContent("In Progress"));
        expect(view.current.app.state?.timer?.task_id).toBe("bt1");
        expect(view.current.pm.state.tasks.pt1.appTaskId).toBe("bt1");
        expect(screen.getByTestId("inspector-location")).toHaveTextContent("/");
        expect(createSpy).not.toHaveBeenCalled();
    });

    it("advances an initially unlinked inspector task when Start creates its timer task and clears waiting", async () => {
        const data = new InMemoryDataAccess(makeAppState(), { createTaskId: () => "created-backend" });
        const createdId = await timerTaskIdForPMTask("pt1");
        const since = "2026-11-08T09:00:00.000Z";
        await data.savePMState({ projects: {}, tasks: { pt1: makePMTask({
            id: "pt1", title: "Inspector task", estimatePomos: 3, waiting: { type: "agent", since },
        }) }, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
        const view = await renderWorkStart(data, { inspector: true });
        await waitFor(() => expect(view.current.pm.state.tasks.pt1).toMatchObject({
            status: "Backlog", waiting: { type: "agent", since },
        }));
        await act(async () => { await view.current.app.refresh(); });
        expect(view.current.pm.state.tasks.pt1.appTaskId).toBeUndefined();
        await act(async () => { view.current.pm.setSelectedTask("pt1"); });
        const startSpy = vi.spyOn(view.current.app, "startTaskWork");
        await act(async () => { screen.getByRole("button", { name: "Start", exact: true }).click(); });
        expect(startSpy).toHaveBeenCalledExactlyOnceWith(createdId);
        await waitFor(() => expect(screen.getByTestId("work-start-status")).toHaveTextContent("In Progress"));
        await waitFor(() => expect(view.current.pm.state.tasks.pt1).toMatchObject({
            status: "In Progress", waiting: null, appTaskId: createdId,
        }));
        expect(view.current.app.state?.timer?.task_id).toBe(createdId);
        expect(Object.keys(view.current.pm.state.tasks)).toEqual(["pt1"]);
        expect(screen.getByTestId("inspector-location")).toHaveTextContent("/");
    });

    it("creates and links an unlinked inspector task before starting work without an observer", async () => {
        const data = new InMemoryDataAccess(makeAppState(), { createTaskId: () => "created-backend" });
        const createdId = await timerTaskIdForPMTask("pt1");
        await data.savePMState({ projects: {}, tasks: { pt1: makePMTask({ id: "pt1", title: "Inspector task", estimatePomos: 3 }) }, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
        const view = await renderWorkStart(data, { inspector: true, withoutBridge: true });
        await act(async () => { view.current.pm.setSelectedTask("pt1"); });
        const startSpy = vi.spyOn(view.current.app, "startTaskWork");
        const createSpy = vi.spyOn(data, "createTask");
        await act(async () => { screen.getByRole("button", { name: "Start", exact: true }).click(); });
        expect(startSpy).toHaveBeenCalledExactlyOnceWith(createdId);
        expect(createSpy).toHaveBeenCalledExactlyOnceWith("Inspector task", 3, createdId);
        expect(view.current.app.state?.timer?.task_id).toBe(createdId);
        expect(view.current.pm.state.tasks.pt1.appTaskId).toBe(createdId);
        expect(screen.getByTestId("inspector-location")).toHaveTextContent("/");
    });

    it("creates PM metadata for backend tasks", async () => {
        const data = new InMemoryDataAccess(makeAppState({ tasks: { bt1: { id: "bt1", name: "Synced task", target_pomodoros: 4, completed_pomodoros: 0, created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false } } }));
        render(wrap(data, <PMProbe />));
        await waitFor(() => expect(screen.getByTestId("task-count")).toHaveTextContent("1"));
    });

    it("links a batch of unlinked PM tasks to unique timer matches without creating duplicates", async () => {
        const createdAt = "2026-01-01T10:00:00Z";
        const data = new InMemoryDataAccess(makeAppState({
            tasks: {
                "match-1": workStartBackend({ id: "match-1", name: "Schedule stakeholder demo", created_at: createdAt }),
                "match-2": workStartBackend({ id: "match-2", name: "Read one technical chapter", created_at: createdAt }),
                "match-3": workStartBackend({ id: "match-3", name: "Replace air filter", created_at: createdAt }),
            },
        }));
        await data.savePMState({
            projects: {},
            tasks: {
                pt1: makePMTask({ id: "pt1", title: "Schedule stakeholder demo", estimatePomos: 2 }),
                pt2: makePMTask({ id: "pt2", title: "Read one technical chapter", estimatePomos: 2 }),
                pt3: makePMTask({ id: "pt3", title: "Replace air filter", estimatePomos: 1 }),
            },
            meta: { initializedAt: "2026-01-01T00:00:00Z" },
        });
        const createTaskSpy = vi.spyOn(data, "createTask");

        render(wrap(data, <PMProbe />));

        await waitFor(async () => {
            const tasks = (await data.loadPMState())?.tasks;
            expect(Object.values(tasks ?? {}).map((task) => task.appTaskId).sort()).toEqual([
                "match-1",
                "match-2",
                "match-3",
            ]);
        });
        expect(createTaskSpy).not.toHaveBeenCalled();
        expect(Object.keys(data.store.state.tasks).sort()).toEqual(["match-1", "match-2", "match-3"]);
        expect(Object.keys((await data.loadPMState())?.tasks ?? {})).toEqual(["pt1", "pt2", "pt3"]);
    });

    it("marks PM tasks Done when the backend task completes and clears waiting", async () => {
        const data = new InMemoryDataAccess(makeAppState({ tasks: { bt1: { id: "bt1", name: "Done task", target_pomodoros: 2, completed_pomodoros: 2, created_at: "2026-01-01T00:00:00Z", completed_at: "2026-01-05T00:00:00Z", break_skips: 0, archived: false } } }));
        await data.savePMState({ projects: {}, tasks: { pt1: { id: "pt1", title: "Done task", projectId: null, status: "In Progress", priority: "Medium", timeSpentMinutes: 0, workedPomos: 0, tags: [], links: [], checklist: [], sortOrder: 0, isArchived: false, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", appTaskId: "bt1", relatedTo: [], waiting: { type: "agent", since: "2026-11-08T09:00:00.000Z" } } }, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
        render(wrap(data, <PMProbe />));
        await waitFor(async () => expect((await data.loadPMState())?.tasks.pt1?.status).toBe("Done"));
        await waitFor(async () => expect((await data.loadPMState())?.tasks.pt1?.waiting).toBeNull());
    });

    it("propagates divergent estimates with N local writes and one bridge sync", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: {
                bt1: { id: "bt1", name: "A", target_pomodoros: 2, completed_pomodoros: 0, created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false },
                bt2: { id: "bt2", name: "B", target_pomodoros: 3, completed_pomodoros: 0, created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false },
            },
        }));
        await data.savePMState({
            projects: {},
            tasks: {
                pt1: makePMTask({ id: "pt1", title: "A", appTaskId: "bt1", estimatePomos: 5 }),
                pt2: makePMTask({ id: "pt2", title: "B", appTaskId: "bt2", estimatePomos: 7 }),
            },
            meta: { initializedAt: "2026-01-01T00:00:00Z" },
        });
        const setTargetSpy = vi.spyOn(data, "setTaskTarget");
        render(wrap(data, <PMProbe />));
        await waitFor(() => expect(data.store.state.tasks.bt1?.target_pomodoros).toBe(5));
        expect(data.store.state.tasks.bt2?.target_pomodoros).toBe(7);
        expect(setTargetSpy).toHaveBeenCalledTimes(2);
        expect(data.syncCalls.filter((c) => c.reason === "bridge")).toHaveLength(1);
    });

    it("preserves an estimate below completed overage in both PM and backend state", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: {
                bt1: { id: "bt1", name: "Over estimate", target_pomodoros: 4, completed_pomodoros: 3, created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false },
            },
        }));
        await data.savePMState({
            projects: {},
            tasks: {
                pt1: makePMTask({ id: "pt1", title: "Over estimate", appTaskId: "bt1", estimatePomos: 2 }),
            },
            meta: { initializedAt: "2026-01-01T00:00:00Z" },
        });

        render(wrap(data, <PMProbe />));

        await waitFor(() => expect(data.store.state.tasks.bt1?.target_pomodoros).toBe(2));
        await waitFor(async () => {
            const pmTask = (await data.loadPMState())?.tasks.pt1;
            expect(pmTask?.estimatePomos).toBe(2);
            expect(pmTask?.workedPomos).toBe(3);
        });
    });

    it("keeps pending targets recoverable after a failed write and propagates a later edit", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: { id: "bt1", name: "A", target_pomodoros: 2, completed_pomodoros: 0, created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false } },
        }));
        await data.savePMState({
            projects: {},
            tasks: { pt1: makePMTask({ id: "pt1", title: "A", appTaskId: "bt1", estimatePomos: 5 }) },
            meta: { initializedAt: "2026-01-01T00:00:00Z" },
        });
        const originalSetTarget = data.setTaskTarget.bind(data);
        const setTargetSpy = vi.spyOn(data, "setTaskTarget");
        let offline = true;
        setTargetSpy.mockImplementation(async (taskId: string, target: number) => {
            if (offline) throw new Error("offline");
            return originalSetTarget(taskId, target);
        });
        render(wrap(data, <BridgeProbe />));
        // The offline attempts leave the backend target unchanged and never
        // reach the sync action; the pending entry is cleared, not stuck.
        await waitFor(() => expect(setTargetSpy).toHaveBeenCalledWith("bt1", 5));
        expect(data.store.state.tasks.bt1?.target_pomodoros).toBe(2);
        expect(data.syncCalls.filter((c) => c.reason === "bridge")).toHaveLength(0);
        // Once the write path recovers, a later edit stages and syncs once.
        offline = false;
        await act(async () => screen.getByText("estimate-8").click());
        await waitFor(() => expect(data.store.state.tasks.bt1?.target_pomodoros).toBe(8));
        expect(setTargetSpy).toHaveBeenCalledWith("bt1", 8);
        expect(data.syncCalls.filter((c) => c.reason === "bridge")).toHaveLength(1);
    });

    it("propagates an estimate edited while a propagation batch is in flight", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { bt1: { id: "bt1", name: "A", target_pomodoros: 2, completed_pomodoros: 0, created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false } },
        }));
        await data.savePMState({
            projects: {},
            tasks: { pt1: makePMTask({ id: "pt1", title: "A", appTaskId: "bt1", estimatePomos: 5 }) },
            meta: { initializedAt: "2026-01-01T00:00:00Z" },
        });
        const originalSetTarget = data.setTaskTarget.bind(data);
        const setTargetSpy = vi.spyOn(data, "setTaskTarget");
        let releaseFirst!: (result: Awaited<ReturnType<typeof originalSetTarget>>) => void;
        const firstGate = new Promise<Awaited<ReturnType<typeof originalSetTarget>>>((resolve) => {
            releaseFirst = resolve;
        });
        let gateReleased = false;
        setTargetSpy.mockImplementation(async (taskId: string, target: number) => {
            if (!gateReleased) {
                gateReleased = true;
                return firstGate;
            }
            return originalSetTarget(taskId, target);
        });
        render(wrap(data, <BridgeProbe />));
        // The first batch is now awaiting the gated write for bt1=5.
        await waitFor(() => expect(setTargetSpy).toHaveBeenCalledWith("bt1", 5));
        // The user edits the estimate while that batch is still in flight. The
        // bail-out marks the batch dirty so its completion schedules one more
        // pass; the edit must not sit unpropagated.
        await act(async () => screen.getByText("estimate-8").click());
        await act(async () => {
            releaseFirst(await originalSetTarget("bt1", 5));
        });
        await waitFor(() => expect(data.store.state.tasks.bt1?.target_pomodoros).toBe(8));
        expect(setTargetSpy).toHaveBeenCalledWith("bt1", 8);
        // The original batch plus the follow-up batch each pushed exactly once.
        expect(data.syncCalls.filter((c) => c.reason === "bridge")).toHaveLength(2);
    });
});
