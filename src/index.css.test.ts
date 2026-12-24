/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PALETTE_IDS } from "./lib/theme";

const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
const looksCss = readFileSync(resolve(process.cwd(), "src/looks.css"), "utf8");
const tailwindTheme = readFileSync(resolve(process.cwd(), "node_modules/tailwindcss/theme.css"), "utf8");
const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");

function ruleBlock(selectorPattern: RegExp): string {
    const match = css.match(selectorPattern);
    if (!match) throw new Error(`Missing CSS block for ${selectorPattern}`);
    return match[0];
}

const darkRootBlock = ruleBlock(/:root,\s*\[data-theme="dark"\]\s*\{[\s\S]*?\n\}/);
const lightBlock = ruleBlock(/\[data-theme="light"\]\s*\{[\s\S]*?\n\}/);
const themeBlock = ruleBlock(/@theme\s*\{[\s\S]*?\n\}/);
const staticBlock = ruleBlock(/\.theme-static\s*\{[\s\S]*?\n\}/);

describe("global number input styling", () => {
    it("hides the WebKit spin button chrome", () => {
        expect(css).toMatch(
            /input\[type="number"\]::-webkit-inner-spin-button,\s*input\[type="number"\]::-webkit-outer-spin-button\s*\{[^}]*appearance:\s*none[^}]*\}/,
        );
    });

    it("uses the textfield appearance for Firefox", () => {
        expect(css).toMatch(/input\[type="number"\]\s*\{[^}]*appearance:\s*textfield[^}]*\}/);
    });
});

