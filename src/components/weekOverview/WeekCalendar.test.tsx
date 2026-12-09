import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgendaDay, AgendaEntry } from "../../lib/weekAgenda";
import type { PMTask, Project } from "../../state/types";
import { dateKey, weekStartDate } from "../../lib/calendar/calendarWeek";
import { WeekCalendar, type WeekCalendarProps } from "./WeekCalendar";

const harness = vi.hoisted(() => ({
    tasks: {} as Record<string, unknown>,
    projects: {} as Record<string, unknown>,
    selectedTaskIds: [] as (string | null)[],
}));

vi.mock("../../state/ProjectManagerContext", () => ({
    usePM: () => ({
        state: { tasks: harness.tasks, projects: harness.projects },
        setSelectedTask: (taskId: string | null) => harness.selectedTaskIds.push(taskId),
    }),
}));

const MON = "2026-12-07";

type WorkEntry = Extract<AgendaEntry, { kind: "work" }>;
type EventEntry = Extract<AgendaEntry, { kind: "event" }>;

function at(day: number, hours: number, minutes = 0): Date {
    return new Date(2026, 11, day, hours, minutes);
}

function weekKeys(): string[] {
    const start = weekStartDate(MON);
    return Array.from({ length: 7 }, (_, index) => {
        const day = new Date(start);
        day.setDate(day.getDate() + index);
        return dateKey(day);
    });
}

function day(dateKeyValue: string, overrides: Partial<AgendaDay> = {}): AgendaDay {
    return { dateKey: dateKeyValue, allDayEvents: [], items: [], nowIndex: null, ...overrides };
}

function week(days: AgendaDay[] = []): AgendaDay[] {
    const byKey = new Map(days.map((entry) => [entry.dateKey, entry]));
    return weekKeys().map((key) => byKey.get(key) ?? day(key));
}

function work(
    id: string,
    taskId: string,
    start: Date,
    end: Date,
    overrides: Partial<WorkEntry> = {},
): WorkEntry {
    return {
        kind: "work",
        id,
        taskId,
        start,
        end,
        workPeriods: 1,
        late: false,
        pinned: false,
        running: false,
        past: false,
        ...overrides,
    };
}

function event(id: string, title: string, start: Date, end: Date): EventEntry {
    return { kind: "event", id, title, start, end, past: false };
}

