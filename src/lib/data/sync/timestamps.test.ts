import { describe, expect, it } from "vitest";
import {
    canonicalTimestamp,
    compareTimestamps,
    InvalidTimestampError,
    nowTimestamp,
    sameTimestamp,
    strictlyAfter,
} from "./timestamps";

describe("canonicalTimestamp", () => {
    it("converts every offset form and fractional width to UTC microseconds", () => {
        expect(canonicalTimestamp("2026-01-02T03:04:05+00:00")).toBe("2026-01-02T03:04:05.000000Z");
        expect(canonicalTimestamp("2026-01-02T03:04:05Z")).toBe("2026-01-02T03:04:05.000000Z");
        expect(canonicalTimestamp("2026-01-02T03:04:05.12+00:00")).toBe("2026-01-02T03:04:05.120000Z");
        expect(canonicalTimestamp("2026-01-02T03:04:05.123Z")).toBe("2026-01-02T03:04:05.123000Z");
        expect(canonicalTimestamp("2026-01-02T03:04:05.123456+00:00")).toBe("2026-01-02T03:04:05.123456Z");
        expect(canonicalTimestamp("2026-01-02T03:04:05.123456789Z")).toBe("2026-01-02T03:04:05.123456Z");
        expect(canonicalTimestamp("2026-01-02T03:04:05-05:00")).toBe("2026-01-02T08:04:05.000000Z");
        expect(canonicalTimestamp("2026-01-02T03:04:05+02:30")).toBe("2026-01-02T00:34:05.000000Z");
    });

    it("throws a typed error for unparseable input, including date-only values", () => {
        expect(() => canonicalTimestamp("garbage")).toThrow(InvalidTimestampError);
        expect(() => canonicalTimestamp("2026-01-02")).toThrow(InvalidTimestampError);
        expect(() => canonicalTimestamp("2026-13-02T00:00:00Z")).toThrow(InvalidTimestampError);
        expect(() => canonicalTimestamp("2026-02-30T00:00:00Z")).toThrow(InvalidTimestampError);
        expect(() => canonicalTimestamp("2026-01-02T25:00:00Z")).toThrow(InvalidTimestampError);
    });
});

describe("compareTimestamps", () => {
    it("orders canonical strings across the microsecond boundary", () => {
        expect(compareTimestamps("2026-01-02T00:00:00.123456Z", "2026-01-02T00:00:00.123456Z")).toBe(0);
        expect(compareTimestamps("2026-01-02T00:00:00.123456Z", "2026-01-02T00:00:00.123457Z")).toBe(-1);
        expect(compareTimestamps("2026-01-02T00:00:00.123457Z", "2026-01-02T00:00:00.123456Z")).toBe(1);
        expect(compareTimestamps("2026-01-02T00:00:00.999999Z", "2026-01-02T00:00:01.000000Z")).toBe(-1);
    });

    it("orders non-canonical writer forms by moment, not by text", () => {
        // Same moment written three ways: equal, not ordered by the offset text.
        expect(compareTimestamps("2026-01-02T03:04:05Z", "2026-01-02T03:04:05.000000+00:00")).toBe(0);
        expect(compareTimestamps("2026-01-02T05:04:05+02:00", "2026-01-02T03:04:05.000001Z")).toBe(-1);
    });
});

describe("sameTimestamp", () => {
    it("treats different writer forms of one moment as equal", () => {
        expect(sameTimestamp("2026-01-02T03:04:05.123Z", "2026-01-02T03:04:05.123000Z")).toBe(true);
        expect(sameTimestamp("2026-01-02T03:04:05.12+00:00", "2026-01-02T03:04:05.120000Z")).toBe(true);
        expect(sameTimestamp("2026-01-02T05:04:05+02:00", "2026-01-02T03:04:05.000000Z")).toBe(true);
    });

    it("does not treat different moments or one unreadable stamp as equal", () => {
        expect(sameTimestamp("2026-01-02T03:04:05.123456Z", "2026-01-02T03:04:05.123457Z")).toBe(false);
        expect(sameTimestamp("2026-01-02T03:04:05.123Z", "garbage")).toBe(false);
        expect(sameTimestamp("garbage", "garbage")).toBe(true);
        expect(sameTimestamp(null, null)).toBe(true);
        expect(sameTimestamp(undefined, undefined)).toBe(true);
        expect(sameTimestamp(null, "2026-01-02T03:04:05.123Z")).toBe(false);
    });
});

describe("strictlyAfter", () => {
    it("adds exactly one microsecond", () => {
        expect(strictlyAfter("2026-01-02T00:00:00.123456Z")).toBe("2026-01-02T00:00:00.123457Z");
        expect(strictlyAfter("2026-01-02T00:00:00.123Z")).toBe("2026-01-02T00:00:00.123001Z");
    });

    it("carries into the next second", () => {
        expect(strictlyAfter("2026-01-02T00:00:00.999999Z")).toBe("2026-01-02T00:00:01.000000Z");
        expect(strictlyAfter("2026-01-02T23:59:59.999999Z")).toBe("2026-01-03T00:00:00.000000Z");
    });

    it("accepts a non-canonical input and returns canonical form", () => {
        expect(strictlyAfter("2026-01-02T03:04:05.12+00:00")).toBe("2026-01-02T03:04:05.120001Z");
    });
});

describe("nowTimestamp", () => {
    it("renders a Date with microseconds set to zero", () => {
        expect(nowTimestamp(new Date("2026-01-02T03:04:05.123Z"))).toBe("2026-01-02T03:04:05.123000Z");
        expect(nowTimestamp(new Date("2026-01-02T03:04:05.000Z"))).toBe("2026-01-02T03:04:05.000000Z");
    });
});
