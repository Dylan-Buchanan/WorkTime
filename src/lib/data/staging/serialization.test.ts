import { describe, expect, it } from "vitest";
import { canonicalJson, creditValuesEqual, deepValuesEqual, isCreditValueKey } from "./serialization";

describe("creditValuesEqual", () => {
    it("treats values that match at single precision as equal", () => {
        expect(creditValuesEqual(0.1 + 0.2, 0.3)).toBe(true);
        expect(creditValuesEqual(0, 0)).toBe(true);
        expect(creditValuesEqual(25, 25)).toBe(true);
    });

    it("keeps values that differ at single precision unequal", () => {
        expect(creditValuesEqual(1, 1.5)).toBe(false);
        expect(creditValuesEqual(0, 1)).toBe(false);
    });

    it("falls back to strict equality for non-numbers", () => {
        expect(creditValuesEqual("1", "1")).toBe(true);
        expect(creditValuesEqual("1", 1)).toBe(false);
        expect(creditValuesEqual(null, null)).toBe(true);
        expect(creditValuesEqual(null, 0)).toBe(false);
        expect(creditValuesEqual(undefined, undefined)).toBe(true);
    });
});

describe("isCreditValueKey", () => {
    it("accepts exactly the two Work period credit keys", () => {
        expect(isCreditValueKey("completed_pomodoros")).toBe(true);
        expect(isCreditValueKey("duration_minutes")).toBe(true);
        expect(isCreditValueKey("target_pomodoros")).toBe(false);
        expect(isCreditValueKey("duration")).toBe(false);
    });
});

describe("canonicalJson", () => {
    it("serializes a credit number at single precision", () => {
        expect(canonicalJson({ completed_pomodoros: 0.1 + 0.2 })).toBe(canonicalJson({ completed_pomodoros: 0.3 }));
        expect(canonicalJson({ duration_minutes: 0.1 + 0.2 })).toBe(canonicalJson({ duration_minutes: 0.3 }));
    });

    it("leaves every other key and every non-number credit value exact", () => {
        expect(canonicalJson({ target_pomodoros: 0.1 + 0.2 })).not.toBe(canonicalJson({ target_pomodoros: 0.3 }));
        expect(canonicalJson({ completed_pomodoros: "0.30000000000000004" }))
            .not.toBe(canonicalJson({ completed_pomodoros: "0.3" }));
    });

    it("still ignores object key ordering", () => {
        expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }));
    });
});

describe("deepValuesEqual", () => {
    it("treats a task whose completed Work period credit matches at single precision as unchanged", () => {
        expect(deepValuesEqual(
            { completed_pomodoros: 0.1 + 0.2 },
            { completed_pomodoros: 0.3 },
        )).toBe(true);
    });

    it("treats a Slice log whose duration matches at single precision as unchanged", () => {
        expect(deepValuesEqual(
            { duration_minutes: 0.1 + 0.2 },
            { duration_minutes: 0.3 },
        )).toBe(true);
    });

    it("keeps exact comparison for every other numeric field", () => {
        expect(deepValuesEqual(
            { target_pomodoros: 0.30000000000000004 },
            { target_pomodoros: 0.3 },
        )).toBe(false);
    });

    it("keeps credit values that differ at single precision unequal", () => {
        expect(deepValuesEqual({ completed_pomodoros: 1 }, { completed_pomodoros: 1.5 })).toBe(false);
        expect(deepValuesEqual({ duration_minutes: 0.4 }, { duration_minutes: 0.5 })).toBe(false);
    });

    it("treats equal zero credit as unchanged", () => {
        expect(deepValuesEqual({ completed_pomodoros: 0 }, { completed_pomodoros: 0 })).toBe(true);
    });

    it("applies the rule to a task nested inside a record map", () => {
        expect(deepValuesEqual(
            { tasks: { a: { completed_pomodoros: 0.1 + 0.2 } } },
            { tasks: { a: { completed_pomodoros: 0.3 } } },
        )).toBe(true);
    });

    it("applies the rule to a Slice log nested inside an array", () => {
        expect(deepValuesEqual(
            { logs: [{ duration_minutes: 0.1 + 0.2 }] },
            { logs: [{ duration_minutes: 0.3 }] },
        )).toBe(true);
    });
});
