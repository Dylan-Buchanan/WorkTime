import type { MotionFrame, SceneDefinition, SceneFrame } from ".";
import { fade, glow, line, noise, oval, pine, polygon, ridge, softBand, verticalFade } from "./draw";

type Ctx = CanvasRenderingContext2D;

const DARK = {
    sky: "#58b4c8",
    haze: "#5f8fc4",
    star: "#ffffff",
    moon: "#fff3d0",
    halo: "#ffd89a",
    farPeak: "#486c97",
    peak: "#6189b8",
    peakShade: "#46699a",
    snow: "#dcebf8",
    snowShade: "#a3c0de",
    ridges: ["#39608c", "#244a71", "#143350"],
    ground: "#83a8d0",
    groundLow: "#4f78a6",
    pine: "#17395a",
    pineShade: "#0c2640",
    wall: "#4a3a40",
    wallShade: "#35292f",
    window: "#ffcf86",
};

const LIGHT: typeof DARK = {
    sky: "#8fe0ea",
    haze: "#a9c9ea",
    star: "#7fa6d0",
    moon: "#fffaf0",
    halo: "#ffd694",
    farPeak: "#bdd5ec",
    peak: "#9dbfe0",
    peakShade: "#82a8d0",
    snow: "#ffffff",
    snowShade: "#dbe9f7",
    ridges: ["#86abd2", "#668fbb", "#4a739f"],
    ground: "#f4f9ff",
    groundLow: "#c3daf0",
    pine: "#3d678f",
    pineShade: "#2d5279",
    wall: "#8a6a5c",
    wallShade: "#6f5349",
    window: "#ffd488",
};

/** The drawings were composed at this size. Details scale with the frame, up to a limit. */
const unitOf = ({ width, height }: SceneFrame) => Math.min(width / 1100, height / 790, 1.6);

function drawSky(ctx: Ctx, { width: w, height: h }: SceneFrame, inks: typeof DARK, moonX: number, moonY: number, unit: number) {
    ctx.fillStyle = verticalFade(ctx, h * 0.2, h * 0.75, fade(inks.haze, 0), fade(inks.haze, 0.5));
    ctx.fillRect(0, h * 0.2, w, h * 0.8);
    glow(ctx, moonX, moonY, w * 0.4, fade(inks.sky, 0.5));
    glow(ctx, w * 0.1, h * 0.62, w * 0.4, fade(inks.haze, 0.45));

    const stars = Math.min(260, Math.round((w * h) / 9000));
    for (let i = 0; i < stars; i++) {
        const x = w * noise(i);
        const y = h * 0.72 * noise(i + 1000);
        const size = (0.4 + noise(i + 2000) ** 3 * 1.9) * Math.max(unit, 0.5);
        oval(ctx, x, y, size, fade(inks.star, 0.35 + noise(i + 3000) * 0.5));
        if (i % 17 === 0) {
            const reach = 5 * unit;
            line(ctx, [x - reach, y, x + reach, y], fade(inks.star, 0.7), unit * 0.8);
            line(ctx, [x, y - reach, x, y + reach], fade(inks.star, 0.7), unit * 0.8);
        }
    }

    const radius = 52 * unit;
    glow(ctx, moonX, moonY, radius * 3.4, fade(inks.halo, 0.5));
    oval(ctx, moonX, moonY, radius, inks.moon);
    for (const [x, y, size] of [[-0.34, -0.22, 0.2], [0.22, 0.3, 0.26], [0.36, -0.32, 0.12], [-0.2, 0.46, 0.1]]) {
        oval(ctx, moonX + x * radius, moonY + y * radius, size * radius, fade(inks.halo, 0.2));
    }
    for (let i = 0; i < 9; i++) {
        const cloud = (60 + 90 * noise(i + 40)) * unit;
        oval(ctx, w * noise(i + 60), h * (0.4 + 0.2 * noise(i + 80)), cloud, fade(inks.snow, 0.2), (2 + noise(i) * 4) * unit);
    }
    // Two thin clouds always cross the moon.
    oval(ctx, moonX + radius * 0.7, moonY - radius * 0.2, radius * 1.7, fade(inks.snowShade, 0.55), radius * 0.07);
    oval(ctx, moonX - radius * 0.5, moonY + radius * 0.5, radius * 1.5, fade(inks.snowShade, 0.55), radius * 0.06);
}

