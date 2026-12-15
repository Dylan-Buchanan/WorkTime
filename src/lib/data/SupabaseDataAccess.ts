import type { EnergyEntry } from "../../state/types";
import { isEnergyRating } from "../energy";
import { isGoalTracker, isGoal, isGoalCheckIn } from "../goals/factories";
import type { GoalTracker, Goal, GoalCheckIn } from "../../state/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
    ActiveTimer, Habit, HabitCompletion, PetActivityRecord, PetFixation, PetNapRecord,
    PetNotableEvent, PetProfile, PetScheduleItem, PetTrainingSkill, PetWeightEntry,
    PomodoroLogEntry, Task,
} from "../../state/types";
import { DataAccessAuthError, DataAccessJwtTimingError, DataAccessNetworkError } from "./DataAccess";
import type { DataAccessNetworkErrorKind } from "./DataAccess";
import { isRequestTimeoutMessage } from "../supabaseFetch";
import type { PendingTimerCompletion, SyncSnapshot, TimerStateSlice } from "./staging/types";
import type { AcknowledgedEntity, GoalCadenceEditOutcome, GoalCadenceEditRequest, PushOutcome, PushPlan, SyncRemote } from "./sync/types";
import { completionRpcPayload } from "./sync/timerCompletions";
import { canonicalTimestamp, canonicalizeTimestampFields, compareTimestamps } from "./sync/timestamps";
import { isValidRule } from "../todos";
import type { Todo, TodoCompletion, TodoRule } from "../todos";
import { parsePersistedSettings } from "../settings";

const PAGE_SIZE = 500;
type JsonRecord = Record<string, unknown>;

/**
 * Every `timestamptz` column the pull reads, per table (R-2). `date` columns
 * (`due_date`, `birth_date`, `cadence_anchor_at`,
 * `last_built_period_start`, `period_start`) and text ids are deliberately
 * absent. JSONB values (`settings.data`, `timer_state.data`, `pm_state.data`,
 * goal `metric`/`planned`) are canonicalized nowhere: they come back verbatim.
 */
const TIMESTAMP_COLUMNS: Record<string, readonly string[]> = {
    tasks: ["created_at", "completed_at", "updated_at"],
    pomodoro_logs: ["finished_at"],
    habits: ["created_at", "updated_at"],
    habit_completions: ["created_at", "updated_at"],
    todos: ["created_at", "updated_at"],
    todo_completions: ["created_at", "updated_at"],
    pet_activity_records: ["created_at", "updated_at", "occurred_at", "schedule_occurrence_start"],
    pet_profiles: ["created_at", "updated_at"],
    pet_schedule_items: ["created_at", "updated_at"],
    pet_nap_records: ["created_at", "updated_at", "started_at", "ended_at"],
    pet_weight_entries: ["created_at", "updated_at", "measured_at"],
    pet_training_skills: ["created_at", "updated_at", "resolved_at"],
    pet_fixations: ["created_at", "updated_at", "resolved_at"],
    pet_notable_events: ["created_at", "updated_at", "occurred_at"],
    goal_trackers: ["created_at", "updated_at"],
    goals: ["created_at", "updated_at", "achieved_at", "dropped_at"],
    goal_check_ins: ["created_at", "updated_at"],
    energy_sessions: ["created_at", "updated_at"],
    settings: ["updated_at"],
    timer_state: ["updated_at"],
    pm_state: ["updated_at"],
    pm_projects: ["updated_at", "deleted_at"],
    pm_tasks: ["updated_at", "deleted_at"],
};

/**
 * Converts one raw row's timestamp columns to the canonical form before any
 * `validate*` runs or `updated_at` is read. An unparseable column is left as-is
 * so F-001's skip/recovery handling sees it unchanged.
 */
function canonicalizeRow(table: string, row: JsonRecord): JsonRecord {
    const columns = TIMESTAMP_COLUMNS[table];
    return columns && row ? canonicalizeTimestampFields(row, columns) : row;
}

function clone<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function isRecord(value: unknown): value is JsonRecord {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * HTTP statuses that mean the response never carried a server verdict. 520-524
 * and 530 are Cloudflare-side failures (origin down, connection timed out,
 * origin unreachable, TLS handshake failed, origin DNS error) and 502/503/504
 * are proxy or restarted-service responses; postgrest-js treats 503 and 520 as
 * worth an internal retry. The Cloudflare set is a user decision (2026-12-01):
 * they are transport failures, retried quietly like the rest.
 */
const TRANSPORT_STATUSES: readonly number[] = [0, 502, 503, 504, 520, 521, 522, 523, 524, 530];

/**
 * A fetch implementation's own failure, as postgrest-js flattens it into
 * `{ code: "", message: "<name>: <text>" }` with status 0.
 */
const FETCH_FAILURE_MESSAGE = /^(TypeError|FetchError|AbortError)/;

function errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (isRecord(error) && typeof error.message === "string") return error.message;
    return String(error);
}

function errorCode(error: unknown): string | undefined {
    return isRecord(error) && typeof error.code === "string" ? error.code : undefined;
}

function errorStatus(error: unknown): number | undefined {
    return isRecord(error) && typeof error.status === "number" ? error.status : undefined;
}

