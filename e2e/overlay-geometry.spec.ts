import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { baseState, openApp, type TestApp } from "./helpers";

/**
 * Real-layout guard for fixed overlays mounted inside an ancestor that
 * establishes a containing block (`backdrop-filter`, `transform`, `filter`,
 * `contain`, `will-change`). `SettingsPanel`'s Reset confirmation is portalled
 * to <body> for exactly that reason, because the desktop sidebar carries
 * `backdrop-blur-sm`. jsdom performs no layout, so this cannot live in unit
 * tests; a regression shows up as a sidebar-sized scrim and dialog.
 */

const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const MOBILE_VIEWPORT = { width: 375, height: 700 };

const OVERLAY = '[data-testid="reset-confirm-overlay"]';
const SCRIM = '[data-testid="reset-confirm-scrim"]';

const BACKDROP = '[data-testid="seasonal-backdrop"]';

/** The overlays must behave the same whether or not a Scene is behind the page. */
const SCENE_CASES = [["without a Scene", false], ["with a Scene", true]] as const;

async function openSurface(
    browser: Browser,
    size: { width: number; height: number },
    scene: boolean,
    seed?: Parameters<typeof openApp>[1],
): Promise<TestApp> {
    const app = await openApp(browser, seed, undefined, { viewport: size });
    if (scene) {
        await app.context.addInitScript(() => localStorage.setItem(
            "worktime:seasonal:v1",
            JSON.stringify({ mode: "pick", off: [], picked: "winter" }),
        ));
    }
    return app;
}

async function expectScene(page: Page, scene: boolean) {
    await expect(page.locator(`${BACKDROP} canvas:not([data-testid])`)).toHaveCount(scene ? 1 : 0);
    const motion = scene && new URL(page.url()).pathname === "/";
    await expect(page.locator(`${BACKDROP} canvas[data-testid="scene-motion"]`)).toHaveCount(motion ? 1 : 0);
}

/**
 * The element must be painted above the Scene and the page. The Scene and the
 * Week tooltip ignore the pointer, so hit testing would skip them; this makes
 * both count.
 */
async function expectOnTop(page: Page, locator: Locator, label: string) {
    await expectScene(page, true);
    await page.addStyleTag({ content: `${BACKDROP}, [role="tooltip"] { pointer-events: auto !important; }` });
    const covered = await locator.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return [0.25, 0.5, 0.75].flatMap((x) => [0.25, 0.5, 0.75].map((y) => [box.left + box.width * x, box.top + box.height * y]))
            .filter(([x, y]) => !element.contains(document.elementFromPoint(x, y)));
    });
    expect(covered, `${label} is covered at these points`).toEqual([]);
}

function viewport(page: Page) {
    const size = page.viewportSize();
    expect(size, "the test needs an explicit viewport").not.toBeNull();
    return size!;
}

/** The element must be sized to the viewport, not to any ancestor. */
async function expectCoversViewport(page: Page, locator: Locator, label: string) {
    const size = viewport(page);
    const box = await locator.boundingBox();
    expect(box, `${label} has no layout box`).not.toBeNull();
    const tolerance = 1;
    expect(box!.x, `${label} left edge`).toBeLessThanOrEqual(tolerance);
    expect(box!.y, `${label} top edge`).toBeLessThanOrEqual(tolerance);
    expect(box!.x + box!.width, `${label} right edge`).toBeGreaterThanOrEqual(size.width - tolerance);
    expect(box!.y + box!.height, `${label} bottom edge`).toBeGreaterThanOrEqual(size.height - tolerance);
}

/** The dialog must be centred on the viewport and fully inside it. */
async function expectCentredOnViewport(page: Page, dialog: Locator) {
    const size = viewport(page);
    const box = await dialog.boundingBox();
    expect(box, "the reset dialog has no layout box").not.toBeNull();
    expect(Math.abs(box!.x + box!.width / 2 - size.width / 2), "dialog horizontal centre").toBeLessThanOrEqual(2);
    expect(Math.abs(box!.y + box!.height / 2 - size.height / 2), "dialog vertical centre").toBeLessThanOrEqual(2);
    expect(box!.x, "dialog is clipped on the left").toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, "dialog is clipped on the right").toBeLessThanOrEqual(size.width);
    expect(box!.y, "dialog is clipped at the top").toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height, "dialog is clipped at the bottom").toBeLessThanOrEqual(size.height);
}

