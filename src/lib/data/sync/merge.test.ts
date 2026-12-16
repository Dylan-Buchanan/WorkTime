import { emptyPMRecords } from "../staging/types";
import { composeEnergyEntry } from "../../energy";
import { describe, expect, it } from "vitest";
import type { ActiveTimer, Goal, Habit, HabitCompletion, PetActivityRecord, PetFixation, PetNapRecord, PetNotableEvent, PetProfile, PetScheduleItem, PetTrainingSkill, PetWeightEntry, PomodoroLogEntry, Task } from "../../../state/types";
import { defaultAppState } from "../../engine";
import { createGoal } from "../../goals/factories";
import { buildGoalCheckInFixture, buildGoalFixture, buildGoalTrackerFixture } from "../../goals/testFixtures";
import { LocalStagingStore } from "../staging/LocalStagingStore";
import type { StagedOwnerRecord, SyncSnapshot, TimerStateSlice, PendingTimerCompletion } from "../staging/types";
import type { PushPlan } from "./types";
import { buildPushPlan, commitAcknowledgedPush, isLiveTimer, keepSupersededChange, mergePulledSnapshot, MergeError, pendingRecordKeys, useAccountSupersededChange, withoutRejected } from "./merge";
import { canonicalTimestamp, canonicalizeTimestampFields, compareTimestamps, nowTimestamp, strictlyAfter, VALUE_TIMESTAMP_FIELDS } from "./timestamps";
import { isPlanNonEmpty, pushedSnapshotFromPlan } from "./SyncCoordinator";
import { pmDocument, stagePM } from "./pmRecords";
import type { Todo, TodoCompletion } from "../../todos";

const NOW = new Date("2026-01-10T00:00:00.000Z");
const T1 = "2026-01-01T00:00:00.000Z";
const T2 = "2026-01-02T00:00:00.000Z";
const T3 = "2026-01-03T00:00:00.000Z";
const T3_LATER = strictlyAfter(T3);
const C2 = canonicalTimestamp(T2);
const C3 = canonicalTimestamp(T3);

function T(id: string, overrides: Partial<Task> = {}): Task {
    return {
        id,
        name: `Task ${id}`,
        target_pomodoros: 2,
        completed_pomodoros: 0,
        created_at: "2026-01-01T00:00:00.000Z",
        completed_at: null,
        break_skips: 0,
        archived: false,
        ...overrides,
    };
}

function LOG(id: string, overrides: Partial<PomodoroLogEntry> = {}): PomodoroLogEntry {
    return {
        id,
        task_id: "t1",
        duration_minutes: 25,
        finished_at: "2026-01-01T00:25:00.000Z",
        was_break: false,
        break_skipped: false,
        ...overrides,
    };
}

function H(id: string, overrides: Partial<Habit> = {}): Habit {
    return {
        id,
        name: `Habit ${id}`,
        description: "",
        color: "#ffffff",
        frequency: "daily",
        position: 0,
        isArchived: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        ...overrides,
    };
}

function HC(id: string, habitId: string, overrides: Partial<HabitCompletion> = {}): HabitCompletion {
    return {
        id,
        habitId,
        bucket: "2026-01-01",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        ...overrides,
    };
}

function TD(id: string, overrides: Partial<Todo> = {}): Todo {
    return { id, title: `Todo ${id}`, rule: null, dueDate: null, estimate: 1, currentTaskId: null, position: 0, isArchived: false,
        createdAt: T1, updatedAt: T1, ...overrides };
}
function TC(id: string, todoId: string, overrides: Partial<TodoCompletion> = {}): TodoCompletion {
    return { id, todoId, bucket: "2026-01-05", createdAt: T2, updatedAt: T2, ...overrides };
}
function G(id: string, title: string, updatedAt = T1): Goal {
    return createGoal({ trackerId: "tracker-1", title }, new Date(updatedAt), id);
}

function PA(id: string, timestamp = T1, overrides: Partial<PetActivityRecord> = {}): PetActivityRecord {
    return { id, activityType: "potty", timestamp, createdAt: T1, ...overrides };
}

function PP(name: string, updatedAt = T1): PetProfile {
    return { id: "profile-1", name, birthDate: "2025-12-01", createdAt: T1, updatedAt };
}

/**
 * A pulled habit snapshot row: the domain `updatedAt` mirrors the transport
 * `updated_at` value exactly, as `SupabaseDataAccess.validateHabit` produces.
 */
function HROW(habit: Habit, updatedAt: string): NonNullable<SyncSnapshot["habits"][string]> {
    return { value: { ...habit, updatedAt }, updatedAt };
}

function timerSlice(timer: ActiveTimer | null): TimerStateSlice {
    return { active_task: "t1", current_cycle_pomodoros: 0, timer };
}

function snapshot(overrides: Partial<SyncSnapshot> = {}): SyncSnapshot {
    return {
        tasks: {},
        logs: {},
        habits: {},
        habitCompletions: {},
        todos: {},
        todoCompletions: {},
        settings: { value: { ...defaultAppState().settings }, updatedAt: T1 },
        timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: T1, completed: false },
        ...emptyPMRecords(),
        petActivityRecords: {}, petProfile: { value: null, updatedAt: null }, petScheduleItems: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {}, goals: {}, goalUpdatedAt: {}, goalTombstones: {}, goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        petNapRecords: {}, energyEntries: {}, petWeightEntries: {}, petTrainingSkills: {}, petFixations: {}, petNotableEvents: {},
        ...overrides,
    };
}

/** Builds an initialized record whose local state exactly matches `baseline`. */
function recordFromBaseline(baseline: SyncSnapshot, overrides: Partial<StagedOwnerRecord> = {}): StagedOwnerRecord {
    const slice = baseline.timerState.value ?? { active_task: null, current_cycle_pomodoros: 0, timer: null };
    return {
        schemaVersion: 15,
        lastPulledAt: null,
        supersededChanges: {},
        ownerId: "owner-a",
        revision: 1,
        initialized: true,
        state: {
            tasks: Object.fromEntries(Object.entries(baseline.tasks).map(([id, row]) => [id, { ...row.value }])),
            logs: Object.values(baseline.logs).map((log) => ({ ...log })),
            settings: { ...(baseline.settings.value ?? defaultAppState().settings) },
            active_task: slice.active_task ?? null,
            current_cycle_pomodoros: slice.current_cycle_pomodoros,
            timer: slice.timer ? { ...slice.timer } : null,
        },
        pmProjects: baseline.pmProjects, pmProjectUpdatedAt: baseline.pmProjectUpdatedAt,
        pmTasks: baseline.pmTasks, pmTaskUpdatedAt: baseline.pmTaskUpdatedAt,
        pmTaskTombstones: baseline.pmTaskTombstones, pmProjectTombstones: baseline.pmProjectTombstones,
        pmMeta: baseline.pmMeta,
        taskUpdatedAt: {},
        settingsUpdatedAt: baseline.settings.updatedAt,
        timerUpdatedAt: baseline.timerState.updatedAt,
        pmMetaUpdatedAt: baseline.pmMetaUpdatedAt,
        timerCompleted: baseline.timerState.completed,
        taskTombstones: {},
        logTombstones: {},
        fullWipe: null,
        pendingCompletions: [],
        unbootstrapped: false,
        lastSynced: baseline,
        habits: Object.fromEntries(Object.entries(baseline.habits).map(([id, row]) => [id, { ...row.value }])),
        habitCompletions: Object.fromEntries(
            Object.entries(baseline.habitCompletions).map(([id, completion]) => [id, { ...completion }]),
        ),
        habitUpdatedAt: {},
        habitTombstones: {},
        habitCompletionTombstones: {},
        todos: Object.fromEntries(Object.entries(baseline.todos).map(([id, row]) => [id, { ...row.value }])),
        todoUpdatedAt: {},
        todoTombstones: {},
        todoCompletions: { ...baseline.todoCompletions },
        todoCompletionTombstones: {},
        petActivityRecords: {},
        petActivityUpdatedAt: {},
        petActivityTombstones: {},
        petProfile: null,
        petProfileUpdatedAt: null,
        petProfileTombstone: null,
        petScheduleItems: {},
        petScheduleUpdatedAt: {},
        petScheduleTombstones: {},
        petReminderMarks: {},
        petNapRecords: {},
        petNapUpdatedAt: {},
        petNapTombstones: {},
        energyEntries: {}, petWeightEntries: {},
        energyUpdatedAt: {}, petWeightUpdatedAt: {},
        petWeightTombstones: {},
        petTrainingSkills: {},
        petTrainingSkillUpdatedAt: {},
        petTrainingSkillTombstones: {},
        petFixations: {},
        petFixationUpdatedAt: {},
        petFixationTombstones: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {}, goals: {}, goalUpdatedAt: {}, goalTombstones: {}, goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        petNotableEvents: {},
        petNotableEventUpdatedAt: {},
        petNotableEventTombstones: {},
        ...overrides,
    };
}

function uninitializedRecord(overrides: Partial<StagedOwnerRecord> = {}): StagedOwnerRecord {
    return {
        schemaVersion: 15,
        lastPulledAt: null,
        supersededChanges: {},
        ownerId: "owner-a",
        revision: 0,
        initialized: false,
        state: defaultAppState(),
        ...emptyPMRecords(),
        petProfileTombstone: null,
        taskUpdatedAt: {},
        settingsUpdatedAt: null,
        timerUpdatedAt: null,
        timerCompleted: false,
        taskTombstones: {},
        logTombstones: {},
        fullWipe: null,
        pendingCompletions: [],
        unbootstrapped: false,
        lastSynced: null,
        habits: {},
        habitCompletions: {},
        habitUpdatedAt: {},
        habitTombstones: {},
        habitCompletionTombstones: {},
        todos: {},
        todoUpdatedAt: {},
        todoTombstones: {},
        todoCompletions: {},
        todoCompletionTombstones: {},
        petActivityRecords: {},
        petActivityUpdatedAt: {},
        petActivityTombstones: {},
        petProfile: null,
        petProfileUpdatedAt: null,
        petScheduleItems: {},
        petScheduleUpdatedAt: {},
        petScheduleTombstones: {},
        petReminderMarks: {},
        petNapRecords: {},
        petNapUpdatedAt: {},
        petNapTombstones: {},
        energyEntries: {}, petWeightEntries: {},
        energyUpdatedAt: {}, petWeightUpdatedAt: {},
        petWeightTombstones: {},
        petTrainingSkills: {},
        petTrainingSkillUpdatedAt: {},
        petTrainingSkillTombstones: {},
        petFixations: {},
        petFixationUpdatedAt: {},
        petFixationTombstones: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {}, goals: {}, goalUpdatedAt: {}, goalTombstones: {}, goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        petNotableEvents: {},
        petNotableEventUpdatedAt: {},
        petNotableEventTombstones: {},
        ...overrides,
    };
}

describe("isLiveTimer", () => {
    it("protects only running, unexpired, unpaused timers", () => {
        const running = makeTimer({ ends_at: "2026-01-10T00:25:00.000Z" });
        expect(isLiveTimer(running, NOW)).toBe(true);

        expect(isLiveTimer({ ...running, paused: true }, NOW)).toBe(false);
        expect(isLiveTimer({ ...running, ends_at: "2026-01-09T00:25:00.000Z" }, NOW)).toBe(false);
        expect(isLiveTimer(null, NOW)).toBe(false);
    });

    it("fails safe for an invalid ends_at instead of treating the timer as live", () => {
        expect(isLiveTimer(makeTimer({ ends_at: "not-a-date" }), NOW)).toBe(false);
    });
});

describe("mergePulledSnapshot task matrix", () => {
    const base = snapshot({
        tasks: { t1: { value: T("t1", { name: "Base" }), updatedAt: T1 } },
    });

    it("keeps a local-only change pending against the pulled baseline", () => {
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const remote = base;

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1.name).toBe("Local");
        expect(merged.record.taskUpdatedAt.t1).toBe(C2);
        expect(merged.record.lastSynced).toBe(remote);
        expect(merged.remoteBaseline).toBe(remote);
        expect(pendingRecordKeys(merged.record).size).toBe(1);

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.taskUpserts).toEqual([{ value: T("t1", { name: "Local" }), updatedAt: C2 }]);
        expect(plan.acknowledged.taskUpserts.t1).toEqual({ value: T("t1", { name: "Local" }), updatedAt: C2 });

        const pushed = { ...remote, tasks: { t1: { value: T("t1", { name: "Local" }), updatedAt: T2 } } };
        const committed = commitAcknowledgedPush(merged.record, plan, pushed);
        expect(committed.taskUpdatedAt.t1).toBeUndefined();
        expect(committed.lastSynced).toBe(pushed);
    });

    it("preserves a local edit when the remote deletes the baseline task", () => {
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const remote = snapshot();

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1.name).toBe("Local");
        expect(merged.record.taskUpdatedAt.t1).toBe(C2);
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(buildPushPlan(merged.record, NOW).taskUpserts).toEqual([
            { value: T("t1", { name: "Local" }), updatedAt: C2 },
        ]);
    });

    it("adopts a remote-only change with nothing left to push", () => {
        const record = recordFromBaseline(base);
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Remote" }), updatedAt: T3 } },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1.name).toBe("Remote");
        expect(merged.record.taskUpdatedAt.t1).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(0);

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.taskUpserts).toEqual([]);
        expect(plan.fullWipe).toBe(false);
    });

    it("lets the later updated_at win a same-field conflict", () => {
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Remote" }), updatedAt: T3 } },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1.name).toBe("Remote");
        expect(pendingRecordKeys(merged.record).size).toBe(0);
    });

    it("keeps local when the local updated_at is newer in a same-field conflict", () => {
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T3 },
        });
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Remote" }), updatedAt: T2 } },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1.name).toBe("Local");
        expect(merged.record.taskUpdatedAt.t1).toBe(C3);
        expect(pendingRecordKeys(merged.record).size).toBe(1);

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.taskUpserts).toEqual([{ value: T("t1", { name: "Local" }), updatedAt: C3 }]);
    });

    it("preserves different-field changes from both branches", () => {
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Base", target_pomodoros: 5 }), updatedAt: T3 } },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1).toEqual(T("t1", { name: "Local", target_pomodoros: 5 }));
        // The merged row differs from the pulled remote row, so its Edit time
        // must move strictly past the remote's or the server's LWW gate would
        // drop the re-push (issue #240 R-5).
        expect(merged.record.taskUpdatedAt.t1).toBe(T3_LATER);
        expect(pendingRecordKeys(merged.record).size).toBe(1);

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.taskUpserts).toEqual([
            { value: T("t1", { name: "Local", target_pomodoros: 5 }), updatedAt: T3_LATER },
        ]);
    });

    it("chooses remote on an exact updated_at tie", () => {
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Remote" }), updatedAt: T2 } },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1.name).toBe("Remote");
        expect(merged.record.taskUpdatedAt.t1).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
    });

    it("treats remote absence of a baseline row as a remote deletion", () => {
        const record = recordFromBaseline(base);
        const remote = snapshot();

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1).toBeUndefined();
        expect(merged.record.taskTombstones.t1).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
    });

    it("does not delete a task independently created locally after the baseline", () => {
        const record = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                tasks: { t1: T("t1", { name: "Base" }), t2: T("t2", { name: "New" }) },
            },
            taskUpdatedAt: { t2: T2 },
        });
        const remote = base;

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t2).toEqual(T("t2", { name: "New" }));
        expect(pendingRecordKeys(merged.record).size).toBe(1);

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.taskUpserts).toEqual([{ value: T("t2", { name: "New" }), updatedAt: C2 }]);
    });

    it("keeps a newer local tombstone pending against a still-present remote row", () => {
        const record = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                tasks: {},
            },
            taskTombstones: { t1: { id: "t1", deletedAt: T2 } },
        });
        const remote = base;

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1).toBeUndefined();
        expect(merged.record.taskTombstones.t1).toEqual({ id: "t1", deletedAt: C2 });
        expect(pendingRecordKeys(merged.record).size).toBe(1);

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.taskTombstones).toEqual([{ id: "t1", deletedAt: C2 }]);
    });

    it("revives a task when a newer remote update beats the local tombstone", () => {
        const record = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                tasks: {},
            },
            taskTombstones: { t1: { id: "t1", deletedAt: T2 } },
        });
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Revived" }), updatedAt: T3 } },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1.name).toBe("Revived");
        expect(merged.record.taskTombstones.t1).toBeUndefined();
        expect(merged.record.taskUpdatedAt.t1).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
    });

    it("drops the tombstone when the remote already deleted the row", () => {
        const record = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                tasks: {},
            },
            taskTombstones: { t1: { id: "t1", deletedAt: T2 } },
        });
        const remote = snapshot();

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1).toBeUndefined();
        expect(merged.record.taskTombstones.t1).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
    });

    it("treats an unreadable local timestamp as missing instead of ordering NaN", () => {
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: "not-a-date" },
        });
        const remote = base;

        // The unreadable Edit time is treated as missing (ADR-0002), so the
        // local value survives and the merge re-stamps it just past the pulled
        // copy instead of ordering an invalid date.
        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1.name).toBe("Local");
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(compareTimestamps(merged.record.taskUpdatedAt.t1, T1)).toBe(1);
    });

    it("merges created_at divergence under the same field rule", () => {
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { created_at: "2026-01-02T00:00:00.000Z" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { created_at: "2026-01-03T00:00:00.000Z" }), updatedAt: T3 } },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1.created_at).toBe("2026-01-03T00:00:00.000Z");
    });
});

describe("fractional Work period credit comparison", () => {
    const base = snapshot({
        tasks: { t1: { value: T("t1", { completed_pomodoros: 0.3 }), updatedAt: T1 } },
    });

    it("keeps a task that differs from the Last-synced copy only at single precision out of the push plan", () => {
        const local = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                tasks: { t1: T("t1", { completed_pomodoros: 0.1 + 0.2 }) },
            },
        });

        const merged = mergePulledSnapshot(local, base, NOW);

        // Neither side counts as changed, so no stamp survives and nothing is pushed.
        expect(merged.record.state.tasks.t1.completed_pomodoros).toBe(0.1 + 0.2);
        expect(merged.record.taskUpdatedAt.t1).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        expect(buildPushPlan(merged.record, NOW).taskUpserts).toEqual([]);
    });

    it("keeps a pulled task whose credit the retired real column rounded from looking remotely changed", () => {
        const exact = snapshot({
            tasks: { t1: { value: T("t1", { completed_pomodoros: 0.3 }), updatedAt: T1 } },
        });
        const local = recordFromBaseline(exact);
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { completed_pomodoros: 0.1 + 0.2 }), updatedAt: T1 } },
        });

        const merged = mergePulledSnapshot(local, remote, NOW);

        expect(merged.record.taskUpdatedAt.t1).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        expect(buildPushPlan(merged.record, NOW).taskUpserts).toEqual([]);
    });

    it("still treats a credit change that differs at single precision as a real edit", () => {
        const local = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                tasks: { t1: T("t1", { completed_pomodoros: 1.5 }) },
            },
            taskUpdatedAt: { t1: T2 },
        });

        const merged = mergePulledSnapshot(local, base, NOW);

        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(buildPushPlan(merged.record, NOW).taskUpserts).toEqual([
            { value: T("t1", { completed_pomodoros: 1.5 }), updatedAt: C2 },
        ]);
    });

    it("does not re-push a Slice log whose duration only differs at single precision", () => {
        const logBase = snapshot({ logs: { "log-1": LOG("log-1", { duration_minutes: 0.3 }) } });
        const local = recordFromBaseline(logBase, {
            state: {
                ...recordFromBaseline(logBase).state,
                logs: [LOG("log-1", { duration_minutes: 0.1 + 0.2 })],
            },
        });

        expect(buildPushPlan(local, NOW).logUpserts).toEqual([]);
    });
});

describe("task merge boundary", () => {
    it("preserves task state without carrying retired owner-local progress", () => {
        const live = T("live");
        const archived = T("archived", { archived: true });
        const completed = T("completed", { completed_at: T2 });
        const base = snapshot({
            tasks: {
                live: { value: live, updatedAt: T1 },
                archived: { value: archived, updatedAt: T1 },
                completed: { value: completed, updatedAt: T1 },
            },
        });
        const record = recordFromBaseline(base);

        const merged = mergePulledSnapshot(record, base, NOW);
        expect(merged.record.state.tasks).toEqual({ live, archived, completed });
        expect(merged.record).not.toHaveProperty("inProgress" + "Pomodoros");
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        const plan = buildPushPlan(merged.record, NOW);
        expect(plan).not.toHaveProperty("inProgress" + "Pomodoros");

        const committed = commitAcknowledgedPush(merged.record, plan, base);
        expect(committed.state.tasks).toEqual({ live, archived, completed });
    });
});

