import type { GoalCheckIn, GoalTracker } from "../../../state/types";
import { deepValuesEqual } from "../staging/serialization";
import type { StagedOwnerRecord } from "../staging/types";
import type { GoalCadenceEditRequest } from "./types";
import { nowTimestamp } from "./timestamps";

/**
 * Staged Cadence changes travel to the server as one operation (F-006, R-12).
 *
 * The operation is derived from the staging record when Sync runs: the
 * tracker's new Cadence and anchor, every Check-in of the tracker's synced
 * Goals that differs from its Last-synced copy, and the Last-synced Check-ins
 * the user reviewed. The server applies it only when its Check-ins still match
 * that reviewed set; otherwise the change comes back for review and the rest of
 * Sync continues. Sync runs these operations before the pull, so the pull never
 * has to merge a half-sent remap.
 *
 * Pure: no I/O.
 */

const sameGrid = (left: GoalTracker, right: GoalTracker) =>
    deepValuesEqual(left.cadence, right.cadence) && left.cadenceAnchorAt === right.cadenceAnchorAt;

function syncedGoalIds(record: StagedOwnerRecord, trackerId: string): Set<string> {
    const base = record.lastSynced!;
    return new Set(Object.values(base.goals).filter(row => row.value.trackerId === trackerId).map(row => row.value.id));
}

/**
 * The operation for one marked tracker, or `null` when there is nothing to send as
 * one operation: the tracker is not on the server yet, is gone locally, or
 * neither its Cadence and anchor nor its synced Goals' Check-ins differ from
 * the Last-synced copies (for example after Take the account source of truth).
 */
export function cadenceEditRequest(record: StagedOwnerRecord, trackerId: string): GoalCadenceEditRequest | null {
    const base = record.lastSynced;
    const synced = base?.goalTrackers[trackerId];
    const local = record.goalTrackers[trackerId];
    if (!base || !synced || !local) return null;
    const goalIds = syncedGoalIds(record, trackerId);
    const expectedCheckIns = Object.values(base.goalCheckIns)
        .filter(row => goalIds.has(row.value.goalId))
        .map(row => ({ id: row.value.id, periodStart: row.value.periodStart, updatedAt: row.updatedAt }))
        .sort((left, right) => left.id.localeCompare(right.id));
    const localRows = Object.values(record.goalCheckIns).filter(row => goalIds.has(row.goalId));
    const checkInUpserts = localRows
        .filter(row => !base.goalCheckIns[row.id] || !deepValuesEqual(row, base.goalCheckIns[row.id].value))
        .map(row => ({ value: row, updatedAt: record.goalCheckInUpdatedAt[row.id] ?? row.updatedAt }))
        .sort((left, right) => left.value.id.localeCompare(right.value.id));
    const localIds = new Set(localRows.map(row => row.id));
    const checkInDeletes = expectedCheckIns.map(row => row.id).filter(id => !localIds.has(id));
    if (sameGrid(local, synced.value) && checkInUpserts.length === 0 && checkInDeletes.length === 0) return null;
    return {
        trackerId,
        cadence: local.cadence,
        cadenceAnchorAt: local.cadenceAnchorAt,
        updatedAt: record.goalTrackerUpdatedAt[trackerId] ?? local.updatedAt,
        expectedCheckIns,
        checkInUpserts,
        checkInDeletes,
    };
}

function withoutKey<T>(map: Record<string, T> | undefined, key: string): Record<string, T> {
    const next = { ...(map ?? {}) };
    delete next[key];
    return next;
}

/**
 * Records an applied operation: the Last-synced copies now hold what the
 * server wrote, and local rows that still equal it stop being pending.
 */
