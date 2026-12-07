import type { PetActivityRecord, PetActivityType, PetNapRecord, PetScheduleItem } from "../../state/types";

export type {
    PetActivityRecord,
    PetActivityType,
    PetFixation,
    PetFixedTimeRecurrence,
    PetFlexibility,
    PetIntervalRecurrence,
    PetNapRecord,
    PetNotableEvent,
    PetProfile,
    PetScheduleItem,
    PetScheduleRecurrence,
    PetTrainingSkill,
    PetTrainingStatus,
    PetWeightEntry,
} from "../../state/types";

export type PetScheduleMode = "fixed-time" | "interval";
export type PetAgeUnit = "weeks" | "months";
export type PetShiftReason = "nap" | "post-wake" | "busy";
export interface PetBusyInterval { start: string | Date; end: string | Date; }
export type PetBlockedReason = "day-end" | "interval-limit" | "fixed-time-window";
export interface PetBlockedBy { start: Date; end: Date; reason: PetBlockedReason; }

export interface NewPetProfileInput {
    name: string;
    birthDate: string | Date;
}

export interface NewPetFixedTimeScheduleInput {
    mode: "fixed-time";
    /** Local wall-clock anchor in 24-hour HH:mm form. Flexible items may receive a reflow proposal. */
    time: string;
    /** Length of the item's own window in minutes; defaults to zero. */
    windowMinutes?: number;
}

export interface NewPetIntervalScheduleInput {
    mode: "interval";
    minMinutes: number;
    maxMinutes: number;
}

export type NewPetScheduleRecurrenceInput = NewPetFixedTimeScheduleInput | NewPetIntervalScheduleInput;

export interface NewPetScheduleItemInput {
    activityType: PetActivityType;
    label: string;
    flexibility: "fixed" | "flexible";
    priority?: number;
    recurrence: NewPetScheduleRecurrenceInput;
    isActive?: boolean;
    /** How long the care activity takes, 1–240 min. Undefined = marker only. */
    durationMinutes?: number;
}

export interface NewPetActivityRecordInput {
    activityType: PetActivityType;
    timestamp: string | Date;
    durationMinutes?: number;
    skillIds?: string[];
    scheduleItemId?: string;
    scheduleOccurrenceStart?: string | Date;
}

export interface NewPetNapRecordInput {
    start: string | Date;
    end?: string | Date | null;
}

export interface NewPetWeightEntryInput {
    timestamp: string | Date;
    weight: number;
}

export interface NewPetTrainingSkillInput {
    label: string;
    notes?: string;
}

export interface NewPetFixationInput {
    label: string;
    notes?: string;
}

export interface NewPetNotableEventInput {
    title: string;
    notes?: string;
    timestamp: string | Date;
}

/** Inclusive local-calendar date range for timeline filtering; null is open. */
export interface PetTimelineDateRange {
    /** Inclusive local-calendar start date in YYYY-MM-DD form, or null. */
    from: string | null;
    /** Inclusive local-calendar end date in YYYY-MM-DD form, or null. */
    to: string | null;
}

/** Derived, never stored. `unit` follows the weeks-until-6-months house rule. */
export interface PetAge {
    birthDate: Date;
    reference: Date;
    totalDays: number;
    weeks: number;
    months: number;
    unit: PetAgeUnit;
    value: number;
    sixMonthDate: Date;
}

/** Why an occurrence moved, emitted as computed data for the UI. */
export interface PetShiftIndicator {
    itemId: string;
    activityType: PetActivityType;
    label: string;
    /** Signed minutes the occurrence moved; positive is later. */
    deltaMinutes: number;
    reason: PetShiftReason;
    /** Human-readable explanation, e.g. "potty +40m — nap 13:30–14:10". */
    description: string;
}

/** One resolved occurrence of a schedule item for the configured day of `now`. */
export interface PetScheduleEntry {
    itemId: string;
    activityType: PetActivityType;
    label: string;
    mode: PetScheduleMode;
    flexibility: "fixed" | "flexible";
    priority: number;
    /** When the occurrence becomes due. */
    start: Date;
    /** Window close for the occurrence itself. */
    end: Date;
    startMinutes: number;
    endMinutes: number;
    /** Exclusive close for unassigned activity matching: next entry start or day end. */
    windowEnd: Date;
    /** Busy run that kept a needed move from fitting, or null. */
    blockedBy: PetBlockedBy | null;
    /** Fulfilment and grouping anchor before busy placement, including nap effects. */
    unshiftedStart: Date;
    /** Exclusive grouping close before busy placement; also used as windowEnd. */
    unshiftedWindowEnd: Date;
    /** Occurrence identity anchor before any nap or busy reflow. */
    occurrenceStart: Date;
    fulfilled: boolean;
    fulfilledAt: Date | null;
    /** Whole minutes past the window close while unfulfilled; zero otherwise. */
    overdueMinutes: number;
    /** True while an ongoing nap pauses this interval occurrence. */
    paused: boolean;
    /** True when a completed nap pulled this occurrence forward to the wake time. */
    pulledForward: boolean;
    /** Computed reflow indicator, or null when the occurrence did not move. */
    shift: PetShiftIndicator | null;
}

export interface BuildPetScheduleInput {
    /** Calendar busy time for the resolved schedule day; optional and never persisted. */
    busyIntervals?: readonly PetBusyInterval[];
    now: Date;
    /** Configured local wall-clock start edge; defaults to midnight. */
    startOfDay?: string;
    /** Configured local wall-clock end edge; defaults to 22:00. */
    endOfDay?: string;
    scheduleItems: readonly PetScheduleItem[];
    activityRecords: readonly PetActivityRecord[];
    naps: readonly PetNapRecord[];
}

export interface PetDaySchedule {
    now: Date;
    dayStart: Date;
    dayEnd: Date;
    napping: boolean;
    activeNap: PetNapRecord | null;
    entries: PetScheduleEntry[];
}

export interface PetDueInfo {
    itemId: string;
    activityType: PetActivityType;
    label: string;
    at: Date;
    overdueMinutes: number;
}

export interface PetReflowChange {
    itemId: string;
    activityType: PetActivityType;
    label: string;
    /** The occurrence's unshifted start, or null when there was no anchor. */
    from: Date | null;
    to: Date;
    deltaMinutes: number;
    reason: PetShiftReason;
}

export interface PetNapReflowProposal {
    /** The nap the proposal responds to. */
    nap: PetNapRecord;
    /** Whole-minute duration of the nap. */
    napMinutes: number;
    changes: PetReflowChange[];
    shifts: PetShiftIndicator[];
}

export interface ProposeNapReflowInput {
    /** Calendar busy time for the resolved schedule day; optional and never persisted. */
    busyIntervals?: readonly PetBusyInterval[];
    /** The nap that just ended. */
    nap: PetNapRecord;
    now: Date;
    startOfDay?: string;
    endOfDay?: string;
    scheduleItems: readonly PetScheduleItem[];
    activityRecords: readonly PetActivityRecord[];
    naps: readonly PetNapRecord[];
}
