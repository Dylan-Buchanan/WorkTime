import { emptyPMRecords } from "../staging/types";
import { describe, expect, it } from "vitest";
import type { ActiveTimer, Habit, HabitCompletion, PomodoroLogEntry, Task } from "../../../state/types";
import { defaultAppState } from "../../engine";
import { parseStagedOwnerRecord } from "../staging/types";
import type { PendingTimerCompletion, StagedOwnerRecord, SyncSnapshot, TimerStateSlice } from "../staging/types";
import { buildPushPlan } from "./merge";
import { canonicalTimestamp } from "./timestamps";
import {
    applyCompletionLoser,
    applyCompletionWinner,
    completionMask,
    completionRpcPayload,
    timerGenerationKey,
} from "./timerCompletions";

const T1 = "2026-01-01T00:00:00.000Z";
const NOW = new Date("2026-01-10T00:26:00.000Z");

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
        finished_at: "2026-01-10T00:26:00.000Z",
        was_break: false,
        break_skipped: false,
        ...overrides,
    };
}

function TIMER(overrides: Partial<ActiveTimer> = {}): ActiveTimer {
    return {
        task_id: "t1",
        started_at: "2026-01-10T00:00:00.000Z",
        ends_at: "2026-01-10T00:25:00.000Z",
        kind: "Work",
        paused: false,
        paused_remaining_secs: 0,
        planned_secs: 25 * 60,
        accumulated_secs: 0,
        ...overrides,
    };
}

