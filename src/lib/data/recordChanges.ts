/**
 * One list's batch of record changes. A screen sends only what the user
 * changed: records it added, field patches for records it edited (each patch
 * carries the caller's full copy as `base`, used only to recreate a record the
 * store no longer has) and ids it deleted. `StagedDataAccess` applies the batch
 * against the latest stored record in one write, so a stale list can never
 * re-stamp or delete records it did not touch.
 *
 * This module is pure: no I/O, no clock, no network.
 */

import { deepValuesEqual } from "./staging/serialization";

/** A field-level edit of one stored record. */
export interface RecordPatch<T extends { id: string }> {
    id: string;
    fields: Partial<T>;
    /** The caller's full copy, used only when the record is missing. */
    base: T;
}

/** Creates, field patches and deletes for one id-keyed collection. */
export interface RecordChanges<T extends { id: string }> {
    create?: T[];
    patch?: RecordPatch<T>[];
    delete?: string[];
}

/**
 * The batch applied to a stored collection. `changed` holds each record that
 * was created, recreated or patched to a different value together with its
 * write stamp; `deleted` holds the ids that were actually stored and removed
 * (deleting an unknown id is a no-op); `removed` keeps the deleted values so
 * the caller can write cascade tombstones with provenance.
 */
export interface AppliedRecordChanges<T extends { id: string }> {
    values: Record<string, T>;
    changed: Map<string, string>;
    deleted: Set<string>;
    removed: Record<string, T>;
}

export interface ApplyRecordChangesOptions<T extends { id: string }> {
    /**
     * Canonicalizes the value's timestamp fields at the write boundary (the
     * same #245 helper the whole-list save paths use). Applied before the
     * difference check, so a canonical-only difference counts as a change.
     */
    canonicalize?: (value: T) => T;
    /**
     * Overrides the write stamp for one changed record. Goals use it to stay
     * strictly after the previous Edit time and the Last-synced copy.
     */
    stampFor?: (id: string, previous: T | undefined) => string;
    /**
     * Drops a create whose parent is missing from the batch and the store, such
     * as a habit completion for a habit that a delete removed.
     */
    acceptCreate?: (value: T, values: Record<string, T>) => boolean;
}

function clone<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** Writes the row stamp into a value that carries its own `updatedAt`. */
function withValueStamp<T extends { id: string }>(value: T, stamp: string): T {
    if (typeof (value as { updatedAt?: unknown }).updatedAt !== "string") return value;
    return { ...value, updatedAt: stamp };
}

/**
 * Creates, patches and deletes between two id-keyed snapshots. A record present
 * only in `next` is a create, one present only in `previous` is a delete, and
 * one present in both with any different top-level field becomes a patch of
 * exactly those fields. Nested objects are compared and patched as one
 * top-level field. A no-op returns empty lists.
 */
export function diffRecords<T extends { id: string }>(
    previous: Record<string, T>,
    next: Record<string, T>,
): RecordChanges<T> {
    const create: T[] = [];
    const patch: RecordPatch<T>[] = [];
    const remove: string[] = [];

    for (const [id, value] of Object.entries(next)) {
        const before = previous[id];
        if (before === undefined) {
            create.push(value);
            continue;
        }
        if (deepValuesEqual(before, value)) continue;
        const fields: Record<string, unknown> = {};
        const keys = new Set([...Object.keys(before), ...Object.keys(value)]);
        for (const key of keys) {
            const beforeField = (before as Record<string, unknown>)[key];
            const nextField = (value as Record<string, unknown>)[key];
            if (deepValuesEqual(beforeField, nextField)) continue;
            fields[key] = nextField;
        }
        patch.push({ id, fields: fields as Partial<T>, base: value });
    }

    for (const id of Object.keys(previous)) {
        if (next[id] === undefined) remove.push(id);
    }
    return { create, patch, delete: remove };
}

/**
 * Applies one batch to a stored collection. Creates are written and stamped;
 * an existing record is patched by merging the change's `fields` over the
 * current stored value and writing value plus stamp only when the merged value
 * differs, so an unchanged patch leaves both untouched. A patch for a missing
 * record recreates `{ ...base, ...fields }`. Deletes remove stored ids (an
 * unknown id is a no-op). A changed value that carries `updatedAt` gets its
 * write stamp written into the value as well (R-5).
 */
export function applyRecordChanges<T extends { id: string }>(
    current: Record<string, T>,
    changes: RecordChanges<T>,
    stamp: string,
    options: ApplyRecordChangesOptions<T> = {},
): AppliedRecordChanges<T> {
    const canonicalize = options.canonicalize ?? ((value: T) => value);
    const values: Record<string, T> = { ...current };
    const changedIds = new Set<string>();

    for (const row of changes.create ?? []) {
        if (options.acceptCreate && !options.acceptCreate(row, values)) continue;
        values[row.id] = canonicalize(clone(row));
        changedIds.add(row.id);
    }

    for (const change of changes.patch ?? []) {
        const stored = values[change.id];
        const merged = canonicalize(clone(
            stored === undefined ? { ...change.base, ...change.fields } : { ...stored, ...change.fields },
        ));
        if (stored !== undefined && deepValuesEqual(stored, merged)) continue;
        values[change.id] = merged;
        changedIds.add(change.id);
    }

    const removed: Record<string, T> = {};
    const deleted = new Set<string>();
    for (const id of changes.delete ?? []) {
        const removedValue = values[id];
        if (removedValue === undefined) continue;
        removed[id] = removedValue;
        delete values[id];
        changedIds.delete(id);
        deleted.add(id);
    }

    const changed = new Map<string, string>();
    for (const id of changedIds) {
        const rowStamp = options.stampFor?.(id, current[id]) ?? stamp;
        values[id] = withValueStamp(values[id], rowStamp);
        changed.set(id, rowStamp);
    }

    return { values, changed, deleted, removed };
}
