import { emptyPMRecords } from "../lib/data/staging/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { GOAL_UI_STORAGE_KEY, GoalProvider, rekeyCheckIns, useGoals, type GoalContextValue } from "./GoalContext";
import { DataProvider } from "./DataContext";
import { SyncProvider } from "./SyncContext";
import { TauriCloseProvider } from "./TauriCloseContext";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import { StagedDataAccess, type StagedDataAccessOptions } from "../lib/data/StagedDataAccess";
import { LocalStagingStore } from "../lib/data/staging/LocalStagingStore";
import type { SyncSnapshot } from "../lib/data/staging/types";
import { pendingRecordKeys, mergePulledSnapshot } from "../lib/data/sync/merge";
import { canonicalTimestamp } from "../lib/data/sync/timestamps";
import { defaultAppState } from "../lib/engine";
import { makeAppState } from "../test/mockTauri";
import { buildGoalTrackerFixture, buildArchivedTrackerFixture, buildGoalFixture, buildGoalCheckInFixture, buildGoalFixtureSet, buildNaturalKeyDuplicatesFixture } from "../lib/goals/testFixtures";
import type { Goal, GoalCheckIn, GoalTracker } from "./types";
import type { DataAccess, GoalChanges, SyncExecutor, SyncOptions, SyncResult } from "../lib/data/DataAccess";
import { seedCollections } from "../test/seedCollections";
import { CadenceReviewError, keepAllRemaining, planCadenceRemap, type CadenceDecisions, type CadenceProposal } from "../lib/goals/cadenceEdit";
import type { GoalCadenceEdit } from "../lib/data/DataAccess";

let api: GoalContextValue;
function Probe() { api = useGoals(); return null; }
function tree(data: DataAccess) {
    return <TauriCloseProvider><DataProvider dataAccess={data}><SyncProvider ownerId="goals-owner"><GoalProvider><Probe /></GoalProvider></SyncProvider></DataProvider></TauriCloseProvider>;
}
async function mount(data: DataAccess = new InMemoryDataAccess(makeAppState())) {
    const view = render(tree(data));
    await waitFor(() => expect(api.hydrated).toBe(true));
    await act(async () => {});
    return { data, ...view };
}
async function seeded(data: DataAccess = new InMemoryDataAccess(makeAppState())) {
    const fixtures = buildGoalFixtureSet();
    await seedCollections(data, {
        goalTrackers: [fixtures.tracker],
        goals: fixtures.goals,
        goalCheckIns: fixtures.checkIns,
    });
    // The rows exactly as the batch write boundary stored them (canonical
    // timestamps, store-owned Edit times); ids and fields match the fixtures.
    const stored = await data.loadGoals();
    const set = { tracker: stored.trackers[0], goals: stored.goals, checkIns: stored.checkIns };
    return { data, set };
}
function deferred() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}
type Payload = { trackers: GoalTracker[]; goals: Goal[]; checkIns: GoalCheckIn[] };
class ControlledData extends InMemoryDataAccess {
    writes: GoalChanges[] = [];
    active = 0;
    maxActive = 0;
    hold: { gate: ReturnType<typeof deferred>; started: ReturnType<typeof deferred>; afterWrite: boolean } | null = null;
    pauseNext(afterWrite = false) {
        const hold = { gate: deferred(), started: deferred(), afterWrite };
        this.hold = hold;
        return hold;
    }
    async stage(payload: Payload) {
        // Another Surface's write straight into this store: it notifies the way
        // a remote merge does but is not one of this screen's batches.
        this.store.goalTrackers = payload.trackers.map(row => ({ ...row }));
        this.store.goals = payload.goals.map(row => ({ ...row }));
        this.store.goalCheckIns = payload.checkIns.map(row => ({ ...row }));
        this.pending += 1;
        this.notify();
    }
    override async applyGoalChanges(changes: GoalChanges) {
        const hold = this.hold;
        this.hold = null;
        this.writes.push(structuredClone(changes));
        this.maxActive = Math.max(this.maxActive, ++this.active);
        try {
            if (hold?.afterWrite) await super.applyGoalChanges(changes);
            hold?.started.resolve();
            if (hold) await hold.gate.promise;
            if (!hold?.afterWrite) await super.applyGoalChanges(changes);
        } finally { this.active--; }
    }
}

const STAGING_OWNER = "goals-staging-owner";
const STAGING_T0 = canonicalTimestamp("2026-10-01T12:00:00.000Z");
const STAGING_LATER = canonicalTimestamp("2026-11-02T13:00:00.000Z");