describe("mergePulledSnapshot habit matrix", () => {
    const base = snapshot({
        habits: { h1: HROW(H("h1", { name: "Base" }), T1) },
    });

    it("preserves different-field changes from both branches", () => {
        const record = recordFromBaseline(base, {
            habits: { h1: H("h1", { name: "Local" }) },
            habitUpdatedAt: { h1: T2 },
        });
        const remote = snapshot({
            habits: { h1: HROW(H("h1", { name: "Base", color: "#000000" }), T3) },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.habits.h1.name).toBe("Local");
        expect(merged.record.habits.h1.color).toBe("#000000");
        // The synthesized row differs from the pulled remote row, so its
        // transport stamp must be strictly later than the remote T3 for the
        // RPC LWW gate to accept the re-push; the domain updatedAt mirrors it.
        expect(merged.record.habits.h1.updatedAt).toBe(T3_LATER);
        expect(merged.record.habitUpdatedAt.h1).toBe(T3_LATER);
        expect(pendingRecordKeys(merged.record).size).toBe(1);

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.habitUpserts).toEqual([
            { value: H("h1", { name: "Local", color: "#000000", updatedAt: T3_LATER }), updatedAt: T3_LATER },
        ]);
        expect(plan.acknowledged.habitUpserts.h1).toEqual({
            value: H("h1", { name: "Local", color: "#000000", updatedAt: T3_LATER }),
            updatedAt: T3_LATER,
        });
    });

    it("lets the later updated_at win a same-field conflict and the remote wins an exact tie", () => {
        const record = recordFromBaseline(base, {
            habits: { h1: H("h1", { name: "Local" }) },
            habitUpdatedAt: { h1: T2 },
        });
        const remote = snapshot({
            habits: { h1: HROW(H("h1", { name: "Remote" }), T3) },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.habits.h1.name).toBe("Remote");
        expect(pendingRecordKeys(merged.record).size).toBe(0);

        // A local stamp newer than the remote keeps local and stays pending.
        const localNewer = recordFromBaseline(base, {
            habits: { h1: H("h1", { name: "Local" }) },
            habitUpdatedAt: { h1: T3 },
        });
        const remoteOlder = snapshot({
            habits: { h1: HROW(H("h1", { name: "Remote" }), T2) },
        });
        const merged2 = mergePulledSnapshot(localNewer, remoteOlder, NOW);
        expect(merged2.record.habits.h1.name).toBe("Local");
        expect(merged2.record.habitUpdatedAt.h1).toBe(C3);
        expect(pendingRecordKeys(merged2.record).size).toBe(1);
        expect(buildPushPlan(merged2.record, NOW).habitUpserts).toEqual([
            { value: H("h1", { name: "Local", updatedAt: C3 }), updatedAt: C3 },
        ]);

        // An exact timestamp tie chooses the remote value.
        const tied = snapshot({
            habits: { h1: HROW(H("h1", { name: "Remote" }), C2) },
        });
        const merged3 = mergePulledSnapshot(record, tied, NOW);
        expect(merged3.record.habits.h1.name).toBe("Remote");
        expect(merged3.record.habitUpdatedAt.h1).toBeUndefined();
        expect(pendingRecordKeys(merged3.record).size).toBe(0);
    });

    it("keeps a locally created habit and adopts a remote-only habit", () => {
        const record = recordFromBaseline(base, {
            habits: { h1: H("h1", { name: "Base" }), h2: H("h2", { name: "Local" }) },
            habitUpdatedAt: { h2: T2 },
        });
        const remote = snapshot({
            habits: {
                h1: HROW(H("h1", { name: "Base" }), T1),
                h3: HROW(H("h3", { name: "Remote" }), T3),
            },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.habits.h2.name).toBe("Local");
        expect(merged.record.habits.h3.name).toBe("Remote");
        expect(merged.record.habitUpdatedAt.h2).toBe(C2);
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(buildPushPlan(merged.record, NOW).habitUpserts).toEqual([
            { value: H("h2", { name: "Local" }), updatedAt: C2 },
        ]);
    });

    it("treats remote absence of a baseline habit as a remote deletion", () => {
        const record = recordFromBaseline(base);
        const merged = mergePulledSnapshot(record, snapshot(), NOW);
        expect(merged.record.habits.h1).toBeUndefined();
        expect(merged.record.habitTombstones.h1).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
    });

    it("keeps a newer local habit tombstone pending and revives on a newer remote row", () => {
        const record = recordFromBaseline(base, {
            habits: {},
            habitTombstones: { h1: { id: "h1", deletedAt: T2 } },
        });

        const merged = mergePulledSnapshot(record, base, NOW);
        expect(merged.record.habits.h1).toBeUndefined();
        expect(merged.record.habitTombstones.h1).toEqual({ id: "h1", deletedAt: C2 });
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(buildPushPlan(merged.record, NOW).habitTombstones).toEqual([{ id: "h1", deletedAt: C2 }]);

        const revived = mergePulledSnapshot(
            record,
            snapshot({ habits: { h1: HROW(H("h1", { name: "Revived" }), T3) } }),
            NOW,
        );
        expect(revived.record.habits.h1.name).toBe("Revived");
        expect(revived.record.habitTombstones.h1).toBeUndefined();
        expect(revived.record.habitUpdatedAt.h1).toBeUndefined();
        expect(pendingRecordKeys(revived.record).size).toBe(0);
    });

    it("preserves a local habit edit when the remote deletes the baseline habit", () => {
        const record = recordFromBaseline(base, {
            habits: { h1: H("h1", { name: "Local" }) },
            habitUpdatedAt: { h1: T2 },
        });
        const merged = mergePulledSnapshot(record, snapshot(), NOW);
        expect(merged.record.habits.h1.name).toBe("Local");
        expect(merged.record.habitUpdatedAt.h1).toBe(C2);
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(buildPushPlan(merged.record, NOW).habitUpserts).toEqual([
            { value: H("h1", { name: "Local" }), updatedAt: C2 },
        ]);
    });

    it("treats an unreadable local habit timestamp as missing instead of ordering NaN", () => {
        const record = recordFromBaseline(base, {
            habits: { h1: H("h1", { name: "Local" }) },
            habitUpdatedAt: { h1: "not-a-date" },
        });
        const merged = mergePulledSnapshot(record, base, NOW);
        expect(merged.record.habits.h1.name).toBe("Local");
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(compareTimestamps(merged.record.habitUpdatedAt.h1, T1)).toBe(1);
    });

    it("sends a changed unstamped habit with a recovered Edit time when building the push plan", () => {
        const record = recordFromBaseline(base, {
            habits: { h1: H("h1", { name: "Changed but unstamped" }) },
        });
        const plan = buildPushPlan(record, NOW);
        expect(plan.habitUpserts).toEqual([
            { value: H("h1", { name: "Changed but unstamped" }), updatedAt: nowTimestamp(NOW) },
        ]);
        expect(plan.acknowledged.habitUpserts.h1).toEqual({
            value: H("h1", { name: "Changed but unstamped" }),
            updatedAt: nowTimestamp(NOW),
        });
    });
});

describe("habit completion union", () => {
    it("unions local and remote completions, dedups by id, and lets the remote win same-id rows", () => {
        const base = snapshot({ habitCompletions: { c0: HC("c0", "h1") } });
        const record = recordFromBaseline(base, {
            habitCompletions: {
                c0: HC("c0", "h1"),
                c1: HC("c1", "h1", { bucket: "2026-01-02" }),
            },
        });
        const remote = snapshot({
            habitCompletions: {
                c0: HC("c0", "h1", { updatedAt: T3 }),
                c2: HC("c2", "h1", { bucket: "2026-01-03" }),
            },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(Object.keys(merged.record.habitCompletions).sort()).toEqual(["c0", "c1", "c2"]);
        expect(merged.record.habitCompletions.c0.updatedAt).toBe(T3); // remote same-id wins
        expect(pendingRecordKeys(merged.record).size).toBe(1); // only the locally-new c1 stays pending

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.habitCompletionUpserts).toEqual([HC("c1", "h1", { bucket: "2026-01-02" })]);
        expect(plan.acknowledged.habitCompletionUpserts.c1).toEqual(HC("c1", "h1", { bucket: "2026-01-02" }));
    });

    it("prefers the pulled server completion when a local id occupies the same bucket", () => {
        const base = snapshot({ habitCompletions: { cA: HC("cA", "h1") } });
        const record = recordFromBaseline(base, {
            habitCompletions: { cB: HC("cB", "h1") },
        });
        const remote = snapshot({ habitCompletions: { cA: HC("cA", "h1") } });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(Object.keys(merged.record.habitCompletions)).toEqual(["cA"]);
        expect(merged.record.habitCompletions.cA.id).toBe("cA");
        expect(merged.record.habitCompletions.cB).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        expect(buildPushPlan(merged.record, NOW).habitCompletionUpserts).toEqual([]);
    });

    it("keeps a completion tombstone pending while the pulled remote still carries the id", () => {
        const base = snapshot({ habitCompletions: { c1: HC("c1", "h1") } });
        const record = recordFromBaseline(base, {
            habitCompletions: {},
            habitCompletionTombstones: { c1: { id: "c1", deletedAt: T2 } },
        });

        const merged = mergePulledSnapshot(record, base, NOW);
        expect(merged.record.habitCompletions.c1).toBeUndefined();
        expect(merged.record.habitCompletionTombstones.c1).toEqual({ id: "c1", deletedAt: T2 });
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(buildPushPlan(merged.record, NOW).habitCompletionTombstones).toEqual([{ id: "c1", deletedAt: T2 }]);
    });

    it("drops a completion tombstone once the remote no longer carries the id", () => {
        const base = snapshot({ habitCompletions: { c1: HC("c1", "h1") } });
        const record = recordFromBaseline(base, {
            habitCompletions: {},
            habitCompletionTombstones: { c1: { id: "c1", deletedAt: T2 } },
        });

        const merged = mergePulledSnapshot(record, snapshot(), NOW);
        expect(merged.record.habitCompletionTombstones.c1).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        expect(buildPushPlan(merged.record, NOW).habitCompletionTombstones).toEqual([]);
    });

    it("clears cascaded completion tombstones when a newer remote habit update revives the habit", () => {
        const base = snapshot({
            habits: { h1: HROW(H("h1", { name: "Base" }), T1) },
            habitCompletions: { c1: HC("c1", "h1"), c2: HC("c2", "h1", { bucket: "2026-01-02" }) },
        });
        const record = recordFromBaseline(base, {
            habits: {},
            habitTombstones: { h1: { id: "h1", deletedAt: T2 } },
            habitCompletions: {},
            habitCompletionTombstones: {
                c1: { id: "c1", deletedAt: T2, habitId: "h1" },
                c2: { id: "c2", deletedAt: T2, habitId: "h1" },
            },
        });
        const remote = snapshot({
            habits: { h1: HROW(H("h1", { name: "Revived" }), T3) },
            habitCompletions: { c1: HC("c1", "h1"), c2: HC("c2", "h1", { bucket: "2026-01-02" }) },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        // The newer remote update revives the habit...
        expect(merged.record.habits.h1.name).toBe("Revived");
        expect(merged.record.habitTombstones.h1).toBeUndefined();
        // ...and the cascaded completion tombstones are suppressed so the
        // history survives instead of being pushed as identity deletes.
        expect(merged.record.habitCompletions.c1.id).toBe("c1");
        expect(merged.record.habitCompletions.c2.id).toBe("c2");
        expect(merged.record.habitCompletionTombstones).toEqual({});
        expect(pendingRecordKeys(merged.record).size).toBe(0);

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.habitTombstones).toEqual([]);
        expect(plan.habitCompletionTombstones).toEqual([]);
    });

    it("keeps cascaded completion tombstones pending while the habit deletion still wins", () => {
        const base = snapshot({
            habits: { h1: HROW(H("h1", { name: "Base" }), T1) },
            habitCompletions: { c1: HC("c1", "h1") },
        });
        const record = recordFromBaseline(base, {
            habits: {},
            habitTombstones: { h1: { id: "h1", deletedAt: T2 } },
            habitCompletions: {},
            habitCompletionTombstones: { c1: { id: "c1", deletedAt: T2, habitId: "h1" } },
        });
        const remote = base;

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.habits.h1).toBeUndefined();
        expect(merged.record.habitTombstones.h1).toEqual({ id: "h1", deletedAt: C2 });
        // The cascade provenance survives the merge so the RPC can gate the
        // identity delete against the parent habit.
        expect(merged.record.habitCompletionTombstones.c1).toEqual({ id: "c1", deletedAt: T2, habitId: "h1" });
        expect(pendingRecordKeys(merged.record).size).toBe(2); // habit tombstone + completion tombstone

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.habitTombstones).toEqual([{ id: "h1", deletedAt: C2 }]);
        expect(plan.habitCompletionTombstones).toEqual([{ id: "c1", deletedAt: T2, habitId: "h1" }]);
        expect(plan.acknowledged.habitCompletionTombstones.c1).toEqual({ deletedAt: T2, habitId: "h1" });
    });

    it("keeps an individual uncheck tombstone pending even when the habit survives", () => {
        const base = snapshot({
            habits: { h1: HROW(H("h1", { name: "Base" }), T1) },
            habitCompletions: { c1: HC("c1", "h1") },
        });
        const record = recordFromBaseline(base, {
            habits: {},
            habitTombstones: { h1: { id: "h1", deletedAt: T2 } },
            habitCompletions: {},
            habitCompletionTombstones: { c1: { id: "c1", deletedAt: T2 } },
        });
        const remote = snapshot({
            habits: { h1: HROW(H("h1", { name: "Revived" }), T3) },
            habitCompletions: { c1: HC("c1", "h1") },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.habits.h1.name).toBe("Revived");
        // An unprovenanced tombstone has no cascade provenance, so it stays
        // pending even though the habit survived.
        expect(merged.record.habitCompletionTombstones.c1).toEqual({ id: "c1", deletedAt: T2 });
        expect(merged.record.habitCompletions.c1).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(buildPushPlan(merged.record, NOW).habitCompletionTombstones).toEqual([{ id: "c1", deletedAt: T2 }]);
    });
});

describe("singleton whole-row merges", () => {
    const base = snapshot({
        settings: { value: { work_minutes: 25, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" }, updatedAt: T1 },
    });

    const localSettings = { work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "06:30", end_of_day: "22:00" };

    it("adopts a remote settings change with nothing pending", () => {
        const record = recordFromBaseline(base);
        const remote = snapshot({
            settings: { value: { ...localSettings, work_minutes: 30 }, updatedAt: T3 },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.settings.work_minutes).toBe(30);
        expect(merged.record.state.settings.start_of_day).toBe("06:30");
        expect(merged.record.settingsUpdatedAt).toBeNull();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        expect(buildPushPlan(merged.record, NOW).settings).toBeNull();
    });

    it("keeps a local settings change pending and pushes it", () => {
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, settings: { ...localSettings } },
            settingsUpdatedAt: T2,
        });
        const remote = base;

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.settings).toEqual(localSettings);
        expect(merged.record.settingsUpdatedAt).toBe(C2);
        expect(pendingRecordKeys(merged.record).size).toBe(1);

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.settings).toEqual({ value: localSettings, updatedAt: C2 });
    });

    it("resolves a settings conflict by updated_at with remote winning ties", () => {
        const local = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, settings: { ...localSettings } },
            settingsUpdatedAt: T2,
        });
        const remoteNewer = snapshot({
            settings: { value: { ...localSettings, work_minutes: 30 }, updatedAt: T3 },
        });

        const merged = mergePulledSnapshot(local, remoteNewer, NOW);
        expect(merged.record.state.settings.work_minutes).toBe(30);
        expect(merged.record.settingsUpdatedAt).toBeNull();
        expect(pendingRecordKeys(merged.record).size).toBe(0);

        // Local stamp newer than remote wins.
        const localNewer = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, settings: { ...localSettings } },
            settingsUpdatedAt: T3,
        });
        const remoteOlder = snapshot({
            settings: { value: { ...localSettings, work_minutes: 30 }, updatedAt: T2 },
        });
        const merged2 = mergePulledSnapshot(localNewer, remoteOlder, NOW);
        expect(merged2.record.state.settings).toEqual(localSettings);
        expect(merged2.record.settingsUpdatedAt).toBe(C3);
        expect(pendingRecordKeys(merged2.record).size).toBe(1);
        expect(buildPushPlan(merged2.record, NOW).settings).toEqual({ value: localSettings, updatedAt: C3 });

        // Exact tie chooses remote.
        const tied = snapshot({
            settings: { value: { ...localSettings, work_minutes: 30 }, updatedAt: T2 },
        });
        const merged3 = mergePulledSnapshot(local, tied, NOW);
        expect(merged3.record.state.settings.work_minutes).toBe(30);
    });

    it("distinguishes a never-existing settings row from the default UI value", () => {
        const absent = snapshot({
            settings: { value: null, updatedAt: null },
            timerState: { value: null, updatedAt: null, completed: false },
            ...emptyPMRecords(),
        });
        const record = recordFromBaseline(absent);

        const merged = mergePulledSnapshot(record, absent, NOW);
        expect(merged.record.state.settings).toEqual(defaultAppState().settings);
        expect(merged.record.settingsUpdatedAt).toBeNull();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        expect(buildPushPlan(merged.record, NOW).settings).toBeNull();
    });

    it("pushes a local settings change even when the server row never existed", () => {
        const absent = snapshot({
            settings: { value: null, updatedAt: null },
            timerState: { value: null, updatedAt: null, completed: false },
            ...emptyPMRecords(),
        });
        const record = recordFromBaseline(absent, {
            state: { ...recordFromBaseline(absent).state, settings: { ...localSettings } },
            settingsUpdatedAt: T2,
        });

        const merged = mergePulledSnapshot(record, absent, NOW);
        expect(merged.record.state.settings).toEqual(localSettings);
        expect(merged.record.settingsUpdatedAt).toBe(C2);
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(buildPushPlan(merged.record, NOW).settings).toEqual({ value: localSettings, updatedAt: C2 });
    });

    it("merges Project Manager metadata as a singleton and keeps its timestamp", () => {
        const pm = { projects: {}, tasks: {}, meta: { initializedAt: T1 } };
        const basePm = snapshot();
        const record = recordFromBaseline(basePm, {
            pmMeta: { initializedAt: "2026-01-04T00:00:00.000Z" },
            pmMetaUpdatedAt: T2,
        });
        const remotePm = snapshot({
            pmMeta: pm.meta, pmMetaUpdatedAt: T3,
        });

        // Local stamp T2 is older than remote T3, so the remote PM wins.
        const merged = mergePulledSnapshot(record, remotePm, NOW);
        expect(merged.record.pmMeta).toEqual(pm.meta);
        expect(merged.record.pmMetaUpdatedAt).toBeNull();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        expect(buildPushPlan(merged.record, NOW).pmMeta).toBeNull();
    });
});

describe("log union, ordering, and tombstones", () => {
    const baseLog = LOG("log-0", { finished_at: "2026-01-01T00:25:00.000Z" });

    it("unions local and remote logs, dedups by id, and sorts by finished_at then id", () => {
        const base = snapshot({ logs: { "log-0": { ...baseLog } } });
        const record = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                logs: [baseLog, LOG("log-1", { finished_at: "2026-01-01T00:20:00.000Z" })],
            },
        });
        const remote = snapshot({
            logs: {
                "log-0": { ...baseLog },
                "log-2": LOG("log-2", { finished_at: "2026-01-01T00:30:00.000Z" }),
            },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.logs.map((log) => log.id)).toEqual(["log-1", "log-0", "log-2"]);
        expect(pendingRecordKeys(merged.record).size).toBe(1);

        const plan = buildPushPlan(merged.record, NOW);
        // Only the locally-new log is pushed; the remote-adopted log is already in the baseline.
        expect(plan.logUpserts).toEqual([LOG("log-1", { finished_at: "2026-01-01T00:20:00.000Z" })]);
        expect(plan.acknowledged.logUpserts["log-1"].id).toBe("log-1");
    });

    it("keeps a log tombstone pending while the pulled baseline still has the log", () => {
        const base = snapshot({ logs: { "log-0": { ...baseLog } } });
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, logs: [] },
            logTombstones: { "log-0": { id: "log-0", deletedAt: T2 } },
        });
        const remote = base;

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.logs).toHaveLength(0);
        expect(merged.record.logTombstones["log-0"]).toEqual({ id: "log-0", deletedAt: T2 });
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(buildPushPlan(merged.record, NOW).logTombstones).toEqual([{ id: "log-0", deletedAt: T2 }]);
    });

    it("clears a log tombstone once the remote no longer carries the log", () => {
        const base = snapshot({ logs: { "log-0": { ...baseLog } } });
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, logs: [] },
            logTombstones: { "log-0": { id: "log-0", deletedAt: T2 } },
        });
        const remote = snapshot();

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.logTombstones["log-0"]).toBeUndefined();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        expect(buildPushPlan(merged.record, NOW).logTombstones).toEqual([]);
    });

    it("retains a brand-new remote log unless its immutable id is explicitly tombstoned", () => {
        const base = snapshot();
        const remoteLog = LOG("log-remote", { finished_at: "2026-01-02T00:25:00.000Z" });
        const remote = snapshot({ logs: { "log-remote": { ...remoteLog } } });
        const record = recordFromBaseline(base, {
            logTombstones: { "log-remote": { id: "log-remote", deletedAt: T2 } },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.logs).toHaveLength(0);
        expect(merged.record.logTombstones["log-remote"]).toEqual({ id: "log-remote", deletedAt: T2 });
        expect(pendingRecordKeys(merged.record).size).toBe(1);
    });
});

