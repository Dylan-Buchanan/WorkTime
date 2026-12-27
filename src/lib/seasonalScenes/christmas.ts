import type { MotionFrame, SceneDefinition, SceneFrame } from ".";
import { fade, fallingSnow, glow, line, noise, oval, pine, polygon, ridge, softBand, strengthOf, twinkle, unitOf, verticalFade } from "./draw";

type Ctx = CanvasRenderingContext2D;

const DARK = {
    sky: "#23614f",
    skyLow: "#4f9a83",
    aurora: "#9fd8c4",
    star: "#f4fbff",
    moon: "#fff6dd",
    halo: "#ffd27a",
    farHill: "#3a7a69",
    hills: ["#2b6656", "#1d5044"],
    snow: "#d3e8e6",
    snowMid: "#8fbfb6",
    snowLow: "#4f8a80",
    tree: "#17493b",
    treeShade: "#0c2f27",
    treeSnow: "#e6f3f2",
    walls: ["#8f3a4e", "#2e6a5c", "#b98a5a", "#5a4358"],
    wallShade: "#33242e",
    roof: "#f0f8f8",
    door: "#2b1a22",
    window: "#ffd27a",
    cord: "#0a231d",
    lights: ["#ffd27a", "#ff7f9d", "#f4fbff", "#8ff0c4"],
    shine: "#fff3cf",
    flake: "#ffffff",
};

const LIGHT: typeof DARK = {
    sky: "#9fd8c4",
    skyLow: "#fff0cf",
    aurora: "#ffffff",
    star: "#ffffff",
    moon: "#fffbea",
    halo: "#ffdc94",
    farHill: "#b9ded1",
    hills: ["#9acbb9", "#74b09b"],
    snow: "#ffffff",
    snowMid: "#e8f5f1",
    snowLow: "#bfe0d6",
    tree: "#2f7a62",
    treeShade: "#23614f",
    treeSnow: "#ffffff",
    walls: ["#d8587e", "#4f9a83", "#eec48c", "#a87a8c"],
    wallShade: "#6e4a56",
    roof: "#ffffff",
    door: "#6b3346",
    window: "#ffd98c",
    cord: "#1b4a3c",
    lights: ["#ffc24f", "#d8587e", "#fffdf2", "#7fe0b8"],
    shine: "#ffffff",
    flake: "#7fb8a8",
};

interface Spot {
    x: number;
    y: number;
    size: number;
}

export interface StringLight {
    x: number;
    y: number;
    radius: number;
    /** Which of the four light colours it has. */
    ink: number;
}

export interface LightString {
    /** The cord, as x and y in turn. */
    cord: number[];
    lights: StringLight[];
}

/** The snowy rise the village stands on. */
const villageHill = ({ width: w, height: h }: SceneFrame) => (x: number) =>
    h * (0.875 - 0.062 * Math.exp(-(((x / w - 0.82) / 0.2) ** 2)) + 0.012 * Math.sin((x / w) * 7 + 1));

/** The pines that carry string lights, back to front. None stands in front of another. */
function litPines(frame: SceneFrame): Spot[] {
    const { width: w, height: h } = frame;
    const unit = unitOf(frame);
    return [
        { x: w * 0.79, y: villageHill(frame)(w * 0.79) + 13 * unit, size: 128 * unit },
        { x: w * 0.238, y: h * 0.945, size: 118 * unit },
        { x: w * 0.162, y: h * 0.962, size: 186 * unit },
        { x: w * 0.048, y: h * 0.985, size: 300 * unit },
        { x: w * 0.968, y: h * 0.985, size: 236 * unit },
    ];
}

/** A cord that hangs between two points, with lights along it. */
function hang(fromX: number, fromY: number, toX: number, toY: number, sag: number, count: number, radius: number, seed: number): LightString {
    const at = (t: number) => [fromX + (toX - fromX) * t, fromY + (toY - fromY) * t + sag * 4 * t * (1 - t)] as const;
    return {
        cord: Array.from({ length: 13 }, (_, i) => at(i / 12)).flat(),
        lights: Array.from({ length: count }, (_, i) => {
            const [x, y] = at((i + 0.5) / count);
            return { x, y: y + radius * 0.8, radius, ink: (i + seed) % 4 };
        }),
    };
}

