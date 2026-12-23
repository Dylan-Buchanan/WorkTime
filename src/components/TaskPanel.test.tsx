import * as completionHooks from "../state/TaskCompletionContext";
import { TaskCompletionProvider } from "../state/TaskCompletionContext";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TASK_SORT_LS_KEY, TASK_SORT_OPTIONS, TaskPanel } from "./TaskPanel";
import { AppStateProvider, useAppState } from "../state/AppStateContext";
import { SyncProvider } from "../state/SyncContext";
import { TauriCloseProvider } from "../state/TauriCloseContext";
import { DataProvider } from "../state/DataContext";
import { ProjectManagerProvider } from "../state/ProjectManagerContext";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import { makeAppState } from "../test/mockTauri";
import type { PMTask, Project, Task } from "../state/types";
import { resetQuickAddSession, setTimerPageMode } from "../lib/pm/quickAddSession";
import { resetTaskGroupCollapseSession } from "../lib/pm/taskGroupCollapseSession";
import {
    NO_PROJECT_GROUP_KEY,
    resetTaskPanelProjectOrder,
    TASK_PANEL_PROJECT_ORDER_STORAGE_KEY,
} from "../lib/pm/taskPanelProjectOrder";

vi.mock("../hooks/useSounds", () => ({
    useSounds: () => ({ play: () => {} }),
}));

const OWNER = "task-panel-owner";

function wrap(data: InMemoryDataAccess, children: React.ReactNode) {
    return (
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId={OWNER}>
                    <AppStateProvider>
                        <ProjectManagerProvider><TaskCompletionProvider>{children}</TaskCompletionProvider></ProjectManagerProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>
    );
}

function sortSelect(): HTMLSelectElement {
    return screen.getByRole("combobox") as HTMLSelectElement;
}

