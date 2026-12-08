import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PMTask, Project } from "../../state/types";
import { weekStartDate } from "../../lib/calendar/calendarWeek";
import { UnplacedTray } from "./UnplacedTray";

const pmHarness = vi.hoisted(() => ({
    tasks: {} as Record<string, PMTask>,
    projects: {} as Record<string, Project>,
}));

vi.mock("../../state/ProjectManagerContext", () => ({
    usePM: () => ({ state: pmHarness }),
}));

const MON = "2026-12-07";

function task(id: string, title: string, projectId: string | null = null): PMTask {
    return {
        id,
        title,
        projectId,
        status: "Next",
        priority: "Medium",
        timeSpentMinutes: 0,
        tags: [],
        links: [],
        checklist: [],
        sortOrder: 0,
        isArchived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        relatedTo: [],
    };
}

const project: Project = {
    id: "p1",
    name: "Acme",
    color: "#6366f1",
    workableStart: "09:00",
    workableEnd: "17:00",
    workableDays: [1, 2, 3, 4, 5],
    isArchived: false,
    sortOrder: 0,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
};

/** Sunday of the current week + 13 weeks, the engine's fixed planning limit. */
function limitLabel(currentWeekStartKey: string): string {
    const sunday = weekStartDate(currentWeekStartKey);
    sunday.setDate(sunday.getDate() + 13 * 7 + 6);
    return sunday.toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
    });
}

beforeEach(() => {
    pmHarness.tasks = {
        t1: task("t1", "Blocked task"),
        t2: task("t2", "Project task", "p1"),
    };
    pmHarness.projects = { p1: project };
});

describe("UnplacedTray", () => {
    it("shows nothing when there are neither unplaced Tasks nor a cut-off", () => {
        const { container } = render(
            <UnplacedTray unplaced={[]} cutOff={[]} currentWeekStartKey={MON} onOpenTask={vi.fn()} />,
        );

        expect(container).toBeEmptyDOMElement();
    });

    it("grey-tints known Task titles and dims unknown Task ids", () => {
        render(
            <UnplacedTray
                unplaced={[
                    { taskId: "t1", reason: "blocked" },
                    { taskId: "unknown-task", reason: "waiting" },
                ]}
                cutOff={[]}
                currentWeekStartKey={MON}
                onOpenTask={vi.fn()}
            />,
        );

        expect(screen.getByText("Blocked task")).toHaveClass("text-neutral-400");
        expect(screen.getByText("unknown-task")).toHaveClass("text-neutral-600");
        expect(screen.getByText("Blocked")).toBeInTheDocument();
        expect(screen.getByText("Waiting")).toBeInTheDocument();
    });

    it("uses a Project colour dot, or a theme neutral when the Project is unknown", () => {
        render(
            <UnplacedTray
                unplaced={[
                    { taskId: "t2", reason: "blocked" },
                    { taskId: "t1", reason: "waiting" },
                ]}
                cutOff={[]}
                currentWeekStartKey={MON}
                onOpenTask={vi.fn()}
            />,
        );

        const projectDot = screen.getByText("Project task").closest("button")?.children[0] as HTMLElement;
        expect(projectDot.style.backgroundColor).toBe("rgb(99, 102, 241)");

        const neutralDot = screen.getByText("Blocked task").closest("button")?.children[0] as HTMLElement;
        expect(neutralDot).toHaveClass("bg-neutral-500");
        expect(neutralDot.style.backgroundColor).toBe("");
    });

    it("opens a Task in Project Manager", () => {
        const onOpenTask = vi.fn();
        render(
            <UnplacedTray
                unplaced={[{ taskId: "t1", reason: "prerequisite" }]}
                cutOff={[]}
                currentWeekStartKey={MON}
                onOpenTask={onOpenTask}
            />,
        );

        fireEvent.click(screen.getByRole("button", { name: /Blocked task/ }));
        expect(onOpenTask).toHaveBeenCalledWith("t1");
    });

    it("names the fixed 13-week planning limit in the cut-off note", () => {
        render(
            <UnplacedTray
                unplaced={[]}
                cutOff={[{ taskId: "t1", remainingWorkPeriods: 3 }]}
                currentWeekStartKey={MON}
                onOpenTask={vi.fn()}
            />,
        );

        expect(screen.getByText("Unplaced (0)")).toBeInTheDocument();
        expect(screen.getByText(`Plan continues beyond ${limitLabel(MON)}`)).toBeInTheDocument();
    });
});
