import type { MotionFrame, SceneDefinition, SceneFrame } from ".";
import { bareTree, fade, fallingPieces, glow, line, noise, oval, polygon, ridge, softBand, strengthOf, unitOf, verticalFade } from "./draw";

type Ctx = CanvasRenderingContext2D;

const DARK = {
    sky: "#4d3468",
    skyLow: "#a65f58",
    star: "#ffeccb",
    sun: "#ffd58a",
    halo: "#e9a24a",
    cloud: "#92627a",
    farHill: "#3d5a60",
    hills: ["#4d4a55", "#6b4a48"],
    hillsLow: ["#41404c", "#4c343e"],
    furrow: "#c08d4e",
    hedge: "#2a1826",
    field: "#a87a3d",
    fieldLow: "#4a2d2a",
    bale: "#c2954f",
    baleShade: "#7a5138",
    wall: "#7c3f3c",
    wallShade: "#54292f",
    roof: "#33202e",
    trim: "#d9b98c",
    silo: "#6f6468",
    siloShade: "#4c444d",
    window: "#ffd584",
    stalks: ["#8a6235", "#a87a3d", "#c4934a", "#dcae5e"],
    ears: ["#a87a3d", "#c4934a", "#e0b05c", "#f3cd80"],
    leaves: ["#e0803c", "#e9b95a", "#b5523a"],
};

const LIGHT: typeof DARK = {
    sky: "#a9cfcb",
    skyLow: "#ffe9b8",
    star: "#ffffff",
    sun: "#fff8dc",
    halo: "#ffd986",
    cloud: "#ffffff",
    farHill: "#a5c4bd",
    hills: ["#c3cda6", "#dcc48a"],
    hillsLow: ["#aebd98", "#c9a868"],
    furrow: "#a8834e",
    hedge: "#6e4a4e",
    field: "#e6bd68",
    fieldLow: "#b98544",
    bale: "#e8c478",
    baleShade: "#b98b4e",
    wall: "#a9554a",
    wallShade: "#86403f",
    roof: "#5c4350",
    trim: "#fff3dc",
    silo: "#d5cfc6",
    siloShade: "#aea9a6",
    window: "#ffe9ae",
    stalks: ["#c9984e", "#d2a354", "#dcae5a", "#e5b95f"],
    ears: ["#d9aa5b", "#e6bd68", "#f1cd7c", "#fbe09a"],
    leaves: ["#c9693c", "#d9973a", "#a9554a"],
};

export interface WheatStalk {
    /** The foot of the stalk. */
    x: number;
    y: number;
    height: number;
    /** How far the ear leans to the side when the air is still. */
    lean: number;
    /** 0 for the furthest row, up to 3 for the nearest. */
    row: number;
}

const WHEAT_ROWS = 4;

/** Every stalk of wheat in the Horizon, back to front. */
export function thanksgivingWheat(frame: SceneFrame): WheatStalk[] {
    const { width: w, height: h } = frame;
    const unit = unitOf(frame);
    const stalks: WheatStalk[] = [];
    for (let row = 0; row < WHEAT_ROWS; row++) {
        const gap = (6.5 + row * 2.2) * unit;
        const count = Math.min(420, Math.ceil(w / gap));
        for (let i = 0; i < count; i++) {
            const seed = i * 5 + row * 4000 + 40000;
            const x = ((i + noise(seed)) / count) * w;
            // Taller at the sides, so the field frames the timer column.
            const side = Math.abs((2 * x) / w - 1) ** 2.5;
            stalks.push({
                x,
                y: h * (0.915 + row * 0.034) + 4 * unit * noise(seed + 1),
                height: (30 + row * 13 + side * (12 + row * 16)) * (0.8 + 0.35 * noise(seed + 2)) * unit,
                lean: (2 + row * 2 + 6 * (noise(seed + 3) - 0.35)) * unit,
                row,
            });
        }
    }
    return stalks;
}

/** Where the ear of a stalk starts and ends. `sway` moves its tip and neck sideways, in pixels. */
function earOf({ x, y, height, lean }: WheatStalk, sway: number) {
    const across = lean + sway;
    const [neckX, neckY, tipX, tipY] = [x + across * 0.6, y - height * 0.72, x + across * 1.5, y - height];
    return { neckX, neckY, tipX, tipY, angle: Math.atan2(tipY - neckY, tipX - neckX) };
}