async function openResetConfirmation(page: Page) {
    await page.getByRole("button", { name: "Reset All Data" }).click();
    const overlay = page.locator(OVERLAY);
    await expect(overlay).toBeVisible();
    return overlay;
}

for (const [sceneLabel, scene] of SCENE_CASES) {
    test.describe(`Reset confirmation overlay geometry ${sceneLabel}`, () => {
        test("covers the viewport and centres on it from the desktop sidebar", async ({ browser }) => {
            const app = await openSurface(browser, DESKTOP_VIEWPORT, scene);
            const page = app.page;
            try {
                await page.goto("/");
                await expectScene(page, scene);
                // The desktop aside hosts SettingsPanel and carries backdrop-blur-sm.
                const sidebar = page.locator("aside").filter({ hasText: "Reset All Data" });
                await expect(sidebar).toBeVisible();

                const overlay = await openResetConfirmation(page);
                const dialog = page.getByRole("dialog", { name: "Confirm Data Reset" });
                await expect(dialog).toBeVisible();

                await expectCoversViewport(page, overlay, "reset overlay");
                await expectCoversViewport(page, page.locator(SCRIM), "reset scrim");
                await expectCentredOnViewport(page, dialog);

                // The overlay escaped the sidebar in the DOM too, so no styled
                // ancestor can ever clamp it again.
                expect(await sidebar.evaluate((element, selector) => !element.querySelector(selector), OVERLAY)).toBe(true);
                // The dialog must not force a horizontal scrollbar inside the column.
                expect(await sidebar.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);

                // Closing still restores the panel with no lingering overlay.
                await dialog.getByRole("button", { name: "Cancel" }).click();
                await expect(page.locator(OVERLAY)).toHaveCount(0);
                await expect(page.getByRole("button", { name: "Reset All Data" })).toBeVisible();

                // Reopening after a close re-lays-out from scratch.
                await openResetConfirmation(page);
                await expectCentredOnViewport(page, page.getByRole("dialog", { name: "Confirm Data Reset" }));
            } finally {
                await app.cleanup();
            }
        });

        test("covers the viewport and centres on it from the mobile drawer", async ({ browser }) => {
            const app = await openSurface(browser, MOBILE_VIEWPORT, scene);
            const page = app.page;
            try {
                await page.goto("/");
                await expectScene(page, scene);
                await page.getByRole("button", { name: "Tasks & Settings" }).click();
                const drawer = page.locator("#timer-side-panel-drawer");
                await expect(drawer).toBeVisible();

                const overlay = await openResetConfirmation(page);
                const dialog = page.getByRole("dialog", { name: "Confirm Data Reset" });
                await expect(dialog).toBeVisible();

                await expectCoversViewport(page, overlay, "reset overlay");
                await expectCoversViewport(page, page.locator(SCRIM), "reset scrim");
                await expectCentredOnViewport(page, dialog);

                expect(await page.locator(OVERLAY).evaluate((element) => element.closest("#timer-side-panel-drawer") === null)).toBe(true);

                await dialog.getByRole("button", { name: "Cancel" }).click();
                await expect(page.locator(OVERLAY)).toHaveCount(0);
                // The drawer survives the reset dialog dismissal.
                await expect(drawer).toBeVisible();
            } finally {
                await app.cleanup();
            }
        });

        test("re-lays-out on resize and drops the overlay across the desktop breakpoint", async ({ browser }) => {
            const app = await openSurface(browser, DESKTOP_VIEWPORT, scene);
            const page = app.page;
            try {
                await page.goto("/");
                await expectScene(page, scene);
                await openResetConfirmation(page);
                await expectCentredOnViewport(page, page.getByRole("dialog", { name: "Confirm Data Reset" }));

                // Still desktop: the same mount must track the new viewport.
                await page.setViewportSize({ width: 1100, height: 800 });
                await expectCoversViewport(page, page.locator(OVERLAY), "reset overlay after resize");
                await expectCentredOnViewport(page, page.getByRole("dialog", { name: "Confirm Data Reset" }));

                // Crossing to the mobile branch unmounts the desktop SettingsPanel, so
                // no stale overlay may survive in the DOM.
                await page.setViewportSize({ width: 900, height: 800 });
                await expect(page.locator(OVERLAY)).toHaveCount(0);

                // The mobile mount opens fresh at the new viewport.
                await page.getByRole("button", { name: "Tasks & Settings" }).click();
                await openResetConfirmation(page);
                await expectCoversViewport(page, page.locator(OVERLAY), "reset overlay in the drawer");
                await expectCentredOnViewport(page, page.getByRole("dialog", { name: "Confirm Data Reset" }));

                // And the original desktop mount at 1440 must not regress after the trip.
                await page.setViewportSize(DESKTOP_VIEWPORT);
                await expect(page.locator(OVERLAY)).toHaveCount(0);
                await openResetConfirmation(page);
                await expectCentredOnViewport(page, page.getByRole("dialog", { name: "Confirm Data Reset" }));
            } finally {
                await app.cleanup();
            }
        });
    });
}