describe("full wipe", () => {
    const pm = { projects: {}, tasks: {}, meta: { initializedAt: "2026-01-04T00:00:00.000Z" } };
    const W = "2026-01-05T00:00:00.000Z";

    it("ignores remote app state, keeps engine defaults and the marker, and merges PM", () => {
        const base = snapshot({
            tasks: { t1: { value: T("t1", { name: "Doomed" }), updatedAt: T3 } },
            logs: { "log-0": { ...LOG("log-0") } },
            settings: { value: { work_minutes: 45, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" }, updatedAt: T3 },
        });
        const record = recordFromBaseline(base, {
            fullWipe: { createdAt: W },
            timerCompleted: false,
            state: defaultAppState(),
            taskUpdatedAt: {},
            settingsUpdatedAt: null,
            timerUpdatedAt: null,
            taskTombstones: {},
            logTombstones: {},
            pmMeta: pm.meta,
            pmMetaUpdatedAt: "2026-01-04T00:00:00.000Z",
        });
        const remote = base;

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state).toEqual(defaultAppState());
        expect(merged.record).not.toHaveProperty("inProgress" + "Pomodoros");
        expect(merged.record.fullWipe).toEqual({ createdAt: W });
        expect(merged.record.lastSynced).toBe(remote);
        // PM merges normally and survives the wipe.
        expect(merged.record.pmMeta).toEqual(pm.meta);
        expect(merged.record.pmMetaUpdatedAt).toBe("2026-01-04T00:00:00.000000Z");
        expect(pendingRecordKeys(merged.record).size).toBe(2); // wipe + PM

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.fullWipe).toBe(true);
        expect(plan.taskUpserts).toEqual([]);
        expect(plan.logUpserts).toEqual([]);
        // Default settings/timer payloads required by the transactional RPC.
        expect(plan.settings).toEqual({ value: defaultAppState().settings, updatedAt: W });
        expect(plan.timerState).toEqual({
            value: { active_task: null, current_cycle_pomodoros: 0, timer: null },
            updatedAt: W,
            newGeneration: true,
        });
        expect(plan.pmMeta).toEqual({ value: pm.meta, updatedAt: "2026-01-04T00:00:00.000000Z" });
        expect(plan.acknowledged.fullWipe).toEqual({ createdAt: W });

        // After a successful wipe push the marker and default stamps clear.
        const pushed = snapshot({
            tasks: {},
            logs: {},
            settings: { value: defaultAppState().settings, updatedAt: W },
            timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: W, completed: false },
            pmMeta: pm.meta, pmMetaUpdatedAt: "2026-01-04T00:00:00.000Z",
        });
        const committed = commitAcknowledgedPush(merged.record, plan, pushed);
        expect(committed.fullWipe).toBeNull();
        expect(committed.settingsUpdatedAt).toBeNull();
        expect(committed.timerUpdatedAt).toBeNull();
        expect(committed.pmMetaUpdatedAt).toBeNull();
        expect(committed.lastSynced).toBe(pushed);
    });

    it("does not synthesize a PM deletion when the wipe carries no PM change", () => {
        const record = recordFromBaseline(snapshot(), {
            fullWipe: { createdAt: W },
            state: defaultAppState(),
        });
        const merged = mergePulledSnapshot(record, snapshot(), NOW);
        expect(merged.record.pmMeta).toBeNull();
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(buildPushPlan(merged.record, NOW).pmMeta).toBeNull();
    });

    it("rides habit and completion deltas on a full wipe and never resets them", () => {
        const base = snapshot({
            habits: { h1: { value: H("h1", { name: "Survivor" }), updatedAt: T1 } },
            habitCompletions: { c1: HC("c1", "h1") },
        });
        const record = recordFromBaseline(base, {
            fullWipe: { createdAt: W },
            state: defaultAppState(),
            taskUpdatedAt: {},
            settingsUpdatedAt: null,
            timerUpdatedAt: null,
            taskTombstones: {},
            logTombstones: {},
            habits: { h1: H("h1", { name: "Renamed" }), h2: H("h2", { name: "New" }) },
            habitUpdatedAt: { h1: T2, h2: T2 },
            habitCompletions: { c1: HC("c1", "h1"), c2: HC("c2", "h1", { bucket: "2026-01-02" }) },
        });
        const remote = base;

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state).toEqual(defaultAppState());
        expect(merged.record.fullWipe).toEqual({ createdAt: W });
        // Habits and completions are outside the wipe scope: they merge against
        // the pull and their deltas still ride the wipe plan.
        expect(merged.record.habits.h1.name).toBe("Renamed");
        expect(merged.record.habits.h2.name).toBe("New");
        expect(merged.record.habitCompletions.c2.bucket).toBe("2026-01-02");
        // wipe (1) + h1 rename + h2 creation (2) + new completion c2 (1).
        expect(pendingRecordKeys(merged.record).size).toBe(4);

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.fullWipe).toBe(true);
        expect(plan.habitUpserts).toEqual([
            { value: H("h1", { name: "Renamed", updatedAt: C2 }), updatedAt: C2 },
            { value: H("h2", { name: "New" }), updatedAt: C2 },
        ]);
        expect(plan.habitCompletionUpserts).toEqual([HC("c2", "h1", { bucket: "2026-01-02" })]);
        expect(plan.acknowledged.habitUpserts.h1).toEqual({
            value: H("h1", { name: "Renamed", updatedAt: C2 }),
            updatedAt: C2,
        });

        // The pushed wipe baseline keeps habits/completions and clears only
        // tasks/logs plus the default singleton rows.
        const pushed = snapshot({
            tasks: {},
            logs: {},
            settings: { value: defaultAppState().settings, updatedAt: W },
            timerState: { value: { active_task: null, current_cycle_pomodoros: 0, timer: null }, updatedAt: W, completed: false },
            habits: {
                h1: { value: H("h1", { name: "Renamed", updatedAt: T2 }), updatedAt: T2 },
                h2: { value: H("h2", { name: "New" }), updatedAt: T2 },
            },
            habitCompletions: {
                c1: HC("c1", "h1"),
                c2: HC("c2", "h1", { bucket: "2026-01-02" }),
            },
        });
        const committed = commitAcknowledgedPush(merged.record, plan, pushed);
        expect(committed.fullWipe).toBeNull();
        expect(committed.habitUpdatedAt.h1).toBeUndefined();
        expect(committed.habitUpdatedAt.h2).toBeUndefined();
        expect(committed.habits.h1.name).toBe("Renamed");
        expect(committed.lastSynced?.habits.h1.value.name).toBe("Renamed");
        expect(committed.lastSynced?.habitCompletions.c2.id).toBe("c2");
    });
});

describe("live-timer protection", () => {
    const runningTimer = makeTimer({ ends_at: "2026-01-10T00:25:00.000Z" });
    const remoteTimer = makeTimer({ ends_at: "2026-01-03T00:25:00.000Z" });

    function baseWithTimer(): { base: SyncSnapshot; record: StagedOwnerRecord } {
        const base = snapshot({
            tasks: { t1: { value: T("t1"), updatedAt: T1 } },
            timerState: { value: timerSlice(null), updatedAt: T1, completed: false },
        });
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, active_task: "t1", timer: runningTimer },
            timerUpdatedAt: T2,
        });
        return { base, record };
    }

    it("keeps a live local timer regardless of a newer remote timestamp", () => {
        const { record } = baseWithTimer();
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Remote" }), updatedAt: T3 } },
            timerState: { value: timerSlice(remoteTimer), updatedAt: T3, completed: false },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.timer).toEqual(runningTimer);
        expect(merged.record.timerUpdatedAt).toBe(C2);
        expect(merged.record.timerCompleted).toBe(false);
        // Tasks still merge while the timer is protected.
        expect(merged.record.state.tasks.t1.name).toBe("Remote");
        expect(pendingRecordKeys(merged.record).size).toBe(1); // only the protected timer

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.timerState).toEqual({ value: timerSlice(runningTimer), updatedAt: C2, newGeneration: true });
        expect(plan.taskUpserts).toEqual([]);
    });

    it("does not protect a paused timer against a newer remote row", () => {
        const { record } = baseWithTimer();
        record.state.timer = { ...runningTimer, paused: true };
        const remote = snapshot({
            timerState: { value: timerSlice(remoteTimer), updatedAt: T3, completed: false },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.timer).toEqual(remoteTimer);
        expect(merged.record.timerUpdatedAt).toBeNull();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
    });

    it("does not protect an expired timer against a newer remote row", () => {
        const { record } = baseWithTimer();
        record.state.timer = { ...runningTimer, ends_at: "2026-01-09T00:25:00.000Z" };
        const remote = snapshot({
            timerState: { value: timerSlice(remoteTimer), updatedAt: T3, completed: false },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.timer).toEqual(remoteTimer);
        expect(merged.record.timerUpdatedAt).toBeNull();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
    });

    it("does not retain an expired timer when the remote timer row was removed", () => {
        const expiredTimer = { ...runningTimer, ends_at: "2026-01-09T00:25:00.000Z" };
        const base = snapshot({ timerState: { value: timerSlice(expiredTimer), updatedAt: T1, completed: false } });
        const record = recordFromBaseline(base);
        const remote = snapshot({
            timerState: { value: null, updatedAt: null, completed: true },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.timer).toBeNull();
        expect(merged.record.timerCompleted).toBe(true);
    });

    it("keeps a newer local timer row when no remote change exists", () => {
        const { record } = baseWithTimer();
        const remote = snapshot({
            timerState: { value: timerSlice(null), updatedAt: T1, completed: false },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.timer).toEqual(runningTimer);
        expect(merged.record.timerUpdatedAt).toBe(C2);
        expect(pendingRecordKeys(merged.record).size).toBe(1);
    });

    it("does not report a live local timer as pending when the pull only reorders JSON keys", () => {
        // Postgres JSONB stores objects with its own key ordering, so a pulled
        // row is semantically equal to the acknowledged local value but
        // serializes differently. A live timer must not be seen as pending or
        // make the push plan throw for a missing updated_at stamp.
        const serverTimer: ActiveTimer = {
            kind: "Work",
            paused: false,
            ends_at: "2026-01-10T00:25:00.000Z",
            task_id: "t1",
            started_at: "2026-01-01T00:00:00.000Z",
            planned_secs: 25 * 60,
            accumulated_secs: 0,
            paused_remaining_secs: 0,
        };
        const base = snapshot({
            timerState: { value: timerSlice(serverTimer), updatedAt: T2, completed: false },
        });
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, active_task: "t1", timer: runningTimer },
            timerUpdatedAt: null,
        });
        const remote = snapshot({
            timerState: { value: timerSlice(serverTimer), updatedAt: T2, completed: false },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.timer).toEqual(runningTimer);
        expect(merged.record.timerUpdatedAt).toBeNull();
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        expect(() => buildPushPlan(merged.record, NOW)).not.toThrow();
    });
});

describe("buildPushPlan and commit", () => {
    it("throws a bootstrap error before the first successful pull", () => {
        expect(() => buildPushPlan(uninitializedRecord(), NOW)).toThrow(MergeError);
        expect(() => buildPushPlan(uninitializedRecord(), NOW)).toThrow(/bootstrap/);
        expect(() => buildPushPlan(uninitializedRecord({ initialized: true, lastSynced: null }), NOW)).toThrow(/bootstrap/);

        // The badge rule never throws and is empty before bootstrap, even with
        // staged edits and a journal entry.
        const staged = uninitializedRecord({
            state: { ...defaultAppState(), tasks: { t1: T("t1") } },
            taskUpdatedAt: { t1: T2 },
            pendingCompletions: [completionFixture()],
        });
        expect(pendingRecordKeys(staged).size).toBe(0);
        expect(pendingRecordKeys(uninitializedRecord({ initialized: true, lastSynced: null })).size).toBe(0);
    });

    it("produces identical retry plans and idempotent commits", () => {
        const base = snapshot({
            tasks: { t1: { value: T("t1", { name: "Base" }), updatedAt: T1 } },
            logs: { "log-0": { ...LOG("log-0") } },
        });
        const record = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                tasks: { t1: T("t1", { name: "Local" }), t2: T("t2", { name: "New" }) },
                logs: [LOG("log-0"), LOG("log-1", { finished_at: "2026-01-02T00:25:00.000Z" })],
                settings: { work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" },
            },
            taskUpdatedAt: { t1: T2, t2: T2 },
            settingsUpdatedAt: T2,
        });

        const plan1 = buildPushPlan(record, NOW);
        const plan2 = buildPushPlan(record, NOW);
        expect(plan2).toEqual(plan1);
        expect(plan1.baseRevision).toBe(record.revision);
        expect(plan1.taskUpserts).toHaveLength(2);
        expect(plan1.logUpserts).toHaveLength(1);
        expect(plan1.settings).toEqual({
            value: { work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" },
            updatedAt: C2,
        });

        const pushed = snapshot({
            tasks: {
                t1: { value: T("t1", { name: "Local" }), updatedAt: T2 },
                t2: { value: T("t2", { name: "New" }), updatedAt: T2 },
            },
            logs: { "log-0": { ...LOG("log-0") }, "log-1": { ...LOG("log-1", { finished_at: "2026-01-02T00:25:00.000Z" }) } },
            settings: { value: { work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" }, updatedAt: T2 },
        });
        const committed = commitAcknowledgedPush(record, plan1, pushed);
        expect(committed.taskUpdatedAt).toEqual({});
        expect(committed.settingsUpdatedAt).toBeNull();
        expect(committed.lastSynced).toBe(pushed);

        // Re-committing the same plan on the committed record is a no-op.
        const recommitted = commitAcknowledgedPush(committed, plan1, pushed);
        expect(recommitted).toEqual(committed);
    });

    it("leaves records excluded from a filtered acknowledgement pending with their Edit times and old Last-synced copies", async () => {
        const base = snapshot({
            tasks: { t1: { value: T("t1", { name: "Base" }), updatedAt: T1 } },
            habits: { h1: { value: H("h1", { name: "Base" }), updatedAt: T1 } },
            todos: { td1: { value: TD("td1"), updatedAt: T1 } },
        });
        const record = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                tasks: { t1: T("t1", { name: "Local" }), t2: T("t2", { name: "New" }) },
                logs: [LOG("log-1")],
                settings: { work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" },
            },
            taskUpdatedAt: { t1: T2, t2: T2 },
            settingsUpdatedAt: T2,
            habits: { h1: H("h1", { name: "Local" }) },
            habitUpdatedAt: { h1: T2 },
            todos: {},
            todoTombstones: { td1: { id: "td1", deletedAt: T2 } },
        });
        const plan = buildPushPlan(record, NOW);
        expect(Object.keys(plan.acknowledged.taskUpserts).sort()).toEqual(["t1", "t2"]);

        const accepted = withoutRejected(plan, {
            rejectedOlder: [{ entity: "taskUpserts", id: "t1" }, { entity: "settings", id: "owner-a" }, { entity: "todoTombstones", id: "td1" }],
            failed: [{ entity: "habitUpserts", id: "h1", reason: "check_violation" }, { entity: "logUpserts", id: "log-1", reason: "foreign_key_violation" }],
        });
        // The sent lists are unchanged; only the acknowledgement is filtered.
        expect(accepted.taskUpserts).toEqual(plan.taskUpserts);
        expect(Object.keys(accepted.acknowledged.taskUpserts)).toEqual(["t2"]);
        expect(accepted.acknowledged.settings).toBeNull();
        expect(plan.acknowledged.settings).not.toBeNull();

        const committed = commitAcknowledgedPush(record, accepted, pushedSnapshotFromPlan(record, accepted));
        // Accepted: t2 is uploaded and its Edit time cleared.
        expect(committed.lastSynced!.tasks.t2).toEqual({ value: T("t2", { name: "New" }), updatedAt: C2 });
        // Excluded: old Last-synced copies and Edit times/tombstones survive.
        expect(committed.lastSynced!.tasks.t1).toEqual(base.tasks.t1);
        expect(committed.lastSynced!.habits.h1).toEqual(base.habits.h1);
        expect(committed.lastSynced!.todos.td1).toEqual(base.todos.td1);
        expect(committed.lastSynced!.logs["log-1"]).toBeUndefined();
        expect(committed.lastSynced!.settings).toEqual(base.settings);
        expect(committed.taskUpdatedAt).toEqual({ t1: T2 });
        expect(committed.habitUpdatedAt).toEqual({ h1: T2 });
        expect(committed.todoTombstones).toEqual({ td1: { id: "td1", deletedAt: T2 } });
        expect(committed.settingsUpdatedAt).toBe(T2);

        // They stay Pending items and are the whole next plan.
        const store = new LocalStagingStore(window.localStorage);
        await store.update("owner-a", () => committed);
        expect(store.pendingCount("owner-a")).toBe(5);
        const retry = buildPushPlan(committed, NOW);
        expect(retry.taskUpserts).toEqual([{ value: T("t1", { name: "Local" }), updatedAt: C2 }]);
        expect(retry.habitUpserts).toEqual([{ value: H("h1", { name: "Local" }), updatedAt: C2 }]);
        expect(retry.logUpserts).toEqual([LOG("log-1")]);
        expect(retry.todoTombstones).toEqual([{ id: "td1", deletedAt: T2 }]);
        expect(retry.settings?.updatedAt).toBe(C2);
    });

    it("returns the plan unchanged when the server accepted everything", () => {
        const base = snapshot();
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t2: T("t2") } },
            taskUpdatedAt: { t2: T2 },
        });
        const plan = buildPushPlan(record, NOW);
        expect(withoutRejected(plan, { rejectedOlder: [], failed: [] })).toBe(plan);
    });

    it("acknowledges a task upsert and the settings row through independent copies", () => {
        const base = snapshot();
        const record = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                tasks: { t1: T("t1", { name: "Local" }) },
                settings: { work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" },
            },
            taskUpdatedAt: { t1: T2 },
            settingsUpdatedAt: T2,
        });

        const plan = buildPushPlan(record, NOW);
        expect(plan.acknowledged.taskUpserts.t1).toEqual(plan.taskUpserts[0]);
        expect(plan.acknowledged.taskUpserts.t1).not.toBe(plan.taskUpserts[0]);
        expect(plan.acknowledged.settings).toEqual(plan.settings);
        expect(plan.acknowledged.settings).not.toBe(plan.settings);
    });

    it("leaves an edit made after the plan was built pending against the new baseline", () => {
        const base = snapshot({
            tasks: { t1: { value: T("t1", { name: "Base" }), updatedAt: T1 } },
        });
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const plan = buildPushPlan(record, NOW);

        // Simulate a concurrent edit that lands after the plan was built.
        const edited: StagedOwnerRecord = {
            ...record,
            revision: record.revision + 1,
            state: { ...record.state, tasks: { t1: T("t1", { name: "EditedAfterPlan" }) } },
        };
        const pushed = { ...base, tasks: { t1: { value: T("t1", { name: "Local" }), updatedAt: T2 } } };
        const committed = commitAcknowledgedPush(edited, plan, pushed);

        expect(committed.taskUpdatedAt.t1).toBe(T2);
        expect(committed.state.tasks.t1.name).toBe("EditedAfterPlan");
        expect(committed.lastSynced).toBe(pushed);

        // An unrelated acked entity still clears.
        const clean = commitAcknowledgedPush(record, plan, pushed);
        expect(clean.taskUpdatedAt.t1).toBeUndefined();
    });

    it("does not clear a tombstone that changed after the plan was built", () => {
        const base = snapshot({
            tasks: { t1: { value: T("t1"), updatedAt: T1 } },
        });
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: {} },
            taskTombstones: { t1: { id: "t1", deletedAt: T2 } },
        });
        const plan = buildPushPlan(record, NOW);

        const changed: StagedOwnerRecord = {
            ...record,
            taskTombstones: { t1: { id: "t1", deletedAt: T3 } },
        };
        const pushed = { ...base, tasks: {} };
        const committed = commitAcknowledgedPush(changed, plan, pushed);
        expect(committed.taskTombstones.t1).toEqual({ id: "t1", deletedAt: T3 });
    });

    it("leaves a habit edit made after the plan was built pending against the new baseline", () => {
        const base = snapshot({
            habits: { h1: { value: H("h1", { name: "Base" }), updatedAt: T1 } },
        });
        const record = recordFromBaseline(base, {
            habits: { h1: H("h1", { name: "Local" }) },
            habitUpdatedAt: { h1: T2 },
        });
        const plan = buildPushPlan(record, NOW);
        expect(plan.habitUpserts).toEqual([{ value: H("h1", { name: "Local" }), updatedAt: C2 }]);

        // A concurrent edit that lands after the plan was built must not be
        // cleared even though the old value was acknowledged.
        const edited: StagedOwnerRecord = {
            ...record,
            revision: record.revision + 1,
            habits: { h1: H("h1", { name: "EditedAfterPlan" }) },
        };
        const pushed = { ...base, habits: { h1: { value: H("h1", { name: "Local" }), updatedAt: T2 } } };
        const committed = commitAcknowledgedPush(edited, plan, pushed);
        expect(committed.habitUpdatedAt.h1).toBe(T2);
        expect(committed.habits.h1.name).toBe("EditedAfterPlan");
        expect(committed.lastSynced?.habits.h1).toEqual({ value: H("h1", { name: "Local" }), updatedAt: T2 });

        // The exact acknowledged value/stamp clears on the unedited record.
        const clean = commitAcknowledgedPush(record, plan, pushed);
        expect(clean.habitUpdatedAt.h1).toBeUndefined();
    });

    it("does not clear a habit tombstone that changed after the plan was built", () => {
        const base = snapshot({
            habits: { h1: { value: H("h1"), updatedAt: T1 } },
        });
        const record = recordFromBaseline(base, {
            habits: {},
            habitTombstones: { h1: { id: "h1", deletedAt: T2 } },
        });
        const plan = buildPushPlan(record, NOW);

        const changed: StagedOwnerRecord = {
            ...record,
            habitTombstones: { h1: { id: "h1", deletedAt: T3 } },
        };
        const pushed = { ...base, habits: {} };
        const committed = commitAcknowledgedPush(changed, plan, pushed);
        expect(committed.habitTombstones.h1).toEqual({ id: "h1", deletedAt: T3 });
    });

    it("builds a plan with a completed-generation timer flag only when the guard is set", () => {
        const base = snapshot({
            timerState: { value: timerSlice(null), updatedAt: T1, completed: false },
        });
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, active_task: "t1", timer: makeTimer() },
            timerUpdatedAt: T2,
            timerCompleted: false,
        });
        expect(buildPushPlan(record, NOW).timerState?.newGeneration).toBe(true);

        const completed = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, current_cycle_pomodoros: 1 },
            timerUpdatedAt: T2,
            timerCompleted: true,
        });
        expect(buildPushPlan(completed, NOW).timerState?.newGeneration).toBe(false);
    });
});

