import * as completionHooks from "../state/TaskCompletionContext";
import { TaskCompletionProvider } from "../state/TaskCompletionContext";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { MemoryRouter } from "react-router-dom";
import { TimerPanel } from "./TimerPanel";
import { AppStateProvider, useAppState } from "../state/AppStateContext";
import { DataProvider } from "../state/DataContext";
import { ProjectManagerProvider, usePM } from "../state/ProjectManagerContext";
import { HabitProvider } from "../state/HabitContext";
import { SyncProvider } from "../state/SyncContext";
import { TauriCloseProvider } from "../state/TauriCloseContext";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import { GoogleCalendarIntegrationError, type GoogleCalendarBusyResult } from "../lib/data/GoogleCalendarDataAccess";
import { normalizeProjectSchedule } from "../lib/projectSchedule";
import { toLocalDateKey } from "../lib/timer";
import { defaultSettings, makeActiveTimer, makeAppState } from "../test/mockTauri";
import { CalendarRangesContext, createRangeStore, type CalendarDataAccess, type RangeStore } from "../state/CalendarRangesContext";
import type { AppStateData, PMTask, PetActivityRecord, PetScheduleItem, Project, Task } from "../state/types";
import type { Todo } from "../lib/todos";
import { getAgingTodoDismissals } from "../lib/todos/agingTodoDismissals";
import { clearTimerPanelVisibility } from "../lib/timerPage";
import { ResumeMemoProvider } from "../state/ResumeMemoContext";
import { EnergyProvider } from "../state/EnergyContext";
import { composeEnergyEntry } from "../lib/energy";
import { TodoProvider, useOptionalTodos } from "../state/TodoContext";
import * as resumeStore from "../lib/resume";
import { resetQuickAddSession } from "../lib/pm/quickAddSession";
import { afterEach } from "vitest";
import { useResumeMemo } from "../state/ResumeMemoContext";
import type { TimerEnterReason } from "../state/timerTransitions";
import { seedCollections } from "../test/seedCollections";

vi.mock("../hooks/useSounds", () => ({
    useSounds: () => ({ play: () => {} }),
}));

// CalendarBusyContext imports the production Supabase client at module load.
vi.mock("../lib/supabase", () => ({ supabase: {} }));

const petMocks = vi.hoisted(() => ({
    pets: null as any,
    activity: null as any,
}));

vi.mock("../state/PetContext", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../state/PetContext")>();
    return { ...actual, useOptionalPets: () => petMocks.pets };
});

vi.mock("../state/PetActivityContext", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../state/PetActivityContext")>();
    return { ...actual, useOptionalPetActivity: () => petMocks.activity };
});

const OWNER = "timer-panel-owner";
const DAILY_RULES = "Fits work around Google Calendar meetings and pet Schedule items, inside your Working hours and each Project's hours. Includes overdue, due today, and no due date. Unfinished tasks at or over estimate count as 1p remaining. Excludes future-due, Blocked, Done, archived, and no-estimate.";

function makePMTask(overrides: Partial<PMTask>): PMTask {
    return {
        id: "pm-task",
        title: "Task",
        projectId: null,
        status: "Backlog",
        priority: "Medium",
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

function futureDateKey(): string {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    return toLocalDateKey(date);
}

function makeAppTask(id: string, name: string): Task {
    return {
        id,
        name,
        target_pomodoros: 2,
        completed_pomodoros: 0,
        created_at: "2026-01-01T00:00:00.000Z",
        completed_at: null,
        break_skips: 0,
        archived: false,
    };
}

function makeProject(id: string, workableDays?: Project["workableDays"]): Project {
    return {
        id,
        name: id,
        color: "#10B981",
        isArchived: false,
        sortOrder: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        ...normalizeProjectSchedule({ workableDays }),
    };
}

const SelectionProbe = () => {
    const { state } = usePM();
    return <span hidden data-testid="pm-selected-task">{state.ui.selectedTaskId ?? ""}</span>;
};

const ActiveTaskSwitcher: React.FC<{ taskId: string }> = ({ taskId }) => {
    const { setActiveTask } = useAppState();
    return <button onClick={() => void setActiveTask(taskId)}>Switch active timer task</button>;
};

const SelectedTaskActions = () => {
    const { state, updateTask } = usePM();
    const id = state.ui.selectedTaskId;
    return id ? <>
        <button onClick={() => updateTask(id, { status: "Done" })}>Complete selected PM task</button>
        <button onClick={() => updateTask(id, { isArchived: true })}>Archive selected PM task</button>
    </> : null;
};

const PetActivityLogProbe: React.FC<{ taskId: string; onLog: () => void }> = ({ taskId, onLog }) => {
    const { updateTask } = usePM();
    return (
        <button
            onClick={() => {
                onLog();
                // PetActivityContext is mocked, so nudge a live provider to
                // re-render TimerPanel the way logging an Activity record does.
                updateTask(taskId, {});
            }}
        >
            Log pet Activity record
        </button>
    );
};

const TodoLinkProbe = () => {
    const todos = useOptionalTodos();
    return <span hidden data-testid="todo-link">{Object.values(todos?.state.todos ?? {})
        .map((todo) => todo.currentTaskId ?? "").join(",")}</span>;
};

const TodoHydrationProbe = () => {
    const todos = useOptionalTodos();
    return <span hidden data-testid="todo-hydrated">{todos?.hydrated ? "yes" : "no"}</span>;
};

function wrap(data: InMemoryDataAccess, switchTaskId?: string, children?: React.ReactNode, memoEnabled = false, todoEnabled = false, energyEnabled = false, calendarStore?: RangeStore) {
    const content = <>
        <SelectionProbe />
        {children}
        <SelectedTaskActions />
        {switchTaskId && <ActiveTaskSwitcher taskId={switchTaskId} />}
        <TimerPanel />
    </>;
    const shell = (
        <ProjectManagerProvider>
            <HabitProvider>
                {memoEnabled ? <ResumeMemoProvider><TaskCompletionProvider>{content}</TaskCompletionProvider></ResumeMemoProvider> : <TaskCompletionProvider>{content}</TaskCompletionProvider>}
            </HabitProvider>
        </ProjectManagerProvider>
    );
    const page = (
        <MemoryRouter>
            <TauriCloseProvider>
                <DataProvider dataAccess={data}>
                    <SyncProvider ownerId={OWNER}>
                        <AppStateProvider>
                            {energyEnabled ? <EnergyProvider>{todoEnabled ? <TodoProvider>{shell}</TodoProvider> : shell}</EnergyProvider>
                                : todoEnabled ? <TodoProvider>{shell}</TodoProvider> : shell}
                        </AppStateProvider>
                    </SyncProvider>
                </DataProvider>
            </TauriCloseProvider>
        </MemoryRouter>
    );
    return calendarStore
        ? <CalendarRangesContext.Provider value={calendarStore}>{page}</CalendarRangesContext.Provider>
        : page;
}

async function renderWithTasks(tasks: Record<string, PMTask>, projects: Record<string, Project> = {}, appState?: Partial<AppStateData>, calendarStore?: RangeStore) {
    const data = new InMemoryDataAccess(makeAppState(appState));
    await data.savePMState({
        projects,
        tasks,
        meta: { initializedAt: "2026-01-01T00:00:00.000Z" },
    });
    render(wrap(data, undefined, undefined, false, false, false, calendarStore));
    return data;
}

beforeEach(() => {
    localStorage.clear();
    clearTimerPanelVisibility();
    resetQuickAddSession();
    petMocks.pets = null;
    petMocks.activity = null;
});

it("starts focus when the Active task loads after the Start Focus click", async () => {
    let release!: () => void;
    const pull = new Promise<void>(resolve => { release = resolve; });
    const data = new InMemoryDataAccess(makeAppState(), { onSync: () => pull });
    vi.spyOn(data, "isInitialized").mockImplementation(() => data.store.state.active_task !== null);
    render(wrap(data));
    fireEvent.click(screen.getByRole("button", { name: "Start Focus" }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText("Create a task first")).toBeNull();
    expect(data.store.state.timer).toBeNull();

    data.store.state = makeAppState({ active_task: "t1", tasks: { t1: makeAppTask("t1", "Loaded task") } });
    release();
    expect(await screen.findByRole("button", { name: "End focus" })).toBeVisible();
    expect(data.store.state.timer?.task_id).toBe("t1");
    expect(screen.queryByText("Create a task first")).toBeNull();
});

async function setupMemoTimer(zeroElapsed = false) {
    const now = Date.now();
    const started = new Date(now - (zeroElapsed ? 0 : 60_000)).toISOString();
    const data = new InMemoryDataAccess(makeAppState({
        tasks: { a: makeAppTask("a", "Task A"), b: makeAppTask("b", "Task B") }, active_task: "a",
        timer: makeActiveTimer({ task_id: "a", started_at: started, window_started_at: started, ends_at: new Date(now + 1_440_000).toISOString() }),
    }));
    await data.savePMState({ projects: {}, tasks: {
        pa: makePMTask({ id: "pa", title: "Task A", appTaskId: "a", estimatePomos: 2 }),
        pb: makePMTask({ id: "pb", title: "Task B", appTaskId: "b", estimatePomos: 2 }),
    }, meta: { initializedAt: started } });
    let current!: HandoffControls;
    const view = render(wrap(data, undefined, <HandoffProbe onChange={(value) => { current = value; }} />, true));
    await waitFor(() => expect(current?.pm.state.tasks.pb).toBeDefined());
    await screen.findByRole("button", { name: "Pause" });
    return { ...view, data, get current() { return current; } };
}

describe("TimerPanel exit memo integration", () => {
    it("keeps the timer Resume button uniquely named while the pause memo is open", async () => {
        await setupMemoTimer();
        fireEvent.click(screen.getByRole("button", { name: "Pause" }));
        await screen.findByRole("dialog", { name: "What were you doing in Task A?" });
        expect(screen.getByRole("button", { name: "Resume" })).toBeVisible();
        expect(screen.getAllByRole("button", { name: /resume/i })).toHaveLength(1);
    });

    it.each(["Pause", "End focus"])("commits %s before capture and abandon leaves timer state untouched", async action => {
        const view = await setupMemoTimer();
        const save = vi.spyOn(resumeStore, "saveResumeNote");
        const pause = vi.spyOn(view.data, "pauseTimer");
        const stop = vi.spyOn(view.data, "stopWorkTimer");
        const resume = vi.spyOn(view.data, "resumeTimer");
        fireEvent.click(screen.getByRole("button", { name: action }));
        await screen.findByRole("dialog", { name: "What were you doing in Task A?" });
        if (action === "Pause") expect(view.current.app.state?.timer?.paused).toBe(true);
        else expect(view.current.app.state?.timer).toBeNull();
        const committed = structuredClone(view.data.store.state);
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        expect(view.data.store.state).toEqual(committed);
        expect(pause).toHaveBeenCalledTimes(action === "Pause" ? 1 : 0);
        expect(stop).toHaveBeenCalledTimes(action === "End focus" ? 1 : 0);
        expect(resume).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it.each(["Pause", "End focus"])("opens no capture after a rejected %s command", async action => {
        const view = await setupMemoTimer();
        vi.spyOn(view.data, action === "Pause" ? "pauseTimer" : "stopWorkTimer").mockRejectedValue(new Error("Command rejected"));
        fireEvent.click(screen.getByRole("button", { name: action }));
        await screen.findByText("Command rejected");
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(view.data.store.state.timer?.paused).toBe(false);
    });

    it.each([false, true])("hands paused A to B with one dialog at a time and read-only saved A (incoming memo=%s)", async incomingMemo => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(new Date("2026-11-09T14:03:00Z"));
            const view = await setupMemoTimer();
            fireEvent.click(screen.getByRole("button", { name: "Pause" }));
            await screen.findByRole("dialog");
            vi.setSystemTime(new Date("2026-11-09T14:04:00Z"));
            fireEvent.change(screen.getByLabelText("Where I am"), { target: { value: "Saved after pausing" } });
            fireEvent.click(screen.getByRole("button", { name: "Save note" }));
            await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
            if (incomingMemo) resumeStore.saveResumeNote("b", { whereIAm: "B memo", nextAction: "B next", savedAt: new Date().toISOString() });
            const write = vi.spyOn(resumeStore, "saveResumeNote");
            const observed: { dialogs: number; switchOpen: boolean; focus: Element | null }[] = [];
            const observer = new MutationObserver(() => {
                observed.push({ dialogs: screen.queryAllByRole("dialog").length, switchOpen: Boolean(screen.queryByRole("dialog", { name: "Switch task" })), focus: document.activeElement });
            });
            observer.observe(view.container, { childList: true, subtree: true });
            const invoker = screen.getByRole("button", { name: "Switch" });
            invoker.focus(); fireEvent.click(invoker);
            expect(screen.getAllByRole("dialog")).toHaveLength(1);
            const focusOrder: Element[] = [];
            const onFocus = (event: FocusEvent) => { if (event.target instanceof Element) focusOrder.push(event.target); };
            document.addEventListener("focusin", onFocus);
            let committedWhileSwitchOpen = false;
            const unsubscribe = view.current.app.subscribeTimerTransitions(event => {
                if (event.type === "enter" && event.reason === "switch") {
                    committedWhileSwitchOpen = view.data.store.state.timer?.task_id === "b" && Boolean(screen.queryByRole("dialog", { name: "Switch task" }));
                }
            });
            fireEvent.click(within(screen.getByRole("dialog", { name: "Switch task" })).getByRole("button", { name: /Task B/ }));
            const memoDialog = await screen.findByRole("dialog", { name: "What were you doing in Task A?" });
            await waitFor(() => expect(memoDialog).toHaveFocus());
            unsubscribe(); observer.disconnect(); document.removeEventListener("focusin", onFocus);
            expect(committedWhileSwitchOpen).toBe(true);
            expect(observed.every(entry => entry.dialogs <= 1)).toBe(true);
            expect(focusOrder.indexOf(invoker)).toBeGreaterThanOrEqual(0);
            expect(focusOrder.indexOf(memoDialog)).toBeGreaterThan(focusOrder.indexOf(invoker));
            expect(memoDialog).toHaveFocus();
            expect(screen.queryByRole("textbox")).toBeNull();
            expect(screen.getByText("Saved after pausing")).toBeVisible();
            expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
            expect(screen.getByText(incomingMemo ? "B memo" : "Starting fresh — no note yet.")).toBeVisible();
            const committed = structuredClone(view.data.store.state);
            fireEvent.keyDown(memoDialog, { key: "Enter" });
            expect(screen.queryByRole("dialog")).toBeNull();
            expect(write).not.toHaveBeenCalled();
            expect(view.data.store.state).toEqual(committed);
            expect(committed.timer).toMatchObject({ task_id: "b", paused: false });
        } finally { vi.useRealTimers(); }
    });

    it("ends paused focus directly and skips capture for a memo saved after the pause", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(new Date("2026-11-09T14:03:00Z"));
            const view = await setupMemoTimer();
            fireEvent.click(screen.getByRole("button", { name: "Pause" }));
            await screen.findByRole("dialog");
            vi.setSystemTime(new Date("2026-11-09T14:04:00Z"));
            fireEvent.change(screen.getByLabelText("Where I am"), { target: { value: "Paused memo" } });
            fireEvent.click(screen.getByRole("button", { name: "Save note" }));
            await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
            expect(screen.getByRole("button", { name: "End focus" })).toBeVisible();
            const resume = vi.spyOn(view.data, "resumeTimer");
            const stop = vi.spyOn(view.data, "stopWorkTimer");
            fireEvent.click(screen.getByRole("button", { name: "End focus" }));
            await waitFor(() => expect(view.current.app.state?.timer).toBeNull());
            await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 10)); });
            expect(stop).toHaveBeenCalledOnce(); expect(resume).not.toHaveBeenCalled();
            expect(screen.queryByRole("dialog")).toBeNull();
        } finally { vi.useRealTimers(); }
    });

    it("opens no memo for a real zero-elapsed SwitchSheet handover", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(new Date("2026-11-09T14:03:00Z"));
            const view = await setupMemoTimer(true);
            fireEvent.click(screen.getByRole("button", { name: "Switch" }));
            fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Task B/ }));
            await waitFor(() => expect(view.current.app.state?.timer?.task_id).toBe("b"));
            await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 10)); });
            expect(screen.queryByRole("dialog")).toBeNull();
            expect(view.data.store.state.logs).toHaveLength(0);
        } finally { vi.useRealTimers(); }
    });
});