function timerSlice(timer: ActiveTimer | null, cycle = 0): TimerStateSlice {
    return { active_task: "t1", current_cycle_pomodoros: cycle, timer };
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

function snapshot(overrides: Partial<SyncSnapshot> = {}): SyncSnapshot {
    return {
        tasks: {},
        logs: {},
        habits: {},
        habitCompletions: {},
        todos: {},
        todoCompletions: {},
        settings: { value: { ...defaultAppState().settings }, updatedAt: T1 },
        timerState: {
            value: { active_task: null, current_cycle_pomodoros: 0, timer: null },
            updatedAt: T1,
            completed: false,
        },
        ...emptyPMRecords(),
        petActivityRecords: {}, petProfile: { value: null, updatedAt: null }, petScheduleItems: {},
        goalTrackers: {}, goalTrackerUpdatedAt: {}, goalTrackerTombstones: {}, goals: {}, goalUpdatedAt: {}, goalTombstones: {}, goalCheckIns: {}, goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
        petNapRecords: {}, energyEntries: {}, petWeightEntries: {}, petTrainingSkills: {}, petFixations: {}, petNotableEvents: {},
        ...overrides,
    };
}

function record(overrides: Partial<StagedOwnerRecord> = {}): StagedOwnerRecord {
    const base = snapshot();
    return {
        schemaVersion: 15,
        lastPulledAt: null,
        supersededChanges: {},
        ownerId: "owner-a",
        revision: 1,
        initialized: true,
        state: {
            tasks: {},
            logs: [],
            settings: { ...defaultAppState().settings },
            active_task: null,
            current_cycle_pomodoros: 0,
            timer: null,
        },
        ...emptyPMRecords(),
        petProfileTombstone: null,
        taskUpdatedAt: {},
        settingsUpdatedAt: base.settings.updatedAt,
        timerUpdatedAt: base.timerState.updatedAt,
        timerCompleted: false,
        taskTombstones: {},
        logTombstones: {},
        fullWipe: null,
        pendingCompletions: [],
        unbootstrapped: false,
        lastSynced: base,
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

function entry(overrides: Partial<PendingTimerCompletion> = {}): PendingTimerCompletion {
    const timer = TIMER();
    return {
        generationKey: timerGenerationKey(timer),
        sequence: 1,
        expectedTimer: timer,
        expectedTimerState: timerSlice(timer, 0),
        resultTimerState: timerSlice(null, 1),
        taskBefore: T("t1", { completed_pomodoros: 0 }),
        taskAfter: T("t1", { completed_pomodoros: 1 }),
        log: LOG("log-completion-1"),
        localOnlyGeneration: false,
        completedAt: "2026-01-10T00:26:00.000Z",
        ...overrides,
    };
}

/** A record that has locally applied the completion (state + journal + guard). */
function completedRecord(overrides: Partial<StagedOwnerRecord> = {}): StagedOwnerRecord {
    const e = entry();
    return record({
        state: {
            tasks: { t1: { ...(e.taskAfter as Task) } },
            logs: [{ ...e.log }],
            settings: { ...defaultAppState().settings },
            active_task: "t1",
            current_cycle_pomodoros: 1,
            timer: null,
        },
        taskUpdatedAt: { t1: e.completedAt },
        timerUpdatedAt: e.completedAt,
        timerCompleted: true,
        pendingCompletions: [e],
        ...overrides,
    });
}

/**
 * The server snapshot a winning `complete_timer` leaves behind when the server
 * stores exactly what the journal predicted: the completion's task, log and
 * result timer slice. Tests that do not care about a server difference use this
 * so the winner's baseline matches the prediction it replaced.
 */
function winnerPull(e: PendingTimerCompletion): SyncSnapshot {
    return snapshot({
        tasks: e.taskAfter ? { [e.taskAfter.id]: { value: { ...e.taskAfter }, updatedAt: e.completedAt } } : {},
        logs: { [e.log.id]: { ...e.log } },
        timerState: { value: e.resultTimerState, updatedAt: e.completedAt, completed: true },
    });
}

describe("timerGenerationKey", () => {
    it("is canonical and independent of object key insertion order", () => {
        const base = TIMER();
        const reordered: ActiveTimer = {
            planned_secs: 1500,
            kind: "Work",
            accumulated_secs: 0,
            task_id: "t1",
            paused_remaining_secs: 0,
            started_at: "2026-01-10T00:00:00.000Z",
            ends_at: "2026-01-10T00:25:00.000Z",
            paused: false,
        };
        expect(timerGenerationKey(base)).toBe(timerGenerationKey(reordered));
    });

    it("distinguishes generations that differ in any field and is not random", () => {
        const a = timerGenerationKey(TIMER());
        expect(timerGenerationKey(TIMER({ ends_at: "2026-01-10T00:30:00.000Z" }))).not.toBe(a);
        expect(timerGenerationKey(TIMER({ kind: "ShortBreak" }))).not.toBe(a);
        expect(timerGenerationKey(TIMER({ paused: true }))).not.toBe(a);
        expect(timerGenerationKey(TIMER({ task_id: "t2" }))).not.toBe(a);
        // Repeating the same payload is stable.
        expect(timerGenerationKey(TIMER())).toBe(a);
    });
});

describe("completionRpcPayload", () => {
    it("retains the client log id and the exact expected timer JSON", () => {
        const e = entry({ log: LOG("window-log", { work_window_id: T1 }) });
        const payload = completionRpcPayload(e);
        expect(payload.p_log?.work_window_id).toBe(T1);
        expect(payload.p_log).not.toBe(e.log);
        expect(payload.p_log).toEqual(e.log);
        expect(payload.p_log?.id).toBe(e.log.id);
        expect(payload.p_expected_timer).toEqual(e.expectedTimer);
        expect(payload.p_timer_data).toEqual(e.resultTimerState);
        expect(payload.p_task).toEqual(e.taskAfter);
        payload.p_log!.work_window_id = "changed";
        expect(e.log.work_window_id).toBe(T1);
    });

    it("carries a null task for break completions", () => {
        const e = entry({ taskBefore: null, taskAfter: null });
        expect(completionRpcPayload(e).p_task).toBeNull();
    });
});

describe("applyCompletionWinner", () => {
    it("removes the journal entry and incorporates the completion into the baseline", () => {
        const completed = completedRecord();
        const freshPull = winnerPull(completed.pendingCompletions[0]);
        const resolved = applyCompletionWinner(completed, completed.pendingCompletions[0], freshPull);

        expect(resolved.pendingCompletions).toHaveLength(0);
        // The baseline is what the post-CAS pull holds, not the journal's
        // prediction of it.
        expect(resolved.lastSynced?.timerState).toEqual({
            value: freshPull.timerState.value,
            updatedAt: freshPull.timerState.updatedAt,
            completed: true,
        });
        expect(resolved.lastSynced?.logs["log-completion-1"]).toEqual(freshPull.logs["log-completion-1"]);
        expect(resolved.lastSynced?.tasks.t1).toEqual(freshPull.tasks.t1);
        // The locally applied completion state is preserved.
        expect(resolved.state.logs).toHaveLength(1);
        expect(resolved.state.tasks.t1.completed_pomodoros).toBe(1);
        expect(resolved.timerCompleted).toBe(true);
    });

    it("is idempotent when the entry is already resolved", () => {
        const completed = completedRecord();
        const freshPull = winnerPull(completed.pendingCompletions[0]);
        const once = applyCompletionWinner(completed, completed.pendingCompletions[0], freshPull);
        const twice = applyCompletionWinner(once, completed.pendingCompletions[0], freshPull);
        expect(twice).toEqual(once);
    });

    it("resolves only the matching entry when multiple completions are journaled", () => {
        const e2 = entry({
            sequence: 2,
            generationKey: timerGenerationKey(TIMER({ started_at: "2026-01-10T00:30:00.000Z" })),
            expectedTimer: TIMER({ started_at: "2026-01-10T00:30:00.000Z" }),
            expectedTimerState: timerSlice(TIMER({ started_at: "2026-01-10T00:30:00.000Z" }), 1),
            resultTimerState: timerSlice(null, 2),
            log: LOG("log-completion-2", { finished_at: "2026-01-10T00:55:00.000Z" }),
            taskAfter: T("t1", { completed_pomodoros: 2 }),
        });
        const completed = completedRecord({
            pendingCompletions: [completedRecord().pendingCompletions[0], e2],
            state: {
                tasks: { t1: { ...(e2.taskAfter as Task) } },
                logs: [{ ...e2.log }],
                settings: { ...defaultAppState().settings },
                active_task: "t1",
                current_cycle_pomodoros: 2,
                timer: null,
            },
        });
        const freshPull = winnerPull(completed.pendingCompletions[0]);
        const resolved = applyCompletionWinner(completed, completed.pendingCompletions[0], freshPull);
        expect(resolved.pendingCompletions).toEqual([e2]);
        expect(resolved.lastSynced?.timerState.value).toEqual(completed.pendingCompletions[0].resultTimerState);
        expect(resolved.lastSynced?.logs["log-completion-2"]).toBeUndefined();
    });

    it("preserves a later live local timer and its completion guard", () => {
        const live = TIMER({
            started_at: "2026-01-10T00:26:30.000Z",
            ends_at: "2026-01-10T00:51:30.000Z",
            kind: "ShortBreak",
        });
        const completed = completedRecord({
            state: {
                ...completedRecord().state,
                timer: live,
                current_cycle_pomodoros: 1,
            },
            timerCompleted: false,
        });
        const resolved = applyCompletionWinner(
            completed,
            completed.pendingCompletions[0],
            winnerPull(completed.pendingCompletions[0]),
        );
        expect(resolved.state.timer).toEqual(live);
        expect(resolved.timerCompleted).toBe(false);
        expect(resolved.pendingCompletions).toHaveLength(0);
    });

    it("records the server's rounded credit without a phantom task upsert", () => {
        const e = entry({
            taskBefore: T("t1", { completed_pomodoros: 0.1 }),
            taskAfter: T("t1", { completed_pomodoros: 0.1 + 0.2 }),
        });
        const completed = completedRecord({
            state: {
                ...completedRecord().state,
                tasks: { t1: { ...(e.taskAfter as Task) } },
            },
            pendingCompletions: [e],
        });
        const freshPull = snapshot({
            tasks: { t1: { value: T("t1", { completed_pomodoros: 0.3 }), updatedAt: e.completedAt } },
            logs: { [e.log.id]: { ...e.log } },
            timerState: { value: e.resultTimerState, updatedAt: e.completedAt, completed: true },
        });

        const resolved = applyCompletionWinner(completed, e, freshPull);

        expect(resolved.lastSynced?.tasks.t1?.value.completed_pomodoros).toBe(0.3);
        // The local record keeps its exact credit; the credit-tolerant
        // comparison means it is not a change to push.
        expect(resolved.state.tasks.t1.completed_pomodoros).toBe(0.1 + 0.2);
        expect(() => buildPushPlan(resolved, NOW)).not.toThrow();
        expect(buildPushPlan(resolved, NOW).taskUpserts).toEqual([]);
    });

    it("takes a timer another Surface moved on from the pull instead of the prediction", () => {
        const e = entry();
        const completed = completedRecord();
        const movedOn = TIMER({
            started_at: "2026-01-10T00:26:30.000Z",
            ends_at: "2026-01-10T00:51:30.000Z",
            kind: "ShortBreak",
        });
        const freshPull = snapshot({
            tasks: { t1: { value: { ...(e.taskAfter as Task) }, updatedAt: e.completedAt } },
            logs: { [e.log.id]: { ...e.log } },
            timerState: {
                value: timerSlice(movedOn, 1),
                updatedAt: "2026-01-10T00:27:00.000Z",
                completed: false,
            },
        });

        const resolved = applyCompletionWinner(completed, e, freshPull);

        // The pulled row carries its own guard: another Surface installed this
        // newer generation, so the completion's guard is not forced onto it.
        expect(resolved.lastSynced?.timerState).toEqual({
            value: timerSlice(movedOn, 1),
            updatedAt: "2026-01-10T00:27:00.000Z",
            completed: false,
        });
        expect(() => buildPushPlan(resolved, NOW)).not.toThrow();
    });

    it("leaves an unrelated baseline task row alone when the pull carries a newer one", () => {
        const e = entry();
        const baselineT2 = { value: T("t2", { name: "Baseline t2" }), updatedAt: "2026-01-05T00:00:00.000Z" };
        const completed = completedRecord({
            lastSynced: snapshot({
                tasks: {
                    t1: { value: { ...(e.taskBefore as Task) }, updatedAt: T1 },
                    t2: baselineT2,
                },
            }),
        });
        const freshPull = snapshot({
            tasks: {
                t1: { value: { ...(e.taskAfter as Task) }, updatedAt: e.completedAt },
                t2: { value: T("t2", { name: "Pull t2" }), updatedAt: "2026-01-10T00:20:00.000Z" },
            },
            logs: { [e.log.id]: { ...e.log } },
            timerState: { value: e.resultTimerState, updatedAt: e.completedAt, completed: true },
        });

        const resolved = applyCompletionWinner(completed, e, freshPull);

        // The completed task and the completion's log follow the pull...
        expect(resolved.lastSynced?.tasks.t1).toEqual(freshPull.tasks.t1);
        expect(resolved.lastSynced?.logs[e.log.id]).toEqual(freshPull.logs[e.log.id]);
        // ...while an unrelated baseline row is not rewound to this pull's row.
        expect(resolved.lastSynced?.tasks.t2).toEqual(baselineT2);
    });

    it("drops the baseline task row when the pull does not carry it", () => {
        const e = entry();
        const completed = completedRecord({
            lastSynced: snapshot({ tasks: { t1: { value: T("t1"), updatedAt: T1 } } }),
        });
        const freshPull = snapshot({
            logs: { [e.log.id]: { ...e.log } },
            timerState: { value: e.resultTimerState, updatedAt: e.completedAt, completed: true },
        });

        const resolved = applyCompletionWinner(completed, e, freshPull);

        expect(resolved.lastSynced?.tasks.t1).toBeUndefined();
        expect(resolved.lastSynced?.tasks).toEqual({});
    });
});

describe("applyCompletionLoser", () => {
    it("cleans up a CAS loser: removes the exact log, reverts the task, adopts the remote winner", () => {
        const e = entry();
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Winner" }), updatedAt: "2026-01-10T00:27:00.000Z" } },
            timerState: {
                value: timerSlice(null, 0),
                updatedAt: "2026-01-10T00:27:00.000Z",
                completed: false,
            },
        });
        const completed = completedRecord({ lastSynced: remote });
        const resolved = applyCompletionLoser(completed, e, remote, NOW);

        expect(resolved.pendingCompletions).toHaveLength(0);
        expect(resolved.state.logs.find((log) => log.id === e.log.id)).toBeUndefined();
        expect(resolved.state.tasks.t1).toEqual(T("t1", { name: "Winner" }));
        expect(resolved.state.timer).toBeNull();
        expect(resolved.state.current_cycle_pomodoros).toBe(0);
        expect(resolved.timerCompleted).toBe(false);
        // The adopted remote task matches the baseline, so its stamp clears.
        expect(resolved.taskUpdatedAt.t1).toBeUndefined();
        expect(resolved.timerUpdatedAt).toBeNull();
    });

    it("reverts completion-derived task fields only while they still equal taskAfter", () => {
        const e = entry();
        const remote = snapshot();
        const edited = T("t1", { name: "Edited after completion", completed_pomodoros: 1 });
        const completed = completedRecord({
            state: {
                tasks: { t1: edited },
                logs: [{ ...e.log }],
                settings: { ...defaultAppState().settings },
                active_task: "t1",
                current_cycle_pomodoros: 1,
                timer: null,
            },
            lastSynced: remote,
        });
        const resolved = applyCompletionLoser(completed, e, remote, NOW);

        expect(resolved.state.tasks.t1).toEqual(edited); // the later edit survives
        expect(resolved.state.logs.find((log) => log.id === e.log.id)).toBeUndefined();
        expect(resolved.pendingCompletions).toHaveLength(0);
    });

    it("reverts the task to taskBefore when no remote row exists", () => {
        const e = entry();
        const remote = snapshot();
        const completed = completedRecord({ lastSynced: remote });
        const resolved = applyCompletionLoser(completed, e, remote, NOW);
        expect(resolved.state.tasks.t1).toEqual(e.taskBefore);
    });

    it("merges a remote winner with a post-completion local edit instead of replacing the task", () => {
        const e = entry();
        const remote = snapshot({
            tasks: {
                t1: { value: T("t1", { name: "Winner", completed_pomodoros: 1 }), updatedAt: "2026-01-10T00:27:00.000Z" },
            },
            timerState: {
                value: timerSlice(null, 1),
                updatedAt: "2026-01-10T00:27:00.000Z",
                completed: true,
            },
        });
        const edited = T("t1", { name: "Local rename", completed_pomodoros: 1 });
        const completed = completedRecord({
            state: {
                ...completedRecord().state,
                tasks: { t1: edited },
            },
            // The rename happened after the completion; the record stamps the
            // task with the edit time, which is newer than the remote row.
            taskUpdatedAt: { t1: "2026-01-10T00:28:00.000Z" },
            lastSynced: remote,
        });
        const resolved = applyCompletionLoser(completed, e, remote, NOW);

        // The remote winner's progress is adopted, but the post-completion
        // rename survives instead of being silently replaced.
        expect(resolved.state.tasks.t1).toEqual(edited);
        expect(resolved.state.tasks.t1.completed_pomodoros).toBe(1);
        expect(resolved.pendingCompletions).toHaveLength(0);
        expect(resolved.state.logs.find((log) => log.id === e.log.id)).toBeUndefined();
    });

    it("treats an unreadable local task stamp as missing instead of failing", () => {
        const e = entry();
        const remote = snapshot({
            tasks: {
                t1: { value: T("t1", { name: "Winner", completed_pomodoros: 1 }), updatedAt: "2026-01-10T00:27:00.000Z" },
            },
            timerState: {
                value: timerSlice(null, 1),
                updatedAt: "2026-01-10T00:27:00.000Z",
                completed: true,
            },
        });
        const edited = T("t1", { name: "Local rename", completed_pomodoros: 1 });
        const completed = completedRecord({
            state: {
                ...completedRecord().state,
                tasks: { t1: edited },
            },
            taskUpdatedAt: { t1: "not-a-date" },
            lastSynced: remote,
        });

        expect(() => applyCompletionLoser(completed, e, remote, NOW)).not.toThrow();
        const resolved = applyCompletionLoser(completed, e, remote, NOW);
        // A missing stamp cannot win a tie, so the readable remote row wins.
        expect(resolved.state.tasks.t1).toEqual(remote.tasks.t1.value);
        expect(resolved.pendingCompletions).toHaveLength(0);
    });

    it("keeps a later live local timer authoritative while still dropping the losing log", () => {
        const e = entry();
        const remote = snapshot({
            timerState: {
                value: timerSlice(null, 0),
                updatedAt: "2026-01-10T00:27:00.000Z",
                completed: false,
            },
        });
        const live = TIMER({
            started_at: "2026-01-10T00:26:30.000Z",
            ends_at: "2026-01-10T00:51:30.000Z",
            kind: "ShortBreak",
        });
        const completed = completedRecord({
            state: {
                ...completedRecord().state,
                timer: live,
            },
            timerCompleted: false,
            lastSynced: remote,
        });
        const resolved = applyCompletionLoser(completed, e, remote, NOW);

        expect(resolved.state.timer).toEqual(live);
        expect(resolved.timerCompleted).toBe(false);
        expect(resolved.state.logs.find((log) => log.id === e.log.id)).toBeUndefined();
        expect(resolved.state.tasks.t1).toEqual(e.taskBefore);
    });

    it("keeps a log the remote already carries (a CAS response lost after commit)", () => {
        const e = entry();
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { name: "Winner" }), updatedAt: "2026-01-10T00:27:00.000Z" } },
            logs: { [e.log.id]: { ...e.log } },
            timerState: {
                value: timerSlice(null, 1),
                updatedAt: "2026-01-10T00:27:00.000Z",
                completed: true,
            },
        });
        const completed = completedRecord({ lastSynced: remote });
        const resolved = applyCompletionLoser(completed, e, remote, NOW);

        expect(resolved.state.logs.find((log) => log.id === e.log.id)).toBeDefined();
        expect(resolved.state.tasks.t1).toEqual(T("t1", { name: "Winner" }));
        expect(resolved.timerCompleted).toBe(true);
        expect(resolved.pendingCompletions).toHaveLength(0);
    });

    it("does not treat a single-precision-equal remote credit as a change", () => {
        // The server stored the retired `real` rounding of the same credit.
        const exact = 0.1 + 0.2;
        const e = entry({
            taskBefore: T("t1", { completed_pomodoros: exact }),
            taskAfter: T("t1", { completed_pomodoros: exact }),
        });
        const remote = snapshot({
            tasks: { t1: { value: T("t1", { completed_pomodoros: 0.3 }), updatedAt: "2026-01-10T00:27:00.000Z" } },
            timerState: { value: timerSlice(null, 0), updatedAt: "2026-01-10T00:27:00.000Z", completed: false },
        });
        const completed = completedRecord({
            state: {
                ...completedRecord().state,
                tasks: { t1: { ...(e.taskAfter as Task) } },
            },
            pendingCompletions: [e],
            lastSynced: remote,
        });

        const resolved = applyCompletionLoser(completed, e, remote, NOW);

        expect(resolved.state.tasks.t1.completed_pomodoros).toBe(exact);
        expect(resolved.state.tasks.t1).toEqual(e.taskAfter);
    });
});

