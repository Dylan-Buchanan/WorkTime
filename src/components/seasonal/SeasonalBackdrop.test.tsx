import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCENES, type MotionFrame, type SceneDefinition, type SceneStyle } from "../../lib/seasonalScenes";
import type { MotionSetting } from "../../lib/seasonalScenes/motionLevel";
import { AVAILABLE_SCENES } from "../../lib/seasonalScenes/available";
import { artworkPreference, type Artwork } from "../../lib/seasonalScenes/artworkPreference";
import {
    palettePreference,
    refreshLookDay,
    seasonalPreference,
    setThemePreference,
    type SeasonalThemeId,
} from "../../lib/theme";
import type { ActiveTimer } from "../../state/types";
import { makeActiveTimer } from "../../test/mockTauri";
import { SeasonalBackdrop, useScene } from "./SeasonalBackdrop";

const app = vi.hoisted(() => ({ timer: null as ActiveTimer | null, remaining: 0 }));

vi.mock("../../state/AppStateContext", () => ({
    useAppState: () => ({ state: { timer: app.timer }, remainingMs: () => app.remaining }),
}));

const winter = SCENES.winter;
let size = { width: 800, height: 600 };
let resize: (() => void)[] = [];

/** A drawing context that records every call and property it is given. */
function recordingContext(calls: string[] = []): CanvasRenderingContext2D {
    const gradient = { addColorStop: (...args: unknown[]) => void calls.push(`stop ${args}`) };
    return new Proxy({}, {
        get: (_, name) => (...args: unknown[]) => {
            calls.push(`${String(name)} ${args}`);
            return String(name).endsWith("Gradient") ? gradient : undefined;
        },
        set: (_, name, value) => {
            calls.push(`${String(name)} = ${value}`);
            return true;
        },
    }) as CanvasRenderingContext2D;
}

function pick(picked: SeasonalThemeId | null) {
    seasonalPreference.set({ mode: picked ? "pick" : "off", off: [], picked });
}

function setArtwork(artwork: Artwork, sceneStyle: SceneStyle = "horizon", motion: MotionSetting = "on") {
    artworkPreference.set({ artwork, sceneStyle, motion });
}

function FullProbe() {
    return <output>{useScene().full ? "clear column" : "no column"}</output>;
}

function renderAt(path = "/") {
    return render(
        <MemoryRouter initialEntries={[path]}>
            <SeasonalBackdrop />
            <FullProbe />
        </MemoryRouter>,
    );
}

/** Long enough for the drawings to load, had anything asked for them. */
const settle = () => act(async () => void await import("./SeasonalSceneCanvas"));

beforeEach(() => {
    app.timer = null;
    app.remaining = 0;
    size = { width: 800, height: 600 };
    resize = [];
    vi.stubGlobal("ResizeObserver", class {
        constructor(callback: () => void) { resize.push(callback); }
        observe() {}
        disconnect() {}
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => recordingContext()) as never);
    // jsdom has no layout, so its elements are all 0 by 0.
    Object.defineProperties(HTMLCanvasElement.prototype, {
        clientWidth: { configurable: true, get: () => size.width },
        clientHeight: { configurable: true, get: () => size.height },
    });
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLCanvasElement.prototype, "clientWidth");
    Reflect.deleteProperty(HTMLCanvasElement.prototype, "clientHeight");
    document.documentElement.classList.remove("look-fading");
    refreshLookDay();
});

