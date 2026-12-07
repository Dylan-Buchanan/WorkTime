import { describe, expect, it } from "vitest";
import { MAX_PROJECT_PRIORITY, MIN_PROJECT_PRIORITY, normalizeProjectPriority } from "./projectPriority";

describe("normalizeProjectPriority", () => {
    it("exports the 0..99 range", () => {
        expect(MIN_PROJECT_PRIORITY).toBe(0);
        expect(MAX_PROJECT_PRIORITY).toBe(99);
    });

    it("keeps 0, 42, and 99", () => {
        expect(normalizeProjectPriority(0)).toBe(0);
        expect(normalizeProjectPriority(42)).toBe(42);
        expect(normalizeProjectPriority(99)).toBe(99);
    });

    it("drops values outside the range or not whole numbers", () => {
        expect(normalizeProjectPriority(-1)).toBeUndefined();
        expect(normalizeProjectPriority(100)).toBeUndefined();
        expect(normalizeProjectPriority(1.5)).toBeUndefined();
    });

    it("drops non-numeric values", () => {
        expect(normalizeProjectPriority("3")).toBeUndefined();
        expect(normalizeProjectPriority(null)).toBeUndefined();
        expect(normalizeProjectPriority(undefined)).toBeUndefined();
        expect(normalizeProjectPriority(Number.NaN)).toBeUndefined();
    });
});
