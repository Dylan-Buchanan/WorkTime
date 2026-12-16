import { expect, test, type Page } from "@playwright/test";
import { stagingKey } from "../src/lib/data/staging/LocalStagingStore";
import { backendPMState, backendState, baseState, defaultSettings, openApp, openSecondSurface, syncData, taskFixture } from "./helpers";

const TASK_ID = "00000000-0000-4000-8000-000000000244";
const CREATED_AT = "2026-01-01T00:00:00Z";

/**
 * Seeds one Task shared by both Surfaces, with matching Project Manager
 * metadata so the Estimate can be edited from the Project Manager inspector.
 */
function sharedTaskFixture() {
    const seed = baseState({
        active_task: TASK_ID,
        tasks: { [TASK_ID]: taskFixture(TASK_ID, "Shared task") },
        settings: { ...defaultSettings },
    });
    const pmTask = {
        id: "pm-task-244",
        title: "Shared task",
        appTaskId: TASK_ID,
        projectId: "p1",
        status: "Next",
        priority: "Medium",
        estimatePomos: 4,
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
    };
    return {
        seed,
        pm: {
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
            tasks: { [pmTask.id]: pmTask },
            meta: { initializedAt: CREATED_AT },
        },
    };
}

/**
 * Stages a Task rename directly in this Surface's own localStorage record and
 * publishes it with a storage event, the same shape a second tab of this
 * Surface would observe. The product has no app-Task rename control (the
 * Project Manager title is separate metadata), so this exercises the staging
 * and sync path without adding test-only production code.
 */
async function stageTaskName(page: Page, ownerId: string, taskId: string, name: string): Promise<void> {
    const key = stagingKey(ownerId);
    await page.evaluate(({ key, taskId, name, stamp }) => {
        const raw = localStorage.getItem(key);
        if (!raw) throw new Error(`No staging record at ${key}`);
        const record = JSON.parse(raw);
        const task = record?.state?.tasks?.[taskId];
        if (!task) throw new Error(`Task ${taskId} is not in the staging record`);
        record.state.tasks[taskId] = { ...task, name };
        record.taskUpdatedAt[taskId] = stamp;
        record.revision = (record.revision ?? 0) + 1;
        const serialized = JSON.stringify(record);
        localStorage.setItem(key, serialized);
        window.dispatchEvent(new StorageEvent("storage", { key, newValue: serialized, storageArea: localStorage }));
    }, { key, taskId, name, stamp: new Date().toISOString() });
}

/** One explicit Sync data press, waiting for the button to settle. */
async function syncOnce(page: Page): Promise<void> {
    const button = page.getByRole("button", { name: /^Sync data/ });
    await expect(button).toBeEnabled();
    await button.click();
    try {
        // Very small pushes can settle before Playwright observes the transient
        // disabled state; treat that as a completed sync.
        await expect(button).toBeDisabled({ timeout: 1000 });
    } catch {
        /* The sync settled before the disabled state was observed. */
    }
    await expect(button).toBeEnabled({ timeout: 20_000 });
    await expect(page.getByTestId("sync-status")).toHaveText(/Synced|Ready/);
}

/**
 * Counts the uploads this Surface makes. Each push plan goes through the
 * `apply_staged_sync` RPC, so a growing count proves an extra sync ran.
 */
function countSyncRpc(page: Page): { count: number } {
    const counter = { count: 0 };
    page.on("request", (request) => {
        if (request.method() !== "POST") return;
        if (!request.url().includes("/rpc/apply_staged_sync")) return;
        counter.count += 1;
    });
    return counter;
}