function emptySnapshot(): SyncSnapshot {
    return {
        tasks: {}, logs: {}, habits: {}, habitCompletions: {}, todos: {}, todoCompletions: {},
        settings: { value: defaultAppState().settings, updatedAt: STAGING_T0 },
        timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: STAGING_T0, completed: false },
        ...emptyPMRecords(), pmMeta: { initializedAt: STAGING_T0 }, pmMetaUpdatedAt: STAGING_T0,
        petActivityRecords: {}, petProfile: { value: null, updatedAt: null }, petScheduleItems: {},
        petNapRecords: {}, energyEntries: {}, petWeightEntries: {}, petTrainingSkills: {}, petFixations: {},
        petNotableEvents: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {},
        goals: {}, goalUpdatedAt: {}, goalTombstones: {},
        goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
    };
}
function snapshotOf(
    trackers: GoalTracker[],
    goals: Goal[],
    checkIns: GoalCheckIn[] = [],
    stamp = STAGING_T0,
): SyncSnapshot {
    const snapshot = emptySnapshot();
    for (const row of trackers) snapshot.goalTrackers[row.id] = { value: structuredClone(row), updatedAt: stamp };
    for (const row of goals) snapshot.goals[row.id] = { value: structuredClone(row), updatedAt: stamp };
    for (const row of checkIns) snapshot.goalCheckIns[row.id] = { value: structuredClone(row), updatedAt: stamp };
    return snapshot;
}
/** StagedDataAccess over a real LocalStagingStore, with a synced baseline. */
async function staging(remote: SyncSnapshot, options: { stale?: boolean; failures?: number } = {}) {
    const store = new LocalStagingStore(window.localStorage);
    const clock = { at: "2026-11-02T12:00:00.000Z" };
    const executor: SyncExecutor = {
        sync: async (): Promise<SyncResult> => ({
            state: defaultAppState(),
            pmState: null,
            pendingCount: 0,
            initialized: store.read(STAGING_OWNER).initialized,
            unsynced: [],
            completionPending: false,
        }),
    };
    const config: StagedDataAccessOptions = { now: () => new Date(clock.at) };
    const data = options.failures === undefined
        ? new StagedDataAccess(STAGING_OWNER, store, executor, config)
        : new FlakyStagedDataAccess(STAGING_OWNER, store, executor, { ...config, failures: options.failures });
    // A detached revision listener simulates a reload the screen never ran: the
    // store moves on while the screen keeps its outdated copy.
    if (options.stale) vi.spyOn(data, "subscribe").mockReturnValue(() => {});
    await store.update(STAGING_OWNER, record => mergePulledSnapshot(record, remote, new Date(clock.at)).record);
    return { store, data, clock };
}
class FlakyStagedDataAccess extends StagedDataAccess {
    failures: number;
    applied = 0;
    constructor(ownerId: string, store: LocalStagingStore, executor: SyncExecutor, options: StagedDataAccessOptions & { failures: number }) {
        const { failures, ...rest } = options;
        super(ownerId, store, executor, rest);
        this.failures = failures;
    }
    override async applyGoalChanges(changes: GoalChanges): Promise<void> {
        if (this.failures > 0) {
            this.failures -= 1;
            throw new Error("Staging write failed");
        }
        this.applied += 1;
        return super.applyGoalChanges(changes);
    }
}

/** The read after a failed batch rejects; later reads succeed. */
class BrokenRecoveryGoalData extends InMemoryDataAccess {
    failNextLoads = 0;
    override async loadGoals() {
        if (this.failNextLoads > 0) {
            this.failNextLoads -= 1;
            throw new Error("offline");
        }
        return super.loadGoals();
    }
}

beforeEach(() => { localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); });

