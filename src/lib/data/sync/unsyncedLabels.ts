import type { StagedOwnerRecord } from "../staging/types";
import type { AcknowledgedEntity, UnsyncedRecord } from "./types";

/**
 * Display labels and plain reason sentences for the records the last sync could
 * not send. Pure: every name comes from the staging record (its current value,
 * or the **Last-synced copy** for a deletion), never from the network.
 */

/** One warning row: the record's display label plus a plain reason sentence. */
export interface UnsyncedItem {
    label: string;
    reason: string;
}

/** Context a caller knows about a record that the record alone cannot express. */
export interface DescribeUnsyncedOptions {
    /**
     * The record is an unconfirmed finished Work period (a journaled timer
     * completion). The Delete Changes dialog names it as finished; the sync
     * bar's warning keeps the plain Work period label.
     */
    unconfirmedCompletion?: boolean;
}

/** The reason code a skipped server row carries into the warning. */
export const UNREADABLE_SERVER_EDIT_TIME = "unreadable_server_edit_time";

const REASON_TEXT: Record<string, string> = {
    check_violation: "A value is out of range",
    foreign_key_violation: "It links to an item that no longer exists",
    not_null_violation: "A required value is missing",
    unique_violation: "It conflicts with another item",
    invalid_value: "A value isn't valid",
    [UNREADABLE_SERVER_EDIT_TIME]: "The server copy has an unreadable edit time",
};

/** Maps #242's stable reason codes onto short plain sentences. */
export function unsyncedReasonText(code: string): string {
    return REASON_TEXT[code] ?? "The server refused this change";
}

/**
 * The type word each `AcknowledgedChanges` key names a record with. Completion
 * keys share their parent's word because their label is derived from the parent
 * record's name plus the occurrence date.
 */
const TYPE_WORDS: Record<AcknowledgedEntity, string> = {
    goalTrackerUpserts: "Goal tracker",
    goalTrackerTombstones: "Goal tracker",
    goalUpserts: "Goal",
    goalTombstones: "Goal",
    goalCheckInUpserts: "Check-in",
    goalCheckInTombstones: "Check-in",
    taskUpserts: "Task",
    taskTombstones: "Task",
    logUpserts: "Work period",
    logTombstones: "Work period",
    habitUpserts: "Habit",
    habitTombstones: "Habit",
    habitCompletionUpserts: "Habit",
    habitCompletionTombstones: "Habit",
    todoUpserts: "To-do",
    todoTombstones: "To-do",
    todoCompletionUpserts: "To-do",
    todoCompletionTombstones: "To-do",
    petActivityUpserts: "Pet activity",
    petActivityTombstones: "Pet activity",
    petProfile: "Pet profile",
    petProfileTombstone: "Pet profile",
    petScheduleUpserts: "Pet schedule item",
    petScheduleTombstones: "Pet schedule item",
    petNapUpserts: "Nap",
    petNapTombstones: "Nap",
    energyUpserts: "Energy check-in",
    petWeightUpserts: "Weight",
    petWeightTombstones: "Weight",
    petTrainingSkillUpserts: "Training skill",
    petTrainingSkillTombstones: "Training skill",
    petFixationUpserts: "Fixation",
    petFixationTombstones: "Fixation",
    petNotableEventUpserts: "Notable event",
    petNotableEventTombstones: "Notable event",
    settings: "Settings",
    timerState: "Timer",
    pmProjectUpserts: "Project", pmProjectTombstones: "Project",
    pmTaskUpserts: "Task", pmTaskTombstones: "Task",
    pmMeta: "Project Manager",
    fullWipe: "Reset all timer data",
};

/** An unnamed record of `entity`'s kind, e.g. `Task (unnamed)`. */
export function fallbackUnsyncedLabel(entity: AcknowledgedEntity): string {
    if (entity === "settings") return "Settings";
    if (entity === "timerState") return "Timer";
    if (entity === "pmMeta") return "Project Manager";
    if (entity === "fullWipe") return "Reset all timer data";
    return `${TYPE_WORDS[entity] ?? "Task"} (unnamed)`;
}

