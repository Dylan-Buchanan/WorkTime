import { describe, expect, it } from "vitest";
import { dateKey, nextWeekStart, startOfWeek, weekStartDate, weekStartKey } from "./calendarWeek";

const NOW = new Date(2026, 11, 9, 12, 0, 0, 0); // Wednesday 2026-12-09 12:00 local.

describe("calendarWeek", () => {
    it("resolves the local Monday that starts a week", () => {
        expect(dateKey(startOfWeek(NOW))).toBe("2026-12-07");
        expect(weekStartKey(new Date(2026, 11, 13, 23, 30))).toBe("2026-12-07");
        expect(weekStartKey(new Date(2026, 11, 14, 0, 30))).toBe("2026-12-14");
        expect(weekStartDate("2026-12-07").getTime()).toBe(new Date(2026, 11, 7, 0, 0, 0, 0).getTime());
        expect(dateKey(nextWeekStart("2026-12-07"))).toBe("2026-12-14");
    });
});
