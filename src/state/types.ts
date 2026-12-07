import type { LocalDateKey } from "../lib/todos/types";

export interface Task {
    id: string;
    name: string;
    target_pomodoros: number;
    completed_pomodoros: number; // includes partials
    created_at: string;
    completed_at: string | null;
    break_skips: number;
    archived: boolean;
}

// New Project Manager domain types
export type TaskStatus = "Backlog" | "Next" | "In Progress" | "Blocked" | "Done";
export type TaskPriority = "Low" | "Medium" | "High";
export type WorkableWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface Project {
    id: string;
    name: string;
    color: string; // hex
    description?: string;
    /** Project priority, 0–99, lower first. Undefined = none. */
    priority?: number;
    /** Local wall-clock project availability in 24-hour HH:mm form. */
    workableStart: string;
    workableEnd: string;
    /** JavaScript weekday numbers: Sunday=0 through Saturday=6. */
    workableDays: WorkableWeekday[];
    isArchived: boolean;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
}

/** Orthogonal to `status`: a task can be In Progress or Blocked and also waiting. */
export interface PMTaskWaiting {
    type: "agent" | "person";
    /** ISO timestamp when the wait started. Drives the waiting-duration display. */
    since: string;
}

export interface PMTask {
    id: string;
    title: string;
    projectId: string | null;
    status: TaskStatus;
    priority: TaskPriority;
    dueDate?: string; // ISO date
    estimatePomos?: number; // estimated pomodoros
    timeSpentMinutes: number;
    workedPomos?: number; // derived from timer logs (completed work minutes / 25)
    lastWorkedAt?: string; // ISO
    completedAt?: string; // ISO; stamped when the task transitions into Done
    description?: string; // markdown
    tags: string[];
    links: string[]; // urls
    checklist: { id: string; title: string; done: boolean }[];
    sortOrder: number;
    isArchived: boolean;
    createdAt: string;
    updatedAt: string;
    appTaskId?: string; // linked timer task id
    relatedTo: string[]; // array of task IDs that must be done before this task
    /**
     * Waiting on an agent or person; orthogonal to `status`. Optional in the type so
     * pre-existing blobs and fixtures stay valid; after ProjectManagerContext
     * normalization it is always `PMTaskWaiting | null`.
     */
    waiting?: PMTaskWaiting | null;
}

/**
 * The task shape accepted from an agent planner. Proposal-only metadata such
 * as `splitsFrom` and `rationale` intentionally does not belong on PMTask,
 * because neither field is persisted as task state.
 */
export interface ProposedTask {
    id?: string;
    title: string;
    projectId?: string | null;
    status: TaskStatus;
    priority: TaskPriority;
    dueDate?: string;
    estimatePomos?: number;
    description?: string;
    /** Optional quick-add metadata used by chat task creation. */
    tags?: string[];
    checklist: PMTask["checklist"];
    relatedTo: string[];
    splitsFrom?: string;
    rationale?: string;
    /** IDs of completed comparable tasks supporting an estimate decrease. */
    estimateEvidenceTaskIds?: string[];
}

export interface ProjectManagerState {
    projects: Record<string, Project>;
    tasks: Record<string, PMTask>;
    ui: {
        selectedProjectIds: string[]; // filters
        selectedTaskId: string | null;
        view: "list" | "board";
        listGrouping: "none" | "project" | "status" | "due";
        statusFilter: TaskStatus[];
        tagFilter: string[];
        priorityFilter: TaskPriority[];
        search: string;
        showArchived: boolean;
        sort: "manual" | "due" | "priority" | "updated";
        dueFilter: "all" | "today" | "thisWeek" | "later" | "overdue";
        boardShowAllTasks: boolean;
    };
    meta: {
        initializedAt: string;
    };
}

export interface PomodoroLogEntry {
    id: string;
    task_id: string;
    duration_minutes: number;
    finished_at: string;
    was_break: boolean;
    break_skipped: boolean;
    /** Identity of the Work window (its ISO `window_started_at`); null/absent for historical, break and break-skip rows. */
    work_window_id?: string | null;
}

