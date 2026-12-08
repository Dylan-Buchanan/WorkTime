import { describe, expect, it } from "vitest";
import {
    NEUTRAL_PROJECT_COLOUR,
    careActivityLabel,
    dayParts,
    formatDueDate,
    formatFreeMinutes,
    formatTime,
    formatTimeRange,
    formatWorkPeriods,
    projectAccentColour,
    workEntryStyle,
    workTitleStyle,
} from "./agendaStyles";

describe("agendaStyles", () => {
    it("falls back to a theme-relative neutral for an unknown Project", () => {
        expect(projectAccentColour(undefined)).toBe(NEUTRAL_PROJECT_COLOUR);
        expect(projectAccentColour("   ")).toBe(NEUTRAL_PROJECT_COLOUR);
        expect(projectAccentColour("#6366f1")).toBe("#6366f1");
        expect(NEUTRAL_PROJECT_COLOUR).toContain("var(--color-neutral");
    });

    it("tints a Work entry from its accent colour", () => {
        const style = workEntryStyle("#6366f1");
        expect(style.borderLeft).toBe("3px solid #6366f1");
        expect(style.backgroundColor).toContain("color-mix");
        expect(workTitleStyle("#6366f1")).toEqual({ color: "#6366f1" });
    });

    it("formats times and Work periods for the agenda", () => {
        expect(formatTime(new Date(2026, 11, 7, 9, 5))).toBe("09:05");
        expect(formatTimeRange(new Date(2026, 11, 7, 9), new Date(2026, 11, 7, 10, 15))).toBe("09:00–10:15");
        expect(formatWorkPeriods(3)).toBe("3.0");
        expect(formatWorkPeriods(1.25)).toBe("1.3");
        expect(formatFreeMinutes(45)).toBe("45m");
        expect(formatFreeMinutes(130)).toBe("2h 10m");
    });

    it("splits a local date key into a weekday name and day number", () => {
        const parts = dayParts("2026-12-07");
        expect(parts.weekday).toBe(new Date(2026, 11, 7).toLocaleDateString(undefined, { weekday: "short" }));
        expect(parts.day).toBe("7");
    });

    it("formats a due date and a Care activity label", () => {
        expect(formatDueDate(undefined)).toBe("—");
        expect(formatDueDate("2026-12-10")).toContain("10");
        expect(careActivityLabel("potty")).toBe("Potty");
    });
});