describe("theme layer", () => {
    it("wires class-based dark variants to the resolved theme attribute", () => {
        expect(css).toMatch(/@custom-variant dark \(&:where\(\[data-theme="dark"\], \[data-theme="dark"\] \*\)\);/);
    });

    it("declares a color-scheme for both themes so native controls follow", () => {
        expect(css).toMatch(/:root,\s*\[data-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark/);
        expect(lightBlock).toContain("color-scheme: light");
    });

    it("mirrors the whole neutral surface ramp in light mode", () => {
        for (const step of [50, 100, 200, 300, 400, 600, 700, 800, 900, 950]) {
            expect(lightBlock).toContain(`--color-neutral-${step}:`);
        }
        // The canvas becomes the lightest surface and the strongest foreground
        // becomes the darkest one.
        expect(lightBlock).toContain("--color-neutral-950: oklch(98.5% 0 none)");
        expect(lightBlock).toContain("--color-neutral-50: oklch(14.5% 0 none)");
        expect(lightBlock).toContain("--color-neutral-100: oklch(20.5% 0 none)");
        expect(lightBlock).toContain("--color-neutral-900: oklch(97% 0 none)");
    });

    it("mirrors accent tints and deep chips while keeping solid fills absolute", () => {
        for (const hue of ["emerald", "amber", "red", "indigo", "sky", "violet", "rose", "green", "yellow", "fuchsia"]) {
            for (const step of [100, 200, 300, 400, 900, 950]) {
                expect(lightBlock).toContain(`--color-${hue}-${step}:`);
            }
            for (const step of [50, 500, 600, 700, 800]) {
                expect(lightBlock).not.toContain(`--color-${hue}-${step}:`);
            }
        }
        // A deep chip becomes a pale chip, and its light label becomes dark.
        expect(lightBlock).toContain("--color-emerald-950: oklch(97.9% 0.021 166.113)");
        expect(lightBlock).toContain("--color-emerald-200: oklch(43.2% 0.095 166.913)");
    });

    it("restores the absolute palette for artifact-fixed content", () => {
        expect(staticBlock).toContain("--color-neutral-950: oklch(14.5% 0 none)");
        expect(staticBlock).toContain("--color-neutral-50: oklch(98.5% 0 none)");
        expect(staticBlock).toContain("--color-emerald-950: oklch(26.2% 0.051 172.552)");
    });

    it("keeps the Default timer ring #6366F1 in light and dark", () => {
        expect(darkRootBlock).toContain("--timer-ring-work: #6366F1;");
        expect(darkRootBlock).toContain("--timer-ring-break: #6366F1;");
        expect(lightBlock).not.toContain("--timer-ring-");
    });

    it("loads the looks directly after Tailwind", () => {
        expect(css).toMatch(/^@import "tailwindcss";\s*@import "\.\/looks\.css";/);
    });

    it("restores every variable a look changes for artifact-fixed content", () => {
        // The --look-* inputs only feed the other variables.
        const names = new Set([...looksCss.matchAll(/^\s*(--(?!look-)[\w-]+):/gm)].map((match) => match[1]));
        expect(names).toContain("--color-neutral-500");
        expect(names).toContain("--color-orange-950");
        for (const name of names) {
            const tailwindValue = tailwindTheme.match(new RegExp(`${name}: ([^;]+);`))?.[1];
            const original = tailwindValue
                ?? themeBlock.match(new RegExp(`${name}: ([^;]+);`))?.[1]
                ?? darkRootBlock.match(new RegExp(`${name}: ([^;]+);`))?.[1];
            expect(original, `Missing default value for ${name}`).toBeDefined();
            expect(staticBlock).toContain(`${name}: ${original};`);
        }
    });

    it("keeps the document canvas and scrollbars on theme-relative variables", () => {
        expect(css).toMatch(/html\s*\{\s*@apply bg-neutral-950;/);
        expect(css).toMatch(/body\s*\{\s*@apply bg-neutral-900 text-neutral-200/);
        expect(css).toContain("var(--color-neutral-600)");
        expect(css).toContain("var(--color-neutral-950)");
    });
});

describe("theme bootstrap in index.html", () => {
    it("defaults the document root to Dark", () => {
        expect(html).toMatch(/<html[^>]*data-theme="dark"/);
    });

    it("applies the stored preference before the app module loads", () => {
        expect(html).toContain("worktime:theme:v1");
        expect(html).toContain('document.documentElement.setAttribute("data-theme", theme)');
        expect(html).toContain("(prefers-color-scheme: dark)");
        expect(html.indexOf("worktime:theme:v1")).toBeLessThan(html.indexOf("/src/main.tsx"));
    });

    it("keeps the static dark browser chrome defaults", () => {
        expect(html).toContain('<meta name="theme-color" content="#0a0a0a" />');
        expect(html).toContain("apple-mobile-web-app-capable");
    });
});

describe("inline bootstrap script", () => {
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";

    /** Runs the script text against fakes that start from the static HTML. */
    function runBootstrap(getItem: (key: string) => string | null) {
        const root = new Map([["data-theme", "dark"], ["data-look", "default"]]);
        const meta = new Map([["content", "#0a0a0a"]]);
        const attributes = (target: Map<string, string>) => ({
            setAttribute: (name: string, value: string) => void target.set(name, value),
        });
        const fakeWindow = { localStorage: { getItem }, matchMedia: () => ({ matches: true }) };
        const fakeDocument = { documentElement: attributes(root), querySelector: () => attributes(meta) };
        new Function("window", "document", script)(fakeWindow, fakeDocument);
        return { look: root.get("data-look"), theme: root.get("data-theme"), color: meta.get("content") };
    }

    const stored = (values: Record<string, string>) => (key: string) => values[key] ?? null;

    it("starts from the Default Palette in the static HTML", () => {
        expect(html).toMatch(/<html[^>]*data-look="default"/);
        expect(html.indexOf("worktime:palette:v1")).toBeLessThan(html.indexOf("/src/main.tsx"));
    });

    it.each(PALETTE_IDS)("applies %s before first paint and keeps the frame colours", (palette) => {
        expect(runBootstrap(stored({ "worktime:palette:v1": palette }))).toEqual({
            look: palette, theme: "dark", color: "#0a0a0a",
        });
        expect(runBootstrap(stored({ "worktime:palette:v1": palette, "worktime:theme:v1": "light" }))).toEqual({
            look: palette, theme: "light", color: "#fafafa",
        });
    });

    it("uses Default for a missing or unknown Palette", () => {
        expect(runBootstrap(stored({})).look).toBe("default");
        expect(runBootstrap(stored({ "worktime:palette:v1": "neon" })).look).toBe("default");
    });

    it("keeps the static defaults when storage throws", () => {
        const blocked = () => { throw new Error("blocked"); };
        expect(runBootstrap(blocked)).toEqual({ look: "default", theme: "dark", color: "#0a0a0a" });
    });

    it("reads the Palette and the Colour mode independently", () => {
        const failing = (blockedKey: string, values: Record<string, string>) => (key: string) => {
            if (key === blockedKey) throw new Error("blocked");
            return values[key] ?? null;
        };
        const values = { "worktime:palette:v1": "rose", "worktime:theme:v1": "light" };
        expect(runBootstrap(failing("worktime:palette:v1", values))).toMatchObject({ look: "default", theme: "light" });
        expect(runBootstrap(failing("worktime:theme:v1", values))).toMatchObject({ look: "rose", theme: "dark" });
    });
});
