import type { Goal, GoalCadence, GoalCheckIn, GoalTracker } from "../../state/types";
import type { LocalDateKey } from "../todos/types";
import { addLocalDays, compareLocalDates, localDateFromKey, localDateKey } from "../todos/calendar";
import { normalizeGoalCadence } from "./cadence";
import { isGoalCheckIn, isGoalDateKey } from "./factories";
import {
    firstPeriod,
    goalGrid,
    isCadenceOccurrence,
    monthlyBoundaryKey,
    monthlyBoundaryMonth,
    periodAt,
    periodRangeLabel,
    shiftMonthKey,
    type GoalGridInput,
    type GoalMonthKey,
    type GoalPeriod,
} from "./periods";

/**
 * Changing a Goal tracker's Cadence or Cadence anchor (F-006, ADR 0003).
 *
 * The editor preview and the save both run `planCadenceRemap`, so what the user
 * reviewed is exactly what is written. A plan maps every saved Check-in of the
 * tracker onto the revised Periods; Check-ins before the revised first Period
 * and Check-ins that land in the same Period for one Goal need a decision.
 */

export interface CadenceProposal {
    readonly cadence: GoalCadence;
    readonly cadenceAnchorAt: LocalDateKey;
}

export type BeforeFirstChoice = "move" | "discard";
export type CollisionChoice = { readonly kind: "keep"; readonly checkInId: string } | { readonly kind: "merge" };
export interface CadenceDecisions {
    readonly beforeFirst: Readonly<Record<string, BeforeFirstChoice>>;
    readonly collisions: Readonly<Record<string, CollisionChoice>>;
}
export const NO_CADENCE_DECISIONS: CadenceDecisions = { beforeFirst: {}, collisions: {} };

/** One saved Check-in and where the revised Periods put it. */
export interface CheckInSource {
    readonly checkIn: GoalCheckIn;
    readonly goal: Goal;
    /** The Period on the saved grid that holds this Check-in. */
    readonly originalPeriod: GoalPeriod | null;
    /** The later of the original Period start and the Goal's creation date. */
    readonly mappedFrom: LocalDateKey;
    /** The revised Period containing `mappedFrom`, or `null` before the revised first Period. */
    readonly destination: GoalPeriod | null;
}

export interface CadenceCollision {
    /** Stable id for a decision: Goal id and destination Period start. */
    readonly key: string;
    readonly goal: Goal;
    readonly destination: GoalPeriod;
    /** Candidates in original Period order. */
    readonly candidates: readonly CheckInSource[];
}

export interface CadenceRemapPlan {
    readonly trackerId: string;
    readonly proposal: CadenceProposal;
    readonly grid: GoalGridInput;
    readonly first: GoalPeriod;
    /** True when the proposal equals the saved Cadence and anchor. */
    readonly unchanged: boolean;
    readonly sources: readonly CheckInSource[];
    /** Check-ins that fall before the revised first Period. */
    readonly beforeFirst: readonly CheckInSource[];
    /** Collisions given the current before-first decisions. */
    readonly collisions: readonly CadenceCollision[];
    /** Identifies the saved Check-ins and grid the plan was computed from. */
    readonly sourceSignature: string;
}

export interface CadenceRemapInput {
    readonly tracker: GoalTracker;
    readonly goals: readonly Goal[];
    readonly checkIns: readonly GoalCheckIn[];
    readonly proposal: CadenceProposal;
    readonly decisions?: CadenceDecisions;
}

/** The writes a resolved plan makes. */
export interface CadenceRemapResult {
    readonly upserts: GoalCheckIn[];
    readonly deletes: string[];
}

export class CadenceReviewError extends RangeError {
    constructor(message: string) {
        super(message);
        this.name = "CadenceReviewError";
    }
}

const dateKey = (date: Date): LocalDateKey => {
    const key = localDateKey(date);
    if (!isGoalDateKey(key)) throw new RangeError("Invalid goal date");
    return key;
};
const later = (left: LocalDateKey, right: LocalDateKey): LocalDateKey => left >= right ? left : right;
const sameCadence = (left: GoalCadence, right: GoalCadence) => JSON.stringify(normalizeGoalCadence(left)) === JSON.stringify(normalizeGoalCadence(right));

/** The grid the tracker would have with the proposed Cadence and anchor. */
export function revisedGrid(tracker: GoalTracker, proposal: CadenceProposal): GoalGridInput {
    return { ...goalGrid(tracker), cadence: normalizeGoalCadence(proposal.cadence), cadenceAnchorAt: proposal.cadenceAnchorAt };
}

