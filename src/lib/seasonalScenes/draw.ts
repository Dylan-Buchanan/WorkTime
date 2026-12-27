/**
 * Shared drawing helpers for Scenes. Inks are `#rrggbb` or `#rrggbbaa`. A Scene
 * must come out the same every time, so use `noise` and never `Math.random`.
 */
type Ctx = CanvasRenderingContext2D;
type Fill = string | CanvasGradient;

const TAU = Math.PI * 2;

/** A fixed pseudo-random number from 0 up to 1 for each whole number. */
export function noise(seed: number): number {
    let n = Math.imul(seed + 1, 0x9e3779b1);
    n = Math.imul(n ^ (n >>> 15), 0x85ebca6b);
    n = Math.imul(n ^ (n >>> 13), 0xc2b2ae35);
    return ((n ^ (n >>> 16)) >>> 0) / 2 ** 32;
}

/** The same ink at another opacity, from 0 to 1. */
export function fade(ink: string, opacity: number): string {
    const alpha = Math.round(Math.min(1, Math.max(0, opacity)) * 255);
    return ink.slice(0, 7) + alpha.toString(16).padStart(2, "0");
}

export function oval(ctx: Ctx, x: number, y: number, rx: number, fill: Fill, ry = rx, angle = 0): void {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, angle, 0, TAU);
    ctx.fill();
}

/** Points are x and y in turn. */
export function polygon(ctx: Ctx, points: readonly number[], fill: Fill): void {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(points[0], points[1]);
    for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    ctx.closePath();
    ctx.fill();
}

export function line(ctx: Ctx, points: readonly number[], ink: Fill, width: number): void {
    ctx.strokeStyle = ink;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(points[0], points[1]);
    for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    ctx.stroke();
}

/** A round light that is `ink` in the middle and clear at `radius`. */
export function glow(ctx: Ctx, x: number, y: number, radius: number, ink: string): void {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, ink);
    gradient.addColorStop(1, fade(ink, 0));
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

/** A top-to-bottom gradient, for a fill that fades into mist or sky. */
export function verticalFade(ctx: Ctx, top: number, bottom: number, topInk: string, bottomInk: string): CanvasGradient {
    const gradient = ctx.createLinearGradient(0, top, 0, bottom);
    gradient.addColorStop(0, topInk);
    gradient.addColorStop(1, bottomInk);
    return gradient;
}

/** Fills the ground below the line `heightAt`, down to the bottom of the frame. */
export function ridge(
    ctx: Ctx,
    { width, height }: { width: number; height: number },
    heightAt: (x: number) => number,
    fill: Fill,
): void {
    const steps = 160;
    const points = [0, height];
    for (let i = 0; i <= steps; i++) points.push((width * i) / steps, heightAt((width * i) / steps));
    points.push(width, height);
    polygon(ctx, points, fill);
}

export interface PineInks {
    tree: string;
    /** The side away from the light. */
    shade?: string;
    snow?: string;
}

/** A pine standing on (x, y). `size` is its height. */
export function pine(ctx: Ctx, x: number, y: number, size: number, { tree, shade, snow }: PineInks): void {
    const tiers = 5;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 100, size / 100);
    polygon(ctx, [-2.5, 0, -2, -14, 2, -14, 2.5, 0], shade ?? tree);
    for (let tier = 0; tier < tiers; tier++) {
        const reach = 27 - tier * 4.6;
        const base = -9 - tier * 15.5;
        const tip = base - 30;
        polygon(ctx, [
            0, tip, reach * 0.5, base - 10, reach, base, reach * 0.55, base - 1.5, reach * 0.3, base + 2.5,
            0, base, -reach * 0.35, base + 3, -reach * 0.6, base - 1, -reach, base + 1, -reach * 0.5, base - 10,
        ], tree);
        if (shade) {
            polygon(ctx, [
                0, tip, -reach * 0.12, base - 8, 0, base, -reach * 0.35, base + 3,
                -reach * 0.6, base - 1, -reach, base + 1, -reach * 0.5, base - 10,
            ], shade);
        }
        if (snow) {
            polygon(ctx, [
                0, tip, reach * 0.5, base - 10, reach * 0.94, base - 1, reach * 0.62, base - 6, reach * 0.42, base - 3.5,
                reach * 0.22, base - 11, reach * 0.02, base - 7.5, -reach * 0.2, base - 13, -reach * 0.4, base - 7,
                -reach * 0.62, base - 6, -reach * 0.92, base, -reach * 0.5, base - 10,
            ], snow);
        }
    }
    ctx.restore();
}