describe("missing or unreadable Edit-time recovery", () => {
    const recoveryBase = snapshot({
        tasks: { t1: { value: T("t1", { name: "Base" }), updatedAt: T1 } },
        habits: { h1: HROW(H("h1", { name: "Base" }), T1) },
        todos: { td1: { value: TD("td1", { title: "Base" }), updatedAt: T1 } },
        petActivityRecords: { "pet-a": { value: PA("pet-a", T1), updatedAt: T1 } },
        pmMeta: { initializedAt: T1 }, pmMetaUpdatedAt: T1,
    });

    function fromRecoveryBase(overrides: Partial<StagedOwnerRecord> = {}): StagedOwnerRecord {
        return recordFromBaseline(recoveryBase, overrides);
    }

    it("recovers a changed unstamped task with the sync's Edit time", () => {
        const record = fromRecoveryBase({
            state: { ...recordFromBaseline(recoveryBase).state, tasks: { t1: T("t1", { name: "Local" }) } },
        });
        expect(buildPushPlan(record, NOW).taskUpserts).toEqual([
            { value: T("t1", { name: "Local" }), updatedAt: nowTimestamp(NOW) },
        ]);
    });

    it("recovers a changed unstamped habit with the sync's Edit time", () => {
        const record = fromRecoveryBase({ habits: { h1: H("h1", { name: "Local" }) } });
        expect(buildPushPlan(record, NOW).habitUpserts).toEqual([
            { value: H("h1", { name: "Local" }), updatedAt: nowTimestamp(NOW) },
        ]);
    });

    it("recovers a changed unstamped to-do with the sync's Edit time", () => {
        const record = fromRecoveryBase({ todos: { td1: TD("td1", { title: "Local" }) } });
        expect(buildPushPlan(record, NOW).todoUpserts).toEqual([
            { value: TD("td1", { title: "Local" }), updatedAt: nowTimestamp(NOW) },
        ]);
    });

    it("recovers a changed unstamped versioned collection row with the sync's Edit time", () => {
        const local = PA("pet-a", T2);
        const record = fromRecoveryBase({ petActivityRecords: { "pet-a": local } });
        expect(buildPushPlan(record, NOW).petActivityUpserts).toEqual([
            { value: local, updatedAt: nowTimestamp(NOW) },
        ]);
    });

    it("recovers a changed unstamped pet profile with the sync's Edit time", () => {
        const withProfile = snapshot({ petProfile: { value: PP("Base"), updatedAt: T1 } });
        const record = recordFromBaseline(withProfile, { petProfile: PP("Mochi") });
        expect(buildPushPlan(record, NOW).petProfile).toEqual({
            value: PP("Mochi"),
            updatedAt: nowTimestamp(NOW),
        });
    });

    it("recovers changed unstamped settings with the sync's Edit time", () => {
        const localSettings = { ...defaultAppState().settings, work_minutes: 50 };
        const record = fromRecoveryBase({
            state: { ...recordFromBaseline(recoveryBase).state, settings: localSettings },
            settingsUpdatedAt: null,
        });
        expect(buildPushPlan(record, NOW).settings).toEqual({
            value: localSettings,
            updatedAt: nowTimestamp(NOW),
        });
    });

    it("recovers an unstamped timer state with the sync's Edit time", () => {
        const record = fromRecoveryBase({
            state: {
                ...recordFromBaseline(recoveryBase).state,
                active_task: "t1",
                current_cycle_pomodoros: 1,
            },
            timerUpdatedAt: null,
        });
        expect(buildPushPlan(record, NOW).timerState).toEqual({
            value: { active_task: "t1", current_cycle_pomodoros: 1, timer: null },
            updatedAt: nowTimestamp(NOW),
            newGeneration: true,
        });
    });

    it("recovers unstamped PM state with the sync's Edit time", () => {
        const localPm = { projects: {}, tasks: {}, meta: { initializedAt: T2 } };
        const record = fromRecoveryBase({ pmMeta: localPm.meta, pmMetaUpdatedAt: null });
        expect(buildPushPlan(record, NOW).pmMeta).toEqual({
            value: localPm.meta,
            updatedAt: nowTimestamp(NOW),
        });
    });

    it("uses one microsecond past the Last-synced copy when the clock is behind it", () => {
        const behind = new Date("2025-12-31T00:00:00.000Z");
        const record = fromRecoveryBase({ habits: { h1: H("h1", { name: "Local" }) } });
        expect(buildPushPlan(record, behind).habitUpserts).toEqual([
            { value: H("h1", { name: "Local" }), updatedAt: "2026-01-01T00:00:00.000001Z" },
        ]);
    });

    it("recovers an unstamped habit on the full-wipe branch", () => {
        const record = fromRecoveryBase({
            fullWipe: { createdAt: T2 },
            state: defaultAppState(),
            taskUpdatedAt: {},
            settingsUpdatedAt: null,
            timerUpdatedAt: null,
            taskTombstones: {},
            logTombstones: {},
            habits: { h1: H("h1", { name: "Renamed" }) },
        });
        const plan = buildPushPlan(record, NOW);
        expect(plan.fullWipe).toBe(true);
        expect(plan.habitUpserts).toEqual([
            { value: H("h1", { name: "Renamed" }), updatedAt: nowTimestamp(NOW) },
        ]);
    });

    it("falls back to the wipe's time for an unreadable local PM stamp on the full-wipe branch", () => {
        const localPm = { projects: {}, tasks: {}, meta: { initializedAt: T2 } };
        const record = fromRecoveryBase({
            fullWipe: { createdAt: T2 },
            state: defaultAppState(),
            taskUpdatedAt: {},
            settingsUpdatedAt: null,
            timerUpdatedAt: null,
            taskTombstones: {},
            logTombstones: {},
            pmMeta: localPm.meta,
            pmMetaUpdatedAt: "not-a-date",
        });
        const plan = buildPushPlan(record, NOW);
        expect(plan.fullWipe).toBe(true);
        expect(plan.pmMeta).toEqual({ value: localPm.meta, updatedAt: T2 });
        expect(plan.acknowledged.pmMeta).toEqual({ value: localPm.meta, updatedAt: T2 });
    });

    it("stamps locally created task, habit, to-do and collection rows with the merge's now", () => {
        const empty = snapshot();
        const record = recordFromBaseline(empty, {
            state: { ...recordFromBaseline(empty).state, tasks: { t9: T("t9", { name: "New task" }) } },
            habits: { h9: H("h9", { name: "New habit" }) },
            todos: { td9: TD("td9", { title: "New todo" }) },
            petActivityRecords: { "pet-9": PA("pet-9", T2) },
        });

        const merged = mergePulledSnapshot(record, empty, NOW);
        expect(merged.record.state.tasks.t9.name).toBe("New task");
        expect(merged.record.habits.h9.name).toBe("New habit");
        expect(merged.record.todos.td9.title).toBe("New todo");
        expect(merged.record.petActivityRecords["pet-9"]).toEqual(PA("pet-9", T2));
        expect(merged.record.taskUpdatedAt.t9).toBe(nowTimestamp(NOW));
        expect(merged.record.habitUpdatedAt.h9).toBe(nowTimestamp(NOW));
        expect(merged.record.todoUpdatedAt.td9).toBe(nowTimestamp(NOW));
        expect(merged.record.petActivityUpdatedAt["pet-9"]).toBe(nowTimestamp(NOW));
        expect(pendingRecordKeys(merged.record).size).toBe(4);
    });

    it("treats an unreadable stored task stamp as missing when building the push plan", () => {
        const record = fromRecoveryBase({
            state: { ...recordFromBaseline(recoveryBase).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: "not-a-date" },
        });
        expect(buildPushPlan(record, NOW).taskUpserts).toEqual([
            { value: T("t1", { name: "Local" }), updatedAt: nowTimestamp(NOW) },
        ]);
    });

    it("bumps a merged task past the remote Edit time when the merged value differs", () => {
        const record = fromRecoveryBase({
            state: { ...recordFromBaseline(recoveryBase).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Base", target_pomodoros: 4 }), updatedAt: T3 } },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.record.state.tasks.t1).toEqual(T("t1", { name: "Local", target_pomodoros: 4 }));
        expect(merged.record.taskUpdatedAt.t1).toBe(T3_LATER);
        expect(buildPushPlan(merged.record, NOW).taskUpserts[0].updatedAt).toBe(T3_LATER);
    });

    it("leaves a recovered record unpending after its push is acknowledged", async () => {
        const record = fromRecoveryBase({
            state: { ...recordFromBaseline(recoveryBase).state, tasks: { t1: T("t1", { name: "Local" }) } },
        });
        const plan = buildPushPlan(record, NOW);
        expect(plan.taskUpserts).toEqual([
            { value: T("t1", { name: "Local" }), updatedAt: nowTimestamp(NOW) },
        ]);

        const committed = commitAcknowledgedPush(record, plan, pushedSnapshotFromPlan(record, plan));
        expect(committed.taskUpdatedAt.t1).toBeUndefined();
        expect(committed.lastSynced?.tasks.t1).toEqual({
            value: T("t1", { name: "Local" }),
            updatedAt: nowTimestamp(NOW),
        });
        const second = buildPushPlan(committed, NOW);
        expect(second.taskUpserts).toEqual([]);
        expect(isPlanNonEmpty(second)).toBe(false);

        const store = new LocalStagingStore(window.localStorage);
        await store.update("owner-a", () => committed);
        expect(store.pendingCount("owner-a")).toBe(0);
    });

    it("leaves a recovered habit unpending without rewriting its stored value", () => {
        const record = fromRecoveryBase({ habits: { h1: H("h1", { name: "Local" }) } });
        const plan = buildPushPlan(record, NOW);
        expect(plan.habitUpserts).toEqual([
            { value: H("h1", { name: "Local" }), updatedAt: nowTimestamp(NOW) },
        ]);
        // The recovered Edit time rides only the row builder's stamp; the
        // stored value keeps the habit's own updatedAt so the acknowledgement
        // value-equality check still matches.
        expect(record.habits.h1.updatedAt).toBe(T1);

        const committed = commitAcknowledgedPush(record, plan, pushedSnapshotFromPlan(record, plan));
        expect(committed.habits.h1).toEqual(H("h1", { name: "Local" }));
        const second = buildPushPlan(committed, NOW);
        expect(second.habitUpserts).toEqual([]);
        expect(isPlanNonEmpty(second)).toBe(false);
    });

    it("clears an unreadable stored task stamp once its push is acknowledged", () => {
        const record = fromRecoveryBase({
            state: { ...recordFromBaseline(recoveryBase).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: "not-a-date" },
        });
        const plan = buildPushPlan(record, NOW);
        expect(plan.taskUpserts).toEqual([
            { value: T("t1", { name: "Local" }), updatedAt: nowTimestamp(NOW) },
        ]);

        const committed = commitAcknowledgedPush(record, plan, pushedSnapshotFromPlan(record, plan));
        expect(committed.taskUpdatedAt.t1).toBeUndefined();
        expect(committed.lastSynced?.tasks.t1?.updatedAt).toBe(nowTimestamp(NOW));
        expect(isPlanNonEmpty(buildPushPlan(committed, NOW))).toBe(false);
    });

    it("clears an unreadable stored collection stamp once its push is acknowledged", () => {
        const withGoal = snapshot({ goals: { g1: { value: G("g1", "Base"), updatedAt: T1 } } });
        const local = G("g1", "Local", T2);
        const record = recordFromBaseline(withGoal, {
            goals: { g1: local },
            goalUpdatedAt: { g1: "not-a-date" },
        });
        const plan = buildPushPlan(record, NOW);
        expect(plan.goalUpserts).toEqual([{ value: local, updatedAt: nowTimestamp(NOW) }]);

        const committed = commitAcknowledgedPush(record, plan, pushedSnapshotFromPlan(record, plan));
        expect(committed.goalUpdatedAt.g1).toBeUndefined();
        expect(committed.lastSynced?.goals.g1?.updatedAt).toBe(nowTimestamp(NOW));
        expect(isPlanNonEmpty(buildPushPlan(committed, NOW))).toBe(false);
    });
});

describe("unstamped versioned collection edits", () => {
    const base = snapshot({ goals: { g1: { value: G("g1", "Base"), updatedAt: T1 } } });

    it("keeps and pushes a local unstamped edit when the remote row is unchanged", () => {
        const local = G("g1", "Local", T2);
        const record = recordFromBaseline(base, { goals: { g1: local } });

        const merged = mergePulledSnapshot(record, base, NOW);

        expect(merged.record.goals.g1).toEqual(local);
        expect(merged.record.goalUpdatedAt.g1).toBe(nowTimestamp(NOW));
        expect(buildPushPlan(merged.record, NOW).goalUpserts).toEqual([
            { value: local, updatedAt: nowTimestamp(NOW) },
        ]);
    });

    it("keeps the local unstamped edit when the remote also changed with an older stamp", () => {
        const local = G("g1", "Local", T2);
        const remote = snapshot({ goals: { g1: { value: G("g1", "Remote", T2), updatedAt: T2 } } });
        const record = recordFromBaseline(base, { goals: { g1: local } });

        const merged = mergePulledSnapshot(record, remote, NOW);

        expect(merged.record.goals.g1).toEqual(local);
        expect(merged.record.goalUpdatedAt.g1).toBe(nowTimestamp(NOW));
        expect(buildPushPlan(merged.record, NOW).goalUpserts).toEqual([
            { value: local, updatedAt: nowTimestamp(NOW) },
        ]);
    });

    it("keeps a locally edited unstamped row through a remote delete", () => {
        const local = G("g1", "Local", T2);
        const record = recordFromBaseline(base, { goals: { g1: local } });

        const merged = mergePulledSnapshot(record, snapshot(), NOW);

        expect(merged.record.goals.g1).toEqual(local);
        expect(merged.record.goalUpdatedAt.g1).toBe(nowTimestamp(NOW));
        expect(buildPushPlan(merged.record, NOW).goalUpserts).toEqual([
            { value: local, updatedAt: nowTimestamp(NOW) },
        ]);
    });

    it("keeps the server value for an unstamped row this Surface did not change", () => {
        const remote = snapshot({ goals: { g1: { value: G("g1", "Remote", T2), updatedAt: T2 } } });
        const record = recordFromBaseline(base, { goals: { g1: G("g1", "Base") } });

        const merged = mergePulledSnapshot(record, remote, NOW);

        expect(merged.record.goals.g1).toEqual(G("g1", "Remote", T2));
        expect(buildPushPlan(merged.record, NOW).goalUpserts).toEqual([]);
    });
});

describe("unreadable local tombstone stamps", () => {
    it("orders an unreadable task tombstone by the sync time and still pushes the delete", () => {
        const base = snapshot({ tasks: { t1: { value: T("t1"), updatedAt: T1 } } });
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: {} },
            taskTombstones: { t1: { id: "t1", deletedAt: "garbage" } },
        });

        const merged = mergePulledSnapshot(record, base, NOW);

        expect(merged.record.taskTombstones.t1).toEqual({ id: "t1", deletedAt: nowTimestamp(NOW) });
        expect(buildPushPlan(merged.record, NOW).taskTombstones).toEqual([
            { id: "t1", deletedAt: nowTimestamp(NOW) },
        ]);
    });

    it("orders an unreadable goal tombstone by the sync time and still pushes the delete", () => {
        const base = snapshot({ goals: { g1: { value: G("g1", "Base"), updatedAt: T1 } } });
        const record = recordFromBaseline(base, {
            goals: {},
            goalTombstones: { g1: { id: "g1", deletedAt: "garbage" } },
        });

        const merged = mergePulledSnapshot(record, base, NOW);

        expect(merged.record.goalTombstones.g1).toEqual({ id: "g1", deletedAt: nowTimestamp(NOW) });
        expect(buildPushPlan(merged.record, NOW).goalTombstones).toEqual([
            { id: "g1", deletedAt: nowTimestamp(NOW) },
        ]);
    });
});

describe("first-pull bootstrap merge", () => {
    it("initializes an uninitialized record and keeps local edits pending against the pull", () => {
        const local: StagedOwnerRecord = uninitializedRecord({
            state: {
                tasks: { t2: T("t2", { name: "Local" }) },
                logs: [],
                settings: { work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" },
                active_task: null,
                current_cycle_pomodoros: 0,
                timer: null,
            },
            taskUpdatedAt: { t2: T2 },
            settingsUpdatedAt: T2,
        });
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Remote" }), updatedAt: T3 } },
            settings: { value: defaultAppState().settings, updatedAt: T1 },
        });

        const merged = mergePulledSnapshot(local, remote, NOW);
        expect(merged.record.initialized).toBe(true);
        expect(merged.record.lastSynced).toBe(remote);
        expect(merged.record.state.tasks.t1.name).toBe("Remote");
        expect(merged.record.state.tasks.t2.name).toBe("Local");
        expect(merged.record.state.settings.work_minutes).toBe(50);
        expect(pendingRecordKeys(merged.record).size).toBe(2); // local task + local settings

        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.taskUpserts).toEqual([{ value: T("t2", { name: "Local" }), updatedAt: C2 }]);
        expect(plan.settings).toEqual({
            value: { work_minutes: 50, short_break_minutes: 5, long_break_minutes: 20, segment_length: 4, start_of_day: "00:00", end_of_day: "22:00" },
            updatedAt: C2,
        });
        expect(plan.fullWipe).toBe(false);
    });
});

