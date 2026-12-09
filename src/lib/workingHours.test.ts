import { describe, expect, it } from "vitest";
import { DEFAULT_WORKING_HOURS, isValidWorkingHours, resolveWorkingWindow } from "./workingHours";
import { resolvePetScheduleDay, resolvePetWorkingTimes } from "./pets/schedule";

const FALLBACK = { startOfDay: "09:00", endOfDay: "17:00" };
const HOUR_MS = 60 * 60_000;

function withTimeZone(timeZone: string, run: () => void): void {
    const previousTZ = process.env.TZ;
    process.env.TZ = timeZone;
    try {
        run();
    } finally {
        if (previousTZ === undefined) delete process.env.TZ;
        else process.env.TZ = previousTZ;
    }
}

describe("isValidWorkingHours", () => {
    it("accepts a window that ends after it starts", () => {
        expect(isValidWorkingHours("09:00", "17:00")).toBe(true);
        expect(isValidWorkingHours("00:00", "23:59")).toBe(true);
        expect(isValidWorkingHours("09:00", "09:01")).toBe(true);
    });

    it("treats an End of day of 00:00 as midnight at the end of the day", () => {
        expect(isValidWorkingHours("09:00", "00:00")).toBe(true);
        expect(isValidWorkingHours("23:59", "00:00")).toBe(true);
        expect(isValidWorkingHours("00:00", "00:00")).toBe(true);
    });

    it("rejects a window that ends at or before it starts", () => {
        expect(isValidWorkingHours("09:00", "09:00")).toBe(false);
        expect(isValidWorkingHours("17:00", "09:00")).toBe(false);
        expect(isValidWorkingHours("23:00", "06:00")).toBe(false);
    });

    it("rejects unparseable times", () => {
        expect(isValidWorkingHours("9:00", "17:00")).toBe(false);
        expect(isValidWorkingHours("09:00", "24:00")).toBe(false);
        expect(isValidWorkingHours("soon", "17:00")).toBe(false);
        expect(isValidWorkingHours("09:00", "")).toBe(false);
    });
});

describe("resolveWorkingWindow", () => {
    it("resolves a same-day window for any time on the day", () => {
        const window = resolveWorkingWindow(new Date(2026, 11, 7, 15, 30), "09:00", "17:00", FALLBACK);

        expect(window).toEqual({ start: new Date(2026, 11, 7, 9).getTime(), end: new Date(2026, 11, 7, 17).getTime() });
    });

    it("ends a 09:00-00:00 window at the next local midnight", () => {
        const window = resolveWorkingWindow(new Date(2026, 11, 7), "09:00", "00:00", FALLBACK);

        expect(window).toEqual({ start: new Date(2026, 11, 7, 9).getTime(), end: new Date(2026, 11, 8).getTime() });
        expect(window.end - window.start).toBe(15 * HOUR_MS);
    });

    it.each([
        ["17:00", "09:00"],
        ["09:00", "09:00"],
        ["soon", "17:00"],
        ["09:00", "25:00"],
    ])("uses the fallback window for %s-%s", (start, end) => {
        const window = resolveWorkingWindow(new Date(2026, 11, 7), start, end, FALLBACK);

        expect(window).toEqual({ start: new Date(2026, 11, 7, 9).getTime(), end: new Date(2026, 11, 7, 17).getTime() });
    });

    it("keeps a 00:00 end at real midnight across DST changes in America/New_York", () => {
        withTimeZone("America/New_York", () => {
            // 2026-11-01 has 25 hours (fall back); 2026-03-08 has 23 hours (spring forward).
            const fallBack = resolveWorkingWindow(new Date(2026, 10, 1, 12), "09:00", "00:00", FALLBACK);
            expect(fallBack.end).toBe(new Date(2026, 10, 2).getTime());
            expect(fallBack.end - fallBack.start).toBe(15 * HOUR_MS);

            const fullFallBackDay = resolveWorkingWindow(new Date(2026, 10, 1, 12), "00:00", "00:00", FALLBACK);
            expect(fullFallBackDay.end - fullFallBackDay.start).toBe(25 * HOUR_MS);

            const springForward = resolveWorkingWindow(new Date(2026, 2, 8, 12), "00:00", "00:00", FALLBACK);
            expect(springForward.start).toBe(new Date(2026, 2, 8).getTime());
            expect(springForward.end).toBe(new Date(2026, 2, 9).getTime());
            expect(springForward.end - springForward.start).toBe(23 * HOUR_MS);
        });
    });
});

describe("invalid Working hours fallback (D3)", () => {
    it("resolves Pet placement and Week placement to the same 09:00-17:00 window", () => {
        const now = new Date(2026, 11, 7, 12, 0);
        const startOfDay = "20:00";
        const endOfDay = "08:00";

        const week = resolveWorkingWindow(now, startOfDay, endOfDay, DEFAULT_WORKING_HOURS);
        const pet = resolvePetWorkingTimes(startOfDay, endOfDay);
        const petDay = resolvePetScheduleDay(now, startOfDay, endOfDay);

        expect(DEFAULT_WORKING_HOURS).toEqual({ startOfDay: "09:00", endOfDay: "17:00" });
        expect(week).toEqual({ start: new Date(2026, 11, 7, 9).getTime(), end: new Date(2026, 11, 7, 17).getTime() });
        expect(pet).toEqual({ startMinute: 9 * 60, endMinute: 17 * 60 });
        expect(petDay.dayStart).toEqual(new Date(2026, 11, 7, 9));
        expect(petDay.dayEnd).toEqual(new Date(2026, 11, 7, 17));
    });
});