function traceStem(ctx: Ctx, stalk: WheatStalk, sway: number): void {
    const { x, y, height } = stalk;
    const { neckX, neckY } = earOf(stalk, sway);
    const thick = height * 0.013;
    ctx.moveTo(x - thick, y);
    ctx.quadraticCurveTo(x - thick, y - height * 0.4, neckX - thick * 0.7, neckY);
    ctx.lineTo(neckX + thick * 0.7, neckY);
    ctx.quadraticCurveTo(x + thick, y - height * 0.4, x + thick, y);
}

/** Pairs of grains up the ear, then one at the tip. */
function drawEar(ctx: Ctx, stalk: WheatStalk, ink: string, sway: number): void {
    const { neckX, neckY, tipX, tipY, angle } = earOf(stalk, sway);
    const grain = stalk.height * 0.052;
    ctx.fillStyle = ink;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
        const along = i / 4;
        for (const side of [-1, 1]) {
            const grainX = neckX + (tipX - neckX) * along - Math.sin(angle) * side * grain * 0.42;
            const grainY = neckY + (tipY - neckY) * along + Math.cos(angle) * side * grain * 0.42;
            const turn = angle + side * 0.42;
            ctx.moveTo(grainX + Math.cos(turn) * grain, grainY + Math.sin(turn) * grain);
            ctx.ellipse(grainX, grainY, grain, grain * 0.42, turn, 0, Math.PI * 2);
        }
    }
    ctx.moveTo(tipX + Math.cos(angle) * grain, tipY + Math.sin(angle) * grain);
    ctx.ellipse(tipX, tipY, grain, grain * 0.4, angle, 0, Math.PI * 2);
    ctx.fill();
}

/** One stalk. `sway` moves its ear sideways, in pixels, and leaves its foot in place. */
export function drawWheatStalk(ctx: Ctx, stalk: WheatStalk, light: boolean, sway = 0): void {
    const inks = light ? LIGHT : DARK;
    ctx.fillStyle = inks.stalks[stalk.row];
    ctx.beginPath();
    traceStem(ctx, stalk, sway);
    ctx.fill();
    drawEar(ctx, stalk, inks.ears[stalk.row], sway);
}

function drawSky(ctx: Ctx, { width: w, height: h, light }: SceneFrame, inks: typeof DARK, sunX: number, sunY: number, unit: number) {
    ctx.fillStyle = verticalFade(ctx, 0, h * 0.5, fade(inks.sky, light ? 0.75 : 0.35), fade(inks.sky, light ? 0.55 : 0.85));
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = verticalFade(ctx, h * 0.26, h * 0.64, fade(inks.skyLow, 0), fade(inks.skyLow, light ? 1 : 0.75));
    ctx.fillRect(0, h * 0.26, w, h * 0.74);
    if (!light) {
        const stars = Math.min(170, Math.round((w * h) / 11000));
        for (let i = 0; i < stars; i++) {
            const y = h * 0.42 * noise(i + 1000);
            oval(ctx, w * noise(i), y, (0.5 + noise(i + 2000) * 1.1) * Math.max(unit, 0.5), fade(inks.star, 0.8 - (y / h) * 1.7));
        }
    }
    const radius = 70 * unit;
    glow(ctx, sunX, sunY, w * 0.42, fade(inks.halo, light ? 0.6 : 0.5));
    glow(ctx, sunX, sunY, radius * 2.8, fade(inks.halo, 0.7));
    oval(ctx, sunX, sunY, radius, inks.sun);
    // High, thin cloud in rows.
    for (let i = 0; i < 13; i++) {
        const size = (50 + 90 * noise(i + 40)) * unit;
        oval(ctx, w * ((i + noise(i + 60)) / 13), h * (0.12 + 0.3 * noise(i + 84)), size, fade(inks.cloud, light ? 0.55 : 0.4), (2.5 + noise(i) * 4) * unit);
    }
}

