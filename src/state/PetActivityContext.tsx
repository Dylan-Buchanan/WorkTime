import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
    canCorrectActivityRecord,
    correctActivityTimestamp as correctRecordTimestamp,
    countActivitiesToday,
    logActivity as logActivityCommand,
    removeActivityRecord,
    setActivitySkillIds as setRecordSkillIds,
} from "../lib/pets";
import type { NewPetActivityRecordInput, PetActivityCounts } from "../lib/pets";
import type { PetActivityRecord, PetActivityType } from "./types";
import { diffRecords } from "../lib/data/recordChanges";
import type { RecordChanges } from "../lib/data/recordChanges";
import { useData } from "./DataContext";
import { useSync } from "./SyncContext";
import { useToast } from "./ToastContext";

export interface PetActivityState {
    records: Record<string, PetActivityRecord>;
    meta: { initializedAt: string };
}

export interface PetActivityContextValue {
    state: PetActivityState;
    hydrated: boolean;
    /**
     * The single one-tap write path. Both the schedule inline checks and the
     * bottom quick-action bar call this; it appends one record and shows the undo toast.
     */
    logActivity(input: NewPetActivityRecordInput): PetActivityRecord;
    /** Deletes a record entirely; the log recomputes as if it never happened. */
    undoActivity(id: string): void;
    /** Replaces (or clears) the historical skill tags on a training record. */
    setActivitySkillIds(id: string, skillIds: readonly string[]): void;
    /** Edits a today-stamped record's timestamp in place. */
    correctActivityTimestamp(id: string, timestamp: string | Date): void;
    /** True while a record's timestamp is still today and therefore correctable. */
    canCorrectActivity(id: string): boolean;
    /** Done-today counts derived from the log, never stored. */
    todayCounts(): PetActivityCounts;
    refreshActivityRecords(): Promise<void>;
}

const ACTIVITY_TYPES: readonly PetActivityType[] = ["potty", "training", "playtime", "feeding"];

const ACTIVITY_LABELS: Record<PetActivityType, string> = {
    potty: "potty",
    training: "training",
    playtime: "playtime",
    feeding: "feeding",
};

function isoNow(): string {
    return new Date().toISOString();
}

function uuid(): string {
    try {
        return globalThis.crypto?.randomUUID?.() ?? fallbackUuid();
    } catch {
        return fallbackUuid();
    }
}

