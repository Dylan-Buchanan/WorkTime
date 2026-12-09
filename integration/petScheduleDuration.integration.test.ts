import { afterEach, describe, expect, it } from "vitest";
import { createLocalUser, type LocalUser } from "../tests/supabase/localSupabase";

const T0 = "2026-01-01T00:00:00.000Z";

// pet_schedule_items.id is a global primary key, so keep this file's ids in the
// unused 4xxx range.
const NULL_ID = "00000000-0000-4000-8000-400000000001";
const MIN_ID = "00000000-0000-4000-8000-400000000002";
const MAX_ID = "00000000-0000-4000-8000-400000000003";
const OUT_OF_RANGE_IDS = [
    "00000000-0000-4000-8000-400000000011",
    "00000000-0000-4000-8000-400000000012",
    "00000000-0000-4000-8000-400000000013",
];
let user: LocalUser | null = null;
afterEach(async () => {
    await user?.cleanup();
    user = null;
});

function scheduleRow(id: string, durationMinutes?: number | null) {
    return {
        id,
        activity_type: "potty" as const,
        label: "Potty",
        flexibility: "flexible" as const,
        priority: 0,
        recurrence: { mode: "interval" as const, minMinutes: 60, maxMinutes: 90 },
        is_active: true,
        created_at: T0,
        updated_at: T0,
        ...(durationMinutes === undefined ? {} : { duration_minutes: durationMinutes }),
    };
}

describe("pet Schedule item duration", () => {
    it("accepts null and both 1..240 endpoints", async () => {
        user = await createLocalUser();

        const inserted = await user.client
            .from("pet_schedule_items")
            .insert([scheduleRow(NULL_ID), scheduleRow(MIN_ID, 1), scheduleRow(MAX_ID, 240)])
            .select("id, duration_minutes");

        expect(inserted.error).toBeNull();
        expect(inserted.data).toHaveLength(3);
        expect(Object.fromEntries(inserted.data!.map((row) => [row.id, row.duration_minutes]))).toEqual({
            [NULL_ID]: null,
            [MIN_ID]: 1,
            [MAX_ID]: 240,
        });
    });

    it("rejects durations outside 1..240 with the named check", async () => {
        user = await createLocalUser();

        for (const [index, duration] of [0, -1, 241].entries()) {
            const inserted = await user.client
                .from("pet_schedule_items")
                .insert(scheduleRow(OUT_OF_RANGE_IDS[index], duration));

            expect(inserted.error).toMatchObject({ code: "23514" });
            expect(inserted.error?.message).toMatch(/pet_schedule_items_duration_check/);
        }

        const stored = await user.client.from("pet_schedule_items").select("id");
        expect(stored.error).toBeNull();
        expect(stored.data).toEqual([]);
    });
});