/**
 * The Goals page scrolls inside <main>, so the Cadence editor (F-006) mounts at
 * the page root. It must cover the viewport, stay inside it, and keep its own
 * body scrollable instead of being clipped by <main> or the period spine.
 */
for (const [sceneLabel, scene] of SCENE_CASES) {
    test.describe(`Cadence editor overlay geometry ${sceneLabel}`, () => {
        for (const [label, size] of [["desktop", DESKTOP_VIEWPORT], ["mobile", MOBILE_VIEWPORT]] as const) {
            test(`covers the viewport from the This period heading on ${label}`, async ({ browser }) => {
                const app = await openSurface(browser, size, scene);
                const page = app.page;
                try {
                    await page.goto("/goals");
                    await expectScene(page, scene);
                    await page.getByRole("button", { name: "Add tracker" }).click();
                    await page.getByLabel("Tracker name").fill("Cadence geometry");
                    await page.getByRole("button", { name: "Create tracker" }).click();
                    const trigger = page.getByRole("button", { name: "This period" });
                    await trigger.scrollIntoViewIfNeeded();
                    await trigger.click();

                    const overlay = page.locator('[data-testid="cadence-editor-overlay"]');
                    const dialog = page.getByRole("dialog", { name: "Change Cadence" });
                    await expect(dialog).toBeVisible();
                    await expectCoversViewport(page, overlay, "cadence editor overlay");
                    await expectCoversViewport(page, page.locator('[data-testid="cadence-editor-scrim"]'), "cadence editor scrim");
                    const box = await dialog.boundingBox();
                    expect(box).not.toBeNull();
                    expect(box!.x).toBeGreaterThanOrEqual(0);
                    expect(box!.y).toBeGreaterThanOrEqual(0);
                    expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
                    expect(box!.y + box!.height).toBeLessThanOrEqual(size.height);
                    // No scrolling ancestor hosts the overlay.
                    expect(await overlay.evaluate((element) => element.closest("main") === null)).toBe(true);
                    await expect(dialog.getByRole("button", { name: "Save Cadence" })).toBeInViewport();

                    await page.keyboard.press("Escape");
                    await expect(overlay).toHaveCount(0);
                    await expect(trigger).toBeFocused();
                } finally {
                    await app.cleanup();
                }
            });
        }
    });
}

