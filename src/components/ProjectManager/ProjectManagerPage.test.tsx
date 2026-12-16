import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PMTask } from "../../state/types";
import { AppStateProvider } from "../../state/AppStateContext";
import { DataProvider } from "../../state/DataContext";
import { ProjectManagerProvider } from "../../state/ProjectManagerContext";
import { SyncProvider } from "../../state/SyncContext";
import { TauriCloseProvider } from "../../state/TauriCloseContext";
import { InMemoryDataAccess } from "../../lib/data/InMemoryDataAccess";
import { makeAppState } from "../../test/mockTauri";
import { ProjectManagerPage } from "./ProjectManagerPage";

const OWNER = "owner-1";

// The agent panel is unrelated to Week-calendar navigation and needs its own
// data providers; keep this test focused on the page's routing behaviour.
vi.mock("./AgentPanel", () => ({ AgentPanel: () => null }));

function task(overrides: Partial<PMTask> = {}): PMTask {
    return {
        id: "pt1",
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
        waiting: null,
        ...overrides,
    };
}

async function seededData() {
    const data = new InMemoryDataAccess(makeAppState());
    await data.savePMState({
        projects: {},
        tasks: { pt1: task() },
        meta: { initializedAt: "2026-01-01T00:00:00Z" },
    });
    return data;
}

const LocationProbe: React.FC = () => {
    const location = useLocation();
    const navigate = useNavigate();
    return (
        <div>
            <span data-testid="open-intent">
                {(location.state as { openTaskDetailsId?: string } | null)?.openTaskDetailsId ?? ""}
            </span>
            <button type="button" onClick={() => navigate("/projects")}>Visit projects again</button>
        </div>
    );
};

function renderPage(data: InMemoryDataAccess, initialEntries: Parameters<typeof MemoryRouter>[0]["initialEntries"]) {
    localStorage.setItem("pm_state_v1", JSON.stringify({ ui: { selectedTaskId: "pt1" } }));
    return render(
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId={OWNER}>
                    <AppStateProvider>
                        <ProjectManagerProvider>
                            <MemoryRouter initialEntries={initialEntries}>
                                <ProjectManagerPage />
                                <LocationProbe />
                            </MemoryRouter>
                        </ProjectManagerProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>,
    );
}

const openDetailsEntry = { pathname: "/projects", state: { openTaskDetailsId: "pt1" } };

describe("Project Manager duplicate review", () => {
    it("shows no indicator or review for a single Task", async () => {
        renderPage(await seededData(), ["/projects"]);
        await screen.findByText("Tasks: 1");
        expect(screen.queryByText(/Possible duplicates/)).not.toBeInTheDocument();
    });

    it("keeps the board controls beside the indicator and removes only the review after Keep", async () => {
        const user = userEvent.setup();
        const data = await seededData();
        await data.savePMState({ projects: {}, tasks: { pt1: task(), pt2: task({ id: "pt2" }) },
            meta: { initializedAt: "2026-01-01T00:00:00Z" } });
        renderPage(data, ["/projects"]);
        const indicator = await screen.findByRole("button", { name: "Possible duplicates (1)" });
        const board = screen.getByRole("button", { name: "Board" });
        await user.click(board);
        const filter = screen.getByRole("button", { name: "Selected project" });
        expect(indicator.parentElement).toBe(filter.parentElement);
        expect(indicator.parentElement).toContainElement(board);
        await user.click(indicator);
        await user.click(screen.getAllByRole("radio", { name: /Keep this one/ })[0]);
        await user.click(screen.getByRole("button", { name: "Keep" }));
        await waitFor(() => expect(indicator).not.toBeInTheDocument());
        expect(screen.queryByRole("dialog", { name: "Possible duplicates" })).not.toBeInTheDocument();
        expect(filter).toBeInTheDocument();
        expect(board).toBeInTheDocument();
        expect(Object.values((await data.loadPMState())!.tasks).filter(t => !t.isArchived)).toHaveLength(1);
    });
});

describe("ProjectManagerPage Week-calendar navigation", () => {
    beforeEach(() => localStorage.clear());

    it("opens the Task details drawer on mount when navigation carries an open-details intent", async () => {
        const user = userEvent.setup();
        renderPage(await seededData(), [openDetailsEntry]);

        const drawer = await screen.findByRole("dialog", { name: "Task details" });
        expect(drawer).toBeInTheDocument();

        await waitFor(() => expect(screen.getByTestId("open-intent").textContent).toBe(""));

        await user.click(screen.getByRole("button", { name: "Close" }));
        expect(screen.queryByRole("dialog", { name: "Task details" })).not.toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Visit projects again" }));
        expect(screen.queryByRole("dialog", { name: "Task details" })).not.toBeInTheDocument();
    });
});
