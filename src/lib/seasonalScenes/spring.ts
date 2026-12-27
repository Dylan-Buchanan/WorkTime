import type { MotionFrame, SceneDefinition, SceneFrame } from ".";
import {
    cloud, fade, fallingPieces, glow, grassTuft, leafyTree, noise, oval, ridge, risingWater, softBand, softWater,
    softWaterShape, traceWater, unitOf, verticalFade, waterLights, waterStreaks, type WaterShape,
} from "./draw";

type Ctx = CanvasRenderingContext2D;

const DARK = {
    sky: "#69b79d",
    haze: "#7fc4b4",
    star: "#f2fff8",
    sun: "#fff1c0",
    halo: "#ffe3a0",
    cloud: "#8fcabb",
    farHill: "#3f8580",
    hills: ["#2f716e", "#235c5c", "#1b494d"],
    hillsLow: ["#275f60", "#1b4a4e", "#143a42"],
    wood: ["#2a6865", "#1f5454", "#174246"],
    bank: "#1d5250",
    bankLow: "#0f2e38",
    water: "#4fa3a6",
    waterLow: "#195268",
    streak: "#c9f5ea",
    blossom: "#e07f9f",
    blossomShade: "#9c4f74",
    blossomLit: "#ffb3c6",
    trunk: "#2c2f3d",
    grass: "#2f7268",
    flower: "#fff1c0",
};

const LIGHT: typeof DARK = {
    sky: "#94dec4",
    haze: "#c5eee0",
    star: "#ffffff",
    sun: "#fff3bd",
    halo: "#ffe28a",
    cloud: "#ffffff",
    farHill: "#bfe5d8",
    hills: ["#a3dabd", "#82c99f", "#66b688"],
    hillsLow: ["#8ccfb0", "#69b891", "#4fa47c"],
    wood: ["#8accab", "#69b78d", "#4fa277"],
    bank: "#7cc48c",
    bankLow: "#3f9270",
    water: "#9fe0e2",
    waterLow: "#56b4c0",
    streak: "#ffffff",
    blossom: "#ff9bb6",
    blossomShade: "#e87c9d",
    blossomLit: "#ffd3de",
    trunk: "#7a5a58",
    grass: "#4c9f73",
    flower: "#fff7d6",
};

/** The stream across the foreground of the Horizon. */
export function springStream({ width: w, height: h }: SceneFrame): WaterShape {
    return {
        top: (x) => h * (0.888 + 0.016 * Math.sin((x / w) * 7.5 + 0.8) + 0.006 * Math.sin((x / w) * 17)),
        bottom: (x) => h * (0.95 + 0.014 * Math.sin((x / w) * 6.4 + 1.9) + 0.005 * Math.cos((x / w) * 19)),
    };
}

/** The soft band of water along the bottom of the Atmosphere. */
export const springSoftWater = (frame: SceneFrame): WaterShape => softWaterShape(frame, 0.8);

/** The ink and opacity of the soft water. */
const softWaterInk = (light: boolean): [ink: string, opacity: number] => light ? ["#6cc3cc", 0.75] : ["#2f8794", 0.8];

/** The two trees on the near bank, as x, y, size, and seed. Their trunks stand in front of the stream. */
const NEAR_TREES = [[0.045, 0.985, 300, 870], [0.965, 0.98, 265, 900]] as const;

function drawSky(ctx: Ctx, { width: w, height: h, light }: SceneFrame, inks: typeof DARK, sunX: number, sunY: number, unit: number) {
    ctx.fillStyle = verticalFade(ctx, 0, h * 0.72, fade(inks.sky, 0), fade(inks.sky, light ? 0.6 : 0.42));
    ctx.fillRect(0, 0, w, h);
    glow(ctx, sunX, sunY, w * 0.36, fade(inks.halo, light ? 0.4 : 0.22));
    glow(ctx, w * 0.95, h * 0.55, w * 0.34, fade(inks.haze, 0.4));
    if (!light) {
        const stars = Math.min(110, Math.round((w * h) / 16000));
        for (let i = 0; i < stars; i++) {
            const y = h * 0.5 * noise(i + 1000);
            oval(ctx, w * noise(i), y, (0.5 + noise(i + 2000) * 1.1) * Math.max(unit, 0.5), fade(inks.star, 0.65 - y / h));
        }
    }
    const radius = 46 * unit;
    glow(ctx, sunX, sunY, radius * 3.2, fade(inks.halo, 0.6));
    oval(ctx, sunX, sunY, radius, inks.sun);
    for (const [x, y, size, seed] of [[0.26, 0.35, 150, 3], [0.045, 0.44, 170, 14], [0.79, 0.24, 210, 25], [0.94, 0.38, 160, 36], [0.7, 0.45, 110, 47]]) {
        cloud(ctx, w * x, h * y, size * unit, fade(inks.cloud, light ? 0.85 : 0.3), seed);
    }
}

