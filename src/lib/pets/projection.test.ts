import { describe, expect, it } from "vitest";
import type { PetActivityRecord, PetActivityType, PetNapRecord, PetScheduleItem } from "../../state/types";
import { buildPetSchedule } from "./schedule";
import { projectScheduleItemBlocks } from "./projection";
import type { ProjectScheduleItemBlocksInput, ScheduleItemBlock } from "./projection";

// Fixed local dates: today is Tuesday 2026-03-10 and Working hours are 09:00–18:00.
const createdAt = new Date(2026, 2, 9, 8, 0, 0, 0).toISOString();

function on(day: number, hour: number, minute = 0): Date {
    return new Date(2026, 2, day, hour, minute, 0, 0);
}

function intervalItem(overrides: Partial<PetScheduleItem> = {}): PetScheduleItem {
    return {
        id: "potty",
        activityType: "potty",
        label: "Potty",
        flexibility: "flexible",
        priority: 0,
        recurrence: { mode: "interval", minMinutes: 120, maxMinutes: 180 },
        isActive: true,
        createdAt,
        updatedAt: createdAt,
        durationMinutes: 10,
        ...overrides,
    };
}

function fixedItem(time: string, overrides: Partial<PetScheduleItem> = {}): PetScheduleItem {
    const [hours, minutes] = time.split(":").map(Number);
    const startMinutes = hours * 60 + minutes;
    return {
        id: "feed",
        activityType: "feeding",
        label: "Feed",
        flexibility: "fixed",
        priority: 0,
        recurrence: { mode: "fixed-time", time, startMinutes, endMinutes: startMinutes },
        isActive: true,
        createdAt,
        updatedAt: createdAt,
        durationMinutes: 15,
        ...overrides,
    };
}

function activity(id: string, when: Date, activityType: PetActivityType = "potty"): PetActivityRecord {
    return { id, activityType, timestamp: when.toISOString(), createdAt };
}

function nap(id: string, start: Date, end: Date | null): PetNapRecord {
    return { id, start: start.toISOString(), end: end ? end.toISOString() : null, createdAt, updatedAt: createdAt };
}

function baseInput(overrides: Partial<ProjectScheduleItemBlocksInput> = {}): ProjectScheduleItemBlocksInput {
    return {
        now: on(10, 10),
        startOfDay: "09:00",
        endOfDay: "18:00",
        scheduleItems: [],
        activityRecords: [],
        naps: [],
        rangeStart: on(10, 9),
        rangeEnd: on(13, 9),
        ...overrides,
    };
}

function day(date: Date): string {
    const pad = (value: number): string => String(value).padStart(2, "0");
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function clock(date: Date): string {
    const pad = (value: number): string => String(value).padStart(2, "0");
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function spans(blocks: ScheduleItemBlock[]): string[] {
    return blocks.map((block) => `${block.itemId} ${day(block.start)} ${clock(block.start)}-${clock(block.end)}`);
}

describe("projectScheduleItemBlocks fixed-time occurrences", () => {
    it("gives one block per day at the window start", () => {
        const blocks = projectScheduleItemBlocks(baseInput({ scheduleItems: [fixedItem("12:00")] }));

        expect(spans(blocks)).toEqual([
            "feed 03-10 12:00-12:15",
            "feed 03-11 12:00-12:15",
            "feed 03-12 12:00-12:15",
        ]);
        expect(blocks[0]).toMatchObject({ itemId: "feed", activityType: "feeding", label: "Feed" });
    });

    it("skips a fulfilled occurrence today but keeps the next day", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            now: on(10, 13),
            scheduleItems: [fixedItem("12:00")],
            activityRecords: [activity("feed-1", on(10, 12, 5), "feeding")],
            rangeEnd: on(12, 9),
        }));

        expect(spans(blocks)).toEqual(["feed 03-11 12:00-12:15"]);
    });

    it("blocks an overdue fixed-time occurrence from now", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            now: on(10, 13),
            scheduleItems: [fixedItem("12:00")],
            rangeEnd: on(10, 18),
        }));

        expect(spans(blocks)).toEqual(["feed 03-10 13:00-13:15"]);
    });

    it("gives nothing today once the schedule day has ended", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            now: on(10, 19),
            scheduleItems: [fixedItem("12:00")],
            rangeEnd: on(12, 9),
        }));

        expect(spans(blocks)).toEqual(["feed 03-11 12:00-12:15"]);
    });
});

