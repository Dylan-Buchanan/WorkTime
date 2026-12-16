import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { backendPMState, backendState, openApp, openSecondSurface, syncData, taskFixture } from "./helpers";

test("keeping a Task archives its duplicate on both Surfaces and preserves their shared work", async ({ browser }) => {
    test.setTimeout(120_000);
    const timer = randomUUID();
    const keeper = randomUUID();
    const retired = randomUUID();
    const projectId = randomUUID();
    const createdAt = "2026-01-01T00:00:00Z";
    const logs = ["2026-01-01T01:00:00Z", "2026-01-01T02:00:00Z"].map(finished_at => ({
        id: randomUUID(), task_id: timer, duration_minutes: 25, finished_at, was_break: false, break_skipped: false,
    }));
    const task = {
        projectId, appTaskId: timer, status: "Next", priority: "Medium", estimatePomos: 4,
        workedPomos: 2, timeSpentMinutes: 50, lastWorkedAt: logs[1].finished_at, tags: [], links: [], checklist: [],
        relatedTo: [], waiting: null, isArchived: false, createdAt, updatedAt: createdAt,
    };
    const app = await openApp(browser, {
        tasks: { [timer]: taskFixture(timer, "Draft plan", { completed_pomodoros: 2 }) }, logs,
    }, {
        projects: { [projectId]: { id: projectId, name: "Launch", color: "#6366F1",
            sortOrder: 0, isArchived: false, createdAt, updatedAt: createdAt } },
        tasks: {
            [keeper]: { ...task, id: keeper, title: "Draft plan", sortOrder: 0 },
            [retired]: { ...task, id: retired, title: "Plan copy", sortOrder: 1 },
        },
        meta: { initializedAt: createdAt },
    });
    let second: Awaited<ReturnType<typeof openSecondSurface>> | null = null;
    try {
        second = await openSecondSurface(browser, app);
        const a = app.page;
        const b = second.page;
        const readLogs = async () => (await app.client.from("pomodoro_logs").select("*").order("id").throwOnError()).data;
        const before = await readLogs();
        expect(before.map(row => row.id).sort()).toEqual(logs.map(row => row.id).sort());
        for (const page of [a, b]) {
            await page.goto("/projects");
            await expect(page.getByRole("button", { name: "Possible duplicates (1)" })).toBeVisible();
            await expect(page.getByText("Plan copy", { exact: true })).toBeVisible();
        }
        await a.getByRole("button", { name: "Possible duplicates (1)" }).click();
        const dialog = a.getByRole("dialog", { name: "Possible duplicates" });
        await dialog.getByRole("radio", { name: /Draft plan/ }).check();
        await dialog.getByRole("button", { name: "Keep", exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await syncData(a);
        await syncData(b);
        for (const page of [a, b]) {
            await expect(page.getByText("Draft plan", { exact: true })).toHaveCount(1);
            await expect(page.getByText("Plan copy", { exact: true })).toHaveCount(0);
            await expect(page.getByRole("button", { name: /Possible duplicates/ })).toHaveCount(0);
        }
        const board = await backendPMState(app);
        expect(board?.tasks[retired]).toMatchObject({ isArchived: true, appTaskId: timer });
        expect(board?.tasks[keeper]).toMatchObject({ isArchived: false, appTaskId: timer, workedPomos: 2, timeSpentMinutes: 50 });
        const state = await backendState(app);
        expect(Object.keys(state.tasks)).toEqual([timer]);
        expect(state.tasks[timer]).toMatchObject({ archived: false, completed_pomodoros: 2 });
        expect(await readLogs()).toEqual(before);
    } finally {
        await second?.cleanup();
        await app.cleanup();
    }
});

test("keeping one of two legacy unlinked Tasks mints no new Task for same-named timer Tasks", async ({ browser }) => {
    test.setTimeout(120_000);
    const [t1, t2] = [randomUUID(), randomUUID()];
    const keeper = randomUUID();
    const retired = randomUUID();
    const projectId = randomUUID();
    const createdAt = "2026-01-01T08:00:00Z";
    const task = {
        projectId, status: "Next", priority: "Medium", workedPomos: 0, timeSpentMinutes: 0, tags: [], links: [],
        checklist: [], relatedTo: [], waiting: null, isArchived: false, createdAt, updatedAt: createdAt,
    };
    const app = await openApp(browser, {
        tasks: {
            [t1]: taskFixture(t1, "Legacy work", { created_at: "2026-01-01T09:00:00Z" }),
            [t2]: taskFixture(t2, "Legacy work", { created_at: "2026-01-01T11:00:00Z" }),
        },
    }, {
        projects: { [projectId]: { id: projectId, name: "Launch", color: "#6366F1",
            sortOrder: 0, isArchived: false, createdAt, updatedAt: createdAt } },
        tasks: {
            [keeper]: { ...task, id: keeper, title: "Legacy work", sortOrder: 0 },
            [retired]: { ...task, id: retired, title: "legacy  work", sortOrder: 1 },
        },
        meta: { initializedAt: createdAt },
    });
    try {
        const page = app.page;
        await page.goto("/projects");
        await page.getByRole("button", { name: "Possible duplicates (1)" }).click();
        const dialog = page.getByRole("dialog", { name: "Possible duplicates" });
        await dialog.getByRole("radio", { name: /Legacy work/ }).check();
        await dialog.getByRole("button", { name: "Keep", exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await syncData(page);
        await expect(page.getByRole("button", { name: /Possible duplicates/ })).toHaveCount(0);
        const board = await backendPMState(app);
        expect(Object.keys(board?.tasks ?? {}).sort()).toEqual([keeper, retired].sort());
        expect(board?.tasks[keeper]).toMatchObject({ isArchived: false });
        expect(board?.tasks[retired]).toMatchObject({ isArchived: true });
        const state = await backendState(app);
        expect(Object.keys(state.tasks).sort()).toEqual([t1, t2].sort());
        expect(state.tasks[t1]).toMatchObject({ archived: false });
        expect(state.tasks[t2]).toMatchObject({ archived: false });
    } finally {
        await app.cleanup();
    }
});