/** Every string of lights in the Horizon: round the pines, and between the village lamp posts. */
export function christmasLightStrings(frame: SceneFrame): LightString[] {
    const unit = unitOf(frame);
    const strings = litPines(frame).flatMap(({ x, y, size }, tree) => {
        const part = size / 100;
        // Follows the five tiers that pine() draws, from the lowest up.
        return [0, 1, 2, 3].map((tier) => {
            const reach = (27 - tier * 4.6) * 0.72;
            const base = -12 - tier * 15.5;
            const tilt = tier % 2 ? 2.5 : -2.5;
            return hang(x - reach * part, y + (base - tilt) * part, x + reach * part, y + (base + tilt) * part,
                4.5 * part, 7 - tier, Math.max(1.35 * part, 1.5 * unit), tree + tier * 3);
        });
    });
    const posts = lampPosts(frame);
    for (let i = 1; i < posts.length; i++) {
        const [from, to] = [posts[i - 1], posts[i]];
        strings.push(hang(from.x, from.y - from.size, to.x, to.y - to.size, 11 * unit, 7, 2 * unit, i));
    }
    return strings;
}

/** One light. `brightness` runs from 0 for out to 1 for as bright as the still Scene. */
export function drawStringLight(ctx: Ctx, { x, y, radius, ink }: StringLight, light: boolean, brightness = 1): void {
    const colour = (light ? LIGHT : DARK).lights[ink];
    glow(ctx, x, y, radius * 5, fade(colour, (light ? 0.5 : 0.6) * brightness));
    oval(ctx, x, y, radius, fade(colour, 0.35 + 0.65 * brightness));
}

function lampPosts(frame: SceneFrame): Spot[] {
    const unit = unitOf(frame);
    const hill = villageHill(frame);
    return [-122, -61, 0, 61, 122].map((across) => {
        const x = frame.width * 0.8 + across * unit;
        return { x, y: hill(x) + 30 * unit, size: 36 * unit };
    });
}

interface House extends Spot {
    wide: number;
    tall: number;
    wall: number;
}

/** The village houses, back to front. Their width and height are in parts of `size`. */
function villageHouses(frame: SceneFrame): House[] {
    const unit = unitOf(frame);
    const hill = villageHill(frame);
    return ([
        [-76, -9, 34, 48, 3], [38, -11, 38, 56, 1], [84, -7, 32, 40, 2], [-110, 5, 42, 34, 2], [-54, 9, 40, 40, 0], [30, 8, 44, 34, 3], [72, 9, 40, 44, 0], [112, 7, 32, 32, 1],
    ] as const).map(([across, down, wide, tall, wall]) => {
        const x = frame.width * 0.8 + across * unit;
        return { x, y: hill(x) + down * unit, size: unit, wide, tall, wall };
    });
}

export interface VillageWindow {
    /** The middle of the window. */
    x: number;
    y: number;
    width: number;
    height: number;
}

const windowsOf = ({ x, y, size, wide, tall }: House): VillageWindow[] =>
    (tall > 42 ? [[-0.25, 0.72], [0.25, 0.72], [-0.25, 0.3]] : [[-0.25, 0.5], [0.25, 0.5]]).map(([across, up]) => ({
        x: x + across * wide * size, y: y - up * tall * size, width: 7 * size, height: 9 * size,
    }));

/** Every lit window in the village. A few stand behind a nearer house. */
export function christmasWindows(frame: SceneFrame): VillageWindow[] {
    return villageHouses(frame).flatMap(windowsOf);
}

