import { emptyPMRecords } from "../lib/data/staging/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { HabitProvider, useHabits } from "./HabitContext";
import { DataProvider } from "./DataContext";
import { SyncProvider } from "./SyncContext";
import { TauriCloseProvider } from "./TauriCloseContext";
import { StagedDataAccess } from "../lib/data/StagedDataAccess";
import { LocalStagingStore } from "../lib/data/staging/LocalStagingStore";
import type { SyncSnapshot } from "../lib/data/staging/types";
import { SyncCoordinator } from "../lib/data/sync/SyncCoordinator";
import type { PushOutcome, PushPlan, SyncRemote } from "../lib/data/sync/types";
import { canonicalTimestamp } from "../lib/data/sync/timestamps";
import type { HabitChanges } from "../lib/data/DataAccess";
import { defaultAppState } from "../lib/engine";
import type { Habit } from "./types";
import { seedCollections } from "../test/seedCollections";

const OWNER = "owner-stale-list";
const T0 = canonicalTimestamp("2026-01-01T00:00:00.000Z");
const NOW = new Date("2026-02-01T09:00:00.000Z");
/** Another Surface's edits arrive after H1 was synced from this one. */
const OTHER_SURFACE_AT = canonicalTimestamp("2026-02-01T09:05:00.000Z");
const BUCKET = "2026-02-01";

function clone<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function habit(id: string, overrides: Partial<Habit> = {}): Habit {
    return {
        id,
        name: id,
        description: "",
        color: "#6366F1",
        frequency: "daily",
        position: 0,
        isArchived: false,
        createdAt: T0,
        updatedAt: T0,
        ...overrides,
    };
}

function emptySnapshot(): SyncSnapshot {
    return {
        energyEntries: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {},
        goals: {}, goalUpdatedAt: {}, goalTombstones: {},
        goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        tasks: {}, logs: {},
        habits: {}, habitCompletions: {},
        todos: {}, todoCompletions: {},
        settings: { value: { ...defaultAppState().settings }, updatedAt: T0 },
        timerState: {
            value: { active_task: null, current_cycle_pomodoros: 0, timer: null },
            updatedAt: T0,
            completed: false,
        },
        ...emptyPMRecords(),
        petActivityRecords: {}, petProfile: { value: null, updatedAt: null }, petScheduleItems: {},
        petNapRecords: {}, petWeightEntries: {}, petTrainingSkills: {}, petFixations: {},
        petNotableEvents: {},
    };
}

/**
 * A transport fake in the shape of the coordinator's `SyncRemote`: `pull`
 * returns the current server snapshot and `push` applies the habit parts of the
 * acknowledged plan, which is all this race touches.
 */
function makeRemote(initialServer: SyncSnapshot) {
    const server = clone(initialServer);
    const remote = {
        pull: vi.fn<SyncRemote["pull"]>(async () => clone(server)),
        installTimerGeneration: vi.fn<SyncRemote["installTimerGeneration"]>(async () => {}),
        completeTimer: vi.fn<SyncRemote["completeTimer"]>(async () => false),
        push: vi.fn<SyncRemote["push"]>(async (_expectedOwnerId, plan) => {
            for (const row of plan.habitUpserts) server.habits[row.value.id] = clone(row);
            for (const row of plan.habitTombstones) delete server.habits[row.id];
            for (const completion of plan.habitCompletionUpserts) {
                server.habitCompletions[completion.id] = clone(completion);
            }
            for (const tombstone of plan.habitCompletionTombstones) delete server.habitCompletions[tombstone.id];
            const outcome: PushOutcome = { rejectedOlder: [], failed: [] };
            return outcome;
        }),
        refreshSession: vi.fn<SyncRemote["refreshSession"]>(async () => {}),
        applyGoalCadenceEdit: vi.fn<SyncRemote["applyGoalCadenceEdit"]>(async () => ({ status: "stale" })),
        fetchAccountLastChangedAt: vi.fn<SyncRemote["fetchAccountLastChangedAt"]>(async () => null),
    };
    return { remote, server };
}

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((yes) => { resolve = yes; });
    return { promise, resolve };
}

/**
 * Holds the first habit batch after the screen computes it, so a pull can land
 * between the user's tick and the batch reaching the store.
 */
class GatedDataAccess extends StagedDataAccess {
    private pending: { promise: Promise<void>; release: () => void } | null = null;
    private consumed = false;
    private held = deferred();
    private released = deferred();

    holdNextBatch(): void {
        const inner = deferred();
        this.pending = { promise: inner.promise, release: () => inner.resolve() };
        this.consumed = false;
        this.held = deferred();
        this.released = deferred();
    }

    waitUntilHeld(): Promise<void> {
        return this.held.promise;
    }

    waitUntilReleased(): Promise<void> {
        return this.released.promise;
    }

    release(): void {
        this.pending?.release();
    }