/**
 * A wide band with soft sides along a curve that runs left to right. `points`
 * holds a start, two control points, and an end. Canvas blur is missing in
 * Safari, so this shades a small layer one pixel column at a time and lets the
 * enlargement smooth it.
 */
export function softBand(
    ctx: Ctx,
    { width: frameWidth, height: frameHeight }: { width: number; height: number },
    points: readonly number[],
    width: number,
    ink: string,
    opacity: number,
): void {
    const layer = document.createElement("canvas");
    layer.width = Math.ceil(frameWidth / 4);
    layer.height = Math.ceil(frameHeight / 4);
    const band = layer.getContext("2d");
    if (!band) return;
    const toX = layer.width / frameWidth;
    const toY = layer.height / frameHeight;
    const [startX, startY, ax, ay, bx, by, endX, endY] = points;
    const along = (t: number, p0: number, p1: number, p2: number, p3: number) =>
        (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3;
    const slope = (t: number, p0: number, p1: number, p2: number, p3: number) =>
        (1 - t) ** 2 * (p1 - p0) + 2 * (1 - t) * t * (p2 - p1) + t ** 2 * (p3 - p2);

    const stops = 12;
    const inks = Array.from({ length: stops + 1 }, (_, i) => fade(ink, opacity * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / stops))));
    for (let column = 0; column < layer.width; column++) {
        const x = (column + 0.5) / toX;
        let low = 0;
        let high = 1;
        for (let i = 0; i < 20; i++) {
            const middle = (low + high) / 2;
            if (along(middle, startX, ax, bx, endX) < x) low = middle;
            else high = middle;
        }
        const y = along(low, startY, ay, by, endY) * toY;
        // A steep part of the curve is taller in a column, for an even width.
        const steepness = slope(low, startY, ay, by, endY) / slope(low, startX, ax, bx, endX);
        const half = (width / 2) * toY * Math.hypot(1, steepness);
        const gradient = band.createLinearGradient(0, y - half, 0, y + half);
        inks.forEach((stop, i) => gradient.addColorStop(i / stops, stop));
        band.fillStyle = gradient;
        band.fillRect(column, y - half, 1, half * 2);
    }
    ctx.drawImage(layer, 0, 0, frameWidth, frameHeight);
}

type Size = { width: number; height: number };

/** Scenes are composed at 1100 by 790. Details scale with the frame, up to a limit. */
export const unitOf = ({ width, height }: Size) => Math.min(width / 1100, height / 790, 1.6);

/** Each is x, y, x radius, y radius. They fill as one shape, so a see-through ink does not show overlaps. */
export function ovals(ctx: Ctx, shapes: readonly (readonly [number, number, number, number])[], fill: Fill): void {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (const [x, y, rx, ry] of shapes) {
        ctx.moveTo(x + rx, y);
        ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    }
    ctx.fill();
}

/** A flat-bottomed cloud, `size` wide, with its base at y. */
export function cloud(ctx: Ctx, x: number, y: number, size: number, fill: Fill, seed: number): void {
    const puffs = Array.from({ length: 7 }, (_, i) => {
        const across = (i - 3) / 3;
        const radius = size * (0.07 + 0.09 * (1 - across * across) + 0.035 * noise(seed + i));
        return [x + across * size * 0.38, y - radius * 0.75, radius, radius * 0.74] as const;
    });
    ovals(ctx, [...puffs, [x, y - size * 0.045, size * 0.52, size * 0.05]], fill);
}

