import type { SyncedPMState } from "../DataAccess";
import type { PMRecords, StagedOwnerRecord } from "../staging/types";
import { deepValuesEqual } from "../staging/serialization";
import { canonicalTimestamp, compareTimestamps, nowTimestamp, strictlyAfter } from "./timestamps";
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

export function pmDocument(pm: PMRecords): SyncedPMState | null {
    if (pm.pmMeta === null && [pm.pmProjects, pm.pmTasks, pm.pmProjectTombstones, pm.pmTaskTombstones]
        .every(map => Object.keys(map).length === 0)) return null;
    return { projects: pm.pmProjects, tasks: pm.pmTasks, meta: pm.pmMeta ?? {} as SyncedPMState["meta"] };
}

function readable(value: string | undefined): string | undefined {
    if (!value) return undefined;
    try { return canonicalTimestamp(value); } catch { return undefined; }
}

function editTime(candidate: string | undefined, stored: string | undefined, now: string): string {
    const previous = readable(stored);
    const own = readable(candidate);
    if (own && (!previous || compareTimestamps(own, previous) > 0)) return own;
    return previous && compareTimestamps(now, previous) <= 0 ? strictlyAfter(previous) : now;
}

function stage<T extends { updatedAt: string }>(current: Collection<T>, incoming: Record<string, T>, now: string) {
    const { values, stamps, tombstones } = current;
    for (const [id, value] of Object.entries(incoming)) {
        if (deepValuesEqual(values[id], value)) continue;
        stamps[id] = editTime(value.updatedAt, stamps[id] ?? tombstones[id]?.deletedAt, now);
        values[id] = value;
        delete tombstones[id];
    }
    for (const id of Object.keys(values)) {
        if (incoming[id]) continue;
        tombstones[id] = { id, deletedAt: editTime(undefined, stamps[id], now) };
        delete values[id];
        delete stamps[id];
    }
}

export function stagePM(record: StagedOwnerRecord, state: SyncedPMState, now: Date): StagedOwnerRecord {
    if (deepValuesEqual(record.pmProjects, state.projects) && deepValuesEqual(record.pmTasks, state.tasks) &&
        deepValuesEqual(record.pmMeta ?? {}, state.meta)) return record;
    const time = nowTimestamp(now);
    const next = { ...record, ...copyPM(record) };
    stage(projects(next), state.projects, time);
    stage(tasks(next), state.tasks, time);
    if (!deepValuesEqual(record.pmMeta ?? {}, state.meta)) {
        next.pmMeta = state.meta;
        next.pmMetaUpdatedAt = editTime(undefined, record.pmMetaUpdatedAt ?? record.lastSynced?.pmMetaUpdatedAt ?? undefined, time);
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

// Start from the pull. Overlay only local winners, including deletions on a tie.
function merge<T>(local: Collection<T>, base: Collection<T>, result: Collection<T>, now: Date) {
    for (const [id, value] of Object.entries(local.values)) {
        const remote = result.tombstones[id]?.deletedAt ?? result.stamps[id];
        const baseline = readable(base.stamps[id]);
        const stamp = readable(local.stamps[id]) ?? baseline;
        if (remote && (!stamp || compareTimestamps(stamp, remote) <= 0)) continue;
        if (!remote && base.values[id] && (deepValuesEqual(value, base.values[id]) ||
            !stamp || (baseline && compareTimestamps(stamp, baseline) <= 0))) continue;
        result.values[id] = value;
        result.stamps[id] = stamp ?? nowTimestamp(now);
        delete result.tombstones[id];
    }
    for (const [id, tombstone] of Object.entries(local.tombstones)) {
        const deletedAt = readable(tombstone.deletedAt) ?? nowTimestamp(now);
        const remote = result.tombstones[id]?.deletedAt ?? result.stamps[id];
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
