import { describe, expect, it } from "vitest";
import { applyChildRecordChanges, applyRecordChanges, diffRecords } from "./recordChanges";

interface Row {
    id: string;
    name: string;
    count: number;
    nested?: { enabled: boolean; label: string };
    updatedAt?: string;
}

function row(id: string, overrides: Partial<Row> = {}): Row {
    return { id, name: `Row ${id}`, count: 0, updatedAt: "2026-01-01T00:00:00.000000Z", ...overrides };
}

describe("diffRecords", () => {
    it("reports ids only in the next snapshot as creates", () => {
        const changes = diffRecords({ r1: row("r1") }, { r1: row("r1"), r2: row("r2") });
        expect(changes.create).toEqual([row("r2")]);
        expect(changes.patch).toEqual([]);
        expect(changes.delete).toEqual([]);
    });

    it("patches only the one field that differs", () => {
        const changes = diffRecords({ r1: row("r1") }, { r1: row("r1", { name: "Renamed" }) });
        expect(changes.create).toEqual([]);
        expect(changes.delete).toEqual([]);
        expect(changes.patch).toEqual([{ id: "r1", fields: { name: "Renamed" }, base: row("r1", { name: "Renamed" }) }]);
    });

    it("patches every differing top-level field and leaves equal fields out", () => {
        const changes = diffRecords(
            { r1: row("r1", { count: 1 }) },
            { r1: row("r1", { name: "Renamed", count: 2 }) },
        );
        expect(changes.patch).toEqual([
            { id: "r1", fields: { name: "Renamed", count: 2 }, base: row("r1", { name: "Renamed", count: 2 }) },
        ]);
    });

    it("reports ids only in the previous snapshot as deletes", () => {
        const changes = diffRecords({ r1: row("r1"), r2: row("r2") }, { r1: row("r1") });
        expect(changes.create).toEqual([]);
        expect(changes.patch).toEqual([]);
        expect(changes.delete).toEqual(["r2"]);
    });

    it("is empty for identical snapshots", () => {
        const snapshot = { r1: row("r1"), r2: row("r2", { nested: { enabled: true, label: "x" } }) };
        expect(diffRecords(snapshot, structuredClone(snapshot))).toEqual({ create: [], patch: [], delete: [] });
    });

    it("patches a nested object as one whole top-level field", () => {
        const before = { r1: row("r1", { nested: { enabled: false, label: "off" } }) };
        const after = { r1: row("r1", { nested: { enabled: true, label: "off" } }) };
        expect(diffRecords(before, after).patch).toEqual([
            {
                id: "r1",
                fields: { nested: { enabled: true, label: "off" } },
                base: row("r1", { nested: { enabled: true, label: "off" } }),
            },
        ]);
    });

    it("never emits id in the patch fields", () => {
        const before = { r1: { ...row("r1"), id: "r1" } };
        const after = { r1: { ...row("r1", { name: "Renamed" }), id: "other" } };
        expect(diffRecords(before, after).patch).toEqual([
            { id: "r1", fields: { name: "Renamed" }, base: after.r1 },
        ]);
    });
});

