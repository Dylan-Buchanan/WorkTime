import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgendaDay } from "../../lib/weekAgenda";
import type { DayChip } from "../../lib/weekDayChips";
import { DayChips } from "./DayChips";
import { WeekCalendar } from "./WeekCalendar";

const todoHarness = vi.hoisted(() => ({ selected: [] as (string | null)[] }));
vi.mock("../../state/TodoContext", () => ({
    useTodos: () => ({
        state: { todos: {}, completions: {} },
        setSelectedTodo: (id: string | null) => { todoHarness.selected.push(id); },
    }),
}));

const pmHarness = vi.hoisted(() => ({
    tasks: {} as Record<string, unknown>,
    projects: {} as Record<string, unknown>,
    selected: [] as (string | null)[],
}));
vi.mock("../../state/ProjectManagerContext", () => ({
    usePM: () => ({
        state: pmHarness,
        setSelectedTask: (id: string | null) => { pmHarness.selected.push(id); },
    }),
}));

const WEEK = "2026-12-07";
const NEXT_WEEK = "2026-12-14";
const MON = "2026-12-07";
const DONE_AT = new Date(2026, 11, 7, 14, 5).toISOString();

function overdue(days = 2): DayChip {
    return {
        kind: "overdue",
        id: "todo:rent",
        todoId: "rent",
        title: "Pay rent",
        dueDate: "2026-12-07",
        rule: null,
        estimate: 1,
        days,
    };
}

function aging(days = 9): DayChip {
    return {
        kind: "aging",
        id: "todo:receipts",
        todoId: "receipts",
        title: "Sort receipts",
        rule: null,
        estimate: 2,
        days,
    };
}

function due(): DayChip {
    return {
        kind: "due",
        id: "todo:dentist",
        todoId: "dentist",
        title: "Call dentist",
        dueDate: "2026-12-09",
        rule: { type: "weekly", weekdays: [3] },
        estimate: 2,
    };
}

function doneTask(): DayChip {
    return {
        kind: "done-task",
        id: "task:write",
        taskId: "write",
        title: "Write spec",
        completedAt: DONE_AT,
    };
}

function doneTodo(): DayChip {
    return {
        kind: "done-todo",
        id: "completion:plants",
        todoId: "plants",
        title: "Water plants",
        completedAt: new Date(2026, 11, 7, 9).toISOString(),
    };
}

function simpleDue(index: number): DayChip {
    return {
        kind: "due",
        id: `todo:${index}`,
        todoId: `${index}`,
        title: `Task ${index}`,
        dueDate: "2026-12-09",
        rule: null,
        estimate: 1,
    };
}

function doneTime(iso: string): string {
    const date = new Date(iso);
    return `${date.toLocaleDateString(undefined, { weekday: "short" })} ${date.toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    })}`;
}

const LocationProbe: React.FC = () => {
    const location = useLocation();
    return <span data-testid="path">{location.pathname}</span>;
};

function renderChips(chips: readonly DayChip[], weekStartKey = WEEK) {
    return render(
        <MemoryRouter initialEntries={["/week"]}>
            <DayChips chips={chips} weekStartKey={weekStartKey} />
            <LocationProbe />
        </MemoryRouter>,
    );
}

beforeEach(() => {
    todoHarness.selected = [];
    pmHarness.tasks = {};
    pmHarness.projects = {};
    pmHarness.selected = [];
});

