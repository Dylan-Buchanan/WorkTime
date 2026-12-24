import { afterEach, describe, expect, it, vi } from "vitest";
import {
    SEASONAL_STORAGE_KEY,
    SEASONAL_THEME_IDS,
    SEASONAL_THEME_LABELS,
    getLookDay,
    localDay,
    occasionsOn,
    refreshLookDay,
    resolveLook,
    resolveSeasonalTheme,
    runOf,
    seasonOn,
    seasonalPreference,
    subscribeToLookDay,
    withMode,
    withSwitch,
    type LocalDay,
    type SeasonalChoice,
    type SeasonalThemeId,
} from ".";

const automatic = (...off: SeasonalThemeId[]): SeasonalChoice => ({ mode: "automatic", off, picked: null });
const on = (year: number, month: number, day: number): LocalDay => ({ year, month, day });

function daysBetween(firstYear: number, lastYear: number): LocalDay[] {
    const days: LocalDay[] = [];
    for (const date = new Date(firstYear, 0, 1, 12); date.getFullYear() <= lastYear; date.setDate(date.getDate() + 1)) {
        days.push(localDay(date));
    }
    return days;
}

/** The dates of Thanksgiving week, found by counting Thursdays on a calendar. */
function thanksgivingWeek(year: number): string[] {
    const thursdays = Array.from({ length: 30 }, (_, index) => new Date(year, 10, index + 1, 12)).filter(
        (date) => date.getDay() === 4,
    );
    const thursday = thursdays[3].getDate();
    return [-3, -2, -1, 0, 1, 2, 3].map((offset) => {
        const { month, day } = localDay(new Date(year, 10, thursday + offset, 12));
        return `${month}/${day}`;
    });
}

const SEASON_BY_MONTH = [
    "winter", "winter", "spring", "spring", "spring", "summer",
    "summer", "summer", "fall", "fall", "fall", "winter",
];

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    refreshLookDay();
});

describe("Seasonal theme dates", () => {
    it("labels every Seasonal theme in calendar order", () => {
        expect(Object.keys(SEASONAL_THEME_LABELS)).toEqual([...SEASONAL_THEME_IDS]);
    });

    it("matches the date table on every day from 2024 to 2040", () => {
        const days = daysBetween(2024, 2040);
        expect(days).toHaveLength(17 * 365 + 5);
        const weeks = new Map<number, string[]>();
        for (const day of days) {
            if (!weeks.has(day.year)) weeks.set(day.year, thanksgivingWeek(day.year));
            const expected: SeasonalThemeId[] = [];
            if (day.month === 12 && day.day <= 26) expected.push("christmas");
            if (weeks.get(day.year)?.includes(`${day.month}/${day.day}`)) expected.push("thanksgiving");
            if (day.month === 10 && day.day >= 15) expected.push("halloween");
            if (day.month === 2 && day.day >= 8 && day.day <= 14) expected.push("valentines");
            const season = SEASON_BY_MONTH[day.month - 1];

            const label = JSON.stringify(day);
            expect(seasonOn(day), label).toBe(season);
            expect(occasionsOn(day), label).toEqual(expected);
            expect(resolveSeasonalTheme(automatic(), day), label).toBe(expected[0] ?? season);
            const running = SEASONAL_THEME_IDS.filter((id) => runOf(id, day));
            expect(running.sort(), label).toEqual([...expected, season].sort());
        }
    });

    it("covers the edges of the fixed runs and the leap day", () => {
        const showing = (month: number, day: number) => resolveSeasonalTheme(automatic(), on(2028, month, day));
        expect(showing(2, 29)).toBe("winter");
        expect(showing(3, 1)).toBe("spring");
        expect([showing(10, 14), showing(10, 15), showing(10, 31), showing(11, 1)]).toEqual([
            "fall", "halloween", "halloween", "fall",
        ]);
        expect([showing(12, 1), showing(12, 26), showing(12, 27)]).toEqual(["christmas", "christmas", "winter"]);
    });

    it("lets Christmas win when Thanksgiving week reaches Dec 1", () => {
        const showing = (month: number, day: number, ...off: SeasonalThemeId[]) =>
            resolveSeasonalTheme(automatic(...off), on(2030, month, day));
        expect(showing(11, 24)).toBe("fall");
        for (let day = 25; day <= 30; day++) expect(showing(11, day)).toBe("thanksgiving");
        expect(occasionsOn(on(2030, 12, 1))).toEqual(["christmas", "thanksgiving"]);
        expect(showing(12, 1)).toBe("christmas");
        expect(showing(12, 1, "christmas")).toBe("thanksgiving");
        expect(showing(12, 2, "christmas")).toBe("winter");
    });

    it("ends an early Thanksgiving week in November", () => {
        const showing = (day: number) => resolveSeasonalTheme(automatic(), on(2029, 11, day));
        expect([showing(18), showing(19), showing(25), showing(26)]).toEqual([
            "fall", "thanksgiving", "thanksgiving", "fall",
        ]);
    });

    it("gives the whole run around a day", () => {
        const winter = { start: on(2027, 12, 1), end: on(2028, 2, 29) };
        expect(runOf("winter", on(2027, 12, 31))).toEqual(winter);
        expect(runOf("winter", on(2028, 1, 1))).toEqual(winter);
        expect(runOf("winter", on(2028, 12, 1))).toEqual({ start: on(2028, 12, 1), end: on(2029, 2, 28) });
        expect(runOf("winter", on(2028, 3, 1))).toBeNull();
        expect(runOf("thanksgiving", on(2030, 12, 1))).toEqual({ start: on(2030, 11, 25), end: on(2030, 12, 1) });
        expect(runOf("halloween", on(2030, 10, 14))).toBeNull();
    });
});