type HandoffControls = { app: ReturnType<typeof useAppState>; pm: ReturnType<typeof usePM> };
function HandoffProbe({ onChange }: { onChange: (value: HandoffControls) => void }) {
    const app = useAppState();
    const pm = usePM();
    useLayoutEffect(() => onChange({ app, pm }), [app, pm, onChange]);
    return null;
}
async function setupHandoff(options: { paused?: boolean; unlinked?: boolean; noTimer?: boolean; kind?: "Work" | "ShortBreak"; missingOccupant?: boolean; occupantCompleted?: boolean; pmOccupantDone?: boolean } = {}) {
    const a = { ...makeAppTask("a", "Task A"), ...(options.occupantCompleted ? { completed_at: "2026-11-09T15:00:00.000Z" } : {}) };
    const b = makeAppTask("b", "Task B");
    const timer = makeActiveTimer({ task_id: "a", paused: options.paused ?? false, paused_remaining_secs: options.paused ? 900 : 0, kind: options.kind ?? "Work" });
    const data = new InMemoryDataAccess(makeAppState({ tasks: { a, b }, active_task: "a", timer: options.noTimer ? null : timer }));
    await data.savePMState({ projects: {}, tasks: {
        ...(!options.missingOccupant ? { pa: makePMTask({ id: "pa", title: "Task A", appTaskId: "a", estimatePomos: 2, ...(options.pmOccupantDone ? { status: "Done" as const } : {}) }) } : {}),
        pb: makePMTask({ id: "pb", title: "Task B", appTaskId: options.unlinked ? undefined : "b", estimatePomos: 2 }),
    }, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
    let current!: HandoffControls;
    const view = render(wrap(data, undefined, <HandoffProbe onChange={(value) => { current = value; }} />));
    await waitFor(() => expect(current?.pm.state.tasks.pb).toBeDefined());
    await waitFor(() => expect(current.app.state).not.toBeNull());
    return { ...view, data, timer, get current() { return current; } };
}
async function expireHandoffWindow(view: Awaited<ReturnType<typeof setupHandoff>>) {
    vi.useFakeTimers();
    try {
        vi.setSystemTime(new Date(Date.parse(view.timer.ends_at) + 1));
        await act(async () => { await view.current.app.completeTimer(); });
        expect(view.current.app.state?.timer?.kind).toBe("ShortBreak");
    } finally { vi.useRealTimers(); }
}

describe("TimerPanel Switch/Waiting sheet", () => {
    it.each([{ noTimer: true }, { kind: "ShortBreak" as const }])("hides both buttons without a live Work window: %j", async (options) => {
        await setupHandoff(options);
        expect(screen.queryByRole("button", { name: "Switch" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Waiting" })).toBeNull();
    });
    it("disables Waiting with an explanation when the occupant has no PM row", async () => {
        await setupHandoff({ missingOccupant: true });
        expect(screen.getByRole("button", { name: "Waiting" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Waiting" })).toHaveAttribute("title", expect.stringContaining("no linked project-manager task"));
        expect(screen.getByRole("button", { name: "Switch" })).toBeEnabled();
    });
    it("marks the occupant waiting, preserves since on type change, and cancellation leaves the flag and timer running", async () => {
        const view = await setupHandoff();
        const pause = vi.spyOn(view.data, "pauseTimer");
        const resume = vi.spyOn(view.data, "resumeTimer");
        const stop = vi.spyOn(view.data, "stopWorkTimer");
        fireEvent.click(screen.getByRole("button", { name: "Waiting" }));
        const dialog = screen.getByRole("dialog", { name: "Waiting — switch task" });
        await waitFor(() => expect(view.current.pm.state.tasks.pa.waiting?.type).toBe("agent"));
        const since = view.current.pm.state.tasks.pa.waiting!.since;
        expect(Number.isNaN(Date.parse(since))).toBe(false);
        fireEvent.click(within(dialog).getByRole("button", { name: "Person" }));
        await waitFor(() => expect(view.current.pm.state.tasks.pa.waiting).toEqual({ type: "person", since }));
        const before = view.current.app.remainingMs();
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1100)); });
        expect(view.current.app.remainingMs()).toBeLessThan(before - 500);
        expect(within(dialog).queryByText(/^\d{2}:\d{2}$/)).toBeNull();
        fireEvent.keyDown(document, { key: "Escape" });
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.getByRole("button", { name: "Waiting" })).toHaveFocus();
        expect(view.current.pm.state.tasks.pa.waiting).toEqual({ type: "person", since });
        expect(view.data.store.state.timer).toMatchObject({ ends_at: view.timer.ends_at, paused: false });
        expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled();
    });
    it.each([false, true])("hands over a linked task (paused=%s), resumes before joining, and closes", async (paused) => {
        const view = await setupHandoff({ paused });
        const resume = vi.spyOn(view.data, "resumeTimer");
        const setActive = vi.spyOn(view.data, "setActiveTask");
        const start = vi.spyOn(view.current.app, "startTaskWork");
        expect(screen.getByRole("button", { name: "Waiting" })).toBeVisible();
        fireEvent.click(screen.getByRole("button", { name: "Switch" }));
        const endsAt = view.data.store.state.timer!.ends_at;
        expect(view.current.pm.state.tasks.pa.waiting).toBeNull();
        fireEvent.click(within(screen.getByRole("dialog", { name: "Switch task" })).getByRole("button", { name: /Task B/ }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        if (!paused) expect(start).toHaveBeenCalledWith("b");
        expect(view.data.store.state.timer).toMatchObject({ task_id: "b", paused: false });
        if (paused) {
            expect(resume).toHaveBeenCalledOnce();
            expect(resume.mock.invocationCallOrder[0]).toBeLessThan(setActive.mock.invocationCallOrder[0]);
            const resumed = await resume.mock.results[0].value;
            expect(view.data.store.state.timer?.ends_at).toBe(resumed.state.timer.ends_at);
        } else {
            expect(resume).not.toHaveBeenCalled();
            expect(view.data.store.state.timer?.ends_at).toBe(endsAt);
        }
    });
    it("lines up the selected task if the window becomes a break while open", async () => {
        const view = await setupHandoff();
        fireEvent.click(screen.getByRole("button", { name: "Switch" }));
        await expireHandoffWindow(view);
        await waitFor(() => expect(view.current.app.state?.timer?.kind).toBe("ShortBreak"));
        const before = { ...view.data.store.state.timer! };
        const start = vi.spyOn(view.current.app, "startTaskWork");
        const setActive = vi.spyOn(view.data, "setActiveTask");
        fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Task B/ }));
        expect(await screen.findByText("Task B is lined up for the next focus window.")).toBeVisible();
        expect(setActive).toHaveBeenCalledWith("b"); expect(start).not.toHaveBeenCalled();
        expect(view.data.store.state.active_task).toBe("b");
        expect(view.data.store.state.timer).toEqual(before);
    });
    it("starts a fresh window if the timer disappears while open", async () => {
        const view = await setupHandoff();
        fireEvent.click(screen.getByRole("button", { name: "Switch" }));
        await act(async () => { await view.current.app.stopWork(); });
        const start = vi.spyOn(view.data, "startWorkTimer");
        fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Task B/ }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(start).toHaveBeenCalledOnce();
        expect(view.data.store.state.timer).toMatchObject({ kind: "Work", task_id: "b" });
    });
    it("waits for an unlinked task, then joins once its appTaskId appears", async () => {
        const view = await setupHandoff({ unlinked: true });
        fireEvent.click(screen.getByRole("button", { name: "Switch" }));
        fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Task B/ }));
        expect(screen.getByText("preparing…")).toBeVisible();
        expect(view.data.store.state.timer?.task_id).toBe("a");
        await act(async () => { view.current.pm.updateTask("pb", { appTaskId: "b" }); });
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(view.data.store.state.timer).toMatchObject({ task_id: "b", ends_at: view.timer.ends_at });
    });
    it("surfaces a permanent link failure and can retry without hanging", async () => {
        const view = await setupHandoff({ unlinked: true });
        fireEvent.click(screen.getByRole("button", { name: "Switch" }));
        fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Task B/ }));
        await act(async () => { view.current.pm.reportLink("pb", false, "Cannot create task"); });
        expect(screen.getByRole("alert")).toHaveTextContent("Cannot create task");
        expect(screen.queryByText("preparing…")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        await act(async () => { view.current.pm.updateTask("pb", { appTaskId: "b" }); });
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(view.data.store.state.timer?.task_id).toBe("b");
    });
    it("times out an unlinked selection after 15 seconds", async () => {
        const view = await setupHandoff({ unlinked: true });
        vi.useFakeTimers();
        try {
            fireEvent.click(screen.getByRole("button", { name: "Switch" }));
            fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Task B/ }));
            await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
            expect(screen.getByRole("alert")).toHaveTextContent("timed out after 15 seconds");
            expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
            expect(view.data.store.state.timer?.task_id).toBe("a");
        } finally { vi.useRealTimers(); }
    });
    it.each(["work", "break"])("keeps the sheet open with a %s command error", async (kind) => {
        const view = await setupHandoff();
        fireEvent.click(screen.getByRole("button", { name: "Switch" }));
        if (kind === "break") await expireHandoffWindow(view);
        vi.spyOn(view.data, "setActiveTask").mockRejectedValueOnce(new Error("Handoff unavailable"));
        fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Task B/ }));
        await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent("Handoff unavailable"));
        expect(view.data.store.state.active_task).toBe("a");
    });
    it("preserves the details selection through opening and closing the sheet", async () => {
        const view = await setupHandoff();
        fireEvent.click(screen.getByRole("button", { name: "Task Details" }));
        expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("pa");
        fireEvent.click(screen.getByRole("button", { name: "Switch" }));
        fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
        expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("pa");
        expect(document.getElementById("timer-task-details-panel")).toHaveAttribute("aria-hidden", "false");
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("");
        expect(view.data.store.state.timer?.task_id).toBe("a");
    });
});

describe("TimerPanel completed occupant", () => {
    it("shows Completed and Pick next on a running window without pausing the clock", async () => {
        const view = await setupHandoff({ occupantCompleted: true });
        expect(await screen.findByText("Completed")).toBeVisible();
        expect(screen.getByRole("button", { name: "Pick next" })).toBeVisible();
        expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
        expect(view.data.store.state.timer).toMatchObject({ task_id: "a", paused: false });
    });

    it("shows Completed and Pick next on a paused window with no Resume", async () => {
        await setupHandoff({ paused: true, occupantCompleted: true });
        expect(await screen.findByText("Completed")).toBeVisible();
        expect(screen.getByRole("button", { name: "Pick next" })).toBeVisible();
        expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    });

    it("shows Completed when the PM twin is Done while the backend task is not completed", async () => {
        await setupHandoff({ pmOccupantDone: true });
        expect(await screen.findByText("Completed")).toBeVisible();
        expect(screen.getByRole("button", { name: "Pick next" })).toBeVisible();
    });

    it("shows Completed from the backend task alone when there is no PM twin", async () => {
        await setupHandoff({ occupantCompleted: true, missingOccupant: true });
        expect(await screen.findByText("Completed")).toBeVisible();
    });

    it("opens the switch sheet from Pick next without resuming the timer", async () => {
        const view = await setupHandoff({ paused: true, pmOccupantDone: true });
        const resume = vi.spyOn(view.data, "resumeTimer");
        fireEvent.click(screen.getByRole("button", { name: "Pick next" }));
        const dialog = await screen.findByRole("dialog", { name: "Switch task" });
        expect(within(dialog).getByRole("button", { name: /Task B/ })).toBeVisible();
        expect(resume).not.toHaveBeenCalled();
        expect(view.data.store.state.timer).toMatchObject({ task_id: "a", paused: true });
    });

    it("never badges a to-do-owned occupant and keeps the normal Resume action", async () => {
        const task = makeAppTask("a", "Task A");
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { a: task }, active_task: "a",
            timer: makeActiveTimer({ task_id: "a", paused: true, paused_remaining_secs: 900 }),
        }));
        await data.savePMState({ projects: {}, tasks: {
            pa: makePMTask({ id: "pa", title: "Task A", appTaskId: "a", status: "Done" }),
        }, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
        await seedCollections(data, { todos: [{
            id: "todo-a", title: "Task A", rule: null, dueDate: null, estimate: 1,
            currentTaskId: "a", position: 0, isArchived: false,
            createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
        }] });
        render(wrap(data, undefined, <TodoLinkProbe />, false, true));
        await waitFor(() => expect(screen.getByTestId("todo-link")).toHaveTextContent("a"));
        expect(screen.queryByText("Completed")).toBeNull();
        expect(screen.queryByRole("button", { name: "Pick next" })).toBeNull();
        expect(screen.getByRole("button", { name: "Resume" })).toBeVisible();
    });

    it("does not start a Work window on a completed task after the window ended", async () => {
        const completed = { ...makeAppTask("done", "Finished work"), completed_at: "2026-11-09T15:00:00.000Z", archived: true };
        const data = new InMemoryDataAccess(makeAppState({ tasks: { done: completed }, active_task: null, timer: null }));
        render(wrap(data));
        const start = vi.spyOn(data, "startWorkTimer");
        fireEvent.click(await screen.findByRole("button", { name: "Start Focus" }));
        await waitFor(() => expect(screen.getByText("Create a task first")).toBeInTheDocument());
        expect(start).not.toHaveBeenCalled();
        expect(data.store.state.timer).toBeNull();
    });
});

