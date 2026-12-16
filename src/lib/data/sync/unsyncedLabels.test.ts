import { fallbackUnsyncedLabel } from "./unsyncedLabels";
import { emptyPMRecords } from "../staging/types";
import { describe, expect, it } from "vitest";
import type {
    EnergyEntry, Goal, GoalCheckIn, GoalTracker, Habit, HabitCompletion, PetActivityRecord,
    PetFixation, PetNapRecord, PetNotableEvent, PetProfile, PetScheduleItem, PetTrainingSkill,
    PetWeightEntry, PomodoroLogEntry, Task,
} from "../../../state/types";
import { defaultAppState } from "../../engine";
import type { StagedOwnerRecord, SyncSnapshot } from "../staging/types";
import type { StorageLike } from "../staging/LocalStagingStore";
import { LocalStagingStore } from "../staging/LocalStagingStore";
import type { Todo, TodoCompletion } from "../../todos";
import { describeUnsynced, unsyncedReasonText } from "./unsyncedLabels";

const OWNER = "owner-a";
const T1 = "2026-11-01T00:00:00.000Z";

const STORAGE: StorageLike = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
};

function snapshot(overrides: Partial<SyncSnapshot> = {}): SyncSnapshot {
    return {
        tasks: {}, logs: {}, habits: {}, habitCompletions: {}, todos: {}, todoCompletions: {},
        settings: { value: { ...defaultAppState().settings }, updatedAt: T1 },
        timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: T1, completed: false },
        ...emptyPMRecords(),
        petActivityRecords: {}, petProfile: { value: null, updatedAt: null }, petScheduleItems: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {},
        goals: {}, goalUpdatedAt: {}, goalTombstones: {},
        goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        petNapRecords: {}, energyEntries: {}, petWeightEntries: {},
        petTrainingSkills: {}, petFixations: {}, petNotableEvents: {},
        ...overrides,
    };
}

function baseRecord(overrides: Partial<StagedOwnerRecord> = {}): StagedOwnerRecord {
    const record = new LocalStagingStore(STORAGE).read(OWNER);
    return {
        ...record,
        lastSynced: snapshot(),
        ...overrides,
    };
}

function T(id: string, name: string): Task {
    return {
        id, name, target_pomodoros: 2, completed_pomodoros: 0, created_at: T1,
        completed_at: null, break_skips: 0, archived: false,
    };
}

function H(id: string, name: string): Habit {
    return {
        id, name, description: "", color: "#fff", frequency: "daily", position: 0,
        isArchived: false, createdAt: T1, updatedAt: T1,
    };
}

function LOG(id: string, taskId: string): PomodoroLogEntry {
    return {
        id, task_id: taskId, duration_minutes: 25, finished_at: "2026-11-30T10:00:00.000Z",
        was_break: false, break_skipped: false,
    };
}

describe("unsyncedReasonText", () => {
    it("maps every server reason code to a plain sentence", () => {
        expect(unsyncedReasonText("check_violation")).toBe("A value is out of range");
        expect(unsyncedReasonText("foreign_key_violation")).toBe("It links to an item that no longer exists");
        expect(unsyncedReasonText("not_null_violation")).toBe("A required value is missing");
        expect(unsyncedReasonText("unique_violation")).toBe("It conflicts with another item");
        expect(unsyncedReasonText("invalid_value")).toBe("A value isn't valid");
        expect(unsyncedReasonText("unreadable_server_edit_time")).toBe("The server copy has an unreadable edit time");
    });

    it("falls back to the generic refusal sentence for an unknown code", () => {
        expect(unsyncedReasonText("unknown")).toBe("The server refused this change");
    });
});

