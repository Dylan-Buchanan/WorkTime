import type { MotionFrame, SceneDefinition, SceneFrame } from ".";
import {
    cloud, fade, glow, grassTuft, line, noise, oval, ridge, risingWater, softBand, softWater, softWaterShape, traceWater,
    unitOf, verticalFade, waterLights, waterStreaks, type WaterShape,
} from "./draw";

type Ctx = CanvasRenderingContext2D;

const DARK = {
    sky: "#2f93ae",
    warm: "#ffb48a",
    star: "#ffffff",
    sun: "#ffedc4",
    halo: "#ffe3a1",
    cloud: "#e8a48c",
    headlandFar: "#3b7288",
    headland: "#24566d",
    headlandLit: "#3f7480",
    seaFar: "#2d87a0",
    seaMiddle: "#1b6480",
    seaNear: "#2f8b9c",
    streak: "#9fdde6",
    foam: "#d3f0ee",
    wetSand: "#6b6064",
    sand: "#a08672",
    sandLow: "#6a5757",
    duneBack: "#8f7768",
    duneBackLow: "#5c4d52",
    dune: "#b0927a",
    duneLow: "#544550",
    grassBack: "#4b6a63",
    grass: "#27494f",
    grassLit: "#7e9170",
};

const LIGHT: typeof DARK = {
    sky: "#a5e3ea",
    warm: "#ffd3b0",
    star: "#ffffff",
    sun: "#fff6d2",
    halo: "#ffdc86",
    cloud: "#ffffff",
    headlandFar: "#a9d6d8",
    headland: "#78b5ae",
    headlandLit: "#a3cfae",
    seaFar: "#3fa6c0",
    seaMiddle: "#5cc0d0",
    seaNear: "#a8e8e4",
    streak: "#ffffff",
    foam: "#ffffff",
    wetSand: "#dcbf92",
    sand: "#f7dfae",
    sandLow: "#eccb91",
    duneBack: "#f0d6a2",
    duneBackLow: "#dfbd84",
    dune: "#fbe7bd",
    duneLow: "#e3bf85",
    grassBack: "#a3b87c",
    grass: "#6f9a63",
    grassLit: "#b9c878",
};

/** The sea in the Horizon, from the skyline to the edge of the shore. */
export function summerSea({ width: w, height: h }: SceneFrame): WaterShape {
    return {
        top: () => h * 0.6,
        bottom: (x) => h * (0.915 - 0.07 * ((2 * x) / w - 1) ** 2 + 0.008 * Math.sin((x / w) * 12 + 1)),
    };
}

/** The soft band of water along the bottom of the Atmosphere. */
export const summerSoftWater = (frame: SceneFrame): WaterShape => softWaterShape(frame, 0.72);

/** The ink and opacity of the soft water. */
const softWaterInk = (light: boolean): [ink: string, opacity: number] => light ? ["#45b0c6", 0.85] : ["#1f7f9c", 0.85];

/** How far a dune has risen at x, from 0 in the middle to 1 at the sides. It starts `from` the middle. */
function duneRise(x: number, w: number, from: number): number {
    const t = Math.max(0, (Math.abs((2 * x) / w - 1) - from) / (1 - from));
    return t * t * (3 - 2 * t);
}

/** The top of the back dunes, which hide the shore at both sides. */
const backDune = ({ width: w, height: h }: SceneFrame) => (x: number) =>
    h * (1.01 - 0.2 * duneRise(x, w, 0.4) + 0.008 * Math.sin((x / w) * 23));

