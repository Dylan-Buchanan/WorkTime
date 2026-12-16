import type { SyncedPMState } from "../DataAccess";
import { emptyPMRecords, type PMRecords, type StagedOwnerRecord, type SupersededSide } from "../staging/types";
import { deepValuesEqual } from "../staging/serialization";
import { canonicalTimestamp, compareTimestamps, nowTimestamp, sameTimestamp, strictlyAfter } from "./timestamps";
import type { AcknowledgedChanges } from "./types";

type Tombstone = { id: string; deletedAt: string };
export type Collection<T> = {
    values: Record<string, T>;
    stamps: Record<string, string>;
    tombstones: Record<string, Tombstone>;
};

export function projects(pm: PMRecords) {
    return { values: pm.pmProjects, stamps: pm.pmProjectUpdatedAt, tombstones: pm.pmProjectTombstones };
}

export function tasks(pm: PMRecords) {
    return { values: pm.pmTasks, stamps: pm.pmTaskUpdatedAt, tombstones: pm.pmTaskTombstones };
}

/**
 * A Project or Task as `pm` holds it, for the superseded-changes journal: its
 * value, its stored deletion, or `null` when `pm` has never held it. Stored
 * deletions are what lets the merge tell a lost local deletion from a lost edit.
 */
export function pmItemSide(pm: PMRecords, entity: "pm_project" | "pm_task", id: string): SupersededSide | null {
    const collection = entity === "pm_project" ? projects(pm) : tasks(pm);
    if (collection.values[id] !== undefined) return { kind: "value", value: collection.values[id] };
    const tombstone = collection.tombstones[id];
    return tombstone ? { kind: "deleted", deletedAt: tombstone.deletedAt } : null;
}

export function pmDocument(pm: PMRecords): SyncedPMState | null {
    if (pm.pmMeta === null && [pm.pmProjects, pm.pmTasks, pm.pmProjectTombstones, pm.pmTaskTombstones]
        .every(map => Object.keys(map).length === 0)) return null;
    return { projects: pm.pmProjects, tasks: pm.pmTasks, meta: pm.pmMeta ?? {} as SyncedPMState["meta"] };
}

function readable(value: string | undefined): string | undefined {
    if (!value) return undefined;
    try { return canonicalTimestamp(value); } catch { return undefined; }
}

// `stored` lists every earlier Edit time of the item: its working stamp or
// tombstone and its Last-synced stamp or tombstone. Unreadable ones are ignored.
function editTime(candidate: string | undefined, stored: Array<string | undefined>, now: string): string {
    const previous = stored.map(readable).reduce(later, undefined);
    const own = readable(candidate);
    if (own && (!previous || compareTimestamps(own, previous) > 0)) return own;
    return previous && compareTimestamps(now, previous) <= 0 ? strictlyAfter(previous) : now;
}

function stage<T extends { updatedAt: string }>(current: Collection<T>, base: Collection<T>, incoming: Record<string, T>, now: string) {
    const { values, stamps, tombstones } = current;
    const earlier = (id: string) => [stamps[id], tombstones[id]?.deletedAt, base.stamps[id], base.tombstones[id]?.deletedAt];
    for (const [id, value] of Object.entries(incoming)) {
        if (deepValuesEqual(values[id], value)) continue;
        stamps[id] = editTime(value.updatedAt, earlier(id), now);
        values[id] = value;
        delete tombstones[id];
    }
    for (const id of Object.keys(values)) {
        if (incoming[id]) continue;
        tombstones[id] = { id, deletedAt: editTime(undefined, earlier(id), now) };
        delete values[id];
        delete stamps[id];
    }
}

export function stagePM(record: StagedOwnerRecord, state: SyncedPMState, now: Date): StagedOwnerRecord {
    if (deepValuesEqual(record.pmProjects, state.projects) && deepValuesEqual(record.pmTasks, state.tasks) &&
        deepValuesEqual(record.pmMeta ?? {}, state.meta)) return record;
    const time = nowTimestamp(now);
    const next = { ...record, ...copyPM(record) };
    const base = record.lastSynced ?? emptyPMRecords();
    stage(projects(next), projects(base), state.projects, time);
    stage(tasks(next), tasks(base), state.tasks, time);
    if (!deepValuesEqual(record.pmMeta ?? {}, state.meta)) {
        next.pmMeta = state.meta;
        next.pmMetaUpdatedAt = editTime(undefined, [record.pmMetaUpdatedAt ?? record.lastSynced?.pmMetaUpdatedAt ?? undefined], time);
    }
    return next;
}

function copyPM(pm: PMRecords): PMRecords {
    return {
        pmProjects: { ...pm.pmProjects }, pmProjectUpdatedAt: { ...pm.pmProjectUpdatedAt },
        pmTasks: { ...pm.pmTasks }, pmTaskUpdatedAt: { ...pm.pmTaskUpdatedAt },
        pmProjectTombstones: { ...pm.pmProjectTombstones }, pmTaskTombstones: { ...pm.pmTaskTombstones },
        pmMeta: pm.pmMeta, pmMetaUpdatedAt: pm.pmMetaUpdatedAt,
    };
}