describe("Seasonal theme switches", () => {
    it("falls back from an Occasion to its Season, then to the Palette", () => {
        const day = on(2026, 2, 10);
        expect(resolveLook("ocean", automatic(), day)).toBe("valentines");
        expect(resolveLook("ocean", automatic("valentines"), day)).toBe("winter");
        expect(resolveLook("ocean", automatic("winter"), day)).toBe("valentines");
        expect(resolveLook("ocean", automatic("valentines", "winter"), day)).toBe("ocean");
    });

    it("shows the Palette all year with all eight off", () => {
        const looks = daysBetween(2030, 2030).map((day) => resolveLook("dusk", automatic(...SEASONAL_THEME_IDS), day));
        expect(new Set(looks)).toEqual(new Set(["dusk"]));
    });

    it("ignores the date and switches in Pick one, and shows the Palette in Off", () => {
        const choice: SeasonalChoice = { mode: "pick", off: ["fall"], picked: "fall" };
        expect(resolveLook("rose", choice, on(2026, 7, 4))).toBe("fall");
        expect(resolveLook("rose", { ...choice, mode: "off" }, on(2026, 10, 4))).toBe("rose");
        expect(resolveLook("rose", { ...choice, picked: null }, on(2026, 10, 4))).toBe("rose");
    });

    it("turns one switch at a time and keeps the rest of the choice", () => {
        const start: SeasonalChoice = { mode: "automatic", off: ["fall"], picked: "spring" };
        const off = withSwitch(start, "winter", false);
        expect(off).toEqual({ mode: "automatic", off: ["winter", "fall"], picked: "spring" });
        expect(withSwitch(off, "winter", false)).toEqual(off);
        expect(withSwitch(off, "winter", true)).toEqual(start);
        expect(start.off).toEqual(["fall"]);
    });
});

