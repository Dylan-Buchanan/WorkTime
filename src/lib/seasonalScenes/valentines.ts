import type { MotionFrame, SceneDefinition, SceneFrame } from ".";
import { fade, glow, leafyTree, noise, oval, ovals, polygon, ridge, softBand, unitOf, verticalFade } from "./draw";

type Ctx = CanvasRenderingContext2D;

const DARK = {
    sky: "#b9557f",
    skyLow: "#ec8fae",
    star: "#ffe6ee",
    moon: "#ffe9d6",
    halo: "#ffb9a8",
    cloud: "#ec8fae",
    farHill: "#a04d77",
    hills: ["#873d68", "#6b2d57", "#4f2046"],
    hillsLow: ["#6d2f58", "#51214a", "#3a1637"],
    wood: ["#c46a90", "#b25580", "#9c4672"],
    woodDeep: ["#77345f", "#5a254e", "#42193d"],
    ground: "#4a1c3f",
    groundLow: "#260d25",
    path: "#c06a8d",
    blossom: "#e2739a",
    blossomShade: "#96406f",
    blossomLit: "#ffa9c2",
    pale: "#f0a0b6",
    paleShade: "#a95b84",
    paleLit: "#ffd6d8",
    trunk: "#2b1029",
    hearts: ["#ffd6d8", "#ff8fb0", "#ffa9c2"],
};

const LIGHT: typeof DARK = {
    sky: "#ffc9d8",
    skyLow: "#ffe0c9",
    star: "#ffffff",
    moon: "#fffaf2",
    halo: "#ffc4a4",
    cloud: "#ffffff",
    farHill: "#f7c3d2",
    hills: ["#f2abc1", "#e68fae", "#d57399"],
    hillsLow: ["#eb9db7", "#d97c9f", "#bd5c86"],
    wood: ["#ffd3de", "#ffc4d3", "#ffb0c5"],
    woodDeep: ["#e08eac", "#c9709a", "#b05a86"],
    ground: "#cb6a93",
    groundLow: "#9a426f",
    path: "#ffdcd6",
    blossom: "#ff8fb0",
    blossomShade: "#d9638e",
    blossomLit: "#ffc9d8",
    pale: "#ffc2cf",
    paleShade: "#ea91ad",
    paleLit: "#fff0ee",
    trunk: "#6d2f55",
    hearts: ["#d9638e", "#f0668f", "#bd5c86"],
};

function drawSky(ctx: Ctx, { width: w, height: h, light }: SceneFrame, inks: typeof DARK, moonX: number, moonY: number, unit: number) {
    ctx.fillStyle = verticalFade(ctx, 0, h * 0.66, fade(inks.sky, light ? 0.3 : 0), fade(inks.sky, light ? 0.8 : 0.6));
    ctx.fillRect(0, 0, w, h);
    // The last of the sunset lies along the hills.
    ctx.fillStyle = verticalFade(ctx, h * 0.34, h * 0.68, fade(inks.skyLow, 0), fade(inks.skyLow, light ? 0.95 : 0.55));
    ctx.fillRect(0, h * 0.34, w, h * 0.66);
    glow(ctx, moonX, moonY, w * 0.38, fade(inks.halo, light ? 0.6 : 0.4));
    if (!light) {
        const stars = Math.min(150, Math.round((w * h) / 12000));
        for (let i = 0; i < stars; i++) {
            const y = h * 0.46 * noise(i + 1000);
            oval(ctx, w * noise(i), y, (0.5 + noise(i + 2000) * 1.2) * Math.max(unit, 0.5), fade(inks.star, 0.75 - (y / h) * 1.3));
        }
    }
    const radius = 88 * unit;
    glow(ctx, moonX, moonY, radius * 2.6, fade(inks.halo, 0.7));
    oval(ctx, moonX, moonY, radius, inks.moon);
    for (const [x, y, size] of [[-0.42, -0.3, 0.17], [0.3, -0.46, 0.13], [0.5, 0.02, 0.2], [-0.1, -0.06, 0.1]]) {
        oval(ctx, moonX + x * radius, moonY + y * radius, size * radius, fade(inks.halo, 0.28));
    }
    // Sunset clouds: long streaks, each with a shorter one resting on it.
    for (let i = 0; i < 9; i++) {
        const size = (80 + 100 * noise(i + 40)) * unit;
        const x = w * ((i + noise(i + 60)) / 9);
        const y = h * (0.17 + 0.32 * noise(i + 80));
        const ink = fade(inks.cloud, light ? 0.6 : 0.26);
        ovals(ctx, [[x, y, size, 5 * unit], [x + size * 0.2, y - 6 * unit, size * 0.5, 5 * unit]], ink);
    }
}