function browserIsOffline(): boolean {
    return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * Classifies a failure the network caused, or returns `null` when the error is
 * a server verdict (a permanent failure). `authRequest` widens the status rule
 * because supabase-js auth reports every 5xx as a retryable fetch error.
 */
function transportFailureKind(error: unknown, status: number | undefined, authRequest = false): DataAccessNetworkErrorKind | null {
    const message = errorMessage(error);
    const timedOut = isRequestTimeoutMessage(message);
    const transport =
        timedOut ||
        (status !== undefined && (TRANSPORT_STATUSES.includes(status) || (authRequest && status >= 500))) ||
        (errorCode(error) === "" && FETCH_FAILURE_MESSAGE.test(message));
    if (!transport) return null;
    // The browser's own connection state is the strongest signal: a request
    // that timed out while offline is still reported as offline.
    if (browserIsOffline()) return "offline";
    return timedOut ? "timeout" : "network";
}

/**
 * Serializes a task into the JSON row shape the staged-sync RPCs expect. The
 * RPCs derive the owner from the caller's JWT and ignore `owner_id`, but it is
 * kept for parity with the legacy row shape. `updated_at` is optional so
 * `complete_timer` keeps its existing now()-default behavior while
 * `apply_staged_sync` task upserts author their exact LWW timestamp.
 */
function taskRow(ownerId: string, task: Task, updatedAt?: string) {
    return {
        owner_id: ownerId,
        id: task.id,
        name: task.name,
        target_pomodoros: task.target_pomodoros,
        completed_pomodoros: task.completed_pomodoros,
        created_at: task.created_at,
        completed_at: task.completed_at,
        break_skips: task.break_skips,
        archived: task.archived,
        updated_at: updatedAt,
    };
}

/**
 * Serializes a habit into the JSON row shape the staged-sync RPC expects. The
 * RPC derives the owner from the caller's JWT and never accepts one. `updated_at`
 * is the transport LWW stamp from the push-plan wrapper; the domain `updatedAt`
 * is used only when no wrapper stamp is supplied.
 */
function habitRow(habit: Habit, updatedAt?: string) {
    return {
        id: habit.id,
        name: habit.name,
        description: habit.description,
        color: habit.color,
        frequency: habit.frequency,
        position: habit.position,
        is_archived: habit.isArchived,
        created_at: habit.createdAt,
        updated_at: updatedAt ?? habit.updatedAt,
    };
}

/**
 * Serializes a habit completion into the JSON row shape the staged-sync RPC
 * expects, mapping the domain `habitId` to the `habit_id` column.
 */
function habitCompletionRow(completion: HabitCompletion) {
    return {
        id: completion.id,
        habit_id: completion.habitId,
        bucket: completion.bucket,
        created_at: completion.createdAt,
        updated_at: completion.updatedAt,
    };
}

function todoRow(todo: Todo, updatedAt?: string) {
    return {
        id: todo.id,
        title: todo.title,
        description: todo.description?.trim() ?? "",
        rule: todo.rule,
        due_date: todo.dueDate,
        estimate: todo.estimate,
        current_task_id: todo.currentTaskId,
        position: todo.position,
        is_archived: todo.isArchived,
        created_at: todo.createdAt,
        updated_at: updatedAt ?? todo.updatedAt,
    };
}

function todoCompletionRow(completion: TodoCompletion) {
    return { id: completion.id, todo_id: completion.todoId, bucket: completion.bucket, created_at: completion.createdAt, updated_at: completion.updatedAt };
}

function petActivityRow(value: PetActivityRecord, updatedAt: string) {
    return {
        id: value.id,
        activity_type: value.activityType,
        occurred_at: value.timestamp,
        duration_minutes: value.durationMinutes ?? null,
        ...(value.skillIds?.length ? { skill_ids: value.skillIds } : {}),
        schedule_item_id: value.scheduleItemId ?? null,
        schedule_occurrence_start: value.scheduleOccurrenceStart ?? null,
        created_at: value.createdAt,
        updated_at: updatedAt,
    };
}
function petProfileRow(value: PetProfile, updatedAt: string) {
    return { id: value.id, name: value.name, birth_date: value.birthDate, created_at: value.createdAt, updated_at: updatedAt };
}
function petScheduleRow(value: PetScheduleItem, updatedAt: string) {
    return { id: value.id, activity_type: value.activityType, label: value.label, flexibility: value.flexibility, priority: value.priority, recurrence: value.recurrence, is_active: value.isActive, duration_minutes: value.durationMinutes ?? null, created_at: value.createdAt, updated_at: updatedAt };
}
function petNapRow(value: PetNapRecord, updatedAt: string) {
    return { id: value.id, started_at: value.start, ended_at: value.end, created_at: value.createdAt, updated_at: updatedAt };
}
function petWeightRow(value: PetWeightEntry, updatedAt: string) {
    return { id: value.id, measured_at: value.timestamp, weight: value.weight, created_at: value.createdAt, updated_at: updatedAt };
}
function petTrainingSkillRow(value: PetTrainingSkill, updatedAt: string) {
    return { id: value.id, label: value.label, notes: value.notes, status: value.status, resolved_at: value.resolvedAt, created_at: value.createdAt, updated_at: updatedAt };
}
function petFixationRow(value: PetFixation, updatedAt: string) {
    return { id: value.id, label: value.label, notes: value.notes, resolved_at: value.resolvedAt, resolution_note: value.resolutionNote, created_at: value.createdAt, updated_at: updatedAt };
}
function petNotableEventRow(value: PetNotableEvent, updatedAt: string) {
    return { id: value.id, title: value.title, notes: value.notes, occurred_at: value.timestamp, created_at: value.createdAt, updated_at: updatedAt };
}

function goalTrackerRow(value: GoalTracker, updatedAt: string) {
    return { id: value.id, name: value.name, purpose: value.purpose, project_id: value.projectId, cadence: value.cadence, cadence_anchor_at: value.cadenceAnchorAt, color: value.color, sort_order: value.sortOrder, is_archived: value.isArchived, last_built_period_start: value.lastBuiltPeriodStart, created_at: value.createdAt, updated_at: updatedAt };
}
function goalRow(value: Goal, updatedAt: string) {
    const { projectLink } = value;
    return { id: value.id, tracker_id: value.trackerId, title: value.title, notes: value.notes, project_link_mode: projectLink.mode,
        project_id: projectLink.mode === "project" ? projectLink.projectId : null, metric: value.metric, lifecycle: value.lifecycle,
        achieved_at: value.achievedAt, dropped_at: value.droppedAt, sort_order: value.sortOrder, created_at: value.createdAt, updated_at: updatedAt };
}
function goalCheckInRow(value: GoalCheckIn, updatedAt: string) {
    return { id: value.id, goal_id: value.goalId, period_start: value.periodStart, did: value.did, current: value.current, planned: value.planned, status_pill: value.statusPill, miss_reason: value.missReason, is_focus: value.isFocus, evidence_task_ids: value.evidenceTaskIds, created_at: value.createdAt, updated_at: updatedAt };
}

type PlanIds = (plan: PushPlan) => Array<string | undefined>;
const ids = <T>(items: T[] | undefined, id: (item: T) => string | undefined): Array<string | undefined> => (items ?? []).map(id);
const valueIds = (items: Array<{ value: { id: string } }> | undefined) => ids(items, (item) => item.value.id);
const tombstoneIds = (items: Array<{ id: string }> | undefined) => ids(items, (item) => item.id);

/**
 * Server `entity` -> the `AcknowledgedChanges` key for each plan
 * list that writes that table, with the ids the plan sent in that list. The
 * client tells an upsert from a tombstone by which list the id was sent in.
 * Singletons accept any id (the server reports the owner id) but only when the
 * plan actually sent that singleton.
 */
const PUSH_OUTCOME_ENTITIES: Record<string, Array<{ key: AcknowledgedEntity; sent: PlanIds; singleton?: true }>> = {
    tasks: [{ key: "taskUpserts", sent: (plan) => valueIds(plan.taskUpserts) }, { key: "taskTombstones", sent: (plan) => tombstoneIds(plan.taskTombstones) }],
    pomodoro_logs: [{ key: "logUpserts", sent: (plan) => ids(plan.logUpserts, (log) => log.id) }, { key: "logTombstones", sent: (plan) => tombstoneIds(plan.logTombstones) }],
    habits: [{ key: "habitUpserts", sent: (plan) => valueIds(plan.habitUpserts) }, { key: "habitTombstones", sent: (plan) => tombstoneIds(plan.habitTombstones) }],
    habit_completions: [{ key: "habitCompletionUpserts", sent: (plan) => ids(plan.habitCompletionUpserts, (row) => row.id) }, { key: "habitCompletionTombstones", sent: (plan) => tombstoneIds(plan.habitCompletionTombstones) }],
    todos: [{ key: "todoUpserts", sent: (plan) => valueIds(plan.todoUpserts) }, { key: "todoTombstones", sent: (plan) => tombstoneIds(plan.todoTombstones) }],
    todo_completions: [{ key: "todoCompletionUpserts", sent: (plan) => ids(plan.todoCompletionUpserts, (row) => row.id) }, { key: "todoCompletionTombstones", sent: (plan) => tombstoneIds(plan.todoCompletionTombstones) }],
    settings: [{ key: "settings", sent: (plan) => (plan.settings ? [undefined] : []), singleton: true }],
    timer_state: [{ key: "timerState", sent: (plan) => (plan.timerState ? [undefined] : []), singleton: true }],
    pm_project: [{ key: "pmState", sent: (plan) => Object.keys(plan.pmState?.value?.projects ?? {}) }],
    pm_task: [{ key: "pmState", sent: (plan) => Object.keys(plan.pmState?.value?.tasks ?? {}) }],
    pm_state: [{ key: "pmState", sent: (plan) => (plan.pmState ? [undefined] : []), singleton: true }],
    pet_profiles: [{ key: "petProfile", sent: (plan) => (plan.petProfile ? [plan.petProfile.value.id] : []) }, { key: "petProfileTombstone", sent: (plan) => (plan.petProfileTombstone ? [plan.petProfileTombstone.id] : []) }],
    pet_activity_records: [{ key: "petActivityUpserts", sent: (plan) => valueIds(plan.petActivityUpserts) }, { key: "petActivityTombstones", sent: (plan) => tombstoneIds(plan.petActivityTombstones) }],
    pet_schedule_items: [{ key: "petScheduleUpserts", sent: (plan) => valueIds(plan.petScheduleUpserts) }, { key: "petScheduleTombstones", sent: (plan) => tombstoneIds(plan.petScheduleTombstones) }],
    pet_nap_records: [{ key: "petNapUpserts", sent: (plan) => valueIds(plan.petNapUpserts) }, { key: "petNapTombstones", sent: (plan) => tombstoneIds(plan.petNapTombstones) }],
    pet_weight_entries: [{ key: "petWeightUpserts", sent: (plan) => valueIds(plan.petWeightUpserts) }, { key: "petWeightTombstones", sent: (plan) => tombstoneIds(plan.petWeightTombstones) }],
    pet_training_skills: [{ key: "petTrainingSkillUpserts", sent: (plan) => valueIds(plan.petTrainingSkillUpserts) }, { key: "petTrainingSkillTombstones", sent: (plan) => tombstoneIds(plan.petTrainingSkillTombstones) }],
    pet_fixations: [{ key: "petFixationUpserts", sent: (plan) => valueIds(plan.petFixationUpserts) }, { key: "petFixationTombstones", sent: (plan) => tombstoneIds(plan.petFixationTombstones) }],
    pet_notable_events: [{ key: "petNotableEventUpserts", sent: (plan) => valueIds(plan.petNotableEventUpserts) }, { key: "petNotableEventTombstones", sent: (plan) => tombstoneIds(plan.petNotableEventTombstones) }],
    goal_trackers: [{ key: "goalTrackerUpserts", sent: (plan) => valueIds(plan.goalTrackerUpserts) }, { key: "goalTrackerTombstones", sent: (plan) => tombstoneIds(plan.goalTrackerTombstones) }],
    goals: [{ key: "goalUpserts", sent: (plan) => valueIds(plan.goalUpserts) }, { key: "goalTombstones", sent: (plan) => tombstoneIds(plan.goalTombstones) }],
    goal_check_ins: [{ key: "goalCheckInUpserts", sent: (plan) => valueIds(plan.goalCheckInUpserts) }, { key: "goalCheckInTombstones", sent: (plan) => tombstoneIds(plan.goalCheckInTombstones) }],
    energy_sessions: [{ key: "energyUpserts", sent: (plan) => ids(plan.energyUpserts, (row) => row.value.work_window_id) }],
};

/**
 * Parses the `apply_staged_sync` response into a `PushOutcome`. Anything other
 * than the exact `{ rejected_older: [{ entity, id }], failed: [{ entity, id,
 * reason }] }` shape, an unknown entity, or an id the plan never sent throws: a
 * malformed response is a transport error, never "everything was accepted".
 */
export function parsePushOutcome(data: unknown, plan: PushPlan): PushOutcome {
    const malformed = (detail: string): never => {
        throw new Error(`apply_staged_sync returned a malformed response: ${detail}`);
    };
    if (!isRecord(data)) return malformed("not an object");
    const { rejected_older: rejectedOlder, failed } = data;
    if (!Array.isArray(rejectedOlder)) return malformed("rejected_older is not a list");
    if (!Array.isArray(failed)) return malformed("failed is not a list");
    const keysFor = (item: unknown, list: string): { keys: AcknowledgedEntity[]; id: string } => {
        if (!isRecord(item) || typeof item.entity !== "string" || typeof item.id !== "string") {
            return malformed(`${list} item is not { entity, id }`);
        }
        const lists = Object.prototype.hasOwnProperty.call(PUSH_OUTCOME_ENTITIES, item.entity)
            ? PUSH_OUTCOME_ENTITIES[item.entity]
            : undefined;
        if (!lists) return malformed(`unknown entity ${JSON.stringify(item.entity)}`);
        const id = item.id;
        const keys = lists
            .filter(({ sent, singleton }) => {
                const sentIds = sent(plan);
                return singleton ? sentIds.length > 0 : sentIds.includes(id);
            })
            .map(({ key }) => key);
        if (keys.length === 0) return malformed(`${item.entity} ${JSON.stringify(id)} was not sent`);
        return { keys, id };
    };
    const outcome: PushOutcome = { rejectedOlder: [], failed: [] };
    for (const item of rejectedOlder) {
        const { keys, id } = keysFor(item, "rejected_older");
        for (const entity of keys) outcome.rejectedOlder.push({ entity, id });
    }
    for (const item of failed) {
        const { keys, id } = keysFor(item, "failed");
        const reason = (item as JsonRecord).reason;
        if (typeof reason !== "string") return malformed("failed item has no reason");
        for (const entity of keys) outcome.failed.push({ entity, id, reason });
    }
    return outcome;
}

/** Last pulled stored data, Edit time and deletion time of one Project or Task. */
interface PmBaselineRow {
    data: unknown;
    updatedAt: string;
    deletedAt: string | null;
}

/** Normalizes a value the way jsonb stores it, so key order is irrelevant. */
function jsonbCanonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((item) => item === undefined ? null : jsonbCanonical(item));
    if (isRecord(value)) {
        return Object.fromEntries(Object.keys(value).sort()
            .filter((key) => value[key] !== undefined)
            .map((key) => [key, jsonbCanonical(value[key])]));
    }
    return value;
}

