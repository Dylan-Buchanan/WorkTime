import type { Goal, GoalCheckIn, GoalTracker } from "../../state/types";
import { normalizeGoalCadence } from "../goals/cadence";
import { assertCadenceAnchor } from "../goals/cadenceEdit";
import { isGoalCheckIn } from "../goals/factories";
import type { GoalCadenceEdit, GoalCadenceReview, GoalChanges } from "./DataAccess";

/**
 * Turns one reviewed Cadence change into a goal batch, validated against the
 * stored rows: the anchor must be a cadence occurrence, every Check-in write
 * must belong to the tracker's Goals, and each Goal keeps at most one
 * Check-in per Period afterwards. The tracker patch clears the Built period,
 * so callers must let this tracker's build key move backwards.
 *
 * Pure: no I/O, no clock.
 */
export function cadenceEditChanges(
    edit: GoalCadenceEdit,
    trackers: Readonly<Record<string, GoalTracker>>,
    goals: Readonly<Record<string, Goal>>,
    checkIns: Readonly<Record<string, GoalCheckIn>>,
): GoalChanges {
    const tracker = trackers[edit.trackerId];
    if (!tracker) throw new RangeError("Unknown goal tracker");
    if (tracker.isArchived) throw new RangeError("Archived goal trackers keep their Cadence");
    const cadence = normalizeGoalCadence(edit.cadence);
    assertCadenceAnchor(cadence, edit.cadenceAnchorAt);
    const goalIds = new Set(Object.values(goals).filter(goal => goal.trackerId === tracker.id).map(goal => goal.id));
    const owned = (row: GoalCheckIn | undefined) => row !== undefined && goalIds.has(row.goalId);

    const deletes = new Set(edit.checkInDeletes);
    for (const id of deletes) if (!owned(checkIns[id])) throw new RangeError("Cadence change deletes an unknown Check-in");
    const next: Record<string, GoalCheckIn> = { ...checkIns };
    for (const id of deletes) delete next[id];
    for (const row of edit.checkInUpserts) {
        if (!isGoalCheckIn(row) || !goalIds.has(row.goalId) || deletes.has(row.id)) throw new RangeError("Invalid Cadence change Check-in");
        if (!owned(checkIns[row.id]) || checkIns[row.id].goalId !== row.goalId) throw new RangeError("Cadence change moves an unknown Check-in");
        next[row.id] = row;
    }
    const keys = new Set<string>();
    for (const row of Object.values(next)) {
        if (!goalIds.has(row.goalId)) continue;
        const key = JSON.stringify([row.goalId, row.periodStart]);
        if (keys.has(key)) throw new RangeError("Cadence change would leave two Check-ins in one Period");
        keys.add(key);
    }

    const fields: Partial<GoalTracker> = { cadence, cadenceAnchorAt: edit.cadenceAnchorAt, lastBuiltPeriodStart: null };
    return {
        trackers: { patch: [{ id: tracker.id, fields, base: { ...tracker, ...fields } }] },
        checkIns: {
            patch: edit.checkInUpserts.map(row => {
                const { id: _id, ...rest } = row;
                return { id: row.id, fields: rest, base: row };
            }),
            delete: [...deletes],
        },
    };
}

export function isGoalCadenceReview(value: unknown): value is GoalCadenceReview {
    if (typeof value !== "object" || value === null) return false;
    const row = value as Record<string, unknown>;
    try {
        normalizeGoalCadence(row.cadence as GoalCadenceReview["cadence"]);
    } catch {
        return false;
    }
    return typeof row.trackerId === "string" && row.trackerId.length > 0 && typeof row.cadenceAnchorAt === "string" &&
        (row.reason === "changed-elsewhere" || row.reason === "failed") && typeof row.flaggedAt === "string";
}