export function commitCadenceEdit(
    record: StagedOwnerRecord,
    request: GoalCadenceEditRequest,
    trackerUpdatedAt: string,
): StagedOwnerRecord {
    const base = record.lastSynced;
    const synced = base?.goalTrackers[request.trackerId];
    if (!base || !synced) return { ...record, goalCadenceEdits: withoutKey(record.goalCadenceEdits, request.trackerId) };

    const trackerValue: GoalTracker = {
        ...synced.value,
        cadence: request.cadence,
        cadenceAnchorAt: request.cadenceAnchorAt,
        lastBuiltPeriodStart: null,
        updatedAt: trackerUpdatedAt,
    };
    const goalTrackers = { ...record.goalTrackers };
    const goalTrackerUpdatedAt = { ...record.goalTrackerUpdatedAt };
    const local = goalTrackers[request.trackerId];
    if (local && deepValuesEqual({ ...local, updatedAt: "" }, { ...trackerValue, updatedAt: "" })) {
        goalTrackers[request.trackerId] = trackerValue;
        delete goalTrackerUpdatedAt[request.trackerId];
    }

    const baseCheckIns = { ...base.goalCheckIns };
    const goalCheckIns = { ...record.goalCheckIns };
    const goalCheckInUpdatedAt = { ...record.goalCheckInUpdatedAt };
    const goalCheckInTombstones = { ...record.goalCheckInTombstones };
    for (const id of request.checkInDeletes) {
        delete baseCheckIns[id];
        delete goalCheckInTombstones[id];
        delete goalCheckInUpdatedAt[id];
    }
    for (const { value, updatedAt } of request.checkInUpserts) {
        const sent: GoalCheckIn = { ...value, updatedAt };
        baseCheckIns[value.id] = { value: sent, updatedAt };
        if (goalCheckIns[value.id] && deepValuesEqual(goalCheckIns[value.id], value)) {
            goalCheckIns[value.id] = sent;
            delete goalCheckInUpdatedAt[value.id];
        }
    }

    return {
        ...record,
        goalTrackers,
        goalTrackerUpdatedAt,
        goalCheckIns,
        goalCheckInUpdatedAt,
        goalCheckInTombstones,
        goalCadenceEdits: withoutKey(record.goalCadenceEdits, request.trackerId),
        lastSynced: {
            ...base,
            goalTrackers: { ...base.goalTrackers, [request.trackerId]: { value: trackerValue, updatedAt: trackerUpdatedAt } },
            goalCheckIns: baseCheckIns,
        },
    };
}

/**
 * Sends a Cadence change back for review: the tracker's Cadence, anchor and
 * Built period and its synced Goals' Check-ins return to their Last-synced
 * copies, and the proposal is kept so the user can review it again.
 */
export function returnCadenceEditForReview(
    record: StagedOwnerRecord,
    trackerId: string,
    reason: "changed-elsewhere" | "failed",
    now: Date,
): StagedOwnerRecord {
    const base = record.lastSynced;
    const synced = base?.goalTrackers[trackerId];
    const local = record.goalTrackers[trackerId];
    const edits = withoutKey(record.goalCadenceEdits, trackerId);
    if (!base || !synced || !local) return { ...record, goalCadenceEdits: edits };

    const goalTrackers = { ...record.goalTrackers };
    const goalTrackerUpdatedAt = { ...record.goalTrackerUpdatedAt };
    const reverted: GoalTracker = {
        ...local,
        cadence: synced.value.cadence,
        cadenceAnchorAt: synced.value.cadenceAnchorAt,
        lastBuiltPeriodStart: synced.value.lastBuiltPeriodStart,
    };
    if (deepValuesEqual({ ...reverted, updatedAt: "" }, { ...synced.value, updatedAt: "" })) {
        goalTrackers[trackerId] = synced.value;
        delete goalTrackerUpdatedAt[trackerId];
    } else {
        goalTrackers[trackerId] = reverted;
    }

    const goalIds = syncedGoalIds(record, trackerId);
    const goalCheckIns = { ...record.goalCheckIns };
    const goalCheckInUpdatedAt = { ...record.goalCheckInUpdatedAt };
    const goalCheckInTombstones = { ...record.goalCheckInTombstones };
    for (const [id, row] of Object.entries(goalCheckIns)) {
        if (!goalIds.has(row.goalId)) continue;
        delete goalCheckIns[id];
        delete goalCheckInUpdatedAt[id];
    }
    for (const [id, row] of Object.entries(base.goalCheckIns)) {
        if (!goalIds.has(row.value.goalId)) continue;
        goalCheckIns[id] = row.value;
        delete goalCheckInUpdatedAt[id];
        delete goalCheckInTombstones[id];
    }

    return {
        ...record,
        goalTrackers,
        goalTrackerUpdatedAt,
        goalCheckIns,
        goalCheckInUpdatedAt,
        goalCheckInTombstones,
        goalCadenceEdits: edits,
        goalCadenceReviews: {
            ...(record.goalCadenceReviews ?? {}),
            [trackerId]: {
                trackerId,
                cadence: local.cadence,
                cadenceAnchorAt: local.cadenceAnchorAt,
                reason,
                flaggedAt: nowTimestamp(now),
            },
        },
    };
}

export function dropCadenceEdit(record: StagedOwnerRecord, trackerId: string): StagedOwnerRecord {
    return { ...record, goalCadenceEdits: withoutKey(record.goalCadenceEdits, trackerId) };
}