describe("pending count parity", () => {
    it("matches the persisted store count for habit and completion deltas", async () => {
        const base = snapshot({
            habits: { h1: { value: H("h1", { name: "Base" }), updatedAt: T1 } },
            habitCompletions: { c1: HC("c1", "h1") },
        });
        const record = recordFromBaseline(base, {
            habits: { h1: H("h1", { name: "Changed" }), h2: H("h2", { name: "New" }) },
            habitUpdatedAt: { h1: T2, h2: T2 },
            habitCompletions: { c1: HC("c1", "h1"), c2: HC("c2", "h1", { bucket: "2026-01-02" }) },
        });

        const merged = mergePulledSnapshot(record, base, NOW);
        expect(pendingRecordKeys(merged.record).size).toBe(3);

        // Persisting the exact merged record into a real staging store and
        // re-reading it must report the same entity-based pending count.
        const store = new LocalStagingStore(window.localStorage);
        await store.update("owner-a", () => merged.record);
        expect(store.pendingCount("owner-a")).toBe(pendingRecordKeys(merged.record).size);
    });
});

describe("to-do staged merge", () => {
    it("pushes completion history and converges duplicate occurrence ids to the remote row", () => {
        const todo = TD("td1");
        const base = snapshot({ todos: { td1: { value: todo, updatedAt: T1 } } });
        const local = TC("local-c", "td1");
        const record = recordFromBaseline(base, { todoCompletions: { [local.id]: local } });
        expect(buildPushPlan(record, NOW).todoCompletionUpserts).toEqual([local]);

        const remote = TC("remote-c", "td1");
        const merged = mergePulledSnapshot(record, snapshot({
            todos: base.todos,
            todoCompletions: { [remote.id]: remote },
        }), NOW);
        expect(merged.record.todoCompletions).toEqual({ [remote.id]: remote });
    });

    it("builds and acknowledges LWW to-do upserts", () => {
        const base = snapshot();
        const record = recordFromBaseline(base, {
            todos: { td1: TD("td1", { dueDate: "2026-01-05", updatedAt: T2 }) },
            todoUpdatedAt: { td1: T2 },
        });
        const plan = buildPushPlan(record, NOW);
        expect(plan.todoUpserts).toEqual([{ value: record.todos.td1, updatedAt: C2 }]);
        const pushed = snapshot({ todos: { td1: { value: record.todos.td1, updatedAt: T2 } } });
        const committed = commitAcknowledgedPush(record, plan, pushed);
        expect(committed.todoUpdatedAt).toEqual({});
        expect(buildPushPlan(committed, NOW).todoUpserts).toEqual([]);
    });

    it.each(["Remote notes\nSecond line", ""])("merges a remote description independently of a local title: %j", (description) => {
        const baseTodo = TD("td1", { description: "Original" });
        const base = snapshot({ todos: { td1: { value: baseTodo, updatedAt: T1 } } });
        const record = recordFromBaseline(base, {
            todos: { td1: { ...baseTodo, title: "Local title", updatedAt: T2 } }, todoUpdatedAt: { td1: T2 },
        });
        const remoteTodo = { ...baseTodo, description, updatedAt: T3 };
        const merged = mergePulledSnapshot(record, snapshot({ todos: { td1: { value: remoteTodo, updatedAt: T3 } } }), NOW);
        expect(merged.record.todos.td1).toMatchObject({ title: "Local title", description });
        const plan = buildPushPlan(merged.record, NOW);
        expect(plan.todoUpserts[0].value.description).toBe(description);
        const committed = commitAcknowledgedPush(merged.record, plan, pushedSnapshotFromPlan(merged.record, plan));
        expect(buildPushPlan(committed, NOW).todoUpserts).toEqual([]);
    });

    it("keeps a newer remote to-do over an older local edit", () => {
        const baseTodo = TD("td1", { title: "Base", updatedAt: T1 });
        const base = snapshot({ todos: { td1: { value: baseTodo, updatedAt: T1 } } });
        const record = recordFromBaseline(base, {
            todos: { td1: TD("td1", { title: "Local", updatedAt: T2 }) }, todoUpdatedAt: { td1: T2 },
        });
        const remoteTodo = TD("td1", { title: "Remote", updatedAt: T3 });
        const merged = mergePulledSnapshot(record, snapshot({ todos: { td1: { value: remoteTodo, updatedAt: T3 } } }), NOW);
        expect(merged.record.todos.td1.title).toBe("Remote");
        expect(merged.record.todoUpdatedAt).toEqual({});
    });
});

describe("pet staged merge", () => {
    it("builds, acknowledges, and counts pet-only deltas", async () => {
        const base = snapshot();
        const activity = PA("pet-a", T2);
        const record = recordFromBaseline(base, {
            petActivityRecords: { [activity.id]: activity },
            petActivityUpdatedAt: { [activity.id]: T2 },
            petProfile: PP("Mochi", T2),
            petProfileUpdatedAt: T2,
        });
        const merged = mergePulledSnapshot(record, base, NOW);
        const plan = buildPushPlan(merged.record, NOW);

        expect(pendingRecordKeys(merged.record).size).toBe(2);
        expect(plan.petActivityUpserts).toEqual([{ value: activity, updatedAt: C2 }]);
        expect(plan.petProfile).toEqual({ value: record.petProfile, updatedAt: C2 });
        expect(isPlanNonEmpty(plan)).toBe(true);

        const pushed = pushedSnapshotFromPlan(merged.record, plan);
        expect(pushed.petActivityRecords[activity.id]).toEqual({ value: activity, updatedAt: C2 });
        expect(pushed.petProfile.value?.name).toBe("Mochi");
        const committed = commitAcknowledgedPush(merged.record, plan, pushed);
        expect(committed.petActivityUpdatedAt).toEqual({});
        expect(committed.petProfileUpdatedAt).toBeNull();
        expect(buildPushPlan(committed, NOW).petActivityUpserts).toEqual([]);

        const store = new LocalStagingStore(window.localStorage);
        await store.update("owner-a", () => merged.record);
        expect(store.pendingCount("owner-a")).toBe(pendingRecordKeys(merged.record).size);
    });

    it("applies whole-row LWW and keeps a tombstone until remote deletion is observed", () => {
        const baseValue = PA("pet-a", T1, { activityType: "training", skillIds: ["sit"] });
        const base = snapshot({ petActivityRecords: { "pet-a": { value: baseValue, updatedAt: T1 } } });
        const localValue = PA("pet-a", T2, { activityType: "training", skillIds: ["stay", "unknown"] });
        const local = recordFromBaseline(base, {
            petActivityRecords: { "pet-a": localValue }, petActivityUpdatedAt: { "pet-a": T3 },
        });
        const olderRemote = snapshot({ petActivityRecords: { "pet-a": { value: PA("pet-a", T3), updatedAt: T2 } } });
        const localWins = mergePulledSnapshot(local, olderRemote, NOW);
        expect(localWins.record.petActivityRecords["pet-a"]).toEqual(localValue);
        expect(localWins.record.petActivityRecords["pet-a"].skillIds).toEqual(["stay", "unknown"]);
        expect(buildPushPlan(localWins.record, NOW).petActivityUpserts).toEqual([{ value: localValue, updatedAt: C3 }]);

        const newerRemote = snapshot({ petActivityRecords: { "pet-a": { value: PA("pet-a", T3, { activityType: "training", skillIds: ["down"] }), updatedAt: T3_LATER } } });
        const remoteWins = mergePulledSnapshot(local, newerRemote, NOW);
        expect(remoteWins.record.petActivityRecords["pet-a"].timestamp).toBe(T3);
        expect(remoteWins.record.petActivityRecords["pet-a"].skillIds).toEqual(["down"]);
        expect(remoteWins.record.petActivityUpdatedAt).toEqual({});

        const deleted = recordFromBaseline(base, {
            petActivityRecords: {}, petActivityTombstones: { "pet-a": { id: "pet-a", deletedAt: T2 } },
        });
        const suppressed = mergePulledSnapshot(deleted, base, NOW);
        expect(suppressed.record.petActivityRecords).toEqual({});
        expect(suppressed.record.petActivityTombstones["pet-a"]).toEqual({ id: "pet-a", deletedAt: C2 });
        expect(buildPushPlan(suppressed.record, NOW).petActivityTombstones).toEqual([{ id: "pet-a", deletedAt: C2 }]);
        expect(mergePulledSnapshot(suppressed.record, snapshot(), NOW).record.petActivityTombstones).toEqual({});
    });

    it("preserves baseline pets during a full wipe and tolerates an older-shaped plan", () => {
        const activity = PA("pet-a");
        const base = snapshot({ petActivityRecords: { "pet-a": { value: activity, updatedAt: T1 } } });
        const record = recordFromBaseline(base, {
            petActivityRecords: { "pet-a": activity }, fullWipe: { createdAt: T3 },
        });
        const plan = buildPushPlan(record, NOW);
        expect(plan.petActivityUpserts).toEqual([]);
        expect(pushedSnapshotFromPlan(record, plan).petActivityRecords["pet-a"]).toEqual(base.petActivityRecords["pet-a"]);

        const empty = buildPushPlan(recordFromBaseline(snapshot()), NOW);
        const legacy = {
            ...empty,
            petActivityUpserts: undefined,
            petActivityTombstones: undefined,
            petProfile: undefined,
            petProfileTombstone: undefined,
            petScheduleUpserts: undefined,
            petScheduleTombstones: undefined,
            petNapUpserts: undefined,
            petNapTombstones: undefined,
            petWeightUpserts: undefined,
            petWeightTombstones: undefined,
            petTrainingSkillUpserts: undefined,
            petTrainingSkillTombstones: undefined,
            petFixationUpserts: undefined,
            petFixationTombstones: undefined,
            petNotableEventUpserts: undefined,
            petNotableEventTombstones: undefined,
            acknowledged: {
                ...empty.acknowledged,
                petActivityUpserts: undefined,
                petActivityTombstones: undefined,
                petProfile: undefined,
                petProfileTombstone: undefined,
            },
        };
        expect(isPlanNonEmpty(legacy)).toBe(false);
        expect(() => pushedSnapshotFromPlan(recordFromBaseline(snapshot()), legacy)).not.toThrow();
    });
});

function makeTimer(overrides: Partial<ActiveTimer> = {}): ActiveTimer {
    return {
        task_id: "t1",
        started_at: "2026-01-01T00:00:00.000Z",
        ends_at: "2026-01-10T00:25:00.000Z",
        kind: "Work",
        paused: false,
        paused_remaining_secs: 0,
        planned_secs: 25 * 60,
        accumulated_secs: 0,
        ...overrides,
    };
}


describe("work-window log identity merge", () => {
    it("preserves identities through pull, baseline and pending push upserts", () => {
        const baseline = snapshot();
        const record = recordFromBaseline(baseline);
        const local = LOG("local", { work_window_id: T1 });
        const remoteLog = LOG("remote", { work_window_id: T2 });
        record.state.logs = [local];
        const merged = mergePulledSnapshot(record, snapshot({ logs: { remote: remoteLog } }), NOW);
        expect(merged.record.state.logs).toEqual([local, remoteLog]);
        expect(merged.record.lastSynced?.logs.remote).toEqual(remoteLog);
        expect(pendingRecordKeys(merged.record).size).toBe(1);
        expect(buildPushPlan(merged.record, NOW).logUpserts).toEqual([local]);
    });

    it.each([undefined, null, T1])("uses the immutable remote row for a shared id with local identity %j", (identity) => {
        const original = LOG("shared");
        const record = recordFromBaseline(snapshot({ logs: { shared: original } }));
        record.state.logs = [LOG("shared", { work_window_id: identity })];
        const remoteLog = LOG("shared", { work_window_id: T2 });
        const merged = mergePulledSnapshot(record, snapshot({ logs: { shared: remoteLog } }), NOW);
        expect(merged.record.state.logs).toEqual([remoteLog]);
        expect(merged.record.lastSynced?.logs.shared).toEqual(remoteLog);
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        expect(buildPushPlan(merged.record, NOW).logUpserts).toEqual([]);
    });
});

describe("Project Manager item merge", () => {
    const task = (id: string, title = id) => ({
        id, title, projectId: "p", status: "Next" as const, priority: "Medium" as const,
        tags: [], links: [], checklist: [], relatedTo: [], sortOrder: 0, isArchived: false,
        timeSpentMinutes: 0, createdAt: T1, updatedAt: T1,
    });
    const project = (id: string, name = id) => ({
        id, name, color: "#ffffff", workableDays: [], workableStart: "09:00", workableEnd: "17:00",
        isArchived: false, sortOrder: 0, createdAt: T1, updatedAt: T1,
    });
    const base = snapshot({
        pmProjects: { p: project("p") }, pmProjectUpdatedAt: { p: T1 },
        pmTasks: { a: task("a"), b: task("b") }, pmTaskUpdatedAt: { a: T1, b: T1 },
    });

    it("keeps independent edits, adopts remote-only records and pushes only local winners during a wipe", () => {
        const local = recordFromBaseline(base, {
            pmTasks: { ...base.pmTasks, a: task("a", "Mine"), c: task("c") },
            pmTaskUpdatedAt: { a: T2, b: T1, c: T2 },
            pmProjects: { ...base.pmProjects, q: project("q") }, pmProjectUpdatedAt: { p: T1, q: T2 },
            fullWipe: { createdAt: T3 },
        });
        const remote = snapshot({
            pmTasks: { ...base.pmTasks, b: task("b", "Theirs"), d: task("d") },
            pmTaskUpdatedAt: { a: T1, b: T3, d: T3 },
            pmProjects: { p: project("p", "Updated") }, pmProjectUpdatedAt: { p: T3 },
        });
        const { record } = mergePulledSnapshot(local, remote, NOW);
        expect(record.pmTasks).toEqual({ ...remote.pmTasks, a: local.pmTasks.a, c: local.pmTasks.c });
        expect(record.pmProjects).toEqual({ ...remote.pmProjects, q: local.pmProjects.q });
        expect(pendingRecordKeys(record)).toEqual(new Set(["fullWipe", "pm_project:q", "pm_task:a", "pm_task:c"]));
        expect(buildPushPlan(record, NOW).pmTaskUpserts).toHaveLength(2);
    });

    it("adopts the account on exact ties and respects absence from a previously populated account", () => {
        const local = recordFromBaseline(base, {
            pmTasks: { ...base.pmTasks, a: task("a", "Local") }, pmTaskUpdatedAt: { a: T2, b: T1 },
            pmMeta: { initializedAt: T1 }, pmMetaUpdatedAt: T2,
        });
        const remote = snapshot({ pmTasks: { a: task("a", "Account") }, pmTaskUpdatedAt: { a: C2 },
            pmMeta: { initializedAt: T2 }, pmMetaUpdatedAt: C2 });
        const { record } = mergePulledSnapshot(local, remote, NOW);
        expect(record.pmTasks).toEqual(remote.pmTasks);
        expect(record.pmMeta).toEqual(remote.pmMeta);
        expect(record.pmProjects).toEqual({});
        expect(pendingRecordKeys(record).size).toBe(0);
    });

    it("adopts metadata on a tie even when the account rewrote its previous value", () => {
        const previous = snapshot({ pmMeta: { initializedAt: T1 }, pmMetaUpdatedAt: T1 });
        const local = recordFromBaseline(previous, { pmMeta: { initializedAt: T2 }, pmMetaUpdatedAt: T2 });
        const { record } = mergePulledSnapshot(local, { ...previous, pmMetaUpdatedAt: C2 }, NOW);
        expect(record.pmMeta).toEqual(previous.pmMeta);
        expect(buildPushPlan(record, NOW).pmMeta).toBeNull();
    });

    it.each([T1, T2, T3])("compares an identical retained Task at %s with a stored deletion", stamp => {
        const local = recordFromBaseline(base, { pmTaskUpdatedAt: { a: stamp, b: T1 } });
        const remote = snapshot({ pmTaskTombstones: { a: { id: "a", deletedAt: C2 } },
            pmProjectTombstones: { p: { id: "p", deletedAt: C2 } },
            pmTasks: { b: base.pmTasks.b }, pmTaskUpdatedAt: { b: T1 } });
        const { record } = mergePulledSnapshot(local, remote, NOW);
        expect(record.pmProjects).toEqual({});
        expect(record.pmTasks.b.projectId).toBe("p");
        expect(record.pmTasks.a).toEqual(stamp === T3 ? base.pmTasks.a : undefined);
        expect(buildPushPlan(record, NOW).pmTaskUpserts).toEqual(stamp === T3 ? [{ value: base.pmTasks.a, updatedAt: C3 }] : []);
    });

    it("keeps a local deletion on a tie and adopts a strictly newer edit", () => {
        const local = recordFromBaseline(base, { pmTasks: {}, pmTaskUpdatedAt: {},
            pmTaskTombstones: { a: { id: "a", deletedAt: C2 }, b: { id: "b", deletedAt: C2 } } });
        const { record } = mergePulledSnapshot(local, { ...base, pmTaskUpdatedAt: { a: T2, b: T3 } }, NOW);
        expect(record.pmTasks).toEqual({ b: base.pmTasks.b });
        expect(pendingRecordKeys(record)).toEqual(new Set(["pm_task:a"]));
        const plan = buildPushPlan(record, NOW);
        expect(plan.pmTaskTombstones).toEqual([{ id: "a", deletedAt: C2 }]);
        const committed = commitAcknowledgedPush(record, plan, pushedSnapshotFromPlan(record, plan));
        expect(pendingRecordKeys(committed).size).toBe(0);
    });
});

describe("Task Waiting merge", () => {
    it.each(["local", "remote"] as const)("keeps the %s winner's waiting value intact", (winner) => {
        const pm = (type: "agent" | "person", since: string) => ({
            projects: {},
            tasks: { waiting: {
                id: "waiting", title: "Waiting task", projectId: null, status: "In Progress" as const,
                priority: "Medium" as const, timeSpentMinutes: 0, tags: [], links: [], checklist: [],
                sortOrder: 0, isArchived: false, createdAt: T1, updatedAt: since, relatedTo: [],
                waiting: { type, since },
            } },
            meta: { initializedAt: T1 },
        });
        const base = snapshot({ pmTasks: pm("agent", T1).tasks, pmTaskUpdatedAt: { waiting: T1 } });
        const localPm = pm("person", T2);
        const remotePm = pm("agent", T3);
        const record = recordFromBaseline(base, { pmTasks: localPm.tasks, pmTaskUpdatedAt: { waiting: winner === "local" ? T3_LATER : T2 } });
        const merged = mergePulledSnapshot(record, snapshot({ pmTasks: remotePm.tasks, pmTaskUpdatedAt: { waiting: T3 } }), NOW);
        const expected = winner === "local" ? localPm : remotePm;
        expect(merged.record.pmTasks).toEqual(expected.tasks);
        expect(merged.record.pmTasks.waiting.waiting).toEqual(expected.tasks.waiting.waiting);
        expect(pendingRecordKeys(merged.record).size).toBe(winner === "local" ? 1 : 0);
        expect(buildPushPlan(merged.record, NOW).pmTaskUpserts[0]?.value ?? null).toEqual(winner === "local" ? localPm.tasks.waiting : null);
    });
});

describe("energy sync domain", () => {
    const energy = (stamp: string, rating = 4) => composeEnergyEntry({ workWindowId: T1,
        prefill: { energy: rating, clarity: null }, explicit: {}, now: stamp });
    it("plans, acknowledges and merges energy without changing other domains", () => {
        const base = snapshot();
        const row = energy(T2);
        const record = recordFromBaseline(base, { energyEntries: { [T1]: row }, energyUpdatedAt: { [T1]: T2 } });
        const plan = buildPushPlan(record, NOW);
        expect(plan.energyUpserts).toEqual([{ value: row, updatedAt: C2 }]);
        expect(isPlanNonEmpty(plan)).toBe(true);
        expect(plan.taskUpserts).toEqual([]); expect(plan.logUpserts).toEqual([]);
        const pushed = pushedSnapshotFromPlan(record, plan);
        const committed = commitAcknowledgedPush(record, plan, pushed);
        expect(committed.energyUpdatedAt).toEqual({});
        expect(committed.energyEntries).toEqual({ [T1]: row });
        const merged = mergePulledSnapshot(committed, pushed, new Date(T3)).record;
        expect(merged.energyEntries).toEqual({ [T1]: row });
        expect({ ...merged, energyEntries: {}, energyUpdatedAt: {}, lastSynced: base })
            .toEqual({ ...recordFromBaseline(base), revision: merged.revision,
                settingsUpdatedAt: null, timerUpdatedAt: null });
    });
    it("adopts untouched remote energy and uses existing versioned LWW conflicts", () => {
        const base = snapshot({ energyEntries: { [T1]: { value: energy(T1), updatedAt: T1 } } });
        const remote = snapshot({ energyEntries: { [T1]: { value: energy(T2, 2), updatedAt: T2 } } });
        const untouched = recordFromBaseline(base, { energyEntries: { [T1]: energy(T1) } });
        expect(mergePulledSnapshot(untouched, remote, new Date(T3)).record.energyEntries[T1].energy).toBe(2);
        const local = { ...untouched, energyEntries: { [T1]: energy(T3, 5) }, energyUpdatedAt: { [T1]: T3 } };
        expect(mergePulledSnapshot(local, remote, new Date(T3)).record.energyEntries[T1].energy).toBe(5);
        const stale = { ...local, energyUpdatedAt: { [T1]: T1 } };
        expect(mergePulledSnapshot(stale, remote, new Date(T3)).record.energyEntries[T1].energy).toBe(2);
    });
    it("keeps a later rating dirty when an older create is acknowledged", () => {
        const record = recordFromBaseline(snapshot(), { energyEntries: { [T1]: energy(T2) }, energyUpdatedAt: { [T1]: T2 } });
        const plan = buildPushPlan(record, NOW);
        const newer = { ...record, energyEntries: { [T1]: energy(T3, 5) }, energyUpdatedAt: { [T1]: T3 } };
        expect(commitAcknowledgedPush(newer, plan, pushedSnapshotFromPlan(record, plan)).energyUpdatedAt).toEqual({ [T1]: T3 });
    });
});