describe("projectScheduleItemBlocks interval occurrences", () => {
    it("chains from today's schedule entry and resets on future days", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            scheduleItems: [intervalItem()],
            activityRecords: [activity("potty-1", on(10, 9, 30))],
        }));

        expect(spans(blocks)).toEqual([
            "potty 03-10 11:30-11:40",
            "potty 03-10 13:30-13:40",
            "potty 03-10 15:30-15:40",
            "potty 03-10 17:30-17:40",
            "potty 03-11 11:00-11:10",
            "potty 03-11 13:00-13:10",
            "potty 03-11 15:00-15:10",
            "potty 03-11 17:00-17:10",
            "potty 03-12 11:00-11:10",
            "potty 03-12 13:00-13:10",
            "potty 03-12 15:00-15:10",
            "potty 03-12 17:00-17:10",
        ]);
    });

    it("blocks an overdue interval occurrence from now and chains from there", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            now: on(10, 12),
            scheduleItems: [intervalItem()],
            activityRecords: [activity("potty-yesterday", on(9, 7))],
            rangeEnd: on(10, 18),
        }));

        expect(spans(blocks)).toEqual([
            "potty 03-10 12:00-12:10",
            "potty 03-10 14:00-14:10",
            "potty 03-10 16:00-16:10",
        ]);
    });

    it("uses a busy-shifted start and agrees with the Pet page schedule", () => {
        const scheduleItems = [intervalItem()];
        const activityRecords = [activity("potty-1", on(10, 9, 30))];
        const busyIntervals = [{ start: on(10, 11), end: on(10, 11, 45) }];
        const input = baseInput({
            scheduleItems,
            activityRecords,
            busyIntervals,
            rangeEnd: on(10, 18),
        });

        const blocks = projectScheduleItemBlocks(input);
        const entry = buildPetSchedule({
            now: input.now,
            startOfDay: input.startOfDay,
            endOfDay: input.endOfDay,
            scheduleItems,
            activityRecords,
            naps: [],
            busyIntervals,
        }).entries.find((candidate) => candidate.itemId === "potty");

        expect(entry?.start).toEqual(on(10, 11, 45));
        expect(blocks[0].start).toEqual(entry?.start);
        expect(spans(blocks)).toEqual([
            "potty 03-10 11:45-11:55",
            "potty 03-10 13:45-13:55",
            "potty 03-10 15:45-15:55",
            "potty 03-10 17:45-17:55",
        ]);
    });

    it("follows a paused entry's reported start", () => {
        const scheduleItems = [intervalItem()];
        const activityRecords = [activity("potty-1", on(10, 9, 30))];
        const naps = [nap("nap-1", on(10, 10, 30), null)];
        const input = baseInput({
            now: on(10, 11),
            scheduleItems,
            activityRecords,
            naps,
            rangeEnd: on(10, 18),
        });

        const blocks = projectScheduleItemBlocks(input);
        const entry = buildPetSchedule({
            now: input.now,
            startOfDay: input.startOfDay,
            endOfDay: input.endOfDay,
            scheduleItems,
            activityRecords,
            naps,
        }).entries.find((candidate) => candidate.itemId === "potty");

        expect(entry).toMatchObject({ paused: true, start: on(10, 12) });
        expect(spans(blocks)).toEqual([
            "potty 03-10 12:00-12:10",
            "potty 03-10 14:00-14:10",
            "potty 03-10 16:00-16:10",
        ]);
    });
});