test.describe("Overlays above a Scene", () => {
    test("a dialog and the mobile drawers", async ({ browser }) => {
        const app = await openSurface(browser, MOBILE_VIEWPORT, true);
        const page = app.page;
        try {
            await page.goto("/");
            await page.getByRole("button", { name: "Tasks & Settings" }).click();
            const drawer = page.locator("#timer-side-panel-drawer");
            await expectOnTop(page, drawer, "Tasks and settings drawer");

            await openResetConfirmation(page);
            const dialog = page.getByRole("dialog", { name: "Confirm Data Reset" });
            await expectOnTop(page, dialog, "reset dialog");
            await dialog.getByRole("button", { name: "Cancel" }).click();
            await expect(dialog).toHaveCount(0);
            await drawer.getByRole("button", { name: "Close" }).click();
            await expect(drawer).toHaveCount(0);

            await page.goto("/projects");
            await page.getByRole("button", { name: "Projects", exact: true }).click();
            const projects = page.locator("#pm-projects-drawer");
            await expectOnTop(page, projects, "Projects drawer");
            await projects.getByRole("button", { name: "Close" }).click();
            await expect(projects).toHaveCount(0);
        } finally {
            await app.cleanup();
        }
    });

    test("the list of records that did not sync", async ({ browser }) => {
        const app = await openSurface(browser, DESKTOP_VIEWPORT, true, baseState());
        const page = app.page;
        try {
            // The server answers that it could not save the new Task.
            await page.route("**/rest/v1/rpc/apply_staged_sync", async (route) => {
                const id = route.request().postDataJSON()?.p_task_upserts?.[0]?.id;
                if (!id) return route.continue();
                return route.fulfill({
                    headers: { "access-control-allow-origin": "*" },
                    json: { rejected_older: [], failed: [{ entity: "tasks", id, reason: "Test failure" }] },
                });
            });
            await page.goto("/");
            await page.getByPlaceholder("Task name").fill("Unsynced task");
            await page.getByRole("button", { name: "Add", exact: true }).click();
            await page.getByRole("button", { name: /^Sync data/ }).click();

            const details = page.getByTestId("unsynced-details");
            const toggle = page.getByRole("button", { name: "Details", exact: true });
            // A sync that starts by itself closes the list, so open it again.
            await expect(async () => {
                if (!await details.isVisible()) await toggle.click({ timeout: 2000 });
                await expect(details).toBeVisible({ timeout: 500 });
                await expectOnTop(page, details, "unsynced list");
                await details.click({ trial: true, timeout: 500 });
            }).toPass({ timeout: 15_000 });
        } finally {
            await app.cleanup();
        }
    });

    test("a toast", async ({ browser }) => {
        const app = await openSurface(browser, DESKTOP_VIEWPORT, true);
        const page = app.page;
        try {
            await page.goto("/pet");
            await page.getByLabel("Name").fill("Mochi");
            await page.getByLabel("Birth date").fill("2026-03-14");
            await page.getByRole("button", { name: "Save profile" }).click();
            await page.getByRole("button", { name: /Potty$/ }).click();

            const toast = page.getByTestId("toast").filter({ hasText: "Logged potty" });
            await expect(toast).toBeVisible();
            await expectOnTop(page, toast, "toast");
            await toast.getByRole("button", { name: "Dismiss notification" }).click();
            await expect(toast).toHaveCount(0);
        } finally {
            await app.cleanup();
        }
    });

    test("the Week tooltip", async ({ browser }) => {
        const app = await openSurface(browser, DESKTOP_VIEWPORT, true);
        const page = app.page;
        try {
            await page.goto("/todos");
            await page.getByRole("button", { name: "Add to-do" }).first().click();
            await page.locator("#todo-title").fill("Tooltip to-do");
            await page.locator("#todo-schedule").selectOption("one-off");
            await page.locator("#todo-date").click();
            await page.locator('button[aria-current="date"]').click();
            await page.getByRole("button", { name: "Create to-do" }).click();
            await expect(page.getByText("Tooltip to-do")).toBeVisible();

            await page.getByRole("link", { name: "Week" }).click();
            const chip = page.getByRole("button", { name: /^Tooltip to-do, due/ });
            // Scrolling closes the tooltip, so finish that first.
            await chip.scrollIntoViewIfNeeded();
            await chip.focus();
            const tooltip = page.getByRole("tooltip");
            await expect(tooltip).toBeVisible();
            await expectOnTop(page, tooltip, "Week tooltip");

            await chip.click();
            await expect(page).toHaveURL(/\/todos$/);
        } finally {
            await app.cleanup();
        }
    });
});
