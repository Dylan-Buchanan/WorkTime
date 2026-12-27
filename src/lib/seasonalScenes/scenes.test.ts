import { beforeEach, describe, expect, it, vi } from "vitest";
import { SCENES, type SceneDefinition, type SceneFrame, type SceneStyle } from ".";
import type { WaterShape } from "./draw";
import { springSoftWater, springStream } from "./spring";
import { summerSea, summerSoftWater } from "./summer";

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
    it("has the four Seasons", () => {
        expect(Object.keys(SCENES)).toEqual(expect.arrayContaining(["winter", "spring", "summer", "fall"]));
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
        const points = new Set(record(SCENES[id]!, "horizon", frame)
            .filter(([name]) => name === "lineTo").map(([, x, y]) => `${x} ${y}`));
        for (let i = 0; i <= 160; i += 10) {
            const x = (frame.width * i) / 160;
            expect(points).toContain(`${x} ${shape.top(x)}`);
            expect(points).toContain(`${x} ${shape.bottom(x)}`);
        }
    });
});