/** A tree whose blossom grows in the shape of a heart. */
function heartTree(ctx: Ctx, x: number, y: number, size: number, inks: typeof DARK, seed: number, litRight: boolean) {
    const side = litRight ? 1 : -1;
    const outline = Array.from({ length: 26 }, (_, i) => {
        const turn = (i / 26) * Math.PI * 2;
        return {
            x: 16 * Math.sin(turn) ** 3 * 1.75,
            y: -64 - (13 * Math.cos(turn) - 5 * Math.cos(2 * turn) - 2 * Math.cos(3 * turn) - Math.cos(4 * turn)) * 1.65,
            r: 4.2 + noise(seed + i) * 2,
        };
    });
    const crown = (shift: number, grow: number, ink: string) => {
        const at = outline.map((puff) => ({ x: puff.x * grow + side * shift, y: -64 + (puff.y + 64) * grow - shift, r: puff.r }));
        polygon(ctx, at.flatMap((puff) => [puff.x, puff.y]), ink);
        ovals(ctx, at.map((puff) => [puff.x, puff.y, puff.r, puff.r * 0.94] as const), ink);
    };
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 100, size / 100);
    polygon(ctx, [-5, 1, -2.6, -20, -2, -50, 2, -50, 2.8, -20, 5.5, 1], inks.trunk);
    crown(0, 1, inks.blossomShade);
    crown(2, 0.88, inks.blossom);
    ovals(ctx, outline.filter((puff) => puff.x * side > 7 && puff.y < -60)
        .map((puff) => [puff.x * 0.68 + side * 2, -66 + (puff.y + 64) * 0.66, puff.r * 1.15, puff.r * 1.05] as const), inks.blossomLit);
    polygon(ctx, [-1.4, -26, -11, -47, -9.6, -48, 0.8, -33], inks.trunk);
    polygon(ctx, [1.4, -28, 10, -50, 11.4, -49, 1.8, -23], inks.trunk);
    ctx.restore();
}

/** Petals lying on the ground, thickest under the trees at the sides. */
function drawPetals(ctx: Ctx, { width: w, height: h }: SceneFrame, inks: typeof DARK, ground: (x: number) => number, unit: number) {
    const petals = Math.min(320, Math.round(w / (5 * unit)));
    for (let i = 0; i < petals; i++) {
        const x = w * noise(i + 11000);
        if (Math.abs((2 * x) / w - 1) < noise(i + 11400) * 0.85) continue;
        const y = ground(x) + (h - ground(x)) * (0.12 + 0.88 * noise(i + 11800));
        oval(ctx, x, y, (2 + 1.6 * noise(i + 12200)) * unit, fade(i % 3 ? inks.blossomLit : inks.paleLit, 0.85), 1.2 * unit, noise(i + 12600) * 3);
    }
}

function drawHorizon(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const inks = light ? LIGHT : DARK;
    const unit = unitOf(frame);
    const moonX = w * 0.2;

    drawSky(ctx, frame, inks, moonX, h * 0.5, unit);

    ridge(ctx, frame, (x) => h * (0.6 + 0.03 * Math.sin((x / w) * 7 + 0.2) + 0.012 * Math.sin((x / w) * 17 + 1)), inks.farHill);
    inks.hills.forEach((ink, layer) => {
        // Round hills that cross over each other, highest at the sides.
        const top = (x: number) =>
            h * (0.675 + layer * 0.075 - 0.05 * Math.cos((x / w) * (7.6 - layer * 1.3) - 1.4 + layer * 2.1) + 0.01 * Math.sin((x / w) * 15 + layer * 2));
        ctx.fillStyle = verticalFade(ctx, h * (0.56 + layer * 0.075), h * (0.72 + layer * 0.075), fade(inks.skyLow, 0), fade(inks.skyLow, light ? 0.4 : 0.16));
        ctx.fillRect(0, h * 0.56, w, h * 0.44);
        const size = (24 + layer * 15) * unit;
        const trees = Math.min(220, Math.round((w / size) * 0.95));
        for (let i = 0; i < trees; i++) {
            const seed = i * 9 + layer * 3000 + 20400;
            const x = ((i + noise(seed)) / trees) * w;
            if (noise(Math.floor((x / w) * 15) + layer * 40 + 20700) < 0.42) continue;
            leafyTree(ctx, x, top(x) + size * 0.1, size * (0.75 + 0.6 * noise(seed + 2)), {
                crown: noise(seed + 1) < 0.55 ? inks.wood[layer] : inks.woodDeep[layer],
                trunk: inks.woodDeep[layer],
            }, seed);
        }
        ridge(ctx, frame, top, verticalFade(ctx, h * (0.62 + layer * 0.075), h * (0.8 + layer * 0.075), ink, inks.hillsLow[layer]));
    });

    // The knoll with the heart tree stands in front of the moon.
    const knoll = (x: number) => h * (0.985 - 0.165 * Math.exp(-(((x / w - 0.2) / 0.17) ** 2)) - 0.13 * Math.exp(-(((x / w - 0.92) / 0.16) ** 2)));
    ridge(ctx, frame, knoll, verticalFade(ctx, h * 0.8, h, inks.hillsLow[2], inks.groundLow));
    heartTree(ctx, moonX, knoll(moonX) + 3 * unit, 235 * unit, inks, 20900, false);
    const path: number[] = [];
    const back: number[] = [];
    for (let i = 0; i <= 24; i++) {
        const t = i / 24;
        const y = knoll(moonX) + 3 * unit + (h * 1.01 - knoll(moonX)) * t;
        const x = moonX + 12 * unit + Math.sin(t * 5) * 34 * unit * t + 60 * unit * t;
        path.push(x - (2 + 15 * t) * unit, y);
        back.unshift(x + (2 + 15 * t) * unit, y);
    }
    polygon(ctx, [...path, ...back], fade(inks.path, light ? 0.7 : 0.4));

    const ground = (x: number) => h * (0.955 + 0.016 * Math.cos((x / w) * 6.28 + 2.9));
    ridge(ctx, frame, ground, verticalFade(ctx, h * 0.93, h, inks.ground, inks.groundLow));
    const pink = { crown: inks.blossom, shade: inks.blossomShade, lit: inks.blossomLit, trunk: inks.trunk };
    const pale = { crown: inks.pale, shade: inks.paleShade, lit: inks.paleLit, trunk: inks.trunk };
    for (const [x, y, size, seed, tree] of [
        [0.86, 0.875, 130, 20940, pink], [0.915, 0.89, 185, 20980, pale], [0.032, 0.99, 255, 21020, pale], [0.982, 0.99, 310, 21060, pink],
    ] as const) {
        oval(ctx, w * x, h * y, size * 0.3 * unit, fade(inks.groundLow, 0.45), size * 0.032 * unit);
        leafyTree(ctx, w * x, h * y, size * unit, tree, seed, w * x < moonX);
    }
    drawPetals(ctx, frame, inks, ground, unit);
}