/** Blossom with loose petals on the grass below it. */
function floweringTree(ctx: Ctx, x: number, y: number, size: number, inks: typeof DARK, seed: number, litRight: boolean) {
    oval(ctx, x, y, size * 0.32, fade(inks.bankLow, 0.35), size * 0.035);
    for (let i = 0; i < 16; i++) {
        oval(ctx, x + (noise(seed + i + 70) - 0.5) * size * 0.8, y + (noise(seed + i + 90) - 0.4) * size * 0.07,
            size * 0.011, fade(inks.blossomLit, 0.85), size * 0.006);
    }
    leafyTree(ctx, x, y, size, { crown: inks.blossom, shade: inks.blossomShade, lit: inks.blossomLit, trunk: inks.trunk }, seed, litRight);
}

function drawHorizon(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const inks = light ? LIGHT : DARK;
    const unit = unitOf(frame);
    const sunX = w * 0.15;

    drawSky(ctx, frame, inks, sunX, h * 0.3, unit);

    ridge(ctx, frame, (x) => h * (0.6 + 0.035 * Math.sin((x / w) * 8 + 2) + 0.018 * Math.sin((x / w) * 19)), inks.farHill);
    inks.hills.forEach((ink, layer) => {
        const top = (x: number) =>
            h * (0.665 + layer * 0.07 + 0.042 * Math.cos((x / w) * (6.3 + layer) + layer * 2.4) + 0.012 * Math.sin((x / w) * 14 + layer * 2));
        const size = (26 + layer * 16) * unit;
        const trees = Math.min(200, Math.round((w / size) * 0.9));
        for (let i = 0; i < trees; i++) {
            const seed = i * 9 + layer * 3000 + 400;
            const x = ((i + noise(seed)) / trees) * w;
            // Trees stand in groups, with open meadow between them.
            if (noise(Math.floor((x / w) * 16) + layer * 40 + 700) < 0.45) continue;
            const flowering = noise(seed + 1) < 0.3;
            leafyTree(ctx, x, top(x) + size * 0.1, size * (0.75 + 0.6 * noise(seed + 2)), {
                crown: flowering ? (layer === 0 ? fade(inks.blossom, 0.75) : inks.blossom) : inks.wood[layer],
                trunk: inks.wood[layer],
            }, seed);
        }
        ridge(ctx, frame, top, verticalFade(ctx, h * (0.62 + layer * 0.07), h * (0.8 + layer * 0.07), ink, inks.hillsLow[layer]));
        // Flowers in the meadow.
        for (let i = 0; i < 40 * layer; i++) {
            const x = w * noise(i + layer * 100 + 5000);
            const y = top(x) + h * (0.012 + 0.09 * noise(i + layer * 100 + 5300));
            oval(ctx, x, y, (1 + layer * 0.6) * unit, fade(i % 3 ? inks.flower : inks.blossomLit, 0.7), (0.7 + layer * 0.4) * unit);
        }
    });

    const stream = springStream(frame);
    ridge(ctx, frame, (x) => stream.top(x) - h * 0.012, inks.bankLow);
    // The near bank covers the rest, so no gap can show between them.
    ridge(ctx, frame, stream.top, verticalFade(ctx, h * 0.87, h * 0.96, inks.water, inks.waterLow));
    waterStreaks(ctx, frame, stream, Math.min(90, Math.round(w / (17 * unit))), 95 * unit, fade(inks.streak, light ? 0.7 : 0.4), 6000);
    ridge(ctx, frame, stream.bottom, verticalFade(ctx, h * 0.93, h, inks.bank, inks.bankLow));

    for (const [x, y, size, seed] of [
        [0.165, 0.862, 125, 810], [0.885, 0.858, 135, 840], ...NEAR_TREES,
    ]) {
        floweringTree(ctx, w * x, h * y, size * unit, inks, seed, w * x < sunX);
    }

    const tufts = Math.min(150, Math.round(w / (13 * unit)));
    for (let i = 0; i < tufts; i++) {
        const x = ((i + noise(i + 7000)) / tufts) * w;
        const y = stream.bottom(x) + (h - stream.bottom(x)) * noise(i + 7200);
        grassTuft(ctx, x, y + 3 * unit, (13 + 13 * noise(i + 7400)) * unit, 6, inks.grass, i * 7 + 7600);
        if (i % 3 === 0) {
            const size = (2.6 + noise(i + 7800)) * unit;
            oval(ctx, x + 6 * unit, y - 10 * unit, size, i % 2 ? inks.flower : inks.blossomLit);
            oval(ctx, x + 6 * unit, y - 10 * unit, size * 0.4, inks.halo);
        }
    }
}

