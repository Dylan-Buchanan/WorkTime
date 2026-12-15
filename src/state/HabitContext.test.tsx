import { emptyPMRecords } from "../lib/data/staging/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { HabitProvider, useHabits } from "./HabitContext";
import { DataProvider } from "./DataContext";
import { SyncProvider } from "./SyncContext";
import { TauriCloseProvider } from "./TauriCloseContext";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import { StagedDataAccess } from "../lib/data/StagedDataAccess";
import { LocalStagingStore } from "../lib/data/staging/LocalStagingStore";
import type { StagedOwnerRecord, SyncSnapshot } from "../lib/data/staging/types";
import { pendingRecordKeys } from "../lib/data/sync/merge";
import type { Habit, HabitCompletion } from "./types";
import type { DataAccess, SyncExecutor, SyncOptions, SyncResult } from "../lib/data/DataAccess";
import { makeAppState } from "../test/mockTauri";
import { seedCollections } from "../test/seedCollections";

const OWNER = "owner-1";
const BUCKET = "2026-08-04";
const T0 = "2026-01-01T00:00:00.000000Z";
const NOW = "2026-02-01T00:00:00.000000Z";

function habit(id: string, overrides: Partial<Habit> = {}): Habit {
    return {
        id,
        name: id,
        description: "",
        color: "#fff",
        frequency: "daily",
        position: 0,
        isArchived: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        ...overrides,
    };
}

function completion(id: string, habitId: string, bucket = BUCKET): HabitCompletion {
    return {
        id,
        habitId,
        bucket,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
    };
}

function HabitProbe() {
    const {
        state,
        createHabit,
        updateHabit,
        archiveHabit,
        deleteHabit,
        checkCompletion,
        uncheckCompletion,
        reorderHabits,
        setPeriod,
        setSelectedHabit,
        setHabitExpanded,
    } = useHabits();
    const firstId = Object.keys(state.habits)[0] ?? "";
    return <div>
        <div data-testid="habit-count">{Object.keys(state.habits).length}</div>
        <div data-testid="completion-count">{Object.keys(state.completions).length}</div>
        <div data-testid="first-name">{firstId ? state.habits[firstId].name : ""}</div>
        <div data-testid="period">{state.ui.period}</div>
        <div data-testid="selected">{state.ui.selected ?? ""}</div>
        <div data-testid="expanded">{firstId && state.ui.expanded[firstId] ? "yes" : "no"}</div>
        <button onClick={() => createHabit({ name: "New habit", color: "#000", frequency: "daily" })}>create</button>
        <button onClick={() => firstId && updateHabit(firstId, { name: "Updated" })}>update</button>
        <button onClick={() => firstId && archiveHabit(firstId)}>archive</button>
        <button onClick={() => firstId && deleteHabit(firstId)}>delete</button>
        <button onClick={() => firstId && checkCompletion(firstId, BUCKET)}>check</button>
        <button onClick={() => firstId && uncheckCompletion(firstId, BUCKET)}>uncheck</button>
        <button onClick={() => reorderHabits(Object.keys(state.habits).reverse())}>reorder</button>
        <button onClick={() => firstId && setSelectedHabit(firstId)}>select</button>
        <button onClick={() => setPeriod("year")}>year</button>
        <button onClick={() => firstId && setHabitExpanded(firstId, true)}>expand</button>
    </div>;
}

function wrap(data: DataAccess, children: React.ReactNode) {
    return <TauriCloseProvider>
        <DataProvider dataAccess={data}>
            <SyncProvider ownerId={OWNER}>
                <HabitProvider>{children}</HabitProvider>
            </SyncProvider>
        </DataProvider>
    </TauriCloseProvider>;
}

/**
 * An initialized staging record whose Last-synced copy equals its stored
 * values, so the only pending records are the ones a test changes.
 */
function syncSnapshot(record: StagedOwnerRecord, stamp: string): SyncSnapshot {
    return {
        energyEntries: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {},
        goals: {}, goalUpdatedAt: {}, goalTombstones: {},
        goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        tasks: {},
        logs: {},
        habits: Object.fromEntries(
            Object.entries(record.habits).map(([id, value]) => [id, { value, updatedAt: stamp }]),
        ),
        habitCompletions: { ...record.habitCompletions },
        todos: {},
        todoCompletions: {},
        settings: { value: { ...record.state.settings }, updatedAt: stamp },
        timerState: {
            value: {
                active_task: record.state.active_task,
                current_cycle_pomodoros: record.state.current_cycle_pomodoros,
                timer: record.state.timer,
            },
            updatedAt: stamp,
            completed: false,
        },
        ...emptyPMRecords(), pmMeta: record.pmMeta,
        petActivityRecords: {},
        petProfile: { value: null, updatedAt: null },
        petScheduleItems: {},
        petNapRecords: {},
        petWeightEntries: {},
        petTrainingSkills: {},
        petFixations: {},
        petNotableEvents: {},
    };
}

