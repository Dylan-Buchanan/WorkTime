import { describe, expect, it } from "vitest";
import { LocalStagingStore } from "../staging/LocalStagingStore";
import { emptyPMRecords } from "../staging/types";
import { committedPM, mergePM, pmDocument, stagePM } from "./pmRecords";
import { strictlyAfter } from "./timestamps";

const time = "2026-01-01T00:00:00.000000Z";
const now = new Date(time);
const task = (id: string) => ({
    id, title: id, projectId: "p", priority: "Medium" as const, status: "Next" as const,
    tags: [], links: [], checklist: [], relatedTo: [], isArchived: false, sortOrder: 0,
    timeSpentMinutes: 0, createdAt: time, updatedAt: time,
});

describe("Project Manager saves", () => {
    it("advances only changed items even with a stationary clock and unchanged updatedAt", () => {
        const fresh = new LocalStagingStore(window.localStorage).read("pm-stamps");
        const board = {
            projects: { p: { id: "p", name: "Launch", color: "#ffffff", isArchived: false, sortOrder: 0,
                workableDays: [], workableStart: "09:00", workableEnd: "17:00", createdAt: time, updatedAt: time } },
            tasks: { a: task("a"), b: task("b") }, meta: { initializedAt: time },
        };
        const initial = stagePM(fresh, board, now);
        const edited = stagePM(initial, { ...board, tasks: { ...board.tasks, a: { ...task("a"), title: "Edited" } } }, now);
        expect(edited.pmTaskUpdatedAt).toEqual({ a: "2026-01-01T00:00:00.000001Z", b: time });
        expect(edited.pmMetaUpdatedAt).toBe(time);
        expect(edited.pmProjectUpdatedAt).toEqual({ p: time });
        const removed = stagePM(edited, { ...board, projects: {}, tasks: edited.pmTasks }, now);
        expect(removed.pmProjectTombstones.p.deletedAt).toBe("2026-01-01T00:00:00.000001Z");
        expect(removed.pmTaskUpdatedAt).toEqual(edited.pmTaskUpdatedAt);
        expect(pmDocument(removed)?.tasks.a.projectId).toBe("p");
        expect(pmDocument(removed)?.projects).toEqual({});
    });
});

describe("Project Manager Edit times", () => {
    const later = "2026-02-01T00:00:00.000000Z";
    const ack = (overrides: object) => ({ pmProjectUpserts: {}, pmProjectTombstones: {}, pmTaskUpserts: {}, pmTaskTombstones: {},
        ...overrides }) as Parameters<typeof committedPM>[1];

    it("orders a save after the Last-synced time when the working stamp and tombstone are unreadable", () => {
        const fresh = new LocalStagingStore(window.localStorage).read("pm-fallback");
        const baseline = { ...emptyPMRecords(), pmTasks: { a: task("a") }, pmTaskUpdatedAt: { a: later },
            pmTaskTombstones: { z: { id: "z", deletedAt: later } } };
        const record = { ...fresh, ...baseline, initialized: true, pmTaskUpdatedAt: { a: "garbage" },
            pmTaskTombstones: { z: { id: "z", deletedAt: "nope" } }, lastSynced: { ...fresh.lastSynced!, ...baseline } };
        const saved = stagePM(record, { projects: {}, tasks: { a: { ...task("a"), title: "Edited" }, z: task("z") }, meta: { initializedAt: time } }, now);
        expect(saved.pmTaskUpdatedAt).toEqual({ a: strictlyAfter(later), z: strictlyAfter(later) });
        expect(saved.pmTaskTombstones).toEqual({});
    });

    it("takes the accepted Edit time only for items still equal to what was sent", () => {
        const pm = { ...emptyPMRecords(), pmTasks: { a: task("a"), b: { ...task("b"), title: "Edited again" } },
            pmTaskUpdatedAt: { a: "garbage", b: "garbage" }, pmTaskTombstones: { z: { id: "z", deletedAt: "nope" } } };
        const committed = committedPM(pm, ack({
            pmTaskUpserts: { a: { value: task("a"), updatedAt: later }, b: { value: task("b"), updatedAt: later } },
            pmTaskTombstones: { z: { deletedAt: later } },
        }));
        expect(committed.pmTaskUpdatedAt).toEqual({ a: later, b: "garbage" });
        expect(committed.pmTaskTombstones).toEqual({ z: { id: "z", deletedAt: later } });
        expect(pm.pmTaskUpdatedAt.a).toBe("garbage");
    });

    it("recovers a changed item and an unreadable deletion after the pulled time", () => {
        const base = { ...emptyPMRecords(), pmTasks: { a: task("a"), z: task("z") }, pmTaskUpdatedAt: { a: time, z: time } };
        const local = { ...base, pmTasks: { a: { ...task("a"), title: "Mine" } }, pmTaskUpdatedAt: {},
            pmTaskTombstones: { z: { id: "z", deletedAt: "nope" } } };
        const remote = { ...base, pmTaskUpdatedAt: { a: later, z: later } };
        const merged = mergePM(local, base, remote, now);
        expect(merged.pmTasks).toEqual({ a: local.pmTasks.a });
        expect(merged.pmTaskUpdatedAt).toEqual({ a: strictlyAfter(later) });
        expect(merged.pmTaskTombstones).toEqual({ z: { id: "z", deletedAt: strictlyAfter(later) } });
    });
});