/** The windows that no nearer house and no village pine covers. */
function openWindows(frame: SceneFrame): VillageWindow[] {
    const houses = villageHouses(frame);
    const [pineInFront] = litPines(frame);
    return houses.flatMap((house, i) => windowsOf(house).filter(({ x, y }) => {
        const behindPine = y < pineInFront.y
            && Math.abs(x - pineInFront.x) < 0.27 * (pineInFront.size - (pineInFront.y - y));
        return !behindPine && !houses.slice(i + 1).some((near) => {
            const up = (near.y - y) / near.size;
            const peak = near.tall + near.wide * 0.52;
            const half = (near.wide / 2) * Math.min(1, (peak - up) / (peak - near.tall));
            return up > -4 && Math.abs(x - near.x) / near.size < half;
        });
    }));
}

function drawHouse(ctx: Ctx, house: House, inks: typeof DARK) {
    const { x, y, size, wide, tall, wall } = house;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    const half = wide / 2;
    const peak = tall + wide * 0.52;
    polygon(ctx, [half * 0.35, -tall, half * 0.35, -peak - 3, half * 0.7, -peak - 3, half * 0.7, -tall], inks.wallShade);
    polygon(ctx, [half * 0.27, -peak - 3, half * 0.27, -peak - 7, half * 0.78, -peak - 7, half * 0.78, -peak - 3], inks.roof);
    polygon(ctx, [-half, 4, -half, -tall, 0, -peak, half, -tall, half, 4], inks.walls[wall]);
    polygon(ctx, [-half, 4, -half, -tall, 0, -peak, -half * 0.55, -tall, -half * 0.72, 4], fade(inks.wallShade, 0.28));
    polygon(ctx, [-half - 6, -tall + 3, 0, -peak - 7, half + 6, -tall + 3, half + 2, -tall + 6, 0, -peak + 3, -half - 2, -tall + 6], inks.roof);
    const doorX = tall > 42 ? wide * 0.22 : 0;
    polygon(ctx, [doorX - 4, 4, doorX - 4, -13, doorX, -16, doorX + 4, -13, doorX + 4, 4], inks.door);
    ctx.restore();
    for (const pane of windowsOf(house)) {
        glow(ctx, pane.x, pane.y, 19 * size, fade(inks.window, 0.55));
        const [left, top] = [pane.x - pane.width / 2, pane.y - pane.height / 2];
        ctx.fillStyle = inks.window;
        ctx.fillRect(left, top, pane.width, pane.height);
        line(ctx, [pane.x, top, pane.x, top + pane.height], inks.wallShade, size);
        line(ctx, [left, pane.y, left + pane.width, pane.y], inks.wallShade, size);
    }
    oval(ctx, x, y + 5 * size, wide * 0.62 * size, inks.snow, 3.5 * size);
}

function drawSky(ctx: Ctx, frame: SceneFrame, inks: typeof DARK, moonX: number, moonY: number, unit: number) {
    const { width: w, height: h, light } = frame;
    ctx.fillStyle = verticalFade(ctx, 0, h * 0.62, fade(inks.sky, light ? 0.75 : 0.1), fade(inks.sky, light ? 0.5 : 0.75));
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = verticalFade(ctx, h * 0.36, h * 0.72, fade(inks.skyLow, 0), fade(inks.skyLow, light ? 0.95 : 0.55));
    ctx.fillRect(0, h * 0.36, w, h * 0.64);
    // Northern lights in the dark, and high thin cloud by day.
    const tall = Math.min(w, h);
    softBand(ctx, frame, [-w * 0.1, h * 0.42, w * 0.3, h * 0.02, w * 0.62, h * 0.52, w * 1.1, h * 0.06], tall * 0.24, inks.aurora, light ? 0.6 : 0.34);
    softBand(ctx, frame, [-w * 0.1, h * 0.2, w * 0.35, h * 0.34, w * 0.7, -h * 0.06, w * 1.1, h * 0.3], tall * 0.16, inks.aurora, light ? 0.45 : 0.2);

    if (!light) {
        const stars = Math.min(300, Math.round((w * h) / 7500));
        for (let i = 0; i < stars; i++) {
            const x = w * noise(i + 50000);
            const y = h * 0.6 * noise(i + 51000);
            const size = (0.5 + noise(i + 52000) ** 3 * 1.9) * Math.max(unit, 0.5);
            oval(ctx, x, y, size, fade(inks.star, 0.4 + noise(i + 53000) * 0.5));
            if (i % 14 === 0) glow(ctx, x, y, 13 * unit, fade(inks.star, 0.25));
        }
    }
    const radius = 44 * unit;
    glow(ctx, moonX, moonY, w * 0.3, fade(inks.halo, light ? 0.55 : 0.2));
    glow(ctx, moonX, moonY, radius * 3.2, fade(inks.halo, 0.6));
    oval(ctx, moonX, moonY, radius, inks.moon);
}