describe("SeasonalBackdrop", () => {
    it("keeps AVAILABLE_SCENES in step with SCENES", () => {
        expect([...AVAILABLE_SCENES].sort()).toEqual(Object.keys(SCENES).sort());
    });

    it.each<[string, () => void]>([
        ["a Palette", () => palettePreference.set("ocean")],
        ["Artwork Off", () => { pick("winter"); setArtwork("off"); }],
        ["a Season turned off in Automatic", () => {
            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(new Date(2027, 0, 10, 12));
            seasonalPreference.set({ mode: "automatic", off: ["winter"], picked: null });
        }],
    ])("renders nothing for %s", async (_, choose) => {
        choose();
        renderAt();
        await settle();
        expect(screen.queryByTestId("seasonal-backdrop")).toBeNull();
        expect(screen.getByRole("status")).toHaveTextContent("no column");
    });

    it("renders nothing for a Seasonal theme with no drawing", async () => {
        const drawings: Partial<Record<SeasonalThemeId, SceneDefinition>> = SCENES;
        delete drawings.winter;
        try {
            pick("winter");
            renderAt();
            await settle();
            expect(screen.queryByTestId("seasonal-backdrop")).toBeNull();
            expect(screen.getByRole("status")).toHaveTextContent("no column");
        } finally {
            drawings.winter = winter;
        }
    });

    it.each([
        ["/", "full", "full"],
        ["/", "subtle", "faint"],
        ["/projects", "full", "faint"],
        ["/analytics", "subtle", "faint"],
    ] as const)("on %s with Artwork %s is %s", async (path, artwork, strength) => {
        pick("winter");
        setArtwork(artwork);
        renderAt(path);
        const backdrop = await screen.findByTestId("seasonal-backdrop");
        expect(backdrop).toHaveAttribute("data-strength", strength);
        expect(backdrop.classList.contains("lg:ml-72")).toBe(path === "/");
        expect(screen.getByRole("status")).toHaveTextContent(artwork === "full" ? "clear column" : "no column");
    });

    it("is hidden from screen readers and ignores the pointer", async () => {
        pick("winter");
        renderAt();
        const backdrop = await screen.findByTestId("seasonal-backdrop");
        expect(backdrop).toHaveAttribute("aria-hidden", "true");
        expect(backdrop).toHaveClass("pointer-events-none", "-z-10");
        // The still drawing, then the moving pieces over it.
        expect(backdrop.querySelectorAll("canvas")).toHaveLength(2);
        expect(backdrop.lastElementChild).toBe(screen.getByTestId("scene-motion"));
    });

    it("redraws for a new size, Colour mode, and style, and is sharp up to a ratio of 2", async () => {
        const draw = vi.spyOn(winter, "drawScene").mockImplementation(() => {});
        vi.stubGlobal("devicePixelRatio", 3);
        pick("winter");
        renderAt();
        const canvas = (await screen.findByTestId("seasonal-backdrop")).querySelector("canvas")!;
        expect(draw).toHaveBeenLastCalledWith(expect.anything(), "horizon", { width: 800, height: 600, light: false });
        expect([canvas.width, canvas.height]).toEqual([1600, 1200]);

        resize.forEach((callback) => callback());
        expect(draw).toHaveBeenCalledTimes(1);
        size = { width: 500, height: 400 };
        resize.forEach((callback) => callback());
        expect(draw).toHaveBeenLastCalledWith(expect.anything(), "horizon", { width: 500, height: 400, light: false });
        expect([canvas.width, canvas.height]).toEqual([1000, 800]);

        act(() => void setThemePreference("light"));
        expect(draw).toHaveBeenLastCalledWith(expect.anything(), "horizon", { width: 500, height: 400, light: true });

        act(() => setArtwork("full", "atmosphere"));
        expect(draw).toHaveBeenLastCalledWith(expect.anything(), "atmosphere", { width: 500, height: 400, light: true });
        expect(draw).toHaveBeenCalledTimes(4);
    });

    describe("when the Seasonal theme changes", () => {
        const layers = () => Array.from(
            screen.queryByTestId("seasonal-backdrop")?.querySelectorAll("canvas:not([data-testid])") ?? [],
            (canvas) => canvas.className.match(/scene-fade-\w+/)?.[0] ?? "still",
        );

        beforeEach(() => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            vi.setSystemTime(new Date(2027, 1, 7, 12));
            refreshLookDay();
        });

        it("cross-fades for the second a date change fades", async () => {
            seasonalPreference.set({ mode: "automatic", off: [], picked: null });
            renderAt();
            await settle();
            expect(layers()).toEqual(["still"]);

            vi.setSystemTime(new Date(2027, 1, 8, 12));
            act(() => refreshLookDay());
            expect(document.documentElement).toHaveClass("look-fading");
            expect(layers()).toEqual(["scene-fade-out", "scene-fade-in"]);

            act(() => void vi.advanceTimersByTime(999));
            expect(layers()).toHaveLength(2);
            act(() => void vi.advanceTimersByTime(1));
            expect(layers()).toEqual(["still"]);
        });

        it("keeps the clear column until a leaving Scene is gone", async () => {
            seasonalPreference.set({ mode: "automatic", off: ["winter"], picked: null });
            vi.setSystemTime(new Date(2027, 1, 14, 12));
            refreshLookDay();
            renderAt();
            await settle();
            expect(layers()).toEqual(["still"]);

            vi.setSystemTime(new Date(2027, 1, 15, 12));
            act(() => refreshLookDay());
            expect(layers()).toEqual(["scene-fade-out"]);
            expect(screen.getByRole("status")).toHaveTextContent("clear column");

            act(() => void vi.advanceTimersByTime(1000));
            expect(screen.queryByTestId("seasonal-backdrop")).toBeNull();
            expect(screen.getByRole("status")).toHaveTextContent("no column");
        });

        it("swaps at once for a new choice", async () => {
            pick("winter");
            renderAt();
            await settle();
            act(() => pick("valentines"));
            expect(layers()).toEqual(["still"]);
            act(() => pick(null));
            expect(layers()).toEqual([]);
        });
    });
});

