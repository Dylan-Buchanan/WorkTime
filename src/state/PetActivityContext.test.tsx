import { emptyPMRecords } from "../lib/data/staging/types";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import type { DataAccess, SyncExecutor, SyncOptions, SyncResult } from "../lib/data/DataAccess";
import { StagedDataAccess } from "../lib/data/StagedDataAccess";
import { LocalStagingStore } from "../lib/data/staging/LocalStagingStore";
import type { StagedOwnerRecord, SyncSnapshot } from "../lib/data/staging/types";
import { canonicalTimestamp, canonicalizeTimestampFields, VALUE_TIMESTAMP_FIELDS } from "../lib/data/sync/timestamps";
import { pendingRecordKeys } from "../lib/data/sync/merge";
import { DataProvider } from "./DataContext";
import { SyncProvider } from "./SyncContext";
import { TauriCloseProvider } from "./TauriCloseContext";
import { ToastProvider } from "./ToastContext";
import { PetActivityProvider, usePetActivity } from "./PetActivityContext";
import { makeAppState } from "../test/mockTauri";
import type { PetActivityRecord, PetActivityType } from "./types";
import { seedCollections } from "../test/seedCollections";

const OWNER = "owner-1";
/** Baseline Edit time the staging record last synced at. */
const T0 = "2026-01-01T00:00:00.000Z";
/** Staged writes are pinned so stored Edit times are deterministic. */
const STAGED_NOW = "2026-09-17T19:05:00.000Z";
/** Pinned reference time: 2026-09-17 15:00 local. The clock never advances. */
const NOW = new Date(2026, 8, 17, 15, 0, 0, 0);
/** A record stamped the day before the pinned "today". */
const YESTERDAY = new Date(2026, 8, 16, 15, 0, 0, 0);

function at(hour: number, minute = 0): Date {
    return new Date(2026, 8, 17, hour, minute, 0, 0);
}

interface Deferred<T> {
    promise: Promise<T>;
    resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => { resolve = res; });
    return { promise, resolve };
}

/** Holds bootstrap initialization open so a test can log before the first sync. */
class GatedInitActivityData extends InMemoryDataAccess {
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
    mergeRecord(row: PetActivityRecord): void {
        this.store.petActivityRecords = [...this.store.petActivityRecords.filter((item) => item.id !== row.id), row];
        this.notify("external");
    }
}

/** Makes the read after a failed batch reject, like an offline reload. */
class BrokenActivityRecoveryData extends InMemoryDataAccess {
    failNextActivityLoad = false;

    override async loadPetActivityRecords(): Promise<PetActivityRecord[]> {
        if (this.failNextActivityLoad) {
            this.failNextActivityLoad = false;
            throw new Error("offline");
        }
        return super.loadPetActivityRecords();
    }
}

function record(id: string, activityType: PetActivityType, timestamp: Date, durationMinutes?: number): PetActivityRecord {
    return {
        id,
        activityType,
        timestamp: timestamp.toISOString(),
        createdAt: timestamp.toISOString(),
        ...(durationMinutes === undefined ? {} : { durationMinutes }),
    };
}