function pmTask(id: string, title: string, overrides: Partial<PMTask> = {}): PMTask {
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

function project(id: string, color: string): Project {
    return {
        id,
        name: id,
        color,
        workableStart: "09:00",
        workableEnd: "17:00",
        workableDays: [1, 2, 3, 4, 5],
        isArchived: false,
        sortOrder: 0,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
    };
}

function columnLabel(key: string): string {
    const date = weekStartDate(key);
    return `${date.toLocaleDateString(undefined, { weekday: "short" })} ${date.getDate()}`;
}

const LocationProbe: React.FC = () => {
    const location = useLocation();
    return <span data-testid="path">{location.pathname}</span>;
};

function renderCalendar(
    days: AgendaDay[],
    dayTotals: WeekCalendarProps["dayTotals"] = {},
    todayKey?: string,
    renderDayChips?: WeekCalendarProps["renderDayChips"],
) {
    return render(
        <MemoryRouter initialEntries={["/week"]}>
            <WeekCalendar
                days={days}
                dayTotals={dayTotals}
                todayKey={todayKey}
                renderDayChips={renderDayChips}
            />
            <LocationProbe />
        </MemoryRouter>,
    );
}

beforeEach(() => {
    harness.tasks = {};
    harness.projects = {};
    harness.selectedTaskIds = [];
});

describe("WeekCalendar", () => {
    it("renders seven columns with their day totals", () => {
        renderCalendar(week(), { [MON]: { workPeriods: 3, freeMinutes: 130 } });

        const columns = screen.getAllByRole("region");
        expect(columns).toHaveLength(7);
        expect(within(columns[0]).getByText("3.0 WP · 2h 10m free")).toBeInTheDocument();
        expect(within(columns[1]).getByText("0.0 WP · 0m free")).toBeInTheDocument();
    });

    it("shows a merged Work block with its Work periods and Project colour", () => {
        harness.tasks = { t1: pmTask("t1", "Write spec", { projectId: "p1", dueDate: "2026-12-10" }) };
        harness.projects = { p1: project("p1", "#6366f1") };
        renderCalendar(week([
            day(MON, {
                items: [work("w1", "t1", at(7, 9), at(7, 10, 15), { workPeriods: 3 })],
            }),
        ]));

        const button = screen.getByRole("button", { name: "Write spec, 09:00–10:15" });
        expect(within(button).getByText("09:00–10:15 · 3.0 WP")).toBeInTheDocument();
        expect(within(button).getByText("Write spec")).not.toHaveStyle({ color: "#6366f1" });
        expect(button).toHaveStyle({ borderLeftColor: "#6366f1" });
    });

    it("renders Late, Pinned and Now markers on a Work block", () => {
        harness.tasks = { t1: pmTask("t1", "Marker task", { projectId: "p1" }) };
        harness.projects = { p1: project("p1", "#6366f1") };
        renderCalendar(week([
            day(MON, {
                items: [work("w1", "t1", at(7, 9), at(7, 9, 25), { late: true, pinned: true, running: true })],
            }),
        ]));

        expect(screen.getByText("Late")).toBeInTheDocument();
        expect(screen.getByLabelText("Pinned")).not.toHaveStyle({ color: "#6366f1" });
        expect(screen.getByText("Now")).toBeInTheDocument();
    });

    it("lays out two overlapping entries side by side and three or more stacked", () => {
        renderCalendar(week([
            day(MON, {
                items: [
                    {
                        kind: "overlap",
                        id: "side",
                        layout: "side-by-side",
                        past: false,
                        entries: [
                            event("e1", "Standup", at(7, 9), at(7, 9, 15)),
                            event("e2", "Review", at(7, 9), at(7, 9, 15)),
                        ],
                    },
                    {
                        kind: "overlap",
                        id: "stack",
                        layout: "stacked",
                        past: false,
                        entries: [
                            event("e3", "One", at(7, 10), at(7, 10, 30)),
                            event("e4", "Two", at(7, 10), at(7, 10, 30)),
                            event("e5", "Three", at(7, 10), at(7, 10, 30)),
                        ],
                    },
                ],
            }),
        ]));

        const sideBySide = document.querySelector('[data-overlap-layout="side-by-side"]');
        expect(sideBySide).not.toBeNull();
        expect(within(sideBySide as HTMLElement).getByText("Standup")).toBeInTheDocument();
        expect(within(sideBySide as HTMLElement).getByText("Review")).toBeInTheDocument();

        const stacked = document.querySelector('[data-overlap-layout="stacked"]');
        expect(stacked).not.toBeNull();
        expect(within(stacked as HTMLElement).getByText("Overlapping")).toBeInTheDocument();
        expect(within(stacked as HTMLElement).getByText("One")).toBeInTheDocument();
        expect(within(stacked as HTMLElement).getByText("Two")).toBeInTheDocument();
        expect(within(stacked as HTMLElement).getByText("Three")).toBeInTheDocument();
    });

    it("shows a Free row for a free stretch", () => {
        renderCalendar(week([
            day(MON, {
                items: [{ kind: "free", id: "free", start: at(7, 11), end: at(7, 11, 45), minutes: 45, past: false }],
            }),
        ]));

        expect(screen.getByText("Free 45m")).toBeInTheDocument();
    });

    it("inserts the now line at nowIndex and dims past entries", () => {
        harness.tasks = {
            t1: pmTask("t1", "Past task"),
            t2: pmTask("t2", "Future task"),
        };
        renderCalendar(week([
            day(MON, {
                items: [
                    work("w1", "t1", at(7, 9), at(7, 9, 25), { past: true }),
                    work("w2", "t2", at(7, 10), at(7, 10, 25)),
                ],
                nowIndex: 1,
            }),
        ]), {}, MON);

        const separator = screen.getByRole("separator", { name: "Current time" });
        const siblings = Array.from(separator.parentElement?.children ?? []);
        const index = siblings.indexOf(separator);
        expect(siblings[index - 1]).toHaveTextContent("Past task");
        expect(siblings[index + 1]).toHaveTextContent("Future task");
        expect(screen.getByRole("button", { name: /Past task/ })).toHaveClass("opacity-50");
        expect(screen.getByRole("button", { name: /Future task/ })).not.toHaveClass("opacity-50");
    });

    it("renders all-day chips before the extra day chips", () => {
        const allDay = {
            id: "allday",
            title: "Holiday",
            start: "2026-12-07",
            end: "2026-12-08",
            allDay: true,
        };
        const renderDayChips = vi.fn(() => <span>To-do chip</span>);
        const days = week([day(MON, { allDayEvents: [allDay] })]);

        renderCalendar(days, {}, MON, renderDayChips);

        const column = screen.getByRole("region", { name: columnLabel(MON) });
        const chipRow = within(column).getByRole("group");
        expect(chipRow.textContent).toBe("HolidayTo-do chip");
        expect(renderDayChips).toHaveBeenCalledWith(days[0]);
    });

    it("keeps the chip row when a day has no all-day events", () => {
        renderCalendar(week(), {}, MON);

        const column = screen.getByRole("region", { name: columnLabel(MON) });
        expect(within(column).getByRole("group")).toBeInTheDocument();
    });

    it("opens the Task in Project Manager when a Work block is clicked", () => {
        harness.tasks = { t1: pmTask("t1", "Clickable task") };
        renderCalendar(week([
            day(MON, { items: [work("w1", "t1", at(7, 9), at(7, 9, 25))] }),
        ]));

        fireEvent.click(screen.getByRole("button", { name: "Clickable task, 09:00–09:25" }));

        expect(harness.selectedTaskIds).toEqual(["t1"]);
        expect(screen.getByTestId("path")).toHaveTextContent("/projects");
    });

    it("shows a Work tooltip on hover and on focus, and closes on mouse leave", () => {
        harness.tasks = { t1: pmTask("t1", "Write spec", { projectId: "p1", dueDate: "2026-12-10" }) };
        harness.projects = { p1: project("p1", "#6366f1") };
        renderCalendar(week([
            day(MON, { items: [work("w1", "t1", at(7, 9), at(7, 10), { workPeriods: 2 })] }),
        ]));

        const button = screen.getByRole("button", { name: "Write spec, 09:00–10:00" });

        fireEvent.mouseEnter(button);
        let tooltip = screen.getByRole("tooltip");
        expect(within(tooltip).getByText("Write spec")).toBeInTheDocument();
        expect(within(tooltip).getByText("p1")).toBeInTheDocument();
        expect(within(tooltip).getByText("09:00–10:00")).toBeInTheDocument();
        expect(within(tooltip).getByText("2.0 WP")).toBeInTheDocument();
        expect(within(tooltip).getByText("Dec 10")).toBeInTheDocument();
        expect(within(tooltip).getByText("Planned")).toBeInTheDocument();

        fireEvent.mouseLeave(button);
        expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

        fireEvent.focus(button);
        tooltip = screen.getByRole("tooltip");
        expect(within(tooltip).getByText("Write spec")).toBeInTheDocument();
    });
});
