import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AnalyticsPage } from "./AnalyticsPage";
import { AppStateProvider } from "../state/AppStateContext";
import { DataProvider } from "../state/DataContext";
import { ProjectManagerProvider } from "../state/ProjectManagerContext";
import { TodoProvider } from "../state/TodoContext";
import { SyncProvider } from "../state/SyncContext";
import { TauriCloseProvider } from "../state/TauriCloseContext";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import { makeAppState } from "../test/mockTauri";
import type { PMTask, PomodoroLogEntry, Project } from "../state/types";

vi.mock("../hooks/useSounds", () => ({
    useSounds: () => ({ play: () => {} }),
}));

const OWNER = "analytics-page-owner";
const NOW = new Date(2026, 10, 18, 12, 0, 0);

function project(id: string, name: string, sortOrder: number): Project {
    return {
        id,
        name,
        color: "#10B981",
        workableStart: "09:00",
        workableEnd: "17:00",
        workableDays: [1, 2, 3, 4, 5],
        isArchived: false,
        sortOrder,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
    };
}

function pmTask(id: string, appTaskId: string, projectId: string): PMTask {
    return {
        id,
        title: id,
        projectId,
        status: "In Progress",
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
        appTaskId,
    };
}

let seq = 0;
function slice(taskId: string, finished: Date, minutes: number, windowStart: Date | null): PomodoroLogEntry {
    seq += 1;
    return {
        id: `log-${seq}`,
        task_id: taskId,
        duration_minutes: minutes,
        finished_at: finished.toISOString(),
        was_break: false,
        break_skipped: false,
        work_window_id: windowStart ? windowStart.toISOString() : null,
    };
}

// None of this work is on "today": the old page headline read 0 for all of it.
const day = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m);
const LOGS: PomodoroLogEntry[] = [
    // Window 1, split across Alpha (10) and Beta (15): one completed pomodoro.
    slice("app-a", day(16, 9, 10), 10, day(16, 9)),
    slice("app-b", day(16, 9, 25), 15, day(16, 9)),
    // Window 2 on Alpha, completed.
    slice("app-a", day(13, 14, 25), 25, day(13, 14)),
    // Window 3 on Beta, stopped after 5 minutes.
    slice("app-b", day(10, 10, 5), 5, day(10, 10)),
];

async function renderPage() {
    const data = new InMemoryDataAccess(makeAppState({ logs: LOGS }));
    await data.savePMState({
        projects: { alpha: project("alpha", "Alpha", 0), beta: project("beta", "Beta", 1) },
        tasks: { "pm-a": pmTask("pm-a", "app-a", "alpha"), "pm-b": pmTask("pm-b", "app-b", "beta") },
        meta: { initializedAt: "2026-01-01T00:00:00.000Z" },
    });
    render(
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId={OWNER}>
                    <AppStateProvider>
                        <ProjectManagerProvider>
                            <TodoProvider>
                                <AnalyticsPage />
                            </TodoProvider>
                        </ProjectManagerProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>
    );
    await screen.findByRole("button", { name: /^Pomodoros / });
    await waitFor(() => expect(screen.getByRole("button", { name: "Projects" })).toBeInTheDocument());
}

function card(title: string) {
    return screen.getByRole("button", { name: new RegExp(`^${title} `) });
}

function setProjects(wanted: string[]) {
    const trigger = screen.getByRole("button", { name: "Projects" });
    fireEvent.click(trigger);
    const list = screen.getByRole("listbox", { name: "Projects" });
    for (const name of ["Alpha", "Beta"]) {
        const box = within(list).getByLabelText(name) as HTMLInputElement;
        if (box.checked !== wanted.includes(name)) fireEvent.click(box);
    }
    fireEvent.click(trigger);
}

beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
});

afterEach(() => {
    vi.useRealTimers();
});

describe("AnalyticsPage", () => {
    it("shows range totals counted as work windows, and filters every pomodoro section consistently", async () => {
        await renderPage();
        setProjects(["Alpha", "Beta"]);

        await waitFor(() => expect(card("Pomodoros")).toHaveAccessibleName("Pomodoros 3 Today: 0"));
        expect(card("Focused Minutes")).toHaveAccessibleName("Focused Minutes 55 Today: 0");
        expect(card("Completion Rate")).toHaveAccessibleName("Completion Rate 67% (2/3)");
        expect(card("Interruption Rate")).toHaveAccessibleName("Interruption Rate 33% (1/3)");
        expect(screen.getByTestId("trend-total")).toHaveTextContent("55 focus mins across 3 pomodoros");
        expect(screen.getByTestId("pareto-total")).toHaveTextContent("55");

        // Alpha only: the split window keeps only its Alpha minutes but is still one completed pomodoro.
        setProjects(["Alpha"]);
        await waitFor(() => expect(card("Pomodoros")).toHaveAccessibleName("Pomodoros 2 Today: 0"));
        expect(card("Focused Minutes")).toHaveAccessibleName("Focused Minutes 35 Today: 0");
        expect(card("Completion Rate")).toHaveAccessibleName("Completion Rate 100% (2/2)");
        expect(screen.getByTestId("trend-total")).toHaveTextContent("35 focus mins across 2 pomodoros");
        expect(screen.getByTestId("pareto-total")).toHaveTextContent("35");
        // Wellbeing deliberately ignores the project filter and says so in place.
        expect(screen.getByText(/Energy is session-scoped/)).toBeInTheDocument();
    });

    it("labels the headline as the range when the range does not include today", async () => {
        await renderPage();
        setProjects(["Alpha", "Beta"]);
        fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-11-16" } });
        await waitFor(() => expect(card("Pomodoros")).toHaveAccessibleName("Pomodoros 3 In range"));
        fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-14" } });
        await waitFor(() => expect(card("Pomodoros")).toHaveAccessibleName("Pomodoros 1 In range"));
        expect(screen.getByLabelText("From")).toHaveValue("2026-11-14");
        // Clearing a date input is ignored instead of crashing the page.
        fireEvent.change(screen.getByLabelText("From"), { target: { value: "" } });
        expect(card("Pomodoros")).toHaveAccessibleName("Pomodoros 1 In range");
    });

    it("has no stub buttons that raise alerts", async () => {
        const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
        await renderPage();
        for (const button of screen.getAllByRole("button")) fireEvent.click(button);
        expect(alertSpy).not.toHaveBeenCalled();
        expect(screen.queryByText(/stub/i)).toBeNull();
        expect(screen.queryByRole("button", { name: /Schedule Focus Block|Archive\/Snooze|Shorten session/ })).toBeNull();
    });
});