/** Throws unless the anchor is a valid occurrence of the Cadence. */
export function assertCadenceAnchor(cadence: GoalCadence, anchor: LocalDateKey): void {
    if (!isGoalDateKey(anchor) || !isCadenceOccurrence(cadence, anchor)) {
        throw new RangeError("Cadence anchor must be a cadence occurrence");
    }
}

export interface CadencePreview {
    readonly anchor: LocalDateKey;
    readonly first: GoalPeriod;
    /** `null` when the proposal's first Period starts after today. */
    readonly current: GoalPeriod | null;
}

export function cadencePreview(tracker: GoalTracker, proposal: CadenceProposal, today: LocalDateKey): CadencePreview {
    assertCadenceAnchor(proposal.cadence, proposal.cadenceAnchorAt);
    const grid = revisedGrid(tracker, proposal);
    return { anchor: proposal.cadenceAnchorAt, first: firstPeriod(grid), current: periodAt(grid, today) };
}

/** The nominal month a monthly anchor opens. */
export function anchorMonth(cadence: GoalCadence, anchor: LocalDateKey): GoalMonthKey | null {
    const rule = normalizeGoalCadence(cadence);
    return rule.kind === "monthly-weekday" ? monthlyBoundaryMonth(rule.weekday, anchor) : null;
}

/** The monthly anchor for a starting month, under the existing boundary rule. */
export function monthlyAnchor(cadence: GoalCadence, monthKey: GoalMonthKey): LocalDateKey {
    const rule = normalizeGoalCadence(cadence);
    if (rule.kind !== "monthly-weekday") throw new RangeError("Monthly anchors need a monthly-weekday Cadence");
    return monthlyBoundaryKey(rule.weekday, monthKey);
}

/**
 * Moves the anchor by whole Periods. Returns `null` when the result is outside
 * the supported dates.
 */
export function stepCadenceAnchor(cadence: GoalCadence, anchor: LocalDateKey, steps: number): LocalDateKey | null {
    const rule = normalizeGoalCadence(cadence);
    assertCadenceAnchor(rule, anchor);
    try {
        if (rule.kind === "every-n-weeks") {
            const next = localDateKey(addLocalDays(localDateFromKey(anchor), steps * rule.intervalWeeks * 7));
            return isGoalDateKey(next) ? next : null;
        }
        const month = monthlyBoundaryMonth(rule.weekday, anchor);
        if (month === null) return null;
        const next = monthlyBoundaryKey(rule.weekday, shiftMonthKey(month, steps));
        return isGoalDateKey(next) ? next : null;
    } catch {
        return null;
    }
}

/**
 * The valid anchor for `cadence` closest to the saved anchor. A tie goes to the
 * earlier date.
 */
export function suggestCadenceAnchor(cadence: GoalCadence, saved: LocalDateKey): LocalDateKey {
    const rule = normalizeGoalCadence(cadence);
    const date = localDateFromKey(saved);
    const candidates: Date[] = [];
    if (rule.kind === "every-n-weeks") {
        const forward = (rule.weekday - date.getDay() + 7) % 7;
        candidates.push(addLocalDays(date, forward - 7), addLocalDays(date, forward));
    } else {
        const month = `${saved.slice(0, 7)}` as GoalMonthKey;
        for (const offset of [-1, 0, 1, 2]) {
            candidates.push(localDateFromKey(monthlyBoundaryKey(rule.weekday, shiftMonthKey(month, offset))));
        }
    }
    const distance = (candidate: Date) => Math.abs(candidate.getTime() - date.getTime());
    candidates.sort((left, right) => distance(left) - distance(right) || compareLocalDates(left, right));
    return dateKey(candidates[0]);
}

function goalCreatedOn(goal: Goal): LocalDateKey {
    return dateKey(new Date(goal.createdAt));
}

function signatureOf(tracker: GoalTracker, checkIns: readonly GoalCheckIn[]): string {
    const rows = [...checkIns]
        .map(row => [row.id, row.goalId, row.periodStart, row.updatedAt])
        .sort((left, right) => left[0].localeCompare(right[0]));
    return JSON.stringify([normalizeGoalCadence(tracker.cadence), tracker.cadenceAnchorAt, rows]);
}

const byOriginalPeriod = (left: CheckInSource, right: CheckInSource) =>
    left.checkIn.periodStart.localeCompare(right.checkIn.periodStart) || left.checkIn.id.localeCompare(right.checkIn.id);

/** Where a source lands given the before-first decisions; `null` when it is discarded or undecided. */
function landing(source: CheckInSource, first: GoalPeriod, decisions: CadenceDecisions): GoalPeriod | null {
    if (source.destination) return source.destination;
    return decisions.beforeFirst[source.checkIn.id] === "move" ? first : null;
}