describe("motion", () => {
    let frames = new Map<number, (now: number) => void>();
    let nextId = 1;
    let now = 1000;
    let hidden = false;
    let narrow = false;
    let reduced = false;
    let mediaListeners: (() => void)[] = [];
    let drawMotion: ReturnType<typeof spyOnMotion>;

    const spyOnMotion = () => vi.spyOn(winter as Required<SceneDefinition>, "drawMotion").mockImplementation(() => {});
    const drawn = () => drawMotion.mock.calls.map(([, , frame]) => frame);
    const canvas = () => screen.queryByTestId("scene-motion") as HTMLCanvasElement | null;

    /** Runs every frame asked for so far, `ms` later. */
    function tick(ms: number) {
        now += ms;
        const due = [...frames.values()];
        frames.clear();
        due.forEach((callback) => callback(now));
    }
    function run(ms: number, frameMs = 1000 / 60) {
        for (let left = ms; left > 0.001; left -= frameMs) tick(frameMs);
    }
    function setHidden(next: boolean) {
        hidden = next;
        document.dispatchEvent(new Event("visibilitychange"));
    }
    function setReduced(next: boolean) {
        reduced = next;
        act(() => mediaListeners.forEach((listener) => listener()));
    }
    const work = (paused = false) => {
        app.timer = makeActiveTimer({ kind: "Work", paused });
        app.remaining = 60_000;
    };
    const shortBreak = () => {
        app.timer = makeActiveTimer({ kind: "ShortBreak" });
        app.remaining = 60_000;
    };
    const tree = (path = "/") => <MemoryRouter initialEntries={[path]}><SeasonalBackdrop /></MemoryRouter>;
    async function show(path = "/") {
        pick("winter");
        const view = render(tree(path));
        await screen.findByTestId("seasonal-backdrop");
        return view;
    }

    beforeEach(() => {
        frames = new Map();
        now = 1000;
        hidden = narrow = reduced = false;
        mediaListeners = [];
        drawMotion = spyOnMotion();
        vi.stubGlobal("requestAnimationFrame", (callback: (now: number) => void) => {
            frames.set(nextId, callback);
            return nextId++;
        });
        vi.stubGlobal("cancelAnimationFrame", (id: number) => void frames.delete(id));
        vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
        const original = window.matchMedia.bind(window);
        vi.spyOn(window, "matchMedia").mockImplementation((query) => {
            const matches = () => query.includes("reduced-motion") ? reduced : query === "(width < 760px)" && narrow;
            return {
                ...original(query),
                matches: matches(),
                addEventListener: (_: string, listener: unknown) =>
                    void mediaListeners.push(() => (listener as (event: { matches: boolean }) => void)({ matches: matches() })),
            };
        });
        setArtwork("full");
    });

    it.each<[string, string, () => void]>([
        ["with Motion Off", "/", () => setArtwork("full", "horizon", "off")],
        ["for a Work period with Breaks only", "/", () => { work(); setArtwork("full", "horizon", "breaks"); }],
        ["on another page", "/projects", () => {}],
        ["with Artwork Subtle", "/", () => setArtwork("subtle")],
        ["with reduced motion", "/", () => { reduced = true; }],
        ["while hidden", "/", () => { hidden = true; }],
    ])("asks for no frames %s", async (_, path, prepare) => {
        prepare();
        await show(path);
        expect(frames.size).toBe(0);
        expect(drawMotion).not.toHaveBeenCalled();
    });

    it("needs a Scene that defines motion", async () => {
        const { drawMotion: original } = winter;
        delete winter.drawMotion;
        try {
            await show();
            expect(canvas()).toBeNull();
            expect(frames.size).toBe(0);
        } finally {
            winter.drawMotion = original;
        }
    });

    it("draws both styles inside the backdrop, at the size of the still Scene", async () => {
        vi.stubGlobal("devicePixelRatio", 3);
        await show();
        expect(screen.getByTestId("seasonal-backdrop")).toContainElement(canvas());
        expect([canvas()!.width, canvas()!.height]).toEqual([1600, 1200]);
        run(500);
        expect(drawMotion).toHaveBeenLastCalledWith(expect.anything(), "horizon",
            expect.objectContaining({ width: 800, height: 600, light: false }));

        act(() => setArtwork("full", "atmosphere"));
        run(100);
        expect(drawMotion).toHaveBeenLastCalledWith(expect.anything(), "atmosphere", expect.anything());

        size = { width: 500, height: 400 };
        resize.forEach((callback) => callback());
        expect([canvas()!.width, canvas()!.height]).toEqual([1000, 800]);
        expect(drawn().at(-1)).toMatchObject({ width: 500, height: 400 });
    });

    it.each([60, 144, 240])("draws at most 30 times a second on a %i Hz screen", async (rate) => {
        await show();
        run(1000, 1000 / rate);
        drawMotion.mockClear();
        run(4000, 1000 / rate);
        expect(drawMotion.mock.calls.length).toBeGreaterThan(110);
        expect(drawMotion.mock.calls.length).toBeLessThanOrEqual(121);
    });

    it("eases to a new level and scales time by speed", async () => {
        work();
        const view = await show();
        run(5000);
        expect(drawn().at(-1)!.amount).toBeCloseTo(0.19, 3);
        const [before, after] = drawn().slice(-2);
        expect(after.time - before.time).toBeCloseTo((18 / 50) / 30, 3);

        drawMotion.mockClear();
        shortBreak();
        view.rerender(tree());
        run(1000);
        const amounts = drawn().map(({ amount }) => amount);
        expect(amounts).toEqual([...amounts].sort((a, b) => a - b));
        expect(amounts[0]).toBeLessThan(0.26);
        // One step is (target - current) * dt * 3.
        expect(amounts[1] - amounts[0]).toBeCloseTo((0.78 - amounts[0]) / 30 * 3, 3);
        expect(amounts.at(-1)).toBeGreaterThan(0.7);
        run(4000);
        expect(drawn().at(-1)!.amount).toBeCloseTo(0.78, 3);
    });

    it("fades out over about a second when it goes still, then stops until it moves again", async () => {
        work();
        await show();
        run(5000);
        expect(canvas()!.style.opacity).toBe("1");
        const { time } = drawn().at(-1)!;

        act(() => setArtwork("full", "horizon", "off"));
        run(500);
        const halfway = Number(canvas()!.style.opacity);
        expect(halfway).toBeGreaterThan(0.1);
        expect(halfway).toBeLessThan(0.5);
        run(700);
        expect(canvas()!.style.opacity).toBe("0");
        expect(frames.size).toBe(0);

        drawMotion.mockClear();
        act(() => setArtwork("full"));
        expect(frames.size).toBe(1);
        run(200);
        expect(drawn()[0].time).toBeGreaterThanOrEqual(time);
        expect(drawn()[0].time).toBeLessThan(time + 0.5);
    });

    it("stops while hidden and continues with no jump", async () => {
        await show();
        run(3000);
        const before = drawn().at(-1)!;
        setHidden(true);
        expect(frames.size).toBe(0);

        drawMotion.mockClear();
        now += 60_000;
        setHidden(false);
        expect(frames.size).toBe(1);
        tick(16);
        expect(drawn()[0].time).toBe(before.time);
        // Even one very late frame moves by no more than 0.05 seconds.
        tick(60_000);
        expect(drawn()[1].time - before.time).toBeGreaterThan(0);
        expect(drawn()[1].time - before.time).toBeLessThanOrEqual(0.05 * 48 / 50 + 1e-9);
        expect(drawn()).toHaveLength(2);
    });

    it("follows a change to reduced motion without a reload", async () => {
        await show();
        run(1000);
        setReduced(true);
        expect(canvas()).toBeNull();
        expect(frames.size).toBe(0);
        setReduced(false);
        expect(canvas()).not.toBeNull();
        expect(frames.size).toBe(1);
    });

    it("uses 28% of the amount in a narrow window", async () => {
        narrow = true;
        shortBreak();
        await show();
        run(5000);
        expect(drawn().at(-1)!.amount).toBeCloseTo(0.78 * 0.28, 3);
    });

    it("does not render React to draw a frame", async () => {
        const commits = vi.fn();
        pick("winter");
        render(<Profiler id="backdrop" onRender={commits}>{tree()}</Profiler>);
        await screen.findByTestId("seasonal-backdrop");
        commits.mockClear();
        run(2000);
        expect(drawMotion.mock.calls.length).toBeGreaterThan(50);
        expect(commits).not.toHaveBeenCalled();
    });
});

