/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { applyLook, PALETTE_IDS, THEME_COLOR_BY_LOOK, type LookId } from ".";

type Vector = [number, number, number];

const css = readFileSync(resolve(process.cwd(), "src/looks.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const tailwindTheme = readFileSync(resolve(process.cwd(), "node_modules/tailwindcss/theme.css"), "utf8");
const indexCss = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector.trim(),
    // Every selector in looks.css is built from attributes only.
    specificity: selector.split("[").length - 1,
    declarations: [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()] as const),
}));

function declarationsOf(block: string): Map<string, string> {
    return new Map([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
}

const tailwindDefaults = declarationsOf(tailwindTheme.match(/@theme default \{([\s\S]*?)\n\}/)?.[1] ?? "");
const indexTheme = declarationsOf(indexCss.match(/@theme\s*\{([\s\S]*?)\n\}/)?.[1] ?? "");
const lightTheme = declarationsOf(indexCss.match(/\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "");

function themeDefaults(mode: string): Map<string, string> {
    const variables = new Map([...tailwindDefaults, ...indexTheme]);
    if (mode === "light") for (const [name, value] of lightTheme) variables.set(name, value);
    return variables;
}

// Every look in the file is checked, so looks added later need no change here.
const looks = [...new Set([...css.matchAll(/\[data-look="([\w-]+)"\]/g)].map((match) => match[1]))].filter(
    (look) => look !== "default",
);
const modes = ["dark", "light"] as const;
const cases = looks.flatMap((look) => modes.map((mode) => ({ look, mode })));

/** The variables looks.css sets on an element, after the cascade. */
function variablesFor(look: string, mode: string): Map<string, string> {
    const element = document.createElement("div");
    element.setAttribute("data-look", look);
    element.setAttribute("data-theme", mode);
    const matching = rules.filter((rule) => element.matches(rule.selector));
    matching.sort((a, b) => a.specificity - b.specificity);
    return new Map(matching.flatMap((rule) => rule.declarations));
}

function resolveValue(value: string, variables: Map<string, string>): string {
    const substituted = value.replace(/var\((--[\w-]+)\)/g, (_match, name: string) => {
        const next = variables.get(name);
        if (next === undefined) throw new Error(`${name} is not set`);
        return resolveValue(next, variables);
    });
    return substituted.replace(/calc\(([-\d.]+) \+ ([-\d.]+)\)/g, (_match, a: string, b: string) =>
        String(Number(a) + Number(b)),
    );
}

/** OKLCH to OKLab. */
function labOf(name: string, variables: Map<string, string>): Vector {
    const value = resolveValue(`var(--color-${name})`, variables);
    const match = value.match(/^oklch\(([\d.]+)% ([\d.]+) (-?[\d.]+)\)$/);
    if (!match) throw new Error(`Cannot read --color-${name}: ${value}`);
    const [lightness, chroma, hue] = match.slice(1).map(Number);
    const radians = (hue * Math.PI) / 180;
    return [lightness / 100, chroma * Math.cos(radians), chroma * Math.sin(radians)];
}

/** OKLab to linear sRGB, clipped to the gamut. */
function linearRgb([lightness, a, b]: Vector): Vector {
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const clip = (channel: number) => Math.min(1, Math.max(0, channel));
    return [
        clip(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        clip(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        clip(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    ];
}

function hex(rgb: Vector): string {
    const channel = (value: number) => {
        const encoded = value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
        return Math.round(encoded * 255).toString(16).padStart(2, "0");
    };
    return `#${rgb.map(channel).join("")}`;
}

const luminance = ([r, g, b]: Vector) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function contrast(one: Vector, two: Vector): number {
    const [low, high] = [luminance(one), luminance(two)].sort((a, b) => a - b);
    return (high + 0.05) / (low + 0.05);
}

const distance = (one: Vector, two: Vector) => Math.hypot(...one.map((value, index) => value - two[index]));

const WHITE: Vector = [1, 1, 1];
const SURFACES = ["neutral-950", "neutral-900", "neutral-800"];
const ACCENTS = ["indigo", "violet"];
const TEXTS = [
    ...[100, 200, 300, 400, 500].map((step) => `neutral-${step}`),
    ...ACCENTS.flatMap((accent) => [200, 300, 400].map((step) => `${accent}-${step}`)),
    ...["red", "rose", "amber", "emerald"].map((hue) => `${hue}-300`),
];

describe("colour conversion", () => {
    it("matches known sRGB values", () => {
        expect(hex(linearRgb([1, 0, 0]))).toBe("#ffffff");
        const variables = new Map([["--color-test", "oklch(62.796% 0.25768 29.234)"]]);
        expect(hex(linearRgb(labOf("test", variables)))).toBe("#ff0000");
        expect(contrast(WHITE, [0, 0, 0])).toBeCloseTo(21);
    });
});

describe("looks.css", () => {
    it("defines every Palette except Default", () => {
        expect(looks).toEqual(expect.arrayContaining(PALETTE_IDS.filter((palette) => palette !== "default")));
    });

    it("defines every look with a browser frame colour except Default", () => {
        expect(looks).toEqual(
            expect.arrayContaining(Object.keys(THEME_COLOR_BY_LOOK).filter((look) => look !== "default")),
        );
    });

    it("sets nothing for Default", () => {
        for (const mode of modes) expect(variablesFor("default", mode).size).toBe(0);
    });

    it("stays outside cascade layers so it wins over Tailwind's theme layer", () => {
        expect(css).not.toContain("@layer");
    });

    it("leaves sky, lime, and fuchsia scales alone", () => {
        const declared = rules.flatMap((rule) => rule.declarations.map(([name]) => name));
        expect(declared.filter((name) => /^--color-(sky|lime|fuchsia)-/.test(name))).toEqual([]);
    });
});

describe.each(cases)("$look in $mode", ({ look, mode }) => {
    const variables = new Map([...themeDefaults(mode), ...variablesFor(look, mode)]);
    const rgb = (name: string) => linearRgb(labOf(name, variables));

    it("keeps text readable on every surface", () => {
        const failures = TEXTS.flatMap((text) =>
            SURFACES.map((surface) => ({ pair: `${text} on ${surface}`, ratio: contrast(rgb(text), rgb(surface)) })),
        ).filter(({ ratio }) => ratio < 4.5);
        expect(failures).toEqual([]);
    });

    it("keeps white readable on solid accents", () => {
        const failures = ACCENTS.flatMap((accent) => [500, 600, 700].map((step) => `${accent}-${step}`))
            .map((fill) => ({ fill, ratio: contrast(WHITE, rgb(fill)) }))
            .filter(({ ratio }) => ratio < 4.5);
        expect(failures).toEqual([]);
    });

    it("keeps accents apart from warnings, errors, and each other", () => {
        const pairs = [
            ...ACCENTS.flatMap((accent) => ["red", "rose", "amber"].map((status) => [accent, status])),
            ["indigo", "violet"],
        ];
        const failures = pairs
            .map(([one, two]) => ({
                pair: `${one} and ${two}`,
                distance: distance(labOf(`${one}-400`, variables), labOf(`${two}-400`, variables)),
            }))
            .filter((result) => result.distance < 0.1);
        expect(failures).toEqual([]);
    });

    it("keeps work and break rings at least 0.12 apart", () => {
        expect(distance(labOf("indigo-400", variables), labOf("break-400", variables))).toBeGreaterThanOrEqual(0.12);
    });

    it("uses its canvas as the browser frame colour", () => {
        expect(THEME_COLOR_BY_LOOK[look][mode]).toBe(hex(rgb("neutral-950")));
    });
});

describe("applyLook", () => {
    it("falls back to Default for an unknown look without writing it to the document", () => {
        const doc = document.implementation.createHTMLDocument("look-test");
        const meta = doc.createElement("meta");
        meta.setAttribute("name", "theme-color");
        doc.head.append(meta);

        applyLook("unknown" as LookId, "dark", doc);

        expect(doc.documentElement.getAttribute("data-look")).toBe("default");
        expect(meta.getAttribute("content")).toBe(THEME_COLOR_BY_LOOK.default.dark);
    });
});
