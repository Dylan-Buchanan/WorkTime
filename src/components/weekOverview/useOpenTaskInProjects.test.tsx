import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useOpenTaskInProjects } from "./useOpenTaskInProjects";

const pmHarness = vi.hoisted(() => ({
    selectedTaskIds: [] as (string | null)[],
}));

vi.mock("../../state/ProjectManagerContext", () => ({
    usePM: () => ({
        setSelectedTask: (taskId: string | null) => {
            pmHarness.selectedTaskIds.push(taskId);
        },
    }),
}));

const Probe: React.FC = () => {
    const openTaskInProjects = useOpenTaskInProjects();
    const location = useLocation();
    return (
        <div>
            <span data-testid="path">{location.pathname}</span>
            <span data-testid="open-intent">
                {(location.state as { openTaskDetailsId?: string } | null)?.openTaskDetailsId ?? ""}
            </span>
            <button type="button" onClick={() => openTaskInProjects("task-1")}>
                Open task
            </button>
        </div>
    );
};

describe("useOpenTaskInProjects", () => {
    beforeEach(() => {
        pmHarness.selectedTaskIds = [];
    });

    it("selects the Task in Project Manager and navigates to /projects with an open-details intent", () => {
        render(
            <MemoryRouter initialEntries={["/week"]}>
                <Probe />
            </MemoryRouter>,
        );

        expect(screen.getByTestId("path")).toHaveTextContent("/week");
        fireEvent.click(screen.getByRole("button", { name: "Open task" }));

        expect(pmHarness.selectedTaskIds).toEqual(["task-1"]);
        expect(screen.getByTestId("path")).toHaveTextContent("/projects");
        expect(screen.getByTestId("open-intent")).toHaveTextContent("task-1");
    });
});
