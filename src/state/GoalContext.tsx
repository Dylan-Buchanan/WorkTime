import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useData } from "./DataContext";
import { useSync } from "./SyncContext";
import type { Goal, GoalCadence, GoalCheckIn, GoalMetric, GoalTracker } from "./types";
import type { LocalDateKey } from "../lib/todos/types";
import { localDateKey } from "../lib/todos/calendar";
import { normalizeGoalCadence } from "../lib/goals/cadence";
import { firstPeriodCandidates, isCadenceOccurrence } from "../lib/goals/periods";
import { CadenceReviewError, planCadenceRemap, resolveCadenceRemap, type CadenceDecisions, type CadenceProposal } from "../lib/goals/cadenceEdit";
import { createGoal as makeGoal, createGoalTracker, isGoal, isGoalCheckIn, isGoalDateKey, isGoalTracker } from "../lib/goals/factories";
import { diffRecords } from "../lib/data/recordChanges";
import type { RecordChanges, RecordPatch } from "../lib/data/recordChanges";
import type { GoalCadenceReview, GoalChanges } from "../lib/data/DataAccess";

export const GOAL_UI_STORAGE_KEY = "goals_state_v1";
export interface GoalUIState {
    selectedTrackerId: string | null;
    expandedGoalIds: Record<string, boolean>;
}
export interface GoalState {
    trackers: Record<string, GoalTracker>;
    goals: Record<string, Goal>;
    checkIns: Record<string, GoalCheckIn>;
    ui: GoalUIState;
}
export interface NewGoalTrackerInput {
    name: string;
    purpose: string;
    cadence: GoalCadence;
    color: string;
    projectId?: GoalTracker["projectId"];
    cadenceAnchorAt?: LocalDateKey;
}
export interface NewGoalInput {
    trackerId: string;
    title: string;
    notes?: string;
    projectLink?: Goal["projectLink"];
    metric?: GoalMetric | null;
    sortOrder?: number;
}
/** A reviewed Cadence change from the Cadence editor (F-006). */
export interface TrackerCadenceChange {
    proposal: CadenceProposal;
    decisions: CadenceDecisions;
    /** `CadenceRemapPlan.sourceSignature` of the plan the user reviewed. */
    sourceSignature: string;
}
export interface GoalContextValue {
    state: GoalState;
    hydrated: boolean;
    revision: number;
    /** Cadence changes Sync sent back for review, keyed by tracker id. */
    cadenceReviews: Record<string, GoalCadenceReview>;
    createTracker(input: NewGoalTrackerInput): GoalTracker;
    /**
     * Saves a reviewed Cadence change: the Cadence, anchor, Check-in moves,
     * merges and deletes, and the Built period reset, all in one write.
     * Rejects without writing anything when it fails.
     */
    changeTrackerCadence(trackerId: string, change: TrackerCadenceChange): Promise<void>;
    dismissCadenceReview(trackerId: string): Promise<void>;
    updateTracker(id: string, patch: Partial<Omit<GoalTracker, "id" | "createdAt" | "lastBuiltPeriodStart">>): void;
    archiveTracker(id: string, archived?: boolean): void;
    selectTracker(id: string | null): void;
    createGoal(input: NewGoalInput): Goal;
    updateGoal(id: string, patch: Partial<Omit<Goal, "id" | "trackerId" | "createdAt">>): void;
    setGoalLifecycle(id: string, lifecycle: Goal["lifecycle"]): void;
    reorderGoals(trackerId: string, idsInOrder: readonly string[]): void;
    reorderTrackers(idsInOrder: readonly string[]): void;
    upsertCheckIns(checkIns: readonly GoalCheckIn[]): void;
    saveCheckIns(checkIns: readonly GoalCheckIn[]): Promise<void>;
    stampBuiltPeriod(trackerId: string, periodStart: LocalDateKey): Promise<void>;
    persist(): Promise<void>;
    refreshGoals(): Promise<void>;
    setGoalExpanded(id: string, expanded: boolean): void;
}

