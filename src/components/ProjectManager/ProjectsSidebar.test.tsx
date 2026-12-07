import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import type { Project } from "../../state/types";
import { AppStateProvider } from "../../state/AppStateContext";
import { DataProvider } from "../../state/DataContext";
import { ProjectManagerProvider } from "../../state/ProjectManagerContext";
import { SyncProvider } from "../../state/SyncContext";
import { TauriCloseProvider } from "../../state/TauriCloseContext";
import { InMemoryDataAccess } from "../../lib/data/InMemoryDataAccess";
import { makeAppState } from "../../test/mockTauri";
import { ProjectsSidebar } from "./ProjectsSidebar";

const OWNER = "owner-1";

function project(id: string, name: string, patch: Partial<Project> = {}): Project {
    return {
        id,
        name,
        color: "#6366F1",
        workableStart: "09:00",
        workableEnd: "17:00",
        workableDays: [1, 2, 3, 4, 5],
        isArchived: false,
        sortOrder: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        ...patch,
    };
}

async function seededData(projects: Project[]) {
    const data = new InMemoryDataAccess(makeAppState());
    await data.savePMState({
        projects: Object.fromEntries(projects.map((p) => [p.id, p])),
        tasks: {},
        meta: { initializedAt: "2026-01-01T00:00:00Z" },
    });
    return data;
}

async function renderSidebar(data: InMemoryDataAccess, selectedProjectId: string) {
    localStorage.setItem("pm_state_v1", JSON.stringify({ ui: { selectedProjectIds: [selectedProjectId] } }));
    const view = render(
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId={OWNER}>
                    <AppStateProvider>
                        <ProjectManagerProvider>
                            <MemoryRouter initialEntries={["/projects"]}>
                                <ProjectsSidebar />
                            </MemoryRouter>
                        </ProjectManagerProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>,
    );
    await screen.findByText("Active project");
    return view;
}

function priorityInput() {
    return screen.getByRole("spinbutton", { name: "Project priority" });
}

async function storedPriority(data: InMemoryDataAccess, id: string) {
    return (await data.loadPMState())?.projects[id]?.priority;
}

function listedProjectNames() {
    const list = screen.getByTestId("project-list");
    return within(list)
        .getAllByText(/^(Alpha|Beta|Gamma)$/)
        .map((element) => element.textContent);
}

function projectRow(name: string) {
    return within(screen.getByTestId("project-list")).getByText(name).closest("button")!;
}

beforeEach(() => {
    localStorage.clear();
});

describe("ProjectsSidebar project priority", () => {
    it("saves a typed priority and shows its badge in the project list", async () => {
        const data = await seededData([project("a", "Alpha"), project("b", "Beta")]);
        await renderSidebar(data, "a");

        const input = priorityInput();
        fireEvent.change(input, { target: { value: "3" } });

        await waitFor(async () => expect(await storedPriority(data, "a")).toBe(3));
        expect(await screen.findByText("P3")).toBeInTheDocument();
        expect(input).toHaveValue(3);
    });

    it("treats zero as a real priority", async () => {
        const data = await seededData([project("a", "Alpha")]);
        await renderSidebar(data, "a");

        fireEvent.change(priorityInput(), { target: { value: "0" } });

        await waitFor(async () => expect(await storedPriority(data, "a")).toBe(0));
        expect(await screen.findByText("P0")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Clear project priority" })).toBeInTheDocument();
    });

    it("clears the stored priority with the clear button", async () => {
        const data = await seededData([project("a", "Alpha", { priority: 4 })]);
        await renderSidebar(data, "a");

        expect(screen.getByText("P4")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Clear project priority" }));

        await waitFor(async () => expect(await storedPriority(data, "a")).toBeUndefined());
        expect(screen.queryByText("P4")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Clear project priority" })).not.toBeInTheDocument();
        expect(priorityInput()).toHaveValue(null);
    });

    it("saves no priority when the input is emptied", async () => {
        const data = await seededData([project("a", "Alpha", { priority: 6 })]);
        await renderSidebar(data, "a");

        fireEvent.change(priorityInput(), { target: { value: "" } });

        await waitFor(async () => expect(await storedPriority(data, "a")).toBeUndefined());
        expect(screen.queryByText("P6")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Clear project priority" })).not.toBeInTheDocument();
    });

    it.each(["100", "-1", "1.5"])("does not save %s and restores the stored value on blur", async (value) => {
        const data = await seededData([project("a", "Alpha", { priority: 3 })]);
        await renderSidebar(data, "a");

        const input = priorityInput();
        fireEvent.change(input, { target: { value } });

        expect(input).toHaveValue(Number(value));
        expect(screen.getByText("P3")).toBeInTheDocument();
        expect(await storedPriority(data, "a")).toBe(3);

        fireEvent.blur(input);

        expect(input).toHaveValue(3);
        expect(screen.getByText("P3")).toBeInTheDocument();
        expect(await storedPriority(data, "a")).toBe(3);
    });

    it("shows the newly selected project's value when the active project changes", async () => {
        const data = await seededData([project("a", "Alpha", { priority: 3 }), project("b", "Beta")]);
        await renderSidebar(data, "a");

        const input = priorityInput();
        expect(input).toHaveValue(3);

        fireEvent.click(projectRow("Beta"));
        await waitFor(() => expect(input).toHaveValue(null));

        fireEvent.click(projectRow("Alpha"));
        await waitFor(() => expect(input).toHaveValue(3));
    });

    it("keeps the project list order when priorities are set", async () => {
        const data = await seededData([project("a", "Alpha"), project("b", "Beta", { priority: 9 }), project("c", "Gamma")]);
        await renderSidebar(data, "a");

        expect(listedProjectNames()).toEqual(["Alpha", "Beta", "Gamma"]);

        fireEvent.change(priorityInput(), { target: { value: "1" } });

        await waitFor(async () => expect(await storedPriority(data, "a")).toBe(1));
        expect(listedProjectNames()).toEqual(["Alpha", "Beta", "Gamma"]);
    });
});
