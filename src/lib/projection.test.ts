import { describe, expect, it } from "vitest";
import { addProjectedDuration, addProjectWorkableDuration, combinedProjectFinish, extendFinishForBlocks } from "./projection";
import type { WorkableWeekday } from "../state/types";

function expectLocal(date: Date, year: number, month: number, day: number, hours: number, minutes: number) {
    expect([
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
        date.getHours(),
        date.getMinutes(),
    ]).toEqual([year, month, day, hours, minutes]);
}

describe("addProjectedDuration", () => {
    it("keeps work that fits before the cutoff on the same day", () => {
        const finish = addProjectedDuration(new Date(2026, 0, 10, 20, 0), 60 * 60_000, "22:00");
        expectLocal(finish, 2026, 0, 10, 21, 0);
    });

    it("stops at the cutoff and resumes at local midnight", () => {
        const finish = addProjectedDuration(new Date(2026, 0, 10, 20, 0), 3 * 60 * 60_000, "22:00");
        expectLocal(finish, 2026, 0, 11, 1, 0);
    });

    it("rolls across multiple cutoff boundaries", () => {
        const finish = addProjectedDuration(new Date(2026, 0, 10, 21, 0), 25 * 60 * 60_000, "22:00");
        expectLocal(finish, 2026, 0, 12, 2, 0);
    });

    it("moves starts at or after the cutoff to the next local day", () => {
        expectLocal(addProjectedDuration(new Date(2026, 0, 10, 22, 0), 60 * 60_000, "22:00"), 2026, 0, 11, 1, 0);
        expectLocal(addProjectedDuration(new Date(2026, 0, 10, 23, 0), 60 * 60_000, "22:00"), 2026, 0, 11, 1, 0);
    });

    it("treats a midnight cutoff as the following midnight", () => {
        const finish = addProjectedDuration(new Date(2026, 0, 10, 23, 0), 2 * 60 * 60_000, "00:00");
        expectLocal(finish, 2026, 0, 11, 1, 0);
    });
});

describe("extendFinishForBlocks", () => {
    const start = new Date(2026, 0, 10, 10, 0);
    const finish = new Date(2026, 0, 10, 12, 0);
    const at = (hours: number, minutes: number) => new Date(2026, 0, 10, hours, minutes);

    it("leaves the finish unchanged with no blocks", () => {
        expect(extendFinishForBlocks(start, finish, [])).toEqual(finish);
    });

    it("pushes a finish later by a block that starts before it", () => {
        const result = extendFinishForBlocks(start, finish, [{ start: at(11, 0), end: at(11, 10) }]);
        expectLocal(result, 2026, 0, 10, 12, 10);
    });

    it("ignores a block that starts at the finish", () => {
        const result = extendFinishForBlocks(start, finish, [{ start: at(12, 0), end: at(12, 10) }]);
        expect(result).toEqual(finish);
    });

    it("counts overlapping blocks once", () => {
        const result = extendFinishForBlocks(start, finish, [
            { start: at(11, 0), end: at(11, 10) },
            { start: at(11, 5), end: at(11, 20) },
        ]);
        expectLocal(result, 2026, 0, 10, 12, 20);
    });

    it("pulls in a further block when the finish moves past its start", () => {
        const result = extendFinishForBlocks(start, finish, [
            { start: at(11, 0), end: at(11, 10) },
            { start: at(12, 5), end: at(12, 15) },
        ]);
        expectLocal(result, 2026, 0, 10, 12, 20);
    });

    it("only counts the part of a block after start-of-projection", () => {
        const result = extendFinishForBlocks(start, finish, [{ start: at(9, 50), end: at(10, 10) }]);
        expectLocal(result, 2026, 0, 10, 12, 10);
    });

    it("ignores a block that ends before start-of-projection", () => {
        const result = extendFinishForBlocks(start, finish, [{ start: at(9, 0), end: at(9, 50) }]);
        expect(result).toEqual(finish);
    });

    it("caps the finish at 14 days past start-of-projection", () => {
        const blocks = Array.from({ length: 15 }, (_, index) => ({
            start: new Date(start.getTime() + index * 24 * 60 * 60_000),
            end: new Date(start.getTime() + (index + 1) * 24 * 60 * 60_000),
        }));
        const result = extendFinishForBlocks(start, finish, blocks);
        expect(result.getTime()).toBe(start.getTime() + 14 * 24 * 60 * 60_000);
    });

    it("leaves a finish already past the cap unchanged", () => {
        const cappedStart = new Date(2026, 2, 10, 10, 0);
        const beyondCap = new Date(cappedStart.getTime() + 20 * 24 * 60 * 60_000);
        const result = extendFinishForBlocks(cappedStart, beyondCap, [
            { start: new Date(cappedStart.getTime() + 60 * 60_000), end: new Date(cappedStart.getTime() + 70 * 60_000) },
        ]);
        expect(result.getTime()).toBe(beyondCap.getTime());
    });

    it("caps a finish just below the cap at the cap instead of an earlier time", () => {
        const cappedStart = new Date(2026, 2, 10, 10, 0);
        const justBelowCap = new Date(cappedStart.getTime() + 13 * 24 * 60 * 60_000 + 23 * 60 * 60_000 + 50 * 60_000);
        const result = extendFinishForBlocks(cappedStart, justBelowCap, [
            { start: new Date(cappedStart.getTime() + 60 * 60_000), end: new Date(cappedStart.getTime() + 90 * 60_000) },
        ]);
        expect(result.getTime()).toBe(cappedStart.getTime() + 14 * 24 * 60 * 60_000);
    });

    it("ignores a block that starts strictly after the finish", () => {
        const result = extendFinishForBlocks(start, finish, [{ start: at(13, 0), end: at(13, 10) }]);
        expect(result).toEqual(finish);
    });

    it("gives the same result for unsorted input as for sorted input", () => {
        const blocks = [
            { start: at(12, 5), end: at(12, 15) },
            { start: at(11, 0), end: at(11, 10) },
            { start: at(11, 5), end: at(11, 20) },
        ];
        const sorted = [...blocks].sort((left, right) => left.start.getTime() - right.start.getTime() || left.end.getTime() - right.end.getTime());
        expect(extendFinishForBlocks(start, finish, blocks).getTime())
            .toBe(extendFinishForBlocks(start, finish, sorted).getTime());
        expectLocal(extendFinishForBlocks(start, finish, blocks), 2026, 0, 10, 12, 30);
    });
});

