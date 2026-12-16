import { emptyPMRecords } from "../lib/data/staging/types";
import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import type { DataAccess, SyncExecutor, SyncOptions, SyncResult } from "../lib/data/DataAccess";
import { StagedDataAccess } from "../lib/data/StagedDataAccess";
import { LocalStagingStore } from "../lib/data/staging/LocalStagingStore";
import type { StagedOwnerRecord, SyncSnapshot } from "../lib/data/staging/types";
import { canonicalizeTimestampFields, nowTimestamp, VALUE_TIMESTAMP_FIELDS } from "../lib/data/sync/timestamps";
import { pendingRecordKeys } from "../lib/data/sync/merge";
import { makeAppState } from "../test/mockTauri";
import { DataProvider } from "./DataContext";
import { PET_UI_STORAGE_KEY, PetProvider, usePets } from "./PetContext";
import { SyncProvider } from "./SyncContext";
import { TauriCloseProvider } from "./TauriCloseContext";
import { seedCollections } from "../test/seedCollections";
import type {
    PetFixation, PetNapRecord, PetNotableEvent, PetProfile, PetScheduleItem, PetTrainingSkill, PetWeightEntry,
} from "./types";

const OWNER = "owner-pets";
const T0 = "2026-09-20T12:00:00.000Z";
/** Seeded rows carry an earlier Edit time than anything the screen writes. */
const SEED_NOW = "2026-09-20T12:00:00.000Z";
/** Staged writes from the screen (and the other Surface) are pinned. */
const STAGED_NOW = "2026-09-20T12:05:00.000Z";
const SEED_STAMP = nowTimestamp(new Date(SEED_NOW));
const STAGED_STAMP = nowTimestamp(new Date(STAGED_NOW));

const profile: PetProfile = { id: "profile", name: "Mochi", birthDate: "2026-03-14", createdAt: T0, updatedAt: T0 };
const schedule: PetScheduleItem = { id: "schedule", activityType: "potty", label: "Potty", flexibility: "flexible", priority: 0, recurrence: { mode: "interval", minMinutes: 30, maxMinutes: 60 }, isActive: true, createdAt: T0, updatedAt: T0 };
const secondSchedule: PetScheduleItem = { ...schedule, id: "schedule-2", label: "Evening walk", activityType: "playtime" };
const nap: PetNapRecord = { id: "nap", start: T0, end: null, createdAt: T0, updatedAt: T0 };
const weight: PetWeightEntry = { id: "weight", timestamp: T0, weight: 12.5, createdAt: T0, updatedAt: T0 };
const skill: PetTrainingSkill = { id: "skill", label: "Sit", notes: "", status: "introduced", resolvedAt: null, createdAt: T0, updatedAt: T0 };
const fixation: PetFixation = { id: "fixation", label: "Shoes", notes: "", resolvedAt: null, resolutionNote: "", createdAt: T0, updatedAt: T0 };
const notableEvent: PetNotableEvent = { id: "event", title: "First walk", notes: "", timestamp: T0, createdAt: T0, updatedAt: T0 };

