import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PlannedBlock, WeekPlan } from "../lib/engine/weekPlan";
import { WeekOverviewContent } from "./WeekOverviewPage";
import type { WeekPlanView } from "./weekOverview/useWeekPlan";

vi.mock("../lib/supabase", () => ({ supabase: {} }));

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
    const heading = screen.getByText(label);
    const article = heading.closest("article");
    if (!article) throw new Error(`No card for ${label}`);
    return article;
}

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