describe("TimerPanel waiting badge", () => {
    it.each([
        { type: "agent" as const, paused: false },
        { type: "person" as const, paused: false },
        { type: "agent" as const, paused: true },
        { type: "person" as const, paused: true },
    ])("shows $type waiting while paused=$paused and clears only the flag", async ({ type, paused }) => {
        const task = makeAppTask("app-waiting", "Waiting work");
        const timer = makeActiveTimer({ task_id: task.id, paused, paused_remaining_secs: paused ? 713 : 0 });
        const data = await renderWithTasks({
            waiting: makePMTask({ id: "waiting", appTaskId: task.id, waiting: { type, since: "2026-01-01T00:00:00Z" } }),
        }, {}, { tasks: { [task.id]: task }, active_task: task.id, timer });
        const badge = await screen.findByText(`WAITING · ${type.toUpperCase()}`);
        expect(badge.parentElement).toHaveAttribute("title", expect.stringMatching(new RegExp(`^Waiting on ${type} · \\d+ days$`)));
        expect(screen.getByText(paused ? "PAUSED" : "WORK")).toBeInTheDocument();
        const pause = vi.spyOn(data, "pauseTimer");
        const resume = vi.spyOn(data, "resumeTimer");
        const stop = vi.spyOn(data, "stopWorkTimer");
        const before = { ...data.store.state.timer! };

        fireEvent.click(screen.getByRole("button", { name: "Clear waiting" }));

        await waitFor(() => expect(screen.queryByText(`WAITING · ${type.toUpperCase()}`)).not.toBeInTheDocument());
        await waitFor(async () => expect((await data.loadPMState())?.tasks.waiting.waiting).toBeNull());
        expect(data.store.state.timer).toEqual(before);
        expect(data.store.state.timer).toMatchObject({ ends_at: timer.ends_at, paused, paused_remaining_secs: timer.paused_remaining_secs });
        expect(pause).not.toHaveBeenCalled();
        expect(resume).not.toHaveBeenCalled();
        expect(stop).not.toHaveBeenCalled();
    });

    it.each(["ShortBreak", "LongBreak"] as const)("does not show waiting on a %s", async (kind) => {
        const task = makeAppTask("app-break", "Break task");
        await renderWithTasks({ waiting: makePMTask({ id: "waiting", appTaskId: task.id, waiting: { type: "agent", since: "2026-01-01T00:00:00Z" } }) },
            {}, { tasks: { [task.id]: task }, active_task: task.id, timer: makeActiveTimer({ task_id: task.id, kind }) });
        await screen.findByText(kind.toUpperCase());
        expect(screen.queryByText(/WAITING ·/)).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Clear waiting" })).not.toBeInTheDocument();
    });

    it("uses the deterministic app-task link instead of a title fallback or details selection", async () => {
        const task = makeAppTask("app-work", "Title fallback");
        await renderWithTasks({
            other: makePMTask({ id: "other", title: task.name, waiting: { type: "person", since: "2026-01-01T00:00:00Z" } }),
            later: makePMTask({ id: "later", appTaskId: task.id, sortOrder: 2, waiting: { type: "person", since: "2026-01-01T00:00:00Z" } }),
            first: makePMTask({ id: "first", appTaskId: task.id, sortOrder: 1, waiting: { type: "agent", since: "2026-01-01T00:00:00Z" } }),
        }, {}, { tasks: { [task.id]: task }, active_task: task.id, timer: makeActiveTimer({ task_id: task.id }) });
        expect(await screen.findByText("WAITING · AGENT")).toBeInTheDocument();
        expect(screen.queryByText("WAITING · PERSON")).not.toBeInTheDocument();
    });
});

describe("TimerPanel task details", () => {
    it("offers a retry when an expired timer cannot transition", async () => {
        const task = makeAppTask("stuck-task", "Stuck task");
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { [task.id]: task },
            active_task: task.id,
            timer: makeActiveTimer({ task_id: task.id, ends_at: new Date(Date.now() - 1000).toISOString() }),
        }));
        vi.spyOn(data, "fetchState").mockImplementation(async () => ({
            state: data.store.state,
            value: data.store.state,
            reconciledTimer: null,
        }));
        const complete = vi.spyOn(data, "completeTimer").mockRejectedValue(new Error("completion unavailable"));
        render(wrap(data));

        const retry = await screen.findByRole("button", { name: "Retry Transition" });
        await waitFor(() => expect(screen.getByText("completion unavailable")).toBeInTheDocument());
        const attempts = complete.mock.calls.length;
        fireEvent.click(retry);
        await waitFor(() => expect(complete.mock.calls.length).toBeGreaterThan(attempts));
    });

    it("replaces a persisted Projects selection with the active timer task and follows timer task changes", async () => {
        localStorage.setItem("pm_state_v1", JSON.stringify({ ui: { selectedTaskId: "projects-task" } }));
        const appTaskOne = makeAppTask("app-active-one", "Active application task one");
        const appTaskTwo = makeAppTask("app-active-two", "Active application task two");
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { [appTaskOne.id]: appTaskOne, [appTaskTwo.id]: appTaskTwo },
            active_task: appTaskOne.id,
            timer: makeActiveTimer({ task_id: appTaskOne.id }),
        }));
        await data.savePMState({
            projects: {},
            tasks: {
                "projects-task": makePMTask({ id: "projects-task", title: "Previously selected project task" }),
                "timer-task-one": makePMTask({ id: "timer-task-one", title: "Active timer task one", appTaskId: appTaskOne.id }),
                "timer-task-two": makePMTask({ id: "timer-task-two", title: "Active timer task two", appTaskId: appTaskTwo.id }),
            },
            meta: { initializedAt: "2026-01-01T00:00:00.000Z" },
        });
        render(wrap(data, appTaskTwo.id));

        await waitFor(() => expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("projects-task"));
        fireEvent.click(screen.getByRole("button", { name: "Task Details" }));

        const details = document.getElementById("timer-task-details-panel");
        expect(details).not.toBeNull();
        await waitFor(() => expect(within(details!).getByText("Active timer task one")).toBeInTheDocument());
        expect(within(details!).queryByText("Previously selected project task")).not.toBeInTheDocument();
        expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("timer-task-one");

        fireEvent.click(screen.getByRole("button", { name: "Switch active timer task" }));

        await waitFor(() => expect(within(details!).getByText("Active timer task two")).toBeInTheDocument());
        expect(within(details!).queryByText("Active timer task one")).not.toBeInTheDocument();
        expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("timer-task-two");
    });
});

describe("TimerPanel projected finish", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 7, 12, 10, 0, 0));
    });
    afterEach(() => { vi.useRealTimers(); });

    it("projects Saturday work without counting the weekday project's running timer", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const start = new Date(2026, 7, 15, 10);
        vi.setSystemTime(start);
        try {
            const weekdayTask = makeAppTask("app-weekday", "Weekday work");
            await renderWithTasks({
                weekday: makePMTask({ id: "weekday", appTaskId: weekdayTask.id, projectId: "weekday", estimatePomos: 3, dueDate: "2026-08-15" }),
                saturday: makePMTask({ id: "saturday", projectId: "saturday", estimatePomos: 2 }),
            }, {
                weekday: makeProject("weekday"),
                saturday: makeProject("saturday", [6]),
            }, {
                tasks: { [weekdayTask.id]: weekdayTask },
                active_task: weekdayTask.id,
                timer: makeActiveTimer({
                    task_id: weekdayTask.id,
                    started_at: new Date(start.getTime() - 12.5 * 60_000).toISOString(),
                    ends_at: new Date(start.getTime() + 12.5 * 60_000).toISOString(),
                }),
            });

            expect(await screen.findByText("2p in scope")).toBeInTheDocument();
            expect(screen.getByText("Flexible · 2p")).toBeInTheDocument();
            expect(screen.queryByText(/Due now ·/)).not.toBeInTheDocument();
            expect(screen.getByText("55m total")).toBeInTheDocument();
            const finish = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
                .format(new Date(2026, 7, 15, 10, 55));
            expect(screen.getByText(finish)).toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it("renders no This week switch on the Timer page", async () => {
        await renderWithTasks({
            today: makePMTask({ id: "today", estimatePomos: 1, dueDate: toLocalDateKey(new Date()) }),
        });

        expect(await screen.findByRole("region", { name: "Projected finish" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /This week/ })).not.toBeInTheDocument();
    });

    it.each([
        { futureTask: false, message: "You're all caught up for today. Great work!" },
        { futureTask: true, message: "No work due today. 2p future-due work remains outside this projection." },
    ])("shows the daily empty state with future task = $futureTask", async ({ futureTask, message }) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 7, 15, 10));
        try {
            const tasks = {
                weekday: makePMTask({ id: "weekday", projectId: "weekday", estimatePomos: 3 }),
                ...(futureTask && { future: makePMTask({ id: "future", projectId: "weekday", estimatePomos: 2, dueDate: "2026-08-16" }) }),
            };
            await renderWithTasks(tasks, { weekday: makeProject("weekday") });
            expect(await screen.findByText(message)).toBeInTheDocument();
            const toggle = within(screen.getByRole("region", { name: "Today" })).getByRole("button", { name: /Today/ });
            if (futureTask) expect(within(toggle).getByText("2 work periods left")).toBeInTheDocument();
            else expect(screen.getByText("Nothing left for today")).toBeInTheDocument();
            expect(screen.queryByText("Finish by")).not.toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it("discloses future-due work instead of claiming the day is complete", async () => {
        await renderWithTasks({
            future: makePMTask({ id: "future", estimatePomos: 2, dueDate: futureDateKey() }),
        });

        await waitFor(() => expect(screen.getByText("No work due today. 2p future-due work remains outside this projection.")).toBeInTheDocument());
        expect(screen.queryByText("You're all caught up for today. Great work!")).not.toBeInTheDocument();
        expect(screen.queryByText(DAILY_RULES)).not.toBeInTheDocument();
        fireEvent.click(screen.getAllByRole("button", { name: "Info" })[0]);
        expect(screen.getByText(DAILY_RULES)).toBeInTheDocument();
    });

    it("labels the included and excluded task rules when work is projected", async () => {
        const today = toLocalDateKey(new Date());
        await renderWithTasks({
            today: makePMTask({ id: "today", estimatePomos: 1, dueDate: today }),
            future: makePMTask({ id: "future", estimatePomos: 2, dueDate: futureDateKey() }),
        });

        await waitFor(() => expect(screen.getByRole("region", { name: "Projected finish" })).toBeInTheDocument());
        expect(screen.getByText("Due now · 1p")).toBeInTheDocument();
        expect(screen.queryByText(DAILY_RULES)).not.toBeInTheDocument();
        fireEvent.click(screen.getAllByRole("button", { name: "Info" })[0]);
        expect(screen.getByText(DAILY_RULES)).toBeInTheDocument();
    });

    it("shows overage against the original goal and keeps the unfinished task projected", async () => {
        const now = Date.now();
        const appTask = {
            ...makeAppTask("app-overage", "Over estimate"),
            completed_pomodoros: 2.5,
        };
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { [appTask.id]: appTask },
            active_task: appTask.id,
            timer: makeActiveTimer({
                task_id: appTask.id,
                started_at: new Date(now - 12.5 * 60_000).toISOString(),
                ends_at: new Date(now + 12.5 * 60_000).toISOString(),
            }),
        }));
        await data.savePMState({
            projects: {},
            tasks: {
                overage: makePMTask({
                    id: "overage",
                    title: "Over estimate",
                    appTaskId: appTask.id,
                    estimatePomos: 2,
                    workedPomos: 3,
                    dueDate: toLocalDateKey(new Date()),
                }),
            },
            meta: { initializedAt: "2026-01-01T00:00:00.000Z" },
        });

        render(wrap(data));

        await waitFor(() => expect(screen.getByText("3p")).toBeInTheDocument());
        expect(screen.queryByText("3.5p")).not.toBeInTheDocument();
        expect(screen.getByText(/goal 2p/)).toBeInTheDocument();
        expect(screen.getByText("0p")).toBeInTheDocument();
        expect(screen.getByText("Due now · 1p")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Task Details" }));
        const estimateInput = await screen.findByRole("spinbutton");
        expect(estimateInput).toHaveAttribute("min", "1");
        fireEvent.change(estimateInput, { target: { value: "1" } });
        fireEvent.blur(estimateInput);
        await waitFor(async () => expect((await data.loadPMState())?.tasks.overage?.estimatePomos).toBe(1));
    });

    it("shows pomodoro progress for the active task when no timer is running", async () => {
        const appTask = {
            ...makeAppTask("app-no-timer", "No timer task"),
            completed_pomodoros: 1,
        };
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { [appTask.id]: appTask },
            active_task: appTask.id,
        }));

        render(wrap(data));

        await waitFor(() => expect(screen.getByText(/goal 2p/)).toBeInTheDocument());
        const card = screen.getByText((_, node) =>
            node?.textContent?.replace(/\s+/g, " ").trim() === "Focus progress: 1p done · 1p left (goal 2p)"
        );
        expect(card).toBeInTheDocument();
        expect(screen.getByText("READY")).toBeInTheDocument();
    });
});