describe("DayChips", () => {
    it("renders each chip kind with its label and a struck-through Done title", () => {
        const { unmount } = renderChips([overdue(), aging(), due(), doneTask()]);

        expect(screen.getByText("Pay rent")).toBeInTheDocument();
        expect(screen.getByText("2d overdue")).toBeInTheDocument();
        expect(screen.getByText("Sort receipts")).toBeInTheDocument();
        expect(screen.getByText("9d waiting")).toBeInTheDocument();
        expect(screen.getByText("Call dentist")).toBeInTheDocument();
        expect(screen.getByText("Write spec")).toHaveClass("line-through");

        unmount();
        renderChips([doneTodo()]);
        expect(screen.getByText("Water plants")).toHaveClass("line-through");
    });

    it("keeps all-day events first, then overdue, aging, due and Done chips", () => {
        const allDay = {
            id: "allday",
            title: "Holiday",
            start: MON,
            end: "2026-12-08",
            allDay: true,
        };
        const days: AgendaDay[] = [
            { dateKey: MON, allDayEvents: [allDay], items: [], nowIndex: null },
        ];
        render(
            <MemoryRouter initialEntries={["/week"]}>
                <WeekCalendar
                    days={days}
                    dayTotals={{}}
                    todayKey={MON}
                    renderDayChips={() => (
                        <DayChips
                            chips={[overdue(), aging(), due(), doneTask()]}
                            weekStartKey={WEEK}
                        />
                    )}
                />
                <LocationProbe />
            </MemoryRouter>,
        );

        const column = screen.getByRole("region", { name: "Mon 7" });
        const row = within(column).getByRole("group");
        expect(row.firstElementChild).toHaveTextContent("Holiday");
        expect(within(row).getAllByRole("button").map((button) => button.textContent)).toEqual([
            "Pay rent2d overdue",
            "Sort receipts9d waiting",
            "Call dentist",
            "Write spec",
        ]);
    });

    it("shows four chips with +N more, expands on click, then collapses and resets with the week", () => {
        const chips = [1, 2, 3, 4, 5, 6].map(simpleDue);
        const { rerender } = renderChips(chips);

        expect(screen.queryByText("Task 5")).not.toBeInTheDocument();
        const more = screen.getByRole("button", { name: "+2 more" });
        fireEvent.click(more);

        expect(screen.getByText("Task 5")).toBeInTheDocument();
        expect(screen.getByText("Task 6")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Show less" }));

        expect(screen.queryByText("Task 5")).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "+2 more" }));
        rerender(
            <MemoryRouter initialEntries={["/week"]}>
                <DayChips chips={chips} weekStartKey={NEXT_WEEK} />
                <LocationProbe />
            </MemoryRouter>,
        );
        expect(screen.queryByText("Task 5")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "+2 more" })).toBeInTheDocument();
    });

    it("selects an overdue To-do and navigates to /todos", () => {
        renderChips([overdue()]);

        fireEvent.click(screen.getByRole("button", { name: "Pay rent, 2 days overdue" }));

        expect(todoHarness.selected).toEqual(["rent"]);
        expect(screen.getByTestId("path")).toHaveTextContent("/todos");
    });

    it("opens a Done Task in Project Manager and navigates to /projects", () => {
        renderChips([doneTask()]);

        fireEvent.click(screen.getByRole("button", { name: `Write spec, Done ${doneTime(DONE_AT)}` }));

        expect(pmHarness.selected).toEqual(["write"]);
        expect(screen.getByTestId("path")).toHaveTextContent("/projects");
    });

    it("shows the To-do tooltip on hover and focus with due date, repeat, estimate and overdue count", () => {
        renderChips([overdue()]);
        const button = screen.getByRole("button", { name: "Pay rent, 2 days overdue" });

        fireEvent.mouseEnter(button);
        let tooltip = screen.getByRole("tooltip");
        expect(within(tooltip).getByText("Pay rent")).toBeInTheDocument();
        expect(within(tooltip).getByText("Mon 7 Dec")).toBeInTheDocument();
        expect(within(tooltip).queryByText("Repeat")).not.toBeInTheDocument();
        expect(within(tooltip).getByText("Estimate")).toBeInTheDocument();
        expect(within(tooltip).getByText("1")).toBeInTheDocument();
        expect(within(tooltip).getByText("2 days overdue")).toBeInTheDocument();

        fireEvent.mouseLeave(button);
        expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

        fireEvent.focus(button);
        tooltip = screen.getByRole("tooltip");
        expect(within(tooltip).getByText("Pay rent")).toBeInTheDocument();

        fireEvent.blur(button);
        expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    });

    it("shows the repeat rule and the undated waiting count in tooltips", () => {
        renderChips([due(), aging()]);

        fireEvent.mouseEnter(screen.getByRole("button", { name: /Call dentist/ }));
        let tooltip = screen.getByRole("tooltip");
        expect(within(tooltip).getByText("Wed 9 Dec")).toBeInTheDocument();
        expect(within(tooltip).getByText("Every Wednesday")).toBeInTheDocument();
        fireEvent.mouseLeave(screen.getByRole("button", { name: /Call dentist/ }));

        fireEvent.mouseEnter(screen.getByRole("button", { name: /Sort receipts/ }));
        tooltip = screen.getByRole("tooltip");
        expect(within(tooltip).getByText("No date")).toBeInTheDocument();
        expect(within(tooltip).getByText("9 days waiting")).toBeInTheDocument();
    });

    it("shows the Done tooltip with the completion time", () => {
        renderChips([doneTask()]);

        fireEvent.mouseEnter(screen.getByRole("button", { name: /Write spec/ }));
        const tooltip = screen.getByRole("tooltip");
        expect(within(tooltip).getByText("Write spec")).toBeInTheDocument();
        expect(within(tooltip).getByText("Done")).toBeInTheDocument();
        expect(within(tooltip).getByText(doneTime(DONE_AT))).toBeInTheDocument();
    });
});
