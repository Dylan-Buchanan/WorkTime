import { beforeEach, describe, expect, it, vi } from "vitest";
import { SEASONAL_THEME_IDS } from "../theme/seasonal";
import { SCENES, type SceneDefinition, type SceneFrame, type SceneStyle } from ".";
import { christmasGlows, christmasLightStrings, christmasWindows } from "./christmas";
import type { WaterShape } from "./draw";
import { springSoftWater, springStream } from "./spring";
import { summerSea, summerSoftWater } from "./summer";
import { drawWheatStalk, thanksgivingWheat } from "./thanksgiving";

const SIZES = [[700, 400], [1440, 900], [2560, 1440]] as const;
/** The strip along the bottom of a narrow window. */
const STRIP = [390, 120] as const;

type Call = [name: string, ...args: unknown[]];
let calls: Call[] = [];

/** A drawing context that records every call and property it is given. */
function recordingContext(): CanvasRenderingContext2D {
    const gradient = { addColorStop: (...args: unknown[]) => void calls.push(["addColorStop", ...args]) };
    return new Proxy({}, {
        get: (_, name) => (...args: unknown[]) => {
            calls.push([String(name), ...args]);
            return String(name).endsWith("Gradient") ? gradient : undefined;
        },
        set: (_, name, value) => {
            calls.push([String(name), value]);
            return true;
        },
    }) as CanvasRenderingContext2D;
}

function record(scene: SceneDefinition, style: SceneStyle, frame: SceneFrame): Call[] {
    calls = [];
    scene.drawScene(recordingContext(), style, frame);
    return calls;
}