describe("TimerPanel projected finish with pet Schedule item time", () => {
    const now = new Date(2026, 7, 15, 10, 0, 0);
    const workOnlyFinish = new Date(2026, 7, 15, 10, 25);
    const petAdjustedFinish = new Date(2026, 7, 15, 10, 35);
    const finishFormatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

    function scheduleItem(durationMinutes?: number): PetScheduleItem {
        return {
            id: "potty",
            activityType: "potty",
            label: "Potty",
            flexibility: "fixed",
            priority: 0,
            recurrence: { mode: "fixed-time", time: "10:10", startMinutes: 10 * 60 + 10, endMinutes: 10 * 60 + 30 },
            isActive: true,
            createdAt: "2026-08-15T00:00:00.000Z",
            updatedAt: "2026-08-15T00:00:00.000Z",
            ...(durationMinutes === undefined ? {} : { durationMinutes }),
        };
    }

    function mockPet(durationMinutes?: number) {
        petMocks.pets = { state: { scheduleItems: { potty: scheduleItem(durationMinutes) }, naps: {} } };
        petMocks.activity = { state: { records: {} } };
    }

    function finishLabel(): string | null {
        const card = screen.getByText("Finish by").parentElement;
        const label = card?.querySelector(".text-3xl");
        return label?.textContent ?? null;
    }

    async function renderProjection(durationMinutes?: number) {
        mockPet(durationMinutes);
        await renderWithTasks({
            today: makePMTask({ id: "today", estimatePomos: 1, dueDate: toLocalDateKey(now) }),
        });
        await screen.findByRole("region", { name: "Projected finish" });
    }

    it("moves the daily finish label ten minutes later for a 10-min fixed-time item", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(now);
            await renderProjection(10);
            expect(finishLabel()).toBe(finishFormatter.format(petAdjustedFinish));
            expect(finishLabel()).not.toBe(finishFormatter.format(workOnlyFinish));
        } finally {
            vi.useRealTimers();
        }
    });

    it("leaves the daily finish label unchanged when no duration is set", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(now);
            await renderProjection();
            expect(finishLabel()).toBe(finishFormatter.format(workOnlyFinish));
        } finally {
            vi.useRealTimers();
        }
    });

    it("clears the daily block when an Activity record logged this minute fulfils the item", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            const loggedAt = new Date(2026, 7, 15, 10, 0, 30);
            vi.setSystemTime(loggedAt);
            const dueNow = scheduleItem(10);
            dueNow.recurrence = { mode: "fixed-time", time: "10:00", startMinutes: 10 * 60, endMinutes: 10 * 60 + 30 };
            petMocks.pets = { state: { scheduleItems: { potty: dueNow }, naps: {} } };
            petMocks.activity = { state: { records: {} } };
            const data = new InMemoryDataAccess(makeAppState());
            await data.savePMState({
                projects: {},
                tasks: { today: makePMTask({ id: "today", estimatePomos: 1, dueDate: toLocalDateKey(loggedAt) }) },
                meta: { initializedAt: "2026-01-01T00:00:00.000Z" },
            });
            const record: PetActivityRecord = {
                id: "potty-log",
                activityType: "potty",
                timestamp: loggedAt.toISOString(),
                createdAt: loggedAt.toISOString(),
            };
            render(wrap(data, undefined, <PetActivityLogProbe taskId="today" onLog={() => {
                petMocks.activity = { state: { records: { [record.id]: record } } };
            }} />));
            await screen.findByRole("region", { name: "Projected finish" });
            expect(finishLabel()).toBe(finishFormatter.format(new Date(2026, 7, 15, 10, 35)));

            fireEvent.click(screen.getByRole("button", { name: "Log pet Activity record" }));

            expect(finishLabel()).toBe(finishFormatter.format(workOnlyFinish));
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("TimerPanel projected finish with meetings and day limits", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 7, 12, 10, 0, 0));
    });
    afterEach(() => { vi.useRealTimers(); });

    const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

    function finishLabel(): string | null {
        const card = screen.getByText("Finish by").parentElement;
        return card?.querySelector(".text-3xl")?.textContent ?? null;
    }

    function makeBusyAccess() {
        const fetchBusyIntervals = vi.fn<CalendarDataAccess["fetchBusyIntervals"]>();
        return { access: { fetchBusyIntervals } as CalendarDataAccess, fetchBusyIntervals };
    }

    function busyResult(overrides: Partial<GoogleCalendarBusyResult> = {}): GoogleCalendarBusyResult {
        return {
            intervals: [],
            refreshedAt: new Date().toISOString(),
            sources: [{ connectionId: "connection-1", accountEmail: null, calendarCount: 1, busyMinutes: 0, errorCode: null }],
            ...overrides,
        };
    }

    function dueTask(overrides: Partial<PMTask> = {}): PMTask {
        return makePMTask({ id: "due", estimatePomos: 1, dueDate: "2026-08-12", ...overrides });
    }

    it("fits due Work periods around a meeting and includes Meetings in the breakdown total", async () => {
        const { access, fetchBusyIntervals } = makeBusyAccess();
        fetchBusyIntervals.mockResolvedValue(busyResult({
            intervals: [{
                start: new Date(2026, 7, 12, 10, 30).toISOString(),
                end: new Date(2026, 7, 12, 11, 30).toISOString(),
            }],
        }));
        const store = createRangeStore({ dataAccess: access });

        await renderWithTasks({ due: dueTask({ estimatePomos: 2 }) }, {}, undefined, store);

        await waitFor(() => expect(screen.getByText("Meetings 1h")).toBeInTheDocument());
        expect(finishLabel()).toBe(timeFormatter.format(new Date(2026, 7, 12, 11, 55)));
        expect(screen.getByText("Focus 50m")).toBeInTheDocument();
        expect(screen.getByText("Breaks 5m")).toBeInTheDocument();
        expect(screen.getByText("1h 55m total")).toBeInTheDocument();
        expect(screen.queryByText("Meetings not included")).not.toBeInTheDocument();
    });

    it("hides the Meetings figure when there are no meetings", async () => {
        const { access, fetchBusyIntervals } = makeBusyAccess();
        fetchBusyIntervals.mockResolvedValue(busyResult());
        const store = createRangeStore({ dataAccess: access });

        await renderWithTasks({ due: dueTask() }, {}, undefined, store);

        await waitFor(() => expect(fetchBusyIntervals).toHaveBeenCalled());
        await waitFor(() => expect(finishLabel()).toBe(timeFormatter.format(new Date(2026, 7, 12, 10, 25))));
        expect(screen.queryByText(/Meetings/)).not.toBeInTheDocument();
    });

    it("caps too much due work at End of day and warns with the rounded-up count", async () => {
        vi.setSystemTime(new Date(2026, 7, 12, 18, 0, 0));

        await renderWithTasks({ due: dueTask({ estimatePomos: 12 }) });

        expect(await screen.findByText("About 5 work periods due today may not get finished.")).toBeInTheDocument();
        expect(finishLabel()).toBe(timeFormatter.format(new Date(2026, 7, 12, 22, 0)));
    });

    it("uses the singular warning for one leftover Work period", async () => {
        vi.setSystemTime(new Date(2026, 7, 12, 21, 45, 0));

        await renderWithTasks({ due: dueTask() });

        expect(await screen.findByText("About 1 work period due today may not get finished.")).toBeInTheDocument();
        expect(finishLabel()).toBe(timeFormatter.format(new Date(2026, 7, 12, 22, 0)));
    });

    it("shows No more work fits today when only flexible work is left in the last minutes", async () => {
        vi.setSystemTime(new Date(2026, 7, 12, 21, 55, 0));

        await renderWithTasks({ flex: makePMTask({ id: "flex", estimatePomos: 1 }) });

        expect(await screen.findByText("No more work fits today.")).toBeInTheDocument();
        expect(screen.queryByText(/due today may not get finished/)).not.toBeInTheDocument();
        expect(screen.queryByText("Finish by")).not.toBeInTheDocument();
    });

    it("shows only the warning when due work is left in the last minutes", async () => {
        vi.setSystemTime(new Date(2026, 7, 12, 21, 55, 0));

        await renderWithTasks({ due: dueTask() });

        expect(await screen.findByText("About 1 work period due today may not get finished.")).toBeInTheDocument();
        expect(screen.queryByText("No more work fits today.")).not.toBeInTheDocument();
        expect(screen.queryByText("Finish by")).not.toBeInTheDocument();
    });

    it("shows No more work fits today when only flexible work is left and a meeting runs to End of day", async () => {
        vi.setSystemTime(new Date(2026, 7, 12, 18, 0, 0));
        const { access, fetchBusyIntervals } = makeBusyAccess();
        fetchBusyIntervals.mockResolvedValue(busyResult({
            intervals: [{
                start: new Date(2026, 7, 12, 18, 0).toISOString(),
                end: new Date(2026, 7, 12, 22, 0).toISOString(),
            }],
        }));
        const store = createRangeStore({ dataAccess: access });

        await renderWithTasks(
            { flex: makePMTask({ id: "flex", estimatePomos: 1 }) },
            {},
            undefined,
            store,
        );

        expect(await screen.findByText("No more work fits today.")).toBeInTheDocument();
        expect(screen.queryByText(/due today may not get finished/)).not.toBeInTheDocument();
        expect(screen.queryByText("Finish by")).not.toBeInTheDocument();
    });

    it("shows only the warning when due work is left and a meeting runs to End of day", async () => {
        vi.setSystemTime(new Date(2026, 7, 12, 18, 0, 0));
        const { access, fetchBusyIntervals } = makeBusyAccess();
        fetchBusyIntervals.mockResolvedValue(busyResult({
            intervals: [{
                start: new Date(2026, 7, 12, 18, 0).toISOString(),
                end: new Date(2026, 7, 12, 22, 0).toISOString(),
            }],
        }));
        const store = createRangeStore({ dataAccess: access });

        await renderWithTasks({ due: dueTask() }, {}, undefined, store);

        expect(await screen.findByText("About 1 work period due today may not get finished.")).toBeInTheDocument();
        expect(screen.queryByText("No more work fits today.")).not.toBeInTheDocument();
        expect(screen.queryByText("Finish by")).not.toBeInTheDocument();
    });

    it("caps too much flexible work at End of day without a warning", async () => {
        vi.setSystemTime(new Date(2026, 7, 12, 18, 0, 0));

        await renderWithTasks({ flex: makePMTask({ id: "flex", estimatePomos: 12 }) });

        await waitFor(() => expect(finishLabel()).toBe(timeFormatter.format(new Date(2026, 7, 12, 22, 0))));
        expect(screen.queryByText(/due today may not get finished/)).not.toBeInTheDocument();
    });

    it("shows the End of day message with the warning when due work is left", async () => {
        vi.setSystemTime(new Date(2026, 7, 12, 22, 30, 0));

        await renderWithTasks({ due: dueTask() });

        expect(await screen.findByText("Your day ended at 10:00 PM")).toBeInTheDocument();
        expect(screen.getByText("About 1 work period due today may not get finished.")).toBeInTheDocument();
        expect(screen.queryByText("Finish by")).not.toBeInTheDocument();
    });

    it("shows all caught up after End of day when nothing is left", async () => {
        vi.setSystemTime(new Date(2026, 7, 12, 22, 30, 0));

        await renderWithTasks({});

        expect(await screen.findByText("You're all caught up for today. Great work!")).toBeInTheDocument();
    });

    it("warns for due work in a Project not workable today instead of claiming all caught up", async () => {
        vi.setSystemTime(new Date(2026, 7, 15, 10, 0, 0));

        await renderWithTasks({
            weekday: makePMTask({ id: "weekday", projectId: "weekday", estimatePomos: 2, dueDate: "2026-08-15" }),
        }, { weekday: makeProject("weekday") });

        expect(await screen.findByText("About 2 work periods due today may not get finished.")).toBeInTheDocument();
        expect(screen.queryByText("You're all caught up for today. Great work!")).not.toBeInTheDocument();
        expect(screen.queryByText("Finish by")).not.toBeInTheDocument();
    });

    it("shows No more work fits today when only flexible work remains in a closed Project", async () => {
        vi.setSystemTime(new Date(2026, 7, 12, 18, 0, 0));

        await renderWithTasks({
            flex: makePMTask({ id: "flex", projectId: "weekday", estimatePomos: 1 }),
        }, { weekday: makeProject("weekday") });

        expect(await screen.findByText("No more work fits today.")).toBeInTheDocument();
        expect(screen.queryByText(/due today may not get finished/)).not.toBeInTheDocument();
    });

    it("leaves Blocked due Tasks out of the card, chips, and in-scope count", async () => {
        await renderWithTasks({
            blocked: dueTask({ id: "blocked", status: "Blocked", estimatePomos: 2 }),
        });

        expect(await screen.findByText("You're all caught up for today. Great work!")).toBeInTheDocument();
        expect(screen.queryByText("2p in scope")).not.toBeInTheDocument();
        expect(screen.queryByText(/Due now/)).not.toBeInTheDocument();
    });

    it("includes Waiting and prerequisite-gated due Tasks", async () => {
        await renderWithTasks({
            prereq: makePMTask({ id: "prereq" }),
            waiting: dueTask({
                id: "waiting",
                status: "In Progress",
                waiting: { type: "agent", since: "2026-01-01T00:00:00Z" },
            }),
            dependent: dueTask({ id: "dependent", relatedTo: ["prereq"] }),
        });

        await waitFor(() => expect(finishLabel()).toBe(timeFormatter.format(new Date(2026, 7, 12, 10, 55))));
        expect(screen.getByText("2p in scope")).toBeInTheDocument();
        expect(screen.getByText("Due now · 2p")).toBeInTheDocument();
    });

    it("shows no calendar note when no calendar is connected", async () => {
        const { access, fetchBusyIntervals } = makeBusyAccess();
        fetchBusyIntervals.mockRejectedValue(new GoogleCalendarIntegrationError("GOOGLE_CALENDAR_NOT_CONFIGURED", "not connected"));
        const store = createRangeStore({ dataAccess: access });

        await renderWithTasks({ due: dueTask() }, {}, undefined, store);

        await waitFor(() => expect(store.peekBusy(new Date(2026, 7, 12, 0), new Date(2026, 7, 12, 22)).error).not.toBeNull());
        expect(screen.queryByText("Meetings not included")).not.toBeInTheDocument();
    });

    it("shows Meetings not included when the first calendar read fails", async () => {
        const { access, fetchBusyIntervals } = makeBusyAccess();
        fetchBusyIntervals.mockRejectedValue(new Error("offline"));
        const store = createRangeStore({ dataAccess: access });

        await renderWithTasks({ due: dueTask() }, {}, undefined, store);

        expect(await screen.findByText("Meetings not included")).toBeInTheDocument();
    });

    it("shows Meetings not included when every source failed and there are no intervals", async () => {
        const { access, fetchBusyIntervals } = makeBusyAccess();
        fetchBusyIntervals.mockResolvedValue(busyResult({
            intervals: [],
            sources: [{ connectionId: "connection-1", accountEmail: null, calendarCount: 1, busyMinutes: 0, errorCode: "GOOGLE_UPSTREAM_ERROR" }],
        }));
        const store = createRangeStore({ dataAccess: access });

        await renderWithTasks({ due: dueTask() }, {}, undefined, store);

        expect(await screen.findByText("Meetings not included")).toBeInTheDocument();
    });

    it("keeps the meetings and shows no note after a failed read following a good one", async () => {
        const { access, fetchBusyIntervals } = makeBusyAccess();
        fetchBusyIntervals.mockResolvedValue(busyResult({
            intervals: [{
                start: new Date(2026, 7, 12, 10, 30).toISOString(),
                end: new Date(2026, 7, 12, 11, 30).toISOString(),
            }],
        }));
        const store = createRangeStore({ dataAccess: access });

        await renderWithTasks({ due: dueTask({ estimatePomos: 2 }) }, {}, undefined, store);
        expect(await screen.findByText("Meetings 1h")).toBeInTheDocument();

        fetchBusyIntervals.mockRejectedValue(new Error("offline"));
        await act(async () => {
            await store.forceBusy(new Date(2026, 7, 12, 0), new Date(2026, 7, 12, 22)).catch(() => undefined);
        });
        await waitFor(() => expect(store.peekBusy(new Date(2026, 7, 12, 0), new Date(2026, 7, 12, 22)).error).not.toBeNull());
        expect(screen.getByText("Meetings 1h")).toBeInTheDocument();
        expect(screen.queryByText("Meetings not included")).not.toBeInTheDocument();
    });

    it("shows no calendar note while the first read is still loading", async () => {
        const { access, fetchBusyIntervals } = makeBusyAccess();
        fetchBusyIntervals.mockReturnValue(new Promise<GoogleCalendarBusyResult>(() => undefined));
        const store = createRangeStore({ dataAccess: access });

        await renderWithTasks({ due: dueTask() }, {}, undefined, store);

        await waitFor(() => expect(fetchBusyIntervals).toHaveBeenCalled());
        expect(finishLabel()).toBe(timeFormatter.format(new Date(2026, 7, 12, 10, 25)));
        expect(screen.queryByText("Meetings not included")).not.toBeInTheDocument();
    });

    it("requests today's 09:00-22:00 Busy time before Start of day and counts work from 09:00", async () => {
        vi.setSystemTime(new Date(2026, 7, 12, 7, 0, 0));
        const { access, fetchBusyIntervals } = makeBusyAccess();
        fetchBusyIntervals.mockResolvedValue(busyResult());
        const store = createRangeStore({ dataAccess: access });

        await renderWithTasks({ due: dueTask() }, {}, {
            settings: { ...defaultSettings, start_of_day: "09:00", end_of_day: "22:00" },
        }, store);

        await waitFor(() => expect(fetchBusyIntervals).toHaveBeenCalledWith({
            timeMin: new Date(2026, 7, 12, 9, 0).toISOString(),
            timeMax: new Date(2026, 7, 12, 22, 0).toISOString(),
        }));
        await waitFor(() => expect(finishLabel()).toBe(timeFormatter.format(new Date(2026, 7, 12, 9, 25))));
    });

    it("counts a running break before the next Work period", async () => {
        const breakTimer = makeActiveTimer({
            task_id: "app-break",
            kind: "ShortBreak",
            started_at: new Date(2026, 7, 12, 10, 0).toISOString(),
            ends_at: new Date(2026, 7, 12, 10, 3).toISOString(),
            planned_secs: 300,
            accumulated_secs: 120,
        });

        await renderWithTasks({ due: dueTask() }, {}, { timer: breakTimer });

        await waitFor(() => expect(finishLabel()).toBe(timeFormatter.format(new Date(2026, 7, 12, 10, 28))));
        expect(screen.getByText("Breaks 3m")).toBeInTheDocument();
    });

    it("reduces remaining work for a running Work period", async () => {
        const appTask = makeAppTask("app-running", "Running work");
        const workTimer = makeActiveTimer({
            task_id: appTask.id,
            kind: "Work",
            started_at: new Date(2026, 7, 12, 10, 0).toISOString(),
            window_started_at: new Date(2026, 7, 12, 10, 0).toISOString(),
            ends_at: new Date(2026, 7, 12, 10, 25).toISOString(),
            planned_secs: 1500,
        });
        vi.setSystemTime(new Date(2026, 7, 12, 10, 12, 0));

        await renderWithTasks({
            due: dueTask({ appTaskId: appTask.id, estimatePomos: 2 }),
        }, {}, { tasks: { [appTask.id]: appTask }, active_task: appTask.id, timer: workTimer });

        await waitFor(() => expect(finishLabel()).toBe(timeFormatter.format(new Date(2026, 7, 12, 10, 55))));
        expect(screen.getByText("Focus 38m")).toBeInTheDocument();
        expect(screen.getByText("Breaks 5m")).toBeInTheDocument();
    });
});