async function seedStagedHabits(
    store: LocalStagingStore,
    habits: Habit[],
    completions: HabitCompletion[] = [],
): Promise<void> {
    await store.update(OWNER, (current) => {
        const seeded: StagedOwnerRecord = {
            ...current,
            initialized: true,
            habits: Object.fromEntries(habits.map((row) => [row.id, { ...row }])),
            habitCompletions: Object.fromEntries(completions.map((row) => [row.id, { ...row }])),
            habitUpdatedAt: Object.fromEntries(habits.map((row) => [row.id, T0])),
            habitTombstones: {},
            habitCompletionTombstones: {},
        };
        return { ...seeded, lastSynced: syncSnapshot(seeded, T0) };
    });
}

/** A StagedDataAccess over a real LocalStagingStore with a fixed write clock. */
function stagedData(): { store: LocalStagingStore; data: StagedDataAccess } {
    const store = new LocalStagingStore(window.localStorage);
    const executor: SyncExecutor = {
        sync: vi.fn(async (): Promise<SyncResult> => ({
            state: makeAppState(),
            pmState: null,
            pendingCount: 0,
            initialized: true,
            unsynced: [],
            completionPending: false,
        })),
    };
    return { store, data: new StagedDataAccess(OWNER, store, executor, { now: () => new Date(NOW) }) };
}

/** A second store over the same storage: another Surface's write, no notify. */
function otherSurface(): LocalStagingStore {
    return new LocalStagingStore(window.localStorage);
}

async function mergeIntoStore(
    store: LocalStagingStore,
    habits: Habit[],
    completions: HabitCompletion[] = [],
): Promise<void> {
    await store.update(OWNER, (current) => ({
        ...current,
        habits: { ...current.habits, ...Object.fromEntries(habits.map((row) => [row.id, { ...row }])) },
        habitCompletions: { ...current.habitCompletions, ...Object.fromEntries(completions.map((row) => [row.id, { ...row }])) },
        habitUpdatedAt: { ...current.habitUpdatedAt, ...Object.fromEntries(habits.map((row) => [row.id, T0])) },
    }));
}

class UninitializedDataAccess extends InMemoryDataAccess {
    private bootstrapped = false;

    override isInitialized(): boolean {
        return this.bootstrapped;
    }

    override async sync(options: SyncOptions): Promise<SyncResult> {
        this.bootstrapped = true;
        return super.sync(options);
    }
}

class DelayedReloadDataAccess extends InMemoryDataAccess {
    loadCalls = 0;
    releaseReload!: () => void;
    private readonly reloadGate = new Promise<void>((resolve) => {
        this.releaseReload = resolve;
    });

    override async loadHabits() {
        const call = ++this.loadCalls;
        const snapshot = await super.loadHabits();
        if (call === 2) await this.reloadGate;
        return snapshot;
    }
}

/** A failed batch's recovery read returns null or rejects, depending on the run. */
class BrokenRecoveryDataAccess extends InMemoryDataAccess {
    recovery: "null" | "reject" | null = null;

    override async loadHabits(): Promise<{ habits: Habit[]; completions: HabitCompletion[] }> {
        if (this.recovery === "null") return null as unknown as { habits: Habit[]; completions: HabitCompletion[] };
        if (this.recovery === "reject") throw new Error("offline");
        return super.loadHabits();
    }

    /** Another Surface's write straight into the store; notifies but never syncs. */
    mergeHabit(row: Habit): void {
        this.store.habits = [...this.store.habits.filter((candidate) => candidate.id !== row.id), row];
        this.notify("external");
    }
}

/** Holds bootstrap initialization open so a test can edit before the first sync. */
class GatedInitDataAccess extends InMemoryDataAccess {
    bootstrapped = false;
    release!: () => void;
    readonly released = new Promise<void>((resolve) => { this.release = resolve; });

    override isInitialized(): boolean { return this.bootstrapped; }

    override async sync(options: SyncOptions): Promise<SyncResult> {
        await this.released;
        this.bootstrapped = true;
        return super.sync(options);
    }