function drawAtmosphere(ctx: Ctx, frame: SceneFrame): void {
    const { width: w, height: h, light } = frame;
    const [blush, pink, rose, plum, peach] = light
        ? ["#ffc9d8", "#ff9fbb", "#ec8fae", "#c98ab4", "#ffe0c9"]
        : ["#ec8fae", "#c95c88", "#a5446f", "#5a2348", "#ffb59c"];
    const reach = Math.hypot(w, h);

    glow(ctx, w * 0.5, h * 1.05, reach * 0.42, fade(peach, light ? 0.9 : 0.4));
    glow(ctx, w * 0.04, h * 0.2, reach * 0.4, fade(plum, light ? 0.4 : 0.9));
    glow(ctx, w * 0.96, h * 0.12, reach * 0.42, fade(pink, light ? 0.4 : 0.45));

    // Wide arches, one inside the other.
    const bands: [ink: string, opacity: number][] = [
        [plum, light ? 0.4 : 0.85], [rose, light ? 0.5 : 0.6], [blush, light ? 0.8 : 0.42], [pink, light ? 0.5 : 0.5], [peach, light ? 0.75 : 0.3],
    ];
    bands.forEach(([ink, opacity], i) => {
        const y = i * 0.19;
        softBand(ctx, frame, [
            -w * 0.1, h * (0.62 + y), w * 0.26, h * (-0.22 + y), w * 0.7, h * (-0.18 + y), w * 1.1, h * (0.5 + y),
        ], Math.min(w, h) * (0.27 + i * 0.03), ink, opacity);
    });
}

const HEARTS = 12;

/** Small hearts that drift upwards, and fade before they reach the top. */
function drawHearts(ctx: Ctx, { width, height, light, time, amount }: MotionFrame): void {
    const { hearts } = light ? LIGHT : DARK;
    const shown = HEARTS * amount;
    for (let i = 0; i < shown; i++) {
        const seed = i + 21000;
        const size = 7 + 5 * noise(seed + 100);
        // A heart is clear at both ends of its way, so its return does not show.
        const risen = (noise(seed + 200) + time * (0.018 + 0.022 * noise(seed + 300))) % 1;
        const opacity = 0.9 * Math.min(1, risen * 8, (1 - risen) * 2.5) * Math.min(1, shown - i);
        ctx.save();
        ctx.translate(width * noise(seed) + 22 * Math.sin(i * 2 + time * 0.5), height * (1.02 - 0.95 * risen));
        ctx.rotate(0.25 * Math.sin(i + time * 0.6));
        ctx.scale(size, size);
        ctx.fillStyle = fade(hearts[i % hearts.length], opacity);
        ctx.beginPath();
        ctx.moveTo(0, 0.95);
        ctx.bezierCurveTo(-1.5, -0.1, -0.85, -1.2, 0, -0.45);
        ctx.bezierCurveTo(0.85, -1.2, 1.5, -0.1, 0, 0.95);
        ctx.fill();
        ctx.restore();
    }
}

export const valentines: SceneDefinition = {
    drawScene(ctx, style, frame) {
        if (style === "horizon") drawHorizon(ctx, frame);
        else drawAtmosphere(ctx, frame);
    },
    drawMotion: (ctx, _style, frame) => drawHearts(ctx, frame),
};
