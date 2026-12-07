import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
    PetFixation, PetNapRecord, PetNotableEvent, PetProfile, PetScheduleItem,
    PetTrainingSkill, PetWeightEntry,
} from "./types";
import { diffRecords } from "../lib/data/recordChanges";
import type { RecordChanges } from "../lib/data/recordChanges";
import type { DataAccess, PetCollectionRecord } from "../lib/data/DataAccess";
import { useData } from "./DataContext";
import { useSync } from "./SyncContext";

export type PetTabId = "today" | "training" | "fixations" | "timeline";
export const PET_UI_STORAGE_KEY = "pet_state_v1";

export interface PetState {
    profile: PetProfile | null;
    scheduleItems: Record<string, PetScheduleItem>;
    naps: Record<string, PetNapRecord>;
    weights: Record<string, PetWeightEntry>;
    trainingSkills: Record<string, PetTrainingSkill>;
    fixations: Record<string, PetFixation>;
    notableEvents: Record<string, PetNotableEvent>;
    ui: { activeTab: PetTabId };
}

export interface PetContextValue {
    state: PetState;
    hydrated: boolean;
    setProfile(value: PetProfile | null): void;
    setScheduleItems(value: PetScheduleItem[]): void;
    setNaps(value: PetNapRecord[]): void;
    setWeights(value: PetWeightEntry[]): void;
    setTrainingSkills(value: PetTrainingSkill[]): void;
    setFixations(value: PetFixation[]): void;
    setNotableEvents(value: PetNotableEvent[]): void;
    setActiveTab(value: PetTabId): void;
    refreshPets(): Promise<void>;
    now(): Date;
    uuid(): string;
}

const TABS: readonly PetTabId[] = ["today", "training", "fixations", "timeline"];
const PetContext = createContext<PetContextValue | undefined>(undefined);

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function rows<T extends { id: string }>(input: unknown, check?: (value: Record<string, unknown>) => boolean): Record<string, T> {
    const result: Record<string, T> = {};
    if (!Array.isArray(input)) return result;
    for (const value of input) {
        if (!isRecord(value) || typeof value.id !== "string" || !value.id) continue;
        if (check && !check(value)) continue;
        result[value.id] = value as unknown as T;
    }
    return result;
}

const text = (value: Record<string, unknown>, ...keys: string[]) => keys.every((key) => typeof value[key] === "string");
const activityType = (value: unknown) => value === "potty" || value === "training" || value === "playtime" || value === "feeding";
const scheduleCheck = (value: Record<string, unknown>) => {
    const recurrence = value.recurrence;
    return activityType(value.activityType) && text(value, "label", "createdAt", "updatedAt") &&
        (value.flexibility === "fixed" || value.flexibility === "flexible") &&
        typeof value.priority === "number" && Number.isFinite(value.priority) && typeof value.isActive === "boolean" &&
        isRecord(recurrence) && (
            (recurrence.mode === "fixed-time" && typeof recurrence.time === "string" && Number.isFinite(recurrence.startMinutes) && Number.isFinite(recurrence.endMinutes)) ||
            (recurrence.mode === "interval" && Number.isFinite(recurrence.minMinutes) && Number.isFinite(recurrence.maxMinutes))
        );
};
const napCheck = (value: Record<string, unknown>) => text(value, "start", "createdAt", "updatedAt") && (value.end === null || typeof value.end === "string");
const weightCheck = (value: Record<string, unknown>) => text(value, "timestamp", "createdAt", "updatedAt") && typeof value.weight === "number" && Number.isFinite(value.weight);
const skillCheck = (value: Record<string, unknown>) => text(value, "label", "notes", "createdAt", "updatedAt") &&
    (value.status === "introduced" || value.status === "progressing" || value.status === "reliable") &&
    (value.resolvedAt === null || typeof value.resolvedAt === "string");
const fixationCheck = (value: Record<string, unknown>) => text(value, "label", "notes", "resolutionNote", "createdAt", "updatedAt") && (value.resolvedAt === null || typeof value.resolvedAt === "string");
const eventCheck = (value: Record<string, unknown>) => text(value, "title", "notes", "timestamp", "createdAt", "updatedAt");

function validProfile(value: unknown): PetProfile | null {
    return isRecord(value) && typeof value.id === "string" && typeof value.name === "string" &&
        typeof value.birthDate === "string" && typeof value.createdAt === "string" && typeof value.updatedAt === "string"
        ? value as unknown as PetProfile : null;
}