function Probe() {
    const {
        state,
        hydrated,
        logActivity,
        undoActivity,
        setActivitySkillIds,
        correctActivityTimestamp,
        canCorrectActivity,
        todayCounts,
    } = usePetActivity();
    const records = Object.values(state.records);
    const first = records[0];
    const [error, setError] = useState("");
    const lastLogged = useRef("");
    return <div>
        <span data-testid="count">{records.length}</span>
        <span data-testid="hydrated">{String(hydrated)}</span>
        <span data-testid="today-potty">{todayCounts().potty}</span>
        <span data-testid="can-correct">{first ? String(canCorrectActivity(first.id)) : ""}</span>
        <span data-testid="error">{error}</span>
        <span data-testid="skill-ids">{JSON.stringify(first?.skillIds)}</span>
        <button onClick={() => logActivity({ activityType: "potty", timestamp: new Date() })}>log-potty</button>
        <button onClick={() => { lastLogged.current = logActivity({ activityType: "training", timestamp: new Date(), durationMinutes: 10 }).id; }}>log-training</button>
        <button onClick={() => logActivity({ activityType: "training", timestamp: new Date(), skillIds: ["sit", "stay", "sit"] })}>log-tagged-training</button>
        <button onClick={() => first && setActivitySkillIds(first.id, ["down", "down"])}>set-tags</button>
        <button onClick={() => first && setActivitySkillIds(first.id, [])}>clear-tags</button>
        <button onClick={() => {
            try {
                setActivitySkillIds(lastLogged.current, ["down"]);
            } catch (caught) {
                setError(caught instanceof Error ? caught.message : String(caught));
            }
        }}>edit-last</button>
        <button onClick={() => first && undoActivity(first.id)}>undo</button>
        <button onClick={() => {
            try {
                if (first) correctActivityTimestamp(first.id, new Date());
            } catch (caught) {
                setError(caught instanceof Error ? caught.message : String(caught));
            }
        }}>correct</button>
    </div>;
}

function wrap(data: DataAccess) {
    return <TauriCloseProvider>
        <DataProvider dataAccess={data}>
            <SyncProvider ownerId={OWNER}>
                <ToastProvider>
                    <PetActivityProvider><Probe /></PetActivityProvider>
                </ToastProvider>
            </SyncProvider>
        </DataProvider>
    </TauriCloseProvider>;
}

/** Renders the provider tree and waits until staged records have hydrated. */
async function renderHydrated(data: DataAccess): Promise<void> {
    render(wrap(data));
    await waitFor(() => expect(screen.getByTestId("hydrated")).toHaveTextContent("true"));
}

/** A staged data layer whose writes all share one deterministic Edit time. */
function stagedData(store: LocalStagingStore): StagedDataAccess {
    const executor: SyncExecutor = {
        sync: async () => ({ state: makeAppState(), pmState: null, pendingCount: 0, initialized: true, unsynced: [], completionPending: false }),
    };
    return new StagedDataAccess(OWNER, store, executor, { now: () => new Date(STAGED_NOW) });
}

/**
 * The Last-synced snapshot matching the record's current staged rows, so
 * `pendingRecordKeys` reports only the records a save actually changed.
 */
function baselineFor(record: StagedOwnerRecord): SyncSnapshot {
    const versioned = <T,>(rows: Record<string, T>) =>
        Object.fromEntries(Object.entries(rows).map(([id, value]) => [id, { value, updatedAt: T0 }]));
    return {
        energyEntries: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {},
        goals: {}, goalUpdatedAt: {}, goalTombstones: {},
        goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        tasks: {}, logs: {}, habits: {}, habitCompletions: {}, todos: {}, todoCompletions: {},
        settings: { value: record.state.settings, updatedAt: T0 },
        timerState: {
            value: {
                active_task: record.state.active_task,
                current_cycle_pomodoros: record.state.current_cycle_pomodoros,
                timer: record.state.timer,
            },
            updatedAt: T0,
            completed: false,
        },
        ...emptyPMRecords(),
        petActivityRecords: versioned(record.petActivityRecords),
        petProfile: { value: record.petProfile, updatedAt: record.petProfile ? T0 : null },
        petScheduleItems: versioned(record.petScheduleItems),
        petNapRecords: versioned(record.petNapRecords),
        petWeightEntries: versioned(record.petWeightEntries),
        petTrainingSkills: versioned(record.petTrainingSkills),
        petFixations: versioned(record.petFixations),
        petNotableEvents: versioned(record.petNotableEvents),
    };
}

/** Gives the staged record a synced baseline so pending keys mean something. */
async function markSynced(store: LocalStagingStore): Promise<void> {
    await store.update(OWNER, (current) => ({ ...current, initialized: true, lastSynced: baselineFor(current) }));
}