function drawSky(ctx: Ctx, { width: w, height: h, light }: SceneFrame, inks: typeof DARK, sunX: number, sunY: number, unit: number) {
    ctx.fillStyle = verticalFade(ctx, 0, h * 0.6, fade(inks.sky, light ? 0.25 : 0), fade(inks.sky, light ? 0.75 : 0.6));
    ctx.fillRect(0, 0, w, h * 0.61);
    // Warm air above the skyline.
    ctx.fillStyle = verticalFade(ctx, h * 0.36, h * 0.6, fade(inks.warm, 0), fade(inks.warm, light ? 0.45 : 0.5));
    ctx.fillRect(0, h * 0.36, w, h * 0.25);
    if (!light) {
        const stars = Math.min(150, Math.round((w * h) / 12000));
        for (let i = 0; i < stars; i++) {
            const y = h * 0.42 * noise(i + 1000);
            oval(ctx, w * noise(i), y, (0.5 + noise(i + 2000) * 1.2) * Math.max(unit, 0.5), fade(inks.star, 0.75 - (y / h) * 1.5));
        }
    }
    const radius = 50 * unit;
    glow(ctx, sunX, sunY, w * 0.3, fade(inks.halo, light ? 0.5 : 0.2));
    glow(ctx, sunX, sunY, radius * (light ? 4 : 2.8), fade(inks.halo, light ? 0.8 : 0.45));
    if (light) oval(ctx, sunX, sunY, radius * 1.4, fade(inks.sun, 0.55));
    oval(ctx, sunX, sunY, radius, inks.sun);
    for (const [x, y, size, seed] of [[0.1, 0.3, 230, 5], [0.27, 0.42, 150, 16], [0.7, 0.4, 130, 27], [0.93, 0.46, 210, 38]]) {
        cloud(ctx, w * x, h * y, size * unit, fade(inks.cloud, light ? 0.9 : 0.4), seed);
    }
}

function drawSea(ctx: Ctx, frame: SceneFrame, inks: typeof DARK, sunX: number, unit: number) {
    const { width: w, height: h, light } = frame;
    const sea = summerSea(frame);
    const gradient = ctx.createLinearGradient(0, h * 0.6, 0, h * 0.92);
    gradient.addColorStop(0, inks.seaFar);
    gradient.addColorStop(0.4, inks.seaMiddle);
    gradient.addColorStop(1, inks.seaNear);
    // The shore covers the rest, so no gap can show between them.
    ridge(ctx, frame, sea.top, gradient);
    waterStreaks(ctx, frame, sea, Math.min(130, Math.round(w / (11 * unit))), 90 * unit, fade(inks.streak, light ? 0.5 : 0.28), 4000);

    // The path of light below the sun, wider towards the shore.
    for (let i = 0; i < 70; i++) {
        const depth = (i / 70) ** 1.5;
        const y = h * 0.603 + (sea.bottom(sunX) - h * 0.61) * depth;
        const spread = (22 + 75 * depth) * unit;
        oval(ctx, sunX + (noise(i + 4300) - 0.5) * 2 * spread, y, (7 + 26 * depth * noise(i + 4400)) * unit,
            fade(inks.sun, light ? 0.8 : 0.6), (0.8 + 1.4 * depth) * unit);
    }

    // Low waves that follow the shore.
    for (const [away, opacity] of [[0.075, 0.3], [0.045, 0.45], [0.02, 0.65]]) {
        const points: number[] = [];
        for (let i = 0; i <= 160; i++) {
            const x = (w * i) / 160;
            points.push(x, sea.bottom(x) - h * (away + 0.005 * Math.sin((x / w) * 21 + away * 90)));
        }
        line(ctx, points, fade(inks.foam, opacity), (1 + (0.08 - away) * 25) * unit);
    }
    ridge(ctx, frame, (x) => sea.bottom(x) - h * (0.006 + 0.003 * Math.sin((x / w) * 34)), inks.foam);
    ridge(ctx, frame, sea.bottom, inks.wetSand);
    ridge(ctx, frame, (x) => sea.bottom(x) + h * (0.02 + 0.006 * Math.sin((x / w) * 9)), verticalFade(ctx, h * 0.86, h, inks.sand, inks.sandLow));
}