describe("GoalContext", () => {
    it("does not seed or save a slice before sync initialization", async () => {
        class UninitializedData extends InMemoryDataAccess {
            override isInitialized() { return false; }
            override async sync(options: SyncOptions): Promise<SyncResult> { return { ...await super.sync(options), initialized: false }; }
        }
        const data = new UninitializedData(makeAppState());
        const apply = vi.spyOn(data, "applyGoalChanges");
        await mount(data);
        expect(api.state.trackers).toEqual({});
        await act(async () => { await expect(api.persist()).rejects.toThrow("Goals are not initialized"); });
        expect(apply).not.toHaveBeenCalled();
    });

    it("guards the hook outside its provider", () => {
        expect(() => render(<Probe />)).toThrow("useGoals must be inside GoalProvider");
    });

    it("hydrates the complete staged set without an echo write and keeps only validated UI fields", async () => {
        const { data, set } = await seeded();
        const apply = vi.spyOn(data, "applyGoalChanges");
        localStorage.setItem(GOAL_UI_STORAGE_KEY, JSON.stringify({ selectedTrackerId: set.tracker.id, expandedGoalIds: { good: true, bad: "yes", collapsed: false }, goals: { fake: {} } }));
        await mount(data);
        expect(Object.values(api.state.trackers)).toEqual([set.tracker]);
        expect(Object.values(api.state.goals)).toEqual(set.goals);
        expect(Object.values(api.state.checkIns)).toEqual(set.checkIns);
        expect(api.state.ui).toEqual({ selectedTrackerId: set.tracker.id, expandedGoalIds: { good: true, collapsed: false } });
        expect(JSON.parse(localStorage.getItem(GOAL_UI_STORAGE_KEY)!)).toEqual(api.state.ui);
        expect(apply).not.toHaveBeenCalled();
    });

    it("persists domain edits across remounts and UI changes never send a batch", async () => {
        const { data, unmount } = await mount();
        let tracker!: GoalTracker;
        let goal!: Goal;
        await act(async () => {
            tracker = api.createTracker({ name: "Work", purpose: "Ship", cadence: { kind: "every-n-weeks", weekday: 0, intervalWeeks: 2 }, color: "#123456" });
            goal = api.createGoal({ trackerId: tracker.id, title: "Launch" });
            await api.persist();
        });
        const apply = vi.spyOn(data, "applyGoalChanges");
        await act(async () => { api.selectTracker(tracker.id); api.setGoalExpanded(goal.id, true); });
        expect(apply).not.toHaveBeenCalled();
        unmount();
        await mount(data);
        expect(api.state.goals[goal.id].title).toBe("Launch");
        expect(api.state.ui).toEqual({ selectedTrackerId: tracker.id, expandedGoalIds: { [goal.id]: true } });
        expect(JSON.stringify((await data.loadGoals()))).not.toContain("expandedGoalIds");
        expect((data as InMemoryDataAccess).syncCalls.filter(call => call.reason === "bridge")).toHaveLength(0);
    });

    it("resolves creation and reset anchors, rejects arbitrary anchors and runtime stamp patches, and preserves history", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 29, 12) });
        const { data, set } = await seeded();
        await mount(data);
        const cadence = { kind: "monthly-weekday", weekday: 0 } as const;
        const input = { name: "Life", purpose: "", cadence, color: "" };
        await act(async () => {
            const created = api.createTracker(input);
            expect(created.cadenceAnchorAt).toBe("2026-11-29");
            expect(created.sortOrder).toBe(set.tracker.sortOrder + 1);
            expect(api.createTracker({ ...input, cadenceAnchorAt: "2027-01-03" }).cadenceAnchorAt).toBe("2027-01-03");
            expect(api.createTracker({ ...input, cadenceAnchorAt: "2026-05-31" }).cadenceAnchorAt).toBe("2026-05-31");
            expect(() => api.createTracker({ ...input, cadenceAnchorAt: "2026-11-22" })).toThrow(RangeError);
            expect(() => api.createTracker({ ...input, cadenceAnchorAt: "2026-02-30" })).toThrow(RangeError);
            expect(() => api.createTracker({ ...input, cadence: { ...cadence, weekday: 7 } as never, cadenceAnchorAt: "2026-11-29" })).toThrow(RangeError);
            expect(() => api.updateTracker(set.tracker.id, { cadenceAnchorAt: "2020-01-01" })).toThrow(RangeError);
            expect(() => api.updateTracker(set.tracker.id, { lastBuiltPeriodStart: "2026-11-01" } as never)).toThrow("Use stampBuiltPeriod");
            await api.stampBuiltPeriod(set.tracker.id, "2026-11-01");
            // Cadence changes go through the Cadence editor only (F-006).
            expect(() => api.updateTracker(set.tracker.id, { cadence })).toThrow("Change the Cadence from This period");
            api.updateTracker(set.tracker.id, { cadence: set.tracker.cadence, cadenceAnchorAt: set.tracker.cadenceAnchorAt, name: "Kept" });
            await api.persist();
        });
        expect(api.state.trackers[set.tracker.id].cadenceAnchorAt).toBe(set.tracker.cadenceAnchorAt);
        expect(api.state.trackers[set.tracker.id].lastBuiltPeriodStart).toBe("2026-11-01");
        expect(Object.values(api.state.checkIns)).toEqual(expect.arrayContaining(set.checkIns));
    });

    it("sends only the touched tracker and goal for archive, lifecycle and reorder actions", async () => {
        const { data, set } = await seeded();
        const archived = buildGoalTrackerFixture({ id: "archived", isArchived: true });
        const other = buildGoalFixture({ id: "other", trackerId: archived.id, lifecycle: "dropped" });
        await seedCollections(data, { goalTrackers: [set.tracker, archived], goals: [...set.goals, other], goalCheckIns: set.checkIns });
        await mount(data);
        const apply = vi.spyOn(data, "applyGoalChanges");
        const first = set.goals[0];
        await act(async () => {
            api.archiveTracker(set.tracker.id);
            api.setGoalLifecycle(first.id, "achieved");
            api.reorderGoals(set.tracker.id, [first.id]);
            await api.persist();
        });
        expect(apply).toHaveBeenCalled();
        for (const [batch] of apply.mock.calls) {
            expect(batch.trackers?.create ?? []).toEqual([]);
            expect((batch.trackers?.patch ?? []).map(change => change.id)).toEqual([set.tracker.id]);
            expect((batch.trackers?.patch ?? []).map(change => change.fields)).toEqual([expect.objectContaining({ isArchived: true })]);
            expect(batch.trackers?.delete ?? []).toEqual([]);
            expect((batch.goals?.patch ?? []).map(change => change.id)).toEqual([first.id]);
            expect(batch.goals?.create ?? []).toEqual([]);
            expect(batch.goals?.delete ?? []).toEqual([]);
            // An untouched check-in history is never part of a save.
            expect(batch.checkIns).toEqual({ create: [], patch: [], delete: [] });
        }
        expect(api.state.goals[first.id].achievedAt).not.toBeNull();
        await act(async () => { api.setGoalLifecycle(first.id, "dropped"); await api.persist(); });
        expect(api.state.goals[first.id].achievedAt).toBeNull();
        expect(api.state.goals[first.id].droppedAt).not.toBeNull();
        await act(async () => { api.archiveTracker(set.tracker.id, false); api.setGoalLifecycle(first.id, "active"); await api.persist(); });
        expect(api.state.goals[first.id]).toMatchObject({ lifecycle: "active", achievedAt: null, droppedAt: null });
        expect(Object.values(api.state.checkIns)).toHaveLength(set.checkIns.length);
    });

    it("reorders trackers with dense indices, a deduped input, and patches only the moved rows", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const first = buildGoalTrackerFixture({ id: "tracker-first", name: "First", sortOrder: 0 });
        const second = buildGoalTrackerFixture({ id: "tracker-second", name: "Second", sortOrder: 1 });
        const third = buildGoalTrackerFixture({ id: "tracker-third", name: "Third", sortOrder: 2 });
        await seedCollections(data, { goalTrackers: [first, second, third] });
        await mount(data);
        const apply = vi.spyOn(data, "applyGoalChanges");
        await act(async () => {
            api.reorderTrackers([third.id, third.id, first.id]);
            await api.persist();
        });
        expect(Object.values(api.state.trackers).sort((a, b) => a.sortOrder - b.sortOrder).map(row => [row.id, row.sortOrder]))
            .toEqual([[third.id, 0], [first.id, 1], [second.id, 2]]);
        for (const original of [third, first, second]) {
            const row = api.state.trackers[original.id];
            expect(row.updatedAt).not.toBe(original.updatedAt);
            expect(Date.parse(row.updatedAt)).toBeGreaterThan(Date.parse(original.updatedAt));
            expect(row.createdAt).toBe(canonicalTimestamp(original.createdAt));
        }
        expect(apply).toHaveBeenCalled();
        for (const [batch] of apply.mock.calls) {
            expect((batch.trackers?.patch ?? []).map(change => change.id).sort()).toEqual([first.id, second.id, third.id].sort());
            expect((batch.trackers?.patch ?? []).map(change => change.fields.sortOrder).sort()).toEqual([0, 1, 2]);
            expect(Object.keys(batch.trackers?.patch?.[0]?.fields ?? {})).toEqual(["sortOrder", "updatedAt"]);
        }
    });

    it("rejects an unknown tracker id without changing the order", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const first = buildGoalTrackerFixture({ id: "tracker-first", name: "First", sortOrder: 0 });
        const second = buildGoalTrackerFixture({ id: "tracker-second", name: "Second", sortOrder: 1 });
        await seedCollections(data, { goalTrackers: [first, second] });
        await mount(data);
        const apply = vi.spyOn(data, "applyGoalChanges");
        expect(() => api.reorderTrackers([second.id, "missing"])).toThrow(RangeError);
        expect(() => api.reorderTrackers([second.id, "missing"])).toThrow("Invalid tracker order");
        expect(api.state.trackers[first.id].sortOrder).toBe(0);
        expect(api.state.trackers[second.id].sortOrder).toBe(1);
        expect(apply).not.toHaveBeenCalled();
    });

    it("appends omitted trackers including archived rows in their current relative order", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const first = buildGoalTrackerFixture({ id: "tracker-first", name: "First", sortOrder: 0 });
        const second = buildGoalTrackerFixture({ id: "tracker-second", name: "Second", sortOrder: 1 });
        const earlierArchive = buildArchivedTrackerFixture({ id: "tracker-archive-earlier", name: "Archived earlier", sortOrder: 3 });
        const laterArchive = buildArchivedTrackerFixture({ id: "tracker-archive-later", name: "Archived later", sortOrder: 5 });
        await seedCollections(data, { goalTrackers: [laterArchive, second, earlierArchive, first] });
        await mount(data);
        const apply = vi.spyOn(data, "applyGoalChanges");
        await act(async () => {
            api.reorderTrackers([second.id, first.id]);
            await api.persist();
        });
        const orderedRows = Object.values(api.state.trackers).sort((a, b) => a.sortOrder - b.sortOrder);
        expect(orderedRows.map(row => [row.id, row.sortOrder])).toEqual([
            [second.id, 0], [first.id, 1], [earlierArchive.id, 2], [laterArchive.id, 3],
        ]);
        expect(new Set(orderedRows.map(row => row.sortOrder)).size).toBe(4);
        expect(apply).toHaveBeenCalled();
        for (const [batch] of apply.mock.calls) {
            expect((batch.trackers?.patch ?? []).map(change => change.id).sort())
                .toEqual([first.id, second.id, earlierArchive.id, laterArchive.id].sort());
            expect((batch.trackers?.patch ?? []).map(change => change.fields.sortOrder).sort()).toEqual([0, 1, 2, 3]);
        }
    });

    it("upserts by natural key using the latest staged ID while retaining every other check-in", async () => {
        const { data, set } = await seeded();
        await mount(data);
        const [local, server] = buildNaturalKeyDuplicatesFixture(set.goals[0].id);
        const stored = await data.loadGoals();
        const rest = stored.checkIns.filter(row => row.goalId !== server.goalId || row.periodStart !== server.periodStart);
        await act(async () => {
            await seedCollections(data, { goalTrackers: stored.trackers, goals: stored.goals, goalCheckIns: [...rest, server] });
            await api.saveCheckIns([{ ...local, did: "Edited offline" }]);
        });
        const saved = await data.loadGoals();
        const { updatedAt: _replacedStamp, ...replaced } = local;
        expect(saved.checkIns.filter(row => row.goalId === server.goalId && row.periodStart === server.periodStart)).toHaveLength(1);
        expect(saved.checkIns.filter(row => row.goalId === server.goalId && row.periodStart === server.periodStart)[0]).toMatchObject({
            ...replaced,
            id: server.id,
            did: "Edited offline",
            createdAt: canonicalTimestamp(local.createdAt),
        });
        expect(saved.checkIns).toHaveLength(rest.length + 1);
    });

    it("serializes effect, awaited check-in, and stamp saves; replays edits made in flight", async () => {
        const data = new ControlledData(makeAppState());
        const { set } = await seeded(data);
        await mount(data);
        data.writes = [];
        const hold = data.pauseNext();
        act(() => api.updateGoal(set.goals[0].id, { notes: "First edit" }));
        await hold.started.promise;
        let checked!: Promise<void>;
        let stamped!: Promise<void>;
        act(() => {
            api.updateGoal(set.goals[0].id, { notes: "Later edit" });
            checked = api.saveCheckIns([buildGoalCheckInFixture({ id: "later", goalId: set.goals[0].id, periodStart: "2026-11-15", did: "Done" })]);
            stamped = api.stampBuiltPeriod(set.tracker.id, "2026-11-01");
        });
        expect(data.writes).toHaveLength(1);
        expect(api.state.trackers[set.tracker.id].lastBuiltPeriodStart).toBeNull();
        await act(async () => { hold.gate.resolve(); await Promise.all([checked, stamped]); });
        expect(data.maxActive).toBe(1);
        const saved = await data.loadGoals();
        expect(saved.goals.find(row => row.id === set.goals[0].id)?.notes).toBe("Later edit");
        expect(saved.checkIns.some(row => row.periodStart === "2026-11-15")).toBe(true);
        expect(saved.trackers[0].lastBuiltPeriodStart).toBe("2026-11-01");
        expect(api.state.goals[set.goals[0].id].notes).toBe("Later edit");
        // Each queued save sent only its own record changes.
        expect(data.writes[0].goals?.patch?.map(change => change.id)).toEqual([set.goals[0].id]);
        expect(data.writes[0].checkIns).toEqual({ create: [], patch: [], delete: [] });
        expect(data.writes[0].trackers).toEqual({ create: [], patch: [], delete: [] });
    });

    it("does not mark a later edit saved while an older write finishes", async () => {
        const data = new ControlledData(makeAppState());
        const { set } = await seeded(data);
        await mount(data);
        const first = data.pauseNext();
        act(() => api.updateGoal(set.goals[0].id, { title: "First" }));
        await first.started.promise;
        act(() => api.updateGoal(set.goals[0].id, { title: "Second" }));
        const second = data.pauseNext();
        await act(async () => { first.gate.resolve(); await second.started.promise; });
        expect(api.state.goals[set.goals[0].id].title).toBe("Second");
        expect((await data.loadGoals()).goals.find(row => row.id === set.goals[0].id)?.title).toBe("First");
        await act(async () => { second.gate.resolve(); await api.persist(); });
        expect((await data.loadGoals()).goals.find(row => row.id === set.goals[0].id)?.title).toBe("Second");
    });

    it("reloads after a batch and merges edits made while it was in flight over remote-only rows", async () => {
        const data = new ControlledData(makeAppState());
        const { set } = await seeded(data);
        await mount(data);
        const hold = data.pauseNext(true);
        act(() => api.updateGoal(set.goals[0].id, { notes: "First" }));
        await hold.started.promise;
        const staged = await data.loadGoals();
        const remoteTracker = buildGoalTrackerFixture({ id: "remote-tracker" });
        const remoteGoal = buildGoalFixture({ id: "remote-goal", trackerId: remoteTracker.id });
        let storedRemoteTracker!: GoalTracker;
        let storedRemoteGoal!: Goal;
        await act(async () => {
            await data.stage({ trackers: [{ ...staged.trackers[0], lastBuiltPeriodStart: "2027-01-03" }, remoteTracker], goals: [...staged.goals.map(row => row.id === set.goals[1].id ? { ...row, title: "Untouched remote edit" } : row), remoteGoal], checkIns: staged.checkIns });
            // Capture the remote-only rows as the batch write boundary stored them.
            const stagedNow = await data.loadGoals();
            storedRemoteTracker = stagedNow.trackers.find(row => row.id === remoteTracker.id)!;
            storedRemoteGoal = stagedNow.goals.find(row => row.id === remoteGoal.id)!;
            api.updateGoal(set.goals[0].id, { notes: "Pending" });
            api.updateTracker(set.tracker.id, { purpose: "Local purpose" });
        });
        let stamped!: Promise<void>;
        act(() => { stamped = api.stampBuiltPeriod(set.tracker.id, "2026-11-01"); });
        await act(async () => { hold.gate.resolve(); await stamped; });
        const saved = await data.loadGoals();
        expect(saved.trackers).toContainEqual(storedRemoteTracker);
        expect(saved.goals).toContainEqual(storedRemoteGoal);
        expect(saved.goals.find(row => row.id === set.goals[1].id)?.title).toBe("Untouched remote edit");
        expect(saved.trackers.find(row => row.id === set.tracker.id)).toMatchObject({ purpose: "Local purpose", lastBuiltPeriodStart: "2027-01-03" });
        expect(saved.goals.find(row => row.id === set.goals[0].id)?.notes).toBe("Pending");
        expect(data.maxActive).toBe(1);
    });

    it("rejects a stamp after successful delivery initiation without publishing it, and recovers the queue", async () => {
        const data = new ControlledData(makeAppState());
        const { set } = await seeded(data);
        await mount(data);
        const hold = data.pauseNext();
        const initiateDelivery = vi.fn(async () => {});
        let operation!: Promise<void>;
        act(() => { operation = (async () => { await initiateDelivery(); await api.stampBuiltPeriod(set.tracker.id, "2026-11-01"); })(); });
        await hold.started.promise;
        expect(initiateDelivery).toHaveResolved();
        expect(api.state.trackers[set.tracker.id].lastBuiltPeriodStart).toBeNull();
        const rejected = expect(operation).rejects.toThrow("Disk full");
        await act(async () => { hold.gate.reject(new Error("Disk full")); await rejected; });
        expect((await data.loadGoals()).trackers[0].lastBuiltPeriodStart).toBeNull();
        expect(api.state.trackers[set.tracker.id].lastBuiltPeriodStart).toBeNull();
        await act(async () => { await api.stampBuiltPeriod(set.tracker.id, "2026-11-01"); });
        expect(api.state.trackers[set.tracker.id].lastBuiltPeriodStart).toBe("2026-11-01");
    });

    it("discards a failed check-in batch and never resends it on a later revision bump", async () => {
        const data = new ControlledData(makeAppState());
        const { set } = await seeded(data);
        await mount(data);
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const apply = vi.spyOn(data, "applyGoalChanges").mockRejectedValue(new Error("Unavailable"));
        await act(async () => {
            await expect(api.saveCheckIns([buildGoalCheckInFixture({ goalId: set.goals[0].id, periodStart: "2026-12-01" })])).rejects.toThrow("Unavailable");
        });
        expect(Object.values(api.state.checkIns).some(row => row.periodStart === "2026-12-01")).toBe(false);
        expect((await data.loadGoals()).checkIns.some(row => row.periodStart === "2026-12-01")).toBe(false);
        apply.mockRestore();
        const settled = vi.spyOn(data, "applyGoalChanges");
        // A store write from elsewhere bumps the revision; the discarded edit stays gone.
        const stored = await data.loadGoals();
        await act(async () => {
            await data.applyGoalChanges({
                trackers: { create: [{ ...stored.trackers[0], name: "Elsewhere" }] },
                goals: { create: stored.goals },
                checkIns: { create: stored.checkIns },
            });
            // Ignore the elsewhere write itself; only an echo of the reload counts.
            settled.mockClear();
        });
        await waitFor(() => expect(api.state.trackers[set.tracker.id].name).toBe("Elsewhere"));
        expect(settled).not.toHaveBeenCalled();
        expect((await data.loadGoals()).checkIns.some(row => row.periodStart === "2026-12-01")).toBe(false);
    });

    it("reloads revisions without an echo write and refresh awaits manual sync", async () => {
        const { data, set } = await seeded();
        await mount(data);
        const before = api.revision;
        await act(async () => { await seedCollections(data, { goalTrackers: [{ ...set.tracker, name: "Remote name" }], goals: set.goals, goalCheckIns: set.checkIns }); });
        await waitFor(() => expect(api.state.trackers[set.tracker.id].name).toBe("Remote name"));
        expect(api.revision).toBeGreaterThan(before);
        const apply = vi.spyOn(data, "applyGoalChanges");
        await act(async () => { await api.refreshGoals(); });
        expect((data as InMemoryDataAccess).syncCalls[(data as InMemoryDataAccess).syncCalls.length - 1]?.reason).toBe("manual");
        expect(apply).not.toHaveBeenCalled();
    });

    it("warns about invalid hydration rows and refuses a partial normalization write", async () => {
        const { data, set } = await seeded();
        const invalid = { ...set.tracker, id: "invalid", name: "" };
        vi.spyOn(data, "loadGoals").mockResolvedValue({ trackers: [set.tracker, invalid], goals: set.goals, checkIns: set.checkIns });
        const apply = vi.spyOn(data, "applyGoalChanges");
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        await mount(data);
        expect(Object.keys(api.state.trackers)).toEqual([set.tracker.id]);
        expect(apply).not.toHaveBeenCalled();
        await act(async () => {
            api.updateTracker(set.tracker.id, { name: "Valid edit" });
            await expect(api.persist()).rejects.toThrow("Invalid staged goals");
        });
        expect(warn).toHaveBeenCalled();
        expect(apply).not.toHaveBeenCalled();
    });

    it("treats local UI storage failures as nonfatal", async () => {
        const { data, set } = await seeded();
        await mount(data);
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Quota"); });
        await act(async () => { api.selectTracker(set.tracker.id); await api.persist(); });
        expect(api.state.ui.selectedTrackerId).toBe(set.tracker.id);
    });
});

