import { beforeEach, describe, expect, it, vi } from "vitest";
import { SEASONAL_THEME_IDS } from "../theme/seasonal";
import { SCENES, type MotionFrame, type SceneDefinition, type SceneFrame, type SceneStyle } from ".";
import { christmasGlows, christmasLightStrings, christmasWindows } from "./christmas";
import { risingWater, softWaterShape, type WaterShape } from "./draw";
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

function recordMotion(scene: SceneDefinition, style: SceneStyle, frame: MotionFrame): Call[] {
    calls = [];
    scene.drawMotion!(recordingContext(), style, frame);
    return calls;
}

/** What a real canvas would reject or silently skip. */
function isBroken([name, ...args]: Call): boolean {
    return args.some((arg) => (typeof arg === "number" && !Number.isFinite(arg)) || arg === undefined
        || (typeof arg === "string" && arg !== "evenodd" && !/^#([0-9a-f]{6}|[0-9a-f]{8})$/.test(arg)))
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

describe("motion", () => {
    const moving = scenes.filter(([, scene]) => scene.drawMotion);
    const motionCases = moving.flatMap(([id, scene]) => styles.flatMap((style) => [true, false].flatMap((light) =>
        [...SIZES, STRIP].map(([width, height]) => ({ id, scene, style, light, width, height, mode: light ? "light" : "dark" })))));
    const FULL = { width: 1440, height: 900, light: true, time: 10, amount: 1 };

    interface Oval { x: number; y: number; rx: number; ry: number; alpha: number }
    /** Every filled oval, with the opacity of its ink. */
    function ovalsOf(drawn: Call[]): Oval[] {
        let ink = "";
        return drawn.flatMap(([name, ...args]) => {
            if (name === "fillStyle") ink = String(args[0]);
            if (name !== "ellipse") return [];
            const [x, y, rx, ry] = args as number[];
            return [{ x, y, rx, ry, alpha: ink.length === 9 ? parseInt(ink.slice(7), 16) / 255 : 1 }];
        });
    }
    const PIECES = { spring: { size: 6, count: 14 }, fall: { size: 10, count: 36 } };
    const piecesOf = (id: keyof typeof PIECES, style: SceneStyle, frame: Partial<MotionFrame> = {}) =>
        ovalsOf(recordMotion(SCENES[id], style, { ...FULL, ...frame })).filter(({ rx }) => rx === PIECES[id].size);
    const streaksOf = (frame: Partial<MotionFrame> = {}) =>
        ovalsOf(recordMotion(SCENES.spring, "horizon", { ...FULL, ...frame })).filter(({ rx }) => rx !== PIECES.spring.size);

    it("moves in Spring, Summer, and Fall", () => {
        expect(moving.map(([id]) => id)).toEqual(expect.arrayContaining(["spring", "summer", "fall"]));
    });

    it.each(motionCases)("moves $id $style in $mode at $width by $height, the same every time", ({ scene, style, light, width, height }) => {
        const drawings = [0, 10, 3600].flatMap((time) => [0, 0.19, 0.78].map((amount) => {
            const frame = { width, height, light, time, amount };
            const drawn = recordMotion(scene, style, frame);
            expect(drawn.filter(isBroken)).toEqual([]);
            const text = JSON.stringify(drawn);
            expect(JSON.stringify(recordMotion(scene, style, frame)) === text).toBe(true);
            return { amount, text };
        }));
        const visible = drawings.filter(({ amount }) => amount > 0).map(({ text }) => text);
        expect(new Set(visible).size).toBe(visible.length);
    });

    describe.each(["spring", "fall"] as const)("falling pieces in %s", (id) => {
        it.each(styles)("has the full number in %s, and fades the last one", (style) => {
            const { count } = PIECES[id];
            for (const light of [true, false]) expect(piecesOf(id, style, { light })).toHaveLength(count);
            expect(piecesOf(id, style, { amount: 0 })).toEqual([]);
            const few = piecesOf(id, style, { amount: 3.25 / count });
            expect(few).toHaveLength(4);
            expect(few[2].alpha).toBe(1);
            expect(few[3].alpha).toBeCloseTo(0.25, 2);
            // Work level against break level.
            expect(piecesOf(id, style, { amount: 0.78 }).length).toBeGreaterThan(3 * piecesOf(id, style, { amount: 0.19 }).length);
        });

        it("falls, sways, and wraps outside the frame", () => {
            let wraps = 0;
            for (let time = 0; time < 60; time += 0.1) {
                const before = piecesOf(id, "horizon", { time });
                piecesOf(id, "horizon", { time: time + 0.1 }).forEach(({ x, y, rx }, i) => {
                    expect(Math.abs(x - before[i].x)).toBeLessThan(2);
                    if (y > before[i].y) return;
                    wraps++;
                    expect(before[i].y - rx).toBeGreaterThan(FULL.height);
                    expect(y + rx).toBeLessThan(0);
                });
            }
            expect(wraps).toBeGreaterThan(0);
        });
    });

    it.each([...SIZES, STRIP])("keeps the Spring streaks inside the still stream at %i by %i", (width, height) => {
        const stream = springStream({ width, height, light: true });
        for (const time of [0, 10, 3600]) {
            const drawn = recordMotion(SCENES.spring, "horizon", { ...FULL, width, height, time });
            const clip = drawn.slice(0, drawn.findIndex(([name]) => name === "clip"));
            const edges = new Set(clip.filter(([name]) => name === "lineTo").map(([, x, y]) => `${x} ${y}`));
            for (let i = 10; i <= 160; i += 10) {
                const x = (width * i) / 160;
                expect(edges).toContain(`${x} ${stream.top(x)}`);
                expect(edges).toContain(`${x} ${stream.bottom(x)}`);
            }
            const streaks = streaksOf({ width, height, time });
            expect(streaks).toHaveLength(64);
            for (const { x, y } of streaks) {
                expect(y).toBeGreaterThan(stream.top(x));
                expect(y).toBeLessThan(stream.bottom(x));
            }
        }
    });

    it("runs the Spring streaks one way, and wraps them outside the frame", () => {
        let wraps = 0;
        for (let time = 0; time < 40; time += 0.1) {
            const before = streaksOf({ time });
            streaksOf({ time: time + 0.1 }).forEach(({ x, rx, alpha }, i) => {
                expect(Math.abs(alpha - before[i].alpha)).toBeLessThan(0.05);
                if (x > before[i].x) return expect(x - before[i].x).toBeLessThan(10);
                wraps++;
                expect(x + rx).toBeLessThan(10);
                expect(before[i].x - rx).toBeGreaterThan(FULL.width - 10);
            });
        }
        expect(wraps).toBeGreaterThan(0);
    });

    it.each([...SIZES, STRIP])("rolls the Summer waves up from the still shore and back at %i by %i", (width, height) => {
        const sea = summerSea({ width, height, light: true });
        const middle = width / 2;
        /** How far each line of foam lies beyond the still shore in the middle, and each sheet of water behind it. */
        const wavesAt = (time: number, amount: number) => {
            const drawn = recordMotion(SCENES.summer, "horizon", { ...FULL, width, height, time, amount });
            const at = drawn.filter(([name, x]) => name === "lineTo" && x === middle).map(([, , y]) => Number(y) - sea.bottom(middle));
            // A sheet passes the middle twice, first along its still side.
            const still = at.filter((y) => Math.abs(y + height * 0.009) < 1e-6);
            return { sheets: still.length, reach: Math.max(...at) / height, foam: drawn.filter(([name]) => name === "stroke").length };
        };
        const cycle = (amount: number) => Array.from({ length: 96 }, (_, i) => wavesAt(i / 4, amount));
        const [calm, lively] = [cycle(0.19), cycle(0.78)];
        for (const waves of [calm, lively]) {
            expect(waves.every(({ foam }) => foam === 3)).toBe(true);
            expect(waves.some(({ sheets }) => sheets > 0)).toBe(true);
        }
        const reach = (waves: typeof calm) => Math.max(...waves.map((wave) => wave.reach));
        expect(reach(calm)).toBeGreaterThan(0.005);
        expect(reach(lively)).toBeGreaterThan(reach(calm) * 1.4);
        expect(sea.bottom(middle) / height + reach(lively)).toBeLessThan(1);
    });

    describe("rising soft water", () => {
        const size = { width: 1440, height: 900 };
        const still = softWaterShape(size, 0.72);
        const alphas = (drawn: Call[]) => drawn.filter(([name]) => name === "addColorStop").map(([, , ink]) => parseInt(String(ink).slice(7), 16) / 255);
        const rising = (rise: number) => {
            calls = [];
            risingWater(recordingContext(), size, still, () => rise, "#45b0c6", 0.85);
            return calls;
        };

        it("adds nothing with no rise, and never thins the water", () => {
            expect(new Set(alphas(rising(0)))).toEqual(new Set([0]));
            const added = alphas(rising(40));
            expect(Math.max(...added)).toBeGreaterThan(0.1);
            // Clear at the risen edge, and again where the still water is at full strength.
            for (let column = 0; column < added.length; column += 11) {
                expect(added[column]).toBe(0);
                expect(added[column + 10]).toBeCloseTo(0, 1);
            }
        });

        it.each([
            ["spring", springSoftWater],
            ["summer", summerSoftWater],
        ] as const)("lifts the %s water from its still edge, more at the break level", (id, shapeOf) => {
            for (const [width, height] of [...SIZES, STRIP]) {
                const shape = shapeOf({ width, height, light: true });
                const lifts = (amount: number) => Array.from({ length: 40 }, (_, step) =>
                    recordMotion(SCENES[id], "atmosphere", { ...FULL, width, height, time: step, amount })
                        .filter(([name]) => name === "createLinearGradient")
                        .map(([, , y], column) => shape.top(((column + 0.5) / 96) * width) / height - Number(y) / 96)).flat();
                const [calm, lively] = [lifts(0.19), lifts(0.78)];
                expect(Math.min(...calm, ...lively)).toBeGreaterThan(-1e-9);
                expect(Math.min(...lively)).toBeLessThan(0.01);
                expect(Math.max(...lively)).toBeGreaterThan(0.03);
                expect(Math.max(...lively)).toBeGreaterThan(Math.max(...calm) * 3);
            }
        });
    });
});