describe("describeUnsynced labels", () => {
    it("uses a task's own name and never shows its id", () => {
        const record = baseRecord({ state: { ...defaultAppState(), tasks: { t1: T("t1", "Write report") } } });
        const item = describeUnsynced(record, { entity: "taskUpserts", id: "t1", reason: "check_violation" });
        expect(item).toEqual({ label: "Task 'Write report'", reason: "A value is out of range" });
        expect(item.label).not.toContain("t1");
    });

    it("uses own names for habits, to-dos, goals, trackers and pet records", () => {
        const record = baseRecord({
            state: { ...defaultAppState(), tasks: {} },
            habits: { h1: H("h1", "Stretch") },
            todos: { td1: { id: "td1", title: "Inbox", rule: null, dueDate: null, position: 0, isArchived: false, createdAt: T1, updatedAt: T1 } as Todo },
            goalTrackers: { tr1: { id: "tr1", name: "Health" } as GoalTracker },
            goals: { g1: { id: "g1", title: "Run 5k" } as Goal },
            petProfile: { id: "p1", name: "Rex", birthDate: "2025-01-01", createdAt: T1, updatedAt: T1 } as PetProfile,
            petScheduleItems: { s1: { id: "s1", label: "Evening walk" } as PetScheduleItem },
            petTrainingSkills: { sk1: { id: "sk1", label: "Sit" } as PetTrainingSkill },
            petFixations: { f1: { id: "f1", label: "Chasing the vacuum" } as PetFixation },
            petNotableEvents: { n1: { id: "n1", title: "First reliable sit" } as PetNotableEvent },
        });
        expect(describeUnsynced(record, { entity: "habitUpserts", id: "h1", reason: "check_violation" }).label)
            .toBe("Habit 'Stretch'");
        expect(describeUnsynced(record, { entity: "todoUpserts", id: "td1", reason: "check_violation" }).label)
            .toBe("To-do 'Inbox'");
        expect(describeUnsynced(record, { entity: "goalTrackerUpserts", id: "tr1", reason: "check_violation" }).label)
            .toBe("Goal tracker 'Health'");
        expect(describeUnsynced(record, { entity: "goalUpserts", id: "g1", reason: "check_violation" }).label)
            .toBe("Goal 'Run 5k'");
        expect(describeUnsynced(record, { entity: "petProfile", id: "p1", reason: "check_violation" }).label)
            .toBe("Pet profile 'Rex'");
        expect(describeUnsynced(record, { entity: "petScheduleUpserts", id: "s1", reason: "check_violation" }).label)
            .toBe("Pet schedule item 'Evening walk'");
        expect(describeUnsynced(record, { entity: "petTrainingSkillUpserts", id: "sk1", reason: "check_violation" }).label)
            .toBe("Training skill 'Sit'");
        expect(describeUnsynced(record, { entity: "petFixationUpserts", id: "f1", reason: "check_violation" }).label)
            .toBe("Fixation 'Chasing the vacuum'");
        expect(describeUnsynced(record, { entity: "petNotableEventUpserts", id: "n1", reason: "check_violation" }).label)
            .toBe("Notable event 'First reliable sit'");
    });

    it("names a Work period through its task", () => {
        const record = baseRecord({
            state: {
                ...defaultAppState(),
                tasks: { t1: T("t1", "Write report") },
                logs: [LOG("log-1", "t1")],
            },
        });
        const item = describeUnsynced(record, { entity: "logUpserts", id: "log-1", reason: "check_violation" });
        expect(item.label).toBe("Work period on 'Write report'");
    });

    it("names a habit completion with its parent habit and date", () => {
        const record = baseRecord({
            state: { ...defaultAppState(), tasks: {} },
            habits: { h1: H("h1", "Stretch") },
            habitCompletions: {
                c1: { id: "c1", habitId: "h1", bucket: "2026-11-30", createdAt: T1, updatedAt: T1 } as HabitCompletion,
            },
        });
        const item = describeUnsynced(record, { entity: "habitCompletionUpserts", id: "c1", reason: "check_violation" });
        expect(item.label).toBe("Habit 'Stretch' on 2026-11-30");
    });

    it("names a to-do completion and a goal check-in", () => {
        const record = baseRecord({
            state: { ...defaultAppState(), tasks: {} },
            todos: { td1: { id: "td1", title: "Inbox", rule: null, dueDate: null, position: 0, isArchived: false, createdAt: T1, updatedAt: T1 } as Todo },
            todoCompletions: {
                tc1: { id: "tc1", todoId: "td1", bucket: "2026-11-30", createdAt: T1, updatedAt: T1 } as TodoCompletion,
            },
            goals: { g1: { id: "g1", title: "Run 5k" } as Goal },
            goalCheckIns: {
                ci1: {
                    id: "ci1", goalId: "g1", periodStart: "2026-11-24", did: "", current: "",
                    planned: [], statusPill: "on-track", missReason: "", isFocus: false,
                    evidenceTaskIds: [], createdAt: T1, updatedAt: T1,
                } as GoalCheckIn,
            },
        });
        expect(describeUnsynced(record, { entity: "todoCompletionUpserts", id: "tc1", reason: "check_violation" }).label)
            .toBe("To-do 'Inbox' on 2026-11-30");
        expect(describeUnsynced(record, { entity: "goalCheckInUpserts", id: "ci1", reason: "check_violation" }).label)
            .toBe("Check-in for 'Run 5k' (2026-11-24)");
    });

    it("labels unchecked habit and to-do completion deletions from the Last-synced copy", () => {
        const record = baseRecord({
            state: { ...defaultAppState(), tasks: {} },
            habits: { h1: H("h1", "Stretch") },
            todos: { td1: { id: "td1", title: "Inbox", rule: null, dueDate: null, position: 0, isArchived: false, createdAt: T1, updatedAt: T1 } as Todo },
            lastSynced: snapshot({
                habitCompletions: {
                    c1: { id: "c1", habitId: "h1", bucket: "2026-11-30", createdAt: T1, updatedAt: T1 } as HabitCompletion,
                },
                todoCompletions: {
                    tc1: { id: "tc1", todoId: "td1", bucket: "2026-11-30", createdAt: T1, updatedAt: T1 } as TodoCompletion,
                },
            }),
            habitCompletionTombstones: { c1: { id: "c1", deletedAt: T1 } },
            todoCompletionTombstones: { tc1: { id: "tc1", deletedAt: T1 } },
        });
        expect(describeUnsynced(record, { entity: "habitCompletionTombstones", id: "c1", reason: "check_violation" }).label)
            .toBe("Unchecked habit 'Stretch' on 2026-11-30");
        expect(describeUnsynced(record, { entity: "todoCompletionTombstones", id: "tc1", reason: "check_violation" }).label)
            .toBe("Unchecked to-do 'Inbox' on 2026-11-30");
    });

    it("names pet activity, naps, weight and energy by type and date", () => {
        const record = baseRecord({
            petActivityRecords: {
                a1: { id: "a1", activityType: "potty", timestamp: "2026-11-30T08:00:00.000Z", createdAt: T1 } as PetActivityRecord,
            },
            petNapRecords: {
                n1: { id: "n1", start: "2026-11-30T09:00:00.000Z", end: null, createdAt: T1, updatedAt: T1 } as PetNapRecord,
            },
            petWeightEntries: {
                w1: { id: "w1", timestamp: "2026-11-30T07:00:00.000Z", weight: 12, createdAt: T1, updatedAt: T1 } as PetWeightEntry,
            },
            energyEntries: { "2026-11-30": { work_window_id: "2026-11-30" } as EnergyEntry },
        });
        expect(describeUnsynced(record, { entity: "petActivityUpserts", id: "a1", reason: "check_violation" }).label)
            .toBe("Pet activity on 2026-11-30");
        expect(describeUnsynced(record, { entity: "petNapUpserts", id: "n1", reason: "check_violation" }).label)
            .toBe("Nap on 2026-11-30");
        expect(describeUnsynced(record, { entity: "petWeightUpserts", id: "w1", reason: "check_violation" }).label)
            .toBe("Weight on 2026-11-30");
        expect(describeUnsynced(record, { entity: "energyUpserts", id: "2026-11-30", reason: "check_violation" }).label)
            .toBe("Energy check-in");
    });

    it("names Projects and Tasks separately for both kinds of Pending item", () => {
        for (const entity of ["pmProjectUpserts", "pmProjectTombstones", "pmTaskUpserts", "pmTaskTombstones"] as const) {
            expect(fallbackUnsyncedLabel(entity)).toBe(entity.startsWith("pmProject") ? "Project (unnamed)" : "Task (unnamed)");
        }
    });

    it("uses the fixed Settings, Timer and Project Manager labels", () => {
        const record = baseRecord();
        expect(describeUnsynced(record, { entity: "settings", id: OWNER, reason: "check_violation" }).label).toBe("Settings");
        expect(describeUnsynced(record, { entity: "timerState", id: OWNER, reason: "check_violation" }).label).toBe("Timer");
        expect(describeUnsynced(record, { entity: "pmMeta", id: OWNER, reason: "check_violation" }).label).toBe("Project Manager");
    });

    it("names a deletion from the Last-synced copy", () => {
        const record = baseRecord({
            state: { ...defaultAppState(), tasks: {} },
            lastSynced: snapshot({
                tasks: { t1: { value: T("t1", "Old"), updatedAt: T1 } },
            }),
            taskTombstones: { t1: { id: "t1", deletedAt: T1 } },
        });
        const item = describeUnsynced(record, { entity: "taskTombstones", id: "t1", reason: "check_violation" });
        expect(item.label).toBe("Deleted task 'Old'");
    });

    it("names a deleted pet profile from the Last-synced copy", () => {
        const record = baseRecord({
            lastSynced: snapshot({
                petProfile: {
                    value: { id: "p1", name: "Rex", birthDate: "2025-01-01", createdAt: T1, updatedAt: T1 },
                    updatedAt: T1,
                },
            }),
            petProfileTombstone: { id: "p1", deletedAt: T1 },
        });
        expect(describeUnsynced(record, { entity: "petProfileTombstone", id: "p1", reason: "check_violation" }).label)
            .toBe("Deleted pet profile 'Rex'");
    });

    it("falls back to a type word when the name cannot be found", () => {
        const record = baseRecord();
        expect(describeUnsynced(record, { entity: "taskUpserts", id: "missing", reason: "check_violation" }).label)
            .toBe("Task (unnamed)");
        expect(describeUnsynced(record, { entity: "habitUpserts", id: "missing", reason: "check_violation" }).label)
            .toBe("Habit (unnamed)");
    });

    it("reports the unreadable server Edit time reason as a sentence", () => {
        const record = baseRecord();
        const item = describeUnsynced(record, {
            entity: "taskUpserts", id: "t1", reason: "unreadable_server_edit_time",
        });
        expect(item.reason).toBe("The server copy has an unreadable edit time");
        expect(item.reason).not.toBe("unreadable_server_edit_time");
    });

    it("names a full wipe and an unconfirmed finished Work period for the Pending items list", () => {
        const record = baseRecord({
            state: {
                ...defaultAppState(),
                tasks: { t1: T("t1", "Write report") },
                logs: [LOG("log-1", "t1")],
            },
        });
        expect(describeUnsynced(record, { entity: "fullWipe", id: "fullWipe", reason: "" }).label)
            .toBe("Reset all timer data");
        // The Pending items list names the journaled completion as finished.
        expect(
            describeUnsynced(
                record,
                { entity: "logUpserts", id: "log-1", reason: "" },
                { unconfirmedCompletion: true },
            ).label,
        ).toBe("Finished Work period on 'Write report'");
        // The sync bar's warning keeps #243's plain Work period name.
        expect(describeUnsynced(record, { entity: "logUpserts", id: "log-1", reason: "" }).label)
            .toBe("Work period on 'Write report'");
    });
});