    /** Another Surface's write straight into the store; notifies but never syncs. */
    mergeHabit(row: Habit): void {
        this.store.habits = [...this.store.habits.filter((candidate) => candidate.id !== row.id), row];
        this.notify("external");
    }
}

/** Holds the next staged read open so a local edit can overtake its snapshot. */
class HeldReadDataAccess extends InMemoryDataAccess {
    private held: { wait: Promise<void>; began: Promise<void>; start: () => void; release: () => void } | null = null;

    holdNextLoad(): { began: Promise<void>; release: () => void } {
        let release!: () => void;
        let start!: () => void;
        const held = {
            wait: new Promise<void>((resolve) => { release = resolve; }),
            began: new Promise<void>((resolve) => { start = resolve; }),
            start: () => start(),
            release: () => release(),
        };
        this.held = held;
        return { began: held.began, release: held.release };
    }

    override async loadHabits(): Promise<{ habits: Habit[]; completions: HabitCompletion[] }> {
        const held = this.held;
        if (!held) return super.loadHabits();
        this.held = null;
        const snapshot = await super.loadHabits();
        held.start();
        await held.wait;
        return snapshot;
    }

    /** Another Surface's write straight into the store; notifies but never syncs. */
    mergeHabit(row: Habit): void {
        this.store.habits = [...this.store.habits.filter((candidate) => candidate.id !== row.id), row];
        this.notify("external");
    }
}


beforeEach(() => localStorage.clear());

function RollbackProbe({ capture }: { capture: (state: ReturnType<typeof useHabits>["state"]) => void }) {
    const { state, hydrated, createHabit, deleteHabit } = useHabits();
    capture(state);
    return <>
        <button disabled={!hydrated} onClick={() => {
            const created = createHabit({ name: "Rolled back", color: "#000", frequency: "daily" });
            deleteHabit(created.id);
        }}>create and delete</button>
        <button disabled={!hydrated} onClick={() => deleteHabit("unknown")}>delete unknown</button>
    </>;
}