function drawHorizon(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const inks = light ? LIGHT : DARK;
    const unit = unitOf(frame);

    drawSky(ctx, frame, inks, w * 0.17, h * 0.3, unit);

    // Deep woods on low, round hills.
    ridge(ctx, frame, (x) => h * (0.61 + 0.026 * Math.sin((x / w) * 7 + 5) + 0.012 * Math.sin((x / w) * 16)), inks.farHill);
    inks.hills.forEach((ink, layer) => {
        const top = (x: number) => h * (0.7 + layer * 0.075 + 0.026 * Math.sin((x / w) * (8 - layer * 2) + 1.2 + layer * 2.7) + 0.008 * Math.cos((x / w) * 19));
        const size = (40 + layer * 22) * unit;
        const trees = Math.min(300, Math.round((w / size) * 3));
        for (let i = 0; i < trees; i++) {
            const seed = i * 7 + layer * 3000 + 54000;
            const x = ((i + noise(seed)) / trees) * w;
            pine(ctx, x, top(x) + size * 0.2, size * (0.7 + 0.7 * noise(seed + 1)), { tree: ink });
        }
        ridge(ctx, frame, top, ink);
        ctx.fillStyle = verticalFade(ctx, h * (0.7 + layer * 0.075), h * (0.84 + layer * 0.075), fade(inks.skyLow, 0), fade(inks.skyLow, light ? 0.5 : 0.3));
        ctx.fillRect(0, h * 0.7, w, h * 0.3);
    });

    const hill = villageHill(frame);
    const dressed = { tree: inks.tree, shade: inks.treeShade, snow: inks.treeSnow };
    const [villagePine, ...nearPines] = litPines(frame);
    for (const [x, size] of [[0.655, 74], [0.685, 96], [0.915, 104], [0.94, 80], [0.3, 62], [0.325, 84]]) {
        pine(ctx, w * x, hill(w * x) + 6 * unit, size * unit, dressed);
    }
    ridge(ctx, frame, hill, verticalFade(ctx, h * 0.8, h * 0.95, inks.snow, inks.snowMid));
    glow(ctx, w * 0.8, hill(w * 0.8), 190 * unit, fade(inks.window, light ? 0.3 : 0.32));
    for (const house of villageHouses(frame)) drawHouse(ctx, house, inks);
    pine(ctx, villagePine.x, villagePine.y, villagePine.size, dressed);
    for (const { x, y, size } of lampPosts(frame)) {
        line(ctx, [x, y, x, y - size], inks.door, 2.2 * unit);
        oval(ctx, x, y, 7 * unit, inks.snow, 2.2 * unit);
    }

    const ground = (x: number) => h * (0.945 + 0.014 * Math.cos((x / w) * 6.28 + 2.4) + 0.004 * Math.sin((x / w) * 15));
    ridge(ctx, frame, ground, verticalFade(ctx, h * 0.92, h, inks.snow, inks.snowLow));
    for (const { x, y, size } of nearPines) {
        oval(ctx, x, y, size * 0.28, fade(inks.snowLow, 0.8), size * 0.03);
        glow(ctx, x, y - size * 0.4, size * 0.7, fade(inks.window, light ? 0.18 : 0.16));
        pine(ctx, x, y, size, dressed);
    }
    for (const { cord, lights } of christmasLightStrings(frame)) {
        line(ctx, cord, inks.cord, Math.max(0.6, unit));
        for (const bulb of lights) drawStringLight(ctx, bulb, light);
    }
}

