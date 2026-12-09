import React, { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlannedBlock, WeekPlan } from "../lib/engine/weekPlan";
import { dateKey, nextWeekStart, weekStartDate, weekStartKey } from "../lib/calendar/calendarWeek";
import type { GoogleCalendarEvent } from "../lib/data/GoogleCalendarDataAccess";
import type { PMTask, Project } from "../state/types";
import type { Todo } from "../lib/todos/types";
import { WeekOverviewContent, WeekOverviewPage } from "./WeekOverviewPage";
import type { WeekPlanView } from "./weekOverview/useWeekPlan";

vi.mock("../lib/supabase", () => ({ supabase: {} }));

const pmHarness = vi.hoisted(() => ({
    tasks: {} as Record<string, unknown>,
    projects: {} as Record<string, unknown>,
}));

vi.mock("../state/ProjectManagerContext", () => ({
    usePM: () => ({ state: pmHarness }),
}));

const todoHarness = vi.hoisted(() => ({
    state: {
        todos: {} as Record<string, unknown>,
        completions: {} as Record<string, unknown>,
        ui: { selected: null as string | null },
        meta: { initializedAt: "2026-12-01T00:00:00.000Z" },
    },
    selected: [] as (string | null)[],
}));

vi.mock("../state/TodoContext", () => ({
    useTodos: () => ({
        state: todoHarness.state,
        setSelectedTodo: (id: string | null) => { todoHarness.selected.push(id); },
    }),
}));

const navigateHarness = vi.hoisted(() => ({ paths: [] as string[] }));

vi.mock("react-router-dom", () => ({
    useNavigate: () => (path: string) => { navigateHarness.paths.push(path); },
}));

const pageHarness = vi.hoisted(() => ({
    views: {} as Record<string, WeekPlanView>,
    calls: [] as string[],
    openTaskCalls: [] as string[],
    app: { state: { settings: { work_minutes: 25 }, tasks: {} as Record<string, unknown> } },
}));

vi.mock("../auth/AuthContext", () => ({
    useAuth: () => ({ session: null }),
}));
vi.mock("../state/AppStateContext", () => ({
    useAppState: () => pageHarness.app,
}));
vi.mock("./weekOverview/useWeekPlan", () => ({
    useWeekPlan: (key: string) => {
        pageHarness.calls.push(key);
        return pageHarness.views[key] ?? view();
    },
}));
vi.mock("./weekOverview/useOpenTaskInProjects", () => ({
    useOpenTaskInProjects: () => (taskId: string) => {
        pageHarness.openTaskCalls.push(taskId);
    },
}));


const MON = "2026-12-07";

function at(day: number, hours: number, minutes = 0): Date {
    return new Date(2026, 11, day, hours, minutes);
}

function block(taskId: string, start: Date, end: Date, overrides: Partial<PlannedBlock> = {}): PlannedBlock {
    return { taskId, start, end, kind: "work", workPeriodIndex: 0, ...overrides };
}

function plan(blocksByDay: Record<string, PlannedBlock[]>, unplaced: WeekPlan["unplaced"] = []): WeekPlan {
    return {
        blocksByDay,
        horizonWeekStartKey: MON,
        cutOff: [],
        unplaced,
        lateTaskIds: [],
    };
}

function view(overrides: Partial<WeekPlanView> = {}): WeekPlanView {
    const fixturePlan = plan({
        [MON]: [
            block("a", at(7, 9), at(7, 9, 25), { late: true }),
            block("a", at(7, 9, 30), at(7, 9, 55), { workPeriodIndex: 1, late: true }),
        ],
        "2026-12-08": [
            block("a", at(8, 9), at(8, 9, 25), { workPeriodIndex: 2 }),
            block("b", at(8, 10), at(8, 10, 10), { late: true }),
        ],
    }, [{ taskId: "x", reason: "blocked" }, { taskId: "y", reason: "waiting" }]);

    return {
        plan: fixturePlan,
        eventsForWeek: [],
        busyIntervals: [],
        calendarStatus: "fresh",
        dayTotals: {},
        refreshedAt: null,
        now: at(7, 8),
        settings: {
            workMinutes: 25,
            shortBreakMinutes: 5,
            longBreakMinutes: 15,
            segmentLength: 4,
            startOfDay: "09:00",
            endOfDay: "17:00",
        },
        scheduleItemBlocks: [],
        scheduleItemMarkers: [],
        activeWork: undefined,
        ...overrides,
    };
}