beforeEach(() => {
    localStorage.clear();
    resetQuickAddSession();
    resetTaskGroupCollapseSession();
    resetTaskPanelProjectOrder();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("TaskPanel waiting", () => {
    it.each(["agent", "person"] as const)("shows an accessible %s dot and a row tooltip line", async (type) => {
        const appTask = {
            id: "app-task", name: "Waiting task", target_pomodoros: 2, completed_pomodoros: 0,
            created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false,
        };
        const task: PMTask = {
            id: "pm-task", title: "Waiting task", appTaskId: appTask.id, projectId: null,
            status: "In Progress", priority: "Medium", timeSpentMinutes: 0, tags: [], links: [], checklist: [],
            sortOrder: 0, isArchived: false, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
            relatedTo: [], waiting: { type, since: "2026-08-12T09:00:00Z" },
        };
        const data = new InMemoryDataAccess(makeAppState({ tasks: { [appTask.id]: appTask }, active_task: appTask.id }));
        await data.savePMState({ projects: {}, tasks: { [task.id]: task }, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
        render(wrap(data, <TaskPanel />));
        const dot = await screen.findByRole("img", { name: `Waiting on ${type}` });
        expect(dot).toHaveAttribute("title", `Waiting on ${type}`);
        expect(dot.closest("li")).toHaveAttribute("title", `Project: No project\nPriority: Medium\nEstimate: 2 pomodoros\nWaiting on ${type}`);
        expect(screen.getByText("ACTIVE")).toBeInTheDocument();
    });
});

describe("TaskPanel blocked dot", () => {
    async function blockedTaskData(waiting?: PMTask["waiting"]): Promise<InMemoryDataAccess> {
        const appTask = {
            id: "app-task", name: "Blocked task", target_pomodoros: 1, completed_pomodoros: 0,
            created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false,
        };
        const task: PMTask = {
            id: "pm-task", title: "Blocked task", appTaskId: appTask.id, projectId: null,
            status: "Blocked", priority: "Medium", estimatePomos: 2, timeSpentMinutes: 0, tags: [], links: [], checklist: [],
            sortOrder: 0, isArchived: false, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
            relatedTo: [], waiting,
        };
        const data = new InMemoryDataAccess(makeAppState({ tasks: { [appTask.id]: appTask } }));
        await data.savePMState({ projects: {}, tasks: { [task.id]: task }, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
        return data;
    }

    it.each(TASK_SORT_OPTIONS)("shows the Blocked image and tooltip line under %s sort", async (sort) => {
        const data = await blockedTaskData();
        render(wrap(data, <TaskPanel />));
        const dot = await screen.findByRole("img", { name: "Blocked" });
        expect(dot).toHaveAttribute("title", "Blocked");
        if (sort !== "relevance") fireEvent.change(sortSelect(), { target: { value: sort } });
        const row = dot.closest("li");
        expect(row?.getAttribute("title")?.endsWith("Estimate: 2 pomodoros\nBlocked")).toBe(true);
    });

    it("shows only the Blocked image and keeps the Waiting on tooltip line when both apply", async () => {
        const data = await blockedTaskData({ type: "person", since: "2026-08-12T09:00:00Z" });
        render(wrap(data, <TaskPanel />));
        const dot = await screen.findByRole("img", { name: "Blocked" });
        expect(screen.queryByRole("img", { name: "Waiting on person" })).toBeNull();
        const row = dot.closest("li");
        expect(row?.getAttribute("title")?.endsWith("Blocked\nWaiting on person")).toBe(true);
    });
});

describe("TaskPanel sort persistence", () => {
    it("persists the selected sort option and restores it on a fresh mount", () => {
        const data = new InMemoryDataAccess(makeAppState());
        const first = render(wrap(data, <TaskPanel />));

        fireEvent.change(sortSelect(), { target: { value: "priority" } });
        expect(localStorage.getItem(TASK_SORT_LS_KEY)).toBe("priority");
        expect(sortSelect().value).toBe("priority");

        first.unmount();
        render(wrap(data, <TaskPanel />));
        expect(sortSelect().value).toBe("priority");
    });

    it("restores a saved sort option on first render", () => {
        localStorage.setItem(TASK_SORT_LS_KEY, "dueDate");
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <TaskPanel />));
        expect(sortSelect().value).toBe("dueDate");
    });

    it("lists exactly the six sort options in order", () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <TaskPanel />));
        expect(Array.from(sortSelect().options).map((option) => [option.value, option.textContent])).toEqual([
            ["relevance", "Relevance"],
            ["project", "Project"],
            ["priority", "Importance"],
            ["dueDate", "Due date"],
            ["estimateAsc", "Estimate (asc)"],
            ["estimateDesc", "Estimate (desc)"],
        ]);
    });

    it("falls back to Relevance when the stored value is invalid without writing storage", () => {
        localStorage.setItem(TASK_SORT_LS_KEY, "bogus");
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <TaskPanel />));
        expect(sortSelect().value).toBe("relevance");
        expect(localStorage.getItem(TASK_SORT_LS_KEY)).toBe("bogus");
    });

    it("falls back to Relevance when nothing is stored without writing storage", () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <TaskPanel />));
        expect(sortSelect().value).toBe("relevance");
        expect(localStorage.getItem(TASK_SORT_LS_KEY)).toBeNull();
    });

    it("treats the saved legacy Default value as Relevance without writing storage", () => {
        localStorage.setItem(TASK_SORT_LS_KEY, "default");
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <TaskPanel />));
        expect(sortSelect().value).toBe("relevance");
        expect(localStorage.getItem(TASK_SORT_LS_KEY)).toBe("default");
    });

    it("falls back to Relevance when storage throws without writing storage", () => {
        const getItem = Storage.prototype.getItem;
        const setItem = vi.spyOn(Storage.prototype, "setItem");
        const getSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) {
            if (key === TASK_SORT_LS_KEY) throw new Error("blocked");
            return getItem.call(this, key);
        });
        try {
            const data = new InMemoryDataAccess(makeAppState());
            render(wrap(data, <TaskPanel />));
            expect(sortSelect().value).toBe("relevance");
            expect(setItem).not.toHaveBeenCalledWith(TASK_SORT_LS_KEY, expect.anything());
        } finally {
            getSpy.mockRestore();
            setItem.mockRestore();
        }
    });
});


it("handles a rejected row activation while preserving the AppState error banner", async () => {
    const task = { id: "a", name: "Clickable", target_pomodoros: 1, completed_pomodoros: 0, created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false };
    const data = new InMemoryDataAccess(makeAppState({ tasks: { a: task } }));
    vi.spyOn(data, "setActiveTask").mockRejectedValue(new Error("Activation unavailable"));
    function Banner() { return <span role="alert">{useAppState().error}</span>; }
    render(wrap(data, <><TaskPanel /><Banner /></>));
    const row = await screen.findByText("Clickable (0/1)");
    await act(async () => { fireEvent.click(row); });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Activation unavailable"));
});