export interface LeafyInks {
    crown: string;
    trunk: string;
    /** The side away from the light. Give this and `lit` for a tree seen up close. */
    shade?: string;
    lit?: string;
}

/** A round-crowned tree standing on (x, y). `size` is its height. */
export function leafyTree(
    ctx: Ctx, x: number, y: number, size: number, { crown, trunk, shade, lit }: LeafyInks, seed: number, litRight = true,
): void {
    const near = shade !== undefined;
    const count = near ? 17 : 6;
    const side = litRight ? 1 : -1;
    const puffs = Array.from({ length: count }, (_, i) => {
        const out = Math.sqrt((i + 0.4) / count);
        const angle = i * 2.4 + noise(seed) * TAU;
        return {
            x: Math.cos(angle) * out * 27,
            y: -65 + Math.sin(angle) * out * 21,
            r: (near ? 9 : 13) + noise(seed + i + 1) * 6,
        };
    });
    const pass = (from: typeof puffs, shift: number, grow: number) =>
        from.map((puff) => [puff.x + side * shift, puff.y - shift * 1.2, puff.r * grow, puff.r * grow * 0.92] as const);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 100, size / 100);
    if (shade) ovals(ctx, pass(puffs, 0, 1.05), shade);
    polygon(ctx, [-4, 1, -2.2, -22, -2, -58, 2, -58, 2.4, -22, 4.5, 1], trunk);
    if (near) {
        polygon(ctx, [-2, -30, -17, -56, -15, -57, 1, -38], trunk);
        polygon(ctx, [2, -34, 15, -60, 17, -59, 2, -26], trunk);
    }
    // Up close, the lower branches stay in view.
    ovals(ctx, pass(near ? puffs.filter((puff) => puff.y < -56 || Math.abs(puff.x) > 17) : puffs, near ? 2 : 0, near ? 0.86 : 1), crown);
    if (lit) ovals(ctx, pass(puffs.filter((puff) => puff.x * side - (puff.y + 65) > 3), 4, 0.64), lit);
    ctx.restore();
}

/** Blades of grass growing from (x, y). `size` is the height of the tallest. */
export function grassTuft(ctx: Ctx, x: number, y: number, size: number, blades: number, ink: string, seed: number): void {
    ctx.fillStyle = ink;
    ctx.beginPath();
    for (let i = 0; i < blades; i++) {
        const spread = (i + 0.5) / blades - 0.5 + (noise(seed + i) - 0.5) * 0.2;
        const tall = size * (0.55 + 0.45 * noise(seed + i + 50)) * (1 - Math.abs(spread) * 0.6);
        const foot = x + spread * size * 0.35;
        const tip = foot + spread * size * 0.9 + size * 0.08;
        const thick = size * 0.022;
        // The outer blades stand a little higher, so the tuft has a round foot.
        const base = y - spread * spread * size * 0.35;
        ctx.moveTo(foot - thick, base);
        ctx.quadraticCurveTo(foot - thick, y - tall * 0.65, tip, y - tall);
        ctx.quadraticCurveTo(foot + thick * 1.5, y - tall * 0.6, foot + thick, base);
    }
    ctx.fill();
}

/**
 * Where the water in a Scene lies. The still drawing and any motion on top must
 * both use the same shape, so they line up at every size.
 */
export interface WaterShape {
    /** The far edge of the water at x. */
    top(x: number): number;
    /** The near edge of the water at x. */
    bottom(x: number): number;
}

/** The soft water along the bottom of an Atmosphere. `level` is its edge, as a part of the height. */
export function softWaterShape({ width, height }: Size, level: number): WaterShape {
    return {
        top: (x) => height * (level + 0.022 * Math.sin((x / width) * 7 + 0.6) + 0.01 * Math.sin((x / width) * 15)),
        bottom: () => height,
    };
}

