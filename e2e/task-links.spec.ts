import { expect, test } from "@playwright/test";
import { backendPMState, backendState, baseState, defaultSettings, openApp, openSecondSurface, syncData } from "./helpers";

const CREATED_AT = "2026-01-01T00:00:00Z";

test("starting one Project Manager Task on two Surfaces leaves one timer Task", async ({ browser }) => {
    test.setTimeout(120_000);
    const seed = baseState({ settings: { ...defaultSettings } });
    const pm = {
        projects: {
            p1: {
                id: "p1",
                name: "Shared project",
                color: "#6366F1",
                isArchived: false,
                sortOrder: 0,
                createdAt: CREATED_AT,
                updatedAt: CREATED_AT,
            },
        },
        tasks: {
            "pm-task-links": {
                id: "pm-task-links",
                title: "Shared start task",
                projectId: "p1",
                status: "Next",
                priority: "Medium",
                estimatePomos: 2,
                timeSpentMinutes: 0,
                workedPomos: 0,
                tags: [],
                links: [],
                checklist: [],
                relatedTo: [],
                sortOrder: 0,
                isArchived: false,
                createdAt: CREATED_AT,
                updatedAt: CREATED_AT,
            },
        },
        meta: { initializedAt: CREATED_AT },
    };
    const app = await openApp(browser, seed, pm);
    let second: Awaited<ReturnType<typeof openSecondSurface>> | null = null;
    try {
        second = await openSecondSurface(browser, app);
        const pageA = app.page;
        const pageB = second.page;
        await Promise.all([pageA.goto("/projects"), pageB.goto("/projects")]);
        await syncData(pageA);
        await syncData(pageB);

        // Surface A starts the unlinked Project Manager Task, creating its one timer Task.
        await pageA.getByText("Shared start task", { exact: true }).first().click();
        await pageA.getByRole("button", { name: "Start", exact: true }).click();
        await expect(pageA.getByRole("button", { name: "End focus" })).toBeVisible();
        await syncData(pageA);
        const afterA = await backendState(app);
        const timerTaskIds = Object.keys(afterA.tasks);
        expect(timerTaskIds).toHaveLength(1);
        const timerTaskId = timerTaskIds[0];

        // Surface B pulls the link before starting the same Project Manager Task.
        await syncData(pageB);
        await pageB.reload();
        await pageB.getByText("Shared start task", { exact: true }).first().click();
        await pageB.getByRole("button", { name: "Start", exact: true }).click();
        await expect(pageB.getByRole("button", { name: "End focus" })).toBeVisible();
        await syncData(pageB);
        await syncData(pageA);

        const state = await backendState(app);
        expect(Object.keys(state.tasks)).toEqual([timerTaskId]);
        const pmState = await backendPMState(app);
        const pmTasks = Object.values(pmState?.tasks ?? {});
        expect(pmTasks).toHaveLength(1);
        expect(pmTasks[0].id).toBe("pm-task-links");
        expect(pmTasks[0].appTaskId).toBe(timerTaskId);
    } finally {
        await second?.cleanup();
        await app.cleanup();
    }
});