it.each([
    [true, false], [false, false], [true, true], [false, true],
])("routes active-row Complete through the controller, PM twin=%s, rejection=%s", async (linked, rejects) => {
    const completeTask = vi.fn();
    const completeAppTask = vi.fn();
    for (const complete of [completeTask, completeAppTask]) {
        if (rejects) complete.mockRejectedValue(new Error("Completion unavailable"));
        else complete.mockResolvedValue(undefined);
    }
    const hook = vi.spyOn(completionHooks, "useTaskCompletion").mockReturnValue({ completeTask, completeAppTask, openSwitchSheet: vi.fn(), busy: false });
    try {
        const appTask = { id: "a", name: "Active task", target_pomodoros: 2, completed_pomodoros: 0,
            created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false };
        const data = new InMemoryDataAccess(makeAppState({ tasks: { a: appTask }, active_task: "a" }));
        if (linked) await data.savePMState({ projects: {}, tasks: { pa: {
            id: "pa", title: "Active task", appTaskId: "a", projectId: null, status: "In Progress", priority: "Medium",
            timeSpentMinutes: 0, tags: [], links: [], checklist: [], sortOrder: 0, isArchived: false, relatedTo: [],
            createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
        } }, meta: { initializedAt: "2026-01-01T00:00:00Z" } });
        render(wrap(data, <TaskPanel />));
        const button = await screen.findByRole("button", { name: "Complete" });
        await act(async () => { fireEvent.click(button); });
        if (linked) { expect(completeTask).toHaveBeenCalledExactlyOnceWith("pa"); expect(completeAppTask).not.toHaveBeenCalled(); }
        else { expect(completeAppTask).toHaveBeenCalledExactlyOnceWith("a"); expect(completeTask).not.toHaveBeenCalled(); }
    } finally { hook.mockRestore(); }
});

describe("TaskPanel Quick add mode", () => {
    it("hides the create form while Quick add is active and restores it on Timer", async () => {
        setTimerPageMode("quick-add");
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <TaskPanel />));
        await screen.findByText("Tasks");

        expect(screen.queryByPlaceholderText("Task name")).toBeNull();
        expect(screen.queryByRole("button", { name: "Add" })).toBeNull();

        act(() => { setTimerPageMode("timer"); });

        expect(screen.getByPlaceholderText("Task name")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
    });
});

const FIXTURE_NOW = "2026-01-01T00:00:00Z";

function fixtureAppTask(id: string, name: string): Task {
    return {
        id, name, target_pomodoros: 1, completed_pomodoros: 0,
        created_at: FIXTURE_NOW, completed_at: null, break_skips: 0, archived: false,
    };
}

function fixturePMTask(id: string, title: string, projectId: string | null, appTaskId: string): PMTask {
    return {
        id, title, appTaskId, projectId, status: "In Progress", priority: "Medium",
        estimatePomos: 1, timeSpentMinutes: 0, tags: [], links: [], checklist: [],
        sortOrder: 0, isArchived: false, relatedTo: [],
        createdAt: FIXTURE_NOW, updatedAt: FIXTURE_NOW,
    };
}

function fixtureProject(id: string, name: string): Project {
    return {
        id, name, color: "#6366f1", workableStart: "09:00", workableEnd: "17:00",
        workableDays: [1, 2, 3, 4, 5], isArchived: false, sortOrder: 0,
        createdAt: FIXTURE_NOW, updatedAt: FIXTURE_NOW,
    };
}

/** Two project groups plus the synthetic "No project" bucket. */
async function groupedTaskData(): Promise<InMemoryDataAccess> {
    const data = new InMemoryDataAccess(makeAppState({
        tasks: {
            a1: fixtureAppTask("a1", "Alpha task"),
            b1: fixtureAppTask("b1", "Beta task"),
            n1: fixtureAppTask("n1", "Loose task"),
        },
    }));
    await data.savePMState({
        projects: {
            "p-a": fixtureProject("p-a", "Alpha project"),
            "p-b": fixtureProject("p-b", "Beta project"),
        },
        tasks: {
            pa: fixturePMTask("pa", "Alpha task", "p-a", "a1"),
            pb: fixturePMTask("pb", "Beta task", "p-b", "b1"),
            pn: fixturePMTask("pn", "Loose task", null, "n1"),
        },
        meta: { initializedAt: FIXTURE_NOW },
    });
    return data;
}