function jsonbEqual(left: unknown, right: unknown): boolean {
    return JSON.stringify(jsonbCanonical(left)) === JSON.stringify(jsonbCanonical(right));
}

/**
 * Authenticated, paginated remote transport used only by the sync coordinator.
 * It no longer owns per-interaction application state: `pull` returns a complete
 * versioned snapshot, timer completions replay through the existing CAS RPCs,
 * ordinary staged changes push through `apply_staged_sync`, and expired
 * sessions refresh explicitly. Every method verifies that the current session
 * belongs to `expectedOwnerId` before touching any table.
 */
export class SupabaseDataAccess implements SyncRemote {
    private readonly client: SupabaseClient;
    /** Last pulled Project Manager records (data and times), per owner id. */
    private readonly pmBaselines = new Map<string, {
        projects: Record<string, PmBaselineRow>;
        tasks: Record<string, PmBaselineRow>;
    }>();

    constructor(client: SupabaseClient) {
        this.client = client;
    }

    /**
     * Every failing response and every transport-level failure funnels through
     * here so callers can act on the error class instead of the message text.
     * `status` is the HTTP status of the response that failed; omit it for
     * locally raised validation errors, which are permanent by definition.
     */
    private fail(table: string, error: unknown, status?: number, authRequest = false): never {
        const message = errorMessage(error);
        const parts: string[] = [];
        if (isRecord(error)) {
            if (typeof error.code === "string" && error.code) parts.push(`code=${error.code}`);
            if (typeof error.details === "string" && error.details) parts.push(`details=${error.details}`);
            if (typeof error.hint === "string" && error.hint) parts.push(`hint=${error.hint}`);
        }
        const suffix = parts.length ? ` (${parts.join(", ")})` : "";
        const formatted = `Supabase ${table} query failed: ${message}${suffix}`;
        // Nothing reached the server: offline, dropped, or cancelled at the
        // 20 s limit. The sync layer retries these instead of showing failure.
        const networkKind = transportFailureKind(error, status, authRequest);
        if (networkKind) throw new DataAccessNetworkError(networkKind, formatted, error);
        const code = errorCode(error);
        // PGRST303 also covers other JWT claim failures, so only the issued-in-
        // the-future response is eligible for a short timing retry.
        if (code === "PGRST303" && /jwt issued at future/i.test(message)) {
            throw new DataAccessJwtTimingError(formatted);
        }
        // An expired login token is recoverable by one session refresh.
        if ((code === "PGRST303" && /jwt expired/i.test(message)) || code === "PGRST301" || status === 401) {
            throw new DataAccessAuthError("DATA_ACCESS_TOKEN_EXPIRED", formatted);
        }
        throw new Error(formatted);
    }