test.describe("two Surfaces editing one Task", () => {
    test("both field edits survive and neither Surface keeps a Pending item", async ({ browser }) => {
        test.setTimeout(180_000);
        const fixture = sharedTaskFixture();
        const app = await openApp(browser, fixture.seed, fixture.pm);
        let second: Awaited<ReturnType<typeof openSecondSurface>> | null = null;
        try {
            second = await openSecondSurface(browser, app);
            const pageA = app.page;
            const pageB = second.page;
            // Every push plan goes through the `apply_staged_sync` RPC, so a
            // growing count proves an extra sync ran.
            const syncRequestsA = countSyncRpc(pageA);
            const syncRequestsB = countSyncRpc(pageB);

            await Promise.all([pageA.goto("/"), pageB.goto("/")]);
            await expect(pageA.getByText("Shared task (0/4)")).toBeVisible();
            await expect(pageB.getByText("Shared task (0/4)")).toBeVisible();
            // Both Surfaces establish the same baseline before either edits.
            await syncData(pageA);
            await syncData(pageB);

            // Surface A renames the Task. The edit is staged locally and never
            // pushed by this step, so B's later Estimate edit is the newer one.
            await stageTaskName(pageA, app.userId, TASK_ID, "Renamed task");
            await expect(pageA.getByText("Renamed task (0/4)")).toBeVisible();
            await expect(pageA.getByTestId("pending-badge")).toHaveCount(1);

            // Surface B changes the same Task's Estimate later, from the
            // Project Manager inspector. The PM bridge propagates it to the
            // Task's target and auto-syncs once.
            await pageB.goto("/projects");
            await pageB.getByText("Shared task", { exact: true }).first().click();
            // The Project Manager page has more than one number input: the
            // inspector's Estimate ("Est" + "p" around the field) and the
            // Projects sidebar's "Project priority". Target the Estimate by
            // its accessible name so the Project priority input is excluded
            // without depending on its position.
            const estimateInput = pageB.getByRole("spinbutton", { name: /^Est\b/ });
            await estimateInput.fill("7");
            await estimateInput.press("Enter");
            await expect.poll(async () => {
                const state = await backendState(app);
                return state.tasks[TASK_ID]?.target_pomodoros;
            }, { timeout: 20_000 }).toBe(7);

            // R-2 order: B syncs, then A syncs, then B syncs again.
            await syncOnce(pageB);
            await syncOnce(pageA);
            await syncOnce(pageB);

            // A adopts the newer Estimate and derives the title from the
            // renamed Task. Auto-sync uploads just that Project Manager Task.
            const aBadge = pageA.getByTestId("pending-badge");
            await expect.poll(async () => {
                const pm = await backendPMState(app);
                return pm?.tasks?.["pm-task-244"]?.title ?? null;
            }, { timeout: 45_000 }).toBe("Renamed task");
            await expect(aBadge).toHaveCount(0, { timeout: 45_000 });

            // B pulls the renamed Task. If it derives the title locally,
            // Auto-sync drains that Pending item too.
            await expect(pageB.getByTestId("pending-badge")).toHaveCount(0, { timeout: 45_000 });

            // The explicit presses still succeed after the automatic drain; the
            // manual path leaves nothing Pending on either Surface.
            await syncOnce(pageA);
            await expect(aBadge).toHaveCount(0);

            await syncOnce(pageB);
            await expect(pageB.getByTestId("pending-badge")).toHaveCount(0);

            // R-3: both Surfaces show the new name and the new Estimate.
            await expect(pageA.getByText("Renamed task (0/7)")).toBeVisible();
            if ((await pageB.getByText("Renamed task (0/7)").count()) === 0) {
                await pageB.getByRole("link", { name: "Timer" }).click();
            }
            await expect(pageB.getByText("Renamed task (0/7)")).toBeVisible();

            for (const page of [pageA, pageB]) {
                await expect(page.getByTestId("pending-badge")).toHaveCount(0);
                await expect(page.getByText(/Sync failed/i)).toHaveCount(0);
                await expect(page.getByText(/couldn't sync/i)).toHaveCount(0);
            }

            // Quiet after the explicit presses: a 35 s window crosses the 30 s
            // after-edit wait, so a stray automatic sync would show up here.
            const syncedA = syncRequestsA.count;
            const syncedB = syncRequestsB.count;
            // The surfaces pushed during this test, so the counter is live and
            // the no-growth assertions below are not vacuous.
            expect(syncedA + syncedB).toBeGreaterThan(0);
            await pageA.waitForTimeout(35_000);
            await expect(aBadge).toHaveCount(0);
            await expect(pageB.getByTestId("pending-badge")).toHaveCount(0);
            expect(syncRequestsA.count).toBe(syncedA);
            expect(syncRequestsB.count).toBe(syncedB);

            // The task row itself carries both edited fields.
            const state = await backendState(app);
            expect(state.tasks[TASK_ID]).toMatchObject({ name: "Renamed task", target_pomodoros: 7 });
        } finally {
            await second?.cleanup();
            await app.cleanup();
        }
    });
});

test("different Project Manager edits converge and a stale Surface keeps a newly created Task", async ({ browser }) => {
    test.setTimeout(120_000);
    const { seed, pm } = sharedTaskFixture();
    const original = pm.tasks["pm-task-244"];
    const secondId = "00000000-0000-4000-8000-000000000245";
    seed.tasks[secondId] = taskFixture(secondId, "Second");
    const board = { ...pm, tasks: { ...pm.tasks, second: { ...original, appTaskId: secondId, id: "second", title: "Second" } } };
    const app = await openApp(browser, seed, board);
    let second: Awaited<ReturnType<typeof openSecondSurface>> | null = null;
    try {
        second = await openSecondSurface(browser, app);
        const a = app.page;
        const b = second.page;
        const key = stagingKey(app.userId);
        for (const page of [a, b]) {
            await page.goto("/projects");
            await syncData(page);
        }
        // Publish the same staging event as stageTaskName, using each
        // Surface's own copy and the Edit time of each changed Task.
        const stage = (page: Page, id: string, description: string, create: boolean) =>
            page.evaluate(({ key, id, description, create }) => {
                const record = JSON.parse(localStorage.getItem(key)!);
                const stamp = new Date().toISOString();
                record.pmTasks[id] = { ...record.pmTasks[id], description, updatedAt: stamp };
                record.pmTaskUpdatedAt[id] = stamp;
                if (create) {
                    // Keep the new Task independent of automatic timer Task linking.
                    record.pmTasks.fresh = { ...record.pmTasks.second, id: "fresh", title: "Fresh",
                        appTaskId: undefined, isArchived: true, createdAt: stamp, updatedAt: stamp };
                    record.pmTaskUpdatedAt.fresh = stamp;
                }
                record.revision++;
                const newValue = JSON.stringify(record);
                localStorage.setItem(key, newValue);
                window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
            }, { key, id, description, create });
        await stage(a, original.id, "A edited", true);
        await syncData(a);
        expect((await backendPMState(app))?.tasks.fresh.title).toBe("Fresh");
        expect(await b.evaluate(key => JSON.parse(localStorage.getItem(key)!).pmTasks.fresh, key)).toBeUndefined();
        await stage(b, "second", "B edited", false);
        await syncData(b);
        await syncData(a);
        const expected = { [original.id]: { description: "A edited" }, second: { description: "B edited" }, fresh: { title: "Fresh" } };
        expect((await backendPMState(app))?.tasks).toMatchObject(expected);
        for (const page of [a, b]) {
            expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).pmTasks, key)).toMatchObject(expected);
            await expect(page.getByTestId("pending-badge")).toHaveCount(0);
        }
    } finally {
        await second?.cleanup();
        await app.cleanup();
    }
});