describe("HabitContext", () => {
    it("creates and deletes in the same handler without saving the transient habit", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const saveSpy = vi.spyOn(data, "applyHabitChanges");
        const capture = vi.fn();
        render(wrap(data, <RollbackProbe capture={capture} />));
        await waitFor(() => expect(screen.getByText("create and delete")).toBeEnabled());
        await act(async () => screen.getByText("create and delete").click());
        expect(capture.mock.lastCall![0].habits).toEqual({});
        expect((await data.loadHabits()).habits).toEqual([]);
        expect(saveSpy).not.toHaveBeenCalled();
    });

    it("deleting an unknown habit preserves the state object and does not save", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedCollections(data, { habits: [habit("h1")], habitCompletions: [completion("c1", "h1")] });
        const [seededHabit] = (await data.loadHabits()).habits;
        const saveSpy = vi.spyOn(data, "applyHabitChanges");
        const capture = vi.fn();
        render(wrap(data, <RollbackProbe capture={capture} />));
        await waitFor(() => expect(screen.getByText("delete unknown")).toBeEnabled());
        const before = capture.mock.lastCall![0];
        await act(async () => screen.getByText("delete unknown").click());
        expect(capture.mock.lastCall![0]).toBe(before);
        expect(saveSpy).not.toHaveBeenCalled();
        expect((await data.loadHabits()).habits).toEqual([seededHabit]);
    });

    it("hydrates staged habits and restores only device-local UI", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedCollections(data, { habits: [habit("h1", { name: "Morning" })], habitCompletions: [completion("c1", "h1")] });
        localStorage.setItem("habit_state_v1", JSON.stringify({ ui: { period: "year", selected: "h1", expanded: { h1: true } } }));

        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("first-name")).toHaveTextContent("Morning"));
        expect(screen.getByTestId("habit-count")).toHaveTextContent("1");
        expect(screen.getByTestId("completion-count")).toHaveTextContent("1");
        expect(screen.getByTestId("period")).toHaveTextContent("year");
        expect(screen.getByTestId("selected")).toHaveTextContent("h1");
        expect(screen.getByTestId("expanded")).toHaveTextContent("yes");
        expect(JSON.parse(localStorage.getItem("habit_state_v1")!).ui.period).toBe("year");
    });

    it("stages domain actions immediately and never triggers sync", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const saveSpy = vi.spyOn(data, "applyHabitChanges");
        const loadSpy = vi.spyOn(data, "loadHabits");
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(loadSpy).toHaveBeenCalledTimes(2));
        const syncBefore = data.syncCalls.length;
        saveSpy.mockClear();

        await act(async () => screen.getByText("create").click());
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("1"));
        expect(saveSpy).toHaveBeenCalled();
        expect(data.syncCalls.length).toBe(syncBefore);
        expect(data.syncCalls.filter((call) => call.reason === "bridge")).toHaveLength(0);

        await act(async () => screen.getByText("check").click());
        await waitFor(() => expect(screen.getByTestId("completion-count")).toHaveTextContent("1"));
        await act(async () => screen.getByText("uncheck").click());
        await waitFor(() => expect(screen.getByTestId("completion-count")).toHaveTextContent("0"));
    });

    it("supports habit mutation, reorder, cascade delete, and local UI actions", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedCollections(data, { habits: [habit("h1"), habit("h2", { position: 1 })], habitCompletions: [completion("c1", "h1")] });
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("2"));

        await act(async () => screen.getByText("update").click());
        await waitFor(() => expect(screen.getByTestId("first-name")).toHaveTextContent("Updated"));
        await act(async () => screen.getByText("archive").click());
        await act(async () => screen.getByText("select").click());
        await act(async () => screen.getByText("year").click());
        await act(async () => screen.getByText("expand").click());
        expect(screen.getByTestId("period")).toHaveTextContent("year");
        expect(screen.getByTestId("selected")).toHaveTextContent("h1");
        expect(screen.getByTestId("expanded")).toHaveTextContent("yes");

        await act(async () => screen.getByText("reorder").click());
        await act(async () => screen.getByText("delete").click());
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("1"));
        expect(screen.getByTestId("completion-count")).toHaveTextContent("0");
        expect((await data.loadHabits()).habits[0].id).toBe("h2");
    });

    it("does not seed defaults before bootstrap initialization", async () => {
        const data = new UninitializedDataAccess(makeAppState());
        const saveSpy = vi.spyOn(data, "applyHabitChanges");
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("0"));
        expect(saveSpy).not.toHaveBeenCalled();
        expect((await data.loadHabits()).habits).toEqual([]);
    });

    it("keeps a local habit edit when a stale staged reload finishes", async () => {
        const data = new DelayedReloadDataAccess(makeAppState());
        await seedCollections(data, { habits: [habit("h1", { name: "Original" })] });
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("1"));
        await waitFor(() => expect(data.loadCalls).toBe(2));

        await act(async () => screen.getByText("update").click());
        expect(screen.getByTestId("first-name")).toHaveTextContent("Updated");

        await act(async () => {
            data.releaseReload();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(screen.getByTestId("first-name")).toHaveTextContent("Updated");
        expect((await data.loadHabits()).habits[0].name).toBe("Updated");
    });

    it("reloads staged revisions without restaging the reloaded slice", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedCollections(data, { habits: [habit("h1")] });
        const saveSpy = vi.spyOn(data, "applyHabitChanges");
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("1"));
        saveSpy.mockClear();

        await seedCollections(data, { habits: [habit("h1"), habit("h2", { position: 1 })] });
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("2"));
        saveSpy.mockClear();
        await act(async () => screen.getByText("year").click());
        expect(JSON.parse(localStorage.getItem("habit_state_v1")!).ui.period).toBe("year");
        expect(saveSpy).not.toHaveBeenCalled();
    });
});