/** How far into soft water its ink reaches full strength, as a part of its depth. */
const SOFT_EDGE = 0.6;

/** Fills soft water from clear at its far edge to `ink` further in. Shaded in columns, as softBand is. */
export function softWater(ctx: Ctx, { width, height }: Size, shape: WaterShape, ink: string, opacity: number): void {
    const layer = document.createElement("canvas");
    layer.width = Math.ceil(width / 4);
    layer.height = Math.ceil(height / 4);
    const water = layer.getContext("2d");
    if (!water) return;
    const toY = layer.height / height;
    const stops = 8;
    for (let column = 0; column < layer.width; column++) {
        const x = ((column + 0.5) / layer.width) * width;
        const top = shape.top(x) * toY;
        const bottom = shape.bottom(x) * toY;
        const gradient = water.createLinearGradient(0, top, 0, top + (bottom - top) * SOFT_EDGE);
        for (let i = 0; i <= stops; i++) {
            gradient.addColorStop(i / stops, fade(ink, opacity * (0.5 - 0.5 * Math.cos((Math.PI * i) / stops))));
        }
        water.fillStyle = gradient;
        water.fillRect(column, top, 1, bottom - top);
    }
    ctx.drawImage(layer, 0, 0, width, height);
}

/** Thin streaks of light lying on the water, longer towards the near edge. `size` is the longest. */
export function waterStreaks(
    ctx: Ctx, { width }: Size, shape: WaterShape, count: number, size: number, ink: string, seed: number,
): void {
    for (let i = 0; i < count; i++) {
        const x = ((i + noise(seed + i)) / count) * width;
        const depth = 0.1 + 0.8 * noise(seed + i + 1000);
        const top = shape.top(x);
        const reach = size * (0.35 + 0.65 * depth) * (0.4 + 0.6 * noise(seed + i + 2000)) * 0.5;
        oval(ctx, x, top + (shape.bottom(x) - top) * depth, reach, ink, Math.max(0.4, size * 0.014));
    }
}

/** What a moving helper needs from a MotionFrame. */
type Motion = Size & { time: number; amount: number };

/** The path of the water from one side of the frame to the other, in the same steps as `ridge`. */
export function traceWater(ctx: Ctx, { width }: Size, { top, bottom }: WaterShape): void {
    const steps = 160;
    ctx.beginPath();
    ctx.moveTo(0, top(0));
    for (let i = 1; i <= steps; i++) ctx.lineTo((width * i) / steps, top((width * i) / steps));
    for (let i = steps; i >= 0; i--) ctx.lineTo((width * i) / steps, bottom((width * i) / steps));
    ctx.closePath();
}

export interface WaterLights {
    /** How many show at full amount. */
    count: number;
    /** Half the length of the longest light, and half its thickness. */
    reach: number;
    thick: number;
    /** Frame widths travelled in one second of motion. */
    speed: number;
    /** The part of the water they lie in, from 0 at the far edge to 1 at the near edge. */
    depth: readonly [from: number, to: number];
    ink: string;
    opacity: number;
    /** How much of its opacity a light slowly loses and regains, from 0 to 1. */
    shimmer: number;
    /** Blurred lights, for an Atmosphere. */
    soft?: boolean;
    seed: number;
}

/**
 * Lights that travel along the water and follow its shape. Each has its own
 * speed and wraps outside the frame, so the flow has no seam or visible loop.
 */