describe("loading the drawings", () => {
    it("does not load them for a Seasonal theme with no drawing", async () => {
        vi.resetModules();
        const loaded = vi.fn();
        vi.doMock("./SeasonalSceneCanvas", async (importOriginal) => {
            loaded();
            return await importOriginal<typeof import("./SeasonalSceneCanvas")>();
        });
        try {
            const fresh = await import("./SeasonalBackdrop");
            const theme = await import("../../lib/theme");
            // Every Seasonal theme has a drawing, so take one off this fresh copy of the list.
            const available = await import("../../lib/seasonalScenes/available");
            expect(available.AVAILABLE_SCENES.delete("valentines")).toBe(true);
            const view = render(<MemoryRouter><fresh.SeasonalBackdrop /></MemoryRouter>);
            act(() => theme.seasonalPreference.set({ mode: "pick", off: [], picked: "valentines" }));
            await act(async () => void await new Promise((resolve) => setTimeout(resolve, 0)));
            expect(loaded).not.toHaveBeenCalled();
            expect(view.queryByTestId("seasonal-backdrop")).toBeNull();

            act(() => theme.seasonalPreference.set({ mode: "pick", off: [], picked: "winter" }));
            await waitFor(() => expect(view.queryByTestId("seasonal-backdrop")).not.toBeNull());
            expect(loaded).toHaveBeenCalledOnce();
            view.unmount();
        } finally {
            vi.doUnmock("./SeasonalSceneCanvas");
            vi.resetModules();
        }
    });

    it("waits until a Seasonal theme needs them", async () => {
        vi.resetModules();
        const loaded = vi.fn();
        vi.doMock("./SeasonalSceneCanvas", async (importOriginal) => {
            loaded();
            return await importOriginal<typeof import("./SeasonalSceneCanvas")>();
        });
        try {
            // Fresh copies of the modules, so nothing is loaded yet.
            const fresh = await import("./SeasonalBackdrop");
            const theme = await import("../../lib/theme");
            const view = render(<MemoryRouter><fresh.SeasonalBackdrop /></MemoryRouter>);
            await act(async () => void await Promise.resolve());
            expect(loaded).not.toHaveBeenCalled();

            act(() => theme.seasonalPreference.set({ mode: "pick", off: [], picked: "winter" }));
            await waitFor(() => expect(view.queryByTestId("seasonal-backdrop")).not.toBeNull());
            expect(loaded).toHaveBeenCalledOnce();
            view.unmount();
        } finally {
            vi.doUnmock("./SeasonalSceneCanvas");
            vi.resetModules();
        }
    });
});