/** What a real canvas would reject or silently skip. */
function isBroken([name, ...args]: Call): boolean {
    return args.some((arg) => (typeof arg === "number" && !Number.isFinite(arg)) || arg === undefined
        || (typeof arg === "string" && !/^#([0-9a-f]{6}|[0-9a-f]{8})$/.test(arg)))
        || (name === "ellipse" && (Number(args[2]) < 0 || Number(args[3]) < 0));
}

beforeEach(() => {
    // Soft bands draw on a layer of their own first.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => recordingContext()) as never);
});

const scenes = Object.entries(SCENES);
const styles: SceneStyle[] = ["horizon", "atmosphere"];
const cases = scenes.flatMap(([id, scene]) => styles.flatMap((style) => [true, false].flatMap((light) =>
    [...SIZES, STRIP].map(([width, height]) => ({ id, scene, style, light, width, height, mode: light ? "light" : "dark" })))));

describe("SCENES", () => {
    it("has all eight Seasonal themes", () => {
        expect(Object.keys(SCENES).sort()).toEqual([...SEASONAL_THEME_IDS].sort());
        expect(scenes).toHaveLength(8);
    });

    it.each(cases)("draws $id $style in $mode at $width by $height, the same every time", ({ scene, style, light, width, height }) => {
        const first = record(scene, style, { width, height, light });
        expect(first.length).toBeGreaterThan(0);
        expect(first.filter(isBroken)).toEqual([]);
        // Plain equality, because a deep comparison of so many calls is slow.
        expect(JSON.stringify(record(scene, style, { width, height, light })) === JSON.stringify(first)).toBe(true);
    });

    it.each(styles)("draws every Scene differently in %s, and light differently from dark", (style) => {
        const drawings = scenes.flatMap(([, scene]) => [true, false].map((light) =>
            JSON.stringify(record(scene, style, { width: 700, height: 400, light }))));
        expect(new Set(drawings).size).toBe(drawings.length);
    });
});

describe("water", () => {
    const shapes: [string, (frame: SceneFrame) => WaterShape][] = [
        ["the Spring stream", springStream],
        ["the Spring soft water", springSoftWater],
        ["the Summer sea", summerSea],
        ["the Summer soft water", summerSoftWater],
    ];

    it.each(shapes)("%s crosses the whole frame in one shape that scales with it", (_, shapeOf) => {
        for (const [width, height] of [...SIZES, STRIP]) {
            const shape = shapeOf({ width, height, light: true });
            const small = shapeOf({ width: 1, height: 1, light: true });
            for (let i = 0; i <= 100; i++) {
                const top = shape.top((width * i) / 100);
                const bottom = shape.bottom((width * i) / 100);
                expect(top).toBeGreaterThan(height / 2);
                expect(bottom).toBeGreaterThan(top);
                expect(bottom).toBeLessThanOrEqual(height);
                expect(top / height).toBeCloseTo(small.top(i / 100));
                expect(bottom / height).toBeCloseTo(small.bottom(i / 100));
            }
        }
    });

    it.each([
        ["spring", springStream],
        ["summer", summerSea],
    ] as const)("the %s Horizon draws both edges of its water shape", (id, shapeOf) => {
        const frame = { width: 1440, height: 900, light: true };
        const shape = shapeOf(frame);
        const points = new Set(record(SCENES[id], "horizon", frame)
            .filter(([name]) => name === "lineTo").map(([, x, y]) => `${x} ${y}`));
        for (let i = 0; i <= 160; i += 10) {
            const x = (frame.width * i) / 160;
            expect(points).toContain(`${x} ${shape.top(x)}`);
            expect(points).toContain(`${x} ${shape.bottom(x)}`);
        }
    });
});

describe("details that motion follows", () => {
    const frames = [...SIZES, STRIP].flatMap(([width, height]) => [true, false].map((light) => ({ width, height, light })));
    /** The first two numbers of every call to `name`, as text. */
    const placesOf = (drawn: Call[], name: string) =>
        new Set(drawn.filter(([called]) => called === name).map(([, x, y]) => `${x} ${y}`));

    it.each(frames)("the Thanksgiving Horizon draws every stalk of wheat at $width by $height, light $light", (frame) => {
        const stalks = thanksgivingWheat(frame);
        expect(stalks).toEqual(thanksgivingWheat({ ...frame, light: !frame.light }));
        // Wheat from side to side, with no gap.
        const across = stalks.filter(({ row }) => row === 3).map(({ x }) => x);
        const gaps = [...across, frame.width].map((x, i) => x - (across[i - 1] ?? 0));
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0);
        expect(Math.max(...gaps)).toBeLessThan(frame.width / 20);

        const drawn = record(SCENES.thanksgiving, "horizon", frame);
        const wheat = stalks.flatMap((stalk) => {
            calls = [];
            drawWheatStalk(recordingContext(), stalk, frame.light);
            return calls;
        });
        expect(JSON.stringify(drawn.slice(-wheat.length)) === JSON.stringify(wheat)).toBe(true);
    });

    it("sways the ear of a wheat stalk and keeps its foot", () => {
        const [stalk] = thanksgivingWheat({ width: 1440, height: 900, light: true });
        const draw = (sway?: number) => {
            calls = [];
            drawWheatStalk(recordingContext(), stalk, true, sway);
            return calls;
        };
        const [still, swayed] = [draw(), draw(8)];
        expect(draw(0)).toEqual(still);
        const foot = (drawn: Call[]) => drawn.find(([name]) => name === "moveTo");
        const tip = (drawn: Call[]) => drawn.filter(([name]) => name === "ellipse").at(-1)!;
        expect(foot(swayed)).toEqual(foot(still));
        expect(Number(tip(swayed)[1]) - Number(tip(still)[1])).toBeCloseTo(12);
        expect(tip(swayed)[2]).toBe(tip(still)[2]);
    });

    it.each(frames)("the Christmas Horizon draws every light and window at $width by $height, light $light", (frame) => {
        const strings = christmasLightStrings(frame);
        const windows = christmasWindows(frame);
        const drawn = record(SCENES.christmas, "horizon", frame);
        const ovals = placesOf(drawn, "ellipse");
        const lights = strings.flatMap((string) => string.lights);
        expect(new Set(lights.map(({ ink }) => ink))).toEqual(new Set([0, 1, 2, 3]));
        expect(lights.filter(({ x, y }) => !ovals.has(`${x} ${y}`))).toEqual([]);
        const starts = placesOf(drawn, "moveTo");
        expect(strings.filter(({ cord }) => !starts.has(`${cord[0]} ${cord[1]}`))).toEqual([]);
        const panes = placesOf(drawn, "fillRect");
        expect(windows.length).toBeGreaterThan(8);
        expect(windows.filter(({ x, y, width, height }) => !panes.has(`${x - width / 2} ${y - height / 2}`))).toEqual([]);

        // They leave the middle, behind the timer column, clear.
        for (const { x, y } of [...lights, ...windows]) {
            expect(Math.abs(x / frame.width - 0.5)).toBeGreaterThan(1 / 6);
            expect(y).toBeGreaterThan(0);
            expect(y).toBeLessThan(frame.height);
        }
    });

    it.each(frames)("the Christmas Atmosphere draws every glow at $width by $height, light $light", (frame) => {
        const centres = placesOf(record(SCENES.christmas, "atmosphere", frame), "createRadialGradient");
        expect(christmasGlows(frame).filter(({ x, y }) => !centres.has(`${x} ${y}`))).toEqual([]);
    });
});
