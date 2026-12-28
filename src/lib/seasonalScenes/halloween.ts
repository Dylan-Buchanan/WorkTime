import type { MotionFrame, SceneDefinition, SceneFrame } from ".";
import { bareTree, fade, glow, line, noise, oval, polygon, ridge, softBand, strengthOf, unitOf, verticalFade } from "./draw";

type Ctx = CanvasRenderingContext2D;

const DARK = {
    sky: "#754b99",
    horizon: "#c8683f",
    star: "#f3e4ff",
    moon: "#ffd498",
    crater: "#e8a765",
    halo: "#ff9a4c",
    cloud: "#4b2d6c",
    farHill: "#6a4490",
    hills: ["#54347a", "#3e2560", "#2a1846"],
    mist: "#bd86dc",
    ground: "#24143d",
    groundLow: "#100a1f",
    tree: "#150c28",
    house: "#22133b",
    houseShade: "#180d2c",
    board: "#3b2459",
    roof: "#110920",
    window: "#ffd07a",
    pumpkin: "#f2853a",
    pumpkinShade: "#bd5526",
    pumpkinLit: "#ffb066",
    face: "#ffe6a0",
    stem: "#5b7348",
};

const LIGHT: typeof DARK = {
    sky: "#c9a2e4",
    horizon: "#ffc18c",
    star: "#ffffff",
    moon: "#fff4d8",
    crater: "#ffd498",
    halo: "#ffb877",
    cloud: "#ffffff",
    farHill: "#d3b6e8",
    hills: ["#bb95d8", "#9d74c0", "#7d55a3"],
    mist: "#f6e6ff",
    ground: "#6d4794",
    groundLow: "#4c2e6e",
    tree: "#402560",
    house: "#5f3d85",
    houseShade: "#4d2f70",
    board: "#7a559f",
    roof: "#38204f",
    window: "#ffdf94",
    pumpkin: "#ff9a4c",
    pumpkinShade: "#dd7434",
    pumpkinLit: "#ffc083",
    face: "#5a2c48",
    stem: "#6f8a55",
};

function drawSky(ctx: Ctx, { width: w, height: h, light }: SceneFrame, inks: typeof DARK, moonX: number, moonY: number, unit: number) {
    ctx.fillStyle = verticalFade(ctx, 0, h * 0.62, fade(inks.sky, light ? 0.25 : 0), fade(inks.sky, light ? 0.8 : 0.6));
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = verticalFade(ctx, h * 0.38, h * 0.7, fade(inks.horizon, 0), fade(inks.horizon, light ? 0.9 : 0.5));
    ctx.fillRect(0, h * 0.38, w, h * 0.62);
    glow(ctx, moonX, moonY, w * 0.36, fade(inks.sky, 0.55));
    if (!light) {
        const stars = Math.min(200, Math.round((w * h) / 10000));
        for (let i = 0; i < stars; i++) {
            const y = h * 0.55 * noise(i + 1000);
            oval(ctx, w * noise(i), y, (0.5 + noise(i + 2000) ** 2 * 1.5) * Math.max(unit, 0.5), fade(inks.star, 0.8 - (y / h) * 1.2));
        }
    }
    const radius = 122 * unit;
    glow(ctx, moonX, moonY, radius * 2.3, fade(inks.halo, light ? 0.75 : 0.55));
    oval(ctx, moonX, moonY, radius, inks.moon);
    for (const [x, y, size] of [[-0.48, -0.3, 0.18], [-0.12, -0.6, 0.1], [0.42, -0.42, 0.23], [0.1, -0.16, 0.12], [-0.6, 0.18, 0.12], [0.68, 0.1, 0.13]]) {
        oval(ctx, moonX + x * radius, moonY + y * radius, size * radius, fade(inks.crater, 0.4));
    }
    for (let i = 0; i < 9; i++) {
        const size = (80 + 100 * noise(i + 40)) * unit;
        oval(ctx, w * ((i + noise(i + 62)) / 9), h * (0.2 + 0.32 * noise(i + 80)), size, fade(inks.cloud, light ? 0.55 : 0.65), (3 + noise(i) * 5) * unit);
    }
    oval(ctx, moonX - radius * 0.7, moonY - radius * 0.12, radius * 1.1, fade(inks.cloud, 0.8), radius * 0.05);
    oval(ctx, moonX + radius * 0.75, moonY + radius * 0.14, radius * 0.95, fade(inks.cloud, 0.8), radius * 0.045);
}