function drawAtmosphere(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const [mint, teal, deep, blossom, cream] = light
        ? ["#94dec4", "#7cc9b4", "#69b7a8", "#ffafc4", "#fff1c0"]
        : ["#69b79d", "#388b83", "#1f6470", "#ff9bb6", "#fff1c0"];
    const reach = Math.hypot(w, h);

    glow(ctx, w * 0.08, h * 0.12, reach * 0.38, fade(cream, light ? 0.75 : 0.22));
    glow(ctx, w * 0.95, h * 0.25, reach * 0.42, fade(mint, light ? 0.6 : 0.4));
    glow(ctx, w * 0.05, h * 0.85, reach * 0.45, fade(deep, 0.6));

    // Low waves, like hills one behind the other.
    const bands: [ink: string, opacity: number][] = [
        [mint, light ? 0.65 : 0.45], [blossom, light ? 0.5 : 0.3], [teal, 0.6], [mint, 0.4], [deep, 0.6],
    ];
    bands.forEach(([ink, opacity], i) => {
        const y = 0.2 + i * 0.15;
        const swing = i % 2 ? -0.32 : 0.32;
        softBand(ctx, frame, [
            -w * 0.1, h * (y + 0.06), w * 0.3, h * (y - swing), w * 0.68, h * (y + swing), w * 1.1, h * (y - 0.05),
        ], h * (0.26 + i * 0.025), ink, opacity);
    });
    softWater(ctx, frame, springSoftWater(frame), ...softWaterInk(light));
}

/** Streaks of light that run along the stream. */
function drawStream(ctx: Ctx, frame: MotionFrame): void {
    const { width: w, light } = frame;
    const unit = unitOf(frame);
    const stream = springStream(frame);
    ctx.save();
    traceWater(ctx, frame, stream);
    // Leave out the trunks in front of the stream.
    for (const [x, , size] of NEAR_TREES) {
        const half = size * 0.032 * unit;
        ctx.rect(w * x - half, 0, half * 2, frame.height);
    }
    ctx.clip("evenodd");
    // The near edge of the water is behind the grass.
    waterLights(ctx, frame, stream, {
        count: 64, reach: 44 * unit, thick: Math.max(0.5, 1.3 * unit), speed: 0.043, depth: [0.08, 0.72],
        ink: light ? LIGHT.streak : DARK.streak, opacity: light ? 0.85 : 0.6, shimmer: 0.4, seed: 9000,
    });
    ctx.restore();
}

/** Soft water with low swells and blurred lights that drift the same way. */
function drawSoftStream(ctx: Ctx, frame: MotionFrame): void {
    const { width: w, height: h, light, time, amount } = frame;
    const water = springSoftWater(frame);
    const rise = (x: number) => h * 0.045 * amount
        * (0.5 - 0.3 * Math.cos((x / w) * 9 - time * 0.6) - 0.2 * Math.cos((x / w) * 5 - time * 0.37));
    risingWater(ctx, frame, water, rise, ...softWaterInk(light));
    waterLights(ctx, frame, water, {
        count: 22, reach: w * 0.13, thick: h * 0.016, speed: 0.03, depth: [0.25, 0.9],
        ink: light ? LIGHT.streak : DARK.streak, opacity: light ? 0.7 : 0.4, shimmer: 0.7, soft: true, seed: 9000,
    });
}

export const spring: SceneDefinition = {
    drawScene(ctx, style, frame) {
        if (style === "horizon") drawHorizon(ctx, frame);
        else drawAtmosphere(ctx, frame);
    },
    drawMotion(ctx, style, frame) {
        if (style === "horizon") drawStream(ctx, frame);
        else drawSoftStream(ctx, frame);
        fallingPieces(ctx, frame, { count: 14, size: 6, inks: [frame.light ? LIGHT.blossom : DARK.blossomLit], seed: 9900 });
    },
};