describe("the Winter Scene", () => {
    const drawing = (style: SceneStyle, light: boolean, width = 1152, height = 860) => {
        const calls: string[] = [];
        winter.drawScene(recordingContext(calls), style, { width, height, light });
        return calls;
    };

    it("comes out the same every time and differs by style and Colour mode", () => {
        const random = vi.spyOn(Math, "random");
        const all = (["horizon", "atmosphere"] as const).flatMap((style) =>
            [true, false].map((light) => {
                const calls = drawing(style, light);
                expect(calls.length).toBeGreaterThan(10);
                expect(drawing(style, light)).toEqual(calls);
                return calls.join("\n");
            }));
        expect(new Set(all).size).toBe(4);
        expect(random).not.toHaveBeenCalled();
    });

    it.each([[390, 119], [759, 130], [1100, 700], [3440, 1300]])("has only real numbers at %i by %i", (width, height) => {
        for (const style of ["horizon", "atmosphere"] as const) {
            expect(drawing(style, false, width, height).filter((call) => /NaN|Infinity/.test(call))).toEqual([]);
        }
    });
});

describe("Winter's snow", () => {
    const flakes = (style: SceneStyle, frame: Partial<MotionFrame> = {}) => {
        const calls: string[] = [];
        winter.drawMotion!(recordingContext(calls), style, { width: 1152, height: 860, light: false, time: 0, amount: 1, ...frame });
        expect(calls.filter((call) => /NaN|Infinity|undefined/.test(call))).toEqual([]);
        const inks = calls.filter((call) => call.startsWith("fillStyle"));
        return calls.filter((call) => call.startsWith("ellipse")).map((call, i) => {
            const [x, y, radius] = call.replace("ellipse ", "").split(",").map(Number);
            return { x, y, radius, alpha: parseInt(inks[i].slice(-2), 16) / 255 };
        });
    };

    it.each(["horizon", "atmosphere"] as const)("is 160 flakes of 1 to 3.8 px at full amount in %s", (style) => {
        for (const light of [true, false]) {
            const all = flakes(style, { light });
            expect(all).toHaveLength(160);
            expect(Math.min(...all.map(({ radius }) => radius))).toBeGreaterThanOrEqual(1);
            expect(Math.max(...all.map(({ radius }) => radius))).toBeLessThanOrEqual(3.8);
            expect(flakes(style, { light })).toEqual(all);
        }
    });

    it("falls while drifting sideways, and wraps outside the frame", () => {
        const before = flakes("horizon", { time: 10 });
        const after = flakes("horizon", { time: 10.1 });
        const wrapped = after.filter(({ y }, i) => y < before[i].y);
        expect(wrapped.length).toBeLessThan(5);
        for (const { y, radius } of wrapped) expect(y + radius).toBeLessThan(0);
        expect(after.every(({ x }, i) => x !== before[i].x && Math.abs(x - before[i].x) < 2)).toBe(true);
        expect(new Set(after.map(({ x }, i) => Math.sign(x - before[i].x)))).toEqual(new Set([1, -1]));
    });

    it("shows fewer flakes for a smaller amount and fades the last one", () => {
        expect(flakes("horizon", { amount: 0 })).toEqual([]);
        const few = flakes("horizon", { amount: 10.25 / 160, time: 3600 });
        expect(few).toHaveLength(11);
        expect(few[10].alpha).toBeCloseTo(few[0].alpha / 4, 1);
    });
});