/** A tall house where nothing is quite upright. */
function drawHouse(ctx: Ctx, x: number, y: number, unit: number, inks: typeof DARK) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(unit, unit);
    glow(ctx, 0, -50, 150, fade(inks.halo, 0.22));
    polygon(ctx, [8, -92, 4, -136, 18, -138, 22, -94], inks.houseShade);
    polygon(ctx, [1, -134, 3, -142, 21, -145, 21, -136], inks.roof);
    // Middle part, with a sagging roof.
    polygon(ctx, [-40, 10, -44, -66, 42, -72, 46, 10], inks.house);
    for (let row = 0; row < 7; row++) line(ctx, [-42, -56 + row * 9.5, 45, -60 + row * 10], fade(inks.board, 0.55), 1.2);
    polygon(ctx, [-56, -60, -30, -92, -4, -99, 26, -108, 58, -68, 30, -73, -10, -68], inks.roof);
    // The tall tower leans out, and the tip of its roof has bent over.
    polygon(ctx, [-66, 10, -76, -112, -36, -117, -28, 10], inks.houseShade);
    for (let row = 0; row < 11; row++) line(ctx, [-75 + row * 0.8, -102 + row * 10, -35 + row * 0.6, -106 + row * 10.4], fade(inks.board, 0.4), 1.2);
    polygon(ctx, [-90, -106, -72, -138, -60, -172, -40, -190, -28, -186, -40, -178, -42, -150, -22, -114, -54, -116], inks.roof);
    // A small turret hangs off the other side.
    polygon(ctx, [36, -52, 34, -118, 66, -114, 62, -54, 48, -40], inks.houseShade);
    polygon(ctx, [22, -114, 42, -142, 54, -168, 64, -172, 60, -146, 78, -108, 50, -115], inks.roof);
    polygon(ctx, [-20, 10, -21, -26, -14, -34, -6, -35, 1, -28, 3, 10], inks.roof);
    oval(ctx, -2, -10, 1.8, inks.window);
    polygon(ctx, [-30, 14, -27, 6, 10, 6, 14, 14], inks.houseShade);

    // Each lit window is a leaning four-sided shape.
    for (const [left, top, wide, tall, lean] of [
        [-62, -94, 16, 24, 2], [-58, -46, 15, 22, 3], [43, -100, 13, 20, -2], [14, -48, 18, 24, 2], [-14, -62, 12, 14, -2],
    ]) {
        const middleX = left + wide / 2;
        const middleY = top + tall / 2;
        glow(ctx, middleX, middleY, 30, fade(inks.window, 0.5));
        polygon(ctx, [left, top + lean, middleX, top - 5, left + wide, top - lean, left + wide + lean, top + tall, left + lean, top + tall + lean], inks.window);
        line(ctx, [middleX, top - 5, middleX + lean, top + tall + lean], inks.roof, 1.8);
        line(ctx, [left, middleY, left + wide + lean, middleY - lean], inks.roof, 1.8);
    }
    ctx.restore();
}

/** A pumpkin sitting on (x, y), `size` wide. Its face smiles. */
function drawPumpkin(ctx: Ctx, x: number, y: number, size: number, face: boolean, inks: typeof DARK) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 100, size / 100);
    glow(ctx, 0, -36, 120, fade(inks.halo, face ? 0.35 : 0.15));
    oval(ctx, 0, 0, 56, fade(inks.groundLow, 0.6), 7);
    polygon(ctx, [-6, -68, -9, -88, 3, -96, 9, -91, 3, -84, 8, -68], inks.stem);
    oval(ctx, -30, -36, 22, inks.pumpkinShade, 32);
    oval(ctx, 30, -36, 22, inks.pumpkinShade, 32);
    oval(ctx, -17, -37, 22, inks.pumpkin, 36);
    oval(ctx, 17, -37, 22, inks.pumpkin, 36);
    oval(ctx, 0, -37, 17, inks.pumpkinLit, 37);
    if (face) {
        polygon(ctx, [-26, -42, -17, -58, -8, -42], inks.face);
        polygon(ctx, [26, -42, 17, -58, 8, -42], inks.face);
        polygon(ctx, [-32, -31, -20, -26, -10, -24, -10, -18, 0, -18, 0, -23, 10, -24, 20, -26, 32, -31, 22, -13, 9, -6, -9, -6, -22, -13], inks.face);
    }
    ctx.restore();
}

