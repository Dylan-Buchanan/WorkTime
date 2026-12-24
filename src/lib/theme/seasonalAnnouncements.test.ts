import { describe, expect, it } from "vitest";
import { announcementFor, type AnnouncedRuns } from "./seasonalAnnouncements";
import { localDay, type SeasonalChoice } from "./seasonal";

const automatic: SeasonalChoice = { mode: "automatic", off: [], picked: null };

function visits() {
    let marks: AnnouncedRuns = {};
    return (month: number, day: number, year = 2026, choice = automatic) => {
        const result = announcementFor(choice, { year, month, day }, marks);
        marks = result.announced;
        return result.announce?.id;
    };
}

describe("announcementFor", () => {
    it("announces once per run from August through the end of Winter", () => {
        const visit = visits();
        const events = [];
        for (const date = new Date(2026, 7, 1); date < new Date(2027, 2, 1); date.setDate(date.getDate() + 1)) {
            const { month, day, year } = localDay(date);
            const id = visit(month, day, year);
            if (id) events.push([month, day, id]);
        }
        expect(events).toEqual([
            [8, 1, "summer"], [9, 1, "fall"], [10, 15, "halloween"],
            [11, 23, "thanksgiving"], [12, 1, "christmas"], [12, 27, "winter"],
            [2, 8, "valentines"],
        ]);
    });

    it("counts the underlying Fall even when the first visit is during Halloween", () => {
        const visit = visits();
        visit(8, 20);
        expect(visit(10, 20)).toBe("halloween");
        expect(visit(11, 1)).toBeUndefined();
    });

    it("uses the December start across New Year and Valentine's Day", () => {
        const visit = visits();
        expect(visit(12, 27)).toBe("winter");
        expect(visit(1, 1, 2027)).toBeUndefined();
        expect(visit(2, 15, 2027)).toBeUndefined();
    });

    it("starts Winter on Dec 1 with Christmas off", () => {
        expect(visits()(12, 1, 2026, { ...automatic, off: ["christmas"] })).toBe("winter");
    });

    it("clips Thanksgiving in 2030 only when Christmas takes over", () => {
        const day = { year: 2030, month: 11, day: 28 };
        expect(announcementFor(automatic, day, {}).announce?.until).toEqual({ ...day, day: 30 });
        expect(announcementFor({ ...automatic, off: ["christmas"] }, day, {}).announce?.until)
            .toEqual({ year: 2030, month: 12, day: 1 });
    });

    it.each([
        { year: 2030, off: [], last: 24 },
        { year: 2030, off: ["thanksgiving"], last: 30 },
        { year: 2031, off: [], last: 23 },
    ] satisfies { year: number; off: SeasonalChoice["off"]; last: number }[])(
        "names Nov $last as Fall's last day in $year with $off off",
        ({ year, off, last }) => {
            expect(announcementFor({ ...automatic, off }, { year, month: 9, day: 1 }, {}).announce)
                .toEqual({ id: "fall", until: { year, month: 11, day: last } });
        },
    );

    it.each(["pick", "off"] as const)("leaves marks alone in %s", (mode) => {
        expect(announcementFor({ ...automatic, mode, picked: "fall" }, localDay(new Date()), {}))
            .toEqual({ announce: null, announced: {} });
    });
});