describe("applyRecordChanges", () => {
    const stamp = "2026-01-02T00:00:00.000000Z";

    it("creates and stamps a record, writing the value's own updatedAt", () => {
        const applied = applyRecordChanges({}, { create: [row("r1", { updatedAt: "2026-01-01T00:00:00.000000Z" })] }, stamp);
        expect(applied.values.r1).toEqual(row("r1", { updatedAt: stamp }));
        expect([...applied.changed]).toEqual([["r1", stamp]]);
        expect(applied.deleted.size).toBe(0);
    });

    it("merges a patch over the current stored value and keeps a concurrent field", () => {
        const current = { r1: row("r1", { name: "Stored", count: 7 }) };
        const applied = applyRecordChanges(
            current,
            { patch: [{ id: "r1", fields: { name: "Patched" }, base: row("r1") }] },
            stamp,
        );
        expect(applied.values.r1).toEqual(row("r1", { name: "Patched", count: 7, updatedAt: stamp }));
        expect([...applied.changed]).toEqual([["r1", stamp]]);
    });

    it("leaves an unchanged patch and its stamp untouched", () => {
        const current = { r1: row("r1", { updatedAt: "2026-01-01T00:00:00.000000Z" }) };
        const applied = applyRecordChanges(
            current,
            { patch: [{ id: "r1", fields: { name: row("r1").name }, base: row("r1") }] },
            stamp,
        );
        expect(applied.values.r1).toBe(current.r1);
        expect(applied.changed.size).toBe(0);
    });

    it("recreates a missing record from base plus fields", () => {
        const applied = applyRecordChanges(
            {},
            { patch: [{ id: "r1", fields: { count: 3 }, base: row("r1", { name: "Base" }) }] },
            stamp,
        );
        expect(applied.values.r1).toEqual(row("r1", { name: "Base", count: 3, updatedAt: stamp }));
        expect([...applied.changed]).toEqual([["r1", stamp]]);
    });

    it("deletes a stored id and ignores an unknown one", () => {
        const current = { r1: row("r1") };
        const applied = applyRecordChanges(current, { delete: ["r1", "missing"] }, stamp);
        expect(applied.values.r1).toBeUndefined();
        expect([...applied.deleted]).toEqual(["r1"]);
        expect(Object.keys(applied.removed)).toEqual(["r1"]);
    });

    it("drops a create rejected by acceptCreate", () => {
        const applied = applyRecordChanges(
            {},
            { create: [row("r1", { count: 1 }), row("r2", { count: 2 })] },
            stamp,
            { acceptCreate: (value) => value.count > 1 },
        );
        expect(Object.keys(applied.values)).toEqual(["r2"]);
        expect([...applied.changed.keys()]).toEqual(["r2"]);
    });

    it("lets a caller override a changed record's stamp", () => {
        const applied = applyRecordChanges(
            { r1: row("r1") },
            { patch: [{ id: "r1", fields: { count: 1 }, base: row("r1", { count: 1 }) }] },
            stamp,
            { stampFor: () => "2026-01-03T00:00:00.000000Z" },
        );
        expect(applied.values.r1.updatedAt).toBe("2026-01-03T00:00:00.000000Z");
        expect(applied.changed.get("r1")).toBe("2026-01-03T00:00:00.000000Z");
    });

    it("leaves a patch that only carries a stale updatedAt untouched", () => {
        const current = { r1: row("r1") };
        const applied = applyRecordChanges(
            current,
            { patch: [{ id: "r1", fields: { updatedAt: "2025-06-01T00:00:00.000000Z" }, base: row("r1") }] },
            stamp,
        );
        expect(applied.values.r1).toBe(current.r1);
        expect(applied.changed.size).toBe(0);
    });

    it("writes the batch stamp for a real change beside a stale updatedAt", () => {
        const current = { r1: row("r1") };
        const applied = applyRecordChanges(
            current,
            { patch: [{ id: "r1", fields: { count: 2, updatedAt: "2025-06-01T00:00:00.000000Z" }, base: row("r1") }] },
            stamp,
        );
        expect(applied.values.r1).toEqual(row("r1", { count: 2, updatedAt: stamp }));
        expect([...applied.changed]).toEqual([["r1", stamp]]);
    });

    it("treats a create for a stored identical record as a no-op", () => {
        const current = { r1: row("r1") };
        const applied = applyRecordChanges(
            current,
            { create: [row("r1", { updatedAt: "2025-06-01T00:00:00.000000Z" })] },
            stamp,
        );
        expect(applied.values.r1).toBe(current.r1);
        expect(applied.changed.size).toBe(0);
    });

    it("treats a create for a stored record with a different value as a full patch", () => {
        const current = { r1: row("r1", { name: "Stored" }) };
        const applied = applyRecordChanges(current, { create: [row("r1", { name: "Created" })] }, stamp);
        expect(applied.values.r1).toEqual(row("r1", { name: "Created", updatedAt: stamp }));
        expect([...applied.changed]).toEqual([["r1", stamp]]);
    });

    it("ignores fields.id and skips a patch whose base names another record", () => {
        const current = { r1: row("r1"), r2: row("r2") };
        const applied = applyRecordChanges(
            current,
            {
                patch: [
                    { id: "r1", fields: { id: "r2", count: 4 } as Partial<Row>, base: row("r1") },
                    { id: "r2", fields: { count: 9 }, base: row("r2", { id: "elsewhere" }) },
                ],
            },
            stamp,
        );
        expect(applied.values.r1).toEqual(row("r1", { count: 4, updatedAt: stamp }));
        expect(applied.values.r2).toBe(current.r2);
        expect([...applied.changed]).toEqual([["r1", stamp]]);
    });
});

describe("applyChildRecordChanges", () => {
    interface Parent {
        id: string;
    }

    interface Child {
        id: string;
        parentId: string;
        updatedAt?: string;
    }

    it("drops an orphan create and cascades a parent deleted in the same batch", () => {
        const stamp = "2026-01-02T00:00:00.000000Z";
        const parents = applyRecordChanges(
            { p1: { id: "p1" }, p2: { id: "p2" } } as Record<string, Parent>,
            { delete: ["p1"] },
            stamp,
        );

        const children = applyChildRecordChanges(
            {
                c1: { id: "c1", parentId: "p1" },
                c2: { id: "c2", parentId: "p2" },
            } as Record<string, Child>,
            {
                create: [
                    { id: "c3", parentId: "p1" },
                    { id: "c4", parentId: "p2" },
                    { id: "c5", parentId: "missing" },
                ],
            },
            stamp,
            { parents, parentOf: (child) => child.parentId },
        );

        expect(Object.keys(children.values)).toEqual(["c2", "c4"]);
        expect([...children.changed.keys()]).toEqual(["c4"]);
        expect([...children.deleted]).toEqual(["c1"]);
        expect(children.removed.c1).toEqual({ id: "c1", parentId: "p1" });
    });
});
