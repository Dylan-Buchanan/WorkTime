import type { SceneDefinition, SceneFrame } from ".";
import { fade, fallingPieces, glow, leafyTree, line, noise, oval, polygon, ridge, softBand, unitOf, verticalFade } from "./draw";

type Ctx = CanvasRenderingContext2D;

const DARK = {
    sky: "#d99350",
    haze: "#c8743f",
    sun: "#ffdf90",
    halo: "#fec04b",
    cloud: "#ffcf8c",
    farRidge: "#8a5145",
    ridges: ["#8f4636", "#6d3433", "#4d252e"],
    woods: [["#b5623a", "#a2523a", "#c47a41"], ["#a5492f", "#8a3d33", "#bd6334"], ["#823631", "#6a2c31", "#9c4730"]],
    ground: "#5b2f30",
    groundLow: "#2c151e",
    trunk: "#2a141c",
    leaf: "#c4572f",
    leafShade: "#7c2f2e",
    leafLit: "#f0953f",
    gold: "#e29a3b",
    goldShade: "#a4582e",
    goldLit: "#ffcf6a",
    wall: "#5a3530",
    wallShade: "#3c2126",
    roof: "#331a22",
    window: "#ffd584",
    smoke: "#f0c49a",
};

const LIGHT: typeof DARK = {
    sky: "#ffd584",
    haze: "#ffdfae",
    sun: "#fff4cf",
    halo: "#fec04b",
    cloud: "#ffffff",
    farRidge: "#efcfa8",
    ridges: ["#e3ab70", "#cf8650", "#b5663f"],
    woods: [["#eebb78", "#e6a565", "#f3cb86"], ["#e0954f", "#d27f48", "#ecb05c"], ["#c9693c", "#b65033", "#e08b42"]],
    ground: "#d99a5c",
    groundLow: "#a8583c",
    trunk: "#633038",
    leaf: "#d9693a",
    leafShade: "#b04a33",
    leafLit: "#f6a552",
    gold: "#f2b144",
    goldShade: "#d0843a",
    goldLit: "#ffdf90",
    wall: "#96604a",
    wallShade: "#74443b",
    roof: "#633038",
    window: "#ffe9ae",
    smoke: "#ffffff",
};

function drawSky(ctx: Ctx, { width: w, height: h, light }: SceneFrame, inks: typeof DARK, sunX: number, sunY: number, unit: number) {
    ctx.fillStyle = verticalFade(ctx, 0, h * 0.68, fade(inks.sky, 0), fade(inks.sky, light ? 0.65 : 0.4));
    ctx.fillRect(0, 0, w, h);
    glow(ctx, sunX, sunY, w * 0.4, fade(inks.sky, light ? 0.6 : 0.5));
    glow(ctx, w * 0.08, h * 0.62, w * 0.34, fade(inks.haze, 0.4));
    const radius = 56 * unit;
    glow(ctx, sunX, sunY, radius * 3.6, fade(inks.halo, 0.6));
    oval(ctx, sunX, sunY, radius, inks.sun);
    // Long, thin evening clouds.
    for (let i = 0; i < 11; i++) {
        const size = (70 + 110 * noise(i + 40)) * unit;
        oval(ctx, w * noise(i + 60), h * (0.24 + 0.28 * noise(i + 80)), size, fade(inks.cloud, light ? 0.6 : 0.22), (2 + noise(i) * 4) * unit);
    }
    oval(ctx, sunX - radius * 0.6, sunY + radius * 0.35, radius * 1.7, fade(inks.haze, 0.6), radius * 0.07);
    oval(ctx, sunX + radius * 0.8, sunY - radius * 0.15, radius * 1.4, fade(inks.haze, 0.6), radius * 0.06);
}

