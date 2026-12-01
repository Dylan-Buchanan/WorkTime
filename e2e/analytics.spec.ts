import { test, expect } from "@playwright/test";
import { baseState, openApp, taskFixture } from "./helpers";

// Timestamps a few hours in the past so date-range filters always include them.
function hoursAgo(hours: number) {
    return new Date(Date.now() - hours * 3600 * 1000).toISOString();
}

test.describe("Analytics", () => {
    test("renders metrics from seeded focus logs", async ({ browser }) => {
        const seed = baseState({
            tasks: {
                t1: taskFixture("t1", "Deep work"),
            },
            logs: [
                {
                    task_id: "t1",
                    duration_minutes: 25,
                    finished_at: hoursAgo(1),
                    was_break: false,
                    break_skipped: false,
                },
                {
                    task_id: "t1",
                    duration_minutes: 5,
                    finished_at: hoursAgo(1),
                    was_break: true,
                    break_skipped: false,
                },
                {
                    task_id: "t1",
                    duration_minutes: 25,
                    finished_at: hoursAgo(3),
                    was_break: false,
                    break_skipped: false,
                },
            ],
        });

        const app = await openApp(browser, seed);
        const page = app.page;
        try {
        await page.goto("/analytics");

        // Overview cards: two un-windowed work sessions in the selected range, all completed.
        await expect(page.getByRole("button", { name: /^Pomodoros 2 / })).toBeVisible();
        await expect(page.getByRole("button", { name: /^Focused Minutes 50 / })).toBeVisible();
        await expect(page.getByText("100%").first()).toBeVisible();

        // Daily trend and quality panels render.
        await expect(page.getByText("Daily Trend")).toBeVisible();
        await expect(page.getByText("Quality & Planning")).toBeVisible();
        await expect(page.getByText("Break Discipline", { exact: true })).toBeVisible();
        } finally { await app.cleanup(); }
    });
});