describe("TimerPanel today surface", () => {
    it("selects an already-Done task from Done today and keeps its details panel open", async () => {
        await renderWithTasks({ done: makePMTask({ id: "done", title: "Finished Today task", status: "Done", completedAt: new Date().toISOString() }) });
        const todayRegion = screen.getByRole("region", { name: "Today" });
        fireEvent.click(within(todayRegion).getByRole("button", { name: /Today/ }));
        fireEvent.click(await within(todayRegion).findByRole("button", { name: "Done today (1)" }));
        fireEvent.click(within(todayRegion).getByRole("button", { name: "Select Finished Today task" }));
        await waitFor(() => expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("done"));
        const details = document.getElementById("timer-task-details-panel")!;
        expect(details).toHaveAttribute("aria-hidden", "false");
        expect(within(details).getByText("Finished Today task")).toBeInTheDocument();
    });

    it.each([
        ["Done", "Complete selected PM task"],
        ["archived", "Archive selected PM task"],
    ])("clears a waiting Today selection and closes details when it becomes %s", async (_state, action) => {
        await renderWithTasks({ today: makePMTask({ id: "today", title: "Waiting Today task", estimatePomos: 2,
            dueDate: toLocalDateKey(new Date()),
            waiting: { type: "agent", since: "2026-01-01T00:00:00Z" } }) });
        const todayRegion = screen.getByRole("region", { name: "Today" });
        fireEvent.click(within(todayRegion).getByRole("button", { name: /Today/ }));
        fireEvent.click(await screen.findByRole("button", { name: "Select Waiting Today task" }));
        await waitFor(() => expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("today"));
        expect(document.getElementById("timer-task-details-panel")).toHaveAttribute("aria-hidden", "false");

        fireEvent.click(screen.getByRole("button", { name: action }));

        await waitFor(() => expect(screen.getByTestId("pm-selected-task")).toBeEmptyDOMElement());
        expect(document.getElementById("timer-task-details-panel")).toHaveAttribute("aria-hidden", "true");
        expect(within(todayRegion).queryByRole("button", { name: "Select Waiting Today task" })).not.toBeInTheDocument();
        expect(within(todayRegion).queryByRole("img", { name: "Waiting on agent" })).not.toBeInTheDocument();
    });

    it("returns details to the running task after the explicit Today task becomes Done", async () => {
        const task = makeAppTask("running", "Running work");
        await renderWithTasks({
            running: makePMTask({ id: "running", appTaskId: task.id, title: "Running PM task", estimatePomos: 2 }),
            today: makePMTask({ id: "today", title: "Waiting Today task", estimatePomos: 2, dueDate: toLocalDateKey(new Date()), waiting: { type: "agent", since: "2026-01-01T00:00:00Z" } }),
        }, {}, { tasks: { [task.id]: task }, active_task: task.id, timer: makeActiveTimer({ task_id: task.id }) });
        const todayRegion = screen.getByRole("region", { name: "Today" });
        fireEvent.click(within(todayRegion).getByRole("button", { name: /Today/ }));
        fireEvent.click(await screen.findByRole("button", { name: "Select Waiting Today task" }));
        await waitFor(() => expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("today"));
        fireEvent.click(screen.getByRole("button", { name: "Complete selected PM task" }));
        await waitFor(() => expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("running"));
        const details = document.getElementById("timer-task-details-panel")!;
        expect(details).toHaveAttribute("aria-hidden", "false");
        expect(within(details).getByText("Running PM task")).toBeInTheDocument();
        expect(within(details).queryByText("Waiting Today task")).not.toBeInTheDocument();
    });

    it("renders the today surface below the projected-finish card", async () => {
        await renderWithTasks({
            today: makePMTask({ id: "today", title: "Due today", estimatePomos: 1, dueDate: toLocalDateKey(new Date()) }),
        });

        await waitFor(() => expect(screen.getByRole("region", { name: "Projected finish" })).toBeInTheDocument());
        const projectionLabel = screen.getByRole("region", { name: "Projected finish" });
        const todayRegion = screen.getByRole("region", { name: "Today" });
        expect(projectionLabel.compareDocumentPosition(todayRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        const toggle = within(todayRegion).getByRole("button", { name: /Today/ });
        expect(within(toggle).getByText("1 work period left")).toBeInTheDocument();
    });

    it("selects a today task in the project manager and opens its details panel", async () => {
        await renderWithTasks({
            today: makePMTask({ id: "today", title: "Due today task", estimatePomos: 1, dueDate: toLocalDateKey(new Date()) }),
        });

        const todayRegion = screen.getByRole("region", { name: "Today" });
        const toggle = within(todayRegion).getByRole("button", { name: /Today/ });
        await waitFor(() => expect(within(toggle).getByText("1 work period left")).toBeInTheDocument());
        fireEvent.click(toggle);
        fireEvent.click(await screen.findByRole("button", { name: "Select Due today task" }));

        await waitFor(() => expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("today"));
        const details = document.getElementById("timer-task-details-panel");
        expect(details).not.toBeNull();
        await waitFor(() => expect(within(details!).getByText("Due today task")).toBeInTheDocument());
    });

    it("opens details for a selected today task even while another task is running", async () => {
        const runningAppTask = makeAppTask("app-running", "Running application task");
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { [runningAppTask.id]: runningAppTask },
            active_task: runningAppTask.id,
            timer: makeActiveTimer({ task_id: runningAppTask.id }),
        }));
        await data.savePMState({
            projects: {},
            tasks: {
                running: makePMTask({ id: "running", title: "Running project task", appTaskId: runningAppTask.id, estimatePomos: 1, dueDate: toLocalDateKey(new Date()) }),
                today: makePMTask({ id: "today", title: "Due today task", estimatePomos: 1, dueDate: toLocalDateKey(new Date()) }),
            },
            meta: { initializedAt: "2026-01-01T00:00:00.000Z" },
        });
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("2 work periods left")).toBeInTheDocument());
        const todayRegion = screen.getByRole("region", { name: "Today" });
        fireEvent.click(within(todayRegion).getByRole("button", { name: /Today/ }));
        fireEvent.click(await screen.findByRole("button", { name: "Select Due today task" }));

        await waitFor(() => expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("today"));
        const details = document.getElementById("timer-task-details-panel");
        await waitFor(() => expect(within(details!).getByText("Due today task")).toBeInTheDocument());
        expect(within(details!).queryByText("Running project task")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Switch" }));
        fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
        expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("today");
        expect(within(details!).getByText("Due today task")).toBeInTheDocument();
        // An explicit Today selection is not the aside's auto-selection and
        // remains selected after closing its details.
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("today");
    });
});


describe("TimerPanel panel visibility", () => {
    async function renderVisibilityPage() {
        const appTask = { ...makeAppTask("visibility-app", "Visibility work") };
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { [appTask.id]: appTask },
            active_task: appTask.id,
        }));
        await data.savePMState({
            projects: {},
            tasks: {
                today: makePMTask({
                    id: "today",
                    title: "Visibility task",
                    appTaskId: appTask.id,
                    estimatePomos: 2,
                    dueDate: toLocalDateKey(new Date()),
                }),
            },
            meta: { initializedAt: "2026-01-01T00:00:00.000Z" },
        });
        const view = render(wrap(data));
        await waitFor(() => expect(screen.getByRole("region", { name: "Projected finish" })).toBeInTheDocument());
        return { data, ...view };
    }

    const projectionRange = () => screen.queryByRole("region", { name: "Projected finish" });
    const todayRegion = () => screen.queryByRole("region", { name: "Today" });

    it("shows both blocks and both controls by default", async () => {
        await renderVisibilityPage();

        expect(projectionRange()).not.toBeNull();
        expect(todayRegion()).not.toBeNull();
        expect(screen.getByRole("button", { name: "Hide projected finish" })).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByRole("button", { name: "Hide Today view" })).toHaveAttribute("aria-pressed", "true");
    });

    it("hides only the projections while keeping the Today view", async () => {
        await renderVisibilityPage();

        fireEvent.click(screen.getByRole("button", { name: "Hide projected finish" }));

        expect(projectionRange()).toBeNull();
        expect(todayRegion()).not.toBeNull();
        expect(screen.getByRole("button", { name: "Show projected finish" })).toHaveAttribute("aria-pressed", "false");
    });

    it("hides only the Today view while keeping the projections", async () => {
        await renderVisibilityPage();

        fireEvent.click(screen.getByRole("button", { name: "Hide Today view" }));

        expect(todayRegion()).toBeNull();
        expect(projectionRange()).not.toBeNull();
        expect(screen.getByRole("button", { name: "Show Today view" })).toHaveAttribute("aria-pressed", "false");
    });

    it("hides both blocks and brings each back independently", async () => {
        await renderVisibilityPage();

        fireEvent.click(screen.getByRole("button", { name: "Hide projected finish" }));
        fireEvent.click(screen.getByRole("button", { name: "Hide Today view" }));

        expect(projectionRange()).toBeNull();
        expect(todayRegion()).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Show projected finish" }));
        expect(projectionRange()).not.toBeNull();
        expect(todayRegion()).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Show Today view" }));
        expect(projectionRange()).not.toBeNull();
        expect(todayRegion()).not.toBeNull();
    });

    it("restores the hidden state after a remount", async () => {
        const { data, unmount } = await renderVisibilityPage();

        fireEvent.click(screen.getByRole("button", { name: "Hide projected finish" }));
        fireEvent.click(screen.getByRole("button", { name: "Hide Today view" }));
        unmount();

        render(wrap(data));
        await waitFor(() => expect(screen.getByRole("button", { name: "Show projected finish" })).toBeInTheDocument());

        expect(projectionRange()).toBeNull();
        expect(todayRegion()).toBeNull();
        expect(screen.getByRole("button", { name: "Show Today view" })).toHaveAttribute("aria-pressed", "false");
    });

    it("leaves the aging banner, focus progress, and mode switch in place when both blocks are hidden", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 8, 20, 10, 0, 0));
        try {
            const appTask = makeAppTask("regression-app", "Regression work");
            const data = new InMemoryDataAccess(makeAppState({
                tasks: { [appTask.id]: appTask },
                active_task: appTask.id,
            }));
            await data.savePMState({
                projects: {},
                tasks: {
                    today: makePMTask({
                        id: "today",
                        title: "Regression task",
                        appTaskId: appTask.id,
                        estimatePomos: 2,
                        dueDate: toLocalDateKey(new Date()),
                    }),
                },
                meta: { initializedAt: "2026-01-01T00:00:00.000Z" },
            });
            await seedCollections(data, { todos: [makeAgingTodo("todo-1", { title: "Stale item" })] });
            render(wrap(data, undefined, <TodoHydrationProbe />, false, true));
            await waitFor(() => expect(screen.getByTestId("todo-hydrated")).toHaveTextContent("yes"));
            await waitFor(() => expect(screen.getByRole("region", { name: "Projected finish" })).toBeInTheDocument());

            fireEvent.click(screen.getByRole("button", { name: "Hide projected finish" }));
            fireEvent.click(screen.getByRole("button", { name: "Hide Today view" }));

            expect(projectionRange()).toBeNull();
            expect(todayRegion()).toBeNull();
            expect(screen.getByTestId("aging-todos-banner")).toBeVisible();
            expect(screen.getByText(/Focus progress:/)).toBeInTheDocument();
            expect(screen.getByRole("button", { name: "Timer" })).toBeInTheDocument();
            expect(screen.getByRole("button", { name: "Quick add" })).toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });
});


describe("focus window display", () => {
    it("keeps the ring and elapsed display after a switch and labels the stop action End focus", async () => {
        const nowMs = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(nowMs);
        try {
            const first = makeAppTask("first", "First");
            const second = makeAppTask("second", "Second");
            const data = new InMemoryDataAccess(makeAppState({ tasks: { first, second }, active_task: first.id,
                timer: makeActiveTimer({ task_id: first.id, started_at: new Date(nowMs - 600000).toISOString(),
                    ends_at: new Date(nowMs + 900000).toISOString(), planned_secs: 1500,
                    window_started_at: new Date(nowMs - 600000).toISOString() }) }), { now: () => new Date(nowMs) });
            const view = render(wrap(data, second.id));
            await screen.findByRole("button", { name: "End focus" });
            expect(screen.getByText("10m / 25m")).toBeInTheDocument();
            const ring = () => view.container.querySelector('[style*="conic-gradient"]') as HTMLElement;
            const before = ring().style.background;
            expect(before).toContain("40%");
            fireEvent.click(screen.getByRole("button", { name: "Switch active timer task" }));
            await waitFor(() => expect(data.store.state.timer?.task_id).toBe(second.id));
            expect(data.store.state.timer?.planned_secs).toBe(900);
            await waitFor(() => expect(screen.getByText(/Focus progress:/).textContent).toContain("0p done"));
            expect(ring().style.background).toBe(before);
            expect(screen.getByText("10m / 25m")).toBeInTheDocument();
            fireEvent.click(screen.getByRole("button", { name: "End focus" }));
            await waitFor(() => expect(data.store.state.timer).toBeNull());
        } finally { clock.mockRestore(); }
    });
});


