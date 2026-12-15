import { describe, expect, it } from "vitest";
import { LocalStagingStore } from "../staging/LocalStagingStore";
import { pmDocument, stagePM } from "./pmRecords";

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