describe("unreadable server Edit times", () => {
    it("skips and reports a pulled row whose stamp cannot be parsed while another task merges normally", () => {
        const base = snapshot({
            tasks: { t1: { value: T("t1", { name: "Base" }), updatedAt: T1 } },
        });
        const record = recordFromBaseline(base);
        const remote = snapshot({
            tasks: {
                // Unreadable server Edit time: skipped, local value and
                // Last-synced copy untouched, and reported in `skipped`.
                t1: { value: T("t1", { name: "Garbage" }), updatedAt: "garbage" },
                // A readable remote row in the same pull merges normally.
                t2: { value: T("t2", { name: "Remote" }), updatedAt: T2 },
            },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);

        expect(merged.skipped).toEqual([
            { entity: "taskUpserts", id: "t1", reason: "unreadable_server_edit_time" },
        ]);
        // The bad row is never copied into the Last-synced copy.
        expect(merged.record.lastSynced!.tasks.t1).toEqual(base.tasks.t1);
        expect(merged.record.state.tasks.t1).toEqual(base.tasks.t1.value);
        // The other task merged from the same pull.
        expect(merged.record.state.tasks.t2).toEqual(T("t2", { name: "Remote" }));
        expect(merged.record.lastSynced!.tasks.t2).toEqual(remote.tasks.t2);
        expect(merged.record.taskUpdatedAt).toEqual({});
    });

    it("reports no skipped rows and keeps the pulled snapshot identity when every stamp reads", () => {
        const record = recordFromBaseline(snapshot());
        const remote = snapshot({ tasks: { t2: { value: T("t2"), updatedAt: T2 } } });
        const merged = mergePulledSnapshot(record, remote, NOW);
        expect(merged.skipped).toEqual([]);
        expect(merged.remoteBaseline).toBe(remote);
    });

    it("keeps and pushes a local edit when the skipped row has no Last-synced copy", () => {
        const local = G("g1", "Local", T2);
        const record = recordFromBaseline(snapshot(), {
            goals: { g1: local },
            goalUpdatedAt: { g1: T2 },
        });
        const remote = snapshot({ goals: { g1: { value: G("g1", "Remote"), updatedAt: "garbage" } } });

        const merged = mergePulledSnapshot(record, remote, NOW);

        expect(merged.skipped).toEqual([
            { entity: "goalUpserts", id: "g1", reason: "unreadable_server_edit_time" },
        ]);
        expect(merged.record.goals.g1).toEqual(local);
        expect(buildPushPlan(merged.record, NOW).goalUpserts).toEqual([{ value: local, updatedAt: C2 }]);
    });

    it("keeps a locally created unstamped row with no Last-synced copy", () => {
        const local = G("g1", "Local", T2);
        const record = recordFromBaseline(snapshot(), { goals: { g1: local } });
        const remote = snapshot({ goals: { g1: { value: G("g1", "Remote"), updatedAt: "garbage" } } });

        const merged = mergePulledSnapshot(record, remote, NOW);

        expect(merged.record.goals.g1).toEqual(local);
        expect(merged.record.goalUpdatedAt.g1).toBe(nowTimestamp(NOW));
        expect(buildPushPlan(merged.record, NOW).goalUpserts).toEqual([
            { value: local, updatedAt: nowTimestamp(NOW) },
        ]);
    });

    it("keeps a local tombstone pending when the skipped row has no Last-synced copy", () => {
        const record = recordFromBaseline(snapshot(), {
            goalTombstones: { g1: { id: "g1", deletedAt: T2 } },
        });
        const remote = snapshot({ goals: { g1: { value: G("g1", "Remote"), updatedAt: "garbage" } } });

        const merged = mergePulledSnapshot(record, remote, NOW);

        expect(merged.skipped).toEqual([
            { entity: "goalUpserts", id: "g1", reason: "unreadable_server_edit_time" },
        ]);
        expect(merged.record.goalTombstones.g1).toEqual({ id: "g1", deletedAt: C2 });
        expect(buildPushPlan(merged.record, NOW).goalTombstones).toEqual([
            { id: "g1", deletedAt: C2 },
        ]);
    });

    it("keeps a local singleton value when its skipped row has no Last-synced copy", () => {
        const base = snapshot();
        const localSettings = { ...defaultAppState().settings, work_minutes: 50 };
        const record = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, settings: localSettings },
            settingsUpdatedAt: null,
        });
        const remote = snapshot({
            settings: { value: { ...defaultAppState().settings }, updatedAt: "garbage" },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);

        expect(merged.skipped).toEqual([
            { entity: "settings", id: "settings", reason: "unreadable_server_edit_time" },
        ]);
        expect(merged.record.state.settings).toEqual(localSettings);
        expect(buildPushPlan(merged.record, NOW).settings).toEqual({
            value: localSettings,
            updatedAt: nowTimestamp(NOW),
        });
    });
});

/**
 * Mimics SupabaseDataAccess's pull boundary: the row wrapper and every value
 * timestamp come back canonical after transport canonicalization, even when the
 * server wrote the moment with a `+00:00` two-digit fraction.
 */
function transportHabit(row: { value: Habit; updatedAt: string }) {
    return {
        value: canonicalizeTimestampFields(row.value, VALUE_TIMESTAMP_FIELDS.habit),
        updatedAt: canonicalTimestamp(row.updatedAt),
    };
}
function transportTodo(row: { value: Todo; updatedAt: string }) {
    return {
        value: canonicalizeTimestampFields(row.value, VALUE_TIMESTAMP_FIELDS.todo),
        updatedAt: canonicalTimestamp(row.updatedAt),
    };
}

describe("canonical microsecond timestamps (AC-1, AC-3)", () => {
    it("does not re-push a habit or to-do this Surface uploaded", () => {
        const serverHabit = "2026-01-02T03:04:05.12+00:00";
        const serverTodo = "2026-01-02T03:04:05.12+00:00";
        const changed = canonicalTimestamp(serverHabit);
        const baseHabit = H("h1", { name: "Base habit", createdAt: T1 });
        const baseTodo = TD("td1", { title: "Base to-do", createdAt: T1 });
        const baseline = snapshot({
            habits: { h1: { value: baseHabit, updatedAt: T1 } },
            todos: { td1: { value: baseTodo, updatedAt: T1 } },
        });
        const localHabit = canonicalizeTimestampFields(
            H("h1", { name: "Edited habit", createdAt: T1, updatedAt: changed }),
            VALUE_TIMESTAMP_FIELDS.habit,
        );
        const localTodo = canonicalizeTimestampFields(
            TD("td1", { title: "Edited to-do", createdAt: T1, updatedAt: changed }),
            VALUE_TIMESTAMP_FIELDS.todo,
        );
        const record = recordFromBaseline(baseline, {
            habits: { h1: localHabit },
            habitUpdatedAt: { h1: changed },
            todos: { td1: localTodo },
            todoUpdatedAt: { td1: changed },
        });

        const plan = buildPushPlan(record, NOW);
        expect(plan.habitUpserts).toEqual([{ value: localHabit, updatedAt: changed }]);
        expect(plan.todoUpserts).toEqual([{ value: localTodo, updatedAt: changed }]);

        const committed = commitAcknowledgedPush(record, plan, pushedSnapshotFromPlan(record, plan));
        expect(committed.habitUpdatedAt.h1).toBeUndefined();
        expect(committed.todoUpdatedAt.td1).toBeUndefined();

        // The next pull returns the same moment in `+00:00` form; the transport
        // canonicalizes it before the merge, so nothing looks changed.
        const pulled = snapshot({
            habits: { h1: transportHabit({ value: { ...localHabit, updatedAt: serverHabit }, updatedAt: serverHabit }) },
            todos: { td1: transportTodo({ value: { ...localTodo, updatedAt: serverTodo }, updatedAt: serverTodo }) },
        });
        const merged = mergePulledSnapshot(committed, pulled, new Date("2026-01-02T03:04:06.000Z"));

        expect(merged.record.habitUpdatedAt.h1).toBeUndefined();
        expect(merged.record.todoUpdatedAt.td1).toBeUndefined();
        expect(merged.record.habits.h1.updatedAt).toBe(changed);
        expect(merged.record.todos.td1.updatedAt).toBe(changed);
        const retry = buildPushPlan(merged.record, NOW);
        expect(retry.habitUpserts).toEqual([]);
        expect(retry.todoUpserts).toEqual([]);
    });

    it("orders two stamps one microsecond apart in the same millisecond", () => {
        const baseStamp = "2026-01-02T00:00:00.000000Z";
        const localStamp = "2026-01-02T00:00:00.000001Z";
        const base = snapshot({
            habits: { h1: { value: H("h1", { name: "Base" }), updatedAt: baseStamp } },
        });
        const record = recordFromBaseline(base, {
            habits: { h1: H("h1", { name: "Local" }) },
            habitUpdatedAt: { h1: localStamp },
        });
        const remote = snapshot({
            habits: { h1: { value: H("h1", { name: "Remote", updatedAt: baseStamp }), updatedAt: baseStamp } },
        });

        const merged = mergePulledSnapshot(record, remote, NOW);

        // Both stamps share a millisecond; only the microsecond separates them.
        expect(merged.record.habits.h1.name).toBe("Local");
        expect(merged.record.habitUpdatedAt.h1).toBe(localStamp);
        expect(pendingRecordKeys(merged.record).size).toBe(1);
    });

    it("compares value timestamp fields by moment for tasks, habits and to-dos", () => {
        const legacy = "2026-01-01T00:00:00.123Z";
        const canonical = canonicalTimestamp(legacy);
        const baseline = snapshot({
            tasks: { t1: { value: T("t1", { created_at: canonical }), updatedAt: T1 } },
            habits: { h1: { value: H("h1", { createdAt: canonical }), updatedAt: T1 } },
            todos: { td1: { value: TD("td1", { createdAt: canonical }), updatedAt: T1 } },
        });
        const initial = recordFromBaseline(baseline);
        const record = recordFromBaseline(baseline, {
            state: { ...initial.state, tasks: { t1: T("t1", { created_at: legacy }) } },
            taskUpdatedAt: { t1: T2 },
            habits: { h1: H("h1", { createdAt: legacy }) },
            habitUpdatedAt: { h1: T2 },
            todos: { td1: TD("td1", { createdAt: legacy }) },
            todoUpdatedAt: { td1: T2 },
        });

        const plan = buildPushPlan(record, NOW);
        expect(plan.taskUpserts).toEqual([]);
        expect(plan.habitUpserts).toEqual([]);
        expect(plan.todoUpserts).toEqual([]);
        // The stored Edit times are not re-stamped by the comparison.
        expect(record.taskUpdatedAt.t1).toBe(T2);
        expect(record.habitUpdatedAt.h1).toBe(T2);
        expect(record.todoUpdatedAt.td1).toBe(T2);
    });

    it("does not re-push a habit or to-do when the pulled row is re-stamped later", () => {
        const pushedStamp = "2026-01-02T03:04:05.120000Z";
        const serverStamp = "2026-01-02T03:04:09.000000Z";
        const baseHabit = H("h1", { name: "Base habit", createdAt: T1 });
        const baseTodo = TD("td1", { title: "Base to-do", createdAt: T1 });
        const baseline = snapshot({
            habits: { h1: { value: baseHabit, updatedAt: T1 } },
            todos: { td1: { value: baseTodo, updatedAt: T1 } },
        });
        const localHabit = H("h1", { name: "Edited habit", createdAt: T1, updatedAt: pushedStamp });
        const localTodo = TD("td1", { title: "Edited to-do", createdAt: T1, updatedAt: pushedStamp });
        const record = recordFromBaseline(baseline, {
            habits: { h1: localHabit },
            habitUpdatedAt: { h1: pushedStamp },
            todos: { td1: localTodo },
            todoUpdatedAt: { td1: pushedStamp },
        });

        const plan = buildPushPlan(record, NOW);
        expect(plan.habitUpserts).toEqual([{ value: localHabit, updatedAt: pushedStamp }]);
        expect(plan.todoUpserts).toEqual([{ value: localTodo, updatedAt: pushedStamp }]);
        const committed = commitAcknowledgedPush(record, plan, pushedSnapshotFromPlan(record, plan));
        expect(committed.habitUpdatedAt.h1).toBeUndefined();
        expect(committed.todoUpdatedAt.td1).toBeUndefined();

        // The server re-stamps the stored row later than the Edit time we pushed.
        const pulled = snapshot({
            habits: { h1: { value: { ...localHabit, updatedAt: serverStamp }, updatedAt: serverStamp } },
            todos: { td1: { value: { ...localTodo, updatedAt: serverStamp }, updatedAt: serverStamp } },
        });
        const merged = mergePulledSnapshot(committed, pulled, new Date("2026-01-02T03:04:10.000Z"));

        expect(merged.record.habitUpdatedAt.h1).toBeUndefined();
        expect(merged.record.todoUpdatedAt.td1).toBeUndefined();
        expect(merged.record.habits.h1.updatedAt).toBe(serverStamp);
        expect(merged.record.todos.td1.updatedAt).toBe(serverStamp);
        expect(pendingRecordKeys(merged.record).size).toBe(0);
        const retry = buildPushPlan(merged.record, NOW);
        expect(retry.habitUpserts).toEqual([]);
        expect(retry.todoUpserts).toEqual([]);

        // A second pull of the same server state also converges.
        const again = mergePulledSnapshot(merged.record, pulled, new Date("2026-01-02T03:04:11.000Z"));
        expect(pendingRecordKeys(again.record).size).toBe(0);
        expect(buildPushPlan(again.record, NOW).habitUpserts).toEqual([]);
        expect(buildPushPlan(again.record, NOW).todoUpserts).toEqual([]);
    });
});

/**
 * Derives the record keys a plan would send, one per list entry. A full wipe
 * owns its default settings/timer payloads, so those are part of its key.
 */
function planKeys(plan: PushPlan): Set<string> {
    const keys = new Set<string>();
    if (plan.fullWipe) keys.add("fullWipe");
    for (const row of plan.taskUpserts) keys.add(`task:${row.value.id}`);
    for (const row of plan.taskTombstones) keys.add(`taskTombstone:${row.id}`);
    for (const row of plan.logUpserts) keys.add(`log:${row.id}`);
    for (const row of plan.logTombstones) keys.add(`logTombstone:${row.id}`);
    for (const row of plan.habitUpserts) keys.add(`habit:${row.value.id}`);
    for (const row of plan.habitTombstones) keys.add(`habitTombstone:${row.id}`);
    for (const row of plan.habitCompletionUpserts) keys.add(`habitCompletion:${row.id}`);
    for (const row of plan.habitCompletionTombstones) keys.add(`habitCompletionTombstone:${row.id}`);
    for (const row of plan.todoUpserts) keys.add(`todo:${row.value.id}`);
    for (const row of plan.todoTombstones) keys.add(`todoTombstone:${row.id}`);
    for (const row of plan.todoCompletionUpserts) keys.add(`todoCompletion:${row.id}`);
    for (const row of plan.todoCompletionTombstones) keys.add(`todoCompletionTombstone:${row.id}`);
    for (const row of plan.petActivityUpserts ?? []) keys.add(`petActivity:${row.value.id}`);
    for (const row of plan.petActivityTombstones ?? []) keys.add(`petActivityTombstone:${row.id}`);
    if (plan.petProfile) keys.add("petProfile");
    if (plan.petProfileTombstone) keys.add("petProfileTombstone");
    for (const row of plan.petScheduleUpserts ?? []) keys.add(`petSchedule:${row.value.id}`);
    for (const row of plan.petScheduleTombstones ?? []) keys.add(`petScheduleTombstone:${row.id}`);
    for (const row of plan.petNapUpserts ?? []) keys.add(`petNap:${row.value.id}`);
    for (const row of plan.petNapTombstones ?? []) keys.add(`petNapTombstone:${row.id}`);
    for (const row of plan.energyUpserts ?? []) keys.add(`energy:${row.value.work_window_id}`);
    for (const row of plan.petWeightUpserts ?? []) keys.add(`petWeight:${row.value.id}`);
    for (const row of plan.petWeightTombstones ?? []) keys.add(`petWeightTombstone:${row.id}`);
    for (const row of plan.petTrainingSkillUpserts ?? []) keys.add(`petTrainingSkill:${row.value.id}`);
    for (const row of plan.petTrainingSkillTombstones ?? []) keys.add(`petTrainingSkillTombstone:${row.id}`);
    for (const row of plan.petFixationUpserts ?? []) keys.add(`petFixation:${row.value.id}`);
    for (const row of plan.petFixationTombstones ?? []) keys.add(`petFixationTombstone:${row.id}`);
    for (const row of plan.petNotableEventUpserts ?? []) keys.add(`petNotableEvent:${row.value.id}`);
    for (const row of plan.petNotableEventTombstones ?? []) keys.add(`petNotableEventTombstone:${row.id}`);
    for (const row of plan.goalTrackerUpserts ?? []) keys.add(`goalTracker:${row.value.id}`);
    for (const row of plan.goalTrackerTombstones ?? []) keys.add(`goalTrackerTombstone:${row.id}`);
    for (const row of plan.goalUpserts ?? []) keys.add(`goal:${row.value.id}`);
    for (const row of plan.goalTombstones ?? []) keys.add(`goalTombstone:${row.id}`);
    for (const row of plan.goalCheckInUpserts ?? []) keys.add(`goalCheckIn:${row.value.id}`);
    for (const row of plan.goalCheckInTombstones ?? []) keys.add(`goalCheckInTombstone:${row.id}`);
    if (plan.settings && !plan.fullWipe) keys.add("settings");
    if (plan.timerState && !plan.fullWipe) keys.add("timer");
    if (plan.pmMeta) keys.add("pmMeta");
    return keys;
}

/** The plan's records and `pendingRecordKeys` must agree one-to-one. */
function expectPlanMatchesKeys(record: StagedOwnerRecord): void {
    const fromPlan = [...planKeys(buildPushPlan(record, NOW))].sort();
    const keys = [...pendingRecordKeys(record)].filter((key) => !key.startsWith("completion:")).sort();
    expect(fromPlan).toEqual(keys);
}

function completionFixture(sequence = 1): PendingTimerCompletion {
    const expectedTimer: ActiveTimer = {
        task_id: "t1", started_at: T1, ends_at: "2026-01-01T00:25:00.000Z", kind: "Work",
    };
    return {
        generationKey: "generation-1",
        sequence,
        expectedTimer,
        expectedTimerState: { active_task: "t1", current_cycle_pomodoros: 0, timer: expectedTimer },
        resultTimerState: { active_task: "t1", current_cycle_pomodoros: 1, timer: null },
        taskBefore: T("t1", { completed_pomodoros: 0 }),
        taskAfter: T("t1", { completed_pomodoros: 1 }),
        log: LOG("log-1"),
        localOnlyGeneration: false,
        completedAt: T2,
    };
}