    override async applyHabitChanges(changes: HabitChanges): Promise<void> {
        const gate = this.pending;
        if (gate && !this.consumed) {
            this.consumed = true;
            this.held.resolve();
            await gate.promise;
        }
        await super.applyHabitChanges(changes);
        this.released.resolve();
    }
}

function HabitProbe() {
    const { state, hydrated, checkCompletion } = useHabits();
    const firstId = Object.keys(state.habits)[0] ?? "";
    return <div>
        <div data-testid="hydrated">{hydrated ? "yes" : "no"}</div>
        <div data-testid="habit-count">{Object.keys(state.habits).length}</div>
        <div data-testid="completion-count">{Object.keys(state.completions).length}</div>
        <div data-testid="h1-name">{state.habits.h1?.name ?? ""}</div>
        <div data-testid="h2-name">{state.habits.h2?.name ?? ""}</div>
        <button disabled={!firstId} onClick={() => checkCompletion(firstId, BUCKET)}>tick</button>
    </div>;
}

function wrap(data: StagedDataAccess) {
    return <TauriCloseProvider>
        <DataProvider dataAccess={data}>
            <SyncProvider ownerId={OWNER}>
                <HabitProvider><HabitProbe /></HabitProvider>
            </SyncProvider>
        </DataProvider>
    </TauriCloseProvider>;
}

beforeEach(() => localStorage.clear());

describe("HabitContext stale list race (F-003 User Flow 1)", () => {
    it("keeps a pulled habit and rename when the screen's tick batch lands after the pull", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const { remote, server } = makeRemote(emptySnapshot());
        const coordinator = new SyncCoordinator(OWNER, store, remote, { now: () => NOW });
        const data = new GatedDataAccess(OWNER, store, coordinator, { now: () => NOW });

        // H1 exists on this Surface and has already been synced.
        await seedCollections(data, { habits: [habit("h1", { name: "H1" })] });
        await data.sync({ reason: "manual" });
        expect(server.habits.h1?.value.name).toBe("H1");
        expect(data.pendingCount()).toBe(0);

        render(wrap(data));
        await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("yes"));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("1"));
        // Let the provider's bootstrap sync settle before staging the race.
        await waitFor(() => expect(data.pendingCount()).toBe(0));
        expect(remote.push).toHaveBeenCalledTimes(1);

        // The user ticks H1; the batch is computed but held before it is applied.
        data.holdNextBatch();
        await act(async () => { screen.getByText("tick").click(); });
        await data.waitUntilHeld();

        // Another Surface's pull lands first: it adds H2 and renames H1.
        server.habits.h1 = {
            value: habit("h1", { name: "H1 renamed", updatedAt: OTHER_SURFACE_AT }),
            updatedAt: OTHER_SURFACE_AT,
        };
        server.habits.h2 = {
            value: habit("h2", { name: "H2", position: 1, createdAt: OTHER_SURFACE_AT, updatedAt: OTHER_SURFACE_AT }),
            updatedAt: OTHER_SURFACE_AT,
        };
        await act(async () => { await data.sync({ reason: "manual" }); });

        const merged = store.read(OWNER);
        expect(merged.habits.h2?.name).toBe("H2");
        expect(merged.habits.h1?.name).toBe("H1 renamed");
        expect(merged.habitTombstones.h2).toBeUndefined();

        // Release the held tick batch: it applies on top of the merged store.
        await act(async () => {
            data.release();
            await data.waitUntilReleased();
        });
        await waitFor(() => expect(Object.keys(store.read(OWNER).habitCompletions)).toHaveLength(1));

        const stored = store.read(OWNER);
        expect(stored.habits.h2?.name).toBe("H2");
        expect(stored.habitTombstones).toEqual({});
        expect(stored.habits.h1?.name).toBe("H1 renamed");
        expect(stored.habitUpdatedAt.h1).toBeUndefined();
        expect(Object.values(stored.habitCompletions)[0]).toMatchObject({ habitId: "h1", bucket: BUCKET });
        await waitFor(() => expect(screen.getByTestId("h2-name")).toHaveTextContent("H2"));

        // The next push carries the tick's completion and nothing for H1 or H2.
        const pushesBefore = remote.push.mock.calls.length;
        await act(async () => { await data.sync({ reason: "manual" }); });
        expect(remote.push.mock.calls.length).toBe(pushesBefore + 1);
        const plan: PushPlan = remote.push.mock.calls[pushesBefore][1];
        expect(plan.habitUpserts).toEqual([]);
        expect(plan.habitTombstones).toEqual([]);
        expect(plan.habitCompletionTombstones).toEqual([]);
        expect(plan.habitCompletionUpserts).toHaveLength(1);
        expect(plan.habitCompletionUpserts[0]).toMatchObject({ habitId: "h1", bucket: BUCKET });
        expect(data.pendingCount()).toBe(0);
    });
});