test.describe("fractional Work period credit", () => {
    test("two explicit syncs finish with no Pending item and the server keeps the fractional credit", async ({ browser }) => {
        test.setTimeout(120_000);
        const seed = baseState({
            active_task: TASK_ID,
            tasks: { [TASK_ID]: taskFixture(TASK_ID, "Credit task") },
            // The smallest Work period keeps the credited fraction visible and
            // quick to produce with End focus.
            settings: { ...defaultSettings, work_minutes: 1 },
        });
        const app = await openApp(browser, seed);
        const page = app.page;
        try {
            await page.clock.install({ time: new Date() });
            await page.goto("/");
            await page.getByRole("button", { name: "Start Focus" }).click();
            await expect(page.getByRole("button", { name: "End focus" })).toBeVisible();
            await page.clock.fastForward(12_000);
            await page.getByRole("button", { name: "End focus" }).click();
            await expect(page.getByRole("dialog", { name: /What were you doing in Credit task\?/ })).toBeVisible();
            await page.keyboard.press("Escape");

            // 12 seconds of a 1-minute Work period is 0.2 Work periods.
            const taskLine = page.getByText(/Credit task \(0\.2\/4\)/);
            await expect(taskLine).toBeVisible();
            const credited = Number((await taskLine.textContent())!.match(/\(([\d.]+)\//)?.[1]);
            expect(credited).toBe(0.2);

            // R-4: exactly two explicit presses, each waiting for the button to
            // re-enable. No retrying helper is used for this assertion.
            const button = page.getByRole("button", { name: /^Sync data/ });
            await syncOnce(page);
            await syncOnce(page);
            expect(await button.isEnabled()).toBe(true);

            await expect(page.getByTestId("pending-badge")).toHaveCount(0);
            await expect(page.getByText(/couldn't sync/i)).toHaveCount(0);
            await expect(page.getByText(/Sync failed/i)).toHaveCount(0);

            const state = await backendState(app);
            const task = state.tasks[TASK_ID];
            expect(task).toBeDefined();
            expect(task.completed_pomodoros).toBeGreaterThan(0);
            expect(task.completed_pomodoros).toBeLessThan(1);
            expect(Number.isInteger(task.completed_pomodoros)).toBe(false);
            // Matches the 0.2p the Surface credited and displayed.
            expect(task.completed_pomodoros).toBeCloseTo(credited, 5);
        } finally {
            await app.cleanup();
        }
    });
});

test("a Behind Surface locks editing while it pulls, unlocks, and counts its superseded change", async ({ browser }) => {
    test.setTimeout(120_000);
    const fixture = sharedTaskFixture();
    const app = await openApp(browser, fixture.seed, fixture.pm);
    let second: Awaited<ReturnType<typeof openSecondSurface>> | null = null;
    try {
        second = await openSecondSurface(browser, app);
        const a = app.page;
        const b = second.page;
        const key = stagingKey(app.userId);
        await Promise.all([a.goto("/"), b.goto("/")]);
        await expect(a.getByText("Shared task (0/4)")).toBeVisible();
        await expect(b.getByText("Shared task (0/4)")).toBeVisible();
        await syncData(a);
        await syncData(b);

        // Surface A goes quiet: its last pull is five days old and it staged a
        // rename an hour ago that it never sent.
        await a.evaluate(({ key, taskId }) => {
            const record = JSON.parse(localStorage.getItem(key)!);
            const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
            record.state.tasks[taskId] = { ...record.state.tasks[taskId], name: "Old rename on A" };
            record.taskUpdatedAt[taskId] = hourAgo;
            record.lastPulledAt = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000 - 60_000).toISOString();
            record.revision++;
            localStorage.setItem(key, JSON.stringify(record));
        }, { key, taskId: TASK_ID });

        // Surface B edits the same Task now and syncs, moving the account's marker.
        await stageTaskName(b, app.userId, TASK_ID, "New name on B");
        await syncOnce(b);
        await expect.poll(async () => (await backendState(app)).tasks[TASK_ID]?.name).toBe("New name on B");

        // Opening A: the marker read says Behind before the full sync. Hold the
        // pull briefly so the lock can be observed.
        let releasePull!: () => void;
        const pullHeld = new Promise<void>((resolve) => { releasePull = resolve; });
        await a.route(/\/rest\/v1\/tasks\?/, async (route) => {
            await pullHeld;
            await route.continue();
        });
        await a.reload();

        const content = a.getByTestId("synced-content");
        await expect(a.getByTestId("sync-lock-spinner")).toHaveText("Updating to the account source of truth…");
        await expect(a.getByTestId("sync-behind")).toHaveText("This Surface is 5 days behind");
        await expect(content).toHaveAttribute("aria-busy", "true");
        await expect(content).toHaveAttribute("aria-disabled", "true");
        await expect(a.getByRole("button", { name: /^Sync data/ })).toHaveCount(0);

        // The pull lands: the lock lifts and the Behind line goes away.
        releasePull();
        await expect(a.getByTestId("sync-lock-spinner")).toHaveCount(0, { timeout: 20_000 });
        await expect(content).not.toHaveAttribute("aria-busy");
        await expect(content).not.toHaveAttribute("aria-disabled");
        await expect(a.getByTestId("sync-behind")).toHaveCount(0);
        await expect(a.getByRole("button", { name: /^Sync data/ })).toBeEnabled();

        // A's older rename lost to B's newer one and is counted, never pushed.
        await expect(a.getByText("New name on B (0/4)")).toBeVisible();
        await expect(a.getByTestId("superseded-notice-text")).toHaveText("1 of your changes were replaced by newer account changes");
        await expect(a.getByRole("button", { name: "Take the account source of truth" })).toBeVisible();
        await expect(a.getByRole("button", { name: "Review" })).toBeVisible();
        await expect(a.getByTestId("pending-badge")).toHaveCount(0);
        await expect(a.getByText(/stale|out of date|conflict/i)).toHaveCount(0);
        expect((await backendState(app)).tasks[TASK_ID]?.name).toBe("New name on B");

        // Dismiss keeps the current state and restores nothing.
        await a.getByTestId("superseded-notice").getByRole("button", { name: "Dismiss" }).click();
        await expect(a.getByTestId("superseded-notice")).toHaveCount(0);
        await expect(a.getByText("New name on B (0/4)")).toBeVisible();
        expect(await a.evaluate((key) => Object.keys(JSON.parse(localStorage.getItem(key)!).supersededChanges), key))
            .toEqual([`task:${TASK_ID}`]);
    } finally {
        await second?.cleanup();
        await app.cleanup();
    }
});

test("starting the same Project Manager Task on two Surfaces leaves one timer Task and one Project Manager Task", async ({ browser }) => {
    test.setTimeout(120_000);
    const seed = baseState({ settings: { ...defaultSettings } });
    const pm = {
        projects: {
            p1: {
                id: "p1", name: "Shared project", color: "#6366F1", isArchived: false,
                sortOrder: 0, createdAt: CREATED_AT, updatedAt: CREATED_AT,
            },
        },
        tasks: {
            "pm-task-294": {
                id: "pm-task-294", title: "Started on both", projectId: "p1",
                status: "Next", priority: "Medium", estimatePomos: 2,
                timeSpentMinutes: 0, workedPomos: 0, tags: [], links: [], checklist: [], relatedTo: [],
                sortOrder: 0, isArchived: false, createdAt: CREATED_AT, updatedAt: CREATED_AT,
            },
        },
        meta: { initializedAt: CREATED_AT },
    };
    const app = await openApp(browser, seed, pm);
    let second: Awaited<ReturnType<typeof openSecondSurface>> | null = null;
    try {
        second = await openSecondSurface(browser, app);
        const a = app.page;
        const b = second.page;
        await Promise.all([a.goto("/projects"), b.goto("/projects")]);

        // Open the same unlinked Project Manager Task on both Surfaces and
        // start it on both before either syncs.
        for (const page of [a, b]) {
            await page.getByText("Started on both", { exact: true }).first().click();
            await page.getByRole("button", { name: "Start", exact: true }).click();
            await expect(page.getByRole("button", { name: "End focus" })).toBeVisible();
        }
        await syncData(a);
        await syncData(b);

        const state = await backendState(app);
        const timerTaskIds = Object.keys(state.tasks);
        expect(timerTaskIds).toHaveLength(1);
        const pmState = await backendPMState(app);
        const pmTasks = Object.values(pmState?.tasks ?? {});
        expect(pmTasks).toHaveLength(1);
        expect(pmTasks[0].id).toBe("pm-task-294");
        expect(pmTasks[0].appTaskId).toBe(timerTaskIds[0]);
    } finally {
        await second?.cleanup();
        await app.cleanup();
    }
});

test("Start resumes the linked Task archived during the initial pull", async ({ browser }) => {
    const { seed, pm } = sharedTaskFixture();
    const completedAt = "2026-01-01T11:00:00Z";
    seed.active_task = null;
    seed.tasks[TASK_ID] = taskFixture(TASK_ID, "Shared task", {
        completed_at: completedAt, archived: false, completed_pomodoros: 4,
    });
    const linked = pm.tasks["pm-task-244"];
    Object.assign(linked, { status: "Done", completedAt, workedPomos: 4, timeSpentMinutes: 4 * seed.settings.work_minutes });
    const app = await openApp(browser, seed, pm);
    try {
        const { page } = app;
        const staged = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!), stagingKey(app.userId));
        await page.goto("/");
        await expect.poll(async () => (await staged())?.state.tasks[TASK_ID]?.archived).toBe(true);
        // Only the timer's archive is a Pending item.
        await expect(page.getByTestId("pending-badge")).toHaveText("1");
        const loaded = await staged();
        expect(loaded.pmTasks[linked.id].appTaskId).toBe(TASK_ID);
        expect(loaded.pmTaskUpdatedAt[linked.id]).toEqual(loaded.lastSynced.pmTaskUpdatedAt[linked.id]);

        await page.goto("/projects");
        await page.getByText(linked.title, { exact: true }).first().click();
        await page.getByRole("button", { name: "Start", exact: true }).click();
        await expect(page.getByRole("button", { name: "End focus" })).toBeVisible();
        const started = await staged();
        expect(started.state.timer.task_id).toBe(TASK_ID);
        expect(Object.keys(started.state.tasks)).toEqual([TASK_ID]);
        expect(started.pmTasks[linked.id].appTaskId).toBe(TASK_ID);
    } finally {
        await app.cleanup();
    }
});

test("Start Focus waits for the initial Task pull on a fresh Surface", async ({ browser }) => {
    const { seed, pm } = sharedTaskFixture();
    const app = await openApp(browser, seed, pm);
    const { page } = app;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    try {
        const tasks = /\/rest\/v1\/tasks\?/;
        await page.route(tasks, async route => {
            await held;
            await route.continue();
        });
        const pulling = page.waitForRequest(tasks);
        await page.goto("/");
        await pulling;
        await page.getByRole("button", { name: "Start Focus" }).click();
        await expect(page.getByText("Create a task first")).toHaveCount(0);
        release();
        await expect(page.getByRole("button", { name: "End focus" })).toBeVisible();
        await expect(page.getByText("Create a task first")).toHaveCount(0);
    } finally {
        release();
        await app.cleanup();
    }
});

test("a behind Surface takes the account source of truth, shows the Task placement, and a second run keeps one changed Task", async ({ browser }) => {
    test.setTimeout(180_000);
    const taskId = "00000000-0000-4000-8000-000000000297";
    const logId = "00000000-0000-4000-8000-000000000297";
    const pmTaskId = "pm-task-297";
    const projectA = "project-297-a";
    const projectB = "project-297-b";
    const createdAt = "2026-01-01T00:00:00Z";
    const project = (id: string, name: string) => ({
        id, name, color: "#6366F1", isArchived: false, sortOrder: 0, createdAt, updatedAt: createdAt,
    });
    const seed = baseState({
        active_task: taskId,
        tasks: { [taskId]: taskFixture(taskId, "Placement task") },
        logs: [{
            id: logId, task_id: taskId, duration_minutes: 25, finished_at: "2026-01-01T00:25:00Z",
            was_break: false, break_skipped: false,
        }],
        settings: { ...defaultSettings },
    });
    const pm = {
        projects: { [projectA]: project(projectA, "Placement Alpha"), [projectB]: project(projectB, "Placement Beta") },
        tasks: {
            [pmTaskId]: {
                id: pmTaskId, title: "Placement task", appTaskId: taskId, projectId: projectA,
                status: "Next", priority: "Medium", estimatePomos: 4, timeSpentMinutes: 0, workedPomos: 0,
                tags: [], links: [], checklist: [], relatedTo: [], sortOrder: 0, isArchived: false,
                createdAt, updatedAt: createdAt,
            },
        },
        meta: { initializedAt: createdAt },
    };
    const app = await openApp(browser, seed, pm);
    let second: Awaited<ReturnType<typeof openSecondSurface>> | null = null;
    try {
        second = await openSecondSurface(browser, app);
        const a = app.page;
        const b = second.page;
        const key = stagingKey(app.userId);
        const stagePmTask = (
            page: Page,
            fields: Record<string, unknown>,
            stamp: string,
            lastPulledAt?: string,
        ) => page.evaluate(({ key, pmTaskId, fields, stamp, lastPulledAt }) => {
            const record = JSON.parse(localStorage.getItem(key)!);
            record.pmTasks[pmTaskId] = { ...record.pmTasks[pmTaskId], ...fields, updatedAt: stamp };
            record.pmTaskUpdatedAt[pmTaskId] = stamp;
            if (lastPulledAt !== undefined) record.lastPulledAt = lastPulledAt;
            record.revision++;
            const newValue = JSON.stringify(record);
            localStorage.setItem(key, newValue);
            window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
        }, { key, pmTaskId, fields, stamp, lastPulledAt });

        await Promise.all([a.goto("/projects"), b.goto("/projects")]);
        await expect(a.getByText("Placement task", { exact: true }).first()).toBeVisible();
        await syncData(a);
        await syncData(b);

        // Uses description rather than title because the metadata bridge
        // re-derives a linked Project Manager Task's title from the Task it is
        // linked to (tracked separately as issue #299).
        // A stages an older local description while it has not pulled for days.
        await stagePmTask(
            a,
            { description: "Old description on A" },
            new Date(Date.now() - 60 * 60 * 1000).toISOString(),
            new Date(Date.now() - 5 * 24 * 60 * 60 * 1000 - 60_000).toISOString(),
        );
        // B makes a newer account change, so A's old edit is superseded.
        await stagePmTask(b, { description: "New description on B" }, new Date().toISOString());
        await syncData(b);
        await expect.poll(async () => (await backendPMState(app))?.tasks[pmTaskId]?.description).toBe("New description on B");

        // A opens behind, pulls B's newer description, and sees the superseded notice.
        await a.reload();
        await expect(a.getByTestId("superseded-notice-text")).toHaveText(
            "1 of your changes were replaced by newer account changes",
            { timeout: 20_000 },
        );
        await expect(a.getByTestId("pending-badge")).toHaveCount(0);

        // B moves the Task to another Project after A's pull: A's last pull is
        // behind again, so Take must pull fresh rather than stop at its baseline.
        await stagePmTask(b, { projectId: projectB }, new Date().toISOString());
        await syncData(b);
        await expect.poll(async () => (await backendPMState(app))?.tasks[pmTaskId]?.projectId).toBe(projectB);

        await a.getByRole("button", { name: "Take the account source of truth" }).click();
        await expect(a.getByTestId("superseded-notice")).toHaveCount(0);
        await expect(a.getByTestId("sync-status")).toHaveText(/Synced|Ready/);
        await expect.poll(async () => a.evaluate(({ key, pmTaskId }) => {
            return JSON.parse(localStorage.getItem(key)!).pmTasks[pmTaskId]?.projectId;
        }, { key, pmTaskId })).toBe(projectB);
        expect(await a.evaluate(({ key, pmTaskId }) => {
            return JSON.parse(localStorage.getItem(key)!).pmTasks[pmTaskId]?.description;
        }, { key, pmTaskId })).toBe("New description on B");
        await expect(a.getByTestId("pending-badge")).toHaveCount(0);
        await expect(a.getByTestId("project-list").getByRole("button", { name: /Placement Beta/ }))
            .toContainText("0/1");
        await expect(a.getByTestId("project-list").getByRole("button", { name: /Placement Alpha/ }))
            .toContainText("0/0");
        expect((await backendPMState(app))?.tasks[pmTaskId]?.projectId).toBe(projectB);

        // Second run: A stages an older edit, B wins, then Review keeps A's Task.
        await stagePmTask(
            a,
            { description: "Kept description on A" },
            new Date(Date.now() - 60 * 60 * 1000).toISOString(),
            new Date(Date.now() - 5 * 24 * 60 * 60 * 1000 - 60_000).toISOString(),
        );
        await stagePmTask(b, { description: "Newer description on B" }, new Date().toISOString());
        await syncData(b);
        await expect.poll(async () => (await backendPMState(app))?.tasks[pmTaskId]?.description).toBe("Newer description on B");

        await a.reload();
        await expect(a.getByTestId("superseded-notice-text")).toHaveText(
            "1 of your changes were replaced by newer account changes",
            { timeout: 20_000 },
        );
        await a.getByTestId("superseded-notice").getByRole("button", { name: "Review" }).click();
        const review = a.getByRole("dialog", { name: "Superseded changes" });
        await expect(review).toBeVisible();
        await expect(review).toContainText("Kept description on A");
        await expect(review).toContainText("Newer description on B");
        await review.getByRole("button", { name: "Keep mine" }).click();
        await expect(a.getByTestId("superseded-notice")).toHaveCount(0);
        await expect(a.getByTestId("pending-badge")).toHaveText("1");

        await syncData(a);
        await expect.poll(async () => (await backendPMState(app))?.tasks[pmTaskId]?.description, { timeout: 20_000 })
            .toBe("Kept description on A");
        expect((await backendPMState(app))?.tasks[pmTaskId]?.projectId).toBe(projectB);
        await expect(a.getByTestId("pending-badge")).toHaveCount(0);

        await syncData(b);
        await expect.poll(async () => b.evaluate(({ key, pmTaskId }) => {
            return JSON.parse(localStorage.getItem(key)!).pmTasks[pmTaskId]?.description;
        }, { key, pmTaskId })).toBe("Kept description on A");
        await expect(b.getByTestId("pending-badge")).toHaveCount(0);
    } finally {
        await second?.cleanup();
        await app.cleanup();
    }
});