export function collisionKey(goalId: string, periodStart: LocalDateKey): string {
    return JSON.stringify([goalId, periodStart]);
}

/** Maps the tracker's saved Check-ins onto the proposed Periods. */
export function planCadenceRemap(input: CadenceRemapInput): CadenceRemapPlan {
    const { tracker, proposal } = input;
    const decisions = input.decisions ?? NO_CADENCE_DECISIONS;
    assertCadenceAnchor(proposal.cadence, proposal.cadenceAnchorAt);
    const savedGrid = goalGrid(tracker);
    const grid = revisedGrid(tracker, proposal);
    const first = firstPeriod(grid);
    const goals = new Map(input.goals.filter(goal => goal.trackerId === tracker.id).map(goal => [goal.id, goal]));
    const checkIns = input.checkIns.filter(row => goals.has(row.goalId));
    const sources: CheckInSource[] = checkIns.map(checkIn => {
        const goal = goals.get(checkIn.goalId)!;
        const mappedFrom = later(checkIn.periodStart, goalCreatedOn(goal));
        return { checkIn, goal, originalPeriod: periodAt(savedGrid, checkIn.periodStart), mappedFrom, destination: periodAt(grid, mappedFrom) };
    }).sort(byOriginalPeriod);

    const groups = new Map<string, { goal: Goal; destination: GoalPeriod; candidates: CheckInSource[] }>();
    for (const source of sources) {
        const destination = landing(source, first, decisions);
        if (!destination) continue;
        const key = collisionKey(source.goal.id, destination.periodStart);
        const group = groups.get(key) ?? { goal: source.goal, destination, candidates: [] };
        group.candidates.push(source);
        groups.set(key, group);
    }
    const collisions = [...groups.entries()]
        .filter(([, group]) => group.candidates.length > 1)
        .map(([key, group]) => ({ key, ...group }))
        .sort((left, right) => left.destination.periodStart.localeCompare(right.destination.periodStart) ||
            left.goal.sortOrder - right.goal.sortOrder || left.goal.id.localeCompare(right.goal.id));

    return {
        trackerId: tracker.id,
        proposal: { cadence: normalizeGoalCadence(proposal.cadence), cadenceAnchorAt: proposal.cadenceAnchorAt },
        grid,
        first,
        unchanged: sameCadence(proposal.cadence, tracker.cadence) && proposal.cadenceAnchorAt === tracker.cadenceAnchorAt,
        sources,
        beforeFirst: sources.filter(source => source.destination === null),
        collisions,
        sourceSignature: signatureOf(tracker, checkIns),
    };
}

/** Decisions still needed before the plan can be saved. */
export function missingDecisions(plan: CadenceRemapPlan, decisions: CadenceDecisions): { beforeFirst: string[]; collisions: string[] } {
    return {
        beforeFirst: plan.beforeFirst.map(source => source.checkIn.id).filter(id => decisions.beforeFirst[id] === undefined),
        collisions: plan.collisions.filter(collision => {
            const choice = decisions.collisions[collision.key];
            if (!choice) return true;
            return choice.kind === "keep" && !collision.candidates.some(source => source.checkIn.id === choice.checkInId);
        }).map(collision => collision.key),
    };
}

export function isPlanResolved(plan: CadenceRemapPlan, decisions: CadenceDecisions): boolean {
    const missing = missingDecisions(plan, decisions);
    return missing.beforeFirst.length === 0 && missing.collisions.length === 0;
}

/** **Keep all**: merge every collision that has no valid decision yet. */
export function keepAllRemaining(plan: CadenceRemapPlan, decisions: CadenceDecisions): CadenceDecisions {
    const unresolved = new Set(missingDecisions(plan, decisions).collisions);
    const collisions = { ...decisions.collisions };
    for (const key of unresolved) collisions[key] = { kind: "merge" };
    return { ...decisions, collisions };
}

export function sourcePeriodLabel(source: CheckInSource): string {
    return source.originalPeriod ? periodRangeLabel(source.originalPeriod) : source.checkIn.periodStart;
}

function mergeText(candidates: readonly CheckInSource[], field: "did" | "current" | "missReason"): string {
    return candidates
        .filter(source => source.checkIn[field].trim().length > 0)
        .map(source => `${sourcePeriodLabel(source)}:\n${source.checkIn[field].trim()}`)
        .join("\n\n");
}

/**
 * The row that keeps its id in a merge or a kept collision: the Check-in
 * already in the destination Period, else the one from the latest original
 * Period.
 */
function survivorOf(candidates: readonly CheckInSource[], destination: GoalPeriod): CheckInSource {
    return candidates.find(source => source.checkIn.periodStart === destination.periodStart) ?? candidates[candidates.length - 1];
}