function drawCabin(ctx: Ctx, x: number, y: number, unit: number, inks: typeof DARK) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(unit, unit);
    glow(ctx, 0, -20, 115, fade(inks.window, 0.28));
    for (let i = 0; i < 6; i++) {
        oval(ctx, -26 - Math.sin(i * 0.9) * 6 - i * 3, -88 - i * 13, 5 + i * 2.2, fade(inks.smoke, 0.34 - i * 0.05), 4 + i * 1.8);
    }
    polygon(ctx, [-32, -40, -32, -80, -20, -80, -20, -40], inks.wallShade);
    // A long side wall in shade, and the front.
    polygon(ctx, [-58, 6, -58, -34, 10, -34, 10, 6], inks.wallShade);
    polygon(ctx, [4, 6, 4, -34, 32, -66, 60, -34, 60, 6], inks.wall);
    for (let row = 0; row < 5; row++) {
        line(ctx, [4, -28 + row * 8, 60, -28 + row * 8], fade(inks.wallShade, 0.8), 1.4);
        line(ctx, [-58, -28 + row * 8, 4, -28 + row * 8], fade(inks.roof, 0.7), 1.4);
    }
    polygon(ctx, [-66, -30, -40, -73, 33, -73, 6, -30], inks.roof);
    polygon(ctx, [-1, -27, 32, -75, 67, -27, 60, -26, 32, -64, 6, -26], inks.roof);
    polygon(ctx, [25, 6, 25, -19, 39, -19, 39, 6], inks.roof);
    oval(ctx, 32, -42, 5, inks.window);
    for (const at of [-42, -18]) {
        glow(ctx, at, -13, 26, fade(inks.window, 0.55));
        polygon(ctx, [at - 7, -6, at - 7, -21, at + 7, -21, at + 7, -6], inks.window);
        line(ctx, [at, -21, at, -6], inks.wallShade, 1.4);
        line(ctx, [at - 7, -13.5, at + 7, -13.5], inks.wallShade, 1.4);
    }
    oval(ctx, -28, 11, 44, fade(inks.window, 0.22), 6);
    ctx.restore();
}

function drawHorizon(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const inks = light ? LIGHT : DARK;
    const unit = unitOf(frame);
    const sunX = w * 0.858;
    const cabinX = w * 0.835;

    drawSky(ctx, frame, inks, sunX, h * 0.47, unit);

    ridge(ctx, frame, (x) => h * (0.585 + 0.035 * Math.sin((x / w) * 9 + 1) + 0.016 * Math.sin((x / w) * 21 + 2)), inks.farRidge);
    inks.ridges.forEach((ink, layer) => {
        const top = (x: number) =>
            h * (0.665 + layer * 0.085 + 0.036 * Math.sin((x / w) * 8.5 + layer * 2.6) + 0.015 * Math.cos((x / w) * 17 + layer));
        ctx.fillStyle = verticalFade(ctx, h * (0.56 + layer * 0.085), h * (0.7 + layer * 0.085), fade(inks.haze, 0), fade(inks.haze, 0.35));
        ctx.fillRect(0, h * 0.56, w, h * 0.44);
        const size = (27 + layer * 14) * unit;
        // By width over tree size, so any frame has a full wood.
        const trees = Math.min(300, Math.round((w / size) * 1.9));
        // Enough rows to reach the next ridge.
        const rows = Math.ceil((h * 0.16) / (size * 0.62));
        ridge(ctx, frame, top, ink);
        for (let row = 0; row < rows; row++) {
            const drop = row * size * 0.62;
            for (let i = 0; i < trees; i++) {
                const seed = i * 9 + row * 3100 + layer * 95000 + 500;
                const x = ((i + noise(seed)) / trees) * w;
                if (layer === 2 && Math.abs(x - cabinX) < 80 * unit) continue;
                leafyTree(ctx, x, top(x) + size * 0.3 + drop, size * (0.75 + 0.55 * noise(seed + 1)), {
                    crown: inks.woods[layer][Math.floor(noise(seed + 2) * 3)],
                    trunk: ink,
                }, seed);
            }
        }
    });

    const ground = (x: number) => h * (0.915 + 0.016 * Math.cos((x / w) * 6.6 + 0.4) - 0.01 * Math.sin((x / w) * 12));
    ridge(ctx, frame, ground, verticalFade(ctx, h * 0.89, h, inks.ground, inks.groundLow));
    drawCabin(ctx, cabinX, ground(cabinX) + 4 * unit, unit, inks);

    const red = { crown: inks.leaf, shade: inks.leafShade, lit: inks.leafLit, trunk: inks.trunk };
    const gold = { crown: inks.gold, shade: inks.goldShade, lit: inks.goldLit, trunk: inks.trunk };
    for (const [x, y, size, seed, tree] of [
        [0.165, 0.94, 135, 610, red], [0.112, 0.96, 190, 640, gold], [0.035, 0.985, 300, 670, red],
        [0.925, 0.945, 120, 700, gold], [0.975, 0.975, 235, 730, red],
    ] as const) {
        oval(ctx, w * x, h * y, size * 0.34 * unit, fade(inks.groundLow, 0.6), size * 0.035 * unit);
        leafyTree(ctx, w * x, h * y, size * unit, tree, seed, w * x < sunX);
    }

    // Fallen leaves, thickest under the trees at the sides.
    const leaves = Math.min(320, Math.round(w / (5 * unit)));
    for (let i = 0; i < leaves; i++) {
        const x = w * noise(i + 11000);
        if (Math.abs((2 * x) / w - 1) < noise(i + 11400) * 0.8) continue;
        const y = ground(x) + (h - ground(x)) * (0.1 + 0.9 * noise(i + 11800));
        oval(ctx, x, y, (2.2 + 2 * noise(i + 12200)) * unit, [inks.leafLit, inks.gold, inks.leaf][i % 3], 1.5 * unit, noise(i + 12600) * 3);
    }
}