export function waterLights(
    ctx: Ctx, { width, time, amount }: Motion, shape: WaterShape,
    { count, reach, thick, speed, depth, ink, opacity, shimmer, soft, seed }: WaterLights,
): void {
    const shown = count * amount;
    for (let i = 0; i < shown; i++) {
        const half = reach * (0.35 + 0.65 * noise(seed + i + 200));
        const travelled = (noise(seed + i) + time * speed * (0.7 + 0.6 * noise(seed + i + 400))) % 1;
        const x = travelled * (width + half * 2) - half;
        const down = depth[0] + (depth[1] - depth[0]) * noise(seed + i + 600);
        const yAt = (at: number) => shape.top(at) + (shape.bottom(at) - shape.top(at)) * down;
        const angle = Math.atan2(yAt(x + 1) - yAt(x - 1), 2);
        const strength = opacity * Math.min(1, shown - i) * (1 - shimmer * (0.5 + 0.5 * Math.sin(time * 0.9 + i * 2.4)));
        if (!soft) {
            oval(ctx, x, yAt(x), half, fade(ink, strength), thick, angle);
            continue;
        }
        ctx.save();
        ctx.translate(x, yAt(x));
        ctx.rotate(angle);
        ctx.scale(1, thick / half);
        glow(ctx, 0, 0, half, fade(ink, strength));
        ctx.restore();
    }
}

let risingLayer: HTMLCanvasElement | null = null;

/**
 * Lifts the edge of still soft water by `rise` pixels at x. It draws only what
 * the higher water adds, so with no rise the still water shows as it is. Give
 * it the shape, ink, and opacity that `softWater` had.
 */
export function risingWater(
    ctx: Ctx, { width, height }: Size, still: WaterShape, rise: (x: number) => number, ink: string, opacity: number,
): void {
    // The water is smooth, so a tiny layer is enough. It is drawn every frame.
    const cells = 96;
    const layer = risingLayer ??= document.createElement("canvas");
    // Setting the size also clears the layer.
    layer.width = cells;
    layer.height = cells;
    const water = layer.getContext("2d");
    if (!water) return;
    const alphaAt = (y: number, top: number, bottom: number) => {
        const depth = Math.min(1, Math.max(0, (y - top) / ((bottom - top) * SOFT_EDGE)));
        return opacity * (0.5 - 0.5 * Math.cos(Math.PI * depth));
    };
    const stops = 10;
    for (let column = 0; column < cells; column++) {
        const x = ((column + 0.5) / cells) * width;
        const top = still.top(x);
        const bottom = still.bottom(x);
        const from = top - rise(x);
        const to = top + (bottom - top) * SOFT_EDGE;
        const gradient = water.createLinearGradient(0, (from / height) * cells, 0, (to / height) * cells);
        for (let i = 0; i <= stops; i++) {
            const y = from + ((to - from) * i) / stops;
            const under = alphaAt(y, top, bottom);
            // Over the still water, this comes to the opacity of the risen water.
            gradient.addColorStop(i / stops, fade(ink, (alphaAt(y, from, bottom) - under) / (1 - under)));
        }
        water.fillStyle = gradient;
        water.fillRect(column, (from / height) * cells, 1, ((to - from) / height) * cells);
    }
    ctx.drawImage(layer, 0, 0, width, height);
}

export interface FallingPieces {
    /** How many show at full amount. */
    count: number;
    /** Half the length of a piece, up to 16. */
    size: number;
    inks: readonly string[];
    seed: number;
}

/** Petals or leaves that turn and sway as they fall. */
export function fallingPieces(ctx: Ctx, { width, height, time, amount }: Motion, { count, size, inks, seed }: FallingPieces): void {
    const shown = count * amount;
    for (let i = 0; i < shown; i++) {
        const x = width * noise(seed + i) + 26 * Math.sin(i + time * 0.53);
        // Each piece wraps just outside the frame.
        const fallen = (noise(seed + i + 200) + time * (0.022 + 0.038 * noise(seed + i + 400))) % 1;
        // A piece looks thin when it turns its edge to the viewer.
        const thick = 2 + 3 * Math.abs(Math.sin(i + time));
        oval(ctx, x, fallen * (height + 32) - 16, size, fade(inks[i % inks.length], Math.min(1, shown - i)), thick, i + time);
    }
}