function drawBarn(ctx: Ctx, x: number, y: number, unit: number, inks: typeof DARK) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(unit, unit);
    // Silo.
    polygon(ctx, [66, 6, 66, -112, 98, -112, 98, 6], inks.silo);
    polygon(ctx, [66, 6, 66, -112, 77, -112, 77, 6], inks.siloShade);
    oval(ctx, 82, -112, 16, inks.roof, 15);
    for (let ring = 0; ring < 5; ring++) line(ctx, [66, -92 + ring * 21, 98, -92 + ring * 21], fade(inks.siloShade, 0.8), 1.5);
    // The long side, then the front with its double-pitched roof.
    polygon(ctx, [-8, 6, -8, -56, 78, -56, 78, 6], inks.wallShade);
    for (let board = 0; board < 8; board++) line(ctx, [2 + board * 10, -54, 2 + board * 10, 6], fade(inks.roof, 0.35), 1.2);
    polygon(ctx, [-38, -104, 48, -104, 72, -84, 84, -52, 0, -52, -14, -84], inks.roof);
    polygon(ctx, [-76, 6, -76, -54, -62, -84, -38, -102, -14, -84, 0, -54, 0, 6], inks.wall);
    for (let board = 0; board < 7; board++) line(ctx, [-66 + board * 9.5, -78, -66 + board * 9.5, 6], fade(inks.wallShade, 0.55), 1.2);
    line(ctx, [-82, -50, -65, -86, -38, -106, -11, -86, 6, -50], inks.trim, 4);
    // Hay loft, lit from inside.
    glow(ctx, -38, -70, 42, fade(inks.window, 0.5));
    polygon(ctx, [-47, -60, -47, -78, -38, -85, -29, -78, -29, -60], inks.window);
    line(ctx, [-38, -85, -38, -60], inks.trim, 2);
    line(ctx, [-47, -60, -47, -78, -38, -85, -29, -78, -29, -60, -47, -60], inks.trim, 2);
    // Double doors with crossed boards.
    polygon(ctx, [-60, 6, -60, -40, -16, -40, -16, 6], inks.wallShade);
    for (const left of [-60, -38]) {
        line(ctx, [left, 6, left, -40, left + 22, -40, left + 22, 6], inks.trim, 2.4);
        line(ctx, [left, 5, left + 22, -39], inks.trim, 2);
        line(ctx, [left, -39, left + 22, 5], inks.trim, 2);
    }
    for (const left of [18, 46]) {
        glow(ctx, left + 6, -24, 26, fade(inks.window, 0.5));
        polygon(ctx, [left, -16, left, -32, left + 12, -32, left + 12, -16], inks.window);
        line(ctx, [left, -24, left + 12, -24], inks.wallShade, 1.4);
        line(ctx, [left + 6, -32, left + 6, -16], inks.wallShade, 1.4);
    }
    ctx.restore();
}

function drawBale(ctx: Ctx, x: number, y: number, size: number, inks: typeof DARK) {
    oval(ctx, x + size * 0.1, y, size * 0.75, fade(inks.fieldLow, 0.45), size * 0.1);
    oval(ctx, x + size * 0.3, y - size * 0.46, size * 0.42, inks.baleShade, size * 0.48);
    polygon(ctx, [x, y - size * 0.95, x + size * 0.3, y - size * 0.94, x + size * 0.3, y + size * 0.02, x, y + size * 0.03], inks.baleShade);
    oval(ctx, x, y - size * 0.46, size * 0.43, inks.bale, size * 0.49);
    for (const ring of [0.32, 0.21, 0.1]) {
        oval(ctx, x, y - size * 0.46, size * ring, inks.baleShade, size * ring * 1.12);
        oval(ctx, x, y - size * 0.46, size * (ring - 0.03), inks.bale, size * (ring - 0.03) * 1.12);
    }
}