function drawPeak(ctx: Ctx, x: number, top: number, half: number, tall: number, seed: number, litRight: boolean, inks: typeof DARK) {
    const at = (across: number, down: number) => [x + across * half * (litRight ? 1 : -1), top + down * tall];
    const left = [-(0.3 + 0.1 * noise(seed)), 0.36] as const;
    const right = [0.27 + 0.1 * noise(seed + 1), 0.36] as const;
    polygon(ctx, [...at(-1, 1), ...at(...left), ...at(0, 0), ...at(...right), ...at(1, 1), ...at(1, 9), ...at(-1, 9)], inks.peak);
    polygon(ctx, [...at(-1, 1), ...at(...left), ...at(0, 0), ...at(0.05, 0.28), ...at(-0.06, 0.55), ...at(0.08, 1), ...at(0.08, 9), ...at(-1, 9)], inks.peakShade);
    const dip = 0.05 * noise(seed + 2);
    polygon(ctx, [
        ...at(0, 0), ...at(right[0], right[1]), ...at(0.4, 0.52), ...at(0.27, 0.45), ...at(0.21, 0.55 + dip),
        ...at(0.13, 0.36), ...at(0.07, 0.46 + dip), ...at(0.05, 0.28),
    ], inks.snow);
    polygon(ctx, [
        ...at(0, 0), ...at(0.05, 0.28), ...at(0.01, 0.4), ...at(-0.05, 0.31), ...at(-0.13, 0.5 + dip),
        ...at(-0.19, 0.37), ...at(-0.32, 0.5), ...at(...left),
    ], inks.snowShade);
}

function drawMountains(ctx: Ctx, { width: w, height: h }: SceneFrame, inks: typeof DARK, moonX: number) {
    // Tied to both sides, so a wide or a short frame gets more peaks, not stretched ones.
    const spacing = Math.min(w * 0.115, h * 0.17);
    // A zigzag with straight sides, from 0 up to 1.
    const zigzag = (t: number) => Math.abs((((t % 2) + 2) % 2) - 1);
    ridge(ctx, { width: w, height: h }, (x) =>
        h * 0.64 - spacing * (0.62 * zigzag(x / spacing / 1.3 + 0.4) + 0.4 * zigzag(x / spacing / 0.53)), inks.farPeak);

    const peaks = Array.from({ length: Math.ceil(w / spacing) + 2 }, (_, i) => ({
        x: (i - 0.5 + 0.35 * noise(i + 11)) * spacing,
        top: h * (0.545 + 0.11 * noise(i + 31)),
        seed: i * 5 + 300,
    }));
    // The highest are the furthest away.
    peaks.sort((a, b) => a.top - b.top);
    for (const { x, top, seed } of peaks) drawPeak(ctx, x, top, spacing * 1.4, spacing * 1.55, seed, x < moonX, inks);

    ctx.fillStyle = verticalFade(ctx, h * 0.62, h * 0.8, fade(inks.haze, 0), fade(inks.haze, 0.55));
    ctx.fillRect(0, h * 0.62, w, h * 0.38);
}

function drawCabin(ctx: Ctx, x: number, y: number, unit: number, inks: typeof DARK) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(unit, unit);
    glow(ctx, 0, -22, 120, fade(inks.window, 0.3));
    for (let i = 0; i < 6; i++) {
        oval(ctx, 27 + Math.sin(i * 0.9) * 6 + i * 3, -84 - i * 13, 5 + i * 2.2, fade(inks.snow, 0.34 - i * 0.05), 4 + i * 1.8);
    }
    polygon(ctx, [20, -34, 20, -76, 32, -76, 32, -34], inks.wallShade);
    polygon(ctx, [18, -76, 34, -76, 33, -81, 19, -81], inks.snow);
    polygon(ctx, [-38, 6, -38, -38, 0, -70, 38, -38, 38, 6], inks.wall);
    for (let row = 0; row < 5; row++) line(ctx, [-38, -31 + row * 8, 38, -31 + row * 8], fade(inks.wallShade, 0.8), 1.4);
    polygon(ctx, [-52, -33, 0, -80, 52, -33, 45, -29, 0, -67, -45, -29], inks.snow);
    polygon(ctx, [-45, -29, 0, -67, 45, -29, 41, -29, 0, -62, -41, -29], inks.wallShade);
    polygon(ctx, [-7, 6, -7, -18, 7, -18, 7, 6], inks.wallShade);
    for (const side of [-1, 1]) {
        glow(ctx, side * 23, -17, 26, fade(inks.window, 0.55));
        polygon(ctx, [side * 23 - 7, -10, side * 23 - 7, -25, side * 23 + 7, -25, side * 23 + 7, -10], inks.window);
        line(ctx, [side * 23, -25, side * 23, -10], inks.wallShade, 1.4);
        line(ctx, [side * 23 - 7, -17.5, side * 23 + 7, -17.5], inks.wallShade, 1.4);
        polygon(ctx, [side * 23 - 9, -8, side * 23 - 8, -11, side * 23 + 8, -11, side * 23 + 9, -8], inks.snow);
    }
    oval(ctx, 0, -48, 5, inks.window);
    // Light from the windows on the snow in front.
    oval(ctx, 0, 11, 58, fade(inks.window, 0.22), 7);
    oval(ctx, -30, 8, 22, inks.ground, 5);
    oval(ctx, 32, 8, 20, inks.ground, 5);
    ctx.restore();
}