function defaultState(activeTab: PetTabId = "today"): PetState {
    return { profile: null, scheduleItems: {}, naps: {}, weights: {}, trainingSkills: {}, fixations: {}, notableEvents: {}, ui: { activeTab } };
}

function serverSlice(state: PetState) {
    return {
        profile: state.profile,
        scheduleItems: Object.values(state.scheduleItems),
        naps: Object.values(state.naps),
        weights: Object.values(state.weights),
        trainingSkills: Object.values(state.trainingSkills),
        fixations: Object.values(state.fixations),
        notableEvents: Object.values(state.notableEvents),
    };
}

function normalizeTab(value: unknown): PetTabId {
    const candidate = isRecord(value) && isRecord(value.ui) ? value.ui.activeTab : isRecord(value) ? value.activeTab : undefined;
    return TABS.includes(candidate as PetTabId) ? candidate as PetTabId : "today";
}

function localTab(): PetTabId {
    try {
        const raw = typeof window === "undefined" ? null : window.localStorage.getItem(PET_UI_STORAGE_KEY);
        return normalizeTab(raw ? JSON.parse(raw) : null);
    } catch { return "today"; }
}

function randomUuid(): string {
    try { return globalThis.crypto?.randomUUID?.() ?? fallbackUuid(); } catch { return fallbackUuid(); }
}
function fallbackUuid(): string {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
}

/** The six id-keyed record maps this screen stages. */
interface PetCollections {
    scheduleItems: Record<string, PetScheduleItem>;
    naps: Record<string, PetNapRecord>;
    weights: Record<string, PetWeightEntry>;
    trainingSkills: Record<string, PetTrainingSkill>;
    fixations: Record<string, PetFixation>;
    notableEvents: Record<string, PetNotableEvent>;
}

type PetCollectionKey = keyof PetCollections;

const COLLECTION_KEYS: readonly PetCollectionKey[] = [
    "scheduleItems", "naps", "weights", "trainingSkills", "fixations", "notableEvents",
];

function collectionsOf(state: PetState): PetCollections {
    return {
        scheduleItems: state.scheduleItems,
        naps: state.naps,
        weights: state.weights,
        trainingSkills: state.trainingSkills,
        fixations: state.fixations,
        notableEvents: state.notableEvents,
    };
}

/** Writes one collection's batch through the data layer's matching apply method. */
function applyCollection(
    data: DataAccess,
    key: PetCollectionKey,
    changes: RecordChanges<PetCollectionRecord>,
): Promise<void> {
    switch (key) {
        case "scheduleItems": return data.applyPetCollectionChanges("schedule", changes as RecordChanges<PetScheduleItem>);
        case "naps": return data.applyPetCollectionChanges("nap", changes as RecordChanges<PetNapRecord>);
        case "weights": return data.applyPetCollectionChanges("weight", changes as RecordChanges<PetWeightEntry>);
        case "trainingSkills": return data.applyPetCollectionChanges("trainingSkill", changes as RecordChanges<PetTrainingSkill>);
        case "fixations": return data.applyPetCollectionChanges("fixation", changes as RecordChanges<PetFixation>);
        case "notableEvents": return data.applyPetCollectionChanges("notableEvent", changes as RecordChanges<PetNotableEvent>);
    }
}

function isEmptyChanges(changes: RecordChanges<{ id: string }>): boolean {
    return (changes.create?.length ?? 0) === 0 &&
        (changes.patch?.length ?? 0) === 0 &&
        (changes.delete?.length ?? 0) === 0;
}