describe("GoalContext staged batches", () => {
    const tracker = buildGoalTrackerFixture({ id: "tracker-staged" });
    const first = buildGoalFixture({ id: "goal-first", trackerId: tracker.id, title: "Old title", sortOrder: 0 });
    const second = buildGoalFixture({ id: "goal-second", trackerId: tracker.id, title: "Second", sortOrder: 1 });

    it("never deletes or overwrites a record a sync merged into the store while the screen stayed outdated", async () => {
        const { store, data } = await staging(snapshotOf([tracker], [first, second]), { stale: true });
        await mount(data);
        const remoteThird = buildGoalFixture({ id: "goal-third", trackerId: tracker.id, title: "From their Surface", notes: "Their notes", sortOrder: 2 });
        await store.update(STAGING_OWNER, record => mergePulledSnapshot(record, snapshotOf([tracker], [
            { ...first, title: "Their title" },
            second,
            remoteThird,
        ], [], STAGING_LATER), new Date(STAGING_LATER)).record);
        // The screen still holds the outdated copy: no reload ran.
        expect(api.state.goals[remoteThird.id]).toBeUndefined();
        expect(api.state.goals[first.id].title).toBe("Old title");

        await act(async () => {
            api.updateGoal(first.id, { notes: "Mine" });
            await api.persist();
        });

        const saved = await data.loadGoals();
        expect(saved.goals.find(row => row.id === remoteThird.id)).toEqual(remoteThird);
        expect(saved.goals.find(row => row.id === first.id)).toMatchObject({ title: "Their title", notes: "Mine" });
        expect(saved.goals.find(row => row.id === second.id)).toEqual(second);
    });

    it("patches only the edited field while a newer stored value of another field survives", async () => {
        const { store, data } = await staging(snapshotOf([tracker], [first, second]), { stale: true });
        await mount(data);
        await store.update(STAGING_OWNER, record => mergePulledSnapshot(record, snapshotOf([tracker], [
            { ...first, title: "Their title" },
            second,
        ], [], STAGING_LATER), new Date(STAGING_LATER)).record);
        expect(api.state.goals[first.id].title).toBe("Old title");

        const apply = vi.spyOn(data, "applyGoalChanges");
        await act(async () => {
            api.updateGoal(first.id, { notes: "My notes" });
            await api.persist();
        });

        expect(apply).toHaveBeenCalledTimes(1);
        const [batch] = apply.mock.calls[0];
        expect(Object.keys(batch.goals?.patch?.[0]?.fields ?? {}).sort()).toEqual(["notes", "updatedAt"]);
        const saved = await data.loadGoals();
        expect(saved.goals.find(row => row.id === first.id)).toMatchObject({ title: "Their title", notes: "My notes" });
    });

    it("reloads and drops a failed batch instead of resending it after the next revision bump", async () => {
        const { store, data } = await staging(snapshotOf([tracker], [first, second]), { failures: 1 });
        await mount(data);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const flaky = data as FlakyStagedDataAccess;

        await act(async () => { api.updateGoal(first.id, { notes: "Doomed" }); });
        await waitFor(() => expect(warn).toHaveBeenCalled());
        await waitFor(() => expect(api.state.goals[first.id].notes).toBe(""));
        expect(store.read(STAGING_OWNER).goals[first.id].notes).toBe("");
        expect(flaky.applied).toBe(0);

        // The store moves on, the revision bumps, and the discarded edit is gone.
        await act(async () => {
            await store.update(STAGING_OWNER, record => ({ ...record, pmMetaUpdatedAt: STAGING_LATER }));
        });
        await waitFor(() => expect(api.state.goals[first.id].notes).toBe(""));
        expect(flaky.applied).toBe(0);
        expect(store.read(STAGING_OWNER).goals[first.id].notes).toBe("");
        expect(pendingRecordKeys(store.read(STAGING_OWNER))).not.toContain(`goal:${first.id}`);
    });

    it("re-stamps only the reordered goals whose position changed", async () => {
        const third = buildGoalFixture({ id: "goal-third", trackerId: tracker.id, title: "Third", sortOrder: 2 });
        const fourth = buildGoalFixture({ id: "goal-fourth", trackerId: tracker.id, title: "Fourth", sortOrder: 3 });
        const { store, data, clock } = await staging(snapshotOf([tracker], [first, second, third, fourth]));
        await mount(data);
        const before = store.read(STAGING_OWNER).goalUpdatedAt;
        expect(before).toEqual({});

        clock.at = "2026-11-02T14:00:00.000Z";
        await act(async () => {
            api.reorderGoals(tracker.id, [second.id, first.id, third.id, fourth.id]);
            await api.persist();
        });

        const after = store.read(STAGING_OWNER);
        const movedStamp = after.goalUpdatedAt[first.id];
        expect(movedStamp).toBe(after.goalUpdatedAt[second.id]);
        expect(movedStamp).toBeTruthy();
        expect(Object.keys(after.goalUpdatedAt).sort()).toEqual([first.id, second.id].sort());
        expect(after.goals[first.id].updatedAt).toBe(movedStamp);
        expect(after.goals[second.id].updatedAt).toBe(movedStamp);
        // Unmoved goals keep their Edit time and their stored value.
        expect(after.goalUpdatedAt[third.id]).toBeUndefined();
        expect(after.goalUpdatedAt[fourth.id]).toBeUndefined();
        expect(after.goals[third.id]).toEqual(third);
        expect(after.goals[fourth.id]).toEqual(fourth);
        expect(after.goals[first.id].sortOrder).toBe(1);
        expect(after.goals[second.id].sortOrder).toBe(0);
    });

    it("deletes the replaced check-in id and patches the stored natural-key row in one batch", async () => {
        const { store, data } = await staging(snapshotOf([tracker], [first, second]), { stale: true });
        await mount(data);
        const stored = buildGoalCheckInFixture({
            id: "check-stored", goalId: first.id, periodStart: "2026-10-18", did: "Their row",
        });
        await store.update(STAGING_OWNER, record => mergePulledSnapshot(record, snapshotOf([tracker], [first, second], [
            stored,
        ], STAGING_LATER), new Date(STAGING_LATER)).record);
        // The screen never saw that row: its wizard draft is a fresh id.
        expect(Object.values(api.state.checkIns)).toEqual([]);

        const apply = vi.spyOn(data, "applyGoalChanges");
        await act(async () => {
            await api.saveCheckIns([buildGoalCheckInFixture({
                id: "check-draft", goalId: first.id, periodStart: "2026-10-18", did: "My row",
            })]);
        });

        expect(apply).toHaveBeenCalledTimes(1);
        const [batch] = apply.mock.calls[0];
        expect(batch.checkIns?.create ?? []).toEqual([]);
        expect(batch.checkIns?.patch?.map(change => change.id)).toEqual([stored.id]);
        expect(batch.checkIns?.delete).toEqual(["check-draft"]);
        const rows = Object.values(store.read(STAGING_OWNER).goalCheckIns)
            .filter(row => row.goalId === first.id && row.periodStart === "2026-10-18");
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: stored.id, did: "My row" });
    });

    it("stamps the built period as a tracker patch without touching other records", async () => {
        const checkIn = buildGoalCheckInFixture({ id: "check-built", goalId: first.id, periodStart: "2026-10-04" });
        const { store, data } = await staging(snapshotOf([tracker], [first, second], [checkIn]));
        await mount(data);
        const apply = vi.spyOn(data, "applyGoalChanges");

        await act(async () => { await api.stampBuiltPeriod(tracker.id, "2026-10-18"); });

        expect(apply).toHaveBeenCalledTimes(1);
        const [batch] = apply.mock.calls[0];
        expect(batch.trackers?.patch?.map(change => change.id)).toEqual([tracker.id]);
        expect(Object.keys(batch.trackers?.patch?.[0]?.fields ?? {}).sort()).toEqual(["lastBuiltPeriodStart", "updatedAt"]);
        expect(batch.trackers?.create ?? []).toEqual([]);
        expect(batch.goals).toEqual({ create: [], patch: [], delete: [] });
        expect(batch.checkIns).toEqual({ create: [], patch: [], delete: [] });
        expect(store.read(STAGING_OWNER).goalTrackers[tracker.id].lastBuiltPeriodStart).toBe("2026-10-18");
        expect(api.state.trackers[tracker.id].lastBuiltPeriodStart).toBe("2026-10-18");
    });

    it("leaves only the edited record pending after a single-record edit", async () => {
        const { store, data } = await staging(snapshotOf([tracker], [first, second]));
        await mount(data);
        expect(pendingRecordKeys(store.read(STAGING_OWNER))).toEqual(new Set());

        await act(async () => {
            api.updateGoal(first.id, { notes: "Only this one" });
            await api.persist();
        });

        expect(pendingRecordKeys(store.read(STAGING_OWNER))).toEqual(new Set([`goal:${first.id}`]));
        expect(store.read(STAGING_OWNER).goals[first.id].notes).toBe("Only this one");
        expect(store.read(STAGING_OWNER).goals[second.id]).toEqual(second);
    });
});