describe("completionMask", () => {
    it("masks completion-owned task/log/timer values while unresolved", () => {
        const mask = completionMask(completedRecord());
        expect(mask.taskIds.has("t1")).toBe(true);
        expect(mask.logIds.has("log-completion-1")).toBe(true);
        expect(mask.maskTimer).toBe(true);
    });

    it("does not mask the timer once a new generation has started", () => {
        const withNewTimer = completedRecord({
            state: {
                ...completedRecord().state,
                timer: TIMER({ started_at: "2026-01-10T00:26:30.000Z", ends_at: "2026-01-10T00:51:30.000Z", kind: "ShortBreak" }),
            },
            timerCompleted: false,
        });
        const mask = completionMask(withNewTimer);
        expect(mask.maskTimer).toBe(false);
        expect(mask.taskIds.has("t1")).toBe(true);
        expect(mask.logIds.has("log-completion-1")).toBe(true);
    });

    it("is empty when the journal is empty", () => {
        const mask = completionMask(record());
        expect(mask.taskIds.size).toBe(0);
        expect(mask.logIds.size).toBe(0);
        expect(mask.maskTimer).toBe(false);
    });

    it("does not mask habit or completion plan entries while the journal is unresolved", () => {
        const completed = completedRecord({
            habits: { h1: H("h1", { name: "Staged habit" }) },
            habitUpdatedAt: { h1: T1 },
            habitCompletions: { c1: HC("c1", "h1", { bucket: "2026-01-02" }) },
        });
        const mask = completionMask(completed);
        expect(mask.taskIds.has("t1")).toBe(true);
        expect(mask.logIds.has("log-completion-1")).toBe(true);
        expect(mask.maskTimer).toBe(true);

        // Habit deltas stay visible in the ordinary plan even though the timer
        // journal is unresolved: habit rows are never added to completionMask.
        const plan = buildPushPlan(completed, NOW);
        expect(plan.habitUpserts).toEqual([{ value: H("h1", { name: "Staged habit" }), updatedAt: canonicalTimestamp(T1) }]);
        expect(plan.habitCompletionUpserts).toEqual([HC("c1", "h1", { bucket: "2026-01-02" })]);
        // The completion-owned task/log/timer rows are masked out.
        expect(plan.taskUpserts).toEqual([]);
        expect(plan.logUpserts).toEqual([]);
        expect(plan.timerState).toBeNull();
    });
});