function card(label: string): HTMLElement {
    const article = screen.getAllByRole("article").find((candidate) => within(candidate).queryByText(label) !== null);
    if (!article) throw new Error(`No card for ${label}`);
    return article;
}

function planFor(
    blocksByDay: Record<string, PlannedBlock[]>,
    options: {
        unplaced?: WeekPlan["unplaced"];
        cutOff?: WeekPlan["cutOff"];
        horizonWeekStartKey?: string;
    } = {},
): WeekPlan {
    return {
        blocksByDay,
        horizonWeekStartKey: options.horizonWeekStartKey ?? MON,
        cutOff: options.cutOff ?? [],
        unplaced: options.unplaced ?? [],
        lateTaskIds: [],
    };
}

function pmTask(id: string, title: string, overrides: Partial<PMTask> = {}): PMTask {
    return {
        id,
        title,
        projectId: null,
        status: "Backlog",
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

function todo(overrides: Partial<Todo> = {}): Todo {
    return {
        id: "todo",
        title: "To-do",
        rule: null,
        dueDate: null,
        estimate: 1,
        currentTaskId: null,
        position: 0,
        isArchived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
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

function weekdayLabel(key: string): string {
    return weekStartDate(key).toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
    });
}

function cutOffLabel(key: string): string {
    const date = weekStartDate(key);
    date.setDate(date.getDate() + 6);
    return date.toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
    });
}

/** Sunday of the current week + 13 weeks, the fixed end of the plan. */
function planningLimitLabel(currentWeekStartKey: string): string {
    const limitWeek = weekStartDate(currentWeekStartKey);
    limitWeek.setDate(limitWeek.getDate() + 13 * 7);
    return cutOffLabel(dateKey(limitWeek));
}

function allDayEvent(id: string, title: string, start: string): GoogleCalendarEvent {
    return { id, title, start, end: start, allDay: true };
}

function refreshedLabel(refreshedAt: string): string {
    const date = new Date(refreshedAt);
    const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
    const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
    return `${weekday} ${time}`;
}

const WeekNavHarness: React.FC<{ initialKey: string; views: Record<string, WeekPlanView> }> = ({ initialKey, views }) => {
    const [key, setKey] = useState(initialKey);
    return (
        <WeekOverviewContent
            view={views[key] ?? views[initialKey]}
            viewedWeekStartKey={key}
            now={at(9, 10)}
            workMinutes={25}
            onViewWeek={setKey}
        />
    );
};

beforeEach(() => {
    pmHarness.tasks = {};
    pmHarness.projects = {};
    todoHarness.state.todos = {};
    todoHarness.state.completions = {};
    todoHarness.selected = [];
    navigateHarness.paths = [];
    pageHarness.views = {};
    pageHarness.calls = [];
    pageHarness.openTaskCalls = [];
    pageHarness.app.state.tasks = {};
});