/** Snowflakes that drift sideways as they fall. `count` is how many show at full amount. */
export function fallingSnow(ctx: Ctx, { width, height, time, amount }: Motion, count: number, ink: string): void {
    const shown = count * amount;
    for (let i = 0; i < shown; i++) {
        const x = width * noise(i) + 26 * Math.sin(i + time * 0.53);
        // Each flake wraps just outside the frame.
        const fallen = (noise(i + 80) + time * (0.022 + 0.038 * noise(i + 40))) % 1;
        oval(ctx, x, fallen * (height + 32) - 16, 1 + 2.8 * noise(i + 20), fade(ink, 0.73 * Math.min(1, shown - i)));
    }
}

/**
 * How bright a twinkling light is, from 0 to 1. Each seed has its own pace and
 * starting point. A fade takes at least 4.2 seconds of motion each way, which is
 * over two real seconds at speed 100.
 */
export function twinkle(time: number, seed: number): number {
    const fadeSeconds = 4.2 + 3 * noise(seed);
    return 0.5 - 0.5 * Math.cos(Math.PI * (time / fadeSeconds + 2 * noise(seed + 500)));
}

/** The strength of motion that has no pieces to count, such as fog. It stays visible at the Work level. */
export const strengthOf = (amount: number) => Math.sqrt(amount);

/**
 * A leafless tree standing on (x, y). `size` is about its height. `crooked` runs
 * from 0 for straight limbs to 1 for twisted ones, and each step of `depth`
 * doubles the twigs.
 */
export function bareTree(ctx: Ctx, x: number, y: number, size: number, ink: string, seed: number, crooked = 0.4, depth = 5): void {
    ctx.fillStyle = ink;
    ctx.beginPath();
    const limb = (fromX: number, fromY: number, angle: number, length: number, thick: number, left: number, key: number) => {
        const bent = angle + (noise(key) - 0.5) * crooked * 1.8;
        const elbowX = fromX + Math.cos(angle) * length * 0.5;
        const elbowY = fromY + Math.sin(angle) * length * 0.5;
        const toX = elbowX + Math.cos(bent) * length * 0.55;
        const toY = elbowY + Math.sin(bent) * length * 0.55;
        const acrossX = -Math.sin(angle) * thick;
        const acrossY = Math.cos(angle) * thick;
        const tipX = -Math.sin(bent) * thick * 0.62;
        const tipY = Math.cos(bent) * thick * 0.62;
        ctx.moveTo(fromX + acrossX, fromY + acrossY);
        ctx.quadraticCurveTo(elbowX + acrossX * 0.8, elbowY + acrossY * 0.8, toX + tipX, toY + tipY);
        ctx.lineTo(toX - tipX, toY - tipY);
        ctx.quadraticCurveTo(elbowX - acrossX * 0.8, elbowY - acrossY * 0.8, fromX - acrossX, fromY - acrossY);
        if (left === 0) return;
        const spread = 0.3 + 0.3 * noise(key + 1) + crooked * 0.2;
        const lean = (noise(key + 2) - 0.5) * 0.5;
        limb(toX, toY, bent - spread + lean, length * (0.68 + 0.16 * noise(key + 3)), thick * 0.62, left - 1, key * 2 + 11);
        limb(toX, toY, bent + spread + lean, length * (0.68 + 0.16 * noise(key + 4)), thick * 0.62, left - 1, key * 2 + 12);
        // A side branch lower down, so the forks do not look too even.
        if (left > 2) {
            const side = noise(key + 5) < 0.5 ? -1 : 1;
            limb(elbowX, elbowY, angle + side * (0.75 + crooked * 0.3), length * 0.55, thick * 0.42, left - 3, key * 2 + 13);
        }
    };
    limb(x, y + size * 0.01, -Math.PI / 2 + (noise(seed + 6) - 0.5) * crooked * 0.5, size * 0.29, size * 0.034, depth, seed);
    ctx.fill();
}