function groupToggle(label: string, root: HTMLElement = document.body): HTMLElement {
    const span = within(root).getByText(label);
    const button = span.closest("button");
    if (!button) throw new Error(`Group toggle not found for ${label}`);
    return button;
}

function renderedGroupKeys(root: HTMLElement = document.body): string[] {
    return Array.from(root.querySelectorAll<HTMLElement>("[data-group-key]"))
        .map((element) => element.dataset.groupKey ?? "");
}

/** Two project groups with two differently-sortable tasks in Alpha, plus "No project". */
async function multiTaskGroupedData(): Promise<InMemoryDataAccess> {
    const data = new InMemoryDataAccess(makeAppState({
        tasks: {
            a1: fixtureAppTask("a1", "Alpha low"),
            a2: fixtureAppTask("a2", "Alpha high"),
            b1: fixtureAppTask("b1", "Beta task"),
            n1: fixtureAppTask("n1", "Loose task"),
        },
    }));
    await data.savePMState({
        projects: {
            "p-a": fixtureProject("p-a", "Alpha project"),
            "p-b": fixtureProject("p-b", "Beta project"),
        },
        tasks: {
            pa1: { ...fixturePMTask("pa1", "Alpha low", "p-a", "a1"), priority: "Low", estimatePomos: 3 },
            pa2: { ...fixturePMTask("pa2", "Alpha high", "p-a", "a2"), priority: "High", estimatePomos: 1 },
            pb: fixturePMTask("pb", "Beta task", "p-b", "b1"),
            pn: fixturePMTask("pn", "Loose task", null, "n1"),
        },
        meta: { initializedAt: FIXTURE_NOW },
    });
    return data;
}

describe("TaskPanel group collapse session", () => {
    it("keeps collapsed groups collapsed across a remount", async () => {
        const data = await groupedTaskData();
        const first = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");

        fireEvent.click(groupToggle("Alpha project"));
        expect(screen.queryByText("Alpha task (0/1)")).toBeNull();
        expect(screen.getByText("Beta task (0/1)")).toBeInTheDocument();

        first.unmount();
        render(wrap(data, <TaskPanel />));
        await screen.findByText("Beta task (0/1)");
        expect(screen.queryByText("Alpha task (0/1)")).toBeNull();
    });

    it("preserves the expanded state after expanding a previously collapsed group and remounting", async () => {
        const data = await groupedTaskData();
        const first = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");

        fireEvent.click(groupToggle("Alpha project"));
        fireEvent.click(groupToggle("Alpha project"));
        expect(screen.getByText("Alpha task (0/1)")).toBeInTheDocument();

        first.unmount();
        render(wrap(data, <TaskPanel />));
        expect(await screen.findByText("Alpha task (0/1)")).toBeInTheDocument();
        expect(screen.getByText("Beta task (0/1)")).toBeInTheDocument();
    });

    it("shares collapse state between two mounted panels", async () => {
        const data = await groupedTaskData();
        const first = render(wrap(data, <TaskPanel />));
        const second = render(wrap(data, <TaskPanel />));
        await within(first.container).findByText("Alpha task (0/1)");
        await within(second.container).findByText("Alpha task (0/1)");

        fireEvent.click(groupToggle("Alpha project", first.container));

        expect(within(first.container).queryByText("Alpha task (0/1)")).toBeNull();
        expect(within(second.container).queryByText("Alpha task (0/1)")).toBeNull();
        expect(within(second.container).getByText("Beta task (0/1)")).toBeInTheDocument();
    });

    it("renders groups expanded again after the session reset", async () => {
        const data = await groupedTaskData();
        const first = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        fireEvent.click(groupToggle("Alpha project"));
        expect(screen.queryByText("Alpha task (0/1)")).toBeNull();

        act(() => { resetTaskGroupCollapseSession(); });
        first.unmount();

        render(wrap(data, <TaskPanel />));
        expect(await screen.findByText("Alpha task (0/1)")).toBeInTheDocument();
    });

    it("remembers the synthetic No project group like any other group", async () => {
        const data = await groupedTaskData();
        const first = render(wrap(data, <TaskPanel />));
        await screen.findByText("Loose task (0/1)");

        fireEvent.click(groupToggle("No project"));
        expect(screen.queryByText("Loose task (0/1)")).toBeNull();

        first.unmount();
        render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        expect(screen.queryByText("Loose task (0/1)")).toBeNull();
        expect(screen.queryByText("Beta task (0/1)")).toBeInTheDocument();
    });
});

