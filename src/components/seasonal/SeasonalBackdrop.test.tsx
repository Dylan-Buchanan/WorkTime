import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCENES, type SceneDefinition, type SceneStyle } from "../../lib/seasonalScenes";
import { AVAILABLE_SCENES } from "../../lib/seasonalScenes/available";
import { artworkPreference, type Artwork } from "../../lib/seasonalScenes/artworkPreference";
import {
    palettePreference,
    refreshLookDay,
    seasonalPreference,
    setThemePreference,
    type SeasonalThemeId,
} from "../../lib/theme";
import { SeasonalBackdrop, useScene } from "./SeasonalBackdrop";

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

function setArtwork(artwork: Artwork, sceneStyle: SceneStyle = "horizon") {
    artworkPreference.set({ artwork, sceneStyle });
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
        expect(backdrop.querySelectorAll("canvas")).toHaveLength(1);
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
            screen.queryByTestId("seasonal-backdrop")?.querySelectorAll("canvas") ?? [],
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