describe("window timer replay compatibility", () => {
    it.each([undefined, "2026-01-10T00:00:00.000Z"])("validates and deduplicates replay with identity %s", (window_started_at) => {
        const timer = TIMER(window_started_at === undefined ? {} : { window_started_at });
        const original = entry({ generationKey: timerGenerationKey(timer), expectedTimer: timer, expectedTimerState: timerSlice(timer) });
        const stored = completedRecord({ pendingCompletions: [original] });
        const parsed = parseStagedOwnerRecord(JSON.stringify(stored), stored.ownerId);
        const pending = parsed.pendingCompletions[0];
        expect(pending).toEqual(original);
        expect(completionRpcPayload(pending).p_expected_timer).toEqual(timer);
        expect(timerGenerationKey(timer)).toBe(timerGenerationKey({ ...timer, window_started_at: "other-window" }));
        const resolved = applyCompletionWinner(parsed, pending, winnerPull(pending));
        expect(resolved.pendingCompletions).toEqual([]);
        const twice = applyCompletionWinner(resolved, pending, winnerPull(pending));
        expect(twice.state.logs).toHaveLength(1);
        expect(twice.state.tasks.t1.completed_pomodoros).toBe(1);
    });
});


it("deduplicates pre-v10 and backfilled timer shapes without rewriting CAS payloads", () => {
    const legacy = TIMER();
    const backfilled = { ...legacy, window_started_at: legacy.started_at };
    expect(timerGenerationKey(backfilled)).toBe(timerGenerationKey(legacy));
});