function Probe() {
    const pets = usePets();
    const scheduleItems = Object.values(pets.state.scheduleItems);
    const first = scheduleItems[0];
    return <div>
        <span data-testid="profile">{pets.state.profile?.name ?? "none"}</span>
        <span data-testid="counts">{[pets.state.scheduleItems,
            pets.state.naps, pets.state.weights, pets.state.trainingSkills,
            pets.state.fixations, pets.state.notableEvents,
        ].map((group) => Object.keys(group).length).join(",")}</span>
        <span data-testid="tab">{pets.state.ui.activeTab}</span>
        <span data-testid="schedule-label">{first?.label ?? ""}</span>
        <button onClick={() => pets.setProfile({ ...profile, name: "Nori", updatedAt: "2026-09-20T13:00:00.000Z" })}>rename</button>
        <button onClick={() => pets.setActiveTab("timeline")}>timeline</button>
        <button onClick={() => {
            if (!first) return;
            pets.setScheduleItems(scheduleItems.map((item) => item.id === first.id
                ? { ...item, label: `${item.label}!`, updatedAt: "2026-09-20T13:00:00.000Z" }
                : item));
        }}>edit-schedule</button>
        <button onClick={() => {
            const second = scheduleItems.find((item) => item.id === "schedule-2");
            if (!second) return;
            pets.setScheduleItems(scheduleItems.map((item) => item.id === second.id
                ? { ...item, label: "Second!", updatedAt: "2026-09-20T13:00:00.000Z" }
                : item));
        }}>edit-second-schedule</button>
        <button onClick={() => pets.setScheduleItems([
            ...scheduleItems,
            { ...schedule, id: "schedule-new", label: "New", createdAt: T0, updatedAt: T0 },
        ])}>add-schedule</button>
        <button onClick={() => pets.setScheduleItems([
            ...scheduleItems,
            { ...schedule, id: "schedule-new", label: "Edited", createdAt: T0, updatedAt: T0 },
        ])}>edit-created-schedule</button>
    </div>;
}

function wrap(data: DataAccess, children: React.ReactNode) {
    return <TauriCloseProvider><DataProvider dataAccess={data}><SyncProvider ownerId={OWNER}>
        <PetProvider>{children}</PetProvider>
    </SyncProvider></DataProvider></TauriCloseProvider>;
}

async function seed(data: DataAccess) {
    await Promise.all([
        data.savePetProfile(profile), seedCollections(data, { petSchedule: [schedule] }), seedCollections(data, { petNaps: [nap] }),
        seedCollections(data, { petWeights: [weight] }), seedCollections(data, { petTrainingSkills: [skill] }), seedCollections(data, { petFixations: [fixation] }),
        seedCollections(data, { petNotableEvents: [notableEvent] }),
    ]);
}

/** A staged data layer whose writes all share one deterministic Edit time. */
function stagedData(store: LocalStagingStore, now = STAGED_NOW): StagedDataAccess {
    const executor: SyncExecutor = {
        sync: async () => ({ state: makeAppState(), pmState: null, pendingCount: 0, initialized: true, unsynced: [], completionPending: false }),
    };
    return new StagedDataAccess(OWNER, store, executor, { now: () => new Date(now) });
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

interface Deferred<T> {
    promise: Promise<T>;
    resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => { resolve = res; });
    return { promise, resolve };
}

/** Holds bootstrap initialization open so a test can edit before the first sync. */
class GatedInitPetData extends InMemoryDataAccess {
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
    mergeSchedule(row: PetScheduleItem): void {
        this.store.petScheduleItems = [...this.store.petScheduleItems.filter((item) => item.id !== row.id), row];
        this.notify("external");
    }
}

/** Makes the read after a failed batch reject, like an offline reload. */
class BrokenPetRecoveryData extends InMemoryDataAccess {
    failScheduleLoads = false;

    override async loadPetScheduleItems(): Promise<PetScheduleItem[]> {
        if (this.failScheduleLoads) throw new Error("offline");
        return super.loadPetScheduleItems();
    }
}

beforeEach(() => localStorage.clear());

