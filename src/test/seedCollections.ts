import type { DataAccess } from "../lib/data/DataAccess";
import type { Todo, TodoCompletion } from "../lib/todos";
import type {
    Goal,
    GoalCheckIn,
    GoalTracker,
    Habit,
    HabitCompletion,
    PetActivityRecord,
    PetFixation,
    PetNapRecord,
    PetNotableEvent,
    PetScheduleItem,
    PetTrainingSkill,
    PetWeightEntry,
} from "../state/types";

/**
 * Collections a test wants stored. Each group maps to one data layer batch:
 * `habits` + `habitCompletions` go through `applyHabitChanges`, the goals group
 * through `applyGoalChanges`, and every pet collection through its own
 * `applyPetActivityChanges` / `applyPetCollectionChanges` call.
 */
export interface CollectionsSeed {
    habits?: Habit[];
    habitCompletions?: HabitCompletion[];
    todos?: Todo[];
    todoCompletions?: TodoCompletion[];
    goalTrackers?: GoalTracker[];
    goals?: Goal[];
    goalCheckIns?: GoalCheckIn[];
    petActivity?: PetActivityRecord[];
    petSchedule?: PetScheduleItem[];
    petNaps?: PetNapRecord[];
    petWeights?: PetWeightEntry[];
    petTrainingSkills?: PetTrainingSkill[];
    petFixations?: PetFixation[];
    petNotableEvents?: PetNotableEvent[];
}

/**
 * Seeds stored collections through the batch (apply*Changes) create path.
 *
 * This replaces the retired whole-list save methods in tests: one call per
 * touched method, creates only. A create for an id the store already holds is
 * a full-value patch, so seeding the same id twice behaves as an update; the
 * store never removes a record this helper was not told about.
 */
export async function seedCollections(data: DataAccess, seed: CollectionsSeed): Promise<void> {
    if (seed.habits !== undefined || seed.habitCompletions !== undefined) {
        await data.applyHabitChanges({
            habits: seed.habits ? { create: seed.habits } : undefined,
            completions: seed.habitCompletions ? { create: seed.habitCompletions } : undefined,
        });
    }
    if (seed.todos !== undefined || seed.todoCompletions !== undefined) {
        await data.applyTodoChanges({
            todos: seed.todos ? { create: seed.todos } : undefined,
            completions: seed.todoCompletions ? { create: seed.todoCompletions } : undefined,
        });
    }
    if (seed.goalTrackers !== undefined || seed.goals !== undefined || seed.goalCheckIns !== undefined) {
        await data.applyGoalChanges({
            trackers: seed.goalTrackers ? { create: seed.goalTrackers } : undefined,
            goals: seed.goals ? { create: seed.goals } : undefined,
            checkIns: seed.goalCheckIns ? { create: seed.goalCheckIns } : undefined,
        });
    }
    if (seed.petActivity !== undefined) {
        await data.applyPetActivityChanges({ create: seed.petActivity });
    }
    if (seed.petSchedule !== undefined) {
        await data.applyPetCollectionChanges("schedule", { create: seed.petSchedule });
    }
    if (seed.petNaps !== undefined) {
        await data.applyPetCollectionChanges("nap", { create: seed.petNaps });
    }
    if (seed.petWeights !== undefined) {
        await data.applyPetCollectionChanges("weight", { create: seed.petWeights });
    }
    if (seed.petTrainingSkills !== undefined) {
        await data.applyPetCollectionChanges("trainingSkill", { create: seed.petTrainingSkills });
    }
    if (seed.petFixations !== undefined) {
        await data.applyPetCollectionChanges("fixation", { create: seed.petFixations });
    }
    if (seed.petNotableEvents !== undefined) {
        await data.applyPetCollectionChanges("notableEvent", { create: seed.petNotableEvents });
    }
}