beforeEach(() => {
    localStorage.clear();
    // Freeze wall-clock time only: `waitFor`, the toast window, and Vitest
    // timeouts keep running on real timers, while every `new Date()` in the
    // provider and probe is pinned to NOW. This removes midnight rollover and
    // slow-run clock drift from the day-based assertions.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
});

afterEach(() => {
    vi.useRealTimers();
});

describe("PetActivityContext", () => {
    it("hydrates staged activity records", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedCollections(data, { petActivity: [record("a1", "potty", at(9))] });

        await renderHydrated(data);
        await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("1"));
    });

    it("hydrates unknown skill ids without pruning them", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedCollections(data, { petActivity: [{ ...record("a1", "training", at(9)), skillIds: ["missing-skill"] }] });

        await renderHydrated(data);
        await waitFor(() => expect(screen.getByTestId("skill-ids")).toHaveTextContent('["missing-skill"]'));
        expect((await data.loadPetActivityRecords())[0].skillIds).toEqual(["missing-skill"]);
    });

    it("logs through the single write path, stages locally, and offers undo", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const save = vi.spyOn(data, "applyPetActivityChanges");
        await renderHydrated(data);
        save.mockClear();
        const syncCount = data.syncCalls.length;

        fireEvent.click(screen.getByText("log-potty"));
        await waitFor(async () => {
            expect(screen.getByTestId("count")).toHaveTextContent("1");
            expect(await data.loadPetActivityRecords()).toHaveLength(1);
        });
        // Exactly one staged write so far, and logging never syncs directly.
        expect(save).toHaveBeenCalledTimes(1);
        expect(data.syncCalls).toHaveLength(syncCount);
        expect(screen.getByTestId("today-potty")).toHaveTextContent("1");
        expect(screen.getByTestId("toast-message")).toHaveTextContent("Logged potty");

        fireEvent.click(within(screen.getByTestId("toast")).getByRole("button", { name: "Undo" }));
        await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("0"));
        await waitFor(async () => expect(await data.loadPetActivityRecords()).toEqual([]));
        // The log write and the undo write; nothing else was restaged.
        expect(save).toHaveBeenCalledTimes(2);
    });

    it("carries an optional duration for training but never for potty", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await renderHydrated(data);

        fireEvent.click(screen.getByText("log-training"));
        await waitFor(async () => {
            const records = await data.loadPetActivityRecords();
            expect(records).toHaveLength(1);
            expect(records[0]).toMatchObject({ activityType: "training", durationMinutes: 10 });
        });

        fireEvent.click(screen.getByText("log-potty"));
        await waitFor(async () => {
            const records = await data.loadPetActivityRecords();
            expect(records).toHaveLength(2);
            expect(records[1]).toMatchObject({ activityType: "potty" });
            expect(records[1].durationMinutes).toBeUndefined();
        });
    });

    it("persists tags on create and on tag-only replacement or clearing", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const save = vi.spyOn(data, "applyPetActivityChanges");
        await renderHydrated(data);
        save.mockClear();

        fireEvent.click(screen.getByText("log-tagged-training"));
        await waitFor(async () => expect((await data.loadPetActivityRecords())[0].skillIds).toEqual(["sit", "stay"]));
        expect(save).toHaveBeenCalledTimes(1);

        fireEvent.click(screen.getByText("set-tags"));
        await waitFor(async () => expect((await data.loadPetActivityRecords())[0].skillIds).toEqual(["down"]));
        expect(save).toHaveBeenCalledTimes(2);

        fireEvent.click(screen.getByText("clear-tags"));
        await waitFor(async () => expect((await data.loadPetActivityRecords())[0]).not.toHaveProperty("skillIds"));
        expect(save).toHaveBeenCalledTimes(3);
    });

    it("corrects today's timestamp in place", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await renderHydrated(data);

        fireEvent.click(screen.getByText("log-potty"));
        await waitFor(async () => expect(await data.loadPetActivityRecords()).toHaveLength(1));
        expect(screen.getByTestId("can-correct")).toHaveTextContent("true");
        const before = (await data.loadPetActivityRecords())[0];

        // Move the pinned clock forward, then correct: the rewrite is exactly
        // that instant, while id and createdAt are preserved.
        const correctedAt = at(15, 5);
        vi.setSystemTime(correctedAt);
        fireEvent.click(screen.getByText("correct"));
        await waitFor(async () => {
            const [after] = await data.loadPetActivityRecords();
            expect(after.id).toBe(before.id);
            expect(after.createdAt).toBe(before.createdAt);
            expect(after.timestamp).toBe(canonicalTimestamp(correctedAt.toISOString()));
        });
        expect(screen.getByTestId("can-correct")).toHaveTextContent("true");
    });

    it("does not allow correcting a record stamped yesterday", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedCollections(data, { petActivity: [record("old", "potty", YESTERDAY)] });

        await renderHydrated(data);
        await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("1"));
        expect(screen.getByTestId("can-correct")).toHaveTextContent("false");

        fireEvent.click(screen.getByText("correct"));
        await waitFor(() => expect(screen.getByTestId("error")).toHaveTextContent("today"));

        const [unchanged] = await data.loadPetActivityRecords();
        expect(unchanged.timestamp).toBe(canonicalTimestamp(YESTERDAY.toISOString()));
    });

    it("reloads staged revisions without sending a batch for the reloaded slice", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedCollections(data, { petActivity: [record("a1", "potty", at(9))] });
        await renderHydrated(data);
        await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("1"));

        const apply = vi.spyOn(data, "applyPetActivityChanges");
        await seedCollections(data, { petActivity: [
            record("a1", "potty", at(9)),
            record("a2", "training", at(10), 5),
        ] });
        // Only the external write above matters; any later batch is an echo.
        apply.mockClear();
        await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("2"));
        await waitFor(async () => expect(await data.loadPetActivityRecords()).toHaveLength(2));
        // The provider reloaded without sending a batch for what it read back.
        expect(apply).not.toHaveBeenCalled();
    });

    it("defers the reload during a batch and discards a read that started before a local write", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const originalLoad = data.loadPetActivityRecords.bind(data);
        const staleRead = deferred<PetActivityRecord[]>();
        let loadCalls = 0;
        vi.spyOn(data, "loadPetActivityRecords").mockImplementation(() => {
            loadCalls += 1;
            // Hold the post-hydration reload open so a log write can land while
            // its snapshot is still the empty pre-write store.
            if (loadCalls === 2) return staleRead.promise;
            return originalLoad();
        });
        const apply = vi.spyOn(data, "applyPetActivityChanges");

        await renderHydrated(data);
        await waitFor(() => expect(loadCalls).toBeGreaterThanOrEqual(2));

        fireEvent.click(screen.getByText("log-potty"));
        await waitFor(async () => expect(await originalLoad()).toHaveLength(1));
        // The log is exactly one batch; a reload that is already running defers
        // to it instead of racing it.
        expect(apply).toHaveBeenCalledTimes(1);

        // Resolve the stale pre-write read: it must not clobber the fresh log.
        await act(async () => { staleRead.resolve([]); });
        expect(screen.getByTestId("count")).toHaveTextContent("1");
        expect(screen.getByTestId("today-potty")).toHaveTextContent("1");
        expect(await originalLoad()).toHaveLength(1);
        // The discarded read never caused a second write.
        expect(apply).toHaveBeenCalledTimes(1);
    });

    it("patches only the edited record and keeps a newer field from the store", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const data = stagedData(store);
        const skillTagged = { ...record("a1", "training", at(9)), skillIds: ["sit"] };
        await seedCollections(data, { petActivity: [skillTagged, record("a2", "potty", at(10))] });
        await markSynced(store);
        await renderHydrated(data);
        await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("2"));

        // Hold the reload that follows the other Surface's write, so this screen
        // keeps its older copy of a1 while the user edits it.
        const gate = deferred<boolean>();
        const originalLoad = data.loadPetActivityRecords.bind(data);
        const load = vi.spyOn(data, "loadPetActivityRecords").mockImplementation(async () => {
            await gate.promise;
            return originalLoad();
        });
        const otherSurface = stagedData(store);
        await otherSurface.applyPetActivityChanges({
            patch: [{ id: "a1", fields: { timestamp: at(19).toISOString() }, base: skillTagged }],
        });
        await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

        const apply = vi.spyOn(data, "applyPetActivityChanges");
        fireEvent.click(screen.getByText("set-tags"));
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

        const changes = apply.mock.calls[0][0];
        expect(changes.delete).toEqual([]);
        expect(changes.create).toEqual([]);
        expect(changes.patch).toHaveLength(1);
        expect(changes.patch?.[0].id).toBe("a1");
        // Only the field the user changed travels; the newer stored timestamp is
        // left alone and survives the patch.
        expect(changes.patch?.[0].fields).toEqual({ skillIds: ["down"] });

        await act(async () => { gate.resolve(true); });
        await waitFor(() => expect(screen.getByTestId("skill-ids")).toHaveTextContent('["down"]'));

        const storedRecords = store.read(OWNER).petActivityRecords;
        expect(storedRecords.a1).toMatchObject({
            timestamp: canonicalTimestamp(at(19).toISOString()),
            skillIds: ["down"],
        });
        expect(storedRecords.a2).toEqual(canonicalizeTimestampFields(record("a2", "potty", at(10)), VALUE_TIMESTAMP_FIELDS.petActivity));
        // Exactly the edited record is pending in the staging store.
        expect([...pendingRecordKeys(store.read(OWNER))]).toEqual(["petActivity:a1"]);
    });

    it("keeps a record merged in while a batch is in flight", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const data = stagedData(store);
        const skillTagged = { ...record("a1", "training", at(9)), skillIds: ["sit"] };
        await seedCollections(data, { petActivity: [skillTagged] });
        await markSynced(store);
        await renderHydrated(data);
        await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("1"));

        // Hold the first batch so the screen's copy goes stale while it settles.
        const gate = deferred<boolean>();
        const originalApply = data.applyPetActivityChanges.bind(data);
        const apply = vi.spyOn(data, "applyPetActivityChanges")
            .mockImplementationOnce(async (changes) => {
                await gate.promise;
                return originalApply(changes);
            });

        fireEvent.click(screen.getByText("set-tags"));
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

        // Another Surface merges a second record into the same store meanwhile.
        const merged = record("a2", "potty", at(11));
        await stagedData(store).applyPetActivityChanges({ create: [merged] });

        // A second edit lands while the first batch is still in flight: it is
        // deferred until that batch settles.
        fireEvent.click(screen.getByText("clear-tags"));
        expect(apply).toHaveBeenCalledTimes(1);

        await act(async () => { gate.resolve(true); });
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
        const second = apply.mock.calls[1][0];
        expect(second.delete).toEqual([]);
        expect(second.patch?.map((change) => change.id)).toEqual(["a1"]);

        // The record the screen never saw is neither deleted nor overwritten.
        const storedRecords = store.read(OWNER).petActivityRecords;
        expect(storedRecords.a2).toEqual(canonicalizeTimestampFields(merged, VALUE_TIMESTAMP_FIELDS.petActivity));
        await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("2"));
    });

    it("reloads after a failed batch and never resends the dropped edit", async () => {
        const store = new LocalStagingStore(window.localStorage);
        const data = stagedData(store);
        const skillTagged = { ...record("a1", "training", at(9)), skillIds: ["sit"] };
        await seedCollections(data, { petActivity: [skillTagged] });
        await markSynced(store);
        await renderHydrated(data);
        await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("1"));

        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const apply = vi.spyOn(data, "applyPetActivityChanges")
            .mockRejectedValueOnce(new Error("storage full"));

        fireEvent.click(screen.getByText("set-tags"));
        // The failed edit is discarded by the reload that follows.
        await waitFor(() => expect(screen.getByTestId("skill-ids")).toHaveTextContent('["sit"]'));
        expect(apply).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
            "[PetActivity] failed to persist activity records",
            expect.any(Error),
        );
        expect(store.read(OWNER).petActivityRecords.a1.skillIds).toEqual(["sit"]);

        // A later revision bump does not resend the failed edit.
        const revision = store.read(OWNER).revision;
        await store.update(OWNER, (current) => ({ ...current, pmMetaUpdatedAt: STAGED_NOW }));
        await act(async () => undefined);
        expect(store.read(OWNER).revision).toBe(revision + 1);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(store.read(OWNER).petActivityRecords.a1.skillIds).toEqual(["sit"]);
        warn.mockRestore();
    });

    it("flushes a log made before bootstrap instead of reloading it away", async () => {
        const data = new GatedInitActivityData(makeAppState());
        await renderHydrated(data);
        expect(data.bootstrapped).toBe(false);

        fireEvent.click(screen.getByText("log-potty"));
        await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("1"));
        expect(screen.getByTestId("today-potty")).toHaveTextContent("1");

        // Another Surface's store write bumps the revision before initialization.
        await act(async () => { data.mergeRecord(record("a2", "training", at(10))); });
        expect(screen.getByTestId("today-potty")).toHaveTextContent("1");

        await act(async () => { data.release(); await data.released; });
        await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("2"));
        expect(screen.getByTestId("today-potty")).toHaveTextContent("1");
        expect((await data.loadPetActivityRecords()).map((row) => row.activityType).sort())
            .toEqual(["potty", "training"]);
    });

    it("rolls a failed batch back to the last saved value when the recovery read rejects", async () => {
        const data = new BrokenActivityRecoveryData(makeAppState());
        const skillTagged = { ...record("a1", "training", at(9)), skillIds: ["sit"] };
        await seedCollections(data, { petActivity: [skillTagged] });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const apply = vi.spyOn(data, "applyPetActivityChanges").mockImplementationOnce(async () => {
            data.failNextActivityLoad = true;
            throw new Error("storage full");
        });
        await renderHydrated(data);
        await waitFor(() => expect(screen.getByTestId("skill-ids")).toHaveTextContent('["sit"]'));

        await act(async () => { fireEvent.click(screen.getByText("set-tags")); });
        // The failed edit is gone from the screen even though no stored copy arrived.
        await waitFor(() => expect(screen.getByTestId("skill-ids")).toHaveTextContent('["sit"]'));
        await waitFor(() => expect(warn).toHaveBeenCalledWith(
            "[PetActivity] failed to load activity records", expect.any(Error),
        ));
        expect(apply).toHaveBeenCalledTimes(1);

        // A later unrelated log carries only itself.
        fireEvent.click(screen.getByText("log-potty"));
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
        const later = apply.mock.calls[1][0];
        expect(later.patch ?? []).toEqual([]);
        expect(later.create?.map((row) => row.id)).not.toContain("a1");
        expect((await data.loadPetActivityRecords()).find((row) => row.id === "a1")?.skillIds).toEqual(["sit"]);
        warn.mockRestore();
    });

    it("does not recreate a failed create when that record is edited afterwards", async () => {
        const data = new BrokenActivityRecoveryData(makeAppState());
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const apply = vi.spyOn(data, "applyPetActivityChanges").mockImplementationOnce(async () => {
            data.failNextActivityLoad = true;
            throw new Error("storage full");
        });
        await renderHydrated(data);

        fireEvent.click(screen.getByText("log-training"));
        await waitFor(() => expect(warn).toHaveBeenCalledWith(
            "[PetActivity] failed to load activity records", expect.any(Error),
        ));
        expect(apply).toHaveBeenCalledTimes(1);

        // A stale edit of the record whose create failed cannot bring it back.
        fireEvent.click(screen.getByText("edit-last"));
        await waitFor(() => expect(screen.getByTestId("error")).toHaveTextContent("not found"));
        await act(async () => { await Promise.resolve(); });
        expect(apply).toHaveBeenCalledTimes(1);
        expect(await data.loadPetActivityRecords()).toEqual([]);
        warn.mockRestore();
    });
});