describe("GoalContext failed recovery", () => {
    it("rolls back to the last saved copy when the recovery read also fails", async () => {
        const data = new BrokenRecoveryGoalData(makeAppState());
        const { set } = await seeded(data);
        await mount(data);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const first = set.goals[0];
        const second = set.goals[1];
        vi.spyOn(data, "applyGoalChanges").mockImplementationOnce(async () => {
            // Only the recovery read that follows this failure fails.
            data.failNextLoads = 1;
            throw new Error("Unavailable");
        });

        await act(async () => { api.updateGoal(first.id, { notes: "Doomed" }); });
        // The failed edit leaves the screen even though no stored copy arrived.
        await waitFor(() => expect(api.state.goals[first.id].notes).toBe(""));
        expect(data.failNextLoads).toBe(0);
        expect(warn).toHaveBeenCalled();

        // A later edit sends only itself, never the failed note.
        const later = vi.mocked(data.applyGoalChanges);
        later.mockClear();
        await act(async () => {
            api.updateGoal(second.id, { notes: "Later" });
            await api.persist();
        });
        for (const [batch] of later.mock.calls) {
            expect((batch.goals?.patch ?? []).filter(change => change.id === first.id)).toEqual([]);
        }
        const saved = await data.loadGoals();
        expect(saved.goals.find(row => row.id === first.id)?.notes).toBe("");
        expect(saved.goals.find(row => row.id === second.id)?.notes).toBe("Later");
    });
});

