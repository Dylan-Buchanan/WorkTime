import { emptyPMRecords } from "./types";
import { composeEnergyEntry } from "../../energy";
import { describe, expect, it, vi } from "vitest";
import { makeAppState, makeActiveTimer } from "../../../test/mockTauri";
import type { Habit, HabitCompletion } from "../../../state/types";
import { buildGoalCheckInFixture, buildGoalFixture, buildGoalTrackerFixture } from "../../goals/testFixtures";
import {
    LocalStagingStore,
    STAGING_STORAGE_PREFIX,
    stagingKey,
    stagingOwnerId,
    type StorageLike,
    type StoreChangeOrigin,
} from "./LocalStagingStore";
import { parseStagedOwnerRecord, isSyncSnapshot, MAX_PENDING_COMPLETIONS, STAGING_SCHEMA_VERSION, StagingStorageError, type StagedOwnerRecord, type SyncSnapshot } from "./types";
import { canonicalizeTimestampFields, compareTimestamps, strictlyAfter, VALUE_TIMESTAMP_FIELDS } from "../sync/timestamps";

const OWNER_A = "owner-a";
const OWNER_B = "owner-b";

const BASE_TASK = {
    id: "t1",
    name: "Task",
    target_pomodoros: 2,
    completed_pomodoros: 0,
    created_at: "2026-01-01T00:00:00.000000Z",
    completed_at: null,
    break_skips: 0,
    archived: false,
};

const BASE_LOG = {
    id: "log-0",
    task_id: "t1",
    duration_minutes: 25,
    finished_at: "2026-01-01T00:25:00.000000Z",
    was_break: false,
    break_skipped: false,
};

function H(id: string, overrides: Partial<Habit> = {}): Habit {
    return {
        id,
        name: `Habit ${id}`,
        description: "",
        color: "#ffffff",
        frequency: "daily",
        position: 0,
        isArchived: false,
        createdAt: "2026-01-01T00:00:00.000000Z",
        updatedAt: "2026-01-01T00:00:00.000000Z",
        ...overrides,
    };
}

function HC(id: string, habitId: string, overrides: Partial<HabitCompletion> = {}): HabitCompletion {
    return {
        id,
        habitId,
        bucket: "2026-01-01",
        createdAt: "2026-01-01T00:00:00.000000Z",
        updatedAt: "2026-01-01T00:00:00.000000Z",
        ...overrides,
    };
}

function makeBaseline(overrides: Partial<SyncSnapshot> = {}): SyncSnapshot {
    const state = makeAppState({ tasks: { t1: { ...BASE_TASK } }, logs: [{ ...BASE_LOG }] });
    return {
        tasks: { t1: { value: { ...BASE_TASK }, updatedAt: "2026-01-01T00:00:00.000000Z" } },
        logs: { "log-0": { ...BASE_LOG } },
        habits: {},
        habitCompletions: {},
        todos: {},
        todoCompletions: {},
        settings: { value: { ...state.settings }, updatedAt: "2026-01-01T00:00:00.000000Z" },
        timerState: {
            value: { active_task: null, current_cycle_pomodoros: 0, timer: null },
            updatedAt: "2026-01-01T00:00:00.000000Z",
            completed: false,
        },
        ...emptyPMRecords(),
        petActivityRecords: {}, petProfile: { value: null, updatedAt: null }, petScheduleItems: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {}, goals: {}, goalUpdatedAt: {}, goalTombstones: {}, goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        petNapRecords: {}, energyEntries: {}, petWeightEntries: {}, petTrainingSkills: {}, petFixations: {}, petNotableEvents: {},
        ...overrides,
    };
}

/**
 * Persists an initialized record whose local state exactly matches the baseline
 * so pending counts start at zero.
 */
async function seedInitialized(store: LocalStagingStore, ownerId: string, baseline?: SyncSnapshot): Promise<StagedOwnerRecord> {
    const lastSynced = baseline ?? makeBaseline();
    await store.update(ownerId, (current) => ({
        ...current,
        initialized: true,
        state: makeAppState({
            tasks: { t1: { ...BASE_TASK } },
            logs: [{ ...BASE_LOG }],
            settings: { ...(lastSynced.settings.value ?? makeAppState().settings) },
        }),
        settingsUpdatedAt: lastSynced.settings.updatedAt,
        timerUpdatedAt: lastSynced.timerState.updatedAt,
        lastSynced,
    }));
    return store.read(ownerId);
}

function corruptStorage(entries: Record<string, string>): StorageLike {
    const data = new Map(Object.entries(entries));
    return {
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => {
            data.set(key, value);
        },
        removeItem: (key) => {
            data.delete(key);
        },
    };
}

function throwingStorage(): StorageLike {
    return {
        getItem: () => null,
        setItem: () => {
            throw new Error("QuotaExceededError");
        },
        removeItem: () => {},
    };
}