describe("pendingRecordKeys and the push plan share one rule", () => {
    it("maps plan entries one-to-one onto record keys across existing and new fixtures", () => {
        // Changed task plus a task tombstone.
        const taskBaseline = snapshot({
            tasks: { t1: { value: T("t1"), updatedAt: T1 }, t2: { value: T("t2"), updatedAt: T1 } },
        });
        const changedTask = recordFromBaseline(taskBaseline, {
            state: { ...recordFromBaseline(taskBaseline).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
            taskTombstones: { t2: { id: "t2", deletedAt: T2 } },
        });
        expect([...pendingRecordKeys(changedTask)].sort()).toEqual(["task:t1", "taskTombstone:t2"]);
        expectPlanMatchesKeys(changedTask);

        // A value equal to the Last-synced copy is not pending, whatever its stamp.
        const stampOnlyTask = recordFromBaseline(taskBaseline, { taskUpdatedAt: { t1: T2 } });
        expect(pendingRecordKeys(stampOnlyTask).size).toBe(0);
        expectPlanMatchesKeys(stampOnlyTask);

        // A masked completion counts once: its task, log and timer rows travel
        // through the timer RPC and are not counted again.
        const completion = completionFixture();
        const completionRecord = recordFromBaseline(snapshot(), {
            state: {
                ...recordFromBaseline(snapshot()).state,
                tasks: { t1: T("t1", { completed_pomodoros: 1 }) },
                logs: [LOG("log-1")],
                active_task: "t1",
                current_cycle_pomodoros: 1,
                timer: null,
            },
            taskUpdatedAt: { t1: T2 },
            timerUpdatedAt: T2,
            pendingCompletions: [completion],
        });
        expect([...pendingRecordKeys(completionRecord)]).toEqual([`completion:${completion.generationKey}:${completion.sequence}`]);
        expectPlanMatchesKeys(completionRecord);

        // A full wipe counts once, plus the habit and PM record riding with it.
        const wipeBaseline = snapshot({
            habits: { h1: { value: H("h1"), updatedAt: T1 } },
            pmMeta: { initializedAt: T1 }, pmMetaUpdatedAt: T1,
        });
        const wipe = recordFromBaseline(wipeBaseline, {
            fullWipe: { createdAt: T2 },
            habits: { h1: H("h1", { name: "Staged during wipe" }) },
            habitUpdatedAt: { h1: T2 },
            pmMeta: { initializedAt: T2 },
            pmMetaUpdatedAt: T2,
        });
        expect([...pendingRecordKeys(wipe)].sort()).toEqual(["fullWipe", "habit:h1", "pmMeta"]);
        expectPlanMatchesKeys(wipe);

        // A never-stored board has no Pending items.
        const nullPm = recordFromBaseline(snapshot());
        expect(pendingRecordKeys(nullPm).size).toBe(0);
        expectPlanMatchesKeys(nullPm);

        // A pet profile whose value matches but whose stamp moved is not pending.
        const petBaseline = snapshot({ petProfile: { value: PP("Mochi"), updatedAt: T1 } });
        const stampOnlyProfile = recordFromBaseline(petBaseline, {
            petProfile: PP("Mochi"),
            petProfileUpdatedAt: T2,
        });
        expect(pendingRecordKeys(stampOnlyProfile).size).toBe(0);
        expectPlanMatchesKeys(stampOnlyProfile);

        // A broad mixed fixture keeps every collection's key in step with its plan.
        const mixedBaseline = snapshot({
            tasks: { t1: { value: T("t1"), updatedAt: T1 } },
            habits: { h1: { value: H("h1"), updatedAt: T1 } },
            habitCompletions: { c1: HC("c1", "h1") },
            todos: { td1: { value: TD("td1"), updatedAt: T1 } },
            petActivityRecords: { pa1: { value: PA("pa1"), updatedAt: T1 } },
            petProfile: { value: PP("Mochi"), updatedAt: T1 },
        });
        const mixedBaseRecord = recordFromBaseline(mixedBaseline);
        const mixed = recordFromBaseline(mixedBaseline, {
            state: {
                ...mixedBaseRecord.state,
                settings: { ...mixedBaseRecord.state.settings, work_minutes: 50 },
            },
            settingsUpdatedAt: T2,
            habits: { h1: H("h1", { name: "Local habit", updatedAt: T2 }) },
            habitUpdatedAt: { h1: T2 },
            habitCompletions: { c1: HC("c1", "h1"), c2: HC("c2", "h1", { bucket: "2026-01-02" }) },
            habitCompletionTombstones: { c1: { id: "c1", deletedAt: T2 } },
            todos: {},
            todoTombstones: { td1: { id: "td1", deletedAt: T2 } },
            petActivityRecords: { pa1: PA("pa1", T2) },
            petActivityUpdatedAt: { pa1: T2 },
            petProfile: PP("Mochi II"),
            petProfileUpdatedAt: T2,
            petProfileTombstone: { id: "profile-1", deletedAt: T2 },
        });
        expectPlanMatchesKeys(mixed);
    });

    it("keeps one fixture per entity family in step with its plan entries", () => {
        const baseState = recordFromBaseline(snapshot()).state;
        const timer = makeTimer();
        const energy = composeEnergyEntry({
            workWindowId: "2026-01-02T00:00:00.000000Z",
            prefill: { energy: 4, clarity: 3 },
            explicit: {},
            now: "2026-01-02T00:00:00.000000Z",
        });
        const scheduleItem: PetScheduleItem = {
            id: "ps1", activityType: "potty", label: "Morning", flexibility: "fixed", priority: 0,
            recurrence: { mode: "fixed-time", time: "08:00", startMinutes: 480, endMinutes: 510 },
            isActive: true, createdAt: T1, updatedAt: T1,
        };
        const nap: PetNapRecord = { id: "nap1", start: T1, end: T2, createdAt: T1, updatedAt: T1 };
        const weight: PetWeightEntry = { id: "w1", timestamp: T1, weight: 12.5, createdAt: T1, updatedAt: T1 };
        const skill: PetTrainingSkill = {
            id: "sk1", label: "Sit", notes: "", status: "introduced", resolvedAt: null,
            createdAt: T1, updatedAt: T1,
        };
        const fixation: PetFixation = {
            id: "fx1", label: "Vacuums", notes: "", resolvedAt: null, resolutionNote: "",
            createdAt: T1, updatedAt: T1,
        };
        const notable: PetNotableEvent = {
            id: "ne1", title: "First sit", notes: "", timestamp: T1, createdAt: T1, updatedAt: T1,
        };
        const tracker = buildGoalTrackerFixture({ id: "tracker-1" });
        const goal = buildGoalFixture({ id: "goal-1", trackerId: "tracker-1" });
        const checkIn = buildGoalCheckInFixture({ id: "check-1", goalId: "goal-1" });

        const cases: Array<[string, StagedOwnerRecord]> = [
            ["taskTombstone", recordFromBaseline(snapshot({ tasks: { t1: { value: T("t1"), updatedAt: T1 } } }), {
                state: { ...baseState, tasks: {} },
                taskTombstones: { t1: { id: "t1", deletedAt: T2 } },
            })],
            ["log", recordFromBaseline(snapshot(), {
                state: { ...baseState, logs: [LOG("log-1")] },
            })],
            ["logTombstone", recordFromBaseline(snapshot({ logs: { "log-1": LOG("log-1") } }), {
                state: { ...baseState, logs: [] },
                logTombstones: { "log-1": { id: "log-1", deletedAt: T2 } },
            })],
            ["timer", recordFromBaseline(snapshot(), {
                state: { ...baseState, active_task: "t1", timer },
                timerUpdatedAt: T2,
            })],
            ["habitTombstone", recordFromBaseline(snapshot({ habits: { h1: { value: H("h1"), updatedAt: T1 } } }), {
                habits: {},
                habitTombstones: { h1: { id: "h1", deletedAt: T2 } },
            })],
            ["todo", recordFromBaseline(snapshot(), {
                todos: { td1: TD("td1") },
                todoUpdatedAt: { td1: T2 },
            })],
            ["todoTombstone", recordFromBaseline(snapshot({ todos: { td1: { value: TD("td1"), updatedAt: T1 } } }), {
                todos: {},
                todoTombstones: { td1: { id: "td1", deletedAt: T2 } },
            })],
            ["todoCompletion", recordFromBaseline(snapshot(), {
                todoCompletions: { c1: TC("c1", "td1") },
            })],
            ["todoCompletionTombstone", recordFromBaseline(snapshot({ todoCompletions: { c1: TC("c1", "td1") } }), {
                todoCompletions: {},
                todoCompletionTombstones: { c1: { id: "c1", deletedAt: T2 } },
            })],
            ["energy", recordFromBaseline(snapshot(), {
                energyEntries: { [energy.work_window_id]: energy },
                energyUpdatedAt: { [energy.work_window_id]: T2 },
            })],
            ["petSchedule", recordFromBaseline(snapshot({ petScheduleItems: { ps1: { value: { ...scheduleItem }, updatedAt: T1 } } }), {
                petScheduleItems: { ps1: { ...scheduleItem, label: "Evening" } },
                petScheduleUpdatedAt: { ps1: T2 },
            })],
            ["petScheduleTombstone", recordFromBaseline(snapshot({ petScheduleItems: { ps1: { value: { ...scheduleItem }, updatedAt: T1 } } }), {
                petScheduleItems: {},
                petScheduleTombstones: { ps1: { id: "ps1", deletedAt: T2 } },
            })],
            ["petNap", recordFromBaseline(snapshot({ petNapRecords: { nap1: { value: { ...nap }, updatedAt: T1 } } }), {
                petNapRecords: { nap1: { ...nap, end: null } },
                petNapUpdatedAt: { nap1: T2 },
            })],
            ["petNapTombstone", recordFromBaseline(snapshot({ petNapRecords: { nap1: { value: { ...nap }, updatedAt: T1 } } }), {
                petNapRecords: {},
                petNapTombstones: { nap1: { id: "nap1", deletedAt: T2 } },
            })],
            ["petWeight", recordFromBaseline(snapshot({ petWeightEntries: { w1: { value: { ...weight }, updatedAt: T1 } } }), {
                petWeightEntries: { w1: { ...weight, weight: 13 } },
                petWeightUpdatedAt: { w1: T2 },
            })],
            ["petWeightTombstone", recordFromBaseline(snapshot({ petWeightEntries: { w1: { value: { ...weight }, updatedAt: T1 } } }), {
                petWeightEntries: {},
                petWeightTombstones: { w1: { id: "w1", deletedAt: T2 } },
            })],
            ["petTrainingSkill", recordFromBaseline(snapshot({ petTrainingSkills: { sk1: { value: { ...skill }, updatedAt: T1 } } }), {
                petTrainingSkills: { sk1: { ...skill, status: "progressing" } },
                petTrainingSkillUpdatedAt: { sk1: T2 },
            })],
            ["petTrainingSkillTombstone", recordFromBaseline(snapshot({ petTrainingSkills: { sk1: { value: { ...skill }, updatedAt: T1 } } }), {
                petTrainingSkills: {},
                petTrainingSkillTombstones: { sk1: { id: "sk1", deletedAt: T2 } },
            })],
            ["petFixation", recordFromBaseline(snapshot({ petFixations: { fx1: { value: { ...fixation }, updatedAt: T1 } } }), {
                petFixations: { fx1: { ...fixation, resolvedAt: T2 } },
                petFixationUpdatedAt: { fx1: T2 },
            })],
            ["petFixationTombstone", recordFromBaseline(snapshot({ petFixations: { fx1: { value: { ...fixation }, updatedAt: T1 } } }), {
                petFixations: {},
                petFixationTombstones: { fx1: { id: "fx1", deletedAt: T2 } },
            })],
            ["petNotableEvent", recordFromBaseline(snapshot({ petNotableEvents: { ne1: { value: { ...notable }, updatedAt: T1 } } }), {
                petNotableEvents: { ne1: { ...notable, title: "First hike" } },
                petNotableEventUpdatedAt: { ne1: T2 },
            })],
            ["petNotableEventTombstone", recordFromBaseline(snapshot({ petNotableEvents: { ne1: { value: { ...notable }, updatedAt: T1 } } }), {
                petNotableEvents: {},
                petNotableEventTombstones: { ne1: { id: "ne1", deletedAt: T2 } },
            })],
            ["goalTracker", recordFromBaseline(snapshot({ goalTrackers: { "tracker-1": { value: tracker, updatedAt: T1 } } }), {
                goalTrackers: { "tracker-1": { ...tracker, name: "Renamed" } },
                goalTrackerUpdatedAt: { "tracker-1": T2 },
            })],
            ["goalTrackerTombstone", recordFromBaseline(snapshot({ goalTrackers: { "tracker-1": { value: tracker, updatedAt: T1 } } }), {
                goalTrackers: {},
                goalTrackerTombstones: { "tracker-1": { id: "tracker-1", deletedAt: T2 } },
            })],
            ["goal", recordFromBaseline(snapshot({ goals: { "goal-1": { value: goal, updatedAt: T1 } } }), {
                goals: { "goal-1": { ...goal, title: "Renamed" } },
                goalUpdatedAt: { "goal-1": T2 },
            })],
            ["goalTombstone", recordFromBaseline(snapshot({ goals: { "goal-1": { value: goal, updatedAt: T1 } } }), {
                goals: {},
                goalTombstones: { "goal-1": { id: "goal-1", deletedAt: T2 } },
            })],
            ["goalCheckIn", recordFromBaseline(snapshot({ goalCheckIns: { "check-1": { value: checkIn, updatedAt: T1 } } }), {
                goalCheckIns: { "check-1": { ...checkIn, did: "Shipped" } },
                goalCheckInUpdatedAt: { "check-1": T2 },
            })],
            ["goalCheckInTombstone", recordFromBaseline(snapshot({ goalCheckIns: { "check-1": { value: checkIn, updatedAt: T1 } } }), {
                goalCheckIns: {},
                goalCheckInTombstones: { "check-1": { id: "check-1", deletedAt: T2 } },
            })],
        ];

        for (const [label, record] of cases) {
            // Each fixture must actually be pending, so no case passes vacuously.
            expect({ label, pending: pendingRecordKeys(record).size > 0 }).toEqual({ label, pending: true });
            expectPlanMatchesKeys(record);
        }
    });

    it("counts a record edited during a sync and also sent by that sync once", () => {
        const baseline = snapshot({ tasks: { t1: { value: T("t1", { name: "Base" }), updatedAt: T1 } } });
        const record = recordFromBaseline(baseline, {
            state: { ...recordFromBaseline(baseline).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const plan = buildPushPlan(record, NOW);
        expect(plan.taskUpserts).toHaveLength(1);

        // A later edit lands on the same record while the push is in flight. The
        // key set holds one entry for it, not one per edit or per send.
        const editedDuringSync = {
            ...record,
            state: { ...record.state, tasks: { t1: T("t1", { name: "Later" }) } },
            taskUpdatedAt: { t1: T3 },
        };
        expect([...pendingRecordKeys(editedDuringSync)]).toEqual(["task:t1"]);

        // The acknowledged push does not clear the newer value, so the record is
        // still exactly one Pending item afterwards.
        const committed = commitAcknowledgedPush(editedDuringSync, plan, pushedSnapshotFromPlan(record, plan));
        expect([...pendingRecordKeys(committed)]).toEqual(["task:t1"]);
        expectPlanMatchesKeys(committed);
    });
});

describe("Project Manager Edit time discipline", () => {
    const task = (id: string, title = id) => ({
        id, title, projectId: "p", status: "Next" as const, priority: "Medium" as const,
        tags: [], links: [], checklist: [], relatedTo: [], sortOrder: 0, isArchived: false,
        timeSpentMinutes: 0, createdAt: T1, updatedAt: T1,
    });
    const project = (id: string, name = id) => ({
        id, name, color: "#ffffff", workableDays: [], workableStart: "09:00", workableEnd: "17:00",
        isArchived: false, sortOrder: 0, createdAt: T1, updatedAt: T1,
    });
    const base = snapshot({
        pmProjects: { p: project("p") }, pmProjectUpdatedAt: { p: C2 },
        pmTasks: { a: task("a"), b: task("b") }, pmTaskUpdatedAt: { a: C2, b: C2 },
        pmTaskTombstones: { z: { id: "z", deletedAt: C2 } },
    });

    it("skips unreadable server Projects, Tasks and deletions while a good row in the same pull merges", () => {
        const local = recordFromBaseline(base, {
            pmTasks: { ...base.pmTasks, a: task("a", "Mine") }, pmTaskUpdatedAt: { a: C3, b: C2 },
        });
        const remote = snapshot({
            pmProjects: { p: project("p", "Bad") }, pmProjectUpdatedAt: { p: "garbage" },
            pmProjectTombstones: { q: { id: "q", deletedAt: "nope" } },
            pmTasks: { a: task("a", "Bad"), b: task("b", "Good"), n: task("n", "Bad new") },
            pmTaskUpdatedAt: { a: "garbage", b: C3, n: "garbage" },
            pmTaskTombstones: { z: { id: "z", deletedAt: "nope" } },
        });
        const { record, skipped } = mergePulledSnapshot(local, remote, NOW);
        const reason = "unreadable_server_edit_time";
        expect(skipped).toEqual([
            { entity: "pmProjectUpserts", id: "p", reason },
            { entity: "pmProjectTombstones", id: "q", reason },
            { entity: "pmTaskUpserts", id: "a", reason },
            { entity: "pmTaskUpserts", id: "n", reason },
            { entity: "pmTaskTombstones", id: "z", reason },
        ]);
        // The bad rows never reach the Last-synced copy; their Last-synced rows stay.
        expect(record.lastSynced!.pmProjects).toEqual(base.pmProjects);
        expect(record.lastSynced!.pmProjectUpdatedAt).toEqual({ p: C2 });
        expect(record.lastSynced!.pmProjectTombstones).toEqual({});
        expect(record.lastSynced!.pmTasks).toEqual({ a: base.pmTasks.a, b: task("b", "Good") });
        expect(record.lastSynced!.pmTaskUpdatedAt).toEqual({ a: C2, b: C3 });
        expect(record.lastSynced!.pmTaskTombstones).toEqual(base.pmTaskTombstones);
        // The local edit stays a Pending item and the good row merged.
        expect(record.pmTasks).toEqual({ a: task("a", "Mine"), b: task("b", "Good") });
        expect(record.pmProjects).toEqual(base.pmProjects);
        expect(pendingRecordKeys(record)).toEqual(new Set(["pm_task:a"]));
    });

    it("keeps a pending local deletion when the server row for it has an unreadable Edit time", () => {
        const local = recordFromBaseline(snapshot(), {
            pmTaskTombstones: { n: { id: "n", deletedAt: C3 } },
        });
        const remote = snapshot({ pmTasks: { n: task("n") }, pmTaskUpdatedAt: { n: "garbage" } });
        const { record, skipped } = mergePulledSnapshot(local, remote, NOW);
        expect(skipped).toEqual([{ entity: "pmTaskUpserts", id: "n", reason: "unreadable_server_edit_time" }]);
        expect(record.lastSynced!.pmTaskUpdatedAt).toEqual({ n: C3 });
        expect(record.pmTasks).toEqual({});
        expect(buildPushPlan(record, NOW).pmTaskTombstones).toEqual([{ id: "n", deletedAt: C3 }]);
    });

    it.each([
        ["an unreadable", "garbage", NOW],
        ["a missing", undefined, NOW],
        ["an unreadable", "garbage", new Date(T1)],
    ])("keeps a changed item with %s local Edit time and recovers one (case %#)", (_label, stamp, clock) => {
        const local = recordFromBaseline(base, {
            pmTasks: { ...base.pmTasks, a: task("a", "Mine") },
            pmTaskUpdatedAt: { b: C2, ...(stamp === undefined ? {} : { a: stamp }) },
            pmProjects: {}, pmProjectUpdatedAt: {},
            pmProjectTombstones: { p: { id: "p", deletedAt: "nope" } },
        });
        const remote = { ...base, pmTaskUpdatedAt: { a: C3, b: C2 }, pmProjectUpdatedAt: { p: C3 } };
        const expected = compareTimestamps(nowTimestamp(clock), C3) > 0 ? nowTimestamp(clock) : strictlyAfter(C3);
        const { record } = mergePulledSnapshot(local, remote, clock);
        expect(record.pmTasks.a).toEqual(task("a", "Mine"));
        expect(record.pmTaskUpdatedAt.a).toBe(expected);
        expect(record.pmProjects).toEqual({});
        expect(record.pmProjectTombstones).toEqual({ p: { id: "p", deletedAt: expected } });
        const plan = buildPushPlan(record, clock);
        expect(plan.pmTaskUpserts).toEqual([{ value: task("a", "Mine"), updatedAt: expected }]);
        expect(plan.pmProjectTombstones).toEqual([{ id: "p", deletedAt: expected }]);
    });

    it("keeps a changed item with an unreadable Edit time when the account has no newer copy", () => {
        const local = recordFromBaseline(base, {
            pmTasks: { ...base.pmTasks, a: task("a", "Mine") }, pmTaskUpdatedAt: { a: "garbage", b: C2 },
        });
        const { record } = mergePulledSnapshot(local, base, NOW);
        expect(record.pmTasks.a).toEqual(task("a", "Mine"));
        expect(record.pmTaskUpdatedAt.a).toBe(nowTimestamp(NOW));
        expect(pendingRecordKeys(record)).toEqual(new Set(["pm_task:a"]));
    });

    it("orders a save after a recovered push strictly after the accepted Edit time", () => {
        const record = recordFromBaseline(base, {
            pmTasks: { ...base.pmTasks, a: task("a", "Mine") }, pmTaskUpdatedAt: { a: "garbage", b: C2 },
            pmProjects: {}, pmProjectUpdatedAt: {}, pmProjectTombstones: { p: { id: "p", deletedAt: "nope" } },
        });
        const accepted = nowTimestamp(NOW);
        const plan = buildPushPlan(record, NOW);
        expect(plan.pmTaskUpserts).toEqual([{ value: task("a", "Mine"), updatedAt: accepted }]);
        expect(plan.pmProjectTombstones).toEqual([{ id: "p", deletedAt: accepted }]);
        const committed = commitAcknowledgedPush(record, plan, pushedSnapshotFromPlan(record, plan));
        expect(committed.pmTaskUpdatedAt).toEqual({ a: accepted, b: C2 });
        expect(committed.pmProjectTombstones).toEqual({ p: { id: "p", deletedAt: accepted } });
        expect(pendingRecordKeys(committed).size).toBe(0);

        // The clock is behind the server and the embedded updatedAt is old.
        const doc = pmDocument(committed)!;
        const earlier = new Date(T1);
        const saved = stagePM(committed, {
            ...doc, projects: { p: project("p") }, tasks: { ...doc.tasks, a: task("a", "Again") },
        }, earlier);
        expect(saved.pmTaskUpdatedAt.a).toBe(strictlyAfter(accepted));
        expect(saved.pmProjectUpdatedAt.p).toBe(strictlyAfter(accepted));
        const next = buildPushPlan(saved, earlier);
        expect(next.pmTaskUpserts).toEqual([{ value: task("a", "Again"), updatedAt: strictlyAfter(accepted) }]);
        const pulled = mergePulledSnapshot(saved, committed.lastSynced!, earlier);
        expect(pulled.record.pmTasks.a).toEqual(task("a", "Again"));
        expect(pulled.record.pmProjects.p).toEqual(project("p"));
    });

    it("uses the Last-synced Edit time when a save finds an unreadable working stamp", () => {
        const record = recordFromBaseline(base, { pmTaskUpdatedAt: { a: "garbage", b: C2 },
            pmTaskTombstones: { z: { id: "z", deletedAt: "nope" } } });
        const doc = pmDocument(record)!;
        const saved = stagePM(record, { ...doc, tasks: { ...doc.tasks, a: task("a", "Edited"), z: task("z") } }, new Date(T1));
        expect(saved.pmTaskUpdatedAt.a).toBe(strictlyAfter(C2));
        expect(saved.pmTaskUpdatedAt.z).toBe(strictlyAfter(C2));
    });
});

describe("superseded changes journal (R-6)", () => {
    const pmTask = (id: string, title = id) => ({
        id, title, projectId: "p", status: "Next" as const, priority: "Medium" as const,
        tags: [], links: [], checklist: [], relatedTo: [], sortOrder: 0, isArchived: false,
        timeSpentMinutes: 0, createdAt: T1, updatedAt: T1,
    });
    const settings = { ...defaultAppState().settings };
    const base = snapshot({
        tasks: { t1: { value: T("t1"), updatedAt: T1 } },
        pmTasks: { a: pmTask("a") }, pmTaskUpdatedAt: { a: T1 },
        settings: { value: settings, updatedAt: T1 },
    });
    const SUPERSEDED_AT = nowTimestamp(NOW);

    it("journals a task, a Project Manager Task and a whole-value singleton that lost, against the account value", () => {
        const local = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) }, settings: { ...settings, work_minutes: 50 } },
            taskUpdatedAt: { t1: T2 },
            settingsUpdatedAt: T2,
            pmTasks: { a: pmTask("a", "Local") }, pmTaskUpdatedAt: { a: T2 },
        });
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Account" }), updatedAt: T3 } },
            pmTasks: { a: pmTask("a", "Account") }, pmTaskUpdatedAt: { a: T3 },
            settings: { value: { ...settings, work_minutes: 30 }, updatedAt: T3 },
        });

        const { record } = mergePulledSnapshot(local, remote, NOW);

        expect(record.state.tasks.t1.name).toBe("Account");
        expect(record.supersededChanges).toEqual({
            "task:t1": {
                key: "task:t1", entity: "task", id: "t1",
                localValue: { kind: "value", value: T("t1", { name: "Local" }) },
                accountValue: { kind: "value", value: T("t1", { name: "Account" }) },
                supersededAt: SUPERSEDED_AT,
            },
            "pm_task:a": {
                key: "pm_task:a", entity: "pm_task", id: "a",
                localValue: { kind: "value", value: pmTask("a", "Local") },
                accountValue: { kind: "value", value: pmTask("a", "Account") },
                supersededAt: SUPERSEDED_AT,
            },
            settings: {
                key: "settings", entity: "settings", id: null,
                localValue: { kind: "value", value: { ...settings, work_minutes: 50 } },
                accountValue: { kind: "value", value: { ...settings, work_minutes: 30 } },
                supersededAt: SUPERSEDED_AT,
            },
        });
        // The journal is never a Pending item and never part of the push.
        expect(pendingRecordKeys(record).size).toBe(0);
        expect(isPlanNonEmpty(buildPushPlan(record, NOW))).toBe(false);
    });

    it("journals nothing when the local values won", () => {
        const local = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) }, settings: { ...settings, work_minutes: 50 } },
            taskUpdatedAt: { t1: T3 },
            settingsUpdatedAt: T3,
            pmTasks: { a: pmTask("a", "Local") }, pmTaskUpdatedAt: { a: T3 },
        });
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Account" }), updatedAt: T2 } },
            pmTasks: { a: pmTask("a", "Account") }, pmTaskUpdatedAt: { a: T2 },
            settings: { value: { ...settings, work_minutes: 30 }, updatedAt: T2 },
        });

        const { record } = mergePulledSnapshot(local, remote, NOW);

        expect(record.state.tasks.t1.name).toBe("Local");
        expect(record.supersededChanges).toEqual({});
        expect(pendingRecordKeys(record)).toEqual(new Set(["task:t1", "settings", "pm_task:a"]));
    });

    it("does not journal a field merge that kept every field this Surface changed", () => {
        const local = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const remote = snapshot({ ...base, tasks: { t1: { value: T("t1", { target_pomodoros: 5 }), updatedAt: T3 } } });

        const { record } = mergePulledSnapshot(local, remote, NOW);

        expect(record.state.tasks.t1).toEqual(T("t1", { name: "Local", target_pomodoros: 5 }));
        expect(record.supersededChanges).toEqual({});
    });

    it("does not journal a timer Task both sides created under the same id with no Last-synced row", () => {
        // Two Surfaces started the same Project Manager Task before syncing, so
        // both created its derived timer Task id; only created_at differs.
        const local = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                tasks: { t1: T("t1"), shared: T("shared", { name: "Shared", created_at: "2026-01-02T09:00:00.000Z" }) },
            },
            taskUpdatedAt: { shared: T2 },
        });
        const remote = snapshot({
            ...base,
            tasks: {
                ...base.tasks,
                shared: { value: T("shared", { name: "Shared", created_at: "2026-01-02T08:00:00.000Z" }), updatedAt: T3 },
            },
        });

        const { record } = mergePulledSnapshot(local, remote, NOW);

        expect(Object.keys(record.state.tasks).sort()).toEqual(["shared", "t1"]);
        expect(record.state.tasks.shared.name).toBe("Shared");
        expect(record.supersededChanges).toEqual({});
    });

    it("still journals a same-id timer Task creation whose other fields lost", () => {
        const local = recordFromBaseline(base, {
            state: {
                ...recordFromBaseline(base).state,
                tasks: { t1: T("t1"), shared: T("shared", { name: "Local", created_at: "2026-01-02T09:00:00.000Z" }) },
            },
            taskUpdatedAt: { shared: T2 },
        });
        const remote = snapshot({
            ...base,
            tasks: {
                ...base.tasks,
                shared: { value: T("shared", { name: "Account", created_at: "2026-01-02T08:00:00.000Z" }), updatedAt: T3 },
            },
        });

        const { record } = mergePulledSnapshot(local, remote, NOW);

        expect(record.state.tasks.shared.name).toBe("Account");
        expect(record.supersededChanges["task:shared"]).toMatchObject({
            localValue: { kind: "value", value: T("shared", { name: "Local", created_at: "2026-01-02T09:00:00.000Z" }) },
        });
    });

    it("journals a local deletion the account revived and a local edit the account deleted", () => {
        const local = recordFromBaseline(base, {
            pmTasks: {}, pmTaskUpdatedAt: {}, pmTaskTombstones: { a: { id: "a", deletedAt: C2 } },
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const remote = snapshot({
            ...base,
            tasks: {},
            pmTasks: { a: pmTask("a", "Revived") }, pmTaskUpdatedAt: { a: T3 },
        });

        const { record } = mergePulledSnapshot(local, remote, NOW);

        expect(record.pmTasks.a.title).toBe("Revived");
        expect(record.supersededChanges["pm_task:a"]).toMatchObject({
            localValue: { kind: "deleted", deletedAt: C2 },
            accountValue: { kind: "value", value: pmTask("a", "Revived") },
        });
        // A remote deletion only wins over an unchanged baseline; this edit is
        // newer, so it is kept and not journaled.
        expect(record.state.tasks.t1.name).toBe("Local");
        expect(record.supersededChanges["task:t1"]).toBeUndefined();
    });

    function journalTaskLoss() {
        const local = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
        });
        const remote = snapshot({ ...base, tasks: { t1: { value: T("t1", { name: "Account" }), updatedAt: T3 } } });
        const { record } = mergePulledSnapshot(local, remote, NOW);
        expect(record.supersededChanges["task:t1"].accountValue).toEqual({ kind: "value", value: remote.tasks.t1.value });
        return record;
    }

    it("shows and applies a newer account value while retaining the original loss", () => {
        const lost = journalTaskLoss();
        const value = T("t1", { name: "Newer" });
        const remote = snapshot({ ...base, tasks: { t1: { value, updatedAt: T3_LATER } } });
        const { record } = mergePulledSnapshot(lost, remote, new Date(NOW.getTime() + 1000));

        expect(record.supersededChanges).toEqual({
            "task:t1": { ...lost.supersededChanges["task:t1"], accountValue: { kind: "value", value } },
        });
        expect(useAccountSupersededChange(record, "task:t1").state.tasks.t1).toEqual(value);
    });

    it("shows and applies a later account deletion and refreshes the same entry on revival", () => {
        const lost = journalTaskLoss();
        const entry = lost.supersededChanges["task:t1"];
        const { record } = mergePulledSnapshot(lost, snapshot({ ...base, tasks: {} }), new Date(NOW.getTime() + 1000));
        expect(record.supersededChanges).toEqual({
            "task:t1": { ...entry, accountValue: { kind: "deleted", deletedAt: null } },
        });
        expect(useAccountSupersededChange(record, "task:t1").state.tasks.t1).toBeUndefined();

        const value = T("t1", { name: "Revived" });
        const remote = snapshot({ ...base, tasks: { t1: { value, updatedAt: T3_LATER } } });
        const revived = mergePulledSnapshot(record, remote, new Date(NOW.getTime() + 2000)).record;
        expect(revived.supersededChanges).toEqual({
            "task:t1": { ...entry, accountValue: { kind: "value", value } },
        });
        expect(useAccountSupersededChange(revived, "task:t1").state.tasks.t1).toEqual(value);
    });

    it("keeps one entry per record, the latest loss winning, and keeps other entries", () => {
        const earlier = {
            key: "habit:h1", entity: "habit", id: "h1",
            localValue: { kind: "value" as const, value: H("h1") },
            accountValue: { kind: "deleted" as const, deletedAt: null },
            supersededAt: C2,
        };
        const older = { ...earlier, key: "task:t1", entity: "task", id: "t1", supersededAt: C2 };
        const local = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
            supersededChanges: { "habit:h1": earlier, "task:t1": older },
        });
        const remote = snapshot({ ...base, tasks: { t1: { value: T("t1", { name: "Account" }), updatedAt: T3 } } });

        const { record } = mergePulledSnapshot(local, remote, NOW);

        expect(Object.keys(record.supersededChanges).sort()).toEqual(["habit:h1", "task:t1"]);
        expect(record.supersededChanges["habit:h1"]).toEqual(earlier);
        expect(record.supersededChanges["task:t1"].supersededAt).toBe(SUPERSEDED_AT);
    });

    it("clears an acknowledged record's entry on commit unless this sync journaled it", () => {
        const entry = (key: string, id: string | null) => ({
            key, entity: key.split(":")[0], id,
            localValue: { kind: "value" as const, value: null },
            accountValue: { kind: "value" as const, value: null },
            supersededAt: C2,
        });
        const local = recordFromBaseline(base, {
            state: { ...recordFromBaseline(base).state, tasks: { t1: T("t1", { name: "Again" }) }, settings: { ...settings, work_minutes: 45 } },
            taskUpdatedAt: { t1: T3 },
            settingsUpdatedAt: T3,
            pmTasks: { a: pmTask("a", "Again") }, pmTaskUpdatedAt: { a: T3 },
            supersededChanges: {
                "task:t1": entry("task:t1", "t1"),
                settings: entry("settings", null),
                "pm_task:a": entry("pm_task:a", "a"),
                "habit:h9": entry("habit:h9", "h9"),
            },
        });
        const plan = buildPushPlan(local, NOW);

        const committed = commitAcknowledgedPush(local, plan, pushedSnapshotFromPlan(local, plan), new Set(["pm_task:a"]));

        expect(Object.keys(committed.supersededChanges).sort()).toEqual(["habit:h9", "pm_task:a"]);
        expect(committed.supersededChanges["pm_task:a"]).toEqual({
            ...local.supersededChanges["pm_task:a"],
            accountValue: { kind: "value", value: committed.lastSynced?.pmTasks.a },
        });
    });
});