function drawHorizon(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const inks = light ? LIGHT : DARK;
    const unit = unitOf(frame);
    const moonX = w * 0.858;
    const cabinX = w * 0.835;

    drawSky(ctx, frame, inks, moonX, h * 0.42, unit);
    drawMountains(ctx, frame, inks, moonX);

    inks.ridges.forEach((ink, layer) => {
        const top = (x: number) =>
            h * (0.725 + layer * 0.075 + 0.03 * Math.sin((x / w) * 9 + layer * 3) + 0.014 * Math.cos((x / w) * 17 + layer));
        const size = (24 + layer * 17) * unit;
        // By width over tree size, so any frame has a full wood.
        const trees = Math.min(260, Math.round((w / size) * 1.15));
        for (let i = 0; i < trees; i++) {
            const x = ((i + noise(i + layer * 300 + 500)) / trees) * w;
            const gap = noise(Math.floor((x / w) * 14) + layer * 50 + 900) < 0.22;
            const nearCabin = layer === 2 && Math.abs(x - cabinX) < 75 * unit;
            if (gap || nearCabin) continue;
            pine(ctx, x, top(x) + size * 0.12, size * (0.75 + 0.85 * noise(i + layer * 300 + 1500)), { tree: ink });
        }
        ridge(ctx, frame, top, ink);
        ctx.fillStyle = verticalFade(ctx, h * (0.74 + layer * 0.075), h * (0.86 + layer * 0.075), fade(inks.haze, 0), fade(inks.haze, 0.22));
        ctx.fillRect(0, h * 0.74, w, h * 0.26);
    });

    const ground = (x: number) => h * (0.925 + 0.018 * Math.cos((x / w) * 6.6) - 0.012 * Math.sin((x / w) * 11));
    ridge(ctx, frame, ground, verticalFade(ctx, h * 0.89, h, inks.ground, inks.groundLow));
    drawCabin(ctx, cabinX, ground(cabinX) + 4 * unit, unit, inks);

    const snowy = { tree: inks.pine, shade: inks.pineShade, snow: inks.snow };
    for (const [x, y, size] of [
        [0.15, 0.95, 96], [0.106, 0.965, 160], [0.04, 0.985, 245], [0.925, 0.95, 88], [0.978, 0.975, 205],
    ]) {
        oval(ctx, w * x, h * y, size * 0.3 * unit, fade(inks.groundLow, 0.8), size * 0.035 * unit);
        pine(ctx, w * x, h * y, size * unit, snowy);
    }
    // A last drift in front, under the trees.
    ridge(ctx, frame, (x) => h * (0.985 - 0.016 * Math.cos((x / w) * 6.28)), fade(inks.snow, light ? 0.95 : 0.4));
}

function drawAtmosphere(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const [ice, slate, frost, gold] = light
        ? ["#8edbe8", "#8fb3dc", "#ffffff", "#ffdc9c"]
        : ["#7fd3e0", "#3f6a9e", "#cfe6f7", "#ffd9a0"];
    const reach = Math.hypot(w, h);

    glow(ctx, w * 0.1, h * 0.18, reach * 0.42, fade(ice, 0.6));
    glow(ctx, w * 0.9, h * 0.85, reach * 0.5, fade(slate, 0.85));
    glow(ctx, w * 0.95, h * 0.14, reach * 0.3, fade(frost, 0.4));
    glow(ctx, w * 0.04, h * 0.92, reach * 0.3, fade(slate, 0.6));

    // On a pale canvas, slate over gold turns grey, so gold goes last there.
    const bands: [ink: string, opacity: number][] = light
        ? [[slate, 0.6], [ice, 0.6], [frost, 0.7], [slate, 0.35], [gold, 0.42]]
        : [[slate, 0.6], [ice, 0.5], [gold, 0.45], [slate, 0.5], [frost, 0.32]];
    bands.forEach(([ink, opacity], i) => {
        softBand(ctx, frame, [
            -w * 0.1, h * (0.26 + i * 0.18), w * 0.28, h * (1.12 - i * 0.1),
            w * 0.67, -h * 0.34, w * 1.1, h * (0.75 - i * 0.16),
        ], Math.min(w, h) * (0.3 + i * 0.035), ink, opacity);
    });
}

/** Falling snow, 160 flakes at full amount. It is the same in both styles. */
function drawSnow(ctx: Ctx, { width, height, light, time, amount }: MotionFrame): void {
    const count = 160 * amount;
    const ink = light ? LIGHT.star : DARK.star;
    for (let i = 0; i < count; i++) {
        const x = width * noise(i) + 26 * Math.sin(i + time * 0.53);
        // Each flake wraps just outside the frame.
        const fallen = (noise(i + 80) + time * (0.022 + 0.038 * noise(i + 40))) % 1;
        oval(ctx, x, fallen * (height + 32) - 16, 1 + 2.8 * noise(i + 20), fade(ink, 0.73 * Math.min(1, count - i)));
    }
}

export const winter: SceneDefinition = {
    drawScene(ctx, style, frame) {
        if (style === "horizon") drawHorizon(ctx, frame);
        else drawAtmosphere(ctx, frame);
    },
    drawMotion: (ctx, _style, frame) => drawSnow(ctx, frame),
};