describe("project workable-time projection", () => {
    const weekdays = { workableStart: "09:00", workableEnd: "17:00", workableDays: [1, 2, 3, 4, 5] as WorkableWeekday[] };

    it("rolls Friday overflow to Monday", () => {
        const finish = addProjectWorkableDuration(new Date(2026, 0, 9, 16, 0), 2 * 60 * 60_000, weekdays);
        expectLocal(finish, 2026, 0, 12, 10, 0);
    });

    it("moves work before the window to that day's start", () => {
        const finish = addProjectWorkableDuration(new Date(2026, 0, 12, 7, 0), 60 * 60_000, weekdays);
        expectLocal(finish, 2026, 0, 12, 10, 0);
    });

    it("combines differently scheduled projects without counting work simultaneously", () => {
        const finish = combinedProjectFinish(new Date(2026, 0, 9, 16, 0), [
            { durationMs: 2 * 60 * 60_000, schedule: weekdays },
            { durationMs: 2 * 60 * 60_000, schedule: { workableStart: "08:00", workableEnd: "12:00", workableDays: [6] } },
        ]);
        expectLocal(finish, 2026, 0, 12, 10, 0);
    });

    it("adds workloads that share the same schedule", () => {
        const finish = combinedProjectFinish(new Date(2026, 0, 12, 9, 0), [
            { durationMs: 2 * 60 * 60_000, schedule: weekdays },
            { durationMs: 3 * 60 * 60_000, schedule: weekdays },
        ]);
        expectLocal(finish, 2026, 0, 12, 14, 0);
    });

    it("preempts a broad window when a narrower project window opens", () => {
        const finish = combinedProjectFinish(new Date(2026, 0, 12, 9, 0), [
            { durationMs: 7 * 60 * 60_000, schedule: weekdays },
            { durationMs: 2 * 60 * 60_000, schedule: { workableStart: "10:00", workableEnd: "12:00", workableDays: [1] } },
        ]);
        expectLocal(finish, 2026, 0, 13, 10, 0);
    });
});