describe("GoalContext check-in re-keying", () => {
    const local = buildGoalCheckInFixture({ id: "check-local", goalId: "goal-first", periodStart: "2026-10-18" });
    const stored = buildGoalCheckInFixture({ id: "check-stored", goalId: "goal-first", periodStart: "2026-10-18" });

    it("deletes the stored id when a delete names the screen's stale natural-key copy", () => {
        const changes = rekeyCheckIns(
            { create: [], patch: [], delete: ["check-local"] },
            { "check-stored": stored },
            { "check-local": local },
        );
        expect(changes.delete).toEqual(["check-stored"]);
        expect(changes.create).toEqual([]);
        expect(changes.patch).toEqual([]);
    });

    it("keeps a delete of an id the store still holds", () => {
        const changes = rekeyCheckIns(
            { create: [], patch: [], delete: ["check-local"] },
            { "check-local": local },
            { "check-local": local },
        );
        expect(changes.delete).toEqual(["check-local"]);
    });

    it("re-points a replaced draft create at the stored natural-key id", () => {
        const draft = buildGoalCheckInFixture({ id: "check-draft", goalId: "goal-first", periodStart: "2026-10-18", did: "Mine" });
        const changes = rekeyCheckIns(
            { create: [draft], patch: [], delete: [] },
            { "check-stored": stored },
            {},
        );
        expect(changes.create).toEqual([]);
        expect(changes.patch?.map(change => change.id)).toEqual(["check-stored"]);
        expect(changes.delete).toEqual(["check-draft"]);
    });
});