/** Dunes that rise towards both sides, with grass along the top. */
function drawDunes(ctx: Ctx, frame: SceneFrame, inks: typeof DARK, unit: number) {
    const { width: w, height: h } = frame;
    const layers = [
        { top: backDune(frame), fill: [inks.duneBack, inks.duneBackLow], grass: inks.grassBack, size: 44, step: 9, from: 0.62 },
        { top: (x: number) => h * (1.03 - 0.145 * duneRise(x, w, 0.46) + 0.008 * Math.sin((x / w) * 17 + 2)), fill: [inks.dune, inks.duneLow], grass: inks.grass, size: 74, step: 12, from: 0.66 },
    ];
    layers.forEach(({ top, fill, grass, size, step, from }, layer) => {
        const tufts = Math.min(220, Math.round(w / (step * unit)));
        const plant = (row: number) => {
            for (let i = 0; i < tufts; i++) {
                const seed = i * 11 + layer * 4000 + row * 9000 + 8000;
                const x = ((i + noise(seed)) / tufts) * w;
                const edge = Math.abs((2 * x) / w - 1);
                // Thicker towards the sides, and bare in patches.
                if (edge < from || noise(seed + 1) > 0.35 + (edge - from) * 2) continue;
                const y = top(x) + (row ? (h - top(x)) * noise(seed + 2) : size * 0.08 * unit);
                grassTuft(ctx, x, y, size * (0.6 + 0.6 * noise(seed + 3)) * unit, 8, noise(seed + 4) < 0.3 ? inks.grassLit : grass, seed);
            }
        };
        plant(0);
        ridge(ctx, frame, top, verticalFade(ctx, h * 0.8, h, fill[0], fill[1]));
        if (layer === 1) plant(1);
    });
}

function drawHorizon(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const inks = light ? LIGHT : DARK;
    const unit = unitOf(frame);
    const sunX = w * 0.84;

    drawSky(ctx, frame, inks, sunX, h * 0.18, unit);

    // A headland on the left, falling to the sea in steps. The sea hides its foot.
    const slope = (x: number, end: number) => Math.max(0, 1 - x / (w * end));
    ridge(ctx, { width: w, height: h * 0.62 }, (x) =>
        h * (0.606 - 0.07 * Math.min(1, slope(x, 0.36) * 2.2) * (0.75 + 0.25 * Math.sin((x / w) * 22))), inks.headlandFar);
    const headland = (x: number) =>
        h * (0.606 - 0.105 * Math.min(1, slope(x, 0.23) * 2.6) * (0.78 + 0.16 * Math.cos((x / w) * 20) + 0.05 * Math.sin((x / w) * 61)));
    ridge(ctx, { width: w, height: h * 0.62 }, headland, inks.headlandLit);
    ridge(ctx, { width: w, height: h * 0.62 }, (x) => headland(x) + h * (0.018 + 0.012 * Math.sin((x / w) * 47)), inks.headland);

    drawSea(ctx, frame, inks, sunX, unit);
    drawDunes(ctx, frame, inks, unit);
}

function drawAtmosphere(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const [aqua, blue, sand, coral] = light
        ? ["#a5e3ea", "#7fd0de", "#ffe3a1", "#ffc09c"]
        : ["#4fb3c8", "#1f7f9c", "#e8c388", "#ffa27c"];
    const reach = Math.hypot(w, h);

    glow(ctx, w * 0.08, h * 0.3, reach * 0.42, fade(aqua, light ? 0.75 : 0.4));
    glow(ctx, w * 0.9, h * 0.1, reach * 0.42, fade(coral, light ? 0.7 : 0.42));
    glow(ctx, w * 0.9, h * 0.1, reach * 0.2, fade(sand, light ? 0.9 : 0.55));

    // Wide, nearly level bands, like air over a calm sea.
    const bands: [ink: string, opacity: number][] = light
        ? [[aqua, 0.7], [sand, 0.75], [coral, 0.4], [aqua, 0.7], [blue, 0.6]]
        : [[blue, 0.55], [sand, 0.32], [coral, 0.32], [aqua, 0.4], [blue, 0.6]];
    bands.forEach(([ink, opacity], i) => {
        const y = 0.16 + i * 0.14;
        softBand(ctx, frame, [
            -w * 0.1, h * (y + 0.08), w * 0.3, h * (y + 0.12), w * 0.65, h * (y - 0.12), w * 1.1, h * (y - 0.03),
        ], h * 0.24, ink, opacity);
    });
    softWater(ctx, frame, summerSoftWater(frame), ...softWaterInk(light));
}

/** The part of a wave's life that it spends on its way to the shore. The rest is on the sand. */
const ARRIVES = 0.6;