describe("timer colour tokens", () => {
    async function renderTimer(overrides: Parameters<typeof makeActiveTimer>[0]) {
        const task = makeAppTask("a", "Task A");
        const timer = makeActiveTimer({ task_id: task.id, ...overrides });
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { a: task },
            active_task: task.id,
            timer,
        }));
        const view = render(wrap(data));
        await screen.findByText(timer.paused ? "PAUSED" : timer.kind.toUpperCase());
        return view.container.querySelector('[style*="conic-gradient"]') as HTMLElement;
    }

    it.each([
        { kind: "Work" as const, token: "--timer-ring-work" },
        { kind: "ShortBreak" as const, token: "--timer-ring-break" },
        { kind: "LongBreak" as const, token: "--timer-ring-break" },
    ])("uses $token for $kind", async ({ kind, token }) => {
        const ring = await renderTimer({ kind });
        expect(ring.style.background).toContain(token);
    });

    it.each(["Work", "ShortBreak", "LongBreak"] as const)("keeps the %s ring while paused", async (kind) => {
        const ring = await renderTimer({
            kind,
            paused: true,
            paused_remaining_secs: 900,
        });
        expect(ring.style.background).toContain(kind === "Work" ? "--timer-ring-work" : "--timer-ring-break");
    });

    it.each([
        { kind: "Work" as const, label: "WORK", classes: ["bg-indigo-600/20", "text-indigo-300"] },
        { kind: "ShortBreak" as const, label: "SHORTBREAK", classes: ["bg-break-600/20", "text-break-300"] },
        { kind: "LongBreak" as const, label: "LONGBREAK", classes: ["bg-break-600/20", "text-break-300"] },
    ])("uses the token badge colours for $label", async ({ kind, label, classes }) => {
        await renderTimer({ kind });
        expect(screen.getByText(label)).toHaveClass(...classes);
    });
});


it.each([
    { status: "Done" as const }, { status: "Blocked" as const }, { isArchived: true },
    { waiting: { type: "person" as const, since: "2026-01-01T00:00:00Z" } },
])("refreshes open sheet candidates when a PM task becomes ineligible: %j", async (patch) => {
    const view = await setupHandoff();
    fireEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: /Task B/ })).toBeVisible();
    await act(async () => { view.current.pm.updateTask("pb", patch); });
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /Task B/ })).toBeNull();
});

it("refreshes open sheet candidates when the backend is archived", async () => {
    const view = await setupHandoff();
    fireEvent.click(screen.getByRole("button", { name: "Switch" }));
    await act(async () => { await view.current.app.archiveTask("b"); });
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /Task B/ })).toBeNull();
});


it("rechecks project workability using the sheet's open-time date", async () => {
    const view = await setupHandoff();
    const opened = new Date();
    const today = opened.getDay();
    const tomorrow = (today + 1) % 7 as NonNullable<Project["workableDays"]>[number];
    const p = { ...makeProject("p"), workableDays: [today as NonNullable<Project["workableDays"]>[number]] };
    // Introduce the project through the provider's supported creation/update API.
    let projectId!: string;
    await act(async () => {
        const created = view.current.pm.createProject("Scheduled");
        projectId = created.id;
    });
    await act(async () => {
        view.current.pm.updateProject(projectId, { workableDays: p.workableDays });
        view.current.pm.updateTask("pb", { projectId });
    });
    fireEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: /Task B/ })).toBeVisible();
    // Move the wall clock to tomorrow while the sheet retains today's date.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(new Date(opened.getTime() + 86_400_000));
        await act(async () => { view.current.pm.updateTask("pb", { title: "Task B updated" }); });
        expect(within(screen.getByRole("dialog")).getByRole("button", { name: /Task B updated/ })).toBeVisible();
    } finally { vi.useRealTimers(); }
    await act(async () => { view.current.pm.updateProject(projectId, { workableDays: [tomorrow] }); });
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /Task B/ })).toBeNull();
});

const CARD_NOW = "2026-11-09T14:00:00.000Z";
const CARD_MEMO = { whereIAm: "Card parser draft", nextAction: "Card error tests", blocker: "Card schema question", savedAt: "2026-11-09T13:52:00.000Z" };
type CardControls = HandoffControls & { memo: ReturnType<typeof useResumeMemo> };
function CardProbe({ onChange }: { onChange: (value: CardControls) => void }) {
    const app = useAppState();
    const pm = usePM();
    const memo = useResumeMemo();
    useLayoutEffect(() => onChange({ app, pm, memo }), [app, pm, memo, onChange]);
    return null;
}
function cardLog(taskId = "a", wasBreak = false, duration = 0): AppStateData["logs"][number] {
    return { id: `history-${taskId}`, task_id: taskId, was_break: wasBreak, break_skipped: wasBreak,
        duration_minutes: duration, finished_at: "2026-11-09T13:00:00.000Z" };
}
async function setupResumeCard(options: {
    reason?: TimerEnterReason;
    state?: Partial<AppStateData>;
    pmTasks?: Record<string, PMTask>;
} = {}) {
    const reason = options.reason ?? "resume";
    const initialTimer = reason === "start" ? null : makeActiveTimer({
        task_id: reason === "switch" || reason === "break-end" ? "b" : "a",
        kind: reason === "break-end" ? "ShortBreak" : "Work",
        paused: reason === "resume", paused_remaining_secs: reason === "resume" ? 1500 : 0,
        started_at: CARD_NOW, window_started_at: CARD_NOW,
        ends_at: new Date(Date.parse(CARD_NOW) + (reason === "break-end" ? 1000 : 1_500_000)).toISOString(),
    });
    const data = new InMemoryDataAccess(makeAppState({
        tasks: { a: makeAppTask("a", "Task A"), b: makeAppTask("b", "Task B") },
        active_task: reason === "switch" ? "b" : "a", timer: initialTimer, ...options.state,
    }));
    await data.savePMState({ projects: {}, tasks: options.pmTasks ?? {
        pa: makePMTask({ id: "pa", title: "PM title differs", appTaskId: "a", estimatePomos: 2 }),
        pb: makePMTask({ id: "pb", title: "Task B", appTaskId: "b", estimatePomos: 2 }),
    }, meta: { initializedAt: CARD_NOW } });
    let current!: CardControls;
    const tree = () => wrap(data, undefined, <CardProbe onChange={value => { current = value; }} />, true);
    const view = render(tree());
    await waitFor(() => expect(current?.app.state).not.toBeNull());
    await waitFor(() => expect(Object.keys(current.pm.state.tasks)).toHaveLength(Object.keys(options.pmTasks ?? { pa: 1, pb: 1 }).length));
    async function enter() {
        await act(async () => {
            if (reason === "start") await current.app.startWork();
            else if (reason === "resume") await current.app.resumeTimer();
            else if (reason === "switch") await current.app.setActiveTask("a");
            else {
                vi.setSystemTime(new Date(Date.parse(initialTimer!.ends_at) + 1));
                await current.app.completeTimer();
            }
        });
        await waitFor(() => expect(current.memo.lastEnter?.reason).toBe(reason));
    }
    return { ...view, data, tree, enter, get current() { return current; } };
}
const resumeCard = () => screen.queryByRole("region", { name: "Resume Task A" });

