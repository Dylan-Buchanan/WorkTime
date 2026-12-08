import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AgendaEntry, AgendaItem } from "../../lib/weekAgenda";
import type { PMTask, Project } from "../../state/types";
import type { AgendaTooltipBindings, AgendaTooltipContent } from "./AgendaTooltip";
import { AgendaEntryView, AgendaItemView } from "./AgendaEntryView";

const pmHarness = vi.hoisted(() => ({
    tasks: {} as Record<string, PMTask>,
    projects: {} as Record<string, Project>,
}));

vi.mock("../../state/ProjectManagerContext", () => ({
    usePM: () => ({ state: { tasks: pmHarness.tasks, projects: pmHarness.projects } }),
}));

const NOOP_BINDINGS = {} as AgendaTooltipBindings;

function bindSpy() {
    return vi.fn((_content: AgendaTooltipContent) => NOOP_BINDINGS);
}

function at(day: number, hours: number, minutes = 0): Date {
    return new Date(2026, 11, day, hours, minutes);
}

function task(id: string, title: string, overrides: Partial<PMTask> = {}): PMTask {
    return {
        id,
        title,
        projectId: null,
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
        ...overrides,
    };
}

function project(): Project {
    return {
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
}

function work(overrides: Partial<Extract<AgendaEntry, { kind: "work" }>> = {}): Extract<AgendaEntry, { kind: "work" }> {
    return {
        kind: "work",
        id: "w1",
        taskId: "t1",
        start: at(7, 9),
        end: at(7, 10, 15),
        workPeriods: 2,
        late: true,
        pinned: false,
        running: false,
        past: false,
        ...overrides,
    };
}

describe("AgendaEntryView", () => {
    it("renders a Work block and describes it in its tooltip", () => {
        pmHarness.tasks = { t1: task("t1", "Write spec", { projectId: "p1", dueDate: "2026-12-10" }) };
        pmHarness.projects = { p1: project() };
        const bindTooltip = bindSpy();
        render(
            <AgendaEntryView
                entry={work()}
                bindTooltip={bindTooltip}
                onOpenTask={() => undefined}
            />,
        );

        const button = screen.getByRole("button", { name: "Write spec, 09:00–10:15" });
        expect(button).toHaveTextContent("09:00–10:15 · 2.0 WP");
        expect(screen.getByText("Late")).toBeInTheDocument();

        const content = bindTooltip.mock.calls[0][0];
        expect(content.title).toBe("Write spec");
        expect(content.rows).toContainEqual({ label: "Project", value: "Acme" });
        expect(content.rows).toContainEqual({ label: "Work periods", value: "2.0 WP" });
        expect(content.rows).toContainEqual({ label: "Due", value: "Dec 10" });
        expect(content.rows).toContainEqual({ label: "State", value: "Late" });
    });

    it("uses a neutral Project label when the Task or Project is unknown", () => {
        pmHarness.tasks = {};
        pmHarness.projects = {};
        const bindTooltip = bindSpy();
        render(
            <AgendaEntryView
                entry={work({ taskId: "missing", late: false, workPeriods: 1 })}
                bindTooltip={bindTooltip}
                onOpenTask={() => undefined}
            />,
        );

        expect(screen.getByText("missing")).toBeInTheDocument();
        expect(bindTooltip.mock.calls[0][0].rows).toContainEqual({ label: "Project", value: "No Project" });
    });

    it("renders a Google event with its tooltip", () => {
        const bindTooltip = bindSpy();
        render(
            <AgendaEntryView
                entry={{ kind: "event", id: "e1", title: "Team meeting", start: at(7, 9), end: at(7, 10), past: false }}
                bindTooltip={bindTooltip}
                onOpenTask={() => undefined}
            />,
        );

        expect(screen.getByText("Team meeting")).toBeInTheDocument();
        expect(screen.getByText("09:00–10:00")).toBeInTheDocument();
        expect(bindTooltip.mock.calls[0][0].rows).toContainEqual({ label: "Source", value: "Google Calendar" });
    });

    it("renders a Schedule item with its Care activity", () => {
        const bindTooltip = bindSpy();
        render(
            <AgendaEntryView
                entry={{
                    kind: "schedule",
                    id: "s1",
                    label: "Feed",
                    activityType: "feeding",
                    start: at(7, 11),
                    end: at(7, 11, 15),
                    past: false,
                }}
                bindTooltip={bindTooltip}
                onOpenTask={() => undefined}
            />,
        );

        expect(screen.getByText("Feed")).toBeInTheDocument();
        expect(screen.getByText("11:00–11:15")).toBeInTheDocument();
        expect(bindTooltip.mock.calls[0][0].rows).toContainEqual({ label: "Care activity", value: "Feeding" });
        expect(bindTooltip.mock.calls[0][0].rows).toContainEqual({ label: "Source", value: "Schedule item" });
    });

    it("renders a duration-less Schedule item as a tick", () => {
        const bindTooltip = bindSpy();
        render(
            <AgendaEntryView
                entry={{ kind: "tick", id: "t1", label: "Potty", activityType: "potty", start: at(7, 10, 30), past: false }}
                bindTooltip={bindTooltip}
                onOpenTask={() => undefined}
            />,
        );

        expect(screen.getByText("Potty")).toBeInTheDocument();
        expect(screen.getByText("10:30")).toBeInTheDocument();
        expect(bindTooltip.mock.calls[0][0].rows).toContainEqual({ label: "Care activity", value: "Potty" });
    });

    it("renders a break as a thin decorative bar and Free time as a row", () => {
        const { container } = render(
            <AgendaEntryView
                entry={{ kind: "break", id: "b1", start: at(7, 12), end: at(7, 12, 5), past: false }}
                bindTooltip={bindSpy()}
                onOpenTask={() => undefined}
            />,
        );
        expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
        expect(container.firstElementChild).toHaveClass("h-2");

        render(
            <AgendaEntryView
                entry={{ kind: "free", id: "f1", start: at(7, 13), end: at(7, 13, 45), minutes: 45, past: false }}
                bindTooltip={bindSpy()}
                onOpenTask={() => undefined}
            />,
        );
        expect(screen.getByText("Free 45m")).toBeInTheDocument();
    });
});

describe("AgendaItemView", () => {
    const bindTooltip = vi.fn((_content: AgendaTooltipContent) => NOOP_BINDINGS);
    const onOpenTask = () => undefined;

    it("lays out a two-entry overlap side by side", () => {
        const item: AgendaItem = {
            kind: "overlap",
            id: "o1",
            layout: "side-by-side",
            entries: [
                work({ id: "w1", start: at(7, 9), end: at(7, 10) }),
                work({ id: "w2", start: at(7, 9, 30), end: at(7, 10) }),
            ],
            past: false,
        };
        pmHarness.tasks = { t1: task("t1", "Write spec") };
        const { container } = render(
            <AgendaItemView item={item} bindTooltip={bindTooltip} onOpenTask={onOpenTask} />,
        );

        expect(container.querySelector('[data-overlap-layout="side-by-side"]')).not.toBeNull();
        expect(screen.queryByText("Overlapping")).not.toBeInTheDocument();
    });

    it("brackets a three-entry overlap and labels it Overlapping", () => {
        pmHarness.tasks = { t1: task("t1", "Write spec") };
        const item: AgendaItem = {
            kind: "overlap",
            id: "o2",
            layout: "stacked",
            entries: [
                work({ id: "w1", start: at(7, 9), end: at(7, 10) }),
                work({ id: "w2", start: at(7, 9, 30), end: at(7, 10) }),
                work({ id: "w3", start: at(7, 9, 45), end: at(7, 10) }),
            ],
            past: false,
        };
        render(<AgendaItemView item={item} bindTooltip={bindTooltip} onOpenTask={onOpenTask} />);

        expect(screen.getByText("Overlapping")).toBeInTheDocument();
    });
});