export interface Settings {
    work_minutes: number;
    short_break_minutes: number;
    long_break_minutes: number;
    segment_length: number;
    /** Local wall-clock day boundary in 24-hour HH:mm form. Independent of end_of_day. */
    start_of_day: string;
    /** Local wall-clock cutoff in 24-hour HH:mm form. */
    end_of_day: string;
}

export type TimerKind = "Work" | "ShortBreak" | "LongBreak";

export interface ActiveTimer {
    task_id: string;
    started_at: string;
    ends_at: string;
    kind: TimerKind;
    paused?: boolean;
    paused_remaining_secs?: number;
    planned_secs?: number; // total planned duration in seconds
    accumulated_secs?: number; // elapsed active seconds before current segment
    /** Work-window identity: ISO time the window started. Set on Work timers only; preserved across switch/pause/resume. Absent on break timers. */
    window_started_at?: string;
}

export type HabitFrequency = "daily" | "weekly" | "monthly";

export interface Habit {
    id: string;
    name: string;
    description: string;
    color: string;
    frequency: HabitFrequency;
    position: number;
    isArchived: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface HabitCompletion {
    id: string;
    habitId: string;
    bucket: string;
    createdAt: string;
    updatedAt: string;
}

export interface AppStateData {
    tasks: Record<string, Task>;
    logs: PomodoroLogEntry[];
    settings: Settings;
    active_task: string | null;
    current_cycle_pomodoros: number;
    timer: ActiveTimer | null;
}

/** Extensible enum-style set of care activities the pet domain understands. */
export type PetActivityType = "potty" | "training" | "playtime" | "feeding";

/** Items classified fixed never move; flexible items may reflow by suggestion. */
export type PetFlexibility = "fixed" | "flexible";

export interface PetProfile {
    id: string;
    name: string;
    /** Timezone-free local calendar date in YYYY-MM-DD form. */
    birthDate: string;
    createdAt: string;
    updatedAt: string;
}

/** Clock-anchored recurrence; `flexibility` decides whether reflow may be proposed. */
export interface PetFixedTimeRecurrence {
    mode: "fixed-time";
    /** Local wall-clock start in 24-hour HH:mm form. */
    time: string;
    /** Minutes from local midnight; machine-readable mirror of `time`. */
    startMinutes: number;
    /** Minutes from local midnight for the window close. */
    endMinutes: number;
}

/** Interval recurrence anchored to the latest matching activity record. */
export interface PetIntervalRecurrence {
    mode: "interval";
    minMinutes: number;
    maxMinutes: number;
}

export type PetScheduleRecurrence = PetFixedTimeRecurrence | PetIntervalRecurrence;

export interface PetScheduleItem {
    id: string;
    activityType: PetActivityType;
    label: string;
    flexibility: PetFlexibility;
    /** Ordering among items sharing a resolved start; lower runs first. */
    priority: number;
    recurrence: PetScheduleRecurrence;
    isActive: boolean;
    createdAt: string;
    updatedAt: string;
    /** How long the care activity takes, 1–240 min. Undefined = marker only. */
    durationMinutes?: number;
}

/** Local persisted dedup marker for one resolved pet schedule occurrence. */
export interface PetReminderMark {
    /** Stable occurrence identity: schedule item id plus its pre-reflow occurrenceStart. */
    id: string;
    itemId: string;
    /** ISO occurrenceStart before any nap, post-wake or busy reflow. */
    dueAt: string;
    remindedAt: string;
}

/** Append-only care log row. Durations are only meaningful for training/playtime. */
export interface PetActivityRecord {
    id: string;
    activityType: PetActivityType;
    /** ISO timestamp when the activity happened. */
    timestamp: string;
    /** Optional; only meaningful for training and playtime. */
    durationMinutes?: number;
    /** Historical training-skill ids. Present only for tagged training records. */
    skillIds?: string[];
    /** Explicit fixed-time occurrence selected by an inline Log action. Both fields are present together. */
    scheduleItemId?: string;
    scheduleOccurrenceStart?: string;
    createdAt: string;
}

/** Stored nap row. `end` stays null while the nap is ongoing. */
export interface PetNapRecord {
    id: string;
    /** ISO timestamp the nap started. */
    start: string;
    /** ISO timestamp the nap ended; null while still napping. */
    end: string | null;
    createdAt: string;
    updatedAt: string;
}

/** Append-only weight log row; the profile's current weight is the latest entry. */
export interface PetWeightEntry {
    id: string;
    /** ISO timestamp of the measurement. */
    timestamp: string;
    weight: number;
    createdAt: string;
    updatedAt: string;
}

/** Forward-only progression order for a training skill. */
export type PetTrainingStatus = "introduced" | "progressing" | "reliable";

/** A command or skill the pet is learning, with a forward-only progression. */
export interface PetTrainingSkill {
    id: string;
    /** Command/skill label, e.g. "Sit". */
    label: string;
    notes: string;
    status: PetTrainingStatus;
    /** ISO timestamp when the skill was closed as effectively done; null while active. */
    resolvedAt: string | null;
    createdAt: string;
    updatedAt: string;
}

/** A current obsession or behavior problem with an active → resolved lifecycle. */
export interface PetFixation {
    id: string;
    /** Short description, e.g. "Chasing the vacuum". */
    label: string;
    notes: string;
    /** ISO timestamp when the fixation was archived; null while active. */
    resolvedAt: string | null;
    /** Freeform reason captured on resolve, e.g. "grew out of it". Empty while active. */
    resolutionNote: string;
    createdAt: string;
    updatedAt: string;
}

/**
 * A manually-recorded notable moment in the pet's life (first reliable "sit",
 * met the neighbor's dog, first hike). Append-plus-correct: events are added
 * and edited, never deleted. The age at the event is computed from the profile
 * birth date and never stored here. Mechanical activity records (potty, naps,
 * weight, training status) stay in their own lanes and never enter this list.
 */
export interface PetNotableEvent {
    id: string;
    /** Short headline, e.g. "First reliable sit". */
    title: string;
    /** Optional longer note; empty when unused. */
    notes: string;
    /** ISO timestamp when the event happened; drives the computed age stamp. */
    timestamp: string;
    createdAt: string;
    updatedAt: string;
}
/** Calendar rules; boundary resolution belongs to the goals periods module. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export type GoalCadence =
    | { kind: "every-n-weeks"; weekday: Weekday; intervalWeeks: number }
    | { kind: "monthly-weekday"; weekday: Weekday };

export interface GoalTracker {
    id: string;
    name: string;
    purpose: string;
    projectId: string | null;
    cadence: GoalCadence;
    cadenceAnchorAt: LocalDateKey;
    color: string;
    sortOrder: number;
    isArchived: boolean;
    lastBuiltPeriodStart: LocalDateKey | null;
    createdAt: string;
    updatedAt: string;
}

export interface GoalMetric {
    label: string;
    target: number;
    current: number;
    unit: string;
    source: "manual" | "liftingtracker" | "habit";
    habitId?: string;
    overridePinned: boolean;
}

export type GoalProjectLink =
    | { mode: "inherit" }
    | { mode: "none" }
    | { mode: "project"; projectId: string };

export interface Goal {
    id: string;
    trackerId: string;
    title: string;
    notes: string;
    projectLink: GoalProjectLink;
    metric: GoalMetric | null;
    lifecycle: "active" | "achieved" | "dropped";
    achievedAt: string | null;
    droppedAt: string | null;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
}

export interface GoalCheckIn {
    id: string;
    goalId: string;
    periodStart: LocalDateKey;
    did: string;
    current: string;
    planned: { text: string; dueDate: LocalDateKey | null }[];
    statusPill: "on-track" | "at-risk" | "blocked";
    missReason: string;
    isFocus: boolean;
    evidenceTaskIds: string[];
    createdAt: string;
    updatedAt: string;
}

/** One task-blind check-in per Work window. */
export interface EnergyEntry {
    work_window_id: string;
    energy: number | null;
    clarity: number | null;
    caffeine: boolean;
    energy_carried: boolean;
    clarity_carried: boolean;
    created_at: string;
    updated_at: string;
}

/** Present fields are explicitly set; null explicitly clears a rating. */
export type EnergyRatingPatch = { energy?: number | null; clarity?: number | null; caffeine?: boolean };