    /**
     * The session is the transport's auth source; `expectedOwnerId` is a
     * verification value, never forwarded to an RPC/DML owner input. A missing
     * session (even without an SDK error) and an owner mismatch are both hard
     * auth failures the coordinator must surface or retry. A connection
     * problem while reading it is a network failure, not a reason to sign in.
     */
    private async requireSessionOwner(expectedOwnerId: string): Promise<string> {
        const { data, error } = await this.client.auth.getSession();
        if (error) this.fail("auth", error, errorStatus(error), true);
        const id = data.session?.user?.id;
        if (!id) throw new DataAccessAuthError("DATA_ACCESS_NO_SESSION");
        if (id !== expectedOwnerId) throw new DataAccessAuthError("DATA_ACCESS_OWNER_MISMATCH");
        return id;
    }

    private async page(table: string, ownerId: string, order: Array<{ column: string; ascending?: boolean }>): Promise<any[]> {
        const rows: any[] = [];
        for (let from = 0; ; from += PAGE_SIZE) {
            let query: any = this.client.from(table).select("*").eq("owner_id", ownerId);
            for (const item of order) query = query.order(item.column, { ascending: item.ascending ?? true });
            const response = await query.range(from, from + PAGE_SIZE - 1);
            if (response.error) this.fail(table, response.error, response.status);
            const chunk = response.data ?? [];
            rows.push(...chunk.map((row: JsonRecord) => canonicalizeRow(table, row)));
            if (chunk.length < PAGE_SIZE) return rows;
        }
    }

    private validateTask(row: any): Task {
        if (
            !row ||
            typeof row.id !== "string" ||
            typeof row.name !== "string" ||
            typeof row.created_at !== "string" ||
            typeof row.updated_at !== "string"
        ) {
            this.fail("tasks", new Error(`invalid task row for ${row?.id ?? "unknown"}`));
        }
        return {
            id: row.id, name: row.name, target_pomodoros: Number(row.target_pomodoros), completed_pomodoros: Number(row.completed_pomodoros),
            created_at: row.created_at, completed_at: row.completed_at ?? null, break_skips: Number(row.break_skips), archived: Boolean(row.archived),
        };
    }

    private validateLog(row: any): PomodoroLogEntry {
        if (!row || typeof row.id !== "string" || typeof row.task_id !== "string" || typeof row.finished_at !== "string") {
            this.fail("pomodoro_logs", new Error(`invalid log row for ${row?.id ?? "unknown"}`));
        }
        return {
            id: row.id, task_id: row.task_id, duration_minutes: Number(row.duration_minutes), finished_at: row.finished_at,
            was_break: Boolean(row.was_break), break_skipped: Boolean(row.break_skipped),
            work_window_id: typeof row.work_window_id === "string" ? row.work_window_id : null,
        };
    }