describe("PetContext", () => {
    it("guards the hook outside its provider", () => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(() => render(<Probe />)).toThrow("usePets must be inside provider");
        consoleError.mockRestore();
    });

    it("hydrates all seven groups, stages edits, and keeps the active tab device-local", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seed(data);
        localStorage.setItem(PET_UI_STORAGE_KEY, JSON.stringify({ ui: { activeTab: "training" } }));
        const profileSave = vi.spyOn(data, "savePetProfile");
        const collectionSave = vi.spyOn(data, "applyPetCollectionChanges");
        render(wrap(data, <Probe />));

        await waitFor(() => expect(screen.getByTestId("profile")).toHaveTextContent("Mochi"));
        expect(screen.getByTestId("counts")).toHaveTextContent("1,1,1,1,1,1");
        expect(screen.getByTestId("tab")).toHaveTextContent("training");
        profileSave.mockClear();

        await act(async () => screen.getByText("rename").click());
        await waitFor(() => expect(profileSave).toHaveBeenCalledWith(expect.objectContaining({ name: "Nori" })));
        expect(profileSave).toHaveBeenCalledTimes(1);
        // The profile keeps its whole-value save; no collection batch travels.
        expect(collectionSave).not.toHaveBeenCalled();

        const pendingBeforeTabChange = data.pendingCount();
        await act(async () => screen.getByText("timeline").click());
        await waitFor(() => expect(JSON.parse(localStorage.getItem(PET_UI_STORAGE_KEY)!).ui.activeTab).toBe("timeline"));
        expect(data.pendingCount()).toBe(pendingBeforeTabChange);
        expect(profileSave).toHaveBeenCalledTimes(1);
        expect(collectionSave).not.toHaveBeenCalled();
        expect(data.store).not.toHaveProperty("ui");
    });

    it("reloads revision changes without sending a batch for the reloaded rows and drops malformed loaded rows", async () => {
        class UntrustedPetData extends InMemoryDataAccess {
            override async loadPetTrainingSkills(): Promise<PetTrainingSkill[]> {
                return [skill, { ...skill, id: "bad", status: "unknown" } as unknown as PetTrainingSkill];
            }
        }
        const data = new UntrustedPetData(makeAppState());
        await seed(data);
        const collectionSave = vi.spyOn(data, "applyPetCollectionChanges");
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("profile")).toHaveTextContent("Mochi"));
        collectionSave.mockClear();

        await data.savePetProfile({ ...profile, name: "Remote Mochi", updatedAt: "2026-09-20T14:00:00.000Z" });
        await waitFor(() => expect(screen.getByTestId("profile")).toHaveTextContent("Remote Mochi"));
        // Reloading the read-back rows never stages them again.
        expect(collectionSave).not.toHaveBeenCalled();
    });

    it("patches only the edited field and leaves a newer stored field alone", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedCollections(stagedData(store, SEED_NOW), { petSchedule: [schedule, secondSchedule] });
        await markSynced(store);
        expect(store.read(OWNER).petScheduleUpdatedAt.schedule).toBe(SEED_STAMP);
        expect(store.read(OWNER).petScheduleUpdatedAt["schedule-2"]).toBe(SEED_STAMP);

        const data = stagedData(store);
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("counts")).toHaveTextContent("2,0,0,0,0,0"));

        // Hold the reload that follows the other Surface's write, so this screen
        // keeps its older copy of the record while the user edits it.
        const gate = deferred<boolean>();
        const originalLoad = data.loadPetScheduleItems.bind(data);
        const load = vi.spyOn(data, "loadPetScheduleItems").mockImplementation(async () => {
            await gate.promise;
            return originalLoad();
        });
        await stagedData(store).applyPetCollectionChanges("schedule", {
            patch: [{ id: "schedule", fields: { priority: 9 }, base: schedule }],
        });
        await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

        const apply = vi.spyOn(data, "applyPetCollectionChanges");
        await act(async () => screen.getByText("edit-schedule").click());
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

        const changes = apply.mock.calls[0][1];
        expect(changes.delete).toEqual([]);
        expect(changes.create).toEqual([]);
        expect(changes.patch).toHaveLength(1);
        expect(changes.patch?.[0].id).toBe("schedule");
        // Only the field the user changed travels; the newer stored priority is
        // left alone and survives the patch.
        expect(changes.patch?.[0].fields).toEqual({ label: "Potty!", updatedAt: "2026-09-20T13:00:00.000Z" });

        await act(async () => { gate.resolve(true); });
        await waitFor(() => expect(screen.getByTestId("schedule-label").textContent).toBe("Potty!"));

        const record = store.read(OWNER);
        expect(record.petScheduleItems.schedule).toEqual({
            ...canonicalizeTimestampFields(schedule, VALUE_TIMESTAMP_FIELDS.petSchedule),
            label: "Potty!",
            priority: 9,
            updatedAt: STAGED_STAMP,
        });
        // The untouched record keeps its own Edit time.
        expect(record.petScheduleUpdatedAt["schedule-2"]).toBe(SEED_STAMP);
        // Exactly the edited record is pending in the staging store.
        expect([...pendingRecordKeys(record)]).toEqual(["petSchedule:schedule"]);
    });

    it("keeps a record merged in while a batch is in flight", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedCollections(stagedData(store, SEED_NOW), { petSchedule: [schedule, secondSchedule] });
        await markSynced(store);

        const data = stagedData(store);
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("counts")).toHaveTextContent("2,0,0,0,0,0"));

        // Hold the first batch's write so the screen's copy goes stale while it
        // settles. Later writes (the other Surface's) pass straight through.
        const gate = deferred<boolean>();
        const originalUpdate = store.update.bind(store);
        let writes = 0;
        vi.spyOn(store, "update").mockImplementation(async (...args) => {
            writes += 1;
            if (writes === 1) await gate.promise;
            return originalUpdate(...args);
        });
        const apply = vi.spyOn(data, "applyPetCollectionChanges");

        await act(async () => screen.getByText("edit-schedule").click());
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

        // Another Surface merges a third item into the same store meanwhile.
        const merged: PetScheduleItem = { ...schedule, id: "schedule-3", label: "Night potty" };
        await stagedData(store).applyPetCollectionChanges("schedule", { create: [merged] });

        // A second edit lands while the first batch is still in flight: it waits
        // for that batch to settle instead of diffing against a stale copy.
        await act(async () => screen.getByText("edit-schedule").click());
        expect(apply).toHaveBeenCalledTimes(1);

        await act(async () => { gate.resolve(true); });
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
        const second = apply.mock.calls[1][1];
        expect(second.delete).toEqual([]);
        expect(second.patch?.map((change) => change.id)).toEqual(["schedule"]);

        // The record the screen never saw is neither deleted nor overwritten.
        const record = store.read(OWNER);
        expect(record.petScheduleItems["schedule-3"]).toEqual({
            ...canonicalizeTimestampFields(merged, VALUE_TIMESTAMP_FIELDS.petSchedule),
            updatedAt: STAGED_STAMP,
        });
        await waitFor(() => expect(screen.getByTestId("counts")).toHaveTextContent("3,0,0,0,0,0"));
    });

    it("reloads after a failed batch and never resends the dropped edit", async () => {
        const store = new LocalStagingStore(window.localStorage);
        await seedCollections(stagedData(store, SEED_NOW), { petSchedule: [schedule, secondSchedule] });
        await markSynced(store);

        const data = stagedData(store);
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("counts")).toHaveTextContent("2,0,0,0,0,0"));

        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const apply = vi.spyOn(data, "applyPetCollectionChanges")
            .mockRejectedValueOnce(new Error("storage full"));

        await act(async () => screen.getByText("edit-schedule").click());
        // The failed edit is discarded by the reload that follows.
        await waitFor(() => expect(screen.getByTestId("schedule-label").textContent).toBe("Potty"));
        expect(apply).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith("[Pet] failed to persist scheduleItems", expect.any(Error));
        expect(store.read(OWNER).petScheduleItems.schedule.label).toBe("Potty");

        // A later revision bump does not resend the failed edit.
        const revision = store.read(OWNER).revision;
        await act(async () => { await store.update(OWNER, (current) => ({ ...current, pmMetaUpdatedAt: STAGED_NOW })); });
        await act(async () => undefined);
        expect(store.read(OWNER).revision).toBe(revision + 1);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(store.read(OWNER).petScheduleItems.schedule.label).toBe("Potty");
        warn.mockRestore();
    });

    it("flushes a profile edit made before bootstrap instead of reloading it away", async () => {
        const data = new GatedInitPetData(makeAppState());
        await seed(data);
        const profileSave = vi.spyOn(data, "savePetProfile");
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("profile")).toHaveTextContent("Mochi"));
        expect(data.bootstrapped).toBe(false);

        await act(async () => screen.getByText("rename").click());
        expect(screen.getByTestId("profile")).toHaveTextContent("Nori");
        expect(profileSave).not.toHaveBeenCalled();

        // Another Surface's store write bumps the revision before initialization.
        await act(async () => { data.mergeSchedule(secondSchedule); });
        expect(screen.getByTestId("profile")).toHaveTextContent("Nori");
        expect(profileSave).not.toHaveBeenCalled();

        await act(async () => { data.release(); await data.released; });
        await waitFor(() => expect(screen.getByTestId("counts")).toHaveTextContent("2,1,1,1,1,1"));
        expect(screen.getByTestId("profile")).toHaveTextContent("Nori");
        expect(profileSave).toHaveBeenCalledTimes(1);
        expect((await data.loadPetProfile())?.name).toBe("Nori");
    });

    it("rolls a failed batch back to the last saved value when the recovery read rejects", async () => {
        const data = new BrokenPetRecoveryData(makeAppState());
        await seed(data);
        await seedCollections(data, { petSchedule: [secondSchedule] });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const apply = vi.spyOn(data, "applyPetCollectionChanges").mockImplementationOnce(async () => {
            data.failScheduleLoads = true;
            throw new Error("storage full");
        });
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("counts")).toHaveTextContent("2,1,1,1,1,1"));

        await act(async () => screen.getByText("edit-schedule").click());
        await waitFor(() => expect(warn).toHaveBeenCalledWith("[Pet] failed to reload", expect.any(Error)));
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        // The failed edit is gone from the screen even though no stored copy arrived.
        expect(screen.getByTestId("schedule-label")).toHaveTextContent("Potty");
        expect(warn).toHaveBeenCalledWith("[Pet] failed to persist scheduleItems", expect.any(Error));
        expect(apply).toHaveBeenCalledTimes(1);

        data.failScheduleLoads = false;
        // A later edit of an unrelated record carries only itself.
        await act(async () => screen.getByText("edit-second-schedule").click());
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
        const changes = apply.mock.calls[1][1];
        expect(changes.create).toEqual([]);
        expect(changes.delete).toEqual([]);
        expect(changes.patch?.map((change) => change.id)).toEqual(["schedule-2"]);
        expect((await data.loadPetScheduleItems()).find((row) => row.id === "schedule")?.label).toBe("Potty");
        warn.mockRestore();
    });

    it("does not recreate a failed create when that record is edited afterwards", async () => {
        const data = new BrokenPetRecoveryData(makeAppState());
        await seed(data);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const apply = vi.spyOn(data, "applyPetCollectionChanges").mockImplementationOnce(async () => {
            data.failScheduleLoads = true;
            throw new Error("storage full");
        });
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("schedule-label")).toHaveTextContent("Potty"));

        await act(async () => screen.getByText("add-schedule").click());
        await waitFor(() => expect(warn).toHaveBeenCalledWith("[Pet] failed to reload", expect.any(Error)));
        expect(apply).toHaveBeenCalledTimes(1);

        data.failScheduleLoads = false;
        // A stale edit of the record whose create failed is not sent again.
        await act(async () => screen.getByText("edit-created-schedule").click());
        await act(async () => { await Promise.resolve(); });
        expect(apply).toHaveBeenCalledTimes(1);
        expect((await data.loadPetScheduleItems()).some((row) => row.id === "schedule-new")).toBe(false);
        warn.mockRestore();
    });
});