describe("superseded per-item resolution (#297)", () => {
    const settings = { ...defaultAppState().settings };
    const pmTask = (id: string, title: string) => ({
        id, title, projectId: "p", status: "Next" as const, priority: "Medium" as const,
        tags: [], links: [], checklist: [], relatedTo: [], sortOrder: 0, isArchived: false,
        timeSpentMinutes: 0, createdAt: T1, updatedAt: T1,
    });
    const account = snapshot({
        tasks: { t1: { value: T("t1", { name: "Account" }), updatedAt: T3 } },
        settings: { value: { ...settings, work_minutes: 30 }, updatedAt: T3 },
        pmTasks: { a: pmTask("a", "Account") },
        pmTaskUpdatedAt: { a: T3 },
    });
    const entry = (key: string, entity: string, id: string | null, localValue: unknown, accountValue: unknown) => ({
        key, entity, id,
        localValue: { kind: "value" as const, value: localValue },
        accountValue: { kind: "value" as const, value: accountValue },
        supersededAt: C2,
    });

    it("a kept task value is pushed with an Edit time after the account and wins the next merge", () => {
        const localValue = T("t1", { name: "Local" });
        const lost = recordFromBaseline(account, {
            state: { ...recordFromBaseline(account).state, tasks: { t1: T("t1", { name: "Account" }) } },
            supersededChanges: {
                "task:t1": entry("task:t1", "task", "t1", localValue, T("t1", { name: "Account" })),
            },
        });

        const kept = keepSupersededChange(lost, "task:t1");

        expect(kept.state.tasks.t1).toEqual(localValue);
        expect(kept.taskUpdatedAt.t1).toBe(T3_LATER);
        expect(kept.supersededChanges).toEqual({});
        expect(buildPushPlan(kept, NOW).taskUpserts)
            .toEqual([{ value: localValue, updatedAt: T3_LATER }]);

        const pulled = mergePulledSnapshot(kept, account, NOW);
        expect(pulled.record.state.tasks.t1).toEqual(localValue);
        expect(pulled.record.supersededChanges).toEqual({});
        expect(buildPushPlan(pulled.record, NOW).taskUpserts)
            .toEqual([{ value: localValue, updatedAt: T3_LATER }]);
    });

    it("a kept Project Manager Task wins the next merge and is pushed", () => {
        const localValue = pmTask("a", "Local");
        const lost = recordFromBaseline(account, {
            pmTasks: { a: pmTask("a", "Account") },
            supersededChanges: {
                "pm_task:a": entry("pm_task:a", "pm_task", "a", localValue, pmTask("a", "Account")),
            },
        });

        const kept = keepSupersededChange(lost, "pm_task:a");

        expect(kept.pmTasks.a).toEqual(localValue);
        expect(kept.pmTaskUpdatedAt.a).toBe(T3_LATER);
        expect(buildPushPlan(kept, NOW).pmTaskUpserts)
            .toEqual([{ value: localValue, updatedAt: T3_LATER }]);

        const pulled = mergePulledSnapshot(kept, account, NOW);
        expect(pulled.record.pmTasks.a).toEqual(localValue);
        expect(buildPushPlan(pulled.record, NOW).pmTaskUpserts)
            .toEqual([{ value: localValue, updatedAt: T3_LATER }]);
    });

    it("a taken task or settings value is not pushed and adds no Staged change", () => {
        const lostTask = recordFromBaseline(account, {
            state: { ...recordFromBaseline(account).state, tasks: { t1: T("t1", { name: "Local" }) } },
            taskUpdatedAt: { t1: T2 },
            supersededChanges: {
                "task:t1": entry("task:t1", "task", "t1", T("t1", { name: "Local" }), T("t1", { name: "Account" })),
            },
        });

        const takenTask = useAccountSupersededChange(lostTask, "task:t1");

        expect(takenTask.state.tasks.t1).toEqual(T("t1", { name: "Account" }));
        expect(takenTask.taskUpdatedAt).toEqual({});
        expect(takenTask.supersededChanges).toEqual({});
        expect(pendingRecordKeys(takenTask)).toEqual(new Set());
        expect(isPlanNonEmpty(buildPushPlan(takenTask, NOW))).toBe(false);

        const lostSettings = recordFromBaseline(account, {
            state: {
                ...recordFromBaseline(account).state,
                settings: { ...settings, work_minutes: 50 },
            },
            settingsUpdatedAt: T2,
            supersededChanges: {
                settings: entry("settings", "settings", null, { ...settings, work_minutes: 50 }, { ...settings, work_minutes: 30 }),
            },
        });
        const takenSettings = useAccountSupersededChange(lostSettings, "settings");

        expect(takenSettings.state.settings.work_minutes).toBe(30);
        expect(takenSettings.settingsUpdatedAt).toBeNull();
        expect(takenSettings.supersededChanges).toEqual({});
        expect(isPlanNonEmpty(buildPushPlan(takenSettings, NOW))).toBe(false);
    });

    it("a kept value over an account deletion uses the journal's supersededAt when lastSynced has no stamp", () => {
        const gone = T("gone", { name: "Gone" });
        const base = snapshot({ tasks: {}, settings: account.settings });
        const lost = recordFromBaseline(base, {
            supersededChanges: {
                "task:gone": {
                    key: "task:gone", entity: "task", id: "gone",
                    localValue: { kind: "value", value: gone },
                    accountValue: { kind: "deleted", deletedAt: null },
                    supersededAt: C2,
                },
            },
        });

        const kept = keepSupersededChange(lost, "task:gone");
        const expected = strictlyAfter(C2);

        expect(kept.state.tasks.gone).toEqual(gone);
        expect(kept.taskUpdatedAt.gone).toBe(expected);
        expect(kept.supersededChanges).toEqual({});
        expect(buildPushPlan(kept, NOW).taskUpserts).toEqual([{ value: gone, updatedAt: expected }]);
    });

    it("a kept deletion after an account revival is pushed with a tombstone after the account's Edit time", () => {
        const lost = recordFromBaseline(account, {
            supersededChanges: {
                "task:t1": {
                    key: "task:t1", entity: "task", id: "t1",
                    localValue: { kind: "deleted", deletedAt: T2 },
                    accountValue: { kind: "value", value: T("t1", { name: "Account" }) },
                    supersededAt: C2,
                },
            },
        });

        const kept = keepSupersededChange(lost, "task:t1");

        expect(kept.state.tasks.t1).toBeUndefined();
        expect(kept.taskTombstones.t1).toEqual({ id: "t1", deletedAt: T3_LATER });
        expect(kept.supersededChanges).toEqual({});
        expect(buildPushPlan(kept, NOW).taskTombstones)
            .toEqual([{ id: "t1", deletedAt: T3_LATER }]);
    });
});
