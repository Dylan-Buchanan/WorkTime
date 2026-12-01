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
import { compareTimestamps, strictlyAfter } from "./sync/timestamps";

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
 * True when two rows hold the same value once the value-carried `updatedAt` is
 * store-owned: a caller's stale copy of the stamp can never make a row look
 * changed, because the write stamp comes from the batch. Applies to patches and
 * to a create of a record the store already holds.
 */
function sameStoredValue<T extends { id: string }>(stored: T, candidate: T): boolean {
    const storedStamp = (stored as { updatedAt?: unknown }).updatedAt;
    if (typeof storedStamp !== "string") return deepValuesEqual(stored, candidate);
    return deepValuesEqual(stored, { ...candidate, updatedAt: storedStamp });
}

/**
 * The stamp for one changed goal row: strictly after the write time and each
 * previous stamp, by one microsecond. An unreadable stored stamp cannot order
 * and is skipped.
 */
export function goalRowStamp(stamp: string, ...previous: ReadonlyArray<string | undefined>): string {
    let candidate = stamp;
    for (const value of previous) {
        if (value === undefined) continue;
        try {
            const bumped = strictlyAfter(value);
            if (compareTimestamps(bumped, candidate) > 0) candidate = bumped;
        } catch {
            // An unreadable stored stamp cannot order.
        }
    }
    return candidate;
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
            // The record id is the map key; a copied value's own `id` is never a field edit.
            if (key === "id") continue;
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
 * Applies one batch to a stored collection. A create is written and stamped,
 * unless the store already holds that id with the same value. An existing
 * record is patched by merging the change's `fields` over the current stored
 * value and writing value plus stamp only when the merged value differs, so an
 * unchanged patch leaves both untouched; the value-carried `updatedAt` is
 * store-owned for both checks, since the write stamp comes from the batch. A
 * patch for a missing record recreates `{ ...base, ...fields }`; a patch whose
 * `base.id` names another record is skipped and `fields.id` is ignored. Deletes
 * remove stored ids (an unknown id is a no-op). A changed value that carries
 * `updatedAt` gets its write stamp written into the value as well (R-5).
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
        const stored = values[row.id];
        const written = canonicalize(clone(row));
        // A create for an id the store already holds is a full-value patch: it
        // writes only when the value differs from the stored one.
        if (stored !== undefined && sameStoredValue(stored, written)) continue;
        values[row.id] = written;
        changedIds.add(row.id);
    }

    for (const change of changes.patch ?? []) {
        // The record id is the patch's `id`; a fields.id is ignored and a copy
        // naming a different record cannot be placed, so the patch is skipped.
        if (change.base.id !== change.id) continue;
        const fields = { ...(change.fields as Record<string, unknown>) };
        delete fields.id;
        const stored = values[change.id];
        const merged = canonicalize(clone(
            (stored === undefined ? { ...change.base, ...fields } : { ...stored, ...fields }) as T,
        ));
        if (stored !== undefined && sameStoredValue(stored, merged)) continue;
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

export interface ApplyChildRecordChangesOptions<C extends { id: string }, P extends { id: string }> {
    /** The parent batch, already applied against the same stored snapshot. */
    parents: AppliedRecordChanges<P>;
    /** Reads the child's parent id. */
    parentOf: (child: C) => string;
    /** Canonicalizes the child's timestamp fields at the write boundary. */
    canonicalize?: (value: C) => C;
}

/**
 * Applies one child collection's batch (habit or to-do completions) against its
 * parent batch: a create whose parent is missing from the resulting parent set
 * is dropped, and every child of a parent deleted in the same batch is removed
 * with its value kept in `removed`, so the caller can write the same
 * `habitId` / `todoId` provenance tombstone a whole-list cascade writes.
 */
export function applyChildRecordChanges<C extends { id: string }, P extends { id: string }>(
    current: Record<string, C>,
    changes: RecordChanges<C>,
    stamp: string,
    options: ApplyChildRecordChangesOptions<C, P>,
): AppliedRecordChanges<C> {
    const applied = applyRecordChanges(current, changes, stamp, {
        canonicalize: options.canonicalize,
        acceptCreate: (child) => options.parents.values[options.parentOf(child)] !== undefined,
    });
    if (options.parents.deleted.size === 0) return applied;

    const values = { ...applied.values };
    const removed = { ...applied.removed };
    const changed = new Map(applied.changed);
    const deleted = new Set(applied.deleted);
    for (const [id, child] of Object.entries(applied.values)) {
        if (!options.parents.deleted.has(options.parentOf(child))) continue;
        delete values[id];
        removed[id] = child;
        changed.delete(id);
        deleted.add(id);
    }
    return { values, removed, changed, deleted };
}
