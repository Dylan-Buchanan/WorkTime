import { describe, expect, it } from "vitest";
import type { WorkableWeekday } from "../state/types";
import { formatScheduleTime, isProjectWorkableNow } from "./projectSchedule";

const MONDAY = new Date(2026, 7, 10);
const FRIDAY = new Date(2026, 7, 14);
const SATURDAY = new Date(2026, 7, 15);

function weekdayProject() {
    return {
        workableStart: "09:00",
        workableEnd: "17:00",
        workableDays: [1, 2, 3, 4, 5] as WorkableWeekday[],
    };
}

function at(day: Date, hours: number, minutes: number): Date {
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes, 0, 0);
}

describe("isProjectWorkableNow", () => {
    it("is false at 08:59 before the window starts", () => {
        expect(isProjectWorkableNow(weekdayProject(), at(MONDAY, 8, 59))).toBe(false);
    });

    it("is true at 09:00 when the window opens", () => {
        expect(isProjectWorkableNow(weekdayProject(), at(MONDAY, 9, 0))).toBe(true);
    });

    it("is true at 16:50 with exactly 10 minutes left", () => {
        expect(isProjectWorkableNow(weekdayProject(), at(FRIDAY, 16, 50))).toBe(true);
    });

    it("is false at 16:51 with fewer than 10 minutes left", () => {
        expect(isProjectWorkableNow(weekdayProject(), at(FRIDAY, 16, 51))).toBe(false);
    });

    it("is false on Saturday at noon", () => {
        expect(isProjectWorkableNow(weekdayProject(), at(SATURDAY, 12, 0))).toBe(false);
    });

    it("uses the Project's own schedule", () => {
        const project = {
            workableStart: "10:00",
            workableEnd: "14:00",
            workableDays: [6] as WorkableWeekday[],
        };
        expect(isProjectWorkableNow(project, at(SATURDAY, 13, 50))).toBe(true);
        expect(isProjectWorkableNow(project, at(SATURDAY, 13, 51))).toBe(false);
        expect(isProjectWorkableNow(project, at(MONDAY, 12, 0))).toBe(false);
    });
});

describe("formatScheduleTime", () => {
    it("formats wall-clock times", () => {
        expect(formatScheduleTime("09:00")).toBe("9:00 AM");
        expect(formatScheduleTime("17:00")).toBe("5:00 PM");
        expect(formatScheduleTime("00:30")).toBe("12:30 AM");
        expect(formatScheduleTime("12:00")).toBe("12:00 PM");
    });
});
