/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    PALETTE_STORAGE_KEY,
    SEASONAL_STORAGE_KEY,
    localDay,
    resolveLook,
    seasonalPreference,
    type SeasonalChoice,
} from ".";

const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
const bootstrap = new Function("window", "document", script);

/** Runs the inline script at the faked time and returns the look it paints. */
function paintedLook(getItem: (key: string) => string | null): string | undefined {
    const root = new Map([["data-look", "default"]]);
    const fakeWindow = { localStorage: { getItem }, matchMedia: () => ({ matches: true }) };
    const fakeDocument = {
        documentElement: { setAttribute: (name: string, value: string) => void root.set(name, value) },
        querySelector: () => null,
    };
    bootstrap(fakeWindow, fakeDocument);
    return root.get("data-look");
}

const withStored = (seasonal: string) => (key: string) =>
    key === SEASONAL_STORAGE_KEY ? seasonal : key === PALETTE_STORAGE_KEY ? "ocean" : null;

/** Every day of the year at its first and last minute, where a UTC date would differ. */
function momentsOf(year: number): Date[] {
    const moments: Date[] = [];
    for (let day = 1; new Date(year, 0, day).getFullYear() === year; day++) {
        moments.push(new Date(year, 0, day, 0, 0), new Date(year, 0, day, 23, 59));
    }
    return moments;
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
    vi.useRealTimers();
});

describe("Seasonal themes in the inline script", () => {
    const automatic: [string, SeasonalChoice["off"]][] = [
        ["nothing off", []],
        ["all Occasions off", ["valentines", "halloween", "thanksgiving", "christmas"]],
        ["Christmas and Fall off", ["fall", "christmas"]],
    ];

    describe.each([2028, 2030])("in %i", (year) => {
        it.each(automatic)("matches resolveLook every day in Automatic with %s", (_name, off) => {
            const choice: SeasonalChoice = { mode: "automatic", off, picked: null };
            const getItem = withStored(JSON.stringify(choice));
            const moments = momentsOf(year);
            expect(moments).toHaveLength(year === 2028 ? 732 : 730);
            const mismatches = moments.flatMap((moment) => {
                vi.setSystemTime(moment);
                const painted = paintedLook(getItem);
                const expected = resolveLook("ocean", choice, localDay(moment));
                return painted === expected ? [] : [{ moment: moment.toString(), painted, expected }];
            });
            expect(mismatches).toEqual([]);
        });
    });

    it.each([
        ["Off", '{"mode":"off","off":[],"picked":"fall"}', "ocean"],
        ["Pick one", '{"mode":"pick","off":["fall"],"picked":"fall"}', "fall"],
        ["Pick one without a pick", '{"mode":"pick","off":[],"picked":null}', "ocean"],
        ["an unknown pick", '{"mode":"pick","off":[],"picked":"easter"}', "ocean"],
        ["an unknown mode", '{"mode":"always","off":[],"picked":"fall"}', "ocean"],
        ["unknown and missing fields", '{"mode":"automatic","off":["easter"]}', "halloween"],
        ["switches that are not a list", '{"mode":"automatic","off":"halloween"}', "halloween"],
        ["broken JSON", "{broken", "ocean"],
        ["a null value", "null", "ocean"],
    ])("matches the stored choice for %s", (_name, raw, expected) => {
        const now = new Date(2026, 9, 20, 12);
        vi.setSystemTime(now);
        localStorage.setItem(SEASONAL_STORAGE_KEY, raw);
        expect(paintedLook(withStored(raw))).toBe(expected);
        expect(resolveLook("ocean", seasonalPreference.get(), localDay(now))).toBe(expected);
    });

    it("keeps the Palette when the seasonal choice cannot be read", () => {
        expect(paintedLook((key) => {
            if (key === SEASONAL_STORAGE_KEY) throw new Error("blocked");
            return key === PALETTE_STORAGE_KEY ? "ocean" : null;
        })).toBe("ocean");
    });
});