export interface SoftGlow {
    x: number;
    y: number;
    radius: number;
    ink: string;
    opacity: number;
}

/** The large berry and warm gold glows in the Atmosphere. */
export function christmasGlows({ width: w, height: h, light }: SceneFrame): SoftGlow[] {
    const reach = Math.hypot(w, h);
    const [berry, gold] = light ? ["#f0a0b6", "#ffd98f"] : ["#d8587e", "#ffd27a"];
    return ([
        [0.12, 0.2, 0.2, gold, 0.6], [0.9, 0.16, 0.17, berry, 0.6], [0.05, 0.72, 0.17, berry, 0.55], [0.93, 0.72, 0.23, gold, 0.6],
        [0.3, 0.95, 0.14, gold, 0.4], [0.7, 0.97, 0.13, berry, 0.45],
    ] as const).map(([x, y, radius, ink, opacity]) => ({ x: x * w, y: y * h, radius: radius * reach, ink, opacity }));
}

function drawAtmosphere(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const [mint, pineInk, deep, snow] = light
        ? ["#9fd8c4", "#6fb8a0", "#8ecbb6", "#ffffff"]
        : ["#4f9a83", "#23614f", "#174a3c", "#cfe8e4"];
    const reach = Math.hypot(w, h);

    glow(ctx, w * 0.5, h * 0.05, reach * 0.45, fade(pineInk, light ? 0.45 : 0.8));
    glow(ctx, w * 0.5, h * 1.05, reach * 0.5, fade(deep, light ? 0.6 : 0.9));

    // Falling folds of pine, with snow lying between them.
    const bands: [ink: string, opacity: number][] = [
        [pineInk, light ? 0.55 : 0.85], [snow, light ? 0.95 : 0.3], [mint, light ? 0.6 : 0.5], [snow, light ? 0.9 : 0.24],
    ];
    bands.forEach(([ink, opacity], i) => {
        const y = i * 0.27;
        softBand(ctx, frame, [
            -w * 0.1, h * (-0.12 + y), w * 0.3, h * (0.44 + y), w * 0.7, h * (-0.2 + y), w * 1.1, h * (0.32 + y),
        ], Math.min(w, h) * 0.38, ink, opacity);
    });
    for (const { x, y, radius, ink, opacity } of christmasGlows(frame)) glow(ctx, x, y, radius, fade(ink, opacity));
}

/**
 * Lights the still bulbs and windows further, then lets them settle back. The
 * still Scene shows below, so this only ever adds light.
 */
function drawTwinkles(ctx: Ctx, frame: MotionFrame): void {
    const { light, time, amount } = frame;
    const inks = light ? LIGHT : DARK;
    const strength = strengthOf(amount);
    christmasLightStrings(frame).flatMap(({ lights }) => lights).forEach(({ x, y, radius, ink }, i) => {
        const brightness = twinkle(time, i + 57000) * strength;
        glow(ctx, x, y, radius * 6.5, fade(inks.lights[ink], 0.75 * brightness));
        oval(ctx, x, y, radius, fade(inks.shine, 0.85 * brightness));
    });
    openWindows(frame).forEach(({ x, y, height }, i) => {
        glow(ctx, x, y, height * 2.2, fade(inks.window, 0.75 * twinkle(time, i + 58000) * strength));
    });
}

function drawGlowMotion(ctx: Ctx, frame: MotionFrame): void {
    christmasGlows(frame).forEach(({ x, y, radius, ink, opacity }, i) => {
        glow(ctx, x, y, radius, fade(ink, opacity * twinkle(frame.time, i + 59000) * strengthOf(frame.amount)));
    });
}

export const christmas: SceneDefinition = {
    drawScene(ctx, style, frame) {
        if (style === "horizon") drawHorizon(ctx, frame);
        else drawAtmosphere(ctx, frame);
    },
    drawMotion(ctx, style, frame) {
        if (style === "horizon") drawTwinkles(ctx, frame);
        else drawGlowMotion(ctx, frame);
        fallingSnow(ctx, frame, 80, (frame.light ? LIGHT : DARK).flake);
    },
};
