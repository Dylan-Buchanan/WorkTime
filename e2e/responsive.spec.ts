import { expect, test, type Page } from "@playwright/test";
import { baseState, openApp, taskFixture } from "./helpers";

const MOBILE_VIEWPORT = { width: 375, height: 700 };

async function expectNoHorizontalOverflow(page: Page) {
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, "horizontal page overflow detected").toBeLessThanOrEqual(0);
}

test.describe("Responsive layout", () => {
    test("timer route avoids overflow and opens the tasks/settings drawer", async ({ browser }) => {
        const app = await openApp(browser, undefined, undefined, { viewport: MOBILE_VIEWPORT });
        const page = app.page;
        try {
            await page.goto("/");
            await expect(page.getByRole("button", { name: "Tasks & Settings" })).toBeVisible();
            await expectNoHorizontalOverflow(page);

            await page.getByRole("button", { name: "Tasks & Settings" }).click();
            await expect(page.getByPlaceholder("Task name")).toBeVisible();
            await expect(page.getByRole("button", { name: "Add", exact: true })).toBeVisible();

            await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
            await expect(page.getByPlaceholder("Task name")).toBeHidden();
        } finally {
            await app.cleanup();
        }
    });

    test("timer task details panel overlays instead of pushing the timer", async ({ browser }) => {
        const app = await openApp(browser, undefined, undefined, { viewport: MOBILE_VIEWPORT });
        const page = app.page;
        try {
            await page.goto("/");
            await page.getByRole("button", { name: "Tasks & Settings" }).click();
            await page.getByPlaceholder("Task name").fill("Mobile task");
            await page.getByRole("button", { name: "Add", exact: true }).click();
            await expect(page.getByText("Mobile task (0/4)")).toBeVisible();
            await page.getByText("Mobile task (0/4)").click();
            await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();

            await page.getByRole("button", { name: "Task Details" }).click();
            const details = page.locator("#timer-task-details-panel");
            await expect(details).toBeVisible();
            await expectNoHorizontalOverflow(page);
        } finally {
            await app.cleanup();
        }
    });

    test("projects route avoids overflow and exposes sidebar and inspector drawers", async ({ browser }) => {
        const app = await openApp(browser, undefined, undefined, { viewport: MOBILE_VIEWPORT });
        const page = app.page;
        try {
            await page.goto("/projects");
            await expect(page.getByRole("button", { name: "Projects", exact: true })).toBeVisible();
            await expectNoHorizontalOverflow(page);

            await page.getByRole("button", { name: "Projects", exact: true }).click();
            const dialog = page.getByRole("dialog", { name: "Projects" });
            await expect(dialog).toBeVisible();
            await expect(dialog.getByRole("button", { name: "New Project" }).first()).toBeVisible();

            await dialog.getByRole("button", { name: "New Project" }).first().click();
            await dialog.getByPlaceholder("Project name").fill("Mobile Project");
            await dialog.getByRole("button", { name: "Create Project" }).click();
            await expect(dialog).toBeHidden();

            const quickAdd = page.getByPlaceholder("Quick add: Title @Project ^YYYY-MM-DD #tag !high");
            await quickAdd.fill("Drawer task @Mobile Project 2p");
            await quickAdd.press("Enter");
            await expect(page.getByText("Drawer task", { exact: true }).first()).toBeVisible();

            const inspector = page.getByRole("dialog", { name: "Task details" });
            await expect(inspector).toBeVisible();
            await expectNoHorizontalOverflow(page);
            await inspector.getByRole("button", { name: "Close" }).click();
            await expect(inspector).toBeHidden();

            await page.getByRole("button", { name: "Task details" }).click();
            await expect(inspector).toBeVisible();
        } finally {
            await app.cleanup();
        }
    });

    test("analytics and habits routes avoid overflow on narrow widths", async ({ browser }) => {
        const app = await openApp(browser, undefined, undefined, { viewport: MOBILE_VIEWPORT });
        const page = app.page;
        try {
            await page.goto("/analytics");
            await expect(page.getByText("Overview")).toBeVisible();
            await expectNoHorizontalOverflow(page);

            await page.goto("/habits");
            await expect(page.getByRole("button", { name: "Add habit" }).first()).toBeVisible();
            await expectNoHorizontalOverflow(page);
        } finally {
            await app.cleanup();
        }
    });

    test("top navigation keeps every destination reachable on narrow widths", async ({ browser }) => {
        const app = await openApp(browser, undefined, undefined, { viewport: MOBILE_VIEWPORT });
        const page = app.page;
        try {
            await page.goto("/");
            for (const destination of ["Timer", "Projects", "Analytics", "Habits"]) {
                const link = page.getByRole("link", { name: destination });
                await expect(link).toBeVisible();
                const box = await link.boundingBox();
                expect(box, `${destination} link is off-screen`).not.toBeNull();
                expect(box!.x).toBeGreaterThanOrEqual(0);
                expect(box!.x + box!.width).toBeLessThanOrEqual(MOBILE_VIEWPORT.width + 1);
            }
            await expect(page.getByRole("button", { name: /Sync data/ })).toBeVisible();
        } finally {
            await app.cleanup();
        }
    });

    for (const width of [390, 800, 1440]) {
        test(`a Scene adds no overflow on the timer page at ${width}px`, async ({ browser }) => {
            const taskId = "00000000-0000-4000-8000-000000000313";
            const seed = baseState({ active_task: taskId, tasks: { [taskId]: taskFixture(taskId, "Scene task") } });
            const app = await openApp(browser, seed, undefined, { viewport: { width, height: 900 } });
            const page = app.page;
            try {
                await app.context.addInitScript(() => localStorage.setItem(
                    "worktime:seasonal:v1",
                    JSON.stringify({ mode: "pick", off: [], picked: "winter" }),
                ));
                await page.goto("/");
                const backdrop = page.getByTestId("seasonal-backdrop");
                await expect(backdrop.locator("canvas:not([data-testid])")).toHaveCount(1);
                await expect(backdrop.locator('canvas[data-testid="scene-motion"]')).toHaveCount(1);
                const column = page.locator(".scene-clear-column");
                const main = page.locator("main");
                const details = page.locator("#timer-task-details-panel");

                const expectLayout = async () => {
                    await expectNoHorizontalOverflow(page);
                    expect(await main.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
                    const box = (await backdrop.boundingBox())!;
                    const style = await backdrop.evaluate((element) => {
                        const { opacity, maskImage } = getComputedStyle(element);
                        return { opacity: Number(opacity), masked: maskImage !== "none" };
                    });
                    expect(box.x).toBe(width >= 1024 ? 288 : 0);
                    expect(box.x + box.width).toBe(width);
                    expect(box.y + box.height).toBeCloseTo(900, 0);
                    const cleared = await column.evaluate((element) => getComputedStyle(element).backgroundImage !== "none");
                    if (width < 760) {
                        expect(style).toEqual({ opacity: 0.24, masked: true });
                        expect(box.height).toBeLessThan(900 * 0.17 + 1);
                        expect(cleared).toBe(false);
                    } else {
                        expect(style).toEqual({ opacity: 1, masked: false });
                        expect(cleared).toBe(true);
                    }
                };

                await expectLayout();
                const closed = (await column.boundingBox())!;
                await page.getByRole("button", { name: "Task Details" }).click();
                await expect(details).toHaveAttribute("aria-hidden", "false");
                await expectLayout();
                const open = (await column.boundingBox())!;
                // From 768px the panel takes room beside the column, which moves with it.
                expect(Math.round(closed.width - open.width)).toBe(width >= 768 ? 320 : 0);
            } finally {
                await app.cleanup();
            }
        });
    }

    test("a Scene is faint along the edges away from a full-strength timer page", async ({ browser }) => {
        const app = await openApp(browser, undefined, undefined, { viewport: { width: 1440, height: 900 } });
        const page = app.page;
        try {
            await app.context.addInitScript(() => {
                localStorage.setItem("worktime:seasonal:v1", JSON.stringify({ mode: "pick", off: [], picked: "winter" }));
            });
            const backdrop = page.getByTestId("seasonal-backdrop");
            const expectFaint = async () => {
                await expect(backdrop).toHaveCSS("opacity", "0.24");
                await expect(backdrop).toHaveCSS("mask-image", /linear-gradient/);
            };
            await page.goto("/habits");
            await expectFaint();
            expect((await backdrop.boundingBox())!.x).toBe(0);

            await page.getByRole("link", { name: "Timer" }).click();
            await expect(backdrop).toHaveCSS("opacity", "1");
            await page.getByRole("button", { name: "Appearance" }).click();
            // The radios are visually hidden inside their labels.
            const artwork = page.getByRole("group", { name: "Artwork" });
            await artwork.getByText("Subtle").click();
            await expectFaint();
            await expect(page.locator(".scene-clear-column")).toHaveCount(0);
            await artwork.getByText("Off").click();
            await expect(backdrop).toHaveCount(0);
        } finally {
            await app.cleanup();
        }
    });
});
