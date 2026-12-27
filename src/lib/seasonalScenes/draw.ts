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

export function line(ctx: Ctx, points: readonly number[], ink: string, width: number): void {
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