/**
 * **Keep all** for one collision (ADR 0003): nonempty Did, Current and Miss
 * reason text in original Period order, each labelled with its original
 * Period dates; each distinct Planned item and piece of Evidence; Goal health
 * and Focus goal from the latest original Period.
 */
export function mergeCheckIns(candidates: readonly CheckInSource[], destination: GoalPeriod, updatedAt: string): GoalCheckIn {
    if (candidates.length === 0) throw new RangeError("Nothing to merge");
    const ordered = [...candidates].sort(byOriginalPeriod);
    const latest = ordered[ordered.length - 1].checkIn;
    const survivor = survivorOf(ordered, destination).checkIn;
    const planned: GoalCheckIn["planned"] = [];
    const seenPlanned = new Set<string>();
    const evidenceTaskIds: string[] = [];
    for (const { checkIn } of ordered) {
        for (const item of checkIn.planned) {
            const key = JSON.stringify([item.text.trim(), item.dueDate]);
            if (seenPlanned.has(key)) continue;
            seenPlanned.add(key);
            planned.push({ text: item.text, dueDate: item.dueDate });
        }
        for (const id of checkIn.evidenceTaskIds) if (!evidenceTaskIds.includes(id)) evidenceTaskIds.push(id);
    }
    const merged: GoalCheckIn = {
        id: survivor.id,
        goalId: survivor.goalId,
        periodStart: destination.periodStart,
        did: mergeText(ordered, "did"),
        current: mergeText(ordered, "current"),
        planned,
        statusPill: latest.statusPill,
        missReason: mergeText(ordered, "missReason"),
        isFocus: latest.isFocus,
        evidenceTaskIds,
        createdAt: survivor.createdAt,
        updatedAt,
    };
    if (!isGoalCheckIn(merged)) throw new RangeError("Invalid merged check-in");
    return merged;
}

const sameContent = (left: GoalCheckIn, right: GoalCheckIn) =>
    JSON.stringify({ ...left, updatedAt: "" }) === JSON.stringify({ ...right, updatedAt: "" });

/**
 * The Check-in writes a fully decided plan makes. Every Goal keeps at most one
 * Check-in per revised Period. Throws `CadenceReviewError` when a decision is
 * missing.
 */
export function resolveCadenceRemap(plan: CadenceRemapPlan, decisions: CadenceDecisions, updatedAt: string): CadenceRemapResult {
    if (!isPlanResolved(plan, decisions)) throw new CadenceReviewError("Review every Check-in before saving.");
    const upserts: GoalCheckIn[] = [];
    const deletes: string[] = [];
    const collisionByKey = new Map(plan.collisions.map(collision => [collision.key, collision]));
    const handled = new Set<string>();
    for (const source of plan.sources) {
        const destination = landing(source, plan.first, decisions);
        if (!destination) {
            deletes.push(source.checkIn.id);
            continue;
        }
        const key = collisionKey(source.goal.id, destination.periodStart);
        const collision = collisionByKey.get(key);
        if (!collision) {
            if (source.checkIn.periodStart !== destination.periodStart) {
                upserts.push({ ...structuredCloneCheckIn(source.checkIn), periodStart: destination.periodStart, updatedAt });
            }
            continue;
        }
        if (handled.has(key)) continue;
        handled.add(key);
        const choice = decisions.collisions[key]!;
        let result: GoalCheckIn;
        if (choice.kind === "merge") {
            result = mergeCheckIns(collision.candidates, destination, updatedAt);
        } else {
            const kept = collision.candidates.find(candidate => candidate.checkIn.id === choice.checkInId)!.checkIn;
            result = { ...structuredCloneCheckIn(kept), periodStart: destination.periodStart, updatedAt };
        }
        for (const candidate of collision.candidates) if (candidate.checkIn.id !== result.id) deletes.push(candidate.checkIn.id);
        const original = collision.candidates.find(candidate => candidate.checkIn.id === result.id)!.checkIn;
        if (!sameContent(original, result)) upserts.push(result);
    }
    const keys = new Set<string>();
    const deleted = new Set(deletes);
    const surviving = plan.sources
        .filter(source => !deleted.has(source.checkIn.id))
        .map(source => upserts.find(row => row.id === source.checkIn.id) ?? source.checkIn);
    for (const row of surviving) {
        const key = collisionKey(row.goalId, row.periodStart);
        if (keys.has(key)) throw new RangeError("Cadence change would leave two Check-ins in one Period");
        keys.add(key);
    }
    return { upserts, deletes };
}

function structuredCloneCheckIn(row: GoalCheckIn): GoalCheckIn {
    return { ...row, planned: row.planned.map(item => ({ ...item })), evidenceTaskIds: [...row.evidenceTaskIds] };
}