describe("WeekOverviewContent", () => {
    it("shows Planned, Late and Unplaced from the week plan", () => {
        render(
            <WeekOverviewContent
                view={view()}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        expect(screen.getByRole("heading", { name: "Week overview" })).toBeInTheDocument();
        expect(screen.getByText(/· Work periods$/)).toBeInTheDocument();
        expect(within(card("Planned")).getByText("3.4")).toBeInTheDocument();
        expect(within(card("Planned")).getByText("Work periods placed")).toBeInTheDocument();
        expect(within(card("Late")).getByText("2")).toBeInTheDocument();
        expect(within(card("Late")).getByText("Tasks with a late Work block")).toBeInTheDocument();
        expect(within(card("Unplaced")).getByText("2")).toBeInTheDocument();
        expect(within(card("Unplaced")).getByText("Tasks in the Unplaced tray")).toBeInTheDocument();
    });

    it("has no day article row and no text that says pomodoros", () => {
        render(
            <WeekOverviewContent
                view={view()}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        expect(screen.getAllByRole("article")).toHaveLength(3);
        expect(document.body.textContent).not.toMatch(/pomodoro/i);
    });

    it("shows the progress bar for the current week", () => {
        render(
            <WeekOverviewContent
                view={view()}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        const progress = screen.getByRole("progressbar", { name: "Calendar week progress" });
        expect(progress).toHaveAttribute("aria-valuenow", "43");
        expect(screen.getByText(/Work periods placed this week fall on days through today\.$/)).toBeInTheDocument();
    });

    it("hides the progress bar for a future week", () => {
        render(
            <WeekOverviewContent
                view={view()}
                viewedWeekStartKey="2026-12-14"
                now={at(7, 10)}
                workMinutes={25}
            />,
        );

        expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
        expect(screen.queryByText("Week progress")).not.toBeInTheDocument();
    });
});

describe("Week overview week navigation", () => {
    it("disables ‹ on the current week and keeps › enabled before the horizon", () => {
        render(
            <WeekOverviewContent
                view={view({ plan: planFor({}, { horizonWeekStartKey: "2026-12-21" }) })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        expect(screen.getByRole("button", { name: "Previous week" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Next week" })).toBeEnabled();
        expect(screen.queryByRole("button", { name: "This week" })).not.toBeInTheDocument();
    });

    it("disables › on the horizon week", () => {
        const horizon = "2026-12-14";
        render(
            <WeekOverviewContent
                view={view({ plan: planFor({}, { horizonWeekStartKey: horizon }) })}
                viewedWeekStartKey={horizon}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        expect(screen.getByRole("button", { name: "Next week" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Previous week" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "This week" })).toBeInTheDocument();
    });

    it("moves forward a week and updates the cards", () => {
        const nextKey = "2026-12-14";
        const views: Record<string, WeekPlanView> = {
            [MON]: view({
                plan: planFor(
                    { [MON]: [block("a", at(7, 9), at(7, 9, 25))] },
                    { horizonWeekStartKey: "2026-12-21" },
                ),
            }),
            [nextKey]: view({
                plan: planFor(
                    { [nextKey]: [block("a", at(14, 9), at(14, 9, 50))] },
                    { horizonWeekStartKey: "2026-12-21" },
                ),
            }),
        };
        render(<WeekNavHarness initialKey={MON} views={views} />);

        expect(screen.getByText(`Week of ${weekdayLabel(MON)}`)).toBeInTheDocument();
        expect(within(card("Planned")).getByText("1")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Next week" }));

        expect(screen.getByText(`Week of ${weekdayLabel(nextKey)}`)).toBeInTheDocument();
        expect(within(card("Planned")).getByText("2")).toBeInTheDocument();
        expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    });

    it("shows This week off the current week and returns to it", () => {
        const nextKey = "2026-12-14";
        const views: Record<string, WeekPlanView> = {
            [MON]: view({ plan: planFor({}, { horizonWeekStartKey: "2026-12-21" }) }),
            [nextKey]: view({ plan: planFor({}, { horizonWeekStartKey: "2026-12-21" }) }),
        };
        render(<WeekNavHarness initialKey={nextKey} views={views} />);

        expect(screen.getByRole("button", { name: "This week" })).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "This week" }));

        expect(screen.getByText(`Week of ${weekdayLabel(MON)}`)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Previous week" })).toBeDisabled();
        expect(screen.queryByRole("button", { name: "This week" })).not.toBeInTheDocument();
    });
});

describe("Unplaced tray", () => {
    it("lists Blocked, Waiting and Waiting on prerequisite Tasks and opens one in Projects", () => {
        pmHarness.projects = { p1: project("p1", "#6366f1") };
        pmHarness.tasks = {
            t1: pmTask("t1", "Blocked task", { projectId: "p1", status: "Blocked" }),
            t2: pmTask("t2", "Waiting task", { projectId: "p1" }),
            t3: pmTask("t3", "Prerequisite task", { projectId: "p1" }),
        };
        const onOpenTask = vi.fn();
        render(
            <WeekOverviewContent
                view={view({
                    plan: planFor({}, {
                        unplaced: [
                            { taskId: "t1", reason: "blocked" },
                            { taskId: "t2", reason: "waiting" },
                            { taskId: "t3", reason: "prerequisite" },
                            { taskId: "unknown-task", reason: "blocked" },
                        ],
                    }),
                })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
                onOpenTask={onOpenTask}
            />,
        );

        expect(screen.getByText("Unplaced (4)")).toBeInTheDocument();
        expect(screen.getByText("Blocked task")).toBeInTheDocument();
        expect(screen.getByText("Waiting task")).toBeInTheDocument();
        expect(screen.getByText("Prerequisite task")).toBeInTheDocument();
        expect(screen.getAllByText("Blocked").length).toBeGreaterThan(0);
        expect(screen.getByText("Waiting")).toBeInTheDocument();
        expect(screen.getByText("Waiting on prerequisite")).toBeInTheDocument();
        expect(screen.getByText("unknown-task")).toHaveClass("text-neutral-600");

        fireEvent.click(screen.getByText("Blocked task"));
        expect(onOpenTask).toHaveBeenCalledWith("t1");
    });

    it("is hidden when there is nothing to show", () => {
        render(
            <WeekOverviewContent
                view={view({ plan: planFor({}) })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        expect(screen.queryByText(/^Unplaced \(/)).not.toBeInTheDocument();
        expect(screen.queryByText(/Plan continues beyond/)).not.toBeInTheDocument();
    });

    it("shows only the cut-off note when the horizon cuts the plan short", () => {
        render(
            <WeekOverviewContent
                view={view({
                    plan: planFor({}, {
                        horizonWeekStartKey: "2026-12-14",
                        cutOff: [{ taskId: "t1", remainingWorkPeriods: 3 }],
                    }),
                })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        expect(screen.getByText("Unplaced (0)")).toBeInTheDocument();
        expect(screen.getByText(`Plan continues beyond ${planningLimitLabel(MON)}`)).toBeInTheDocument();
    });

    it("names the fixed limit when nothing could be placed (horizon = current week)", () => {
        render(
            <WeekOverviewContent
                view={view({
                    plan: planFor({}, {
                        horizonWeekStartKey: MON,
                        cutOff: [{ taskId: "t1", remainingWorkPeriods: 3 }],
                    }),
                })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        expect(screen.getByText("Unplaced (0)")).toBeInTheDocument();
        expect(screen.getByText(`Plan continues beyond ${planningLimitLabel(MON)}`)).toBeInTheDocument();
    });
});

describe("Week calendar", () => {
    it("renders seven agenda columns with the day's totals", () => {
        render(
            <WeekOverviewContent
                view={view({
                    plan: planFor({}),
                    dayTotals: { [MON]: { workPeriods: 1, freeMinutes: 120 } },
                })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        const calendar = screen.getByRole("group", { name: "Week calendar" });
        const columns = within(calendar).getAllByRole("region");
        expect(columns).toHaveLength(7);
        expect(within(columns[0]).getByText(/1\.0 WP · 2h free/)).toBeInTheDocument();
    });

    it("renders all-day events in the day's chip row", () => {
        render(
            <WeekOverviewContent
                view={view({
                    plan: planFor({}),
                    eventsForWeek: [allDayEvent("e1", "Holiday", MON)],
                })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        const calendar = screen.getByRole("group", { name: "Week calendar" });
        const columns = within(calendar).getAllByRole("region");
        expect(within(columns[0]).getByText("Holiday")).toBeInTheDocument();
    });

    it("sits directly above the Unplaced tray", () => {
        render(
            <WeekOverviewContent
                view={view({
                    plan: planFor({}, { unplaced: [{ taskId: "t1", reason: "blocked" }] }),
                })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        const calendar = screen.getByRole("group", { name: "Week calendar" });
        const tray = screen.getByText("Unplaced (1)");
        expect(calendar.compareDocumentPosition(tray) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("opens a Work block's Task in Project Manager", () => {
        pmHarness.tasks = { a: pmTask("a", "Task A") };
        render(
            <WeekOverviewContent
                view={view()}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        fireEvent.click(screen.getAllByRole("button", { name: "Task A, 09:00–09:25" })[0]);

        expect(pageHarness.openTaskCalls).toEqual(["a"]);
    });

    it("shows a To-do due on the viewed week's Friday in Friday's chip row", () => {
        todoHarness.state.todos = {
            friday: todo({ id: "friday", title: "Pay rent", dueDate: "2026-12-11" }),
        };
        render(
            <WeekOverviewContent
                view={view({ plan: planFor({}) })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        const calendar = screen.getByRole("group", { name: "Week calendar" });
        const columns = within(calendar).getAllByRole("region");
        expect(within(columns[4]).getByText("Pay rent")).toBeInTheDocument();
        expect(within(columns[0]).queryByText("Pay rent")).not.toBeInTheDocument();
    });

    it("refreshes a mounted day chip when its To-do changes", () => {
        todoHarness.state.todos = {
            friday: todo({ id: "friday", title: "Pay rent", dueDate: "2026-12-11" }),
        };
        const planView = view({ plan: planFor({}) });
        const content = () => (
            <WeekOverviewContent
                view={planView}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />
        );
        const { rerender } = render(content());

        let columns = within(screen.getByRole("group", { name: "Week calendar" })).getAllByRole("region");
        expect(within(columns[4]).getByText("Pay rent")).toBeInTheDocument();

        todoHarness.state.todos = {
            friday: todo({ id: "friday", title: "Pay bill", dueDate: "2026-12-10" }),
        };
        rerender(content());

        columns = within(screen.getByRole("group", { name: "Week calendar" })).getAllByRole("region");
        expect(within(columns[4]).queryByText("Pay rent")).not.toBeInTheDocument();
        expect(within(columns[3]).getByText("Pay bill")).toBeInTheDocument();
    });

    it("shows a Done Task in its completion day's chip row", () => {
        pmHarness.tasks = {
            shipped: pmTask("shipped", "Ship it", {
                status: "Done",
                completedAt: at(7, 14, 5).toISOString(),
            }),
        };
        render(
            <WeekOverviewContent
                view={view({ plan: planFor({}) })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        const calendar = screen.getByRole("group", { name: "Week calendar" });
        const columns = within(calendar).getAllByRole("region");
        expect(within(columns[0]).getByText("Ship it")).toBeInTheDocument();
    });
});
describe("Calendar status notices", () => {
    it("shows nothing when the calendar is fresh", () => {
        render(
            <WeekOverviewContent
                view={view({ calendarStatus: "fresh" })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        expect(screen.queryByText(/Calendar as of/)).not.toBeInTheDocument();
        expect(screen.queryByText(/Calendar events unavailable/)).not.toBeInTheDocument();
        expect(screen.queryByText(/Connect Google Calendar/)).not.toBeInTheDocument();
    });

    it("shows the stale refresh time under the week navigation", () => {
        const refreshedAt = at(8, 10, 32).toISOString();
        render(
            <WeekOverviewContent
                view={view({ calendarStatus: "stale", refreshedAt })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        expect(screen.getByText(`Calendar as of ${refreshedLabel(refreshedAt)}`)).toBeInTheDocument();
    });

    it("shows the missing events banner", () => {
        render(
            <WeekOverviewContent
                view={view({ calendarStatus: "missing" })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        expect(screen.getByText("Calendar events unavailable — plan may overlap meetings")).toBeInTheDocument();
    });

    it("shows the not-connected hint", () => {
        render(
            <WeekOverviewContent
                view={view({ calendarStatus: "not-connected" })}
                viewedWeekStartKey={MON}
                now={at(9, 10)}
                workMinutes={25}
            />,
        );

        expect(
            screen.getByText("Connect Google Calendar in Integrations to plan around meetings"),
        ).toBeInTheDocument();
    });
});

describe("WeekOverviewPage", () => {
    it("starts on the current week", () => {
        const current = weekStartKey(new Date());
        pageHarness.views[current] = view({
            now: new Date(),
            plan: planFor({}, { horizonWeekStartKey: current }),
        });
        render(<WeekOverviewPage />);

        expect(screen.getByText(`Week of ${weekdayLabel(current)}`)).toBeInTheDocument();
        expect(pageHarness.calls[pageHarness.calls.length - 1]).toBe(current);
    });

    it("uses the viewedWeekStartKey prop only as the initial week", () => {
        const initial = dateKey(nextWeekStart(weekStartKey(new Date())));
        pageHarness.views[initial] = view({
            now: new Date(),
            plan: planFor({}, { horizonWeekStartKey: initial }),
        });
        render(<WeekOverviewPage viewedWeekStartKey={initial} />);

        expect(screen.getByText(`Week of ${weekdayLabel(initial)}`)).toBeInTheDocument();
        expect(pageHarness.calls[pageHarness.calls.length - 1]).toBe(initial);
    });

    it("pulls the viewed week back to the horizon when replanning shortens it", () => {
        const horizon = "2026-12-14";
        const beyond = "2026-12-21";
        const shortened = view({ now: at(9, 10), plan: planFor({}, { horizonWeekStartKey: horizon }) });
        pageHarness.views[beyond] = shortened;
        pageHarness.views[horizon] = shortened;
        render(<WeekOverviewPage viewedWeekStartKey={beyond} />);

        expect(screen.getByText(`Week of ${weekdayLabel(horizon)}`)).toBeInTheDocument();
        expect(pageHarness.calls[pageHarness.calls.length - 1]).toBe(horizon);
        expect(screen.getByRole("button", { name: "Next week" })).toBeDisabled();
    });

    it("moves the viewed week forward to the current week after the Monday rollover", () => {
        const nextMonday = "2026-12-14";
        // The clock has rolled over to next Monday while last week was on screen.
        const rolledOver = view({ now: at(14, 0, 1), plan: planFor({}, { horizonWeekStartKey: "2026-12-21" }) });
        pageHarness.views[MON] = rolledOver;
        pageHarness.views[nextMonday] = rolledOver;
        render(<WeekOverviewPage viewedWeekStartKey={MON} />);

        expect(screen.getByText(`Week of ${weekdayLabel(nextMonday)}`)).toBeInTheDocument();
        expect(pageHarness.calls[pageHarness.calls.length - 1]).toBe(nextMonday);
        expect(screen.getByRole("button", { name: "Previous week" })).toBeDisabled();
    });

    it("passes the plan's Busy time to the agenda's Free rows", () => {
        const current = MON;
        pageHarness.views[current] = view({
            now: at(7, 8),
            plan: planFor({}, { horizonWeekStartKey: current }),
            // Busy time with no matching event in the list.
            busyIntervals: [{ start: at(8, 9).toISOString(), end: at(8, 17).toISOString() }],
            dayTotals: {},
        });
        render(<WeekOverviewPage viewedWeekStartKey={current} />);

        const tuesday = screen.getAllByRole("region")[1];
        expect(within(tuesday).queryByText(/^Free/)).not.toBeInTheDocument();
    });
});