describe("TimerPanel resume card integration", () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(CARD_NOW)); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    it("keeps the timer running and shows the Resume note after retiring the earlier duplicate", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard({ pmTasks: {
            retired: makePMTask({ id: "retired", appTaskId: "a", sortOrder: 0, isArchived: true }),
            keeper: makePMTask({ id: "keeper", appTaskId: "a", sortOrder: 1 }),
        } });
        await view.enter();
        expect(screen.queryByText("Completed")).toBeNull();
        expect(screen.getByRole("button", { name: "Pause" })).toBeVisible();
        expect(resumeCard()).toHaveTextContent(CARD_MEMO.whereIAm);
    });

    it.each([
        { reason: "resume", ageMs: 30 * 60_000, weight: "full" },
        { reason: "switch", ageMs: 2 * 60 * 60_000, weight: "full" },
        { reason: "start", ageMs: 2 * 60 * 60_000 + 1, weight: "dimmed-line" },
        { reason: "break-end", ageMs: 60_000, weight: "dimmed-line" },
    ] as const)("T12 $reason with memo age $ageMs has weight $weight without requiring logs", async ({ reason, ageMs, weight }) => {
        resumeStore.saveResumeNote("a", { ...CARD_MEMO, savedAt: new Date(Date.parse(CARD_NOW) - ageMs).toISOString() });
        const view = await setupResumeCard({ reason });
        expect(resumeCard()).toBeNull();
        await view.enter();
        expect(resumeCard()).toHaveAttribute("data-weight", weight);
        expect(resumeCard()).toHaveTextContent("Task A");
        expect(resumeCard()).toHaveTextContent(CARD_MEMO.whereIAm);
        expect(resumeCard()).toHaveTextContent(CARD_MEMO.nextAction);
        expect(resumeCard()).toHaveTextContent(CARD_MEMO.blocker);
        vi.setSystemTime(new Date(Date.parse(CARD_NOW) + 5 * 60 * 60_000));
        // A metadata render must not age a card relative to the wall clock.
        await act(async () => { view.current.pm.setSelectedTask("pb"); });
        expect(resumeCard()).toHaveAttribute("data-weight", weight);
    });

    it.each(["start", "resume", "switch"] as const)("T12 %s with a zero-minute non-break task log shows the full empty state", async reason => {
        const view = await setupResumeCard({ reason, state: { logs: [cardLog()] } });
        await view.enter();
        expect(resumeCard()).toHaveAttribute("data-weight", "full");
        expect(within(resumeCard()!).getByText("No note from your last exit")).toBeVisible();
        expect(within(resumeCard()!).getByRole("button", { name: "Add note" })).toBeVisible();
    });

    it.each([
        { history: "brand-new", logs: [], credit: 0 },
        { history: "aggregate-only credit", logs: [], credit: 3 },
        { history: "break/skip-only history", logs: [cardLog("a", true)], credit: 0 },
        { history: "another task's work", logs: [cardLog("b")], credit: 0 },
    ])("T12 start without a memo and $history shows no card", async ({ logs, credit }) => {
        const view = await setupResumeCard({ reason: "start", state: {
            tasks: { a: { ...makeAppTask("a", "Task A"), completed_pomodoros: credit } }, logs,
        }, pmTasks: { pa: makePMTask({ id: "pa", appTaskId: "a", workedPomos: 8 }) } });
        await view.enter();
        expect(resumeCard()).toBeNull();
    });

    it("T12 break-end without a memo shows nothing despite prior work", async () => {
        const view = await setupResumeCard({ reason: "break-end", state: { logs: [cardLog()] } });
        await view.enter();
        expect(resumeCard()).toBeNull();
    });

    it.each(["resume", "start", "switch", "break-end"] as const)("T12 dismissed memo stays hidden on %s without becoming an empty card", async reason => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        resumeStore.dismissResumeNote("a", CARD_NOW);
        const view = await setupResumeCard({ reason, state: { logs: [cardLog()] } });
        await view.enter();
        expect(resumeCard()).toBeNull();
        expect(screen.queryByText("No note from your last exit")).toBeNull();
    });

    it("T12 mismatched enter/task hides, regardless of selected details", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard();
        await view.enter();
        expect(resumeCard()).toBeVisible();
        await act(async () => { view.current.pm.setSelectedTask("pb"); });
        expect(resumeCard()).toHaveAttribute("data-task-id", "a");
        // Snapshot refresh changes the occupant silently, retaining the old enter.
        view.data.store.state.timer = { ...view.data.store.state.timer!, task_id: "b" };
        await act(async () => { await view.current.app.refresh(); });
        expect(view.current.memo.lastEnter?.taskId).toBe("a");
        expect(screen.queryByRole("region", { name: /^Resume / })).toBeNull();
    });

    it("pause, save, resume shows fields and age; any leave hides the card", async () => {
        const view = await setupMemoTimer();
        fireEvent.click(screen.getByRole("button", { name: "Pause" }));
        await screen.findByRole("dialog");
        fireEvent.change(screen.getByLabelText("Where I am"), { target: { value: CARD_MEMO.whereIAm } });
        fireEvent.change(screen.getByLabelText("Next action"), { target: { value: CARD_MEMO.nextAction } });
        fireEvent.change(screen.getByLabelText("Open question or blocker (optional)"), { target: { value: CARD_MEMO.blocker } });
        fireEvent.click(screen.getByRole("button", { name: "Save note" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(resumeCard()).toBeNull();
        vi.setSystemTime(new Date(Date.parse(CARD_NOW) + 8 * 60_000));
        fireEvent.click(screen.getByRole("button", { name: "Resume" }));
        await waitFor(() => expect(resumeCard()).toHaveAttribute("data-weight", "full"));
        expect(resumeCard()).toHaveTextContent("8 min ago");
        expect(resumeCard()).toHaveTextContent(CARD_MEMO.whereIAm);
        expect(resumeCard()).toHaveTextContent(CARD_MEMO.nextAction);
        expect(resumeCard()).toHaveTextContent(CARD_MEMO.blocker);
        fireEvent.click(screen.getByRole("button", { name: "End focus" }));
        await screen.findByRole("dialog");
        expect(resumeCard()).toBeNull();
        expect(view.data.store.state.timer).toBeNull();
    });

    it("cold mount with a running timer and memo invents no card or enter", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard({ state: { timer: makeActiveTimer({ task_id: "a" }) } });
        await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 10)); });
        expect(view.current.memo.lastEnter).toBeNull();
        expect(resumeCard()).toBeNull();
    });

    it("renders no card without the optional provider even after a real enter", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupHandoff({ paused: true });
        await act(async () => { await view.current.app.resumeTimer(); });
        expect(resumeCard()).toBeNull();
        expect(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    });

    it("uses Work occupant over active_task and ignores title-fallback PM metadata", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard({ state: { active_task: "b" }, pmTasks: {
            // An unrelated, archived title match must not make Task A gone.
            wrong: makePMTask({ id: "wrong", title: "Task A", appTaskId: "b", isArchived: true }),
        } });
        await view.enter();
        expect(resumeCard()).toHaveAttribute("data-task-id", "a");
        expect(view.current.app.state?.active_task).toBe("b");
        expect(resumeCard()).toHaveTextContent(CARD_MEMO.whereIAm);
    });

    it("uses active_task during a break or idle, independent of the break occupant and open details", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard();
        await view.enter();
        fireEvent.click(screen.getByRole("button", { name: "Task Details" }));
        await act(async () => { view.current.pm.setSelectedTask("pb"); });
        view.data.store.state.timer = makeActiveTimer({ task_id: "b", kind: "ShortBreak" });
        await act(async () => { await view.current.app.refresh(); });
        expect(resumeCard()).toHaveAttribute("data-task-id", "a");
        expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("pb");
        view.data.store.state.timer = null;
        await act(async () => { await view.current.app.refresh(); });
        expect(resumeCard()).toHaveAttribute("data-task-id", "a");
    });

    it.each(["finalize", "app archive", "PM archive", "missing app"])("hides on %s and retains the stored memo", async terminal => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard();
        await view.enter();
        expect(resumeCard()).toBeVisible();
        await act(async () => {
            if (terminal === "finalize") await view.current.app.finalizeTask("a");
            else if (terminal === "app archive") await view.current.app.archiveTask("a");
            else if (terminal === "PM archive") view.current.pm.updateTask("pa", { isArchived: true });
            else {
                delete view.data.store.state.tasks.a;
                await view.current.app.refresh();
            }
        });
        expect(resumeCard()).toBeNull();
        expect(resumeStore.getResumeNote("a")).toEqual(CARD_MEMO);
        if (terminal === "PM archive") expect(view.current.app.state?.tasks.a.archived).toBe(false);
    });

    it("stays absent for a completed occupant", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard({ reason: "resume", state: {
            tasks: { a: { ...makeAppTask("a", "Task A"), completed_at: CARD_NOW }, b: makeAppTask("b", "Task B") },
        } });
        await view.enter();
        expect(view.current.memo.lastEnter?.reason).toBe("resume");
        expect(resumeCard()).toBeNull();
    });

    it("permits missing PM metadata and stays visible when a valid link arrives", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard({ pmTasks: {} });
        await view.enter();
        expect(resumeCard()).toBeVisible();
        await act(async () => {
            const task = await view.current.pm.createTask("Delayed metadata");
            view.current.pm.updateTask(task.id, { appTaskId: "a" });
        });
        expect(resumeCard()).toBeVisible();
    });

    it("persists existing-note dismissal across remount/enters until a shared-sheet save clears it", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard();
        await view.enter();
        fireEvent.click(within(resumeCard()!).getByRole("button", { name: "Dismiss" }));
        await waitFor(() => expect(resumeCard()).toBeNull());
        expect(resumeStore.getResumeNote("a")?.dismissedAt).toBe(CARD_NOW);
        expect(view.current.memo.notesVersion).toBe(1);
        view.rerender(view.tree());
        expect(resumeCard()).toBeNull();
        view.unmount();
        const remount = render(view.tree());
        await waitFor(() => expect(view.current.app.state?.timer?.task_id).toBe("a"));
        await act(async () => { await view.current.app.pauseTimer(); });
        await screen.findByRole("dialog");
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        vi.setSystemTime(new Date(Date.parse(CARD_NOW) + 60_000));
        await view.enter();
        expect(resumeCard()).toBeNull();
        await act(async () => { view.current.memo.openMemo("a"); });
        await screen.findByRole("dialog");
        fireEvent.change(screen.getByLabelText("Next action"), { target: { value: "Replacement action" } });
        fireEvent.click(screen.getByRole("button", { name: "Save note" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(resumeCard()).toHaveTextContent("Replacement action");
        expect(resumeStore.getResumeNote("a")?.dismissedAt).toBeUndefined();
        expect(view.current.memo.notesVersion).toBe(1);
        remount.unmount();
    });

    it("keeps the card visible and notesVersion unchanged when persistent dismiss fails", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard();
        await view.enter();
        vi.spyOn(resumeStore, "dismissResumeNote").mockReturnValue(false);
        fireEvent.click(within(resumeCard()!).getByRole("button", { name: "Dismiss" }));
        expect(resumeCard()).toBeVisible();
        expect(view.current.memo.notesVersion).toBe(0);
        expect(resumeStore.getResumeNote("a")?.dismissedAt).toBeUndefined();
    });

    it("dismisses the empty state in memory without writes/version changes, then re-shows only for a different enter at", async () => {
        const view = await setupResumeCard({ state: { logs: [cardLog()] } });
        await view.enter();
        const dismiss = vi.spyOn(resumeStore, "dismissResumeNote");
        const save = vi.spyOn(resumeStore, "saveResumeNote");
        const writes = vi.spyOn(Storage.prototype, "setItem");
        fireEvent.click(within(resumeCard()!).getByRole("button", { name: "Dismiss" }));
        expect(resumeCard()).toBeNull();
        view.rerender(view.tree());
        await act(async () => { view.current.pm.setSelectedTask("pb"); });
        expect(resumeCard()).toBeNull();
        expect(dismiss).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(writes.mock.calls.filter(([key]) => key === resumeStore.RESUME_NOTE_STORAGE_KEY)).toHaveLength(0);
        expect(view.current.memo.notesVersion).toBe(0);
        await act(async () => { await view.current.app.pauseTimer(); });
        await screen.findByRole("dialog");
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        await view.enter(); // A different event object with the SAME at stays hidden.
        expect(resumeCard()).toBeNull();
        await act(async () => { await view.current.app.pauseTimer(); });
        await screen.findByRole("dialog");
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        vi.setSystemTime(new Date(Date.parse(CARD_NOW) + 60_000));
        await view.enter();
        expect(resumeCard()).toHaveTextContent("No note from your last exit");
        expect(view.current.memo.notesVersion).toBe(0);
        expect(resumeStore.getResumeNote("a")).toBeNull();
    });

    it("Add opens the single shared sheet for the Work card task and a save re-reads via notesVersion", async () => {
        const view = await setupResumeCard({ state: { active_task: "b", logs: [cardLog()] } });
        await view.enter();
        const before = structuredClone(view.data.store.state);
        fireEvent.click(within(resumeCard()!).getByRole("button", { name: "Add note" }));
        await screen.findByRole("dialog", { name: "What were you doing in Task A?" });
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
        expect(view.data.store.state).toEqual(before);
        expect(view.current.memo.lastEnter?.taskId).toBe("a");
        fireEvent.change(screen.getByLabelText("Where I am"), { target: { value: "Added from card" } });
        fireEvent.click(screen.getByRole("button", { name: "Save note" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(resumeCard()).toHaveTextContent("Added from card");
        expect(view.current.memo.notesVersion).toBe(1);
        expect(resumeStore.getResumeNote("b")).toBeNull();
    });

    it("re-reads the store on each enter and card task change", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard();
        await view.enter();
        await act(async () => { await view.current.app.pauseTimer(); });
        await screen.findByRole("dialog");
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        resumeStore.saveResumeNote("a", { ...CARD_MEMO, nextAction: "Fresh external note" });
        vi.setSystemTime(new Date(Date.parse(CARD_NOW) + 1000));
        await view.enter();
        expect(resumeCard()).toHaveTextContent("Fresh external note");
        resumeStore.saveResumeNote("b", { ...CARD_MEMO, whereIAm: "Incoming B card" });
        await act(async () => { await view.current.app.setActiveTask("b"); });
        await waitFor(() => expect(screen.getByRole("region", { name: "Resume Task B" })).toHaveTextContent("Incoming B card"));
        if (screen.queryByRole("dialog")) fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        expect(resumeCard()).toBeNull();
    });

    it("keeps the bounded card immediately before the action cluster, outside the details drawer", async () => {
        resumeStore.saveResumeNote("a", { ...CARD_MEMO, whereIAm: "x".repeat(140) });
        const view = await setupResumeCard();
        await view.enter();
        const card = resumeCard()!;
        const actionCluster = card.nextElementSibling!;
        expect(within(actionCluster as HTMLElement).getByRole("button", { name: "Waiting" })).toBeVisible();
        expect(within(actionCluster as HTMLElement).getByRole("button", { name: "Pause" })).toBeVisible();
        expect(card.closest("aside")).toBeNull();
        expect(card.closest("[aria-live]")).toBeNull();
        expect(card.parentElement).toHaveClass("min-w-0", "w-full");
        expect(card.parentElement?.parentElement).toHaveClass("min-w-0", "flex-1");
        fireEvent.click(screen.getByRole("button", { name: "Task Details" }));
        expect(document.getElementById("timer-task-details-panel")).toHaveClass("md:w-80");
        expect(card).toBeVisible();
        expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("pa");
        fireEvent.click(within(card).getByRole("button", { name: "Expand note" }));
        expect(within(card).getByText("x".repeat(140))).toBeVisible();
        expect(screen.getByTestId("pm-selected-task")).toHaveTextContent("pa");
    });

    it("hides the card while Quick add is active and restores it on Timer", async () => {
        resumeStore.saveResumeNote("a", CARD_MEMO);
        const view = await setupResumeCard();
        await view.enter();
        expect(resumeCard()).toBeVisible();
        fireEvent.click(screen.getByRole("button", { name: "Quick add" }));
        expect(resumeCard()).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Timer" }));
        expect(resumeCard()).toBeVisible();
    });
});


it.each(["Switch", "Waiting"] as const)("routes %s through the completion controller", async label => {
    const openSwitchSheet = vi.fn();
    const hook = vi.spyOn(completionHooks, "useTaskCompletion").mockReturnValue({ completeTask: vi.fn(), completeAppTask: vi.fn(), openSwitchSheet, busy: false });
    try {
        const data = new InMemoryDataAccess(makeAppState({ tasks: { a: makeAppTask("a", "Task A") }, active_task: "a",
            timer: makeActiveTimer({ task_id: "a" }) }));
        await data.savePMState({ projects: {}, tasks: { pa: makePMTask({ id: "pa", appTaskId: "a", title: "Task A" }) }, meta: { initializedAt: new Date().toISOString() } });
        render(wrap(data));
        await waitFor(() => expect(screen.getByRole("button", { name: "Waiting" })).toBeEnabled());
        fireEvent.click(screen.getByRole("button", { name: label }));
        expect(openSwitchSheet).toHaveBeenCalledExactlyOnceWith(label === "Switch" ? "switch" : "waiting");
    } finally { hook.mockRestore(); }
});

const QUICK_ADD_META = "2026-01-01T00:00:00.000Z";

async function renderTimerPage(options: {
    appState?: Partial<AppStateData>;
    tasks?: Record<string, PMTask>;
    projects?: Record<string, Project>;
} = {}) {
    const data = new InMemoryDataAccess(makeAppState(options.appState));
    await data.savePMState({
        projects: options.projects ?? {},
        tasks: options.tasks ?? {},
        meta: { initializedAt: QUICK_ADD_META },
    });
    let current!: HandoffControls;
    const view = render(wrap(data, undefined, <HandoffProbe onChange={(value) => { current = value; }} />));
    await waitFor(() => expect(current?.app.state).not.toBeNull());
    await waitFor(() => expect(current.pm.state.meta.initializedAt).toBe(QUICK_ADD_META));
    return { ...view, data, get current() { return current; } };
}

const switchToQuickAdd = () => fireEvent.click(screen.getByRole("button", { name: "Quick add" }));

function quickAddPMTasks(view: Awaited<ReturnType<typeof renderTimerPage>>): PMTask[] {
    return Object.values(view.current.pm.state.tasks);
}

describe("TimerPanel Quick add", () => {
    it("switches to a form-only tab and hides the Timer surfaces", async () => {
        await renderTimerPage();
        expect(screen.getByText("READY")).toBeInTheDocument();

        switchToQuickAdd();

        expect(screen.queryByText("READY")).toBeNull();
        expect(screen.queryByRole("button", { name: "Start Focus" })).toBeNull();
        expect(screen.queryByRole("region", { name: "Today" })).toBeNull();
        expect(screen.queryByRole("region", { name: "Projected finish" })).toBeNull();
        expect(screen.getByLabelText("Title")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Add task" })).toBeDisabled();
        // No timer: the header row has no countdown.
        expect(screen.queryByLabelText("Time remaining")).toBeNull();
    });

    it("shows the live countdown only on Quick add while a timer exists", async () => {
        const timer = makeActiveTimer({ task_id: "a" });
        await renderTimerPage({ appState: {
            tasks: { a: makeAppTask("a", "Task A") },
            active_task: "a",
            timer,
        } });

        expect(screen.queryByLabelText("Time remaining")).toBeNull();
        switchToQuickAdd();
        expect(screen.getByLabelText("Time remaining")).toHaveTextContent(/^\d{2}:\d{2}$/);
        expect(screen.queryByRole("region", { name: "Today" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Timer" }));
        expect(screen.queryByLabelText("Time remaining")).toBeNull();
    });

    it("saves with the chosen project, estimate, and notes, then clears fields and keeps the tab", async () => {
        const view = await renderTimerPage({ projects: { p1: makeProject("p1") } });
        switchToQuickAdd();

        fireEvent.change(screen.getByLabelText("Title"), { target: { value: "  Write report  " } });
        fireEvent.change(screen.getByLabelText("Project"), { target: { value: "p1" } });
        fireEvent.change(screen.getByLabelText("Estimate"), { target: { value: "3" } });
        fireEvent.click(screen.getByRole("button", { name: "Add notes" }));
        fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Include charts" } });
        fireEvent.click(screen.getByRole("button", { name: "Add task" }));

        const note = await screen.findByRole("status");
        expect(note).toHaveTextContent('Added "Write report" to p1');

        const appTasks = Object.values(view.current.app.state!.tasks);
        expect(appTasks).toHaveLength(1);
        expect(appTasks[0].target_pomodoros).toBe(3);
        const pmTask = quickAddPMTasks(view).find((task) => task.appTaskId === appTasks[0].id)!;
        expect(pmTask).toMatchObject({
            title: "Write report",
            projectId: "p1",
            status: "Backlog",
            estimatePomos: 3,
            description: "Include charts",
            appTaskId: appTasks[0].id,
        });

        expect(screen.getByLabelText("Title")).toHaveValue("");
        expect(screen.getByLabelText("Title")).toHaveFocus();
        expect(screen.getByLabelText("Estimate")).toHaveValue(1);
        expect(screen.queryByLabelText("Notes")).toBeNull();
        expect(screen.getByRole("button", { name: "Quick add" })).toHaveAttribute("aria-pressed", "true");
    });

    it("passes an explicit null project for No Project without auto-creating General", async () => {
        const view = await renderTimerPage({ projects: { p1: makeProject("p1") } });
        switchToQuickAdd();

        fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Unassigned task" } });
        expect(screen.getByLabelText("Project")).toHaveValue("");
        fireEvent.click(screen.getByRole("button", { name: "Add task" }));

        expect(await screen.findByRole("status")).toHaveTextContent('Added "Unassigned task" to No Project');
        const pmTask = quickAddPMTasks(view).find((task) => task.title === "Unassigned task")!;
        expect(pmTask.projectId).toBeNull();
        expect(Object.keys(view.current.pm.state.projects)).toEqual(["p1"]);
    });

    it("degrades to a single No Project option and still saves with zero projects", async () => {
        const view = await renderTimerPage({ projects: { p1: makeProject("p1") } });
        await act(async () => { view.current.pm.deleteProject("p1"); });
        await waitFor(() => expect(Object.keys(view.current.pm.state.projects)).toHaveLength(0));
        switchToQuickAdd();

        const select = screen.getByLabelText("Project");
        expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual(["No Project"]);
        fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Standalone" } });
        fireEvent.click(screen.getByRole("button", { name: "Add task" }));

        expect(await screen.findByRole("status")).toHaveTextContent('Added "Standalone" to No Project');
        expect(Object.values(view.current.pm.state.projects)).toHaveLength(0);
        expect(quickAddPMTasks(view).find((task) => task.title === "Standalone")?.projectId).toBeNull();
    });

    it("starts the created task on the timer and returns to the Timer tab", async () => {
        const view = await renderTimerPage();
        switchToQuickAdd();
        fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Focus me" } });
        fireEvent.click(screen.getByRole("button", { name: "Add task" }));
        await screen.findByRole("status");
        const appTaskId = quickAddPMTasks(view).find((task) => task.title === "Focus me")!.appTaskId!;
        const started = vi.spyOn(view.data, "startWorkTimer");
        const activated = vi.spyOn(view.data, "setActiveTask");

        fireEvent.click(screen.getByRole("button", { name: "Start timer" }));

        await waitFor(() => expect(activated).toHaveBeenCalledWith(appTaskId));
        await waitFor(() => expect(started).toHaveBeenCalledOnce());
        await waitFor(() => expect(view.current.app.state?.timer?.task_id).toBe(appTaskId));
        expect(screen.getByRole("button", { name: "Timer" })).toHaveAttribute("aria-pressed", "true");
        expect(screen.queryByLabelText("Title")).toBeNull();
        expect(screen.queryByRole("status")).toBeNull();
    });

    it("joins a live pomodoro window instead of starting a second timer", async () => {
        const view = await renderTimerPage({ appState: {
            tasks: { a: makeAppTask("a", "Existing") },
            active_task: "a",
            timer: makeActiveTimer({ task_id: "a" }),
        } });
        const windowStart = view.current.app.state!.timer!.window_started_at ?? view.current.app.state!.timer!.started_at;
        switchToQuickAdd();
        fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Joiner" } });
        fireEvent.click(screen.getByRole("button", { name: "Add task" }));
        await screen.findByRole("status");
        const appTaskId = quickAddPMTasks(view).find((task) => task.title === "Joiner")!.appTaskId!;

        fireEvent.click(screen.getByRole("button", { name: "Start timer" }));

        await waitFor(() => expect(view.current.app.state?.timer?.task_id).toBe(appTaskId));
        expect(view.current.app.state?.timer?.window_started_at ?? windowStart).toBe(windowStart);
        expect(screen.getByRole("button", { name: "Timer" })).toHaveAttribute("aria-pressed", "true");
    });

    it("disables Start timer during a break and re-enables it when the break ends", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            const now = new Date("2026-11-09T14:00:00.000Z");
            vi.setSystemTime(now);
            const breakTimer = makeActiveTimer({
                task_id: "a",
                kind: "ShortBreak",
                started_at: now.toISOString(),
                window_started_at: now.toISOString(),
                ends_at: new Date(now.getTime() + 60_000).toISOString(),
            });
            const view = await renderTimerPage({ appState: {
                tasks: { a: makeAppTask("a", "Task A") },
                active_task: "a",
                timer: breakTimer,
            } });
            switchToQuickAdd();
            fireEvent.change(screen.getByLabelText("Title"), { target: { value: "During break" } });
            fireEvent.click(screen.getByRole("button", { name: "Add task" }));
            await screen.findByRole("status");

            const startButton = screen.getByRole("button", { name: "Start timer" });
            expect(startButton).toBeDisabled();
            expect(startButton).toHaveAttribute("title", expect.stringContaining("A break is running."));

            vi.setSystemTime(new Date(Date.parse(breakTimer.ends_at) + 1));
            await act(async () => { await view.current.app.completeTimer(); });

            await waitFor(() => expect(screen.getByRole("button", { name: "Start timer" })).toBeEnabled());
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(["ctrlKey", "metaKey"] as const)("creates exactly one task for repeated %s+Enter while saving", async (modifier) => {
        const view = await renderTimerPage();
        const original = view.data.createTask.bind(view.data);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const create = vi.spyOn(view.data, "createTask").mockImplementation(async (name, target) => {
            await gate;
            return original(name, target);
        });
        switchToQuickAdd();
        const title = screen.getByLabelText("Title");
        fireEvent.change(title, { target: { value: "Single task" } });

        fireEvent.keyDown(title, { key: "Enter", [modifier]: true });
        fireEvent.keyDown(title, { key: "Enter", [modifier]: true });

        expect(create).toHaveBeenCalledTimes(1);
        expect(screen.getByRole("button", { name: "Adding…" })).toBeDisabled();
        await act(async () => { release(); });
        expect(await screen.findByRole("status")).toHaveTextContent('Added "Single task" to No Project');
        expect(Object.values(view.current.app.state!.tasks)).toHaveLength(1);
        expect(create).toHaveBeenCalledTimes(1);
    });

    it("preserves inputs, focuses the title, and reports a failed save", async () => {
        const view = await renderTimerPage();
        vi.spyOn(view.data, "createTask").mockRejectedValue(new Error("Save unavailable"));
        switchToQuickAdd();
        fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Keep this" } });
        fireEvent.change(screen.getByLabelText("Estimate"), { target: { value: "2" } });
        fireEvent.click(screen.getByRole("button", { name: "Add notes" }));
        fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Keep notes" } });

        fireEvent.click(screen.getByRole("button", { name: "Add task" }));

        expect(await screen.findByRole("alert")).toHaveTextContent("Could not add task.");
        expect(screen.getByLabelText("Title")).toHaveValue("Keep this");
        expect(screen.getByLabelText("Estimate")).toHaveValue(2);
        expect(screen.getByLabelText("Notes")).toHaveValue("Keep notes");
        expect(screen.getByLabelText("Title")).toHaveFocus();
        expect(screen.getByRole("button", { name: "Quick add" })).toHaveAttribute("aria-pressed", "true");
    });

    it("toggles tabs with Alt+Q, prevents the default, and focuses the title", async () => {
        await renderTimerPage();

        expect(fireEvent.keyDown(window, { key: "q", code: "KeyQ", altKey: true })).toBe(false);

        expect(screen.getByRole("button", { name: "Quick add" })).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByLabelText("Title")).toHaveFocus();

        expect(fireEvent.keyDown(window, { key: "q", code: "KeyQ", altKey: true })).toBe(false);
        expect(screen.getByRole("button", { name: "Timer" })).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByText("READY")).toBeInTheDocument();
    });

    it("closes the task-details drawer when switching to Quick add", async () => {
        await renderTimerPage({ appState: {
            tasks: { a: makeAppTask("a", "Task A") },
            active_task: "a",
            timer: makeActiveTimer({ task_id: "a" }),
        }, tasks: { pa: makePMTask({ id: "pa", title: "Task A", appTaskId: "a", estimatePomos: 2 }) } });
        fireEvent.click(await screen.findByRole("button", { name: "Task Details" }));
        expect(screen.getByText("Task details")).toBeInTheDocument();

        switchToQuickAdd();

        expect(screen.queryByText("Task details")).toBeNull();
        expect(document.getElementById("timer-task-details-panel")).toHaveAttribute("aria-hidden", "true");
    });
});

describe("TimerPanel energy capture", () => {
    const rowGroup = () => screen.queryByRole("group", { name: "Energy" });

    async function renderHome(
        overrides: Partial<AppStateData> = {},
        seed?: { windowId: string; energy: number | null; clarity: number | null },
    ) {
        const data = new InMemoryDataAccess(makeAppState(overrides));
        if (seed) {
            await data.createEnergyEntry(composeEnergyEntry({
                workWindowId: seed.windowId,
                prefill: { energy: seed.energy, clarity: seed.clarity },
                explicit: {},
                now: seed.windowId,
            }));
        }
        render(wrap(data, undefined, undefined, false, false, true));
        return data;
    }

    it("renders the energy row above Start Focus only with no timer", async () => {
        await renderHome();

        const row = await screen.findByRole("group", { name: "Energy" });
        expect(screen.getByRole("group", { name: "Clarity" })).toBeInTheDocument();
        const pill = screen.getByRole("button", { name: "Caffeine" });
        expect(pill).toHaveAttribute("aria-pressed", "false");
        expect(pill).toHaveTextContent("No");

        const start = screen.getByRole("button", { name: "Start Focus" });
        expect(row.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it.each(["Work", "ShortBreak", "LongBreak", "paused Work"] as const)("hides the row while the timer is %s", async (kind) => {
        const timer = kind === "paused Work"
            ? makeActiveTimer({ paused: true, paused_remaining_secs: 900 })
            : kind === "Work" ? makeActiveTimer() : makeActiveTimer({ kind });
        await renderHome({ tasks: { a: makeAppTask("a", "Task A") }, active_task: "a", timer });

        await screen.findByText(timer.paused ? "PAUSED" : timer.kind.toUpperCase());
        expect(rowGroup()).toBeNull();
        expect(screen.queryByRole("button", { name: "Start Focus" })).toBeNull();
    });

    it("shows an earlier same-day prefill at full size with no provenance marker", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(new Date(2026, 10, 15, 12, 0, 0));
            const earlier = new Date(2026, 10, 15, 9, 0, 0).toISOString();
            await renderHome({}, { windowId: earlier, energy: 4, clarity: 3 });

            expect(await screen.findByRole("button", { name: "Energy 4 of 5" })).toHaveAttribute("aria-pressed", "true");
            expect(screen.getByRole("button", { name: "Clarity 3 of 5" })).toHaveAttribute("aria-pressed", "true");
            expect(screen.getByRole("button", { name: "Energy 5 of 5" })).toHaveAttribute("aria-pressed", "false");
            expect(screen.queryByText(/carried/i)).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it("writes the explicit tap and the carried prefill once on Start Focus", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(new Date(2026, 10, 15, 12, 0, 0));
            const earlier = new Date(2026, 10, 15, 9, 0, 0).toISOString();
            const data = await renderHome(
                { tasks: { a: makeAppTask("a", "Task A") }, active_task: "a", timer: null },
                { windowId: earlier, energy: 4, clarity: 3 },
            );

            fireEvent.click(await screen.findByRole("button", { name: "Energy 2 of 5" }));
            fireEvent.click(screen.getByRole("button", { name: "Start Focus" }));

            await waitFor(() => expect(data.store.energyEntries).toHaveLength(2));
            const created = data.store.energyEntries.filter(row => row.work_window_id !== earlier);
            expect(created).toHaveLength(1);
            expect(created[0]).toMatchObject({
                energy: 2, energy_carried: false, clarity: 3, clarity_carried: true, caffeine: false,
            });
            expect(data.store.energyEntries.filter(row => row.work_window_id === created[0].work_window_id)).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it("keeps the touched row values when Start Focus fails", async () => {
        const data = await renderHome({
            tasks: { a: makeAppTask("a", "Task A"), b: makeAppTask("b", "Task B") },
            active_task: null,
            timer: null,
        });

        fireEvent.click(await screen.findByRole("button", { name: "Energy 5 of 5" }));
        fireEvent.click(screen.getByRole("button", { name: "Start Focus" }));

        expect(await screen.findByText("Select a task first")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Energy 5 of 5" })).toHaveAttribute("aria-pressed", "true");
        expect(data.store.energyEntries).toHaveLength(0);
        expect(data.store.state.timer).toBeNull();
    });

    it("surfaces a failed chip rating write in the existing error line without stopping the timer", async () => {
        const started = new Date(Date.now() - 10_000).toISOString();
        const timer = makeActiveTimer({
            task_id: "a",
            started_at: started,
            window_started_at: started,
            ends_at: new Date(Date.now() + 1_400_000).toISOString(),
        });
        const data = await renderHome(
            { tasks: { a: makeAppTask("a", "Task A") }, active_task: "a", timer },
            { windowId: started, energy: 2, clarity: 3 },
        );

        fireEvent.click(await screen.findByRole("button", { name: "Log Energy" }));
        const write = vi.spyOn(data, "setEnergyRating").mockRejectedValue(new Error("rating failed"));
        fireEvent.click(screen.getByRole("button", { name: "Energy 4 of 5" }));

        expect(await screen.findByText("rating failed")).toBeInTheDocument();
        expect(write).toHaveBeenCalledWith(started, { energy: 4 }, expect.any(String));
        expect(screen.getByRole("button", { name: "End focus" })).toBeInTheDocument();
        expect(data.store.state.timer).not.toBeNull();
        expect(data.store.state.timer?.paused).toBe(false);
        expect(screen.getByRole("button", { name: "Energy 2 of 5" })).toHaveAttribute("aria-pressed", "true");
    });
});

function makeAgingTodo(id: string, overrides: Partial<Todo> = {}): Todo {
    const createdAt = "2026-09-13T09:00:00.000Z";
    return {
        id,
        title: `To-do ${id}`,
        rule: null,
        dueDate: null,
        estimate: 1,
        currentTaskId: null,
        position: 0,
        isArchived: false,
        createdAt,
        updatedAt: createdAt,
        ...overrides,
    };
}

async function renderAgingTodos(todos: Todo[]) {
    const data = new InMemoryDataAccess(makeAppState({}));
    await seedCollections(data, { todos: todos });
    const view = render(wrap(data, undefined, <TodoHydrationProbe />, false, true));
    await waitFor(() => expect(screen.getByTestId("todo-hydrated")).toHaveTextContent("yes"));
    return { data, ...view };
}

describe("TimerPanel aging undated to-do banner", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 8, 20, 10, 0, 0));
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("renders above the mode toggle in both page modes", async () => {
        await renderAgingTodos([makeAgingTodo("todo-1", { title: "Stale item" })]);

        const banner = screen.getByTestId("aging-todos-banner");
        expect(banner).toBeVisible();
        expect(screen.getByText('Still open: "Stale item"')).toBeVisible();

        // Top of the centered column, directly above the Timer | Quick add row.
        expect(banner.parentElement).toHaveClass("max-w-md", "my-auto");
        expect(banner.parentElement?.firstElementChild).toBe(banner);
        const header = banner.nextElementSibling as HTMLElement;
        expect(within(header).getByRole("button", { name: "Quick add" })).toBeVisible();
        expect(within(header).getByRole("button", { name: "Timer" })).toBeVisible();

        fireEvent.click(screen.getByRole("button", { name: "Quick add" }));
        expect(screen.getByTestId("aging-todos-banner")).toBeVisible();
        fireEvent.click(screen.getByRole("button", { name: "Timer" }));
        expect(screen.getByTestId("aging-todos-banner")).toBeVisible();
    });

    it("does not render for undated to-dos younger than seven days", async () => {
        await renderAgingTodos([makeAgingTodo("todo-1", { createdAt: new Date(2026, 8, 14, 9, 0, 0).toISOString() })]);
        expect(screen.queryByTestId("aging-todos-banner")).toBeNull();
    });

    it("does not render for a dated or archived to-do", async () => {
        await renderAgingTodos([
            makeAgingTodo("dated", { dueDate: "2026-09-20" }),
            makeAgingTodo("archived", { isArchived: true }),
        ]);
        expect(screen.queryByTestId("aging-todos-banner")).toBeNull();
    });

    it("combines several qualifying to-dos and dismisses them for the rest of the day", async () => {
        const first = await renderAgingTodos([
            makeAgingTodo("todo-1", { title: "First stale", createdAt: new Date(2026, 8, 13, 9, 0, 0).toISOString() }),
            makeAgingTodo("todo-2", { title: "Second stale", createdAt: new Date(2026, 8, 12, 9, 0, 0).toISOString() }),
        ]);

        expect(screen.getAllByRole("region", { name: "Aging to-dos" })).toHaveLength(1);
        expect(screen.getByText("2 to-dos have no due date and are getting stale")).toBeVisible();
        expect(screen.getByText('Still open: "Second stale", "First stale"')).toBeVisible();

        fireEvent.click(screen.getByRole("button", { name: "Dismiss aging to-dos banner" }));
        expect(screen.queryByTestId("aging-todos-banner")).toBeNull();
        expect(Object.keys(getAgingTodoDismissals().dismissals).sort()).toEqual(["todo-1", "todo-2"]);

        first.unmount();
        render(wrap(first.data, undefined, <TodoHydrationProbe />, false, true));
        await waitFor(() => expect(screen.getByTestId("todo-hydrated")).toHaveTextContent("yes"));
        expect(screen.queryByTestId("aging-todos-banner")).toBeNull();
    });

    it("renders nothing when no to-do provider is mounted", async () => {
        const data = new InMemoryDataAccess(makeAppState({}));
        await seedCollections(data, { todos: [makeAgingTodo("todo-1")] });

        render(wrap(data));
        await screen.findByRole("button", { name: "Quick add" });
        expect(screen.queryByTestId("aging-todos-banner")).toBeNull();
    });
});
