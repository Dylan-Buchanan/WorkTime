import { describe, expect, it } from "vitest";
import type { Project } from "../../../state/types";
import { defaultAppState } from "../../engine";
import { LocalStagingStore, type StorageLike } from "../staging/LocalStagingStore";
import { deepValuesEqual } from "../staging/serialization";
import type { SyncSnapshot } from "../staging/types";
import { buildPushPlan } from "./merge";

const OWNER = "owner-a";
const NOW = new Date("2026-12-08T12:00:00.000Z");
const T1 = "2026-12-08T00:00:00.000Z";
const T2 = "2026-12-08T01:00:00.000Z";
const T3 = "2026-12-08T02:00:00.000Z";

function memoryStorage(): StorageLike {
    const values = new Map<string, string>();
    return {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => {
            values.set(key, value);
        },
        removeItem: (key) => {
            values.delete(key);
        },
    };
}

function snapshot(overrides: Partial<SyncSnapshot> = {}): SyncSnapshot {
    const defaults = defaultAppState();
    return {
        tasks: {},
        logs: {},
        habits: {},
        habitCompletions: {},
        todos: {},
        todoCompletions: {},
        settings: { value: { ...defaults.settings }, updatedAt: T1 },
        timerState: {
            value: { active_task: null, current_cycle_pomodoros: 0, timer: null },
            updatedAt: T1,
            completed: false,
        },
        pmState: { value: null, updatedAt: null },
        petActivityRecords: {},
        petProfile: { value: null, updatedAt: null },
        petScheduleItems: {},
        goalTrackers: {},
        goalTrackerUpdatedAt: {},
        goalTrackerTombstones: {},
        goals: {},
        goalUpdatedAt: {},
        goalTombstones: {},
        goalCheckIns: {},
        goalCheckInUpdatedAt: {},
        goalCheckInTombstones: {},
        petNapRecords: {},
        energyEntries: {},
        petWeightEntries: {},
        petTrainingSkills: {},
        petFixations: {},
        petNotableEvents: {},
        ...overrides,
    };
}

function project(overrides: Partial<Project> = {}): Project {
    return {
        id: "p1",
        name: "Launch",
        color: "#6366f1",
        workableStart: "09:00",
        workableEnd: "17:00",
        workableDays: [1, 2, 3, 4, 5],
        isArchived: false,
        sortOrder: 0,
        createdAt: T1,
        updatedAt: T1,
        ...overrides,
    };
}

/**
 * Stores a PM state carrying `project`, then reads it back through serialization.
 * Pass `lastSynced` to seed the baseline the push plan compares against; omitting
 * it leaves an empty snapshot, as a first sync would.
 */
async function storeProject(
    storage: StorageLike,
    value: Project,
    pmUpdatedAt: string,
    lastSynced?: { value: Project; updatedAt: string },
): Promise<ReturnType<LocalStagingStore["read"]>> {
    const store = new LocalStagingStore(storage);
    await store.update(OWNER, (record) => ({
        ...record,
        initialized: true,
        state: defaultAppState(),
        settingsUpdatedAt: T1,
        timerUpdatedAt: T1,
        lastSynced:
            lastSynced === undefined
                ? snapshot()
                : snapshot({
                      pmState: {
                          value: {
                              projects: { [lastSynced.value.id]: lastSynced.value },
                              tasks: {},
                              meta: { initializedAt: T1 },
                          },
                          updatedAt: lastSynced.updatedAt,
                      },
                  }),
        pmState: { projects: { [value.id]: value }, tasks: {}, meta: { initializedAt: T1 } },
        pmUpdatedAt,
    }));
    // A fresh instance forces the JSON round-trip through staging serialization.
    return new LocalStagingStore(storage).read(OWNER);
}

describe("Project priority sync serialization", () => {
    it("round-trips a set priority through the staging serializer and push plan", async () => {
        const storage = memoryStorage();
        const record = await storeProject(storage, project({ priority: 7 }), T2);

        expect(record.pmState?.projects.p1.priority).toBe(7);

        const pushed = buildPushPlan(record, NOW).pmState;
        if (!pushed?.value) throw new Error("expected a pending PM push");
        expect(pushed.value.projects.p1.priority).toBe(7);

        // The transport is JSON, so verify the priority survives that boundary too.
        const transported = JSON.parse(JSON.stringify(pushed.value));
        expect(transported.projects.p1.priority).toBe(7);
    });

    it("round-trips a cleared priority as an absent field", async () => {
        const storage = memoryStorage();
        // The server already holds this Project at priority 7, so the clear must
        // be the only reason a push is planned.
        const cleared = project();
        delete cleared.priority;
        const record = await storeProject(storage, cleared, T3, {
            value: project({ priority: 7 }),
            updatedAt: T2,
        });

        // The seeded baseline really carries the priority the server holds.
        expect(record.lastSynced?.pmState.value?.projects.p1.priority).toBe(7);
        expect(record.pmState?.projects.p1).not.toHaveProperty("priority");
        expect(deepValuesEqual(record.pmState?.projects.p1, project())).toBe(true);

        const pushed = buildPushPlan(record, NOW).pmState;
        if (!pushed?.value) throw new Error("expected a pending PM push");
        expect(pushed.value.projects.p1).not.toHaveProperty("priority");
        expect(JSON.stringify(pushed.value)).not.toContain("priority");
    });

    it("detects set, cleared, and undefined priorities as distinct or removed values", () => {
        const set = { ...project(), priority: 0 };
        const cleared = project();
        const explicitUndefined = { ...project(), priority: undefined };

        expect(deepValuesEqual(set, cleared)).toBe(false);
        expect(deepValuesEqual(explicitUndefined, cleared)).toBe(true);
    });
});