function later(a: string | undefined, b: string | undefined): string | undefined {
    if (!a) return b;
    if (!b) return a;
    return compareTimestamps(a, b) >= 0 ? a : b;
}

// A changed item or deletion whose Edit time is missing or unreadable gets one
// strictly later than its Last-synced and pulled times (ADR-0002).
function recovered(after: string | undefined, now: Date): string {
    const time = nowTimestamp(now);
    return after && compareTimestamps(time, after) <= 0 ? strictlyAfter(after) : time;
}

// Start from the pull. Overlay only local winners, including deletions on a tie.
function merge<T>(local: Collection<T>, base: Collection<T>, result: Collection<T>, now: Date) {
    for (const [id, value] of Object.entries(local.values)) {
        const remote = readable(result.tombstones[id]?.deletedAt ?? result.stamps[id]);
        const baseline = later(readable(base.stamps[id]), readable(base.tombstones[id]?.deletedAt));
        const changed = base.values[id] === undefined || !deepValuesEqual(value, base.values[id]);
        const stamp = readable(local.stamps[id]) ??
            (changed ? recovered(later(baseline, remote), now) : readable(base.stamps[id]));
        if (remote && (!stamp || compareTimestamps(stamp, remote) <= 0)) continue;
        if (!remote && base.values[id] && (!changed || !stamp || (baseline && compareTimestamps(stamp, baseline) <= 0))) continue;
        result.values[id] = value;
        result.stamps[id] = stamp ?? nowTimestamp(now);
        delete result.tombstones[id];
    }
    for (const [id, tombstone] of Object.entries(local.tombstones)) {
        const remote = readable(result.tombstones[id]?.deletedAt ?? result.stamps[id]);
        // An unreadable deletion already acknowledged is not a Staged change.
        if (!readable(tombstone.deletedAt) && tombstone.deletedAt === base.tombstones[id]?.deletedAt && remote) continue;
        const baseline = later(readable(base.stamps[id]), readable(base.tombstones[id]?.deletedAt));
        const deletedAt = readable(tombstone.deletedAt) ?? recovered(later(baseline, remote), now);
        if (remote && compareTimestamps(deletedAt, remote) < 0) continue;
        if (!remote && (base.values[id] || base.tombstones[id])) continue;
        result.tombstones[id] = { id, deletedAt };
        delete result.values[id];
        delete result.stamps[id];
    }
}

export function mergePM(local: PMRecords, base: PMRecords, remote: PMRecords, now: Date): PMRecords {
    const result = copyPM(remote);
    merge(projects(local), projects(base), projects(result), now);
    merge(tasks(local), tasks(base), tasks(result), now);
    return result;
}

function acknowledge<T>(result: Collection<T>, upserts: Record<string, { value: T; updatedAt: string }>,
    deleted: Record<string, { deletedAt: string }>) {
    for (const [id, row] of Object.entries(upserts)) {
        result.values[id] = row.value;
        result.stamps[id] = row.updatedAt;
        delete result.tombstones[id];
    }
    for (const [id, row] of Object.entries(deleted)) {
        result.tombstones[id] = { id, ...row };
        delete result.values[id];
        delete result.stamps[id];
    }
}

export function acknowledgedPM(base: PMRecords, ack: AcknowledgedChanges): PMRecords {
    const result = copyPM(base);
    acknowledge(projects(result), ack.pmProjectUpserts, ack.pmProjectTombstones);
    acknowledge(tasks(result), ack.pmTaskUpserts, ack.pmTaskTombstones);
    if (ack.pmMeta) {
        result.pmMeta = ack.pmMeta.value;
        result.pmMetaUpdatedAt = ack.pmMeta.updatedAt;
    }
    return result;
}

// The working stamp and tombstone are the item's Edit time, not a pending
// marker. After the server accepts a row, an item still equal to what was sent
// takes the accepted time, so its next edit is ordered after it.
function commitStamps<T>(current: Collection<T>, upserts: Record<string, { value: T; updatedAt: string }>,
    deleted: Record<string, { deletedAt: string }>) {
    for (const [id, row] of Object.entries(upserts)) {
        const stamp = current.stamps[id];
        if (current.values[id] !== undefined && deepValuesEqual(current.values[id], row.value) &&
            (sameTimestamp(stamp, row.updatedAt) || !readable(stamp))) current.stamps[id] = row.updatedAt;
    }
    for (const [id, row] of Object.entries(deleted)) {
        const tombstone = current.tombstones[id];
        if (tombstone && (sameTimestamp(tombstone.deletedAt, row.deletedAt) || !readable(tombstone.deletedAt))) {
            current.tombstones[id] = { id, deletedAt: row.deletedAt };
        }
    }
}

/** The PM fields of `record` after `ack` was accepted. */
export function committedPM(record: PMRecords, ack: AcknowledgedChanges): PMRecords {
    const result = copyPM(record);
    commitStamps(projects(result), ack.pmProjectUpserts, ack.pmProjectTombstones);
    commitStamps(tasks(result), ack.pmTaskUpserts, ack.pmTaskTombstones);
    return result;
}