function fallbackUuid(): string {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === "x" ? r : (r & 0x3) | 0x8;
        return v.toString(16);
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function defaultState(): PetActivityState {
    return { records: {}, meta: { initializedAt: isoNow() } };
}

function normalizeActivityRecord(value: unknown): PetActivityRecord | null {
    if (!isRecord(value) || typeof value.id !== "string" || !value.id) return null;
    if (!ACTIVITY_TYPES.includes(value.activityType as PetActivityType)) return null;
    if (typeof value.timestamp !== "string" || Number.isNaN(new Date(value.timestamp).getTime())) return null;
    const record: PetActivityRecord = {
        id: value.id,
        activityType: value.activityType as PetActivityType,
        timestamp: value.timestamp,
        createdAt: typeof value.createdAt === "string" && value.createdAt ? value.createdAt : isoNow(),
    };
    if (value.durationMinutes !== undefined) {
        if (typeof value.durationMinutes !== "number" || !Number.isFinite(value.durationMinutes) || value.durationMinutes < 0) {
            return null;
        }
        record.durationMinutes = value.durationMinutes;
    }
    if (value.skillIds !== undefined) {
        if (!Array.isArray(value.skillIds) || !value.skillIds.every((id) => typeof id === "string")) return null;
        if (value.skillIds.length > 0) record.skillIds = [...value.skillIds];
    }
    if (value.scheduleItemId !== undefined || value.scheduleOccurrenceStart !== undefined) {
        if (typeof value.scheduleItemId !== "string" || !value.scheduleItemId ||
            typeof value.scheduleOccurrenceStart !== "string" || Number.isNaN(Date.parse(value.scheduleOccurrenceStart))) return null;
        record.scheduleItemId = value.scheduleItemId;
        record.scheduleOccurrenceStart = value.scheduleOccurrenceStart;
    }
    return record;
}

function recordsToMap(records: readonly PetActivityRecord[]): Record<string, PetActivityRecord> {
    const map: Record<string, PetActivityRecord> = {};
    for (const record of records) map[record.id] = record;
    return map;
}

function applyLoadedState(loaded: readonly PetActivityRecord[] | null): PetActivityState {
    const state = defaultState();
    for (const candidate of loaded ?? []) {
        const record = normalizeActivityRecord(candidate);
        if (record) state.records[record.id] = record;
    }
    return state;
}

function isEmptyChanges(changes: RecordChanges<PetActivityRecord>): boolean {
    return (changes.create?.length ?? 0) === 0 &&
        (changes.patch?.length ?? 0) === 0 &&
        (changes.delete?.length ?? 0) === 0;
}

function sameValue(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

const PetActivityContext = createContext<PetActivityContextValue | undefined>(undefined);

/**
 * Owner-scoped pet activity log. All logging flows through `logActivity`, so
 * derived schedule state (interval anchor, next-due/overdue, done-today counts)
 * always recomputes from one append-only set of records. Saves diff the screen's
 * copy against the last saved (or reloaded) copy and send one
 * `applyPetActivityChanges` batch, so a stale screen only ever writes the
 * records the user touched. This provider never syncs directly.
 */
export const PetActivityProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const data = useData();
    const { initialized, revision, sync } = useSync();
    const { showToast } = useToast();
    const [state, setState] = useState<PetActivityState>(defaultState);
    const [hydrated, setHydrated] = useState(false);
    const stateRef = useRef(state);
    /** Records as last read from or written to the data layer. */
    const lastSaved = useRef<Record<string, PetActivityRecord> | null>(null);
    const inFlight = useRef(false);
    /** Blocks new flushes while a failed batch's recovery reload runs. */
    const recovering = useRef(false);
    /** Records whose create failed, so a stale edit cannot recreate them. */
    const discardedCreates = useRef<Set<string>>(new Set());
    const reloadRequested = useRef(false);
    const reloadStarted = useRef(false);
    /** Bumped by every local edit and every batch start/settle; invalidates an in-flight read. */
    const epoch = useRef(0);
    const settleRef = useRef<() => void>(() => undefined);

    useLayoutEffect(() => {
        stateRef.current = state;
    }, [state]);

    const loadStagedRecords = useCallback(async (): Promise<PetActivityRecord[] | null> => {
        try {
            return await data.loadPetActivityRecords();
        } catch (error) {
            console.warn("[PetActivity] failed to load activity records", error);
            return null;
        }
    }, [data]);

    useEffect(() => {
        let cancelled = false;
        void loadStagedRecords().then((loaded) => {
            if (cancelled) return;
            const next = applyLoadedState(loaded);
            lastSaved.current = next.records;
            setState(next);
            setHydrated(true);
        });
        return () => { cancelled = true; };
    }, [loadStagedRecords]);

    /** Reads the log back from the data layer and adopts it as the saved copy. */
    const reloadStagedRecords = useCallback(async () => {
        if (reloadStarted.current) return;
        reloadStarted.current = true;
        try {
            reloadRequested.current = false;
            const startedAt = epoch.current;
            const loaded = await loadStagedRecords();
            if (loaded === null) return;
            // A local edit or a batch started or settled while the read was
            // open: that data is newer than this snapshot, so keep it and
            // reload again.
            if (epoch.current !== startedAt) {
                reloadRequested.current = true;
                return;
            }
            const next = applyLoadedState(loaded);
            lastSaved.current = next.records;
            if (sameValue(stateRef.current.records, next.records)) return;
            setState(next);
        } finally {
            reloadStarted.current = false;
            if (reloadRequested.current) settleRef.current();
        }
    }, [loadStagedRecords]);

    /** Sends the user's changes as one batch of creates, field patches and deletes. */
    const saveChanged = useCallback(() => {
        if (!hydrated || !initialized || inFlight.current || recovering.current) return;
        const changes = diffRecords(lastSaved.current ?? {}, stateRef.current.records);
        if (discardedCreates.current.size > 0) {
            changes.create = (changes.create ?? []).filter((row) => !discardedCreates.current.has(row.id));
        }
        if (isEmptyChanges(changes)) return;
        // The copy this batch was computed from; only adopted once it lands.
        const sent = stateRef.current.records;
        inFlight.current = true;
        epoch.current += 1;
        void data.applyPetActivityChanges(changes).then(() => {
            lastSaved.current = sent;
            reloadRequested.current = true;
        }).catch(async (error) => {
            console.warn("[PetActivity] failed to persist activity records", error);
            // A create that failed must never come back through a stale edit.
            for (const row of changes.create ?? []) discardedCreates.current.add(row.id);
            // Roll the failed log back to the last saved copy now; the recovery
            // read may fail or return nothing.
            const rolledBack = { ...stateRef.current, records: lastSaved.current ?? {} };
            stateRef.current = rolledBack;
            setState(rolledBack);
            recovering.current = true;
            try {
                await reloadStagedRecords();
            } finally {
                recovering.current = false;
            }
        }).finally(() => {
            inFlight.current = false;
            epoch.current += 1;
            settleRef.current();
        });
    }, [data, hydrated, initialized, reloadStagedRecords]);

    /**
     * Settles the context: picks up edits deferred behind an in-flight batch and
     * runs the reload a revision bump or a finished save asked for.
     */
    const settle = useCallback(() => {
        if (inFlight.current) return;
        saveChanged();
        if (inFlight.current) return;
        if (reloadRequested.current) void reloadStagedRecords();
    }, [reloadStagedRecords, saveChanged]);
    settleRef.current = settle;

    useEffect(() => { settle(); }, [settle, state]);

    useEffect(() => {
        // Before bootstrap the staged view is not comparable with the store, so
        // a reload could discard unsaved local edits. On initialization `settle`
        // flushes the pending diff before the reload that follows it.
        if (!hydrated || !initialized) return;
        reloadRequested.current = true;
        settle();
    }, [hydrated, initialized, revision, settle]);

    const updateRecords = (change: (records: Record<string, PetActivityRecord>) => Record<string, PetActivityRecord>) => {
        epoch.current += 1;
        setState((previous) => ({ ...previous, records: change(previous.records) }));
    };

    const undoActivity = (id: string) => {
        updateRecords((records) => recordsToMap(removeActivityRecord(Object.values(records), id)));
    };

    const logActivity = (input: NewPetActivityRecordInput): PetActivityRecord => {
        const result = logActivityCommand(Object.values(stateRef.current.records), input, new Date(), uuid());
        updateRecords((records) => {
            const next = { ...records };
            for (const record of result.records) next[record.id] = record;
            return next;
        });
        const record = result.record;
        showToast(`Logged ${ACTIVITY_LABELS[record.activityType]}`, {
            action: { label: "Undo", onAction: () => undoActivity(record.id) },
        });
        return record;
    };

    const correctActivityTimestamp = (id: string, timestamp: string | Date): void => {
        const next = correctRecordTimestamp(Object.values(stateRef.current.records), id, timestamp, new Date());
        const corrected = next.find((record) => record.id === id);
        if (!corrected) return;
        updateRecords((records) => ({ ...records, [id]: corrected }));
    };

    const setActivitySkillIds = (id: string, skillIds: readonly string[]): void => {
        const next = setRecordSkillIds(Object.values(stateRef.current.records), id, skillIds);
        const updated = next.find((record) => record.id === id);
        if (!updated) return;
        updateRecords((records) => ({ ...records, [id]: updated }));
    };

    const canCorrectActivity = (id: string): boolean => {
        const record = state.records[id];
        return record ? canCorrectActivityRecord(record, new Date()) : false;
    };

    const todayCounts = (): PetActivityCounts => countActivitiesToday(Object.values(state.records), new Date());

    const refreshActivityRecords = useCallback(async () => {
        await sync({ reason: "manual" });
        reloadRequested.current = true;
        if (inFlight.current) { settle(); return; }
        await reloadStagedRecords();
    }, [reloadStagedRecords, settle, sync]);

    const value: PetActivityContextValue = {
        state,
        hydrated,
        logActivity,
        undoActivity,
        setActivitySkillIds,
        correctActivityTimestamp,
        canCorrectActivity,
        todayCounts,
        refreshActivityRecords,
    };

    return <PetActivityContext.Provider value={value}>{children}</PetActivityContext.Provider>;
};

export function useOptionalPetActivity(): PetActivityContextValue | null {
    return useContext(PetActivityContext) ?? null;
}

export function usePetActivity(): PetActivityContextValue {
    const context = useOptionalPetActivity();
    if (!context) throw new Error("usePetActivity must be inside provider");
    return context;
}
