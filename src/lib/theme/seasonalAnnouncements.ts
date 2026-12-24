import { SEASONAL_THEME_IDS, localDay, resolveSeasonalTheme, runOf, seasonOn } from "./seasonal";
import type { LocalDay, SeasonalChoice, SeasonalThemeId } from "./seasonal";
import { createSurfacePreference } from "./surfacePreference";

/** Start date of the last run announced for each Seasonal theme on this Surface. */
export type AnnouncedRuns = Partial<Record<SeasonalThemeId, string>>;

export const announcedPreference = createSurfacePreference<AnnouncedRuns>({
    key: "worktime:seasonal-announced:v1",
    fallback: {},
    parse(raw) {
        try {
            const value = JSON.parse(raw);
            const marks: AnnouncedRuns = {};
            for (const id of SEASONAL_THEME_IDS) {
                if (typeof value?.[id] === "string") marks[id] = value[id];
            }
            return marks;
        } catch {
            return null;
        }
    },
    serialize: (marks) => JSON.stringify(marks),
});

function dateKey({ year, month, day }: LocalDay): string {
    return [year, String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
}

export function announcementFor(choice: SeasonalChoice, day: LocalDay, announced: AnnouncedRuns): {
    announce: { id: SeasonalThemeId; until: LocalDay } | null;
    announced: AnnouncedRuns;
} {
    const id = choice.mode === "automatic" ? resolveSeasonalTheme(choice, day) : null;
    const run = id && runOf(id, day);
    if (!id || !run) return { announce: null, announced };

    const start = dateKey(run.start);
    const fresh = announced[id] !== start;
    if (fresh) announced = { ...announced, [id]: start };

    // Christmas and Winter start together, so Winter still gets its own announcement.
    const season = seasonOn(day);
    const seasonRun = runOf(season, day);
    if (id !== season && seasonRun) {
        const earlier = dateKey(seasonRun.start);
        if (earlier < start && announced[season] !== earlier) announced = { ...announced, [season]: earlier };
    }

    // An Occasion can cover the end of a run. `day` itself shows `id`, so this stops there at the latest.
    let until = run.end;
    while (resolveSeasonalTheme(choice, until) !== id) {
        until = localDay(new Date(until.year, until.month - 1, until.day - 1));
    }
    return { announce: fresh ? { id, until } : null, announced };
}