function sameValue(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Owner-scoped pet records state. Every save diffs the screen's copy against the
 * last saved (or reloaded) copy and sends one `apply*Changes` batch per changed
 * collection, so a stale screen can neither delete records it has not seen nor
 * overwrite fields it did not change. The profile stays a whole-value save.
 * Reloads are deferred only while a batch is in flight.
 */
export const PetProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const data = useData();
    const { initialized, revision, sync } = useSync();
    const [state, setState] = useState<PetState>(() => defaultState(localTab()));
    const [activeTab, setActiveTabState] = useState<PetTabId>(() => localTab());
    const [hydrated, setHydrated] = useState(false);
    const stateRef = useRef(state);
    /** Collections as last read from or written to the data layer. */
    const lastSaved = useRef<PetCollections | null>(null);
    const lastSavedProfile = useRef<PetProfile | null>(null);
    const profileInFlight = useRef(false);
    const inFlight = useRef<Set<PetCollectionKey>>(new Set());
    /** Blocks new flushes while a failed batch's recovery reload runs. */
    const recovering = useRef(false);
    /** Records whose create failed, so a stale edit cannot recreate them. */
    const discardedCreates = useRef<Partial<Record<PetCollectionKey, Set<string>>>>({});
    const reloadRequested = useRef(false);
    const reloadStarted = useRef(false);
    /** Bumped by every local edit and every batch start/settle; invalidates an in-flight read. */
    const epoch = useRef(0);
    const reloadedRevision = useRef(revision);
    const settleRef = useRef<() => void>(() => undefined);

    useLayoutEffect(() => { stateRef.current = state; }, [state]);

    const load = useCallback(async (): Promise<PetState> => {
        const [profile, schedule, naps, weights, skills, fixations, events] = await Promise.all([
            data.loadPetProfile(), data.loadPetScheduleItems(), data.loadPetNapRecords(), data.loadPetWeightEntries(),
            data.loadPetTrainingSkills(), data.loadPetFixations(), data.loadPetNotableEvents(),
        ]);
        return {
            profile: validProfile(profile), scheduleItems: rows<PetScheduleItem>(schedule, scheduleCheck), naps: rows<PetNapRecord>(naps, napCheck),
            weights: rows<PetWeightEntry>(weights, weightCheck), trainingSkills: rows<PetTrainingSkill>(skills, skillCheck),
            fixations: rows<PetFixation>(fixations, fixationCheck), notableEvents: rows<PetNotableEvent>(events, eventCheck),
            ui: stateRef.current.ui,
        };
    }, [data]);

    useEffect(() => {
        let cancelled = false;
        void load().then((loaded) => {
            if (cancelled) return;
            loaded.ui.activeTab = activeTab;
            lastSaved.current = collectionsOf(loaded);
            lastSavedProfile.current = loaded.profile;
            setState(loaded);
            setHydrated(true);
        }).catch((error) => {
            console.warn("[Pet] failed to hydrate", error);
            if (cancelled) return;
            const empty = defaultState(activeTab);
            lastSaved.current = collectionsOf(empty);
            lastSavedProfile.current = empty.profile;
            setHydrated(true);
        });
        return () => { cancelled = true; };
    }, [load]);

    /** Reads everything back from the data layer and adopts it as the saved copy. */
    const reload = useCallback(async () => {
        if (reloadStarted.current) return;
        reloadStarted.current = true;
        try {
            reloadRequested.current = false;
            const startedAt = epoch.current;
            let loaded: PetState;
            try {
                loaded = await load();
            } catch (error) {
                console.warn("[Pet] failed to reload", error);
                return;
            }
            // A local edit or a batch started or settled while the read was
            // open: that data is newer than this snapshot, so keep it and
            // reload again.
            if (epoch.current !== startedAt) {
                reloadRequested.current = true;
                return;
            }
            loaded.ui.activeTab = activeTab;
            lastSaved.current = collectionsOf(loaded);
            lastSavedProfile.current = loaded.profile;
            if (sameValue(serverSlice(stateRef.current), serverSlice(loaded))) return;
            setState(loaded);
        } finally {
            reloadStarted.current = false;
            if (reloadRequested.current) settleRef.current();
        }
    }, [load]);

    /**
     * Sends one batch per changed collection (and the profile's whole value).
     * Batches run one at a time so `lastSaved` always advances from the copy the
     * next diff is computed against.
     */
    const saveChanged = useCallback(() => {
        if (!hydrated || !initialized || recovering.current) return;
        const current = stateRef.current;

        if (!profileInFlight.current && !sameValue(current.profile, lastSavedProfile.current)) {
            const sentProfile = current.profile;
            profileInFlight.current = true;
            epoch.current += 1;
            void data.savePetProfile(sentProfile).then(() => {
                lastSavedProfile.current = sentProfile;
                reloadRequested.current = true;
            }).catch(async (error) => {
                console.warn("[Pet] failed to persist profile", error);
                // Drop the failed profile edit from the screen synchronously;
                // the recovery read may fail or return nothing.
                const restored = lastSavedProfile.current;
                stateRef.current = { ...stateRef.current, profile: restored };
                setState(stateRef.current);
                recovering.current = true;
                try {
                    await reload();
                } finally {
                    recovering.current = false;
                }
            }).finally(() => {
                profileInFlight.current = false;
                epoch.current += 1;
                settleRef.current();
            });
        }

        if (profileInFlight.current) return;
        for (const key of COLLECTION_KEYS) {
            if (inFlight.current.has(key)) continue;
            const previous: Record<string, PetCollectionRecord> = lastSaved.current?.[key] ?? {};
            const next: Record<string, PetCollectionRecord> = current[key];
            const changes = diffRecords(previous, next);
            const discarded = discardedCreates.current[key];
            if (discarded) {
                changes.create = (changes.create ?? []).filter((row) => !discarded.has(row.id));
            }
            if (isEmptyChanges(changes)) continue;
            // The copy this batch was computed from; only adopted once it lands.
            const sent = current[key];
            inFlight.current.add(key);
            epoch.current += 1;
            void applyCollection(data, key, changes).then(() => {
                lastSaved.current = { ...(lastSaved.current ?? collectionsOf(current)), [key]: sent } as PetCollections;
                reloadRequested.current = true;
            }).catch(async (error) => {
                console.warn(`[Pet] failed to persist ${key}`, error);
                // A create that failed must never come back through a stale edit.
                if (changes.create?.length) {
                    const set = discardedCreates.current[key] ?? (discardedCreates.current[key] = new Set());
                    for (const row of changes.create) set.add(row.id);
                }
                // Roll the failed collection back to the last saved copy now; the
                // recovery read may fail or return nothing.
                const baseline = lastSaved.current?.[key] ?? {};
                const rolledBack = { ...stateRef.current, [key]: baseline } as PetState;
                stateRef.current = rolledBack;
                setState(rolledBack);
                recovering.current = true;
                try {
                    await reload();
                } finally {
                    recovering.current = false;
                }
            }).finally(() => {
                inFlight.current.delete(key);
                epoch.current += 1;
                settleRef.current();
            });
        }
    }, [data, hydrated, initialized, reload]);

    /**
     * Settles the context: picks up edits deferred behind an in-flight batch and
     * runs the reload a revision bump or a finished save asked for.
     */
    const settle = useCallback(() => {
        if (profileInFlight.current || inFlight.current.size > 0) return;
        saveChanged();
        if (profileInFlight.current || inFlight.current.size > 0) return;
        if (reloadRequested.current) void reload();
    }, [reload, saveChanged]);
    settleRef.current = settle;

    useEffect(() => { settle(); }, [settle, state]);

    useEffect(() => {
        if (!hydrated || !initialized) return;
        if (revision !== reloadedRevision.current) {
            reloadedRevision.current = revision;
            reloadRequested.current = true;
        }
        // Before bootstrap the store is not comparable with the screen, so a
        // reload could discard unsaved local edits. On initialization `settle`
        // flushes the pending diff before it runs the reload that would replace
        // the view with the stored copy.
        settle();
    }, [hydrated, initialized, revision, settle]);

    useEffect(() => {
        if (!hydrated) return;
        try { window.localStorage.setItem(PET_UI_STORAGE_KEY, JSON.stringify({ ui: { activeTab } })); } catch { /* best effort UI state */ }
    }, [activeTab, hydrated]);

    const updateState = (change: (current: PetState) => PetState) => {
        const next = change(stateRef.current);
        stateRef.current = next;
        epoch.current += 1;
        setState(next);
    };
    const setCollection = <K extends PetCollectionKey>(key: K, value: Array<PetCollections[K][string]>) =>
        updateState((current) => ({ ...current, [key]: rows(value) }));

    const value: PetContextValue = {
        state: { ...state, ui: { activeTab } }, hydrated,
        setProfile: (profile) => updateState((current) => ({ ...current, profile })),
        setScheduleItems: (items) => setCollection("scheduleItems", items),
        setNaps: (items) => setCollection("naps", items), setWeights: (items) => setCollection("weights", items),
        setTrainingSkills: (items) => setCollection("trainingSkills", items), setFixations: (items) => setCollection("fixations", items),
        setNotableEvents: (items) => setCollection("notableEvents", items),
        setActiveTab: setActiveTabState,
        refreshPets: async () => {
            await sync({ reason: "manual" });
            reloadRequested.current = true;
            if (profileInFlight.current || inFlight.current.size > 0) { settle(); return; }
            await reload();
        },
        now: () => new Date(), uuid: randomUuid,
    };
    return <PetContext.Provider value={value}>{children}</PetContext.Provider>;
};

export function useOptionalPets(): PetContextValue | null {
    return useContext(PetContext) ?? null;
}

export function usePets(): PetContextValue {
    const context = useOptionalPets();
    if (!context) throw new Error("usePets must be inside provider");
    return context;
}