/** Leaning pickets from one side of the frame, on the ground line. */
function drawFence(ctx: Ctx, from: number, to: number, ground: (x: number) => number, unit: number, ink: string, seed: number) {
    const gap = 17 * unit;
    const count = Math.max(1, Math.round((to - from) / gap));
    const tops: number[] = [];
    const lows: number[] = [];
    for (let i = 0; i <= count; i++) {
        const x = from + ((to - from) * i) / count;
        const y = ground(x) + 9 * unit;
        const tall = (34 + 12 * noise(seed + i)) * unit;
        const lean = (noise(seed + i + 40) - 0.5) * 11 * unit;
        const thick = 3.2 * unit;
        polygon(ctx, [x - thick, y, x + lean - thick, y - tall, x + lean, y - tall - 6 * unit, x + lean + thick, y - tall, x + thick, y], ink);
        tops.push(x + lean * 0.7, y - 27 * unit);
        lows.push(x + lean * 0.3, y - 12 * unit);
    }
    line(ctx, tops, ink, 2.6 * unit);
    line(ctx, lows, ink, 2.6 * unit);
}

function drawHorizon(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const inks = light ? LIGHT : DARK;
    const unit = unitOf(frame);
    const moonX = w * 0.815;
    const houseX = w * 0.8;

    drawSky(ctx, frame, inks, moonX, h * 0.4, unit);

    ridge(ctx, frame, (x) => h * (0.62 + 0.03 * Math.sin((x / w) * 8 + 4) + 0.016 * Math.sin((x / w) * 23)), inks.farHill);
    inks.hills.forEach((ink, layer) => {
        // The last hill rises under the house.
        const rise = layer === 2 ? 0.115 : 0;
        const top = (x: number) => h * (0.685 + layer * 0.07 + 0.026 * Math.sin((x / w) * (9 - layer) + layer * 2.2) + 0.01 * Math.cos((x / w) * 19 + layer)
            - rise * Math.exp(-(((x / w - 0.8) / 0.14) ** 2)));
        const size = (46 + layer * 22) * unit;
        const trees = Math.min(170, Math.round((w / size) * 1.35));
        for (let i = 0; i < trees; i++) {
            const seed = i * 9 + layer * 3000 + 30400;
            const x = ((i + noise(seed)) / trees) * w;
            if (noise(Math.floor((x / w) * 13) + layer * 40 + 30700) < 0.25) continue;
            if (layer > 0 && Math.abs(x - houseX) < 125 * unit) continue;
            bareTree(ctx, x, top(x) + size * 0.05, size * (0.7 + 0.6 * noise(seed + 2)), ink, seed, 0.6, 4);
        }
        ridge(ctx, frame, top, ink);
        // Still mist in the hollows.
        ctx.fillStyle = verticalFade(ctx, h * (0.72 + layer * 0.07), h * (0.84 + layer * 0.07), fade(inks.mist, 0), fade(inks.mist, light ? 0.4 : 0.2));
        ctx.fillRect(0, h * 0.7, w, h * 0.3);
        if (layer === 2) drawHouse(ctx, houseX, top(houseX) + 2 * unit, unit, inks);
    });

    const ground = (x: number) => h * (0.925 + 0.02 * Math.cos((x / w) * 6.28 + 3.3) + 0.006 * Math.sin((x / w) * 17));
    ridge(ctx, frame, ground, verticalFade(ctx, h * 0.89, h, inks.ground, inks.groundLow));

    for (const [x, y, size, seed] of [[0.165, 0.95, 190, 31012], [0.045, 0.985, 390, 31044], [0.982, 0.985, 285, 31083]]) {
        oval(ctx, w * x, h * y, size * 0.17 * unit, fade(inks.groundLow, 0.7), size * 0.025 * unit);
        bareTree(ctx, w * x, h * y, size * unit, inks.tree, seed, 0.75, 6);
    }
    drawFence(ctx, w * 0.085, w * 0.3, ground, unit, inks.tree, 31200);
    drawFence(ctx, w * 0.7, w * 0.93, ground, unit, inks.tree, 31300);
    for (const [x, y, size, face] of [
        [0.215, 0.965, 38, 0], [0.13, 0.98, 62, 1], [0.178, 0.988, 44, 1], [0.79, 0.965, 36, 0], [0.865, 0.985, 58, 1], [0.908, 0.978, 40, 0],
    ]) {
        drawPumpkin(ctx, w * x, h * y, size * unit, face === 1, inks);
    }
}