/** Waves that roll in, run up the wet sand, and slide back, each with a thin line of foam. */
function drawWaves(ctx: Ctx, frame: MotionFrame): void {
    const { width: w, height: h, light, time, amount } = frame;
    const inks = light ? LIGHT : DARK;
    const unit = unitOf(frame);
    const sea = summerSea(frame);
    const dune = backDune(frame);
    const strength = Math.min(1, amount * 2);
    const steps = 160;
    const waves = 3;

    for (let i = 0; i < waves; i++) {
        const age = time / 24 + i / waves;
        const life = age % 1;
        // No two waves are quite the same. A new one starts out clear.
        const seed = Math.floor(age) * waves + i + 9500;
        const ashore = Math.max(0, (life - ARRIVES) / (1 - ARRIVES));
        const away = 0.17 * Math.max(0, 1 - life / ARRIVES);
        const run = (0.008 + 0.02 * amount) * (0.7 + 0.3 * noise(seed)) * Math.sin(Math.PI * ashore);
        const bend = noise(seed + 500) * 6;
        const edge = (x: number) => sea.bottom(x)
            - h * (away * (1 + 0.05 * Math.sin((x / w) * 21 + bend)) - run * (1 + 0.25 * Math.sin((x / w) * 16 + bend)));

        // Waves pass behind the dunes and their grass, so they fade before them.
        const across = (ink: string, opacity: number) => {
            const gradient = ctx.createLinearGradient(0, 0, w, 0);
            for (let stop = 0; stop <= 32; stop++) {
                const x = (w * stop) / 32;
                const open = Math.min(1, Math.max(0, (dune(x) - edge(x)) / (h * 0.035) - 0.3));
                gradient.addColorStop(stop / 32, fade(ink, opacity * open));
            }
            return gradient;
        };

        if (run > 0) {
            // It covers the still line of foam, and is gone when the wave is back there.
            const sheet: WaterShape = { top: (x) => sea.bottom(x) - h * 0.009, bottom: edge };
            traceWater(ctx, frame, sheet);
            ctx.fillStyle = across(inks.seaNear, strength * 0.85 * Math.min(1, Math.sin(Math.PI * ashore) * 2));
            ctx.fill();
        }
        const points: number[] = [];
        for (let step = 0; step <= steps; step++) points.push((w * step) / steps, edge((w * step) / steps));
        const foam = Math.min(1, life * 4) * Math.min(1, (1 - life) * 5);
        line(ctx, points, across(inks.foam, strength * foam * (light ? 0.95 : 0.8)), (0.8 + 2 * Math.min(1, life / ARRIVES)) * unit);
    }
}

function drawSeaMotion(ctx: Ctx, frame: MotionFrame): void {
    const unit = unitOf(frame);
    // Above the grass at the sides.
    waterLights(ctx, frame, summerSea(frame), {
        count: 90, reach: 13 * unit, thick: Math.max(0.5, 1.2 * unit), speed: 0.004, depth: [0.03, 0.55],
        ink: frame.light ? LIGHT.sun : DARK.sun, opacity: 0.9, shimmer: 1, seed: 9000,
    });
    drawWaves(ctx, frame);
}

/** Soft water that rises above its still edge and sinks back to it, with blurred glints. */
function drawSoftSea(ctx: Ctx, frame: MotionFrame): void {
    const { width: w, height: h, light, time, amount } = frame;
    const water = summerSoftWater(frame);
    const rise = (x: number) => h * 0.09 * amount
        * (0.5 - 0.38 * Math.cos(time * 0.5 + (x / w) * 1.4) - 0.12 * Math.cos(time * 0.31 - (x / w) * 5));
    risingWater(ctx, frame, water, rise, ...softWaterInk(light));
    waterLights(ctx, frame, water, {
        count: 20, reach: w * 0.07, thick: h * 0.014, speed: 0.006, depth: [0.25, 0.9],
        ink: light ? LIGHT.sun : DARK.sun, opacity: light ? 0.75 : 0.45, shimmer: 1, soft: true, seed: 9000,
    });
}

export const summer: SceneDefinition = {
    drawScene(ctx, style, frame) {
        if (style === "horizon") drawHorizon(ctx, frame);
        else drawAtmosphere(ctx, frame);
    },
    drawMotion(ctx, style, frame) {
        if (style === "horizon") drawSeaMotion(ctx, frame);
        else drawSoftSea(ctx, frame);
    },
};
