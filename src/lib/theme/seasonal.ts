import { refreshLookDay, type LocalDay } from "./lookDate";
import { createSurfacePreference, type SurfacePreference } from "./surfacePreference";

export { localDay } from "./lookDate";
export type { LocalDay } from "./lookDate";

/** The inline script in `index.html` repeats this key, these ids, and the date rules. */
export const SEASONAL_STORAGE_KEY = "worktime:seasonal:v1";

/** Calendar order from Winter. Settings lists them in this order. */
export const SEASONAL_THEME_IDS = [
    "winter",
    "valentines",
    "spring",
    "summer",
    "fall",
    "halloween",
    "thanksgiving",
    "christmas",
] as const;

export type SeasonalThemeId = (typeof SEASONAL_THEME_IDS)[number];
export type SeasonId = "winter" | "spring" | "summer" | "fall";
export type OccasionId = Exclude<SeasonalThemeId, SeasonId>;

export const SEASONAL_THEME_LABELS: Record<SeasonalThemeId, string> = {
    winter: "Winter",
    valentines: "Valentine's Day",
    spring: "Spring",
    summer: "Summer",
    fall: "Fall",
    halloween: "Halloween",
    thanksgiving: "Thanksgiving",
    christmas: "Christmas",
};

export type SeasonalMode = "off" | "automatic" | "pick";

export interface SeasonalChoice {
    mode: SeasonalMode;
    /** The Seasonal themes whose Automatic switch is off. */
    off: SeasonalThemeId[];
    picked: SeasonalThemeId | null;
}

const DEFAULT_SEASONAL_CHOICE: SeasonalChoice = { mode: "off", off: [], picked: null };
const SEASONAL_MODES: readonly unknown[] = ["off", "automatic", "pick"] satisfies SeasonalMode[];

function parseChoice(raw: string): SeasonalChoice | null {
    let value: Partial<Record<keyof SeasonalChoice, unknown>> | null;
    try {
        value = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!value || !SEASONAL_MODES.includes(value.mode)) return null;
    const { mode, off, picked } = value;
    return {
        mode: mode as SeasonalMode,
        off: Array.isArray(off) ? SEASONAL_THEME_IDS.filter((id) => off.includes(id)) : [],
        picked: SEASONAL_THEME_IDS.find((id) => id === picked) ?? null,
    };
}

// React compares snapshots by identity, so equal stored text must read as the
// same object.
let lastParsed: { raw: string; choice: SeasonalChoice | null } | undefined;

const store = createSurfacePreference<SeasonalChoice>({
    key: SEASONAL_STORAGE_KEY,
    fallback: DEFAULT_SEASONAL_CHOICE,
    parse: (raw) => {
        if (lastParsed?.raw !== raw) lastParsed = { raw, choice: parseChoice(raw) };
        return lastParsed.choice;
    },
    serialize: (choice) => JSON.stringify(choice),
});

/**
 * How Seasonal themes work on this Surface. A change, in this tab or another,
 * moves the look to today's date before subscribers hear about it.
 */
export const seasonalPreference: SurfacePreference<SeasonalChoice> = {
    get: store.get,
    set: (choice) => {
        refreshLookDay();
        store.set(choice);
    },
    subscribe: (listener) =>
        store.subscribe((choice) => {
            refreshLookDay();
            listener(choice);
        }),
};

/** Fourth Thursday of November, as a day of the month. */
function thanksgivingThursday(year: number): number {
    const first = new Date(Date.UTC(year, 10, 1)).getUTCDay();
    return 22 + ((4 - first + 7) % 7);
}

function lastDayOfFebruary(year: number): number {
    return new Date(Date.UTC(year, 2, 0)).getUTCDate();
}

/** The run that starts in `year`. */
function runStartingIn(id: SeasonalThemeId, year: number): { start: LocalDay; end: LocalDay } {
    const run = (startMonth: number, startDay: number, endMonth: number, endDay: number, endYear = year) => ({
        start: { year, month: startMonth, day: startDay },
        end: { year: endYear, month: endMonth, day: endDay },
    });
    switch (id) {
        case "winter": return run(12, 1, 2, lastDayOfFebruary(year + 1), year + 1);
        case "valentines": return run(2, 8, 2, 14);
        case "spring": return run(3, 1, 5, 31);
        case "summer": return run(6, 1, 8, 31);
        case "fall": return run(9, 1, 11, 30);
        case "halloween": return run(10, 15, 10, 31);
        case "thanksgiving": {
            const thursday = thanksgivingThursday(year);
            const sunday = thursday + 3;
            return sunday > 30 ? run(11, thursday - 3, 12, sunday - 30) : run(11, thursday - 3, 11, sunday);
        }
        case "christmas": return run(12, 1, 12, 26);
    }
}

/** Orders days as plain numbers, so daylight saving cannot matter. */
const dayNumber = ({ year, month, day }: LocalDay) => year * 10000 + month * 100 + day;

/** First and last day of the run that contains `day`. A Winter run crosses New Year. */
export function runOf(id: SeasonalThemeId, day: LocalDay): { start: LocalDay; end: LocalDay } | null {
    const runs = [runStartingIn(id, day.year), runStartingIn(id, day.year - 1)];
    return runs.find(({ start, end }) => dayNumber(start) <= dayNumber(day) && dayNumber(day) <= dayNumber(end)) ?? null;
}

/** The run that contains `day`, or the next one to start after it. */
export function currentOrNextRun(id: SeasonalThemeId, day: LocalDay): { start: LocalDay; end: LocalDay } {
    const current = runOf(id, day);
    if (current) return current;
    const thisYear = runStartingIn(id, day.year);
    return dayNumber(day) < dayNumber(thisYear.start) ? thisYear : runStartingIn(id, day.year + 1);
}

export function seasonOn(day: LocalDay): SeasonId {
    if (runOf("spring", day)) return "spring";
    if (runOf("summer", day)) return "summer";
    if (runOf("fall", day)) return "fall";
    return "winter";
}

const OCCASIONS_BY_PRIORITY: readonly OccasionId[] = ["christmas", "thanksgiving", "halloween", "valentines"];

/** In priority order: Christmas before Thanksgiving. Usually empty or one. */
export function occasionsOn(day: LocalDay): OccasionId[] {
    return OCCASIONS_BY_PRIORITY.filter((id) => runOf(id, day) !== null);
}

/** The Seasonal theme that shows, or null when the Palette does. */
export function resolveSeasonalTheme(choice: SeasonalChoice, day: LocalDay): SeasonalThemeId | null {
    if (choice.mode === "off") return null;
    if (choice.mode === "pick") return choice.picked;
    return [...occasionsOn(day), seasonOn(day)].find((id) => !choice.off.includes(id)) ?? null;
}

/** The first change to Pick one picks what the date gives, ignoring the switches. */
export function withMode(choice: SeasonalChoice, mode: SeasonalMode, day: LocalDay): SeasonalChoice {
    const picked = mode === "pick" ? choice.picked ?? occasionsOn(day)[0] ?? seasonOn(day) : choice.picked;
    return { ...choice, mode, picked };
}

export function withSwitch(choice: SeasonalChoice, id: SeasonalThemeId, on: boolean): SeasonalChoice {
    return {
        ...choice,
        off: SEASONAL_THEME_IDS.filter((other) => (other === id ? !on : choice.off.includes(other))),
    };
}