describe("Seasonal theme mode", () => {
    it("keeps the switches and the picked Seasonal theme through every mode", () => {
        const kept = { off: ["winter", "christmas"] as SeasonalThemeId[], picked: "summer" as const };
        let choice: SeasonalChoice = { mode: "off", ...kept };
        for (const mode of ["automatic", "pick", "off", "pick", "automatic", "off"] as const) {
            choice = withMode(choice, mode, on(2026, 12, 10));
            expect(choice).toEqual({ mode, ...kept });
        }
    });

    it("first picks what today gives, ignoring the switches", () => {
        const allOff: SeasonalChoice = { mode: "off", off: [...SEASONAL_THEME_IDS], picked: null };
        expect(withMode(allOff, "pick", on(2026, 10, 20)).picked).toBe("halloween");
        expect(withMode(allOff, "pick", on(2030, 12, 1)).picked).toBe("christmas");
        expect(withMode(allOff, "pick", on(2026, 7, 1))).toEqual({ ...allOff, mode: "pick", picked: "summer" });
        expect(withMode(allOff, "automatic", on(2026, 7, 1)).picked).toBeNull();
    });
});

describe("seasonalPreference", () => {
    const fallback = { mode: "off", off: [], picked: null };
    const read = (raw: string) => {
        localStorage.setItem(SEASONAL_STORAGE_KEY, raw);
        return seasonalPreference.get();
    };

    it("starts Off and round-trips a choice", () => {
        expect(SEASONAL_STORAGE_KEY).toBe("worktime:seasonal:v1");
        expect(seasonalPreference.get()).toEqual(fallback);
        const choice: SeasonalChoice = { mode: "pick", off: ["fall"], picked: "winter" };
        seasonalPreference.set(choice);
        expect(JSON.parse(localStorage.getItem(SEASONAL_STORAGE_KEY) ?? "")).toEqual(choice);
        expect(seasonalPreference.get()).toEqual(choice);
    });

    it("falls back to the default for unusable values", () => {
        for (const raw of ["", "{broken", "null", "7", "[]", '"pick"', "{}", '{"mode":"always","off":["fall"]}']) {
            expect(read(raw), raw).toEqual(fallback);
        }
    });

    it("drops unknown ids and fills in missing fields", () => {
        expect(read('{"mode":"automatic","off":["easter","fall",3,"fall","winter"],"picked":"easter"}')).toEqual({
            mode: "automatic", off: ["winter", "fall"], picked: null,
        });
        expect(read('{"mode":"automatic"}')).toEqual({ mode: "automatic", off: [], picked: null });
        expect(read('{"mode":"pick","off":"fall","picked":"spring"}')).toEqual({
            mode: "pick", off: [], picked: "spring",
        });
    });

    it("returns the same object until the stored value changes", () => {
        const first = read('{"mode":"automatic","off":["fall"]}');
        expect(seasonalPreference.get()).toBe(first);
        expect(read('{"mode":"automatic","off":[]}')).not.toBe(first);
    });
});

describe("look date", () => {
    const setNow = (day: number) => vi.setSystemTime(new Date(2026, 9, day, 23, 59));

    it("moves to today only when refreshed, and notifies once per change", () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        setNow(14);
        refreshLookDay();
        const listener = vi.fn();
        const unsubscribe = subscribeToLookDay(listener);
        const before = getLookDay();
        expect(before).toEqual(on(2026, 10, 14));
        refreshLookDay();
        expect(getLookDay()).toBe(before);
        expect(listener).not.toHaveBeenCalled();

        setNow(15);
        expect(getLookDay()).toBe(before);
        refreshLookDay();
        expect(getLookDay()).toEqual(on(2026, 10, 15));
        expect(listener).toHaveBeenCalledTimes(1);

        unsubscribe();
        setNow(16);
        refreshLookDay();
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it("is already today when a seasonal choice is announced, from this tab or another", () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        setNow(14);
        refreshLookDay();
        const seen: number[] = [];
        const unsubscribe = seasonalPreference.subscribe(() => void seen.push(getLookDay().day));

        setNow(15);
        seasonalPreference.set(automatic());
        setNow(16);
        window.dispatchEvent(new StorageEvent("storage", { key: SEASONAL_STORAGE_KEY }));
        expect(seen).toEqual([15, 16]);

        unsubscribe();
        setNow(17);
        seasonalPreference.set(automatic("fall"));
        expect(getLookDay().day).toBe(17);
    });
});