function named(typeWord: string, name: string | null | undefined): string {
    return name ? `${typeWord} '${name}'` : `${typeWord} (unnamed)`;
}

function lowerFirst(text: string): string {
    return text.length === 0 ? text : text[0].toLowerCase() + text.slice(1);
}

/** A calendar-date rendering of a stored date/timestamp; unreadable values keep their first ten characters. */
function dateText(value: string | null | undefined): string {
    if (!value) return "";
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? value.slice(0, 10) : new Date(ms).toISOString().slice(0, 10);
}

/** True when the record's entity identifies a deletion (tombstone) rather than an upsert. */
function isDeletion(entity: AcknowledgedEntity): boolean {
    return entity === "petProfileTombstone" || entity.endsWith("Tombstones");
}

/**
 * Resolves one display label. `fromLastSynced` reads the **Last-synced copy**
 * instead of the current staged value, so a deletion is still named after the
 * record that no longer exists locally. The record id is never part of a label.
 */
function resolveLabel(
    record: StagedOwnerRecord,
    entity: AcknowledgedEntity,
    id: string,
    fromLastSynced: boolean,
): string {
    switch (entity) {
        case "settings":
            return "Settings";
        case "timerState":
            return "Timer";
        case "pmProjectUpserts":
        case "pmProjectTombstones":
            return named("Project", (fromLastSynced ? record.lastSynced : record)?.pmProjects[id]?.name);
        case "pmTaskUpserts":
        case "pmTaskTombstones":
            return named("Task", (fromLastSynced ? record.lastSynced : record)?.pmTasks[id]?.title);
        case "pmMeta":
            return "Project Manager";
        case "fullWipe":
            return "Reset all timer data";
        case "taskUpserts":
        case "taskTombstones": {
            const value = fromLastSynced ? record.lastSynced?.tasks[id]?.value : record.state.tasks[id];
            return named("Task", value?.name);
        }
        case "logUpserts":
        case "logTombstones": {
            const entry = fromLastSynced
                ? record.lastSynced?.logs[id]
                : record.state.logs.find((log) => log.id === id);
            if (!entry) return "Work period (unnamed)";
            const taskName = record.state.tasks[entry.task_id]?.name
                ?? record.lastSynced?.tasks[entry.task_id]?.value.name;
            return taskName ? `Work period on '${taskName}'` : "Work period (unnamed)";
        }
        case "habitUpserts":
        case "habitTombstones": {
            const value = fromLastSynced ? record.lastSynced?.habits[id]?.value : record.habits[id];
            return named("Habit", value?.name);
        }
        case "habitCompletionUpserts":
        case "habitCompletionTombstones": {
            const completion = fromLastSynced
                ? record.lastSynced?.habitCompletions[id]
                : record.habitCompletions[id];
            if (!completion) return "Habit (unnamed)";
            const habit = record.habits[completion.habitId]
                ?? record.lastSynced?.habits[completion.habitId]?.value;
            return habit ? `Habit '${habit.name}' on ${dateText(completion.bucket)}` : "Habit (unnamed)";
        }
        case "todoUpserts":
        case "todoTombstones": {
            const value = fromLastSynced ? record.lastSynced?.todos[id]?.value : record.todos[id];
            return named("To-do", value?.title);
        }
        case "todoCompletionUpserts":
        case "todoCompletionTombstones": {
            const completion = fromLastSynced
                ? record.lastSynced?.todoCompletions[id]
                : record.todoCompletions[id];
            if (!completion) return "To-do (unnamed)";
            const todo = record.todos[completion.todoId]
                ?? record.lastSynced?.todos[completion.todoId]?.value;
            return todo ? `To-do '${todo.title}' on ${dateText(completion.bucket)}` : "To-do (unnamed)";
        }
        case "goalTrackerUpserts":
        case "goalTrackerTombstones": {
            const value = fromLastSynced ? record.lastSynced?.goalTrackers[id]?.value : record.goalTrackers[id];
            return named("Goal tracker", value?.name);
        }
        case "goalUpserts":
        case "goalTombstones": {
            const value = fromLastSynced ? record.lastSynced?.goals[id]?.value : record.goals[id];
            return named("Goal", value?.title);
        }
        case "goalCheckInUpserts":
        case "goalCheckInTombstones": {
            const checkIn = fromLastSynced
                ? record.lastSynced?.goalCheckIns[id]?.value
                : record.goalCheckIns[id];
            if (!checkIn) return "Check-in (unnamed)";
            const goal = record.goals[checkIn.goalId] ?? record.lastSynced?.goals[checkIn.goalId]?.value;
            return goal
                ? `Check-in for '${goal.title}' (${dateText(checkIn.periodStart)})`
                : "Check-in (unnamed)";
        }
        case "petActivityUpserts":
        case "petActivityTombstones": {
            const value = fromLastSynced
                ? record.lastSynced?.petActivityRecords[id]?.value
                : record.petActivityRecords[id];
            return value ? `Pet activity on ${dateText(value.timestamp)}` : "Pet activity (unnamed)";
        }
        case "petProfile":
        case "petProfileTombstone": {
            const value = fromLastSynced
                ? record.lastSynced?.petProfile.value ?? undefined
                : record.petProfile ?? undefined;
            return named("Pet profile", value?.name);
        }
        case "petScheduleUpserts":
        case "petScheduleTombstones": {
            const value = fromLastSynced
                ? record.lastSynced?.petScheduleItems[id]?.value
                : record.petScheduleItems[id];
            return named("Pet schedule item", value?.label);
        }
        case "petNapUpserts":
        case "petNapTombstones": {
            const value = fromLastSynced ? record.lastSynced?.petNapRecords[id]?.value : record.petNapRecords[id];
            return value ? `Nap on ${dateText(value.start)}` : "Nap (unnamed)";
        }
        case "energyUpserts":
            return "Energy check-in";
        case "petWeightUpserts":
        case "petWeightTombstones": {
            const value = fromLastSynced
                ? record.lastSynced?.petWeightEntries[id]?.value
                : record.petWeightEntries[id];
            return value ? `Weight on ${dateText(value.timestamp)}` : "Weight (unnamed)";
        }
        case "petTrainingSkillUpserts":
        case "petTrainingSkillTombstones": {
            const value = fromLastSynced
                ? record.lastSynced?.petTrainingSkills[id]?.value
                : record.petTrainingSkills[id];
            return named("Training skill", value?.label);
        }
        case "petFixationUpserts":
        case "petFixationTombstones": {
            const value = fromLastSynced
                ? record.lastSynced?.petFixations[id]?.value
                : record.petFixations[id];
            return named("Fixation", value?.label);
        }
        case "petNotableEventUpserts":
        case "petNotableEventTombstones": {
            const value = fromLastSynced
                ? record.lastSynced?.petNotableEvents[id]?.value
                : record.petNotableEvents[id];
            return named("Notable event", value?.title);
        }
        default:
            return fallbackUnsyncedLabel(entity);
    }
}

/** True when the deletion unchecks a habit or to-do completion rather than deleting its record. */
function isCompletionDeletion(entity: AcknowledgedEntity): boolean {
    return entity === "habitCompletionTombstones" || entity === "todoCompletionTombstones";
}

/** Turns one unsent record into the warning's label and plain reason sentence. */
export function describeUnsynced(
    record: StagedOwnerRecord,
    item: UnsyncedRecord,
    options: DescribeUnsyncedOptions = {},
): UnsyncedItem {
    const deletion = isDeletion(item.entity);
    const label = resolveLabel(record, item.entity, item.id, deletion);
    let displayLabel = options.unconfirmedCompletion ? `Finished ${label}` : label;
    if (isCompletionDeletion(item.entity)) {
        displayLabel = `Unchecked ${lowerFirst(label)}`;
    } else if (deletion) {
        displayLabel = `Deleted ${lowerFirst(label)}`;
    }
    return {
        label: displayLabel,
        reason: unsyncedReasonText(item.reason),
    };
}