describe("TaskPanel project group order", () => {
    it("moves a group down immediately and persists the manual order", async () => {
        const data = await groupedTaskData();
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        expect(renderedGroupKeys(view.container)).toEqual(["p-a", "p-b", NO_PROJECT_GROUP_KEY]);

        fireEvent.click(screen.getByRole("button", { name: "Move Alpha project down" }));

        expect(renderedGroupKeys(view.container)).toEqual(["p-b", "p-a", NO_PROJECT_GROUP_KEY]);
        expect(JSON.parse(localStorage.getItem(TASK_PANEL_PROJECT_ORDER_STORAGE_KEY) ?? "null"))
            .toEqual(["p-b", "p-a"]);
    });

    it("restores the saved order on remount", async () => {
        const data = await groupedTaskData();
        const first = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        fireEvent.click(screen.getByRole("button", { name: "Move Alpha project down" }));
        first.unmount();

        const second = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        expect(renderedGroupKeys(second.container)).toEqual(["p-b", "p-a", NO_PROJECT_GROUP_KEY]);
    });

    it("reconciles stale ids and appends unseen projects before No project", async () => {
        localStorage.setItem(TASK_PANEL_PROJECT_ORDER_STORAGE_KEY, JSON.stringify(["p-b", "stale-project"]));
        const data = await groupedTaskData();
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Beta task (0/1)");

        expect(renderedGroupKeys(view.container)).toEqual(["p-b", "p-a", NO_PROJECT_GROUP_KEY]);
    });

    it.each([
        ["invalid JSON", "{"],
        ["a non-array value", JSON.stringify("p-a")],
        ["duplicates", JSON.stringify(["p-a", "p-a"])],
        ["an empty value", ""],
    ])("falls back to the derived order for %s", async (_label, stored) => {
        localStorage.setItem(TASK_PANEL_PROJECT_ORDER_STORAGE_KEY, stored);
        const data = await groupedTaskData();
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");

        expect(renderedGroupKeys(view.container)).toEqual(["p-a", "p-b", NO_PROJECT_GROUP_KEY]);
    });

    it("puts controls on real projects only and disables boundary moves", async () => {
        const data = await groupedTaskData();
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");

        expect(screen.queryByRole("button", { name: "Move No project up" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Move No project down" })).toBeNull();
        expect(screen.getByRole("button", { name: "Move Alpha project up" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Move Alpha project down" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "Move Beta project up" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "Move Beta project down" })).toBeDisabled();

        fireEvent.click(screen.getByRole("button", { name: "Move Beta project down" }));
        expect(localStorage.getItem(TASK_PANEL_PROJECT_ORDER_STORAGE_KEY)).toBeNull();
        expect(renderedGroupKeys(view.container)).toEqual(["p-a", "p-b", NO_PROJECT_GROUP_KEY]);
    });

    it.each([
        ["priority", ["Alpha high (0/1)", "Alpha low (0/3)"]],
        ["dueDate", ["Alpha low (0/3)", "Alpha high (0/1)"]],
        ["estimateAsc", ["Alpha high (0/1)", "Alpha low (0/3)"]],
        ["estimateDesc", ["Alpha low (0/3)", "Alpha high (0/1)"]],
        ["project", ["Alpha low (0/3)", "Alpha high (0/1)"]],
    ] as const)("keeps the saved group order for %s sort while sorting rows inside each group", async (sort, expectedRows) => {
        localStorage.setItem(TASK_PANEL_PROJECT_ORDER_STORAGE_KEY, JSON.stringify(["p-b", "p-a"]));
        const data = await multiTaskGroupedData();
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Beta task (0/1)");

        fireEvent.change(sortSelect(), { target: { value: sort } });

        expect(renderedGroupKeys(view.container)).toEqual(["p-b", "p-a", NO_PROJECT_GROUP_KEY]);
        const alphaGroup = view.container.querySelector<HTMLElement>('[data-group-key="p-a"]');
        if (!alphaGroup) throw new Error("Alpha group not found");
        const rows = within(alphaGroup).getAllByRole("listitem").map((row) => row.textContent ?? "");
        expect(rows).toEqual(expectedRows);
    });

    it("moves a group without collapsing it or activating a task", async () => {
        const data = await groupedTaskData();
        const activate = vi.spyOn(data, "setActiveTask");
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");

        fireEvent.click(screen.getByRole("button", { name: "Move Beta project up" }));

        expect(renderedGroupKeys(view.container)).toEqual(["p-b", "p-a", NO_PROJECT_GROUP_KEY]);
        expect(screen.getByText("Alpha task (0/1)")).toBeInTheDocument();
        expect(screen.getByText("Beta task (0/1)")).toBeInTheDocument();
        expect(activate).not.toHaveBeenCalled();
    });

    it("shows Reset order only while a saved Project order exists", async () => {
        const data = await groupedTaskData();
        render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        expect(screen.queryByRole("button", { name: "Reset order" })).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Move Alpha project down" }));

        expect(screen.getByRole("button", { name: "Reset order" })).toBeInTheDocument();
    });

    it("resets to the automatic order, removes storage, hides, and focuses Sort without activating a task", async () => {
        const data = await groupedTaskData();
        const activate = vi.spyOn(data, "setActiveTask");
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        fireEvent.click(screen.getByRole("button", { name: "Move Alpha project down" }));
        expect(renderedGroupKeys(view.container)).toEqual(["p-b", "p-a", NO_PROJECT_GROUP_KEY]);

        fireEvent.click(screen.getByRole("button", { name: "Reset order" }));

        expect(renderedGroupKeys(view.container)).toEqual(["p-a", "p-b", NO_PROJECT_GROUP_KEY]);
        expect(localStorage.getItem(TASK_PANEL_PROJECT_ORDER_STORAGE_KEY)).toBeNull();
        expect(screen.queryByRole("button", { name: "Reset order" })).toBeNull();
        expect(document.activeElement).toBe(sortSelect());
        expect(activate).not.toHaveBeenCalled();
    });

    it("keeps the automatic order after a reset and remount", async () => {
        const data = await groupedTaskData();
        const first = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        fireEvent.click(screen.getByRole("button", { name: "Move Alpha project down" }));
        fireEvent.click(screen.getByRole("button", { name: "Reset order" }));
        first.unmount();

        const second = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        expect(renderedGroupKeys(second.container)).toEqual(["p-a", "p-b", NO_PROJECT_GROUP_KEY]);
        expect(screen.queryByRole("button", { name: "Reset order" })).toBeNull();
    });

    it("shows and works with Due date sort while keeping the sort", async () => {
        const data = await groupedTaskData();
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        fireEvent.change(sortSelect(), { target: { value: "dueDate" } });
        fireEvent.click(screen.getByRole("button", { name: "Move Alpha project down" }));
        expect(renderedGroupKeys(view.container)).toEqual(["p-b", "p-a", NO_PROJECT_GROUP_KEY]);
        expect(screen.getByRole("button", { name: "Reset order" })).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Reset order" }));

        expect(renderedGroupKeys(view.container)).toEqual(["p-a", "p-b", NO_PROJECT_GROUP_KEY]);
        expect(sortSelect().value).toBe("dueDate");
        expect(screen.queryByRole("button", { name: "Reset order" })).toBeNull();
    });

    it("keeps a collapsed group collapsed after a reset", async () => {
        const data = await groupedTaskData();
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        fireEvent.click(screen.getByRole("button", { name: "Move Alpha project down" }));
        fireEvent.click(groupToggle("Alpha project", view.container));
        expect(screen.queryByText("Alpha task (0/1)")).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Reset order" }));

        expect(groupToggle("Alpha project", view.container)).toHaveAttribute("aria-expanded", "false");
        expect(screen.queryByText("Alpha task (0/1)")).toBeNull();
        expect(screen.getByText("Beta task (0/1)")).toBeInTheDocument();
    });
});

function rowTitles(root: HTMLElement): string[] {
    return within(root).getAllByRole("listitem").map((row) => row.querySelector("span")?.textContent ?? "");
}

describe("TaskPanel relevance ordering", () => {
    it("orders rows inside a group and activating a row does not move it", async () => {
        const appTasks: Record<string, Task> = {
            done: fixtureAppTask("done", "Done task"),
            backlog: fixtureAppTask("backlog", "Backlog task"),
            blocked: fixtureAppTask("blocked", "Blocked task"),
            loose: fixtureAppTask("loose", "Loose task"),
            waiting: fixtureAppTask("waiting", "Waiting task"),
            next: fixtureAppTask("next", "Next task"),
            inProgress: fixtureAppTask("inProgress", "In progress task"),
        };
        const pmTasks: Record<string, PMTask> = {
            pDone: fixturePMTask("pDone", "Done task", "p-a", "done"),
            pBacklog: fixturePMTask("pBacklog", "Backlog task", "p-a", "backlog"),
            pBlocked: fixturePMTask("pBlocked", "Blocked task", "p-a", "blocked"),
            pWaiting: {
                ...fixturePMTask("pWaiting", "Waiting task", "p-a", "waiting"),
                waiting: { type: "agent", since: FIXTURE_NOW },
            },
            pNext: { ...fixturePMTask("pNext", "Next task", "p-a", "next"), status: "Next" },
            pInProgress: fixturePMTask("pInProgress", "In progress task", "p-a", "inProgress"),
        };
        Object.assign(pmTasks.pDone, { status: "Done" });
        Object.assign(pmTasks.pBacklog, { status: "Backlog" });
        Object.assign(pmTasks.pBlocked, { status: "Blocked" });
        const data = new InMemoryDataAccess(makeAppState({ tasks: appTasks }));
        await data.savePMState({
            projects: { "p-a": fixtureProject("p-a", "Alpha project") },
            tasks: pmTasks,
            meta: { initializedAt: FIXTURE_NOW },
        });
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Waiting task (0/1)");
        const alpha = view.container.querySelector<HTMLElement>('[data-group-key="p-a"]');
        if (!alpha) throw new Error("Alpha group not found");
        const expected = [
            "Waiting task (0/1)",
            "In progress task (0/1)",
            "Next task (0/1)",
            "Backlog task (0/1)",
            "Blocked task (0/1)",
            "Done task (0/1)",
        ];
        expect(rowTitles(alpha)).toEqual(expected);

        fireEvent.click(within(alpha).getByText("Backlog task (0/1)"));
        await waitFor(() => expect(screen.getByText("ACTIVE")).toBeInTheDocument());
        expect(rowTitles(alpha)).toEqual(expected);
    });

    it("keeps a saved Project order for an Off hours Project and shows its moon", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 7, 12, 12, 0, 0));
        localStorage.setItem(TASK_PANEL_PROJECT_ORDER_STORAGE_KEY, JSON.stringify(["p-a", "p-b"]));
        const data = new InMemoryDataAccess(makeAppState({
            tasks: {
                a1: fixtureAppTask("a1", "Alpha task"),
                b1: fixtureAppTask("b1", "Beta task"),
                n1: fixtureAppTask("n1", "Loose task"),
            },
        }));
        await data.savePMState({
            projects: {
                "p-a": { ...fixtureProject("p-a", "Alpha project"), workableEnd: "11:00" },
                "p-b": fixtureProject("p-b", "Beta project"),
            },
            tasks: {
                pa: fixturePMTask("pa", "Alpha task", "p-a", "a1"),
                pb: fixturePMTask("pb", "Beta task", "p-b", "b1"),
                pn: fixturePMTask("pn", "Loose task", null, "n1"),
            },
            meta: { initializedAt: FIXTURE_NOW },
        });
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");

        expect(renderedGroupKeys(view.container)).toEqual(["p-a", "p-b", NO_PROJECT_GROUP_KEY]);
        const alpha = view.container.querySelector<HTMLElement>('[data-group-key="p-a"]');
        if (!alpha) throw new Error("Alpha group not found");
        const moon = within(alpha).getByRole("img", {
            name: "Off hours: Mon, Tue, Wed, Thu, Fri, 9:00 AM – 11:00 AM",
        });
        expect(moon).toHaveAttribute("title", "Off hours: Mon, Tue, Wed, Thu, Fri, 9:00 AM – 11:00 AM");
        const beta = view.container.querySelector<HTMLElement>('[data-group-key="p-b"]');
        if (!beta) throw new Error("Beta group not found");
        expect(within(beta).queryByRole("img", { name: /Off hours:/ })).toBeNull();
    });

    it("moves a Project below a later-closing Project within a minute and shows the moon", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
        vi.setSystemTime(new Date(2026, 7, 12, 16, 50, 0));
        const data = new InMemoryDataAccess(makeAppState({
            tasks: {
                a1: fixtureAppTask("a1", "Alpha task"),
                b1: fixtureAppTask("b1", "Beta task"),
            },
        }));
        await data.savePMState({
            projects: {
                "p-a": { ...fixtureProject("p-a", "Alpha project"), workableEnd: "17:00" },
                "p-b": { ...fixtureProject("p-b", "Beta project"), workableEnd: "21:00" },
            },
            tasks: {
                pa: fixturePMTask("pa", "Alpha task", "p-a", "a1"),
                pb: fixturePMTask("pb", "Beta task", "p-b", "b1"),
            },
            meta: { initializedAt: FIXTURE_NOW },
        });
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        expect(renderedGroupKeys(view.container)).toEqual(["p-a", "p-b"]);
        expect(screen.queryByRole("img", { name: /Off hours:/ })).toBeNull();

        await act(async () => {
            vi.setSystemTime(new Date(2026, 7, 12, 16, 51, 0));
            vi.advanceTimersByTime(60_000);
        });

        expect(renderedGroupKeys(view.container)).toEqual(["p-b", "p-a"]);
        const moon = screen.getByRole("img", {
            name: "Off hours: Mon, Tue, Wed, Thu, Fri, 9:00 AM – 5:00 PM",
        });
        expect(moon).toHaveAttribute("title", "Off hours: Mon, Tue, Wed, Thu, Fri, 9:00 AM – 5:00 PM");
    });

    it("shows no moon under Due date", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 7, 12, 12, 0, 0));
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { a1: fixtureAppTask("a1", "Alpha task") },
        }));
        await data.savePMState({
            projects: {
                "p-a": { ...fixtureProject("p-a", "Alpha project"), workableEnd: "11:00" },
            },
            tasks: { pa: fixturePMTask("pa", "Alpha task", "p-a", "a1") },
            meta: { initializedAt: FIXTURE_NOW },
        });
        render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");
        expect(screen.getByRole("img", { name: /Off hours:/ })).toBeInTheDocument();

        fireEvent.change(sortSelect(), { target: { value: "dueDate" } });

        expect(screen.queryByRole("img", { name: /Off hours:/ })).toBeNull();
    });

    it("keeps No project last when every Project is Off hours", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 7, 15, 12, 0, 0)); // Saturday
        const data = new InMemoryDataAccess(makeAppState({
            tasks: {
                a1: fixtureAppTask("a1", "Alpha task"),
                b1: fixtureAppTask("b1", "Beta task"),
                n1: fixtureAppTask("n1", "Loose task"),
            },
        }));
        await data.savePMState({
            projects: {
                "p-a": fixtureProject("p-a", "Alpha project"),
                "p-b": fixtureProject("p-b", "Beta project"),
            },
            tasks: {
                pa: fixturePMTask("pa", "Alpha task", "p-a", "a1"),
                pb: fixturePMTask("pb", "Beta task", "p-b", "b1"),
                pn: fixturePMTask("pn", "Loose task", null, "n1"),
            },
            meta: { initializedAt: FIXTURE_NOW },
        });
        const view = render(wrap(data, <TaskPanel />));
        await screen.findByText("Alpha task (0/1)");

        expect(renderedGroupKeys(view.container)).toEqual(["p-a", "p-b", NO_PROJECT_GROUP_KEY]);
        expect(screen.getAllByRole("img", {
            name: "Off hours: Mon, Tue, Wed, Thu, Fri, 9:00 AM – 5:00 PM",
        })).toHaveLength(2);
    });
});