    private validateHabit(row: any): Habit {
        if (
            !row ||
            typeof row.id !== "string" ||
            typeof row.name !== "string" ||
            typeof row.description !== "string" ||
            typeof row.color !== "string" ||
            !["daily", "weekly", "monthly"].includes(String(row.frequency)) ||
            typeof row.position !== "number" ||
            typeof row.is_archived !== "boolean" ||
            typeof row.created_at !== "string" ||
            typeof row.updated_at !== "string"
        ) {
            this.fail("habits", new Error(`invalid habit row for ${row?.id ?? "unknown"}`));
        }
        return {
            id: row.id,
            name: row.name,
            description: row.description,
            color: row.color,
            frequency: row.frequency,
            position: row.position,
            isArchived: row.is_archived,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }

    private validateHabitCompletion(row: any): HabitCompletion {
        if (
            !row ||
            typeof row.id !== "string" ||
            typeof row.habit_id !== "string" ||
            typeof row.bucket !== "string" ||
            typeof row.created_at !== "string" ||
            typeof row.updated_at !== "string"
        ) {
            this.fail("habit_completions", new Error(`invalid completion row for ${row?.id ?? "unknown"}`));
        }
        return {
            id: row.id,
            habitId: row.habit_id,
            bucket: row.bucket,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }

    private validateTodo(row: any): Todo {
        if (
            !row || typeof row.id !== "string" || typeof row.title !== "string" ||
            (row.description !== undefined && typeof row.description !== "string") ||
            (row.rule !== null && !isValidRule(row.rule as TodoRule)) ||
            (row.due_date !== null && typeof row.due_date !== "string") ||
            (row.estimate !== undefined && typeof row.estimate !== "number") ||
            (row.current_task_id !== undefined && row.current_task_id !== null && typeof row.current_task_id !== "string") ||
            typeof row.position !== "number" || typeof row.is_archived !== "boolean" ||
            typeof row.created_at !== "string" || typeof row.updated_at !== "string"
        ) {
            this.fail("todos", new Error(`invalid to-do row for ${row?.id ?? "unknown"}`));
        }
        return {
            id: row.id, title: row.title, description: row.description?.trim() ?? "", rule: clone(row.rule), dueDate: row.due_date,
            estimate: Number.isFinite(row.estimate) ? Math.max(1, Math.trunc(row.estimate)) : 1,
            currentTaskId: typeof row.current_task_id === "string" ? row.current_task_id : null,
            position: row.position, isArchived: row.is_archived,
            createdAt: row.created_at, updatedAt: row.updated_at,
        };
    }

    private validateTodoCompletion(row: any): TodoCompletion {
        if (!row || typeof row.id !== "string" || typeof row.todo_id !== "string" || typeof row.bucket !== "string" ||
            typeof row.created_at !== "string" || typeof row.updated_at !== "string") {
            this.fail("todo_completions", new Error(`invalid to-do completion row for ${row?.id ?? "unknown"}`));
        }
        return { id: row.id, todoId: row.todo_id, bucket: row.bucket, createdAt: row.created_at, updatedAt: row.updated_at };
    }

    private validPetBase(table: string, row: any): void {
        if (!row || typeof row.id !== "string" || typeof row.created_at !== "string" || typeof row.updated_at !== "string") {
            this.fail(table, new Error(`invalid row for ${row?.id ?? "unknown"}`));
        }
    }

    private validatePetActivity(row: any): PetActivityRecord {
        this.validPetBase("pet_activity_records", row);
        const durationMissing = row.duration_minutes === null || row.duration_minutes === undefined;
        const skillIdsMissing = row.skill_ids === null || row.skill_ids === undefined;
        const scheduleItemMissing = row.schedule_item_id === null || row.schedule_item_id === undefined;
        const occurrenceMissing = row.schedule_occurrence_start === null || row.schedule_occurrence_start === undefined;
        if (!["potty", "training", "playtime", "feeding"].includes(row.activity_type) || typeof row.occurred_at !== "string" ||
            (!durationMissing && (typeof row.duration_minutes !== "number" || row.duration_minutes < 0)) ||
            (!skillIdsMissing && (!Array.isArray(row.skill_ids) || !row.skill_ids.every((id: unknown) => typeof id === "string"))) ||
            scheduleItemMissing !== occurrenceMissing ||
            (!scheduleItemMissing && (typeof row.schedule_item_id !== "string" || !row.schedule_item_id ||
                typeof row.schedule_occurrence_start !== "string" || Number.isNaN(Date.parse(row.schedule_occurrence_start))))) {
            this.fail("pet_activity_records", new Error(`invalid row for ${row.id}`));
        }
        return {
            id: row.id,
            activityType: row.activity_type,
            timestamp: row.occurred_at,
            ...(durationMissing ? {} : { durationMinutes: row.duration_minutes }),
            ...(skillIdsMissing || row.skill_ids.length === 0 ? {} : { skillIds: [...row.skill_ids] }),
            ...(scheduleItemMissing ? {} : { scheduleItemId: row.schedule_item_id, scheduleOccurrenceStart: row.schedule_occurrence_start }),
            createdAt: row.created_at,
        };
    }
    private validatePetProfile(row: any): PetProfile {
        this.validPetBase("pet_profiles", row);
        if (typeof row.name !== "string" || typeof row.birth_date !== "string") this.fail("pet_profiles", new Error(`invalid row for ${row.id}`));
        return { id: row.id, name: row.name, birthDate: row.birth_date, createdAt: row.created_at, updatedAt: row.updated_at };
    }
    private validatePetSchedule(row: any): PetScheduleItem {
        this.validPetBase("pet_schedule_items", row);
        const recurrence = row.recurrence;
        const durationMissing = row.duration_minutes === null || row.duration_minutes === undefined;
        const validRecurrence = isRecord(recurrence) && ((recurrence.mode === "fixed-time" && typeof recurrence.time === "string" && typeof recurrence.startMinutes === "number" && typeof recurrence.endMinutes === "number") ||
            (recurrence.mode === "interval" && typeof recurrence.minMinutes === "number" && typeof recurrence.maxMinutes === "number"));
        if (!["potty", "training", "playtime", "feeding"].includes(row.activity_type) || typeof row.label !== "string" ||
            !["fixed", "flexible"].includes(row.flexibility) || typeof row.priority !== "number" || typeof row.is_active !== "boolean" || !validRecurrence ||
            (!durationMissing && (!Number.isInteger(row.duration_minutes) || row.duration_minutes < 1 || row.duration_minutes > 240))) this.fail("pet_schedule_items", new Error(`invalid row for ${row.id}`));
        return { id: row.id, activityType: row.activity_type, label: row.label, flexibility: row.flexibility, priority: row.priority, recurrence: clone(recurrence) as unknown as PetScheduleItem["recurrence"], isActive: row.is_active, ...(durationMissing ? {} : { durationMinutes: row.duration_minutes }), createdAt: row.created_at, updatedAt: row.updated_at };
    }
    private validatePetNap(row: any): PetNapRecord {
        this.validPetBase("pet_nap_records", row);
        if (typeof row.started_at !== "string" || (row.ended_at !== null && typeof row.ended_at !== "string")) this.fail("pet_nap_records", new Error(`invalid row for ${row.id}`));
        return { id: row.id, start: row.started_at, end: row.ended_at, createdAt: row.created_at, updatedAt: row.updated_at };
    }
    private validateEnergy(row: any): EnergyEntry | null {
        if (!isRecord(row)) return null;
        const value = { work_window_id: row.work_window_id, energy: row.energy ?? null, clarity: row.clarity ?? null,
            caffeine: row.caffeine,
            energy_carried: row.energy_carried === undefined ? false : row.energy_carried,
            clarity_carried: row.clarity_carried === undefined ? false : row.clarity_carried,
            created_at: row.created_at, updated_at: row.updated_at };
        if (typeof value.work_window_id !== "string" || !value.work_window_id ||
            !isEnergyRating(value.energy) || !isEnergyRating(value.clarity) ||
            typeof value.caffeine !== "boolean" || typeof value.energy_carried !== "boolean" ||
            typeof value.clarity_carried !== "boolean" || typeof value.created_at !== "string" ||
            typeof value.updated_at !== "string") return null;
        return { work_window_id: value.work_window_id, energy: value.energy, clarity: value.clarity,
            caffeine: value.caffeine, energy_carried: value.energy_carried, clarity_carried: value.clarity_carried,
            created_at: value.created_at, updated_at: value.updated_at };
    }

    private validatePetWeight(row: any): PetWeightEntry {
        this.validPetBase("pet_weight_entries", row);
        if (typeof row.measured_at !== "string" || typeof row.weight !== "number" || !Number.isFinite(row.weight)) this.fail("pet_weight_entries", new Error(`invalid row for ${row.id}`));
        return { id: row.id, timestamp: row.measured_at, weight: row.weight, createdAt: row.created_at, updatedAt: row.updated_at };
    }
    private validatePetTrainingSkill(row: any): PetTrainingSkill {
        this.validPetBase("pet_training_skills", row);
        if (typeof row.label !== "string" || typeof row.notes !== "string" || !["introduced", "progressing", "reliable"].includes(row.status) || (row.resolved_at !== null && typeof row.resolved_at !== "string")) this.fail("pet_training_skills", new Error(`invalid row for ${row.id}`));
        return { id: row.id, label: row.label, notes: row.notes, status: row.status, resolvedAt: row.resolved_at, createdAt: row.created_at, updatedAt: row.updated_at };
    }
    private validatePetFixation(row: any): PetFixation {
        this.validPetBase("pet_fixations", row);
        if (typeof row.label !== "string" || typeof row.notes !== "string" || typeof row.resolution_note !== "string" || (row.resolved_at !== null && typeof row.resolved_at !== "string")) this.fail("pet_fixations", new Error(`invalid row for ${row.id}`));
        return { id: row.id, label: row.label, notes: row.notes, resolvedAt: row.resolved_at, resolutionNote: row.resolution_note, createdAt: row.created_at, updatedAt: row.updated_at };
    }
    private validatePetNotableEvent(row: any): PetNotableEvent {
        this.validPetBase("pet_notable_events", row);
        if (typeof row.title !== "string" || typeof row.notes !== "string" || typeof row.occurred_at !== "string") this.fail("pet_notable_events", new Error(`invalid row for ${row.id}`));
        return { id: row.id, title: row.title, notes: row.notes, timestamp: row.occurred_at, createdAt: row.created_at, updatedAt: row.updated_at };
    }

    private validateGoalTracker(row: any): GoalTracker {
        const value = { id: row.id, name: row.name, purpose: row.purpose, projectId: row.project_id, cadence: row.cadence, cadenceAnchorAt: row.cadence_anchor_at, color: row.color, sortOrder: row.sort_order, isArchived: row.is_archived, lastBuiltPeriodStart: row.last_built_period_start, createdAt: row.created_at, updatedAt: row.updated_at };
        if (!isGoalTracker(value)) this.fail("goal_trackers", new Error(`invalid row for ${row.id}`));
        return clone(value);
    }
    private validateGoal(row: any): Goal {
        const mode = row.project_link_mode;
        const projectLink = mode === "project" || row.project_id !== null
            ? { mode, projectId: row.project_id }
            : { mode };
        const value = { id: row.id, trackerId: row.tracker_id, title: row.title, notes: row.notes, projectLink, metric: row.metric, lifecycle: row.lifecycle, achievedAt: row.achieved_at, droppedAt: row.dropped_at, sortOrder: row.sort_order, createdAt: row.created_at, updatedAt: row.updated_at };
        if (!isGoal(value)) this.fail("goals", new Error(`invalid row for ${row.id}`));
        return clone(value);
    }
    private validateGoalCheckIn(row: any): GoalCheckIn {
        const value = { id: row.id, goalId: row.goal_id, periodStart: row.period_start, did: row.did, current: row.current, planned: row.planned, statusPill: row.status_pill, missReason: row.miss_reason, isFocus: row.is_focus, evidenceTaskIds: row.evidence_task_ids, createdAt: row.created_at, updatedAt: row.updated_at };
        if (!isGoalCheckIn(value)) this.fail("goal_check_ins", new Error(`invalid row for ${row.id}`));
        return clone(value);
    }

    private validateTimer(value: unknown): ActiveTimer | null {
        if (value === null || value === undefined) return null;
        if (!isRecord(value) || typeof value.task_id !== "string" || typeof value.started_at !== "string" || typeof value.ends_at !== "string" || !["Work", "ShortBreak", "LongBreak"].includes(String(value.kind))) {
            this.fail("timer_state", new Error("invalid timer JSON"));
        }
        return clone(value) as unknown as ActiveTimer;
    }

    private validateTimerSlice(raw: unknown): TimerStateSlice {
        if (!isRecord(raw)) this.fail("timer_state", new Error("invalid timer JSON"));
        return {
            active_task: typeof raw.active_task === "string" ? raw.active_task : null,
            current_cycle_pomodoros: typeof raw.current_cycle_pomodoros === "number" ? raw.current_cycle_pomodoros : 0,
            timer: this.validateTimer(raw.timer ?? null),
        };
    }

    // ---- SyncRemote transport ---------------------------------------------

    async pull(expectedOwnerId: string): Promise<SyncSnapshot> {
        const ownerId = await this.requireSessionOwner(expectedOwnerId);

        const [taskRows, logRows, habitRows, completionRows, todoRows, todoCompletionRows, settingsResponse, timerResponse, pmResponse, pmProjects, pmTasks,
            petActivityRows, petProfileRows, petScheduleRows, petNapRows, petWeightRows, petTrainingRows, petFixationRows, petEventRows, goalTrackerRows, goalRows, goalCheckInRows, energyRows] = await Promise.all([
            this.page("tasks", ownerId, [{ column: "id" }]),
            this.page("pomodoro_logs", ownerId, [{ column: "finished_at" }, { column: "id" }]),
            this.page("habits", ownerId, [{ column: "id" }]),
            this.page("habit_completions", ownerId, [{ column: "habit_id" }, { column: "bucket" }, { column: "id" }]),
            this.page("todos", ownerId, [{ column: "id" }]),
            this.page("todo_completions", ownerId, [{ column: "todo_id" }, { column: "bucket" }, { column: "id" }]),
            this.client.from("settings").select("data, updated_at").eq("owner_id", ownerId).maybeSingle(),
            this.client.from("timer_state").select("data, completed, updated_at").eq("owner_id", ownerId).maybeSingle(),
            this.client.from("pm_state").select("data, updated_at").eq("owner_id", ownerId).maybeSingle(),
            this.page("pm_projects", ownerId, [{ column: "id" }]),
            this.page("pm_tasks", ownerId, [{ column: "id" }]),
            this.page("pet_activity_records", ownerId, [{ column: "id" }]),
            this.page("pet_profiles", ownerId, [{ column: "id" }]),
            this.page("pet_schedule_items", ownerId, [{ column: "id" }]),
            this.page("pet_nap_records", ownerId, [{ column: "id" }]),
            this.page("pet_weight_entries", ownerId, [{ column: "id" }]),
            this.page("pet_training_skills", ownerId, [{ column: "id" }]),
            this.page("pet_fixations", ownerId, [{ column: "id" }]),
            this.page("pet_notable_events", ownerId, [{ column: "id" }]),
            this.page("goal_trackers", ownerId, [{ column: "id" }]),
            this.page("goals", ownerId, [{ column: "id" }]),
            this.page("goal_check_ins", ownerId, [{ column: "id" }]),
            this.page("energy_sessions", ownerId, [{ column: "work_window_id" }]),
        ]);
        if (settingsResponse.error) this.fail("settings", settingsResponse.error, settingsResponse.status);
        if (timerResponse.error) this.fail("timer_state", timerResponse.error, timerResponse.status);
        if (pmResponse.error) this.fail("pm_state", pmResponse.error, pmResponse.status);

        // Canonicalize the singleton rows (settings / timer / PM) exactly like
        // the paged tables, before `updated_at` is read or any JSONB value is
        // parsed. JSONB contents themselves are untouched.
        if (isRecord(settingsResponse.data)) settingsResponse.data = canonicalizeRow("settings", settingsResponse.data) as typeof settingsResponse.data;
        if (isRecord(timerResponse.data)) timerResponse.data = canonicalizeRow("timer_state", timerResponse.data) as typeof timerResponse.data;
        if (isRecord(pmResponse.data)) pmResponse.data = canonicalizeRow("pm_state", pmResponse.data) as typeof pmResponse.data;

        const tasks: SyncSnapshot["tasks"] = {};
        for (const row of taskRows) {
            const task = this.validateTask(row);
            tasks[row.id] = { value: task, updatedAt: row.updated_at };
        }

        const logs: SyncSnapshot["logs"] = {};
        for (const row of logRows) {
            const log = this.validateLog(row);
            logs[row.id] = log;
        }

        const habits: SyncSnapshot["habits"] = {};
        for (const row of habitRows) {
            const habit = this.validateHabit(row);
            habits[row.id] = { value: habit, updatedAt: row.updated_at };
        }

        const habitCompletions: SyncSnapshot["habitCompletions"] = {};
        for (const row of completionRows) {
            const completion = this.validateHabitCompletion(row);
            habitCompletions[row.id] = completion;
        }

        const todos: SyncSnapshot["todos"] = {};
        for (const row of todoRows) {
            const todo = this.validateTodo(row);
            todos[row.id] = { value: todo, updatedAt: row.updated_at };
        }
        const todoCompletions: SyncSnapshot["todoCompletions"] = {};
        for (const row of todoCompletionRows) {
            const completion = this.validateTodoCompletion(row);
            todoCompletions[row.id] = completion;
        }

        const settingsData = settingsResponse.data?.data;
        const parsedSettings = settingsData === undefined ? null : parsePersistedSettings(settingsData);
        if (settingsData !== undefined && parsedSettings === null) {
            this.fail("settings", new Error(`invalid settings row for ${ownerId}`));
        }
        const timerData = timerResponse.data?.data;
        const timerSlice = timerResponse.data ? this.validateTimerSlice(timerData) : null;
        const pmData = pmResponse.data?.data;
        if (pmData !== undefined && !isRecord(pmData)) {
            this.fail("pm_state", new Error(`invalid PM row for ${ownerId}`));
        }
        // Until staging tracks individual items, use the latest Edit time for the document.
        let pmUpdatedAt = pmResponse.data?.updated_at ?? null;
        const liveItems = (rows: Array<{ id: string; data: any; updated_at: string; deleted_at: string | null }>) => {
            const live = rows.filter(row => row.deleted_at === null);
            for (const row of live) {
                if (!pmUpdatedAt || compareTimestamps(row.updated_at, pmUpdatedAt) > 0) pmUpdatedAt = row.updated_at;
            }
            return Object.fromEntries(live.map(row => [row.id, clone(row.data)]));
        };
        const projects = liveItems(pmProjects);
        const liveTasks = liveItems(pmTasks);
        const baselineRows = (rows: Array<{ id: string; data: unknown; updated_at: string; deleted_at: string | null }>) =>
            Object.fromEntries(rows.map(row => [row.id, {
                data: clone(row.data),
                updatedAt: row.updated_at,
                deletedAt: row.deleted_at ?? null,
            }]));
        this.pmBaselines.set(ownerId, {
            projects: baselineRows(pmProjects),
            tasks: baselineRows(pmTasks),
        });
        const versionedMap = <T>(rows: any[], validate: (row: any) => T): Record<string, { value: T; updatedAt: string }> =>
            Object.fromEntries(rows.map((row) => [row.id, { value: validate(row), updatedAt: row.updated_at }]));
        const energyEntries: SyncSnapshot["energyEntries"] = Object.fromEntries(energyRows.flatMap(row => {
            const entry = this.validateEnergy(row);
            return entry ? [[entry.work_window_id, { value: entry, updatedAt: entry.updated_at }]] : [];
        }));
        const profileRow = petProfileRows[0];

        // Absent singleton rows stay `{ value: null, updatedAt: null }` so the
        // merge engine can distinguish "never existed" from default app values.
        const snapshot: SyncSnapshot = {
            goalTrackers: versionedMap(goalTrackerRows, (row) => this.validateGoalTracker(row)),
            goalTrackerUpdatedAt: {}, goalTrackerTombstones: {},
            goals: versionedMap(goalRows, (row) => this.validateGoal(row)),
            goalUpdatedAt: {}, goalTombstones: {},
            goalCheckIns: versionedMap(goalCheckInRows, (row) => this.validateGoalCheckIn(row)),
            goalCheckInUpdatedAt: {}, goalCheckInTombstones: {},
            tasks,
            logs,
            habits,
            habitCompletions,
            todos,
            todoCompletions,
            settings: {
                value: settingsResponse.data ? clone(parsedSettings) : null,
                updatedAt: settingsResponse.data?.updated_at ?? null,
            },
            timerState: {
                value: timerSlice,
                updatedAt: timerResponse.data?.updated_at ?? null,
                completed: Boolean(timerResponse.data?.completed ?? false),
            },
            pmState: {
                value: pmUpdatedAt ? { projects, tasks: liveTasks, meta: clone(pmData?.meta ?? {}) } : null,
                updatedAt: pmUpdatedAt,
            },
            petActivityRecords: versionedMap(petActivityRows, (row) => this.validatePetActivity(row)),
            petProfile: profileRow ? { value: this.validatePetProfile(profileRow), updatedAt: profileRow.updated_at } : { value: null, updatedAt: null },
            petScheduleItems: versionedMap(petScheduleRows, (row) => this.validatePetSchedule(row)),
            petNapRecords: versionedMap(petNapRows, (row) => this.validatePetNap(row)),
            energyEntries,
            petWeightEntries: versionedMap(petWeightRows, (row) => this.validatePetWeight(row)),
            petTrainingSkills: versionedMap(petTrainingRows, (row) => this.validatePetTrainingSkill(row)),
            petFixations: versionedMap(petFixationRows, (row) => this.validatePetFixation(row)),
            petNotableEvents: versionedMap(petEventRows, (row) => this.validatePetNotableEvent(row)),
        };
        return clone(snapshot);
    }

    /**
     * Prepares a local-only timer generation for its later CAS replay: persists
     * only the timer slice through the `persist_transition` signature with
     * `p_timer_new_generation=true`, which also resets the server-side
     * completion guard to false. The client completion timestamp LWW-gates the
     * upsert so the install can never overwrite a timer row another tab started
     * after this client's pull.
     */
    async installTimerGeneration(expectedOwnerId: string, entry: PendingTimerCompletion): Promise<void> {
        await this.requireSessionOwner(expectedOwnerId);
        const response = await this.client.rpc("persist_transition", {
            p_tasks: null,
            p_logs: null,
            p_settings: null,
            p_timer_data: clone(entry.expectedTimerState),
            p_timer_new_generation: true,
            p_timer_updated_at: entry.completedAt,
        });
        if (response.error) this.fail("persist_transition", response.error, response.status);
    }

    private async completeTimerRpc(ownerId: string, entry: PendingTimerCompletion): Promise<boolean> {
        // The journal's exact expected timer, result timer slice, client-ID
        // log, and changed task map to the unchanged complete_timer signature.
        // The task row carries the client-authored completion timestamp so the
        // server's LWW gate can reject the write when another client updated
        // the task after the local completion was journaled (a delayed offline
        // completion must never erase a newer rename/target/archive edit).
        const payload = completionRpcPayload(entry);
        const response = await this.client.rpc("complete_timer", {
            p_expected_timer: payload.p_expected_timer,
            p_timer_data: payload.p_timer_data,
            p_log: payload.p_log,
            p_task: payload.p_task ? taskRow(ownerId, payload.p_task, entry.completedAt) : null,
        });
        if (response.error) this.fail("complete_timer", response.error, response.status);
        return response.data?.[0]?.applied === true;
    }

    /**
     * Replays one journaled completion through the CAS. Returns the RPC's
     * boolean `applied` result so the coordinator can run the winner or loser
     * reconciliation.
     */
    async completeTimer(expectedOwnerId: string, entry: PendingTimerCompletion): Promise<boolean> {
        const ownerId = await this.requireSessionOwner(expectedOwnerId);
        return this.completeTimerRpc(ownerId, entry);
    }

    /**
     * Sends one staged Cadence change through `apply_goal_cadence_edit`, which
     * writes the tracker, its Check-in moves and deletes and the Built period
     * reset in one transaction, or nothing when the server's Check-ins no
     * longer match the reviewed set (F-006).
     */
    async applyGoalCadenceEdit(expectedOwnerId: string, request: GoalCadenceEditRequest): Promise<GoalCadenceEditOutcome> {
        await this.requireSessionOwner(expectedOwnerId);
        const response = await this.client.rpc("apply_goal_cadence_edit", {
            p_tracker_id: request.trackerId,
            p_cadence: request.cadence,
            p_cadence_anchor_at: request.cadenceAnchorAt,
            p_updated_at: request.updatedAt,
            p_expected_check_ins: request.expectedCheckIns.map(({ id, periodStart, updatedAt }) => ({ id, period_start: periodStart, updated_at: updatedAt })),
            p_check_in_upserts: request.checkInUpserts.map(({ value, updatedAt }) => goalCheckInRow(value, updatedAt)),
            p_check_in_deletes: request.checkInDeletes,
        });
        if (response.error) this.fail("apply_goal_cadence_edit", response.error, response.status);
        const data = response.data as { status?: unknown; tracker_updated_at?: unknown } | null;
        if (data?.status === "stale") return { status: "stale" };
        if (data?.status === "applied" && typeof data.tracker_updated_at === "string") {
            return { status: "applied", trackerUpdatedAt: canonicalTimestamp(data.tracker_updated_at) };
        }
        throw new Error("apply_goal_cadence_edit returned an unexpected result");
    }

    /**
     * Converts a `PushPlan` into `apply_staged_sync` parameter names exactly.
     * Unchanged singletons are sent as null, empty entity arrays are sent as
     * null, and the full wipe is one request (never split across requests).
     * Unresolved completion-derived rows never appear here: `buildPushPlan`
     * already masks them, and the transport adds nothing to the plan. Returns
     * the records the server rejected as older or failed, mapped onto the
     * `AcknowledgedChanges` key of the list each id was sent in.
     */
    async push(expectedOwnerId: string, plan: PushPlan): Promise<PushOutcome> {
        const ownerId = await this.requireSessionOwner(expectedOwnerId);
        // Keep transport tolerant of an older in-memory plan during a rolling
        // frontend update; omitted new-domain arrays are equivalent to empty.
        const todoCompletionUpserts = plan.todoCompletionUpserts ?? [];
        const todoCompletionTombstones = plan.todoCompletionTombstones ?? [];
        const tombstones = (items: Array<{ id: string; deletedAt: string }> | undefined) =>
            items?.length ? items.map(({ id, deletedAt }) => ({ id, deleted_at: deletedAt })) : null;
        const pm = plan.pmState?.value;
        // Transitional until #293 sends per-item changes: the whole document is
        // exploded into upserts and each item is compared with its last pulled
        // stored row. Unchanged items are skipped. A changed item keeps its own
        // Edit time when that beats the stored row, otherwise it carries the
        // document Edit time (some edits, such as a checklist reorder, change an
        // item without a new time). An item that beats neither is a genuinely
        // older local value and is skipped, so it cannot hold back the document.
        const baseline = this.pmBaselines.get(ownerId);
        const documentUpdatedAt = plan.pmState?.updatedAt;
        const isLater = (candidate: string | null | undefined, gate: string): boolean => {
            if (!candidate) return false;
            try {
                return compareTimestamps(candidate, gate) > 0;
            } catch {
                // Let the RPC report malformed per-item timestamps as failed.
                return true;
            }
        };
        const pmSendTime = (kind: "projects" | "tasks", id: string, data: { updatedAt?: string }): string | null | undefined => {
            const own = data.updatedAt ?? documentUpdatedAt;
            const prior = baseline?.[kind][id];
            if (!prior) return own;
            const { deletedAt, updatedAt: priorUpdatedAt } = prior;
            let gate = priorUpdatedAt;
            try {
                if (deletedAt !== null && compareTimestamps(deletedAt, priorUpdatedAt) > 0) gate = deletedAt;
            } catch {
                return own;
            }
            if (jsonbEqual(data, prior.data)) {
                // Unchanged live items are skipped. Unchanged data under a stored
                // deletion returns only with its own later Edit time.
                return deletedAt === null || !isLater(own, gate) ? null : own;
            }
            if (isLater(own, gate)) return own;
            return isLater(documentUpdatedAt, gate) ? documentUpdatedAt : null;
        };
        const pmUpserts = (kind: "projects" | "tasks", items?: Record<string, { updatedAt?: string }>) => {
            const rows = Object.entries(items ?? {}).flatMap(([id, data]) => {
                const updatedAt = pmSendTime(kind, id, data);
                return updatedAt === null ? [] : [{ id, data, updated_at: updatedAt }];
            });
            return rows.length ? rows : null;
        };
        const response = await this.client.rpc("apply_staged_sync", {
            p_task_upserts: plan.taskUpserts.length
                ? plan.taskUpserts.map(({ value, updatedAt }) => taskRow(ownerId, value, updatedAt))
                : null,
            p_task_tombstones: plan.taskTombstones.length
                ? plan.taskTombstones.map(({ id, deletedAt }) => ({ id, deleted_at: deletedAt }))
                : null,
            p_log_upserts: plan.logUpserts.length ? plan.logUpserts.map((log) => ({ ...log })) : null,
            p_log_tombstones: plan.logTombstones.length
                ? plan.logTombstones.map(({ id, deletedAt }) => ({ id, deleted_at: deletedAt }))
                : null,
            p_habit_upserts: plan.habitUpserts.length
                ? plan.habitUpserts.map(({ value, updatedAt }) => habitRow(value, updatedAt))
                : null,
            p_habit_tombstones: plan.habitTombstones.length
                ? plan.habitTombstones.map(({ id, deletedAt }) => ({ id, deleted_at: deletedAt }))
                : null,
            p_habit_completion_upserts: plan.habitCompletionUpserts.length
                ? plan.habitCompletionUpserts.map(habitCompletionRow)
                : null,
            p_habit_completion_tombstones: plan.habitCompletionTombstones.length
                ? plan.habitCompletionTombstones.map(({ id, deletedAt, habitId }) => ({
                      id,
                      deleted_at: deletedAt,
                      ...(habitId !== undefined ? { habit_id: habitId } : {}),
                  }))
                : null,
            p_todo_upserts: plan.todoUpserts.length
                ? plan.todoUpserts.map(({ value, updatedAt }) => todoRow(value, updatedAt))
                : null,
            p_todo_tombstones: plan.todoTombstones.length
                ? plan.todoTombstones.map(({ id, deletedAt }) => ({ id, deleted_at: deletedAt }))
                : null,
            p_todo_completion_upserts: todoCompletionUpserts.length
                ? todoCompletionUpserts.map(todoCompletionRow)
                : null,
            p_todo_completion_tombstones: todoCompletionTombstones.length
                ? todoCompletionTombstones.map(({ id, deletedAt, todoId }) => ({ id, deleted_at: deletedAt, ...(todoId !== undefined ? { todo_id: todoId } : {}) }))
                : null,
            p_pet_activity_upserts: plan.petActivityUpserts?.length ? plan.petActivityUpserts.map(({ value, updatedAt }) => petActivityRow(value, updatedAt)) : null,
            p_pet_activity_tombstones: tombstones(plan.petActivityTombstones),
            p_pet_profile_upsert: plan.petProfile ? petProfileRow(plan.petProfile.value, plan.petProfile.updatedAt) : null,
            p_pet_profile_tombstone: plan.petProfileTombstone ? { id: plan.petProfileTombstone.id, deleted_at: plan.petProfileTombstone.deletedAt } : null,
            p_pet_schedule_upserts: plan.petScheduleUpserts?.length ? plan.petScheduleUpserts.map(({ value, updatedAt }) => petScheduleRow(value, updatedAt)) : null,
            p_pet_schedule_tombstones: tombstones(plan.petScheduleTombstones),
            p_pet_nap_upserts: plan.petNapUpserts?.length ? plan.petNapUpserts.map(({ value, updatedAt }) => petNapRow(value, updatedAt)) : null,
            p_pet_nap_tombstones: tombstones(plan.petNapTombstones),
            p_pet_weight_upserts: plan.petWeightUpserts?.length ? plan.petWeightUpserts.map(({ value, updatedAt }) => petWeightRow(value, updatedAt)) : null,
            p_pet_weight_tombstones: tombstones(plan.petWeightTombstones),
            p_pet_training_skill_upserts: plan.petTrainingSkillUpserts?.length ? plan.petTrainingSkillUpserts.map(({ value, updatedAt }) => petTrainingSkillRow(value, updatedAt)) : null,
            p_pet_training_skill_tombstones: tombstones(plan.petTrainingSkillTombstones),
            p_pet_fixation_upserts: plan.petFixationUpserts?.length ? plan.petFixationUpserts.map(({ value, updatedAt }) => petFixationRow(value, updatedAt)) : null,
            p_pet_fixation_tombstones: tombstones(plan.petFixationTombstones),
            p_pet_notable_event_upserts: plan.petNotableEventUpserts?.length ? plan.petNotableEventUpserts.map(({ value, updatedAt }) => petNotableEventRow(value, updatedAt)) : null,
            p_pet_notable_event_tombstones: tombstones(plan.petNotableEventTombstones),
            p_settings_data: plan.settings?.value ?? null,
            p_settings_updated_at: plan.settings?.updatedAt ?? null,
            p_timer_data: plan.timerState?.value ?? null,
            p_timer_updated_at: plan.timerState?.updatedAt ?? null,
            p_timer_new_generation: plan.timerState?.newGeneration ?? false,
            p_pm_project_upserts: pmUpserts("projects", pm?.projects),
            p_pm_task_upserts: pmUpserts("tasks", pm?.tasks),
            p_pm_project_tombstones: null,
            p_pm_task_tombstones: null,
            p_pm_meta: pm?.meta ?? null,
            p_pm_meta_updated_at: plan.pmState?.updatedAt ?? null,
            p_goal_tracker_upserts: plan.goalTrackerUpserts?.length ? plan.goalTrackerUpserts.map(({ value, updatedAt }) => goalTrackerRow(value, updatedAt)) : null,
            p_goal_tracker_tombstones: tombstones(plan.goalTrackerTombstones),
            p_goal_upserts: plan.goalUpserts?.length ? plan.goalUpserts.map(({ value, updatedAt }) => goalRow(value, updatedAt)) : null,
            p_goal_tombstones: tombstones(plan.goalTombstones),
            p_goal_check_in_upserts: plan.goalCheckInUpserts?.length ? plan.goalCheckInUpserts.map(({ value, updatedAt }) => goalCheckInRow(value, updatedAt)) : null,
            p_goal_check_in_tombstones: tombstones(plan.goalCheckInTombstones),
            p_energy_upserts: plan.energyUpserts?.length ? plan.energyUpserts.map(({ value, updatedAt }) => ({ ...value, updated_at: updatedAt })) : null,
            p_full_wipe: plan.fullWipe,
        });
        if (response.error) this.fail("apply_staged_sync", response.error, response.status);
        return parsePushOutcome(response.data, plan);
    }

    /**
     * Refreshes the GoTrue session explicitly and verifies the refreshed
     * session still belongs to the same owner. A refreshed session belonging to
     * another user must never access or overwrite the original owner's local
     * record, so a mismatch throws instead of returning. A connection problem
     * while refreshing is a network failure: being offline must not look like a
     * refused login.
     */
    async refreshSession(expectedOwnerId: string): Promise<void> {
        const { data, error } = await this.client.auth.refreshSession();
        if (error) {
            const networkKind = transportFailureKind(error, errorStatus(error), true);
            if (networkKind) {
                throw new DataAccessNetworkError(
                    networkKind,
                    `Supabase auth query failed: ${errorMessage(error)}`,
                    error,
                );
            }
            throw new DataAccessAuthError("DATA_ACCESS_REFRESH_FAILED");
        }
        const id = data.session?.user?.id;
        if (!id) {
            throw new DataAccessAuthError("DATA_ACCESS_REFRESH_FAILED");
        }
        if (id !== expectedOwnerId) {
            throw new DataAccessAuthError("DATA_ACCESS_OWNER_MISMATCH");
        }
    }
}