describe("Cadence change (F-006)", () => {
    const every4: CadenceProposal = { cadence: { kind: "every-n-weeks", weekday: 0, intervalWeeks: 4 }, cadenceAnchorAt: "2026-10-04" };
    function review(proposal: CadenceProposal, decide: (plan: ReturnType<typeof planCadenceRemap>) => CadenceDecisions = plan => keepAllRemaining(plan, { beforeFirst: {}, collisions: {} })) {
        const tracker = Object.values(api.state.trackers)[0];
        const plan = planCadenceRemap({ tracker, goals: Object.values(api.state.goals), checkIns: Object.values(api.state.checkIns), proposal });
        return { plan, change: { proposal, decisions: decide(plan), sourceSignature: plan.sourceSignature } };
    }

    it("saves a deliberate anchor with the Check-in remap and Built period reset in one write", async () => {
        const { data, set } = await seeded();
        await mount(data);
        await act(async () => { await api.stampBuiltPeriod(set.tracker.id, "2026-10-18"); });
        const apply = vi.spyOn(data, "applyGoalCadenceEdit");
        const changes = vi.spyOn(data, "applyGoalChanges");
        const { change } = review(every4);
        await act(async () => { await api.changeTrackerCadence(set.tracker.id, change); });
        expect(apply).toHaveBeenCalledTimes(1);
        expect(changes).not.toHaveBeenCalled();
        const stored = await data.loadGoals();
        expect(stored.trackers[0]).toMatchObject({ cadence: every4.cadence, cadenceAnchorAt: "2026-10-04", lastBuiltPeriodStart: null });
        expect(stored.checkIns.map(row => row.id).sort()).toEqual(["check-1", "check-3", "check-achieved", "check-metric"]);
        expect(stored.checkIns.find(row => row.id === "check-metric")!.periodStart).toBe("2026-10-04");
        expect(stored.checkIns.find(row => row.id === "check-1")!.did).toContain("Reviewed the spec");
        expect(api.state.trackers[set.tracker.id].lastBuiltPeriodStart).toBeNull();
        expect(Object.keys(api.state.checkIns)).toHaveLength(4);
    });

    it("rejects a non-occurrence anchor, an unresolved review, and a review of changed Check-ins", async () => {
        const { data, set } = await seeded();
        await mount(data);
        const before = await data.loadGoals();
        const bad = { proposal: { ...every4, cadenceAnchorAt: "2026-10-05" as const }, decisions: { beforeFirst: {}, collisions: {} }, sourceSignature: "" };
        await act(async () => { await expect(api.changeTrackerCadence(set.tracker.id, bad)).rejects.toThrow(RangeError); });
        const unresolved = review(every4, () => ({ beforeFirst: {}, collisions: {} }));
        await act(async () => { await expect(api.changeTrackerCadence(set.tracker.id, unresolved.change)).rejects.toThrow(CadenceReviewError); });
        const staleReview = review(every4);
        await act(async () => { await expect(api.changeTrackerCadence(set.tracker.id, { ...staleReview.change, sourceSignature: "old" })).rejects.toThrow("Review the change again"); });
        expect(await data.loadGoals()).toEqual(before);
    });

    it("leaves the tracker and Check-ins in place when the save fails", async () => {
        class FailingCadence extends InMemoryDataAccess {
            override async applyGoalCadenceEdit(_edit: GoalCadenceEdit): Promise<void> { throw new Error("Storage full"); }
        }
        const { data, set } = await seeded(new FailingCadence(makeAppState()));
        await mount(data);
        const before = await data.loadGoals();
        const { change } = review(every4);
        await act(async () => { await expect(api.changeTrackerCadence(set.tracker.id, change)).rejects.toThrow("Storage full"); });
        expect(await data.loadGoals()).toEqual(before);
        expect(api.state.trackers[set.tracker.id]).toEqual(before.trackers[0]);
        expect(Object.values(api.state.checkIns)).toHaveLength(before.checkIns.length);
        expect(() => api.updateTracker(set.tracker.id, { lastBuiltPeriodStart: null } as never)).toThrow("Use stampBuiltPeriod");
    });
});