describe("projectScheduleItemBlocks day-end handling", () => {
    it("uses the default window when stored hours end before they start", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            now: on(10, 9),
            startOfDay: "17:00",
            endOfDay: "09:00",
            scheduleItems: [fixedItem("10:00")],
            rangeEnd: on(11, 18),
        }));

        expect(spans(blocks)).toEqual([
            "feed 03-10 10:00-10:15",
            "feed 03-11 10:00-10:15",
        ]);
    });

    it("clips an occurrence that runs past day end and stops the chain", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            scheduleItems: [intervalItem({ durationMinutes: 45 })],
            activityRecords: [activity("potty-1", on(10, 9, 30))],
            rangeEnd: on(12, 9),
        }));

        expect(spans(blocks)).toEqual([
            "potty 03-10 11:30-12:15",
            "potty 03-10 13:30-14:15",
            "potty 03-10 15:30-16:15",
            "potty 03-10 17:30-18:00",
            "potty 03-11 11:00-11:45",
            "potty 03-11 13:00-13:45",
            "potty 03-11 15:00-15:45",
            "potty 03-11 17:00-17:45",
        ]);
    });
});

describe("projectScheduleItemBlocks early-review fixes", () => {
    it("emits no zero-length block when a first occurrence is shifted exactly to day end", () => {
        const scheduleItems = [intervalItem({ durationMinutes: 0, recurrence: { mode: "interval", minMinutes: 60, maxMinutes: 120 } })];
        const activityRecords = [activity("potty-1", on(10, 16))];
        const busyIntervals = [{ start: on(10, 17), end: on(10, 18) }];
        const input = baseInput({
            now: on(10, 16, 30),
            scheduleItems,
            activityRecords,
            busyIntervals,
            rangeEnd: on(10, 18),
        });

        const entry = buildPetSchedule(input).entries.find((candidate) => candidate.itemId === "potty");
        expect(entry?.start).toEqual(on(10, 18));
        expect(projectScheduleItemBlocks(input)).toEqual([]);
    });

    it("skips zero, negative, and non-finite durations", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            scheduleItems: [
                intervalItem({ id: "zero", durationMinutes: 0 }),
                intervalItem({ id: "negative", durationMinutes: -5 }),
                intervalItem({ id: "nan", durationMinutes: Number.NaN }),
            ],
        }));

        expect(blocks).toEqual([]);
    });

    it("applies the future-day rule to today when now is before Working hours start without skipping or duplicating a day", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            now: on(10, 8),
            rangeStart: on(10, 8),
            rangeEnd: on(13, 9),
            scheduleItems: [fixedItem("12:00")],
        }));

        expect(spans(blocks)).toEqual([
            "feed 03-10 12:00-12:15",
            "feed 03-11 12:00-12:15",
            "feed 03-12 12:00-12:15",
        ]);
    });

    it("keeps a fulfilled interval occurrence out of the projection without an infinite chain", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            now: on(10, 10, 30),
            rangeEnd: on(10, 18),
            scheduleItems: [intervalItem({ recurrence: { mode: "interval", minMinutes: 0, maxMinutes: 120 } })],
            activityRecords: [activity("potty-1", on(10, 10))],
        }));

        expect(blocks).toEqual([]);
    });

    it("projects a duration-aware interval at the start Busy time placement chose", () => {
        const scheduleItems = [intervalItem()];
        const activityRecords = [activity("potty-1", on(10, 11, 55))];
        const busyIntervals = [{ start: on(10, 14), end: on(10, 14, 30) }];
        const input = baseInput({
            now: on(10, 13),
            scheduleItems,
            activityRecords,
            busyIntervals,
            rangeEnd: on(11, 18),
        });

        const entry = buildPetSchedule(input).entries.find((candidate) => candidate.itemId === "potty");
        expect(entry?.start).toEqual(on(10, 14, 30));
        expect(spans(projectScheduleItemBlocks(input))).toEqual([
            "potty 03-10 14:30-14:40",
            "potty 03-10 16:30-16:40",
            "potty 03-11 11:00-11:10",
            "potty 03-11 13:00-13:10",
            "potty 03-11 15:00-15:10",
            "potty 03-11 17:00-17:10",
        ]);
    });
});