function drawAtmosphere(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const [amber, rust, plum, gold] = light
        ? ["#ffd584", "#e58f5c", "#b5707c", "#ffdf90"]
        : ["#d99350", "#b65033", "#743548", "#fec04b"];
    const reach = Math.hypot(w, h);

    glow(ctx, w * 0.92, h * 0.2, reach * 0.4, fade(gold, light ? 0.8 : 0.4));
    glow(ctx, w * 0.06, h * 0.15, reach * 0.34, fade(amber, light ? 0.6 : 0.3));
    glow(ctx, w * 0.08, h * 0.95, reach * 0.5, fade(plum, light ? 0.6 : 0.85));
    glow(ctx, w * 0.95, h * 0.95, reach * 0.42, fade(rust, 0.65));

    // Bands that fall from the left and settle to the right.
    const bands: [ink: string, opacity: number][] = [
        [amber, light ? 0.75 : 0.5], [rust, light ? 0.5 : 0.65], [gold, light ? 0.65 : 0.4], [plum, light ? 0.5 : 0.75], [rust, 0.55],
    ];
    bands.forEach(([ink, opacity], i) => {
        const y = i * 0.17;
        softBand(ctx, frame, [
            -w * 0.1, h * (y - 0.1), w * 0.24, h * (y + 0.12), w * 0.55, h * (y + 0.62), w * 1.1, h * (y + 0.16),
        ], Math.min(w, h) * (0.24 + i * 0.03), ink, opacity);
    });
}

export const fall: SceneDefinition = {
    drawScene(ctx, style, frame) {
        if (style === "horizon") drawHorizon(ctx, frame);
        else drawAtmosphere(ctx, frame);
    },
    /** Falling leaves, the same in both styles. */
    drawMotion(ctx, _style, frame) {
        const { leaf, leafLit, gold } = frame.light ? LIGHT : DARK;
        fallingPieces(ctx, frame, { count: 36, size: 10, inks: [leafLit, gold, leaf], seed: 13000 });
    },
};
