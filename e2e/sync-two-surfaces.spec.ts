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

            // D2 accepted known behavior: the Project Manager document is
            // whole-value, not merged per Task. A adopts B's newer document and
            // re-derives its Project Manager title from its own Task (the
            // rename), which is a local write made while A's own sync is in
            // flight. Since #256 R-5 that write schedules exactly one automatic
            // `followup` sync, which pushes the re-derived document, so A
            // reaches 0 Pending without the explicit sync it used to need. The
            // server's Project Manager document is the observable proof: it
            // carries A's re-derived title. (The follow-up is the observed
            // trigger; the timeout also tolerates the 30 s after-edit trigger
            // if the re-derivation lands just after the sync settles.) A
            // per-task Project Manager merge is a follow-up.
            const aBadge = pageA.getByTestId("pending-badge");
            await expect.poll(async () => {
                const pm = await backendPMState(app);
                return pm?.tasks?.["pm-task-244"]?.title ?? null;
            }, { timeout: 45_000 }).toBe("Renamed task");
            await expect(aBadge).toHaveCount(0, { timeout: 45_000 });

            // The same B/A/B order makes B pull A's renamed Task and A's
            // re-derived whole-value Project Manager document. B's document
            // already carries the renamed title (or B re-derives it from the
            // renamed Task), so the same automatic sync drains it instead of
            // leaving a Pending item behind.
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