/** Everything in the Horizon behind the stalks of wheat. */
function drawFarm(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const inks = light ? LIGHT : DARK;
    const unit = unitOf(frame);
    const sunX = w * 0.17;
    const barnX = w * 0.82;

    // At night only the last of the sun is left.
    drawSky(ctx, frame, inks, sunX, h * (light ? 0.555 : 0.6), unit);

    ridge(ctx, frame, (x) => h * (0.605 + 0.016 * Math.sin((x / w) * 6 + 2.2) + 0.008 * Math.sin((x / w) * 15)), inks.farHill);
    const slopes = [
        (x: number) => h * (0.66 + 0.02 * Math.sin((x / w) * 5.4 + 0.4) + 0.006 * Math.sin((x / w) * 13)),
        (x: number) => h * (0.755 - 0.022 * Math.sin((x / w) * 5.2 + 2.6) + 0.005 * Math.cos((x / w) * 12)),
    ];
    slopes.forEach((top, layer) => {
        ctx.fillStyle = verticalFade(ctx, h * (0.56 + layer * 0.08), h * (0.68 + layer * 0.08), fade(inks.skyLow, 0), fade(inks.skyLow, light ? 0.45 : 0.25));
        ctx.fillRect(0, h * 0.56, w, h * 0.44);
        // A hedgerow of small bare trees and thorn along each field edge.
        const size = (30 + layer * 26) * unit;
        const shrubs = Math.min(260, Math.round((w / size) * 2.4));
        for (let i = 0; i < shrubs; i++) {
            const seed = i * 9 + layer * 4000 + 45000;
            const x = ((i + noise(seed)) / shrubs) * w;
            if (noise(Math.floor((x / w) * 18) + layer * 40 + 45700) < 0.18) continue;
            if (layer === 1 && Math.abs(x - barnX) < 95 * unit) continue;
            const tall = noise(seed + 3) < 0.2 ? 1.6 : 0.55 + 0.4 * noise(seed + 2);
            bareTree(ctx, x, top(x) + size * 0.04, size * tall, layer ? inks.hedge : fade(inks.hedge, light ? 0.5 : 0.75), seed, 0.35, 4);
        }
        ridge(ctx, frame, top, verticalFade(ctx, h * (0.64 + layer * 0.09), h * (0.77 + layer * 0.09), inks.hills[layer], inks.hillsLow[layer]));
        // Furrows run to one point far away.
        const rows = Math.min(90, Math.round(w / (34 * unit)));
        for (let i = 0; i < rows; i++) {
            const foot = ((i + 0.5) / rows) * w * 1.8 - w * 0.4;
            const head = w * 0.5 + (foot - w * 0.5) * 0.62;
            const start = Math.min(w, Math.max(0, head));
            line(ctx, [start, top(start) + 3 * unit, foot + (start - head), h * (0.78 + layer * 0.1)], fade(inks.furrow, 0.24), (1 + layer * 0.8) * unit);
        }
    });

    drawBarn(ctx, barnX, slopes[1](barnX) + 16 * unit, unit, inks);
    for (const [x, down, size] of [[0.285, 0.05, 25], [0.1, 0.045, 31], [0.195, 0.07, 39], [0.69, 0.06, 32]]) {
        drawBale(ctx, w * x, slopes[1](w * x) + h * down, size * unit, inks);
    }

    // The wheat field, with the far part drawn as a mass of ears.
    const edge = (x: number) => h * (0.868 + 0.008 * Math.sin((x / w) * 8 + 1));
    ridge(ctx, frame, edge, verticalFade(ctx, h * 0.86, h, inks.field, inks.fieldLow));
    const ears = Math.min(1500, Math.round(w / (1.5 * unit)));
    for (let i = 0; i < ears; i++) {
        const x = ((i + noise(i + 47000)) / ears) * w;
        const down = noise(i + 48000);
        oval(ctx, x, edge(x) + (down * 34 - 3) * unit, (0.9 + down * 0.7) * unit, inks.ears[i % 3], (3.5 + down * 3) * unit, 0.25);
    }
}

function drawHorizon(ctx: Ctx, frame: SceneFrame): void {
    drawFarm(ctx, frame);
    for (const stalk of thanksgivingWheat(frame)) drawWheatStalk(ctx, stalk, frame.light);
}

function drawAtmosphere(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const [wheat, gold, fig, teal, clay] = light
        ? ["#f3d9a0", "#e9c274", "#b58a9b", "#9cc4bf", "#d9ab86"]
        : ["#cfa45c", "#e9b95a", "#5a3350", "#3c6b70", "#8a5a4a"];
    const reach = Math.hypot(w, h);

    glow(ctx, w * 0.96, h * 0.42, reach * 0.36, fade(gold, light ? 0.8 : 0.45));
    glow(ctx, w * 0.12, h * 0.06, reach * 0.42, fade(teal, light ? 0.75 : 0.75));
    glow(ctx, w * 0.1, h * 1, reach * 0.45, fade(fig, light ? 0.5 : 0.9));

    // Bands that open out from the right, like fields seen from low down.
    const bands: [ink: string, opacity: number][] = [
        [teal, light ? 0.75 : 0.75], [wheat, light ? 0.85 : 0.45], [clay, light ? 0.5 : 0.6], [gold, light ? 0.65 : 0.42], [fig, light ? 0.6 : 0.95],
    ];
    bands.forEach(([ink, opacity], i) => {
        const open = i - 1.6;
        softBand(ctx, frame, [
            -w * 0.1, h * (0.46 + open * 0.27), w * 0.35, h * (0.56 + open * 0.24), w * 0.7, h * (0.42 + open * 0.13), w * 1.1, h * (0.44 + open * 0.09),
        ], Math.min(w, h) * 0.36, ink, opacity);
    });
}

/** The top of the band that holds all the wheat, as a part of the height. The farm is opaque from here down. */
const WHEAT_BAND = 0.8;

/** The image of an ear, in parts of the height of its stalk: its size, and how far down the neck is. */
const EAR = { width: 0.2, height: 0.44, neck: 0.36 };