describe("HabitContext batch saves", () => {
    it("keeps a record merged into the store after the screen loaded", async () => {
        const { store, data } = stagedData();
        await seedStagedHabits(store, [habit("h1", { name: "One" }), habit("h2", { name: "Two", position: 1 })]);
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("2"));

        // Another Surface adds h3 without this screen seeing a revision bump.
        await mergeIntoStore(otherSurface(), [habit("h3", { name: "Three", position: 2 })]);

        await act(async () => screen.getByText("update").click());
        await waitFor(() => expect(store.read(OWNER).habits.h1?.name).toBe("Updated"));

        const stored = store.read(OWNER);
        expect(stored.habits.h3?.name).toBe("Three");
        expect(stored.habits.h2?.name).toBe("Two");
        expect(stored.habits.h1?.name).toBe("Updated");
        // Only the record this screen edited gets a new Edit time.
        expect(stored.habitUpdatedAt.h1).toBe(NOW);
        expect(stored.habitUpdatedAt.h2).toBe(T0);
        expect(stored.habitUpdatedAt.h3).toBe(T0);
    });

    it("patches only the edited field over a newer stored value of another field", async () => {
        const { store, data } = stagedData();
        await seedStagedHabits(store, [habit("h1", { name: "One", description: "Screen copy" })]);
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("1"));

        // Another Surface changed the description after this screen loaded.
        await mergeIntoStore(otherSurface(), [habit("h1", { name: "One", description: "From another surface" })]);

        await act(async () => screen.getByText("update").click());
        await waitFor(() => expect(store.read(OWNER).habits.h1?.name).toBe("Updated"));

        const stored = store.read(OWNER);
        expect(stored.habits.h1?.name).toBe("Updated");
        expect(stored.habits.h1?.description).toBe("From another surface");
        expect(stored.habitUpdatedAt.h1).toBe(NOW);
    });

    it("reloads after a failed save and never resends the edit", async () => {
        const { store, data } = stagedData();
        await seedStagedHabits(store, [habit("h1", { name: "Original" })]);
        const applySpy = vi.spyOn(data, "applyHabitChanges").mockRejectedValueOnce(new Error("offline"));
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("1"));

        await act(async () => screen.getByText("update").click());
        await waitFor(() => expect(screen.getByTestId("first-name")).toHaveTextContent("Original"));
        expect(applySpy).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith("[Habit] failed to persist habits", expect.any(Error));
        expect(store.read(OWNER).habits.h1?.name).toBe("Original");

        // A later revision bump (here: another Surface's merge) must not resend it.
        await mergeIntoStore(store, [habit("h2", { name: "Two", position: 1 })]);
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("2"));
        expect(applySpy).toHaveBeenCalledTimes(1);
        expect(store.read(OWNER).habits.h1?.name).toBe("Original");
        warn.mockRestore();
    });

    it("reorder stamps only the habits whose position changed", async () => {
        const { store, data } = stagedData();
        await seedStagedHabits(store, [
            habit("h1", { position: 0 }),
            habit("h2", { position: 1 }),
            habit("h3", { position: 2 }),
        ]);
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("3"));

        // The probe reverses the list: h3 moves to 0, h1 to 2, h2 stays at 1.
        await act(async () => screen.getByText("reorder").click());
        await waitFor(() => expect(store.read(OWNER).habits.h3?.position).toBe(0));

        const stored = store.read(OWNER);
        expect(Object.fromEntries(Object.entries(stored.habits).map(([id, row]) => [id, row.position])))
            .toEqual({ h1: 2, h2: 1, h3: 0 });
        expect(stored.habitUpdatedAt).toEqual({ h1: NOW, h2: T0, h3: NOW });
        expect([...pendingRecordKeys(stored)].sort()).toEqual(["habit:h1", "habit:h3"]);
    });

    it("stages exactly the edited habit as a pending record", async () => {
        const { store, data } = stagedData();
        await seedStagedHabits(store, [habit("h1", { name: "One" }), habit("h2", { name: "Two", position: 1 })]);
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("2"));

        await act(async () => screen.getByText("update").click());
        await waitFor(() => expect(store.read(OWNER).habits.h1?.name).toBe("Updated"));

        expect([...pendingRecordKeys(store.read(OWNER))]).toEqual(["habit:h1"]);
    });

    it("deletes a habit and its completions in one batch", async () => {
        const { store, data } = stagedData();
        await seedStagedHabits(
            store,
            [habit("h1"), habit("h2", { position: 1 })],
            [completion("c1", "h1")],
        );
        const applySpy = vi.spyOn(data, "applyHabitChanges");
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("completion-count")).toHaveTextContent("1"));
        applySpy.mockClear();

        await act(async () => screen.getByText("delete").click());
        await waitFor(() => expect(store.read(OWNER).habits.h1).toBeUndefined());

        expect(applySpy).toHaveBeenCalledTimes(1);
        const [changes] = applySpy.mock.calls[0];
        expect(changes.habits?.delete).toEqual(["h1"]);
        expect(changes.completions?.delete).toEqual(["c1"]);
        expect(store.read(OWNER).habitCompletions.c1).toBeUndefined();
    });

    it.each(["null", "reject"] as const)("drops a failed edit when the recovery read returns %s", async recovery => {
        const data = new BrokenRecoveryDataAccess(makeAppState());
        await seedCollections(data, { habits: [habit("h1", { name: "Original" })] });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const apply = vi.spyOn(data, "applyHabitChanges").mockRejectedValueOnce(new Error("offline"));
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("1"));

        data.recovery = recovery;
        await act(async () => screen.getByText("update").click());
        // The failed edit is rolled back even though the recovery read fails.
        await waitFor(() => expect(screen.getByTestId("first-name")).toHaveTextContent("Original"));
        expect(apply).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith("[Habit] failed to persist habits", expect.any(Error));

        // A revision bump after the failed read must not resend it.
        await act(async () => { data.mergeHabit(habit("h2", { name: "Synced", position: 1 })); });
        await act(async () => { await Promise.resolve(); });
        expect(apply).toHaveBeenCalledTimes(1);

        // A later unrelated edit carries only itself.
        await act(async () => screen.getByText("check").click());
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
        expect(apply.mock.calls[1][0].habits?.patch ?? []).toEqual([]);
        data.recovery = null;
        expect((await data.loadHabits()).habits.find((row) => row.id === "h1")?.name).toBe("Original");
        warn.mockRestore();
    });

    it("flushes an edit made before bootstrap initialization instead of reloading it away", async () => {
        const data = new GatedInitDataAccess(makeAppState());
        await seedCollections(data, { habits: [habit("h1", { name: "Original" })] });
        const apply = vi.spyOn(data, "applyHabitChanges");
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("1"));
        expect(data.bootstrapped).toBe(false);

        await act(async () => screen.getByText("update").click());
        expect(screen.getByTestId("first-name")).toHaveTextContent("Updated");
        expect(apply).not.toHaveBeenCalled();

        // Another Surface's store write bumps the revision before initialization.
        await act(async () => { data.mergeHabit(habit("h2", { name: "Synced", position: 1 })); });
        expect(screen.getByTestId("first-name")).toHaveTextContent("Updated");
        expect(apply).not.toHaveBeenCalled();

        await act(async () => { data.release(); await data.released; });
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("2"));
        expect(screen.getByTestId("first-name")).toHaveTextContent("Updated");
        expect((await data.loadHabits()).habits.map((row) => [row.id, row.name]))
            .toEqual([["h1", "Updated"], ["h2", "Synced"]]);
    });

    it("re-queues a reload a local edit overtook so the merged data is shown", async () => {
        const data = new HeldReadDataAccess(makeAppState());
        await seedCollections(data, { habits: [habit("h1", { name: "Original" })] });
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("1"));

        const hold = data.holdNextLoad();
        // The revision bump starts a read whose snapshot predates both changes.
        await act(async () => { data.mergeHabit(habit("h2", { name: "Synced", position: 1 })); });
        await act(async () => { await hold.began; });
        // The user's edit lands while that read is open.
        await act(async () => screen.getByText("update").click());
        await waitFor(async () => expect((await data.loadHabits()).habits.find((row) => row.id === "h1")?.name).toBe("Updated"));

        await act(async () => { hold.release(); });
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("2"));
        expect(screen.getByTestId("first-name")).toHaveTextContent("Updated");
    });

    it("does not let a stale reload overwrite a batch that starts while it reads", async () => {
        const data = new HeldReadDataAccess(makeAppState());
        await seedCollections(data, { habits: [habit("h1", { name: "Original" })] });
        render(wrap(data, <HabitProbe />));
        await waitFor(() => expect(screen.getByTestId("habit-count")).toHaveTextContent("1"));

        const hold = data.holdNextLoad();
        // Another Surface's write starts a reload whose snapshot predates the edit.
        await act(async () => { data.mergeHabit(habit("h2", { name: "Synced", position: 1 })); });
        await act(async () => { await hold.began; });

        let releaseBatch!: () => void;
        const batchGate = new Promise<void>((resolve) => { releaseBatch = resolve; });
        const originalApply = data.applyHabitChanges.bind(data);
        const apply = vi.spyOn(data, "applyHabitChanges").mockImplementationOnce(async (changes) => {
            await batchGate;
            return originalApply(changes);
        });

        // The edit starts a batch that stays in flight while the held read ends.
        await act(async () => screen.getByText("update").click());
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

        await act(async () => {
            hold.release();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        // The read must not replace the edit the in-flight batch owns.
        expect(screen.getByTestId("first-name")).toHaveTextContent("Updated");

        await act(async () => { releaseBatch(); });
        await waitFor(async () => expect((await data.loadHabits()).habits.find((row) => row.id === "h1")?.name).toBe("Updated"));
        expect(screen.getByTestId("first-name")).toHaveTextContent("Updated");
        expect(screen.getByTestId("habit-count")).toHaveTextContent("2");
    });
});