function drawAtmosphere(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const [lilac, violet, deep, orange, gold] = light
        ? ["#dcbcf0", "#bd92dc", "#a47fcb", "#ffb070", "#ffdcae"]
        : ["#a870c8", "#754b99", "#432762", "#ff8a3c", "#ffb35c"];
    const reach = Math.hypot(w, h);

    glow(ctx, w * 0.08, h * 0.1, reach * 0.45, fade(violet, light ? 0.5 : 0.6));
    glow(ctx, w * 0.6, h * 0.02, reach * 0.4, fade(deep, light ? 0.3 : 0.9));

    // Long slow folds, like cloth, with the glow rising from behind the lowest.
    const bands: [ink: string, opacity: number][] = [
        [violet, 0.6], [lilac, light ? 0.75 : 0.42], [deep, light ? 0.5 : 0.95], [violet, 0.55], [deep, light ? 0.45 : 0.9],
    ];
    bands.forEach(([ink, opacity], i) => {
        if (i === 3) {
            glow(ctx, w * 0.84, h * 0.86, reach * 0.4, fade(orange, light ? 0.85 : 0.8));
            glow(ctx, w * 0.88, h * 0.9, reach * 0.2, fade(gold, light ? 0.8 : 0.55));
            glow(ctx, w * 0.02, h * 0.7, reach * 0.22, fade(orange, light ? 0.5 : 0.35));
        }
        const y = i * 0.21;
        softBand(ctx, frame, [
            -w * 0.1, h * (0.3 + y), w * 0.36, h * (-0.24 + y), w * 0.56, h * (0.56 + y), w * 1.1, h * (0.04 + y),
        ], Math.min(w, h) * (0.31 + i * 0.025), ink, opacity);
    });
}

const FOG_BANKS = 9;

/** Wide, flat banks of fog that drift from side to side near the ground. */
function drawFog(ctx: Ctx, { width: w, height: h, light, time, amount }: MotionFrame): void {
    const ink = fade((light ? LIGHT : DARK).mist, (light ? 0.6 : 0.4) * strengthOf(amount));
    for (let i = 0; i < FOG_BANKS; i++) {
        ctx.save();
        ctx.translate(w * (noise(i) + 0.25 * Math.sin(time * 0.12 + i)), h * (0.54 + 0.4 * noise(i + 43)));
        ctx.scale(1, 0.16);
        glow(ctx, 0, 0, w * 0.34, ink);
        ctx.restore();
    }
}

/** Seconds of motion from one bat to the next, and for one to cross the frame. */
const BAT_EVERY = 21;
const BAT_CROSSES = 11;

function drawBat(ctx: Ctx, frame: MotionFrame): void {
    const { width: w, height: h, light, time } = frame;
    const flown = (time % BAT_EVERY) / BAT_CROSSES;
    if (flown >= 1) return;
    const size = Math.max(0.5, unitOf(frame));
    // It starts and ends with its wings outside the frame.
    const x = w + 24 * size - (w + 48 * size) * flown;
    const y = h * (0.46 - 0.26 * Math.sin(Math.PI * flown)) + 14 * size * Math.sin(flown * 22);
    const flap = 9 * Math.sin(time * 11);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    polygon(ctx, [
        0, 6, -10, 0, -22, flap, -15, -8 + flap, -4, -4, -2, -8, 2, -4, 14, -8 + flap, 22, flap, 9, 0,
    ], (light ? LIGHT : DARK).tree);
    ctx.restore();
}

export const halloween: SceneDefinition = {
    drawScene(ctx, style, frame) {
        if (style === "horizon") drawHorizon(ctx, frame);
        else drawAtmosphere(ctx, frame);
    },
    drawMotion(ctx, _style, frame) {
        drawFog(ctx, frame);
        drawBat(ctx, frame);
    },
};