interface WheatLayers {
    key: string;
    /** The farm behind the wheat, from `top` down. It covers the still wheat. */
    farm: HTMLCanvasElement;
    top: number;
    /** One upright ear for each row, as tall as the tallest there. */
    ears: { image: HTMLCanvasElement; height: number }[];
}

let wheatLayers: WheatLayers | null = null;

/** The parts of the swaying wheat that stay the same, kept until the frame changes. */
function wheatLayersFor(frame: SceneFrame, stalks: WheatStalk[]): WheatLayers | null {
    const { width: w, height: h, light } = frame;
    // The same pixels as the canvas of the Scene, so nothing blurs.
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const key = `${w} ${h} ${ratio} ${light}`;
    if (wheatLayers?.key === key) return wheatLayers;

    const [wide, tall] = [Math.round(w * ratio), Math.round(h * ratio)];
    const top = Math.floor(tall * WHEAT_BAND);
    const farm = document.createElement("canvas");
    farm.width = wide;
    farm.height = tall - top;
    const farmCtx = farm.getContext("2d");
    if (!farmCtx) return null;
    farmCtx.translate(0, -top);
    farmCtx.scale(wide / w, tall / h);
    drawFarm(farmCtx, frame);

    const ears = Array.from({ length: WHEAT_ROWS }, (_, row) => {
        const height = Math.max(...stalks.filter((stalk) => stalk.row === row).map((stalk) => stalk.height));
        const image = document.createElement("canvas");
        image.width = Math.ceil(height * EAR.width * ratio);
        image.height = Math.ceil(height * EAR.height * ratio);
        const ctx = image.getContext("2d");
        ctx?.scale(image.width / (height * EAR.width), image.height / (height * EAR.height));
        // The neck stands at the middle of the image, EAR.neck from its top.
        const upright = { x: (height * EAR.width) / 2, y: height * (EAR.neck + 0.72), height, lean: 0, row };
        if (ctx) drawEar(ctx, upright, (light ? LIGHT : DARK).ears[row], 0);
        return { image, height };
    });
    wheatLayers = { key, farm, top: (top / tall) * h, ears };
    return wheatLayers;
}

/** How far the wind moves an ear, in pixels. It runs through the field in slow waves from left to right. */
function windOn({ x, height, row }: WheatStalk, { width, time, amount }: MotionFrame): number {
    const across = x / width;
    const wind = 0.75 * Math.sin(across * 11 - time * 0.8 + row * 0.5) + 0.25 * Math.sin(across * 29 - time * 1.3 + row);
    return height * 0.11 * strengthOf(amount) * wind;
}

function drawSwayingWheat(ctx: Ctx, frame: MotionFrame): void {
    const stalks = thanksgivingWheat(frame);
    const layers = wheatLayersFor(frame, stalks);
    if (!layers) return;
    ctx.drawImage(layers.farm, 0, layers.top, frame.width, frame.height - layers.top);
    const inks = frame.light ? LIGHT : DARK;
    layers.ears.forEach(({ image, height: imageOf }, row) => {
        const swaying = stalks.filter((stalk) => stalk.row === row).map((stalk) => ({ stalk, sway: windOn(stalk, frame) }));
        ctx.fillStyle = inks.stalks[row];
        for (const { stalk, sway } of swaying) {
            ctx.beginPath();
            traceStem(ctx, stalk, sway);
            ctx.fill();
        }
        // Filling the grains of every ear in every frame is too slow, so each ear is an image.
        for (const { stalk, sway } of swaying) {
            const { neckX, neckY, tipX, tipY, angle } = earOf(stalk, sway);
            ctx.save();
            ctx.translate(neckX, neckY);
            ctx.rotate(angle + Math.PI / 2);
            ctx.scale(stalk.height / imageOf, Math.hypot(tipX - neckX, tipY - neckY) / (imageOf * 0.28));
            ctx.drawImage(image, (-imageOf * EAR.width) / 2, -imageOf * EAR.neck, imageOf * EAR.width, imageOf * EAR.height);
            ctx.restore();
        }
    });
}

export const thanksgiving: SceneDefinition = {
    drawScene(ctx, style, frame) {
        if (style === "horizon") drawHorizon(ctx, frame);
        else drawAtmosphere(ctx, frame);
    },
    drawMotion(ctx, style, frame) {
        if (style === "horizon") drawSwayingWheat(ctx, frame);
        fallingPieces(ctx, frame, { count: 14, size: 10, inks: (frame.light ? LIGHT : DARK).leaves, seed: 41000 });
    },
};