describe("LocalStagingStore", () => {
    it.each([9, 10])("upgrades v%i goal links in working rows and the sync baseline", async (schemaVersion) => {
        const storage = corruptStorage({});
        const store = new LocalStagingStore(storage);
        const key = stagingKey(OWNER_A);
        const tracker = canonicalizeTimestampFields(buildGoalTrackerFixture(), VALUE_TIMESTAMP_FIELDS.goalTracker);
        const linked = canonicalizeTimestampFields(buildGoalFixture({ id: "linked", trackerId: tracker.id, projectLink: { mode: "project", projectId: "p1" } }), VALUE_TIMESTAMP_FIELDS.goal);
        const unlinked = canonicalizeTimestampFields(buildGoalFixture({ id: "unlinked", trackerId: tracker.id }), VALUE_TIMESTAMP_FIELDS.goal);
        const checkIn = canonicalizeTimestampFields(buildGoalCheckInFixture({ goalId: linked.id }), VALUE_TIMESTAMP_FIELDS.goalCheckIn);
        const { projectId: _projectId, ...legacyTracker } = tracker;
        const { projectLink: _linkedMode, ...legacyLinked } = linked;
        const { projectLink: _unlinkedMode, ...legacyUnlinked } = unlinked;
        const wrapped = <T>(value: T) => ({ value, updatedAt: BASE_TASK.created_at });
        const baseline = makeBaseline({ goalCheckIns: { [checkIn.id]: wrapped(checkIn) } });
        await seedInitialized(store, OWNER_A, baseline);
        storage.setItem(key, JSON.stringify({
            ...store.read(OWNER_A),
            schemaVersion,
            goalTrackers: { [tracker.id]: legacyTracker },
            goals: { linked: { ...legacyLinked, projectId: "p1" }, unlinked: { ...legacyUnlinked, projectId: null } },
            goalUpdatedAt: { linked: linked.updatedAt },
            goalCheckIns: { [checkIn.id]: checkIn },
            lastSynced: {
                ...baseline,
                goalTrackers: { [tracker.id]: wrapped(legacyTracker) },
                goals: { linked: wrapped({ ...legacyLinked, projectId: null }), unlinked: wrapped({ ...legacyUnlinked, projectId: "p2" }) },
            },
        }));

        const migrated = store.read(OWNER_A);
        expect(migrated.schemaVersion).toBe(15);
        expect(migrated.goalTrackers).toEqual({ [tracker.id]: tracker });
        expect(migrated.goals).toEqual({ linked, unlinked });
        expect(migrated.goalCheckIns).toEqual({ [checkIn.id]: checkIn });
        expect(migrated.goalUpdatedAt).toEqual({ linked: linked.updatedAt });
        expect(migrated.lastSynced).toEqual({
            ...baseline,
            goalTrackers: { [tracker.id]: wrapped(tracker) },
            goals: {
                linked: wrapped({ ...linked, projectLink: { mode: "inherit" } }),
                unlinked: wrapped({ ...unlinked, projectLink: { mode: "project", projectId: "p2" } }),
            },
        });
        expect(JSON.parse(storage.getItem(key)!).schemaVersion).toBe(schemaVersion);
        // An identity update itself is a no-op; a real write persists the
        // record in its upgraded shape.
        const saved = await store.update(OWNER_A, current => ({ ...current }));
        expect(JSON.parse(storage.getItem(key)!)).toEqual(saved);
        expect(new LocalStagingStore(storage).read(OWNER_A)).toEqual({ ...migrated, revision: migrated.revision + 1 });
    });

    it.each([undefined, "", "Line one\nLine two"])("reloads legacy and described to-dos: %j", async (description) => {
        const storage = corruptStorage({});
        const store = new LocalStagingStore(storage);
        const todo = { id: "td", title: "Notes", rule: null, dueDate: null, estimate: 1, currentTaskId: null,
            position: 0, isArchived: false, createdAt: BASE_TASK.created_at, updatedAt: BASE_TASK.created_at,
            ...(description === undefined ? {} : { description }) };
        await store.update(OWNER_A, (record) => ({ ...record, todos: { td: todo },
            lastSynced: makeBaseline({ todos: { td: { value: todo, updatedAt: todo.updatedAt } } }) }));
        const loaded = new LocalStagingStore(storage).read(OWNER_A);
        expect(loaded.todos.td).toEqual(todo);
        expect(loaded.lastSynced?.todos.td.value).toEqual(todo);
    });

    it("keeps owner records isolated and observes localStorage.clear", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await store.update(OWNER_A, (r) => ({ ...r, state: { ...r.state, active_task: "a" } }));
        await store.update(OWNER_B, (r) => ({ ...r, state: { ...r.state, active_task: "b" } }));

        expect(store.read(OWNER_A).state.active_task).toBe("a");
        expect(store.read(OWNER_B).state.active_task).toBe("b");
        expect(window.localStorage.getItem(stagingKey(OWNER_A))).not.toBeNull();
        expect(window.localStorage.getItem(stagingKey(OWNER_B))).not.toBeNull();

        // Clearing storage after the store instance was constructed must produce
        // a fresh uninitialized record on the next read (no stale cache).
        window.localStorage.clear();
        const record = store.read(OWNER_A);
        expect(record.initialized).toBe(false);
        expect(record.revision).toBe(0);
        expect(record.ownerId).toBe(OWNER_A);
        expect(record.state.active_task).toBeNull();
        expect(record.lastSynced).toBeNull();
    });

    it("splits v13 Projects and Tasks on both sides and discards only Staged changes", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const time = "2026-02-01T00:00:00.000Z";
        const board = { projects: { p: { id: "p", updatedAt: time } }, tasks: { t: { id: "t", updatedAt: time } },
            meta: { initializedAt: time } };
        const raw = { ...store.read(OWNER_A), initialized: true, schemaVersion: 13,
            pmState: { ...board, projects: {}, tasks: { t: { ...board.tasks.t, title: "Edited" } } },
            pmUpdatedAt: "2026-03-01T00:00:00Z", lastSynced: { ...makeBaseline(), pmState: { value: board, updatedAt: time } } };
        window.localStorage.setItem(stagingKey(OWNER_A), JSON.stringify(raw));
        const record = store.read(OWNER_A);
        expect(record.schemaVersion).toBe(15);
        // The edited Task kept its old item time; its Edit time must still
        // follow the Last-synced one, so the document time is used.
        expect(record.pmTaskUpdatedAt.t).toBe("2026-03-01T00:00:00.000000Z");
        expect(compareTimestamps(record.pmTaskUpdatedAt.t, record.lastSynced!.pmTaskUpdatedAt.t)).toBeGreaterThan(0);
        expect(record.pmMetaUpdatedAt).toBe(record.lastSynced?.pmMetaUpdatedAt);
        expect(store.pendingCount(OWNER_A)).toBe(2);
        expect(record.pmProjectTombstones.p.deletedAt).toBe("2026-03-01T00:00:00.000000Z");
        expect(record.lastSynced?.pmProjects).toEqual(board.projects);
        expect(record.lastSynced?.pmTasks).toEqual(board.tasks);
        expect(record.lastSynced).not.toHaveProperty("pmState");
        expect(record).not.toHaveProperty("pmState");
        const restored = await store.discardPendingChanges(OWNER_A);
        expect(restored.pmProjects).toEqual(board.projects);
        expect(restored.pmTasks).toEqual(board.tasks);
        expect(restored.pmProjectTombstones).toEqual({});
        expect(store.pendingCount(OWNER_A)).toBe(0);
    });

    it.each([
        ["no later than the Last-synced copy", "2026-02-01T00:00:00Z"],
        ["unreadable", "garbage"],
        ["missing", undefined],
    ])("gives every changed v13 item a later readable Edit time when the document time is %s", (_label, pmUpdatedAt) => {
        const store = new LocalStagingStore(window.localStorage);
        const time = "2026-02-01T00:00:00.000Z";
        const after = strictlyAfter(time);
        const item = (id: string) => ({ id, updatedAt: time, checklist: [{ id: "x" }, { id: "y" }] });
        const board = { projects: { p: { id: "p", updatedAt: time }, gone: { id: "gone", updatedAt: time } },
            tasks: { same: item("same"), moved: item("moved"), bad: item("bad") }, meta: { initializedAt: time } };
        const working = { ...board, projects: { p: board.projects.p, fresh: { id: "fresh", updatedAt: "nope" } },
            tasks: { same: board.tasks.same, moved: { ...item("moved"), checklist: [{ id: "y" }, { id: "x" }] },
                bad: { ...item("bad"), title: "Edited", updatedAt: "nope" } } };
        const raw = { ...store.read(OWNER_A), initialized: true, schemaVersion: 13, pmState: working,
            ...(pmUpdatedAt === undefined ? {} : { pmUpdatedAt }),
            lastSynced: { ...makeBaseline(), pmState: { value: board, updatedAt: time } } };
        window.localStorage.setItem(stagingKey(OWNER_A), JSON.stringify(raw));
        const record = store.read(OWNER_A);
        expect(record.pmTaskUpdatedAt).toEqual({ same: "2026-02-01T00:00:00.000000Z", moved: after, bad: after });
        // A new item has no Last-synced time; it takes a readable document time or none.
        expect(record.pmProjectUpdatedAt).toEqual({ p: "2026-02-01T00:00:00.000000Z",
            ...(pmUpdatedAt?.startsWith("2026") ? { fresh: "2026-02-01T00:00:00.000000Z" } : {}) });
        expect(record.pmProjectTombstones).toEqual({ gone: { id: "gone", deletedAt: after } });
        expect(store.pendingCount(OWNER_A)).toBe(4);
    });

    it("never keeps an unreadable time in the migrated Last-synced copy", () => {
        const store = new LocalStagingStore(window.localStorage);
        const board = { projects: {}, tasks: { t: { id: "t", updatedAt: "garbage" }, u: { id: "u", updatedAt: "garbage" } },
            meta: { initializedAt: "2026-02-01T00:00:00Z" } };
        const raw = { ...store.read(OWNER_A), initialized: true, schemaVersion: 13, pmState: board,
            lastSynced: { ...makeBaseline(), pmState: { value: board, updatedAt: "2026-02-01T00:00:00Z" } } };
        window.localStorage.setItem(stagingKey(OWNER_A), JSON.stringify(raw));
        const record = store.read(OWNER_A);
        expect(record.lastSynced!.pmTaskUpdatedAt).toEqual({ t: "2026-02-01T00:00:00.000000Z", u: "2026-02-01T00:00:00.000000Z" });
        expect(record.pmTaskUpdatedAt).toEqual(record.lastSynced!.pmTaskUpdatedAt);
        expect(store.pendingCount(OWNER_A)).toBe(0);
    });

    it("initializes empty maps for v13 without a board", () => {
        const fresh = new LocalStagingStore(window.localStorage).read(OWNER_A);
        const raw = { ...fresh, schemaVersion: 13, lastSynced: makeBaseline() };
        const parsed = parseStagedOwnerRecord(JSON.stringify(raw), OWNER_A);
        expect(parsed).toMatchObject(emptyPMRecords());
        expect(parsed.lastSynced).toMatchObject(emptyPMRecords());
    });

    it("discards every local delta and restores the last synced baseline", async () => {
        const baseline = makeBaseline({
            habits: { h1: { value: H("h1", { name: "Baseline habit" }), updatedAt: "2026-01-01T00:00:00.000000Z" } },
            habitCompletions: { c1: HC("c1", "h1") },
        });
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A, baseline);
        await store.update(OWNER_A, (record) => ({
            ...record,
            state: makeAppState({ tasks: {}, logs: [], active_task: null }),
            pmMeta: { initializedAt: "2026-01-02T00:00:00.000000Z" },
            taskUpdatedAt: { local: "2026-01-02T00:00:00.000000Z" },
            settingsUpdatedAt: "2026-01-02T00:00:00.000000Z",
            timerUpdatedAt: "2026-01-02T00:00:00.000000Z",
            pmMetaUpdatedAt: "2026-01-02T00:00:00.000000Z",
            taskTombstones: { t1: { id: "t1", deletedAt: "2026-01-02T00:00:00.000000Z" } },
            logTombstones: { "log-0": { id: "log-0", deletedAt: "2026-01-02T00:00:00.000000Z" } },
            fullWipe: { createdAt: "2026-01-02T00:00:00.000000Z" },
            pendingCompletions: [],
            habits: {},
            habitCompletions: {},
            habitUpdatedAt: {},
            habitTombstones: { h1: { id: "h1", deletedAt: "2026-01-02T00:00:00.000000Z" } },
            habitCompletionTombstones: { c1: { id: "c1", deletedAt: "2026-01-02T00:00:00.000000Z" } },
        }));

        const beforeRevision = store.read(OWNER_A).revision;
        const restored = await store.discardPendingChanges(OWNER_A);

        expect(restored.revision).toBe(beforeRevision + 1);
        expect(restored.state.tasks).toEqual({ t1: BASE_TASK });
        expect(restored.state.logs).toEqual([BASE_LOG]);
        expect(restored.habits).toEqual({ h1: baseline.habits.h1.value });
        expect(restored.habitCompletions).toEqual({ c1: baseline.habitCompletions.c1 });
        expect(restored.pmMeta).toBeNull();
        expect(restored.taskTombstones).toEqual({});
        expect(restored.logTombstones).toEqual({});
        expect(restored.habitTombstones).toEqual({});
        expect(restored.habitCompletionTombstones).toEqual({});
        expect(restored.fullWipe).toBeNull();
        expect(restored.pendingCompletions).toEqual([]);
        expect(store.pendingCount(OWNER_A)).toBe(0);
    });

    describe("last pull time and superseded changes (schema 15)", () => {
        const LOST = {
            key: "task:t1", entity: "task", id: "t1",
            localValue: { kind: "value" as const, value: { ...BASE_TASK, name: "Local" } },
            accountValue: { kind: "value" as const, value: { ...BASE_TASK, name: "Account" } },
            supersededAt: "2026-01-03T00:00:00.000000Z",
        };
        const SETTINGS_LOST = { ...LOST, key: "settings", entity: "settings", id: null };

        it("upgrades a v14 record with no last pull time and an empty journal", async () => {
            const storage = corruptStorage({});
            const store = new LocalStagingStore(storage);
            await seedInitialized(store, OWNER_A, makeBaseline());
            const { lastPulledAt: _pulled, supersededChanges: _journal, ...v14 } = store.read(OWNER_A);
            storage.setItem(stagingKey(OWNER_A), JSON.stringify({ ...v14, schemaVersion: 14 }));

            const migrated = store.read(OWNER_A);
            expect(migrated.schemaVersion).toBe(15);
            expect(migrated.lastPulledAt).toBeNull();
            expect(migrated.supersededChanges).toEqual({});
            expect(store.pendingCount(OWNER_A)).toBe(0);
        });

        it("drops malformed journal entries without rejecting the record", async () => {
            const storage = corruptStorage({});
            const store = new LocalStagingStore(storage);
            await seedInitialized(store, OWNER_A, makeBaseline());
            storage.setItem(stagingKey(OWNER_A), JSON.stringify({
                ...store.read(OWNER_A),
                lastPulledAt: 42,
                supersededChanges: { "task:t1": LOST, "task:bad": { key: "task:bad" }, mismatched: LOST },
            }));
            const loaded = store.read(OWNER_A);
            expect(loaded.supersededChanges).toEqual({ "task:t1": LOST });
            expect(loaded.lastPulledAt).toBeNull();
        });

        it("never counts the last pull time or the journal as Pending items", async () => {
            const store = new LocalStagingStore(window.localStorage);
            await seedInitialized(store, OWNER_A, makeBaseline());
            await store.update(OWNER_A, (record) => ({
                ...record,
                lastPulledAt: "2026-01-05T00:00:00.000000Z",
                supersededChanges: { "task:t1": LOST },
            }), { origin: "sync" });
            expect(store.pendingCount(OWNER_A)).toBe(0);
            expect(store.hasUnsyncedWork(OWNER_A)).toBe(false);
        });

        it("clears an entry when its record is edited again, keeping the rest", async () => {
            const store = new LocalStagingStore(window.localStorage);
            await seedInitialized(store, OWNER_A, makeBaseline());
            await store.update(OWNER_A, (record) => ({
                ...record,
                supersededChanges: { "task:t1": LOST, settings: SETTINGS_LOST },
            }), { origin: "sync" });

            // A write that leaves both records alone keeps both entries.
            await store.update(OWNER_A, (record) => ({ ...record, petReminderMarks: {} }));
            expect(Object.keys(store.read(OWNER_A).supersededChanges)).toEqual(["task:t1", "settings"]);

            await store.update(OWNER_A, (record) => ({
                ...record,
                state: { ...record.state, tasks: { t1: { ...BASE_TASK, name: "Edited again" } } },
            }));
            expect(store.read(OWNER_A).supersededChanges).toEqual({ settings: SETTINGS_LOST });

            // Sync bookkeeping that changes the record never clears an entry.
            await store.update(OWNER_A, (record) => ({
                ...record,
                state: { ...record.state, settings: { ...record.state.settings, work_minutes: 50 } },
            }), { origin: "sync" });
            expect(store.read(OWNER_A).supersededChanges).toEqual({ settings: SETTINGS_LOST });
        });

        it("clears the journal on discard and keeps the last pull time", async () => {
            const store = new LocalStagingStore(window.localStorage);
            await seedInitialized(store, OWNER_A, makeBaseline());
            await store.update(OWNER_A, (record) => ({
                ...record,
                lastPulledAt: "2026-01-05T00:00:00.000000Z",
                supersededChanges: { "task:t1": LOST },
            }), { origin: "sync" });
            const restored = await store.discardPendingChanges(OWNER_A);
            expect(restored.supersededChanges).toEqual({});
            expect(restored.lastPulledAt).toBe("2026-01-05T00:00:00.000000Z");
        });
    });

    it("returns pre-bootstrap edits to a fresh uninitialized record", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await store.update(OWNER_A, (record) => ({
            ...record,
            state: makeAppState({ tasks: { t1: BASE_TASK } }),
            petProfile: { id: "local-profile", name: "Local pet", birthDate: "2026-01-01", createdAt: "2026-01-02T00:00:00.000000Z", updatedAt: "2026-01-02T00:00:00.000000Z" },
            petProfileUpdatedAt: "2026-01-02T00:00:00.000000Z",
            petActivityRecords: { localActivity: { id: "localActivity", activityType: "potty", timestamp: "2026-01-02T00:00:00.000000Z", createdAt: "2026-01-02T00:00:00.000000Z" } },
            petActivityUpdatedAt: { localActivity: "2026-01-02T00:00:00.000000Z" },
            petReminderMarks: { reminder: { id: "reminder", itemId: "item", dueAt: "2026-01-02T00:00:00.000000Z", remindedAt: "2026-01-02T00:00:00.000000Z" } },
        }));
        // Before the first sync there is no baseline, so the pending rule is
        // empty; the pre-bootstrap-safe check still reports unsynced work.
        expect(store.pendingCount(OWNER_A)).toBe(0);
        expect(store.hasUnsyncedWork(OWNER_A)).toBe(true);

        const restored = await store.discardPendingChanges(OWNER_A);

        expect(restored.initialized).toBe(false);
        expect(restored.unbootstrapped).toBe(false);
        expect(restored.lastSynced).toBeNull();
        expect(restored.state).toEqual(makeAppState());
        expect(restored.petProfile).toBeNull();
        expect(restored.petActivityRecords).toEqual({});
        expect(restored.petReminderMarks).toEqual({});
        expect(store.pendingCount(OWNER_A)).toBe(0);
    });

    it("returns a fresh non-initialized default for an absent record", () => {
        const store = new LocalStagingStore(window.localStorage);
        const record = store.read(OWNER_A);
        expect(record.ownerId).toBe(OWNER_A);
        expect(record.initialized).toBe(false);
        expect(record.revision).toBe(0);
        expect(record.schemaVersion).toBe(STAGING_SCHEMA_VERSION);
        expect(record.state.tasks).toEqual({});
        expect(record.state.logs).toEqual([]);
        expect(record.pmMeta).toBeNull();
        expect(record.pendingCompletions).toEqual([]);
        expect(record.lastSynced).toBeNull();
        expect(record.habits).toEqual({});
        expect(record.habitCompletions).toEqual({});
        expect(record.habitUpdatedAt).toEqual({});
        expect(record.habitTombstones).toEqual({});
        expect(record.habitCompletionTombstones).toEqual({});
        expect(record.petActivityRecords).toEqual({});
        expect(record.petActivityUpdatedAt).toEqual({});
        expect(record.petActivityTombstones).toEqual({});
        expect(record.petTrainingSkills).toEqual({});
        expect(record.petTrainingSkillUpdatedAt).toEqual({});
        expect(record.petTrainingSkillTombstones).toEqual({});
        expect(record.petFixations).toEqual({});
        expect(record.petFixationUpdatedAt).toEqual({});
        expect(record.petFixationTombstones).toEqual({});
        expect(record.petNotableEvents).toEqual({});
        expect(record.petNotableEventUpdatedAt).toEqual({});
        expect(record.petNotableEventTombstones).toEqual({});
    });

    it("defaults pet activity maps when an existing record predates them", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const legacy = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        delete legacy.petActivityRecords;
        delete legacy.petActivityUpdatedAt;
        delete legacy.petActivityTombstones;
        legacy.schemaVersion = 6;
        window.localStorage.setItem(key, JSON.stringify(legacy));

        const migrated = store.read(OWNER_A);
        expect(migrated.schemaVersion).toBe(15);
        expect(migrated.petActivityRecords).toEqual({});
        expect(migrated.petActivityUpdatedAt).toEqual({});
        expect(migrated.petActivityTombstones).toEqual({});

        // A populated pet activity log round-trips through serialize then parse.
        await store.update(OWNER_A, (r) => ({
            ...r,
            petActivityRecords: {
                pa1: {
                    id: "pa1",
                    activityType: "potty",
                    timestamp: "2026-01-01T10:00:00.000000Z",
                    createdAt: "2026-01-01T10:00:00.000000Z",
                },
            },
            petActivityUpdatedAt: { pa1: "2026-01-01T10:00:00.000000Z" },
        }));
        const roundTripped = store.read(OWNER_A);
        expect(roundTripped.petActivityRecords.pa1.activityType).toBe("potty");
        expect(roundTripped.petActivityUpdatedAt.pa1).toBe("2026-01-01T10:00:00.000000Z");
    });

    it("migrates a representative pet-free v6 record and snapshot to v9", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const legacy = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        legacy.schemaVersion = 6;
        const stagedPetFields = [
            "petActivityRecords", "petActivityUpdatedAt", "petActivityTombstones", "petProfile", "petProfileUpdatedAt", "petProfileTombstone",
            "petScheduleItems", "petScheduleUpdatedAt", "petScheduleTombstones", "petReminderMarks",
            "petNapRecords", "petNapUpdatedAt", "petNapTombstones", "petWeightEntries", "petWeightUpdatedAt", "petWeightTombstones",
            "petTrainingSkills", "petTrainingSkillUpdatedAt", "petTrainingSkillTombstones", "petFixations", "petFixationUpdatedAt", "petFixationTombstones",
            "petNotableEvents", "petNotableEventUpdatedAt", "petNotableEventTombstones",
        ];
        for (const field of stagedPetFields) delete legacy[field];
        const lastSynced = legacy.lastSynced as Record<string, unknown>;
        for (const field of ["petActivityRecords", "petProfile", "petScheduleItems", "petNapRecords", "petWeightEntries", "petTrainingSkills", "petFixations", "petNotableEvents"]) delete lastSynced[field];
        window.localStorage.setItem(key, JSON.stringify(legacy));

        const migrated = store.read(OWNER_A);
        expect(migrated.schemaVersion).toBe(15);
        expect(migrated.petProfile).toBeNull();
        expect(migrated.petProfileUpdatedAt).toBeNull();
        expect(migrated.petProfileTombstone).toBeNull();
        expect(migrated.petReminderMarks).toEqual({});
        expect(migrated.lastSynced?.petProfile).toEqual({ value: null, updatedAt: null });
        for (const field of ["petActivityRecords", "petScheduleItems", "petNapRecords", "petWeightEntries", "petTrainingSkills", "petFixations", "petNotableEvents"] as const) {
            expect(migrated[field]).toEqual({});
            expect(migrated.lastSynced?.[field]).toEqual({});
        }
        for (const field of [
            "petActivityUpdatedAt", "petActivityTombstones", "petScheduleUpdatedAt", "petScheduleTombstones",
            "petNapUpdatedAt", "petNapTombstones", "petWeightUpdatedAt", "petWeightTombstones",
            "petTrainingSkillUpdatedAt", "petTrainingSkillTombstones", "petFixationUpdatedAt", "petFixationTombstones",
            "petNotableEventUpdatedAt", "petNotableEventTombstones",
        ] as const) {
            expect(migrated[field]).toEqual({});
        }
    });

    it("rejects a v6 record with a missing lastSynced field as a staging error", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const legacy = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        legacy.schemaVersion = 6;
        delete legacy.lastSynced;
        window.localStorage.setItem(key, JSON.stringify(legacy));

        expect(() => store.read(OWNER_A)).toThrow(StagingStorageError);
        expect(() => store.read(OWNER_A)).toThrow(/invalid lastSynced shape/);
    });

    it("defaults the pet profile/schedule/nap/weight groups on fresh and legacy records", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const fresh = store.read(OWNER_A);
        expect(fresh.petProfile).toBeNull();
        expect(fresh.petProfileUpdatedAt).toBeNull();
        expect(fresh.petScheduleItems).toEqual({});
        expect(fresh.petScheduleUpdatedAt).toEqual({});
        expect(fresh.petScheduleTombstones).toEqual({});
        expect(fresh.petReminderMarks).toEqual({});
        expect(fresh.petNapRecords).toEqual({});
        expect(fresh.petNapUpdatedAt).toEqual({});
        expect(fresh.petNapTombstones).toEqual({});
        expect(fresh.petWeightEntries).toEqual({});
        expect(fresh.petWeightUpdatedAt).toEqual({});
        expect(fresh.petWeightTombstones).toEqual({});

        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const legacy = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        delete legacy.petProfile;
        delete legacy.petProfileUpdatedAt;
        delete legacy.petScheduleItems;
        delete legacy.petScheduleUpdatedAt;
        delete legacy.petScheduleTombstones;
        delete legacy.petReminderMarks;
        delete legacy.petNapRecords;
        delete legacy.petNapUpdatedAt;
        delete legacy.petNapTombstones;
        delete legacy.petWeightEntries;
        delete legacy.petWeightUpdatedAt;
        delete legacy.petWeightTombstones;
        legacy.schemaVersion = 6;
        window.localStorage.setItem(key, JSON.stringify(legacy));

        const migrated = store.read(OWNER_A);
        expect(migrated.schemaVersion).toBe(15);
        expect(migrated.petProfile).toBeNull();
        expect(migrated.petProfileUpdatedAt).toBeNull();
        expect(migrated.petScheduleItems).toEqual({});
        expect(migrated.petReminderMarks).toEqual({});
        expect(migrated.petNapRecords).toEqual({});
        expect(migrated.petWeightEntries).toEqual({});

        // Populated groups round-trip through serialize then parse.
        await store.update(OWNER_A, (r) => ({
            ...r,
            petProfile: { id: "p1", name: "Buddy", birthDate: "2026-07-10", createdAt: "2026-01-01T10:00:00.000000Z", updatedAt: "2026-01-01T10:00:00.000000Z" },
            petProfileUpdatedAt: "2026-01-01T10:00:00.000000Z",
            petScheduleItems: {
                s1: {
                    id: "s1",
                    activityType: "potty",
                    label: "Potty",
                    flexibility: "flexible",
                    priority: 0,
                    recurrence: { mode: "interval", minMinutes: 60, maxMinutes: 90 },
                    isActive: true,
                    durationMinutes: 15,
                    createdAt: "2026-01-01T10:00:00.000000Z",
                    updatedAt: "2026-01-01T10:00:00.000000Z",
                },
            },
            petScheduleUpdatedAt: { s1: "2026-01-01T10:00:00.000000Z" },
            petReminderMarks: {
                "s1:2026-01-01T11:00:00.000000Z": {
                    id: "s1:2026-01-01T11:00:00.000000Z",
                    itemId: "s1",
                    dueAt: "2026-01-01T11:00:00.000000Z",
                    remindedAt: "2026-01-01T11:00:00.000000Z",
                },
            },
            petNapRecords: {
                n1: { id: "n1", start: "2026-01-01T13:00:00.000000Z", end: null, createdAt: "2026-01-01T13:00:00.000000Z", updatedAt: "2026-01-01T13:00:00.000000Z" },
            },
            petWeightEntries: {
                w1: { id: "w1", timestamp: "2026-01-01T10:00:00.000000Z", weight: 4.2, createdAt: "2026-01-01T10:00:00.000000Z", updatedAt: "2026-01-01T10:00:00.000000Z" },
            },
        }));
        const roundTripped = store.read(OWNER_A);
        expect(roundTripped.petProfile?.name).toBe("Buddy");
        expect(roundTripped.petScheduleItems.s1.recurrence).toEqual({ mode: "interval", minMinutes: 60, maxMinutes: 90 });
        expect(roundTripped.petScheduleItems.s1.durationMinutes).toBe(15);
        expect(roundTripped.petReminderMarks["s1:2026-01-01T11:00:00.000000Z"]?.itemId).toBe("s1");
        expect(roundTripped.petNapRecords.n1.end).toBeNull();
        expect(roundTripped.petWeightEntries.w1.weight).toBe(4.2);
    });

    it("rejects a pet schedule item with an out-of-range duration", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const raw = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        raw.petScheduleItems = {
            s1: {
                id: "s1",
                activityType: "potty",
                label: "Potty",
                flexibility: "flexible",
                priority: 0,
                recurrence: { mode: "interval", minMinutes: 60, maxMinutes: 90 },
                isActive: true,
                durationMinutes: 0,
                createdAt: "2026-01-01T10:00:00.000000Z",
                updatedAt: "2026-01-01T10:00:00.000000Z",
            },
        };
        window.localStorage.setItem(key, JSON.stringify(raw));

        expect(() => store.read(OWNER_A)).toThrow(StagingStorageError);
        expect(() => store.read(OWNER_A)).toThrow(/missing or invalid field "petScheduleItems"/);
    });

    it("defaults the pet training/fixation groups on fresh and legacy records", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const fresh = store.read(OWNER_A);
        expect(fresh.petTrainingSkills).toEqual({});
        expect(fresh.petTrainingSkillUpdatedAt).toEqual({});
        expect(fresh.petTrainingSkillTombstones).toEqual({});
        expect(fresh.petFixations).toEqual({});
        expect(fresh.petFixationUpdatedAt).toEqual({});
        expect(fresh.petFixationTombstones).toEqual({});

        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const legacy = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        delete legacy.petTrainingSkills;
        delete legacy.petTrainingSkillUpdatedAt;
        delete legacy.petTrainingSkillTombstones;
        delete legacy.petFixations;
        delete legacy.petFixationUpdatedAt;
        delete legacy.petFixationTombstones;
        legacy.schemaVersion = 6;
        window.localStorage.setItem(key, JSON.stringify(legacy));

        const migrated = store.read(OWNER_A);
        expect(migrated.schemaVersion).toBe(15);
        expect(migrated.petTrainingSkills).toEqual({});
        expect(migrated.petFixations).toEqual({});

        // Populated groups round-trip through serialize then parse.
        await store.update(OWNER_A, (r) => ({
            ...r,
            petTrainingSkills: {
                k1: {
                    id: "k1",
                    label: "Sit",
                    notes: "",
                    status: "progressing",
                    resolvedAt: null,
                    createdAt: "2026-01-01T10:00:00.000000Z",
                    updatedAt: "2026-01-01T10:00:00.000000Z",
                },
            },
            petTrainingSkillUpdatedAt: { k1: "2026-01-01T10:00:00.000000Z" },
            petFixations: {
                f1: {
                    id: "f1",
                    label: "Chasing the vacuum",
                    notes: "",
                    resolvedAt: "2026-01-01T10:00:00.000000Z",
                    resolutionNote: "grew out of it",
                    createdAt: "2026-01-01T10:00:00.000000Z",
                    updatedAt: "2026-01-01T10:00:00.000000Z",
                },
            },
            petFixationUpdatedAt: { f1: "2026-01-01T10:00:00.000000Z" },
        }));
        const roundTripped = store.read(OWNER_A);
        expect(roundTripped.petTrainingSkills.k1.status).toBe("progressing");
        expect(roundTripped.petTrainingSkillUpdatedAt.k1).toBe("2026-01-01T10:00:00.000000Z");
        expect(roundTripped.petFixations.f1.resolutionNote).toBe("grew out of it");
        expect(roundTripped.petFixationUpdatedAt.f1).toBe("2026-01-01T10:00:00.000000Z");
    });

    it("defaults the pet notable-event group on fresh and legacy records", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const fresh = store.read(OWNER_A);
        expect(fresh.petNotableEvents).toEqual({});
        expect(fresh.petNotableEventUpdatedAt).toEqual({});
        expect(fresh.petNotableEventTombstones).toEqual({});

        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const legacy = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        delete legacy.petNotableEvents;
        delete legacy.petNotableEventUpdatedAt;
        delete legacy.petNotableEventTombstones;
        legacy.schemaVersion = 6;
        window.localStorage.setItem(key, JSON.stringify(legacy));

        const migrated = store.read(OWNER_A);
        expect(migrated.schemaVersion).toBe(15);
        expect(migrated.petNotableEvents).toEqual({});
        expect(migrated.petNotableEventUpdatedAt).toEqual({});
        expect(migrated.petNotableEventTombstones).toEqual({});

        // A populated notable-event group round-trips through serialize then parse.
        await store.update(OWNER_A, (r) => ({
            ...r,
            petNotableEvents: {
                e1: {
                    id: "e1",
                    title: "First reliable sit",
                    notes: "held for five seconds",
                    timestamp: "2026-07-09T16:00:00.000000Z",
                    createdAt: "2026-09-17T10:00:00.000000Z",
                    updatedAt: "2026-09-17T10:00:00.000000Z",
                },
            },
            petNotableEventUpdatedAt: { e1: "2026-09-17T10:00:00.000000Z" },
        }));
        const roundTripped = store.read(OWNER_A);
        expect(roundTripped.petNotableEvents.e1.title).toBe("First reliable sit");
        expect(roundTripped.petNotableEventUpdatedAt.e1).toBe("2026-09-17T10:00:00.000000Z");
    });

    it("restores the pet domain from the remote baseline when discarding pending changes", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const stamp = "2026-01-01T09:00:00.000000Z";
        const baseline = makeBaseline({
            petProfile: { value: { id: "remote-profile", name: "Remote pet", birthDate: "2025-12-01", createdAt: stamp, updatedAt: stamp }, updatedAt: stamp },
            petActivityRecords: { remoteActivity: { value: { id: "remoteActivity", activityType: "feeding", timestamp: stamp, createdAt: stamp }, updatedAt: stamp } },
            petScheduleItems: { remoteSchedule: { value: { id: "remoteSchedule", activityType: "feeding", label: "Breakfast", flexibility: "fixed", priority: 0, recurrence: { mode: "fixed-time", time: "08:00", startMinutes: 480, endMinutes: 510 }, isActive: true, createdAt: stamp, updatedAt: stamp }, updatedAt: stamp } },
            petNapRecords: { remoteNap: { value: { id: "remoteNap", start: stamp, end: null, createdAt: stamp, updatedAt: stamp }, updatedAt: stamp } },
            petWeightEntries: { remoteWeight: { value: { id: "remoteWeight", timestamp: stamp, weight: 5, createdAt: stamp, updatedAt: stamp }, updatedAt: stamp } },
            petTrainingSkills: { remoteSkill: { value: { id: "remoteSkill", label: "Stay", notes: "", status: "progressing", resolvedAt: null, createdAt: stamp, updatedAt: stamp }, updatedAt: stamp } },
            petFixations: { remoteFixation: { value: { id: "remoteFixation", label: "Socks", notes: "", resolvedAt: null, resolutionNote: "", createdAt: stamp, updatedAt: stamp }, updatedAt: stamp } },
            petNotableEvents: { remoteEvent: { value: { id: "remoteEvent", title: "First walk", notes: "", timestamp: stamp, createdAt: stamp, updatedAt: stamp }, updatedAt: stamp } },
        });
        await store.update(OWNER_A, (r) => ({
            ...r,
            initialized: true,
            lastSynced: baseline,
            petProfile: { id: "p1", name: "Buddy", birthDate: "2026-07-10", createdAt: "2026-01-01T10:00:00.000000Z", updatedAt: "2026-01-01T10:00:00.000000Z" },
            petProfileUpdatedAt: "2026-01-01T10:00:00.000000Z",
            petScheduleItems: {
                s1: {
                    id: "s1",
                    activityType: "potty",
                    label: "Potty",
                    flexibility: "flexible",
                    priority: 0,
                    recurrence: { mode: "interval", minMinutes: 60, maxMinutes: 90 },
                    isActive: true,
                    durationMinutes: 15,
                    createdAt: "2026-01-01T10:00:00.000000Z",
                    updatedAt: "2026-01-01T10:00:00.000000Z",
                },
            },
            petReminderMarks: {
                "s1:2026-01-01T11:00:00.000000Z": {
                    id: "s1:2026-01-01T11:00:00.000000Z",
                    itemId: "s1",
                    dueAt: "2026-01-01T11:00:00.000000Z",
                    remindedAt: "2026-01-01T11:00:00.000000Z",
                },
            },
            petNapRecords: {
                n1: { id: "n1", start: "2026-01-01T13:00:00.000000Z", end: null, createdAt: "2026-01-01T13:00:00.000000Z", updatedAt: "2026-01-01T13:00:00.000000Z" },
            },
            petWeightEntries: {
                w1: { id: "w1", timestamp: "2026-01-01T10:00:00.000000Z", weight: 4.2, createdAt: "2026-01-01T10:00:00.000000Z", updatedAt: "2026-01-01T10:00:00.000000Z" },
            },
            petActivityRecords: {
                pa1: { id: "pa1", activityType: "potty", timestamp: "2026-01-01T10:00:00.000000Z", createdAt: "2026-01-01T10:00:00.000000Z" },
            },
            petTrainingSkills: {
                k1: {
                    id: "k1",
                    label: "Sit",
                    notes: "",
                    status: "introduced",
                    resolvedAt: null,
                    createdAt: "2026-01-01T10:00:00.000000Z",
                    updatedAt: "2026-01-01T10:00:00.000000Z",
                },
            },
            petFixations: {
                f1: {
                    id: "f1",
                    label: "Chasing the vacuum",
                    notes: "",
                    resolvedAt: null,
                    resolutionNote: "",
                    createdAt: "2026-01-01T10:00:00.000000Z",
                    updatedAt: "2026-01-01T10:00:00.000000Z",
                },
            },
            petNotableEvents: {
                e1: {
                    id: "e1",
                    title: "First reliable sit",
                    notes: "",
                    timestamp: "2026-07-09T16:00:00.000000Z",
                    createdAt: "2026-01-01T10:00:00.000000Z",
                    updatedAt: "2026-01-01T10:00:00.000000Z",
                },
            },
        }));

        const restored = await store.discardPendingChanges(OWNER_A);
        expect(restored.petProfile?.id).toBe("remote-profile");
        expect(restored.petProfileUpdatedAt).toBeNull();
        expect(Object.keys(restored.petScheduleItems)).toEqual(["remoteSchedule"]);
        expect(Object.keys(restored.petReminderMarks)).toEqual(["s1:2026-01-01T11:00:00.000000Z"]);
        expect(Object.keys(restored.petNapRecords)).toEqual(["remoteNap"]);
        expect(Object.keys(restored.petWeightEntries)).toEqual(["remoteWeight"]);
        expect(Object.keys(restored.petActivityRecords)).toEqual(["remoteActivity"]);
        expect(Object.keys(restored.petTrainingSkills)).toEqual(["remoteSkill"]);
        expect(Object.keys(restored.petFixations)).toEqual(["remoteFixation"]);
        expect(Object.keys(restored.petNotableEvents)).toEqual(["remoteEvent"]);
        expect(restored.lastSynced).toEqual(baseline);
    });

    it("increments revision on every update and re-reads the latest record", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await store.update(OWNER_A, (r) => ({ ...r, state: { ...r.state, current_cycle_pomodoros: 1 } }));
        await store.update(OWNER_A, (r) => ({ ...r, state: { ...r.state, current_cycle_pomodoros: 2 } }));
        const record = store.read(OWNER_A);
        expect(record.revision).toBe(2);
        expect(record.state.current_cycle_pomodoros).toBe(2);
    });

    it("notifies same-tab subscribers after a successful update and unsubscribes cleanly", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const listener = vi.fn();
        const otherOwnerListener = vi.fn();
        const unsubscribe = store.subscribe(OWNER_A, listener);
        store.subscribe(OWNER_B, otherOwnerListener);

        await store.update(OWNER_A, (r) => ({ ...r, initialized: true }));
        expect(listener).toHaveBeenCalledTimes(1);
        expect(otherOwnerListener).not.toHaveBeenCalled();

        unsubscribe();
        await store.update(OWNER_A, (r) => ({ ...r, initialized: true }));
        expect(listener).toHaveBeenCalledTimes(1);

        store.replaceFromExternal(OWNER_A);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it("treats an identity update as a no-op with no persistence and no notification", async () => {
        const storage: StorageLike = {
            getItem: (key) => window.localStorage.getItem(key),
            setItem: vi.fn((key, value) => window.localStorage.setItem(key, value)),
            removeItem: (key) => window.localStorage.removeItem(key),
        };
        const store = new LocalStagingStore(storage);
        await store.update(OWNER_A, (r) => ({ ...r, initialized: true }));
        const before = store.read(OWNER_A);
        const listener = vi.fn();
        const unsubscribe = store.subscribe(OWNER_A, listener);
        vi.mocked(storage.setItem).mockClear();

        const saved = await store.update(OWNER_A, (current) => current);

        expect(saved).toEqual(before);
        expect(storage.setItem).not.toHaveBeenCalled();
        expect(listener).not.toHaveBeenCalled();
        expect(store.read(OWNER_A)).toEqual(before);
        unsubscribe();
    });

    it("reports the origin of each notification and defaults to local", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const origins: StoreChangeOrigin[] = [];
        store.subscribe(OWNER_A, (event) => origins.push(event.origin));

        await store.update(OWNER_A, (r) => ({ ...r, initialized: true }));
        await store.update(OWNER_A, (r) => ({ ...r, initialized: true }), { origin: "sync" });
        await store.update(OWNER_A, (r) => ({ ...r, initialized: true }), { origin: "external" });
        store.replaceFromExternal(OWNER_A);
        await store.discardPendingChanges(OWNER_A);

        expect(origins).toEqual(["local", "sync", "external", "external", "local"]);
    });

    it("exposes the pending rule's record keys", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        expect(store.pendingKeys(OWNER_A).size).toBe(0);
        await store.update(OWNER_A, (r) => ({
            ...r,
            state: { ...r.state, tasks: { t1: { ...BASE_TASK, name: "Renamed" } } },
            taskUpdatedAt: { t1: "2026-01-02T00:00:00.000000Z" },
        }));
        expect([...store.pendingKeys(OWNER_A)]).toEqual(["task:t1"]);
        expect(store.pendingKeys(OWNER_A).size).toBe(store.pendingCount(OWNER_A));
    });

    it("does not notify when persistence fails and surfaces a blocking error", async () => {
        const store = new LocalStagingStore(throwingStorage());
        const listener = vi.fn();
        store.subscribe(OWNER_A, listener);
        await expect(store.update(OWNER_A, (r) => ({ ...r, initialized: true }))).rejects.toThrow(StagingStorageError);
        expect(listener).not.toHaveBeenCalled();
    });

    it("fails closed when the completion journal exceeds its safety bound", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await expect(
            store.update(OWNER_A, (record) => ({
                ...record,
                pendingCompletions: new Array(MAX_PENDING_COMPLETIONS + 1).fill({}),
            })),
        ).rejects.toThrow(/maximum/);
        expect(window.localStorage.getItem(stagingKey(OWNER_A))).toBeNull();
    });

    it("rejects invalid JSON, unknown schema versions, and owner mismatches", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const key = stagingKey(OWNER_A);

        window.localStorage.setItem(key, "{not json");
        expect(() => store.read(OWNER_A)).toThrow(/not valid JSON/);

        // Only numeric literal versions 1 through 15 are accepted.
        for (const version of [0, 16, 999]) {
            window.localStorage.setItem(key, JSON.stringify({ schemaVersion: version, ownerId: OWNER_A }));
            expect(() => store.read(OWNER_A)).toThrow(/Unsupported staging schema version/);
        }
        window.localStorage.setItem(key, JSON.stringify({ ownerId: OWNER_A }));
        expect(() => store.read(OWNER_A)).toThrow(/Unsupported staging schema version/);

        window.localStorage.clear();
        await seedInitialized(store, OWNER_A);
        const tampered = JSON.parse(window.localStorage.getItem(key) as string) as { ownerId: string };
        tampered.ownerId = OWNER_B;
        window.localStorage.setItem(key, JSON.stringify(tampered));
        expect(() => store.read(OWNER_A)).toThrow(/owner mismatch/);
    });

    it("rejects an update that produces a record for a different owner", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await expect(store.update(OWNER_A, (r) => ({ ...r, ownerId: OWNER_B }))).rejects.toThrow(StagingStorageError);
    });

    it("counts entity deltas and surfaces pre-bootstrap edits before a baseline exists", async () => {
        const store = new LocalStagingStore(window.localStorage);

        // Uninitialized default: zero pending before any edit, and it must never
        // be confused with a full wipe.
        expect(store.pendingCount(OWNER_A)).toBe(0);
        expect(store.hasPending(OWNER_A)).toBe(false);
        await store.update(OWNER_A, (r) => ({ ...r, state: { ...r.state, active_task: "t1" } }));
        // A pre-bootstrap edit is unsynced work, but the pending rule needs a
        // baseline, so it stays out of the badge count.
        expect(store.pendingCount(OWNER_A)).toBe(0);
        expect(store.hasPending(OWNER_A)).toBe(false);
        expect(store.hasUnsyncedWork(OWNER_A)).toBe(true);

        await seedInitialized(store, OWNER_A);
        expect(store.pendingCount(OWNER_A)).toBe(0);

        // New task upsert.
        await store.update(OWNER_A, (r) => ({
            ...r,
            state: {
                ...r.state,
                tasks: { ...r.state.tasks, t2: { ...BASE_TASK, id: "t2", name: "New" } },
            },
            taskUpdatedAt: { ...r.taskUpdatedAt, t2: "2026-01-02T00:00:00.000000Z" },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(1);

        // Task tombstone for the baseline task.
        await store.update(OWNER_A, (r) => ({
            ...r,
            state: {
                ...r.state,
                tasks: Object.fromEntries(Object.entries(r.state.tasks).filter(([id]) => id !== "t1")),
            },
            taskTombstones: { ...r.taskTombstones, t1: { id: "t1", deletedAt: "2026-01-03T00:00:00.000000Z" } },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(2);

        // New log.
        await store.update(OWNER_A, (r) => ({
            ...r,
            state: {
                ...r.state,
                logs: [...r.state.logs, { ...BASE_LOG, id: "log-1", finished_at: "2026-01-02T00:25:00.000000Z" }],
            },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(3);

        // Changed settings singleton.
        await store.update(OWNER_A, (r) => ({
            ...r,
            state: { ...r.state, settings: { ...r.state.settings, work_minutes: 50 } },
            settingsUpdatedAt: "2026-01-04T00:00:00.000000Z",
        }));
        expect(store.pendingCount(OWNER_A)).toBe(4);

        // Changed timer singleton.
        await store.update(OWNER_A, (r) => ({
            ...r,
            state: { ...r.state, current_cycle_pomodoros: 1 },
            timerUpdatedAt: "2026-01-05T00:00:00.000000Z",
        }));
        expect(store.pendingCount(OWNER_A)).toBe(5);

        // Changed Project Manager metadata.
        await store.update(OWNER_A, (r) => ({
            ...r,
            pmMeta: { initializedAt: "2026-01-06T00:00:00.000000Z" },
            pmMetaUpdatedAt: "2026-01-06T00:00:00.000000Z",
        }));
        expect(store.pendingCount(OWNER_A)).toBe(6);

        // Log tombstone for the baseline log.
        await store.update(OWNER_A, (r) => ({
            ...r,
            state: { ...r.state, logs: r.state.logs.filter((log) => log.id !== "log-0") },
            logTombstones: { ...r.logTombstones, "log-0": { id: "log-0", deletedAt: "2026-01-07T00:00:00.000000Z" } },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(7);
    });

    it("does not count a record whose value equals its Last-synced copy but whose stamp differs", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        expect(store.pendingCount(OWNER_A)).toBe(0);

        // The task value is still identical to the Last-synced copy; only its
        // Edit time moved. That is not a change the next sync would send.
        await store.update(OWNER_A, (r) => ({
            ...r,
            taskUpdatedAt: { ...r.taskUpdatedAt, t1: "2026-01-02T00:00:00.000000Z" },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(0);
        expect(store.hasUnsyncedWork(OWNER_A)).toBe(false);
    });

    it("does not count a task whose completed Work period credit only differs at single precision", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const baseline = makeBaseline({
            tasks: {
                t1: {
                    value: { ...BASE_TASK, completed_pomodoros: 0.3 },
                    updatedAt: "2026-01-01T00:00:00.000000Z",
                },
            },
        });
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            state: makeAppState({
                tasks: { t1: { ...BASE_TASK, completed_pomodoros: 0.1 + 0.2 } },
                logs: [{ ...BASE_LOG }],
                settings: { ...(baseline.settings.value ?? makeAppState().settings) },
            }),
            settingsUpdatedAt: baseline.settings.updatedAt,
            timerUpdatedAt: baseline.timerState.updatedAt,
            lastSynced: baseline,
        }));
        expect(store.pendingCount(OWNER_A)).toBe(0);

        // A credit change that differs at single precision is still a Staged change.
        await store.update(OWNER_A, (current) => ({
            ...current,
            state: { ...current.state, tasks: { t1: { ...BASE_TASK, completed_pomodoros: 1.5 } } },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(1);
    });

    it("counts a full wipe as one scoped change plus PM and each habit/completion delta", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const baseline = makeBaseline({
            habits: {
                h1: { value: H("h1", { name: "Base h1" }), updatedAt: "2026-01-01T00:00:00.000000Z" },
                doomed: { value: H("doomed", { name: "Doomed" }), updatedAt: "2026-01-01T00:00:00.000000Z" },
            },
            habitCompletions: {
                c1: HC("c1", "h1"),
                doomedC: HC("doomedC", "doomed"),
            },
        });
        await seedInitialized(store, OWNER_A, baseline);
        await store.update(OWNER_A, (r) => ({
            ...r,
            habits: {
                h1: { ...baseline.habits.h1.value },
                doomed: { ...baseline.habits.doomed.value },
            },
            habitCompletions: {
                c1: { ...baseline.habitCompletions.c1 },
                doomedC: { ...baseline.habitCompletions.doomedC },
            },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(0);

        // Wipe replaces app state but must not be counted per removed row.
        await store.update(OWNER_A, (r) => ({
            ...r,
            fullWipe: { createdAt: "2026-01-10T00:00:00.000000Z" },
            timerCompleted: false,
            state: makeAppState(),
        }));
        expect(store.pendingCount(OWNER_A)).toBe(1);

        // PM changing independently adds exactly one more.
        await store.update(OWNER_A, (r) => ({
            ...r,
            pmMeta: { initializedAt: "2026-01-11T00:00:00.000000Z" },
            pmMetaUpdatedAt: "2026-01-11T00:00:00.000000Z",
        }));
        expect(store.pendingCount(OWNER_A)).toBe(2);

        // Two habit upserts each count as one item, not one collapsed habit.
        await store.update(OWNER_A, (r) => ({
            ...r,
            habits: { h1: H("h1", { name: "Staged during wipe" }), h2: H("h2", { name: "Second habit" }) },
            habitUpdatedAt: { h1: "2026-01-12T00:00:00.000000Z", h2: "2026-01-12T00:00:00.000000Z" },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(4);

        // A habit tombstone over a baseline habit counts as one more item.
        await store.update(OWNER_A, (r) => ({
            ...r,
            habitTombstones: { doomed: { id: "doomed", deletedAt: "2026-01-13T00:00:00.000000Z" } },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(5);

        // A completion upsert and a completion tombstone each add one item.
        await store.update(OWNER_A, (r) => ({
            ...r,
            habitCompletions: { c1: HC("c1", "h1"), c2: HC("c2", "h1", { bucket: "2026-01-02" }) },
            habitCompletionTombstones: { doomedC: { id: "doomedC", deletedAt: "2026-01-14T00:00:00.000000Z" } },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(7);
    });

    it("counts habit upserts, tombstones, completion upserts, and completion tombstones as one item each", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const baseline = makeBaseline({
            habits: { h1: { value: H("h1", { name: "Base" }), updatedAt: "2026-01-01T00:00:00.000000Z" } },
            habitCompletions: { c1: HC("c1", "h1") },
        });
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            state: makeAppState(),
            lastSynced: baseline,
        }));
        expect(store.pendingCount(OWNER_A)).toBe(0);

        // A habit that differs from the baseline and carries a new stamp.
        await store.update(OWNER_A, (r) => ({
            ...r,
            habits: { h1: H("h1", { name: "Changed" }) },
            habitUpdatedAt: { h1: "2026-01-02T00:00:00.000000Z" },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(1);

        // Removing the baseline habit is represented only by its tombstone.
        await store.update(OWNER_A, (r) => ({
            ...r,
            habits: {},
            habitUpdatedAt: {},
            habitTombstones: { h1: { id: "h1", deletedAt: "2026-01-03T00:00:00.000000Z" } },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(1);

        // A new/changed completion value.
        await store.update(OWNER_A, (r) => ({
            ...r,
            habitCompletions: { c1: HC("c1", "h1", { bucket: "2026-01-02" }) },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(2);

        // Removing the baseline completion is represented only by its tombstone.
        await store.update(OWNER_A, (r) => ({
            ...r,
            habitCompletions: {},
            habitCompletionTombstones: { c1: { id: "c1", deletedAt: "2026-01-04T00:00:00.000000Z" } },
        }));
        expect(store.pendingCount(OWNER_A)).toBe(2);
    });

    it("round-trips a populated staging record losslessly through serialize then parse", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const baseline = makeBaseline({
            habits: { h1: { value: H("h1"), updatedAt: "2026-01-01T00:00:00.000000Z" } },
            habitCompletions: { c1: HC("c1", "h1") },
        });
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            state: makeAppState(),
            lastSynced: baseline,
            habits: { h1: H("h1", { name: "Saved" }) },
            habitUpdatedAt: { h1: "2026-01-02T00:00:00.000000Z" },
            habitCompletions: { c1: HC("c1", "h1", { bucket: "2026-01-02" }) },
        }));

        const record = store.read(OWNER_A);
        expect(record.schemaVersion).toBe(15);
        expect(record.habits.h1.name).toBe("Saved");
        expect(record.habitUpdatedAt.h1).toBe("2026-01-02T00:00:00.000000Z");
        expect(record.habitCompletions.c1.bucket).toBe("2026-01-02");
        expect(record.lastSynced?.habits.h1.value.name).toBe("Habit h1");
        expect(record.lastSynced?.habitCompletions.c1.id).toBe("c1");

        // Re-parsing the serialized bytes yields an identical record.
        expect(store.read(OWNER_A)).toEqual(record);
    });

    it("validates every pet mirror in a sync snapshot", () => {
        const valid = makeBaseline({
            petProfile: {
                value: { id: "profile", name: "Mochi", birthDate: "2026-03-14", createdAt: "2026-01-01T00:00:00.000000Z", updatedAt: "2026-01-02T00:00:00.000000Z" },
                updatedAt: "2026-01-02T00:00:00.000000Z",
            },
        });
        expect(isSyncSnapshot(valid)).toBe(true);
        const missing = JSON.parse(JSON.stringify(valid)) as Record<string, unknown>;
        delete missing.petNapRecords;
        expect(isSyncSnapshot(missing)).toBe(false);
        expect(isSyncSnapshot({ ...valid, petWeightEntries: { bad: { value: { id: "bad" }, updatedAt: "now" } } })).toBe(false);
        expect(isSyncSnapshot({ ...valid, petProfile: { value: valid.petProfile.value, updatedAt: null } })).toBe(false);
    });

    it("accepts optional activity skill ids and rejects malformed values", () => {
        const activity = {
            id: "activity",
            activityType: "training",
            timestamp: "2026-01-01T00:00:00.000000Z",
            createdAt: "2026-01-01T00:00:00.000000Z",
        };
        const withActivity = (value: unknown) => makeBaseline({
            petActivityRecords: { activity: { value: value as never, updatedAt: "2026-01-02T00:00:00.000000Z" } },
        });
        expect(isSyncSnapshot(withActivity(activity))).toBe(true);
        expect(isSyncSnapshot(withActivity({ ...activity, scheduleItemId: "breakfast", scheduleOccurrenceStart: activity.timestamp }))).toBe(true);
        expect(isSyncSnapshot(withActivity({ ...activity, scheduleItemId: "breakfast" }))).toBe(false);
        expect(isSyncSnapshot(withActivity({ ...activity, scheduleOccurrenceStart: activity.timestamp }))).toBe(false);
        expect(isSyncSnapshot(withActivity({ ...activity, scheduleItemId: "breakfast", scheduleOccurrenceStart: "invalid" }))).toBe(false);
        expect(isSyncSnapshot(withActivity({ ...activity, skillIds: ["sit", "unknown"] }))).toBe(true);
        expect(isSyncSnapshot(withActivity({ ...activity, skillIds: null }))).toBe(false);
        expect(isSyncSnapshot(withActivity({ ...activity, skillIds: "sit" }))).toBe(false);
        expect(isSyncSnapshot(withActivity({ ...activity, skillIds: ["sit", 1] }))).toBe(false);
    });

    it("migrates v5 records to v11 without retired progress", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const legacy = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        legacy.schemaVersion = 5;
        window.localStorage.setItem(key, JSON.stringify(legacy));

        const migrated = store.read(OWNER_A);
        expect(migrated.schemaVersion).toBe(15);
        expect(migrated.state.tasks.t1).toEqual(BASE_TASK);
        expect(stagingKey(OWNER_A)).toBe(key);
    });

    it.each(["Work", "ShortBreak"] as const)("migrates v9 %s without rewriting pending completions or baselines", async (kind) => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        const before = store.read(OWNER_A);
        const oldTimer = makeActiveTimer({ task_id: "t1", kind, started_at: "2026-01-01T00:10:00.000000Z", accumulated_secs: 600 });
        const slice = { active_task: "t1", current_cycle_pomodoros: 0, timer: oldTimer };
        const pending = { generationKey: "legacy-generation", sequence: 1, expectedTimer: oldTimer,
            expectedTimerState: slice, resultTimerState: { ...slice, timer: null }, taskBefore: BASE_TASK,
            taskAfter: BASE_TASK, log: BASE_LOG, localOnlyGeneration: false, completedAt: BASE_LOG.finished_at };
        const legacy = { ...before, schemaVersion: 9, ["inProgress" + "Pomodoros"]: { t1: 600 },
            state: { ...before.state, timer: oldTimer }, pendingCompletions: [pending],
            lastSynced: makeBaseline({ timerState: { value: slice, updatedAt: BASE_LOG.finished_at, completed: false } }) };
        const migrated = parseStagedOwnerRecord(JSON.stringify(legacy), OWNER_A);
        const expected = { ...legacy };
        delete (expected as Record<string, unknown>)["inProgress" + "Pomodoros"];
        expect(migrated).toEqual({ ...expected, schemaVersion: 15, lastPulledAt: null, supersededChanges: {}, state: { ...legacy.state,
            timer: kind === "Work" ? { ...oldTimer, window_started_at: "2026-01-01T00:00:00.000Z" } : oldTimer } });
        expect(migrated.pendingCompletions).toEqual(legacy.pendingCompletions);
        expect(migrated.lastSynced).toEqual(legacy.lastSynced);
        expect(migrated).not.toHaveProperty("inProgress" + "Pomodoros");
    });

    it("upgrades a v12 record to canonical timestamps without changing pending work or values", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const key = stagingKey(OWNER_A);
        // Server-canonical remote baseline; the raw record below is degraded to
        // the mixed formats a v12 Surface could hold.
        const baseHabit = H("h1", { name: "Base habit" });
        const baseTodo = { id: "td1", title: "To-do", description: "", rule: null, dueDate: "2026-01-07" as const,
            estimate: 1, currentTaskId: null, position: 0, isArchived: false,
            createdAt: "2026-01-01T00:00:00.000000Z", updatedAt: "2026-01-01T00:00:00.000000Z" };
        const tracker = buildGoalTrackerFixture({ id: "gt1", lastBuiltPeriodStart: "2026-09-01", cadenceAnchorAt: "2026-09-07" });
        const energy = composeEnergyEntry({ workWindowId: "2026-01-10T00:00:00.000Z",
            prefill: { energy: 4, clarity: 3 }, explicit: {}, now: "2026-01-10T00:00:00.000Z" });
        const profile = { id: "profile-1", name: "Mochi", birthDate: "2023-05-01",
            createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
        const baseline = makeBaseline({
            tasks: {
                t1: { value: { ...BASE_TASK }, updatedAt: BASE_TASK.created_at },
                t9: { value: { ...BASE_TASK, id: "t9" }, updatedAt: BASE_TASK.created_at },
            },
            habits: { h1: { value: canonicalizeTimestampFields(baseHabit, VALUE_TIMESTAMP_FIELDS.habit), updatedAt: "2026-01-02T03:04:05.120000Z" } },
            todos: { td1: { value: canonicalizeTimestampFields(baseTodo, VALUE_TIMESTAMP_FIELDS.todo), updatedAt: "2026-01-01T00:00:00.000000Z" } },
            goalTrackers: { gt1: { value: canonicalizeTimestampFields(tracker, VALUE_TIMESTAMP_FIELDS.goalTracker), updatedAt: "2026-01-05T00:00:00.000000Z" } },
            energyEntries: { [energy.work_window_id]: { value: canonicalizeTimestampFields(energy, VALUE_TIMESTAMP_FIELDS.energyEntry), updatedAt: "2026-01-10T00:00:00.000000Z" } },
            petProfile: { value: canonicalizeTimestampFields(profile, VALUE_TIMESTAMP_FIELDS.petProfile), updatedAt: "2026-01-06T00:00:00.100000Z" },
        });
        await seedInitialized(store, OWNER_A, baseline);

        const timer = makeActiveTimer({ task_id: "t1", started_at: "2026-01-04T00:00:00.000Z", ends_at: "2026-01-04T00:25:00.000Z" });
        const slice = { active_task: "t1", current_cycle_pomodoros: 0, timer };
        await store.update(OWNER_A, (current) => ({
            ...current,
            habits: { h1: { ...baseHabit, name: "Changed habit" } },
            habitUpdatedAt: { h1: "2026-01-02T03:04:05.12+00:00" },
            todos: { td1: baseTodo },
            todoUpdatedAt: { td1: "2026-01-02T03:04:06Z" },
            taskTombstones: { t9: { id: "t9", deletedAt: "2026-01-03T00:00:00+00:00" } },
            goalTrackers: { gt1: canonicalizeTimestampFields(tracker, VALUE_TIMESTAMP_FIELDS.goalTracker) },
            goalTrackerUpdatedAt: { gt1: "2026-01-05T00:00:00+00:00" },
            energyEntries: { [energy.work_window_id]: canonicalizeTimestampFields(energy, VALUE_TIMESTAMP_FIELDS.energyEntry) },
            energyUpdatedAt: { [energy.work_window_id]: "2026-01-10T00:00:00.000000Z" },
            petProfile: canonicalizeTimestampFields(profile, VALUE_TIMESTAMP_FIELDS.petProfile),
            petProfileUpdatedAt: "2026-01-06T00:00:00.100000Z",
            petFixationUpdatedAt: { fx1: "not-a-timestamp" },
            pendingCompletions: [{
                generationKey: "generation-v12", sequence: 1, expectedTimer: timer, expectedTimerState: slice,
                resultTimerState: { ...slice, timer: null }, taskBefore: { ...BASE_TASK }, taskAfter: { ...BASE_TASK },
                log: { ...BASE_LOG }, localOnlyGeneration: true, completedAt: "2026-01-04T00:25:00.123+00:00",
            }],
        }));

        // Degrade the persisted record to v12 mixed formats.
        const raw = JSON.parse(window.localStorage.getItem(key) as string);
        raw.schemaVersion = 12;
        raw.habits.h1.createdAt = "2025-12-01T00:00:00Z";
        raw.habits.h1.updatedAt = "2026-01-02T03:04:05.12+00:00";
        raw.todos.td1.createdAt = "2026-01-01T00:00:00.000Z";
        raw.pendingCompletions[0].log.finished_at = "2026-01-04T00:25:00.000Z";
        raw.pendingCompletions[0].taskAfter.created_at = "2026-01-01T00:00:00.123Z";
        raw.lastSynced.habits.h1.value.createdAt = "2025-12-01T00:00:00Z";
        raw.lastSynced.habits.h1.value.updatedAt = "2026-01-02T03:04:05.12+00:00";
        raw.lastSynced.habits.h1.updatedAt = "2026-01-02T03:04:05.12+00:00";
        raw.lastSynced.tasks.t1.value.created_at = "2026-01-01T00:00:00Z";
        raw.state.tasks.t1.created_at = "2026-01-01T00:00:00Z";
        raw.lastSynced.todos.td1.value.createdAt = "2026-01-01T00:00:00.000Z";
        window.localStorage.setItem(key, JSON.stringify(raw));

        // v13 counting (same rule, no upgrade) is the "before" measurement.
        raw.schemaVersion = 13;
        window.localStorage.setItem(key, JSON.stringify(raw));
        const before = store.pendingCount(OWNER_A);

        raw.schemaVersion = 12;
        window.localStorage.setItem(key, JSON.stringify(raw));

        const migrated = store.read(OWNER_A);
        const after = store.pendingCount(OWNER_A);

        expect(before).toBe(3);
        expect(after).toBe(before);
        expect(migrated.schemaVersion).toBe(15);

        // Stamp maps, tombstones, the journal and the sync baseline are canonical.
        expect(migrated.habitUpdatedAt.h1).toBe("2026-01-02T03:04:05.120000Z");
        expect(migrated.todoUpdatedAt.td1).toBe("2026-01-02T03:04:06.000000Z");
        expect(migrated.taskTombstones.t9.deletedAt).toBe("2026-01-03T00:00:00.000000Z");
        expect(migrated.pendingCompletions[0].completedAt).toBe("2026-01-04T00:25:00.123000Z");
        expect(migrated.lastSynced?.habits.h1.updatedAt).toBe("2026-01-02T03:04:05.120000Z");
        expect(migrated.lastSynced?.tasks.t1.value.created_at).toBe("2026-01-01T00:00:00.000000Z");

        // Timestamp fields inside local values are canonical; date-only fields
        // and unreadable stamps are untouched.
        expect(migrated.habits.h1.createdAt).toBe("2025-12-01T00:00:00.000000Z");
        expect(migrated.habits.h1.updatedAt).toBe("2026-01-02T03:04:05.120000Z");
        expect(migrated.todos.td1.createdAt).toBe("2026-01-01T00:00:00.000000Z");
        expect(migrated.todos.td1.dueDate).toBe("2026-01-07");
        expect(migrated.goalTrackers.gt1.lastBuiltPeriodStart).toBe("2026-09-01");
        expect(migrated.goalTrackers.gt1.cadenceAnchorAt).toBe("2026-09-07");
        expect(migrated.petProfile?.birthDate).toBe("2023-05-01");
        expect(migrated.pendingCompletions[0].taskAfter?.created_at).toBe("2026-01-01T00:00:00.123000Z");
        expect(migrated.petFixationUpdatedAt.fx1).toBe("not-a-timestamp");
        // Values keep their meaning.
        expect(migrated.habits.h1.name).toBe("Changed habit");
        expect(migrated.todos.td1.title).toBe("To-do");
        expect(migrated.petProfile?.name).toBe("Mochi");
    });

    it("keeps v12 JSONB PM and timer timestamps unchanged through the v13 upgrade", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const pmInitializedAt = "2026-01-02T00:00:00.123Z";
        const timerEndsAt = "2026-01-04T00:25:00.123Z";
        const timer = makeActiveTimer({ task_id: "t1", started_at: "2026-01-04T00:00:00.000Z", ends_at: timerEndsAt });

        const raw = JSON.parse(window.localStorage.getItem(key) as string);
        raw.schemaVersion = 12;
        raw.pmState = { projects: {}, tasks: {}, meta: { initializedAt: pmInitializedAt } };
        raw.state.timer = timer;
        raw.state.active_task = "t1";
        raw.state.current_cycle_pomodoros = 0;
        window.localStorage.setItem(key, JSON.stringify(raw));

        const migrated = store.read(OWNER_A);

        expect(migrated.schemaVersion).toBe(15);
        // JSONB contents are not timestamp fields; the upgrade leaves them byte-identical.
        expect(migrated.pmMeta).toEqual({ initializedAt: pmInitializedAt });
        expect(migrated.state.timer?.ends_at).toBe(timerEndsAt);
    });

    it("migrates v4 settings in local state and the sync baseline", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const legacy = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        legacy.schemaVersion = 4;
        delete ((legacy.state as Record<string, unknown>).settings as Record<string, unknown>).end_of_day;
        delete (((legacy.lastSynced as Record<string, unknown>).settings as Record<string, unknown>).value as Record<string, unknown>).end_of_day;
        window.localStorage.setItem(key, JSON.stringify(legacy));

        const migrated = store.read(OWNER_A);
        expect(migrated.schemaVersion).toBe(15);
        expect(migrated.state.settings.end_of_day).toBe("22:00");
        expect(migrated.lastSynced?.settings.value?.end_of_day).toBe("22:00");
        expect(store.pendingCount(OWNER_A)).toBe(0);
    });

    it("backfills start of day in an existing v7 record and sync baseline", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const legacy = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        legacy.schemaVersion = 7;
        delete ((legacy.state as Record<string, unknown>).settings as Record<string, unknown>).start_of_day;
        delete (((legacy.lastSynced as Record<string, unknown>).settings as Record<string, unknown>).value as Record<string, unknown>).start_of_day;
        window.localStorage.setItem(key, JSON.stringify(legacy));

        const migrated = store.read(OWNER_A);
        expect(migrated.schemaVersion).toBe(15);
        expect(migrated.state.settings.start_of_day).toBe("00:00");
        expect(migrated.lastSynced?.settings.value?.start_of_day).toBe("00:00");
        expect(store.pendingCount(OWNER_A)).toBe(0);

        await store.update(OWNER_A, (record) => ({
            ...record,
            state: { ...record.state, settings: { ...record.state.settings, start_of_day: "06:30" } },
        }));
        expect(store.read(OWNER_A).state.settings.start_of_day).toBe("06:30");
    });

    it("migrates an existing v2 owner record to empty to-do maps in memory", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        const key = stagingKey(OWNER_A);
        const v2 = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        v2.schemaVersion = 2;
        delete v2.todos;
        delete v2.todoUpdatedAt;
        delete v2.todoTombstones;
        delete (v2.lastSynced as Record<string, unknown>).todos;
        window.localStorage.setItem(key, JSON.stringify(v2));

        const migrated = store.read(OWNER_A);
        expect(migrated.schemaVersion).toBe(15);
        expect(migrated.todos).toEqual({});
        expect(migrated.todoUpdatedAt).toEqual({});
        expect(migrated.todoTombstones).toEqual({});
        expect(migrated.todoCompletions).toEqual({});
        expect(migrated.todoCompletionTombstones).toEqual({});
        expect(migrated.lastSynced?.todos).toEqual({});
        expect(migrated.state.tasks.t1).toBeDefined();
    });

    it("migrates a complete v1 record through v11 in memory without changing the storage key", async () => {
        const store = new LocalStagingStore(window.localStorage);
        // Persist a fully-populated record, then degrade it to the legacy v1
        // shape by stripping the five new top-level fields and both snapshot
        // maps while keeping every legacy field populated.
        await store.update(OWNER_A, (current) => ({
            ...current,
            initialized: true,
            state: makeAppState({
                tasks: { t1: { ...BASE_TASK, name: "Legacy task" } },
                logs: [{ ...BASE_LOG }],
                settings: { work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" },
            }),
            settingsUpdatedAt: "2026-01-02T00:00:00.000000Z",
            timerUpdatedAt: "2026-01-02T00:00:00.000000Z",
            pmMeta: { initializedAt: "2026-01-02T00:00:00.000000Z" },
            pmMetaUpdatedAt: "2026-01-02T00:00:00.000000Z",
            taskTombstones: { t1: { id: "t1", deletedAt: "2026-01-03T00:00:00.000000Z" } },
            logTombstones: { "log-0": { id: "log-0", deletedAt: "2026-01-03T00:00:00.000000Z" } },
            lastSynced: makeBaseline(),
        }));
        const key = stagingKey(OWNER_A);
        const degraded = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
        delete degraded.habits;
        delete degraded.habitCompletions;
        delete degraded.habitUpdatedAt;
        delete degraded.habitTombstones;
        delete degraded.habitCompletionTombstones;
        delete (degraded.lastSynced as Record<string, unknown>).habits;
        delete (degraded.lastSynced as Record<string, unknown>).habitCompletions;
        delete ((degraded.state as Record<string, unknown>).settings as Record<string, unknown>).end_of_day;
        delete (((degraded.lastSynced as Record<string, unknown>).settings as Record<string, unknown>).value as Record<string, unknown>).end_of_day;
        degraded.pmState = { projects: {}, tasks: {}, meta: degraded.pmMeta };
        degraded.pmUpdatedAt = degraded.pmMetaUpdatedAt;
        degraded.schemaVersion = 1;
        window.localStorage.setItem(key, JSON.stringify(degraded));

        const migrated = store.read(OWNER_A);
        expect(migrated.schemaVersion).toBe(15);
        // Every legacy value survives the in-memory migration.
        expect(migrated.state.tasks.t1.name).toBe("Legacy task");
        expect(migrated.state.logs).toEqual([{ ...BASE_LOG }]);
        expect(migrated.state.settings.work_minutes).toBe(50);
        expect(migrated.state.settings.end_of_day).toBe("22:00");
        expect(migrated.lastSynced?.settings.value?.end_of_day).toBe("22:00");
        expect(migrated.settingsUpdatedAt).toBe("2026-01-02T00:00:00.000000Z");
        expect(migrated.pmMeta).toEqual({ initializedAt: "2026-01-02T00:00:00.000000Z" });
        expect(migrated.taskTombstones.t1).toEqual({ id: "t1", deletedAt: "2026-01-03T00:00:00.000000Z" });
        expect(migrated.logTombstones["log-0"]).toEqual({ id: "log-0", deletedAt: "2026-01-03T00:00:00.000000Z" });
        // The five new local fields and both snapshot maps are injected empty.
        expect(migrated.habits).toEqual({});
        expect(migrated.habitCompletions).toEqual({});
        expect(migrated.habitUpdatedAt).toEqual({});
        expect(migrated.habitTombstones).toEqual({});
        expect(migrated.habitCompletionTombstones).toEqual({});
        expect(migrated.lastSynced?.habits).toEqual({});
        expect(migrated.lastSynced?.habitCompletions).toEqual({});
        expect(migrated.todos).toEqual({});
        expect(migrated.todoUpdatedAt).toEqual({});
        expect(migrated.todoTombstones).toEqual({});
        expect(migrated.lastSynced?.todos).toEqual({});

        // One safe staged update stays on schema 8 at the same v1-prefixed key and
        // never creates a worktime:staging:v2:* key.
        await store.update(OWNER_A, (r) => ({ ...r, state: { ...r.state, active_task: "t1" } }));
        expect(store.read(OWNER_A).schemaVersion).toBe(15);
        const keys: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) keys.push(window.localStorage.key(i) as string);
        expect(keys.filter((candidate) => candidate.startsWith("worktime:staging:"))).toEqual([key]);
    });

    it("counts zero pending when an initialized record exactly matches its baseline", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedInitialized(store, OWNER_A);
        expect(store.pendingCount(OWNER_A)).toBe(0);
        expect(store.hasPending(OWNER_A)).toBe(false);
    });

    it("replaceFromExternal observes external writes without caching", () => {
        const store = new LocalStagingStore(window.localStorage);
        const listener = vi.fn();
        store.subscribe(OWNER_A, listener);

        expect(store.replaceFromExternal(OWNER_A).revision).toBe(0);
        expect(listener).toHaveBeenCalledTimes(1);

        const record = store.read(OWNER_A);
        window.localStorage.setItem(
            stagingKey(OWNER_A),
            JSON.stringify({ ...record, revision: 41, initialized: true, lastSynced: makeBaseline() }),
        );
        expect(store.replaceFromExternal(OWNER_A).revision).toBe(41);
        expect(listener).toHaveBeenCalledTimes(2);
    });

    it("exports the prefix and key helpers for storage-event filtering", () => {
        expect(STAGING_STORAGE_PREFIX).toBe("worktime:staging:v1:");
        expect(stagingKey(OWNER_A)).toBe(`${STAGING_STORAGE_PREFIX}${OWNER_A}`);
        expect(stagingOwnerId(stagingKey(OWNER_A))).toBe(OWNER_A);
        expect(stagingOwnerId("sb-example-auth-token")).toBeNull();
        expect(stagingOwnerId("pm_state_v1")).toBeNull();
    });

    it("never touches unrelated localStorage keys such as pm_state_v1 or auth tokens", async () => {
        const store = new LocalStagingStore(window.localStorage);
        window.localStorage.setItem("pm_state_v1", "ui-prefs");
        window.localStorage.setItem("sb-example-auth-token", "session");
        window.localStorage.setItem("worktime:agent:startOfDayPlan:v1", "day-plan");
        await store.update(OWNER_A, (r) => r);
        expect(window.localStorage.getItem("pm_state_v1")).toBe("ui-prefs");
        expect(window.localStorage.getItem("sb-example-auth-token")).toBe("session");
        expect(window.localStorage.getItem("worktime:agent:startOfDayPlan:v1")).toBe("day-plan");
    });

    it("works against a plain StorageLike fake and surfaces corrupt records", async () => {
        const store = new LocalStagingStore(corruptStorage({}));
        expect(store.read(OWNER_A).initialized).toBe(false);
        await store.update(OWNER_A, (r) => ({ ...r, initialized: true }));
        expect(store.read(OWNER_A).initialized).toBe(true);

        const corrupt = new LocalStagingStore(
            corruptStorage({ [stagingKey(OWNER_A)]: JSON.stringify({ schemaVersion: 2, ownerId: OWNER_A }) }),
        );
        expect(() => corrupt.read(OWNER_A)).toThrow(StagingStorageError);
    });

    it("serializes interleaved two-store writes through an owner-scoped lock", async () => {
        const lockNames: string[] = [];
        const lockMock = vi.fn(async (name: string, callback: () => Promise<unknown>) => {
            lockNames.push(name);
            return callback();
        });
        Object.defineProperty(navigator, "locks", { value: { request: lockMock }, configurable: true });

        const storeA = new LocalStagingStore(window.localStorage);
        const storeB = new LocalStagingStore(window.localStorage);
        try {
            await Promise.all([
                storeA.update(OWNER_A, (r) => ({ ...r, state: { ...r.state, active_task: "a" } })),
                storeB.update(OWNER_A, (r) => ({ ...r, state: { ...r.state, current_cycle_pomodoros: 7 } })),
            ]);
        } finally {
            delete (navigator as unknown as { locks?: unknown }).locks;
        }

        // Both updates ran through the same owner-scoped lock.
        expect(lockNames.length).toBe(2);
        expect(lockNames.every((name) => name === `${stagingKey(OWNER_A)}:lock`)).toBe(true);

        // Store B re-read inside the lock, so both mutations survive and the
        // revision advanced exactly twice (never overwritten by a stale snapshot).
        const record = storeA.read(OWNER_A);
        expect(record.revision).toBe(2);
        expect(record.state.active_task).toBe("a");
        expect(record.state.current_cycle_pomodoros).toBe(7);
    });

    it("falls back to unlocked writes when the Web Locks API is unavailable", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await store.update(OWNER_A, (r) => ({ ...r, initialized: true }));
        expect(store.read(OWNER_A).initialized).toBe(true);
    });
});


describe("log work-window staging compatibility", () => {
    it("round-trips string, null and historical absent identities in state and baseline", async () => {
        const storage = corruptStorage({});
        const store = new LocalStagingStore(storage);
        const logs = [
            { ...BASE_LOG, id: "work", work_window_id: BASE_TASK.created_at },
            { ...BASE_LOG, id: "break", was_break: true, work_window_id: null },
            { ...BASE_LOG, id: "legacy" },
        ];
        await store.update(OWNER_A, (record) => ({
            ...record,
            state: { ...record.state, logs },
            lastSynced: makeBaseline({ logs: Object.fromEntries(logs.map((log) => [log.id, log])) }),
        }));
        const loaded = new LocalStagingStore(storage).read(OWNER_A);
        expect(loaded.schemaVersion).toBe(15);
        expect(loaded.state.logs).toEqual(logs);
        expect(loaded.lastSynced?.logs).toEqual(Object.fromEntries(logs.map((log) => [log.id, log])));
        expect(loaded.state.logs[2]).not.toHaveProperty("work_window_id");
    });

    it.each(["state", "baseline"])("rejects a numeric identity in %s logs", (location) => {
        const record = new LocalStagingStore(corruptStorage({})).read(OWNER_A);
        const malformed = { ...BASE_LOG, work_window_id: 123 };
        const raw = location === "state"
            ? { ...record, state: { ...record.state, logs: [malformed] } }
            : { ...record, lastSynced: makeBaseline({ logs: { [BASE_LOG.id]: malformed } as unknown as SyncSnapshot["logs"] }) };
        expect(() => parseStagedOwnerRecord(JSON.stringify(raw), OWNER_A)).toThrow(StagingStorageError);
    });
});

describe("energy staging format", () => {
    const owner = "energy-validation";
    const fresh = () => new LocalStagingStore(corruptStorage({})).read(owner);
    const row = () => composeEnergyEntry({ workWindowId: "window", prefill: { energy: 4, clarity: 3 }, explicit: {}, now: "now" });
    it.each([undefined, null])("normalizes absent/null ratings and absent carried flags (%s)", rating => {
        const value = { ...row(), energy: rating, clarity: rating, energy_carried: undefined, clarity_carried: undefined };
        const loaded = parseStagedOwnerRecord(JSON.stringify({ ...fresh(), energyEntries: { window: value } }), owner);
        expect(loaded.energyEntries.window).toEqual({ ...row(), energy: null, clarity: null, energy_carried: false, clarity_carried: false });
    });
    it.each([
        { energy: "3" }, { energy: 0 }, { energy: 6 }, { energy: 2.5 },
        { clarity: "3" }, { clarity: 0 }, { clarity: 6 }, { clarity: 2.5 },
        { caffeine: undefined }, { caffeine: 1 }, { energy_carried: "true" }, { clarity_carried: null },
        { work_window_id: "wrong-key" }, { work_window_id: "" },
    ])("drops malformed siblings %j in local rows and baseline", patch => {
        const good = row();
        const bad = { ...good, work_window_id: "bad", ...patch };
        const baseline = { ...makeBaseline(), energyEntries: { window: { value: good, updatedAt: "now" }, bad: { value: bad, updatedAt: "now" } } };
        const loaded = parseStagedOwnerRecord(JSON.stringify({ ...fresh(), energyEntries: { window: good, bad }, lastSynced: baseline }), owner);
        expect(loaded.energyEntries).toEqual({ window: good });
        expect(loaded.lastSynced?.energyEntries).toEqual({ window: { value: good, updatedAt: "now" } });
    });
    it("migrates v11 and v1 through v15 and rejects v16/unknown", () => {
        for (const version of [11, 1]) {
            const legacy = { ...fresh(), schemaVersion: version, lastSynced: makeBaseline() } as Record<string, unknown>;
            delete legacy.energyEntries; delete legacy.energyUpdatedAt;
            delete (legacy.lastSynced as Record<string, unknown>).energyEntries;
            const loaded = parseStagedOwnerRecord(JSON.stringify(legacy), owner);
            expect(loaded.schemaVersion).toBe(15);
            expect(loaded.energyEntries).toEqual({});
            expect(loaded.energyUpdatedAt).toEqual({});
            expect(loaded.lastSynced?.energyEntries).toEqual({});
        }
        for (const version of [16, "unknown"]) expect(() =>
            parseStagedOwnerRecord(JSON.stringify({ ...fresh(), schemaVersion: version }), owner)).toThrow(StagingStorageError);
    });
    it("rejects a non-current update and counts an energy row as pending", async () => {
        const store = new LocalStagingStore(corruptStorage({}));
        await expect(store.update(owner, current => ({ ...current, schemaVersion: 11 } as unknown as StagedOwnerRecord))).rejects.toThrow(StagingStorageError);
        const baseline = makeBaseline();
        await store.update(owner, current => ({ ...current, initialized: true, lastSynced: baseline,
            state: makeAppState({ tasks: { t1: { ...BASE_TASK } }, logs: [{ ...BASE_LOG }] }),
            settingsUpdatedAt: baseline.settings.updatedAt, timerUpdatedAt: baseline.timerState.updatedAt }));
        expect(store.pendingCount(owner)).toBe(0);
        await store.update(owner, current => ({ ...current, energyEntries: { window: row() }, energyUpdatedAt: { window: "now" } }));
        expect(store.pendingCount(owner)).toBe(1);
        await store.discardPendingChanges(owner);
        expect(store.read(owner).energyEntries).toEqual({});
    });
});