describe("projectScheduleItemBlocks daylight-saving boundaries", () => {
    it("resolves each future day from the configured wall-clock start after spring forward", () => {
        const previousTZ = process.env.TZ;
        process.env.TZ = "America/New_York";
        try {
            const potty = intervalItem({
                createdAt: new Date(2026, 2, 1, 8, 0, 0, 0).toISOString(),
                durationMinutes: 10,
                recurrence: { mode: "interval", minMinutes: 60, maxMinutes: 120 },
            });
            const blocks = projectScheduleItemBlocks(baseInput({
                now: on(8, 10),
                startOfDay: "02:30",
                endOfDay: "22:00",
                scheduleItems: [potty],
                rangeStart: on(9, 0),
                rangeEnd: on(9, 5),
            }));

            expect(spans(blocks)).toEqual([
                "potty 03-09 03:30-03:40",
                "potty 03-09 04:30-04:40",
            ]);
        } finally {
            if (previousTZ === undefined) delete process.env.TZ;
            else process.env.TZ = previousTZ;
        }
    });
});

describe("projectScheduleItemBlocks filtering", () => {
    it("ignores items without a duration and inactive items", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            scheduleItems: [
                fixedItem("12:00", { durationMinutes: undefined }),
                intervalItem({ isActive: false, durationMinutes: 20 }),
            ],
        }));

        expect(blocks).toEqual([]);
    });

    it("keeps only blocks overlapping the range and leaves them unclipped", () => {
        const fixed = fixedItem("12:00");

        const midBlock = projectScheduleItemBlocks(baseInput({
            scheduleItems: [fixed],
            rangeStart: on(10, 12, 10),
            rangeEnd: on(10, 12, 30),
        }));
        expect(spans(midBlock)).toEqual(["feed 03-10 12:00-12:15"]);

        const afterBlock = projectScheduleItemBlocks(baseInput({
            scheduleItems: [fixed],
            rangeStart: on(10, 12, 15),
            rangeEnd: on(10, 15),
        }));
        expect(afterBlock).toEqual([]);

        const laterDays = projectScheduleItemBlocks(baseInput({
            scheduleItems: [fixed],
            rangeStart: on(11, 0),
        }));
        expect(spans(laterDays)).toEqual([
            "feed 03-11 12:00-12:15",
            "feed 03-12 12:00-12:15",
        ]);
    });

    it("sorts by start then item id without merging overlaps", () => {
        const blocks = projectScheduleItemBlocks(baseInput({
            scheduleItems: [
                fixedItem("12:00", { id: "feed-b", label: "Feed B" }),
                fixedItem("12:00", { id: "feed-a", label: "Feed A" }),
            ],
            rangeEnd: on(11, 9),
        }));

        expect(blocks.map((block) => block.itemId)).toEqual(["feed-a", "feed-b"]);
        expect(spans(blocks)).toEqual([
            "feed-a 03-10 12:00-12:15",
            "feed-b 03-10 12:00-12:15",
        ]);
    });

    it("does not mutate its input", () => {
        const input = baseInput({
            scheduleItems: [fixedItem("12:00"), intervalItem()],
            activityRecords: [activity("potty-1", on(10, 9, 30))],
            naps: [nap("nap-1", on(9, 23), on(10, 7))],
            rangeEnd: on(11, 9),
        });
        const snapshot = JSON.stringify(input);

        projectScheduleItemBlocks(input);

        expect(JSON.stringify(input)).toEqual(snapshot);
    });
});