type Slice = Omit<GoalState, "ui">;
const emptySlice = (): Slice => ({ trackers: {}, goals: {}, checkIns: {} });
const emptyUI = (): GoalUIState => ({ selectedTrackerId: null, expandedGoalIds: {} });
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const pair = (row: GoalCheckIn) => JSON.stringify([row.goalId, row.periodStart]);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function maximumKey(...keys: (LocalDateKey | null)[]): LocalDateKey | null {
    return keys.reduce<LocalDateKey | null>((max, key) => key && (!max || key > max) ? key : max, null);
}
function today(now: Date): LocalDateKey {
    const key = localDateKey(now);
    if (!isGoalDateKey(key)) throw new RangeError("Invalid goal date");
    return key;
}
function readUI(): GoalUIState {
    try {
        const value = JSON.parse(localStorage.getItem(GOAL_UI_STORAGE_KEY) ?? "null");
        if (!value || typeof value !== "object") return emptyUI();
        return {
            selectedTrackerId: typeof value.selectedTrackerId === "string" ? value.selectedTrackerId : null,
            expandedGoalIds: Object.fromEntries(Object.entries(value.expandedGoalIds && typeof value.expandedGoalIds === "object" && !Array.isArray(value.expandedGoalIds) ? value.expandedGoalIds : {})
                .filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean")),
        };
    } catch (error) {
        console.warn("[Goals] Failed to read local UI state", error);
        return emptyUI();
    }
}

function loadedSlice(loaded: { trackers: GoalTracker[]; goals: Goal[]; checkIns: GoalCheckIn[] }, strict = false): Slice {
    const valid = loaded.trackers.every(isGoalTracker) && loaded.goals.every(isGoal) && loaded.checkIns.every(isGoalCheckIn);
    if (!valid) {
        // A corrupt stored row can never be patched into existence by a partial
        // write; refuse the batch until the stored rows are repaired.
        const error = new RangeError("Invalid staged goals; saving is blocked until the stored rows are repaired");
        if (strict) throw error;
        console.warn("[Goals] Invalid rows hidden from view", error);
    }
    return {
        trackers: Object.fromEntries(loaded.trackers.filter(isGoalTracker).map(row => [row.id, clone(row)])),
        goals: Object.fromEntries(loaded.goals.filter(isGoal).map(row => [row.id, clone(row)])),
        checkIns: Object.fromEntries(loaded.checkIns.filter(isGoalCheckIn).map(row => [row.id, clone(row)])),
    };
}

const hasEntries = <T extends { id: string }>(changes: RecordChanges<T> | undefined): boolean =>
    changes !== undefined &&
    ((changes.create?.length ?? 0) > 0 || (changes.patch?.length ?? 0) > 0 || (changes.delete?.length ?? 0) > 0);

function hasGoalChanges(changes: GoalChanges): boolean {
    return hasEntries(changes.trackers) || hasEntries(changes.goals) || hasEntries(changes.checkIns);
}

/** A create re-pointed at a stored record: every field except its own id. */
function fieldsWithoutId<T extends { id: string }>(row: T): Partial<T> {
    const fields: Record<string, unknown> = { ...row };
    delete fields.id;
    return fields as Partial<T>;
}

/**
 * Re-points a check-in batch at the ids the store already uses for its natural
 * keys. Check-ins are identified by goal + period, so a screen holding an
 * outdated copy can meet a sync's row for the same key under another id. The
 * batch then patches that stored row (recreating it from `base` when it has
 * vanished) and deletes the replaced id in the same write, so one row survives.
 * A delete of an id the store no longer holds resolves through `baseline` (the
 * last accepted copy) to that natural key's stored owner, so unchecking a row a
 * sync re-identified still deletes the stored id.
 */
export function rekeyCheckIns(
    changes: RecordChanges<GoalCheckIn>,
    stored: Record<string, GoalCheckIn>,
    baseline: Record<string, GoalCheckIn>,
): RecordChanges<GoalCheckIn> {
    if (!hasEntries(changes)) return changes;
    const owners = new Map(Object.values(stored).map(row => [pair(row), row]));
    const remove = new Set<string>();
    for (const id of changes.delete ?? []) {
        // Defensive: no current UI path deletes a check-in; this protects future uncheck flows.
        // An id the store still holds names the stored row as-is. A stale id
        // resolves through its natural key to the id the store uses now.
        const local = baseline[id];
        const owner = stored[id] === undefined && local ? owners.get(pair(local)) : undefined;
        remove.add(owner?.id ?? id);
    }
    const create: GoalCheckIn[] = [];
    const patch: RecordPatch<GoalCheckIn>[] = [];
    for (const row of changes.create ?? []) {
        const owner = owners.get(pair(row));
        if (!owner || owner.id === row.id) {
            create.push(row);
            continue;
        }
        remove.delete(owner.id);
        remove.add(row.id);
        patch.push({ id: owner.id, fields: fieldsWithoutId(row), base: { ...row, id: owner.id } });
    }
    for (const change of changes.patch ?? []) {
        const owner = owners.get(pair(change.base));
        if (!owner || owner.id === change.id) {
            patch.push(change);
            continue;
        }
        remove.delete(owner.id);
        remove.add(change.id);
        patch.push({ id: owner.id, fields: change.fields, base: { ...change.base, id: owner.id } });
    }
    return { create, patch, delete: [...remove] };
}

// Overlay only rows edited relative to the accepted baseline. Untouched remote
// rows survive. Check-ins reconcile identity using the latest staged natural key.
function reconcile(staged: Slice, local: Slice, baseline: Slice): Slice {
    const next = clone(staged);
    for (const kind of ["trackers", "goals"] as const) {
        for (const row of Object.values(local[kind])) {
            if (!same(row, baseline[kind][row.id])) {
                if (kind === "trackers") {
                    const tracker = row as GoalTracker;
                    next.trackers[row.id] = { ...clone(tracker), lastBuiltPeriodStart: maximumKey(tracker.lastBuiltPeriodStart, staged.trackers[row.id]?.lastBuiltPeriodStart ?? null) };
                } else next.goals[row.id] = clone(row as Goal);
            }
        }
    }
    const stagedPairs = new Map(Object.values(staged.checkIns).map(row => [pair(row), row]));
    const baselinePairs = new Map(Object.values(baseline.checkIns).map(row => [pair(row), row]));
    for (const row of Object.values(local.checkIns)) {
        const key = pair(row);
        if (same(row, baselinePairs.get(key))) continue;
        const existing = stagedPairs.get(key);
        for (const candidate of Object.values(next.checkIns)) {
            if (pair(candidate) === key) delete next.checkIns[candidate.id];
        }
        const accepted = { ...clone(row), id: existing?.id ?? row.id };
        if (next.checkIns[accepted.id] && pair(next.checkIns[accepted.id]) !== key) throw new RangeError("Check-in ID belongs to a different natural key");
        next.checkIns[accepted.id] = accepted;
    }
    return next;
}

const GoalContext = createContext<GoalContextValue | undefined>(undefined);
export const GoalProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const data = useData();
    const { initialized, revision, sync } = useSync();
    const [state, setState] = useState<GoalState>(() => ({ ...emptySlice(), ui: emptyUI() }));
    const [hydrated, setHydrated] = useState(false);
    const [cadenceReviews, setCadenceReviews] = useState<Record<string, GoalCadenceReview>>({});
    const stateRef = useRef(state);
    // Exactly the records the last accepted batch (or reload) was computed from.
    const lastSavedRef = useRef<Slice>(emptySlice());
    const readyRef = useRef(false);
    const mountedRef = useRef(true);
    const queueRef = useRef<Promise<void>>(Promise.resolve());

    // All saves and revision reloads share this ordering boundary, so a reload
    // requested while a batch runs is deferred to the moment that batch settles.
    // This is not multi-tab CAS: DataAccess cannot predicate a write on the
    // preceding read.
    const enqueue = useCallback((operation: () => Promise<void>): Promise<void> => {
        const result = queueRef.current.then(operation);
        queueRef.current = result.catch(() => {});
        return result;
    }, []);
    const publish = useCallback((next: GoalState) => {
        stateRef.current = next;
        if (mountedRef.current) setState(next);
    }, []);
    // Reads the store. `keepLocal` overlays rows edited since the last accepted
    // write; `false` discards them, which is how a failed batch is rolled back.
    const readReviews = useCallback(async (): Promise<void> => {
        try {
            const rows = await data.loadGoalCadenceReviews();
            if (mountedRef.current) setCadenceReviews(Object.fromEntries(rows.map(row => [row.trackerId, row])));
        } catch (error) { console.warn("[Goals] Failed to read Cadence reviews", error); }
    }, [data]);
    const readStored = useCallback(async (keepLocal: boolean): Promise<void> => {
        void readReviews();
        const loaded = loadedSlice(await data.loadGoals());
        const local = stateRef.current;
        const next = keepLocal ? reconcile(loaded, local, lastSavedRef.current) : loaded;
        lastSavedRef.current = loaded;
        publish({ ...next, ui: local.ui });
    }, [data, publish, readReviews]);

    useEffect(() => {
        mountedRef.current = true;
        let cancelled = false;
        void (async () => {
            try {
                const loaded = loadedSlice(await data.loadGoals());
                if (cancelled) return;
                lastSavedRef.current = loaded;
                readyRef.current = true;
                publish({ ...loaded, ui: readUI() });
                setHydrated(true);
                void readReviews();
            } catch (error) { console.warn("[Goals] Failed to hydrate goals", error); }
        })();
        return () => { cancelled = true; mountedRef.current = false; };
    }, [data, publish, readReviews]);

    /**
     * Sends one batch of only the records that differ from `lastSaved`, as
     * field patches over the latest stored record. Nothing is sent for an empty
     * difference. `lastSaved` advances only once the batch resolves, to the
     * state the batch was computed from, and the screen then reloads.
     * `baseline` is the screen state the batch was computed from before any
     * save-only stamp, so edits made while the batch ran can be replayed.
     */
    const write = useCallback(async (next: Slice, baseline: Slice): Promise<void> => {
        const changes: GoalChanges = {
            trackers: diffRecords(lastSavedRef.current.trackers, next.trackers),
            goals: diffRecords(lastSavedRef.current.goals, next.goals),
            checkIns: diffRecords(lastSavedRef.current.checkIns, next.checkIns),
        };
        if (!hasGoalChanges(changes)) return;
        // Validates the stored rows before any partial write, and supplies the
        // stored natural keys the check-in batch must re-point at.
        const stored = loadedSlice(await data.loadGoals(), true);
        if (hasEntries(changes.checkIns)) changes.checkIns = rekeyCheckIns(changes.checkIns ?? {}, stored.checkIns, lastSavedRef.current.checkIns);
        // A stale screen must not move the build key backwards: the store may
        // already hold a later built period, which the data layer rejects.
        for (const change of changes.trackers?.patch ?? []) {
            if (!("lastBuiltPeriodStart" in change.fields)) continue;
            const storedKey = stored.trackers[change.id]?.lastBuiltPeriodStart ?? null;
            const clamped = maximumKey(storedKey, change.fields.lastBuiltPeriodStart ?? null);
            if (clamped !== (change.fields.lastBuiltPeriodStart ?? null)) {
                change.fields = { ...change.fields, lastBuiltPeriodStart: clamped };
            }
        }
        if (!hasGoalChanges(changes)) return;
        try {
            await data.applyGoalChanges(changes);
        } catch (error) {
            // Discard the failed edit and show what the store holds, so a later
            // revision bump cannot resend it.
            try {
                await readStored(false);
            } catch (loadError) {
                console.warn("[Goals] Failed to reload goals", loadError);
                // The recovery read failed too: `lastSaved` is unchanged, so
                // drop the failed edit from the screen; a later edit then sends
                // only itself.
                publish({ ...clone(lastSavedRef.current), ui: stateRef.current.ui });
            }
            throw error;
        }
        lastSavedRef.current = next;
        // Publish exactly what the batch was computed from, replaying any edit
        // made while it was in flight, then reload the stored view.
        publish({ ...reconcile(next, stateRef.current, baseline), ui: stateRef.current.ui });
        await readStored(true);
    }, [data, publish, readStored]);

    const save = useCallback((stamp?: { trackerId: string; periodStart: LocalDateKey }): Promise<void> => enqueue(async () => {
        if (!readyRef.current || !data.isInitialized()) throw new Error("Goals are not initialized");
        const current = stateRef.current;
        const baseline: Slice = { trackers: clone(current.trackers), goals: clone(current.goals), checkIns: clone(current.checkIns) };
        let next = baseline;
        if (stamp) {
            const tracker = baseline.trackers[stamp.trackerId];
            if (!tracker) throw new RangeError("Unknown goal tracker");
            next = {
                ...baseline,
                trackers: {
                    ...baseline.trackers,
                    [tracker.id]: { ...tracker, lastBuiltPeriodStart: maximumKey(tracker.lastBuiltPeriodStart, stamp.periodStart), updatedAt: new Date().toISOString() },
                },
            };
        }
        await write(next, baseline);
    }), [data, enqueue, write]);

    const reload = useCallback(() => enqueue(async () => { await readStored(true); }), [enqueue, readStored]);

    // Flushes pending screen edits first, then plans the change against the
    // stored rows. The plan must match the one the user reviewed.
    const changeTrackerCadence = useCallback((trackerId: string, change: TrackerCadenceChange): Promise<void> => enqueue(async () => {
        if (!readyRef.current || !data.isInitialized()) throw new Error("Goals are not initialized");
        const current = stateRef.current;
        const baseline: Slice = { trackers: clone(current.trackers), goals: clone(current.goals), checkIns: clone(current.checkIns) };
        await write(baseline, baseline);
        const stored = loadedSlice(await data.loadGoals(), true);
        const tracker = stored.trackers[trackerId];
        if (!tracker) throw new RangeError("Unknown goal tracker");
        if (tracker.isArchived) throw new RangeError("Archived goal trackers keep their Cadence");
        const plan = planCadenceRemap({
            tracker,
            goals: Object.values(stored.goals),
            checkIns: Object.values(stored.checkIns),
            proposal: change.proposal,
            decisions: change.decisions,
        });
        if (plan.sourceSignature !== change.sourceSignature) {
            throw new CadenceReviewError("Check-ins changed while you were reviewing. Review the change again.");
        }
        if (plan.unchanged) throw new RangeError("Choose a different Cadence or anchor to save.");
        const result = resolveCadenceRemap(plan, change.decisions, new Date().toISOString());
        await data.applyGoalCadenceEdit({
            trackerId,
            cadence: plan.proposal.cadence,
            cadenceAnchorAt: plan.proposal.cadenceAnchorAt,
            checkInUpserts: result.upserts,
            checkInDeletes: result.deletes,
        });
        await readStored(true);
    }), [data, enqueue, readStored, write]);

    const dismissCadenceReview = useCallback(async (trackerId: string): Promise<void> => {
        await data.dismissGoalCadenceReview(trackerId);
        await readReviews();
    }, [data, readReviews]);

    // Only local state changes send a batch. A revision bump reloads the view
    // and never resends an edit a failed batch already discarded.
    useEffect(() => {
        if (!hydrated || !initialized) return;
        void save().catch(error => console.warn("[Goals] Failed to save goals", error));
    }, [hydrated, initialized, save, state]);

    useEffect(() => {
        if (hydrated) void reload().catch(error => console.warn("[Goals] Failed to reload goals", error));
    }, [hydrated, reload, revision]);
    useEffect(() => {
        if (!hydrated) return;
        try { localStorage.setItem(GOAL_UI_STORAGE_KEY, JSON.stringify(state.ui)); }
        catch (error) { console.warn("[Goals] Failed to save local UI state", error); }
    }, [hydrated, state.ui]);

    function mutate(change: (previous: GoalState) => GoalState) {
        if (!readyRef.current) throw new Error("Goals have not hydrated");
        publish(change(stateRef.current));
    }
    const createTracker: GoalContextValue["createTracker"] = input => {
        const now = new Date();
        const { cadenceAnchorAt: anchor = firstPeriodCandidates(input.cadence, today(now), 1)[0].periodStart } = input;
        if (input.cadenceAnchorAt !== undefined && !isCadenceOccurrence(input.cadence, anchor)) {
            throw new RangeError("Cadence anchor must be a cadence occurrence");
        }
        const sortOrder = Math.max(-1, ...Object.values(stateRef.current.trackers).map(row => row.sortOrder)) + 1;
        const tracker = createGoalTracker({ ...input, cadenceAnchorAt: anchor, sortOrder }, now, crypto.randomUUID());
        mutate(previous => ({ ...previous, trackers: { ...previous.trackers, [tracker.id]: tracker } }));
        return tracker;
    };
    const updateTracker: GoalContextValue["updateTracker"] = (id, patch) => {
        if ("lastBuiltPeriodStart" in patch) throw new RangeError("Use stampBuiltPeriod to change the build key");
        const previous = stateRef.current.trackers[id];
        if (!previous) throw new RangeError("Unknown goal tracker");
        // Cadence and anchor change only through changeTrackerCadence, which
        // also remaps Check-ins and clears the Built period (F-006).
        if (patch.cadence !== undefined && !same(normalizeGoalCadence(patch.cadence), normalizeGoalCadence(previous.cadence))) {
            throw new RangeError("Change the Cadence from This period");
        }
        if (patch.cadenceAnchorAt !== undefined && patch.cadenceAnchorAt !== previous.cadenceAnchorAt) throw new RangeError("Cadence anchor must match the rule boundary");
        const row: GoalTracker = { ...previous, ...patch, name: (patch.name ?? previous.name).trim(), cadence: previous.cadence, cadenceAnchorAt: previous.cadenceAnchorAt, id, createdAt: previous.createdAt, updatedAt: new Date().toISOString() };
        if (!isGoalTracker(row)) throw new RangeError("Invalid goal tracker");
        mutate(current => ({ ...current, trackers: { ...current.trackers, [id]: row } }));
    };
    const createGoal: GoalContextValue["createGoal"] = input => {
        if (!stateRef.current.trackers[input.trackerId]) throw new RangeError("Unknown goal tracker");
        const sortOrder = Math.max(-1, ...Object.values(stateRef.current.goals).filter(row => row.trackerId === input.trackerId).map(row => row.sortOrder)) + 1;
        const goal = makeGoal({ ...input, sortOrder: input.sortOrder ?? sortOrder }, new Date(), crypto.randomUUID());
        mutate(previous => ({ ...previous, goals: { ...previous.goals, [goal.id]: goal } }));
        return goal;
    };
    const updateGoal: GoalContextValue["updateGoal"] = (id, patch) => {
        const previous = stateRef.current.goals[id];
        if (!previous) throw new RangeError("Unknown goal");
        const row: Goal = { ...previous, ...clone(patch), title: (patch.title ?? previous.title).trim(), id, trackerId: previous.trackerId, createdAt: previous.createdAt, updatedAt: new Date().toISOString() };
        if (patch.lifecycle !== undefined && patch.lifecycle !== previous.lifecycle) {
            row.achievedAt = patch.lifecycle === "achieved" ? row.updatedAt : null;
            row.droppedAt = patch.lifecycle === "dropped" ? row.updatedAt : null;
        }
        if (!isGoal(row)) throw new RangeError("Invalid goal");
        mutate(current => ({ ...current, goals: { ...current.goals, [id]: row } }));
    };
    const upsertCheckIns: GoalContextValue["upsertCheckIns"] = rows => {
        if (!rows.every(isGoalCheckIn) || rows.some(row => !stateRef.current.goals[row.goalId])) throw new RangeError("Invalid goal check-in");
        mutate(previous => {
            const checkIns = { ...previous.checkIns };
            for (const row of rows) {
                const existing = Object.values(checkIns).find(candidate => pair(candidate) === pair(row));
                if (existing) delete checkIns[existing.id];
                const next = { ...clone(row), id: existing?.id ?? row.id };
                if (checkIns[next.id] && pair(checkIns[next.id]) !== pair(next)) throw new RangeError("Check-in ID belongs to a different natural key");
                checkIns[next.id] = next;
            }
            return { ...previous, checkIns };
        });
    };
    const value: GoalContextValue = {
        state, hydrated, revision, cadenceReviews, createTracker, updateTracker, createGoal, updateGoal, upsertCheckIns,
        changeTrackerCadence, dismissCadenceReview,
        archiveTracker: (id, archived = true) => updateTracker(id, { isArchived: archived }),
        selectTracker: id => mutate(previous => ({ ...previous, ui: { ...previous.ui, selectedTrackerId: id } })),
        setGoalExpanded: (id, expanded) => mutate(previous => ({ ...previous, ui: { ...previous.ui, expandedGoalIds: { ...previous.ui.expandedGoalIds, [id]: expanded } } })),
        setGoalLifecycle: (id, lifecycle) => updateGoal(id, { lifecycle, achievedAt: lifecycle === "achieved" ? new Date().toISOString() : null, droppedAt: lifecycle === "dropped" ? new Date().toISOString() : null }),
        reorderGoals: (trackerId, ids) => {
            const unique = [...new Set(ids)];
            if (unique.some(id => stateRef.current.goals[id]?.trackerId !== trackerId)) throw new RangeError("Invalid goal order");
            mutate(previous => {
                const goals = { ...previous.goals };
                const updatedAt = new Date().toISOString();
                unique.forEach((id, index) => {
                    const row = goals[id];
                    // Only a moved row is patched, so untouched goals keep their
                    // Edit time and stay out of the next sync.
                    if (row.sortOrder === index) return;
                    goals[id] = { ...row, sortOrder: index, updatedAt };
                });
                return { ...previous, goals };
            });
        },
        reorderTrackers: ids => {
            const unique = [...new Set(ids)];
            if (unique.some(id => !stateRef.current.trackers[id])) throw new RangeError("Invalid tracker order");
            mutate(previous => {
                const updatedAt = new Date().toISOString();
                const trackers = { ...previous.trackers };
                const place = (id: string, sortOrder: number) => {
                    const row = trackers[id];
                    if (!row || row.sortOrder === sortOrder) return;
                    trackers[id] = { ...row, sortOrder, updatedAt };
                };
                unique.forEach((id, index) => place(id, index));
                // Omitted rows (archived trackers included) keep their current
                // relative order, but every sortOrder stays distinct.
                Object.values(previous.trackers)
                    .filter(row => !unique.includes(row.id))
                    .sort((left, right) => left.sortOrder - right.sortOrder || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
                    .forEach((row, offset) => place(row.id, unique.length + offset));
                return { ...previous, trackers };
            });
        },
        saveCheckIns: async rows => { upsertCheckIns(rows); await save(); },
        stampBuiltPeriod: (trackerId, periodStart) => {
            if (!isGoalDateKey(periodStart)) return Promise.reject(new RangeError("Invalid build period"));
            return save({ trackerId, periodStart });
        },
        persist: () => save(),
        refreshGoals: async () => { await sync({ reason: "manual" }); await reload(); },
    };
    return <GoalContext.Provider value={value}>{children}</GoalContext.Provider>;
};

export function useGoals(): GoalContextValue {
    const context = useContext(GoalContext);
    if (!context) throw new Error("useGoals must be inside GoalProvider");
    return context;
}
