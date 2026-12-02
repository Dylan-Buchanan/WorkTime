import type { Goal, GoalCheckIn, GoalTracker, Habit, HabitCompletion, Project } from "../../../state/types";
import type { LocalDateKey } from "../../todos/types";
import { isGoalDateKey } from "../factories";
import type { GoalPeriod } from "../periods";
import { goalGrid, periodAt, periodLabel, periodRangeLabel } from "../periods";
import { habitMetricStreak, readHabitMetric } from "../habitMetric";
import type { LifecycleDateProjection } from "../slips";
import {
    buildSparkline,
    isGoalIncludedInPeriod,
    metricSnapshot,
    normalizeCheckInHistory,
    slipSummary,
    unmetPlannedItems,
} from "../slips";
import { localDateKey } from "../../todos/calendar";
import { MISSING_PROJECT_LABEL, resolveGoalProject, resolveTrackerProjectId } from "../projectLink";
import { deckSlideGroupId, splitDeckSlide } from "./slideParts";
import {
    DECK_SLIDE_BASE_SECONDS,
    DECK_SLIDE_ORDER,
    DECK_TARGET_SECONDS,
    DECK_WORDS_PER_MINUTE,
} from "./types";
import type {
    DeckAppendixEntry,
    DeckAppendixSlide,
    DeckClosingSlide,
    DeckCommitment,
    DeckEstimate,
    DeckMetricView,
    DeckMissesSlide,
    DeckMissItem,
    DeckNextPlansSlide,
    DeckPlan,
    DeckPlanItem,
    DeckProgressSlide,
    DeckRecapSlide,
    DeckSeries,
    DeckSlide,
    DeckThinWarning,
    DeckTitleSlide,
} from "./types";

export interface DeckPlanInput {
    tracker: GoalTracker;
    goals: readonly Goal[];
    checkIns: readonly GoalCheckIn[];
    period: GoalPeriod;
    now: Date;
    habits?: readonly Habit[];
    completions?: readonly HabitCompletion[];
    evidenceTitlesByGoal?: Readonly<Record<string, readonly string[]>>;
    localDateOf?: LifecycleDateProjection;
    /** PM project registry used only to resolve display names; ids are compared unchanged. */
    projects?: Readonly<Record<string, Project>>;
}

export const MISSING_PROGRESS_DID = "No progress recorded this period";

/** The quiet title-slide note; the count is always greater than zero when shown. */
export function otherProjectsGoalLabel(count: number): string {
    return `+${count} ${count === 1 ? "goal" : "goals"} in other projects`;
}

function projectNameOf(
    projectId: string | null,
    projects: Readonly<Record<string, Project>>,
): string | null {
    if (projectId === null) return null;
    return projects[projectId]?.name ?? null;
}

/**
 * Deviation is an id comparison, but only a goal that resolves to a project is
 * labelled: inheriting and explicitly project-less goals stay quiet. A dangling
 * override keeps its deviation and reads as a missing project, never a raw id.
 */
function recapProjectLabel(
    projectId: string | null,
    trackerProjectId: string | null,
    projects: Readonly<Record<string, Project>>,
): string | null {
    if (projectId === null || projectId === trackerProjectId) return null;
    return projects[projectId]?.name ?? MISSING_PROJECT_LABEL;
}

const MISSING_COMMITMENT_TEXT = "No commitments set for the next period.";
const STATUS_LABELS: Readonly<Record<GoalCheckIn["statusPill"], string>> = {
    "on-track": "on track",
    "at-risk": "at risk",
    blocked: "blocked",
};

function compareText(left: string, right: string): number {
    if (left === right) return 0;
    return left < right ? -1 : 1;
}

function sortGoals(goals: readonly Goal[]): Goal[] {
    return [...goals].sort((left, right) =>
        left.sortOrder - right.sortOrder ||
        compareText(left.createdAt, right.createdAt) ||
        compareText(left.title, right.title) ||
        compareText(left.id, right.id));
}

function defaultLocalDateOf(iso: string): LocalDateKey {
    const key = localDateKey(new Date(iso));
    if (!isGoalDateKey(key)) throw new RangeError("Invalid goal lifecycle date");
    return key;
}

function isAchievedInPeriod(
    goal: Goal,
    period: GoalPeriod,
    localDateOf: LifecycleDateProjection,
): boolean {
    if (goal.lifecycle !== "achieved" || !goal.achievedAt) return false;
    const achievedOn = localDateOf(goal.achievedAt);
    if (!isGoalDateKey(achievedOn)) throw new RangeError("Invalid goal lifecycle date");
    return achievedOn >= period.periodStart && achievedOn < period.periodEnd;
}

function evidenceTitlesFor(
    goalId: string,
    evidenceTitlesByGoal: Readonly<Record<string, readonly string[]>> | undefined,
): string[] {
    return (evidenceTitlesByGoal?.[goalId] ?? []).filter(title => title.trim() !== "");
}

function previousStoredRow(rows: readonly GoalCheckIn[], current: GoalCheckIn): GoalCheckIn | null {
    let previous: GoalCheckIn | null = null;
    for (const row of rows) {
        if (row.periodStart >= current.periodStart) break;
        previous = row;
    }
    return previous;
}

export function metricTextOf(metric: DeckMetricView | null): string | null {
    if (!metric) return null;
    const label = metric.label.trim();
    const unit = metric.unit.trim();
    if (metric.source === "habit" && metric.unavailable) {
        return label ? `${label}: unavailable` : "unavailable";
    }
    const values = `${metric.current} / ${metric.target}`;
    const withUnit = unit ? `${values} ${unit}` : values;
    const text = label ? `${label}: ${withUnit}` : withUnit;
    if (metric.source !== "habit") return text;
    if (!metric.met) return `${text} · short by ${Math.abs(metric.delta ?? 0)}`;
    return (metric.delta ?? 0) > 0 ? `${text} · ${metric.delta} over` : text;
}

function appendixEntryFromRecap(recap: DeckRecapSlide): DeckAppendixEntry {
    return {
        goalId: recap.goalId,
        goalTitle: recap.goalTitle,
        recapSlideId: recap.id,
        statusPill: recap.statusPill,
        slipCount: recap.slipCount,
        metricText: metricTextOf(recap.metric),
    };
}

function buildTitleSlide(
    tracker: GoalTracker,
    period: GoalPeriod,
    projectName: string | null,
    otherProjectsGoalCount: number,
): DeckTitleSlide {
    const label = periodLabel(period);
    const range = periodRangeLabel(period);
    return {
        id: "title",
        kind: "title",
        title: tracker.name,
        notes: tracker.purpose
            ? `Introduce ${tracker.name} and the ${label} review. Purpose: ${tracker.purpose}.`
            : `Introduce ${tracker.name} and the ${label} review.`,
        suggestedSeconds: 0,
        isHidden: false,
        trackerName: tracker.name,
        purpose: tracker.purpose,
        periodLabel: label,
        periodRangeLabel: range,
        projectName,
        otherProjectsGoalCount,
    };
}

function buildRecapSlide(
    goal: Goal,
    current: GoalCheckIn | null,
    rows: readonly GoalCheckIn[],
    period: GoalPeriod,
    achievedInPeriod: boolean,
    evidenceTaskTitles: string[],
    projectLabel: string | null,
    input: DeckPlanInput,
    today: LocalDateKey,
): DeckRecapSlide {
    const summary = slipSummary(goal.id, rows, period.periodStart);
    const statusPill = current?.statusPill ?? "on-track";
    const placement = current ? (current.isFocus ? "body" : "appendix") : "body";
    let metric: DeckMetricView | null;
    let habitStreak: number | null = null;
    if (goal.metric?.source === "habit") {
        const { label, target, unit, habitId } = goal.metric;
        const habits = input.habits ?? [];
        const completions = input.completions ?? [];
        const reading = readHabitMetric(goal.metric, habits, completions, period, today);
        metric = {
            label, current: reading.completed, target, unit, source: "habit", habitId, overridePinned: false,
            ...(reading.unavailable ? { unavailable: true } : { met: reading.met, delta: reading.delta }),
        };
        habitStreak = habitMetricStreak(
            { metric: goal.metric, createdAt: goal.createdAt }, goalGrid(input.tracker),
            habits, completions, today, period.periodStart,
        );
    } else {
        metric = metricSnapshot(goal);
    }
    return {
        id: `recap:${goal.id}`,
        kind: "recap",
        title: goal.title,
        notes: current
            ? `Recap for ${goal.title}. Current status: ${STATUS_LABELS[statusPill]}.`
            : `No check-in was recorded for ${goal.title} this period.`,
        suggestedSeconds: 0,
        isHidden: false,
        goalId: goal.id,
        goalTitle: goal.title,
        projectLabel,
        placement,
        statusPill,
        did: current ? current.did : MISSING_PROGRESS_DID,
        current: current ? current.current : "",
        planned: current ? current.planned.map(item => ({ text: item.text, dueDate: item.dueDate })) : [],
        missReason: current ? current.missReason : "",
        metric,
        habitStreak,
        slipCount: summary.consecutiveSlips,
        slipBadge: summary.escalated,
        achievedInPeriod,
        evidenceTaskTitles,
    };
}

function buildMissesSlide(items: DeckMissItem[]): DeckMissesSlide {
    return {
        id: "misses",
        kind: "misses",
        title: "Misses",
        notes: items.length > 0
            ? "Review the plans that were not completed and the reasons recorded for them."
            : "No missed plans were recorded this period.",
        suggestedSeconds: 0,
        isHidden: false,
        items,
    };
}

function buildNextPlansSlide(items: DeckPlanItem[]): DeckNextPlansSlide {
    return {
        id: "next-plans",
        kind: "next-plans",
        title: "Next plans",
        notes: items.length > 0
            ? "Walk through the plans recorded for the next period."
            : "No plans were recorded for the next period.",
        suggestedSeconds: 0,
        isHidden: false,
        items,
    };
}

function buildProgressSlide(series: DeckSeries[]): DeckProgressSlide {
    return {
        id: "progress",
        kind: "progress",
        title: "Progress",
        notes: series.length > 0
            ? "Walk through the status trend for each goal with recorded history."
            : "No status history is available yet.",
        suggestedSeconds: 0,
        isHidden: false,
        series,
    };
}

function buildClosingSlide(commitments: DeckCommitment[]): DeckClosingSlide {
    const visibleCommitments = commitments.length > 0
        ? commitments
        : [{ goalId: "", goalTitle: "", text: MISSING_COMMITMENT_TEXT }];
    return {
        id: "closing",
        kind: "closing",
        title: "Closing",
        notes: commitments.length > 0
            ? "Close by restating the commitments for the next period."
            : "No commitments were set for the next period.",
        suggestedSeconds: 0,
        isHidden: false,
        commitments: visibleCommitments,
    };
}

function buildAppendixSlide(entries: DeckAppendixEntry[]): DeckAppendixSlide {
    return {
        id: "appendix",
        kind: "appendix",
        title: "Appendix",
        notes: "Reference roster for goals kept outside the main recap flow.",
        suggestedSeconds: 0,
        isHidden: false,
        entries,
    };
}

function buildSeries(goal: Goal, rows: readonly GoalCheckIn[], input: DeckPlanInput, today: LocalDateKey): DeckSeries[] {
    const sparkline = buildSparkline(goal.id, rows, input.period.periodStart);
    const series: DeckSeries[] = [];
    if (sparkline) series.push({
        goalId: goal.id,
        goalTitle: goal.title,
        kind: "status",
        label: "Status",
        unit: "",
        current: null,
        target: null,
        points: sparkline.points.map(point => ({ periodStart: point.periodStart, value: point.value })),
    });
    const metric = goal.metric;
    if (metric?.source !== "habit") return series;
    const habits = input.habits ?? [];
    const completions = input.completions ?? [];
    const reading = readHabitMetric(metric, habits, completions, input.period, today);
    if (reading.unavailable) return series;
    const grid = goalGrid(input.tracker);
    const points = rows.flatMap(row => {
        const candidate = periodAt(grid, row.periodStart);
        if (!candidate || candidate.periodStart !== row.periodStart) return [];
        const point = readHabitMetric(metric, habits, completions, candidate, today);
        return point.unavailable ? [] : [{ periodStart: row.periodStart, value: point.completed }];
    });
    if (points.length >= 2) series.push({
        goalId: goal.id, goalTitle: goal.title, kind: "metric", label: metric.label, unit: metric.unit,
        current: reading.completed, target: metric.target, points,
    });
    return series;
}

/**
 * Build the deterministic in-memory deck plan for one anchored period.
 * The caller supplies the clock and the lifecycle date projection.
 */
export function buildDeckPlan(input: DeckPlanInput): DeckPlan {
    if (input.tracker.isArchived) {
        throw new RangeError("Cannot build a deck for an archived tracker");
    }

    const localDateOf = input.localDateOf ?? defaultLocalDateOf;
    const today = localDateKey(input.now) as LocalDateKey;
    const goals = sortGoals(input.goals.filter(goal =>
        goal.trackerId === input.tracker.id &&
        isGoalIncludedInPeriod(goal, input.period, localDateOf)));
    const history = normalizeCheckInHistory(input.checkIns);
    const projects = input.projects ?? {};
    const trackerProjectId = resolveTrackerProjectId(input.tracker);
    let otherProjectsGoalCount = 0;

    const recaps: DeckRecapSlide[] = [];
    const missItems: DeckMissItem[] = [];
    const nextPlanItems: DeckPlanItem[] = [];
    const commitments: DeckCommitment[] = [];
    const series: DeckSeries[] = [];

    for (const goal of goals) {
        const rows = history.filter(row =>
            row.goalId === goal.id && row.periodStart <= input.period.periodStart);
        const current = rows.find(row => row.periodStart === input.period.periodStart) ?? null;
        const previous = current ? previousStoredRow(rows, current) : null;
        const goalProjectId = resolveGoalProject(goal, input.tracker).projectId;
        if (goalProjectId !== null && goalProjectId !== trackerProjectId) otherProjectsGoalCount += 1;

        recaps.push(buildRecapSlide(
            goal,
            current,
            rows,
            input.period,
            isAchievedInPeriod(goal, input.period, localDateOf),
            evidenceTitlesFor(goal.id, input.evidenceTitlesByGoal),
            recapProjectLabel(goalProjectId, trackerProjectId, projects),
            input,
            today,
        ));

        if (current && previous) {
            for (const item of unmetPlannedItems(previous, current)) {
                missItems.push({
                    goalId: goal.id,
                    goalTitle: goal.title,
                    text: item.text,
                    dueDate: item.dueDate,
                    reason: current.missReason,
                });
            }
        }

        if (current) {
            for (const item of current.planned) {
                if (item.text.trim() === "") continue;
                nextPlanItems.push({
                    goalId: goal.id,
                    goalTitle: goal.title,
                    text: item.text,
                    dueDate: item.dueDate,
                });
                commitments.push({ goalId: goal.id, goalTitle: goal.title, text: item.text });
            }
        }

        series.push(...buildSeries(goal, rows, input, today));
    }

    const slides: DeckSlide[] = [
        buildTitleSlide(
            input.tracker,
            input.period,
            projectNameOf(trackerProjectId, projects),
            otherProjectsGoalCount,
        ),
        ...recaps,
        buildMissesSlide(missItems),
        buildNextPlansSlide(nextPlanItems),
        buildProgressSlide(series),
        buildClosingSlide(commitments),
    ];
    const parts = slides.flatMap(slide => splitDeckSlide(slide, slide.kind === "recap" ? metricTextOf(slide.metric) : null));
    const appendixEntriesByGoal: Record<string, DeckAppendixEntry> = {};
    const rosterEntries: DeckAppendixEntry[] = [];
    for (const [recap] of recapGroups(parts).values()) {
        const entry = appendixEntryFromRecap(recap);
        appendixEntriesByGoal[recap.goalId] = entry;
        if (recap.placement === "appendix") rosterEntries.push(entry);
    }
    if (rosterEntries.length) parts.push(...splitDeckSlide(buildAppendixSlide(rosterEntries)));

    return refreshDeckDerivations({
        trackerId: input.tracker.id,
        trackerName: input.tracker.name,
        period: input.period,
        generatedAt: input.now.toISOString(),
        slides: parts,
        appendixEntriesByGoal,
        warnings: [],
        estimate: {
            visibleSlides: 0,
            totalSeconds: 0,
            targetSeconds: DECK_TARGET_SECONDS,
            overTarget: false,
            wordsPerMinute: DECK_WORDS_PER_MINUTE,
        },
    });
}

function wordCount(value: string | null | undefined): number {
    if (!value) return 0;
    const trimmed = value.trim();
    if (!trimmed) return 0;
    return trimmed.split(/\s+/).length;
}

function words(...values: Array<string | null | undefined>): number {
    return values.reduce((total, value) => total + wordCount(value), 0);
}

function repeatedBuildCopy(slide: DeckSlide) {
    const continuation = slide.part && slide.part.index > 1 ? slide.part : undefined;
    return { title: slide.title === continuation?.originalTitle, notes: slide.notes === continuation?.originalNotes };
}

export function countDeckWords(slide: DeckSlide, repeated = repeatedBuildCopy(slide)): number {
    const continuation = slide.part && slide.part.index > 1;
    let total = words(repeated.title ? null : slide.title, repeated.notes ? null : slide.notes);
    switch (slide.kind) {
        case "title":
            return total + words(
                slide.projectName,
                slide.otherProjectsGoalCount > 0 ? otherProjectsGoalLabel(slide.otherProjectsGoalCount) : null,
            );
        case "recap":
            total += words(
                slide.did,
                slide.current,
                slide.missReason,
                continuation ? null : slide.metric?.label,
                continuation ? null : slide.metric?.unit,
                continuation ? null : slide.projectLabel,
            );
            for (const item of slide.planned) total += words(item.text);
            for (const title of slide.evidenceTaskTitles) total += words(title);
            return total;
        case "misses":
            for (const item of slide.items) total += words(item.goalTitle, item.text, item.reason);
            return total;
        case "next-plans":
            for (const item of slide.items) total += words(item.goalTitle, item.text);
            return total;
        case "progress":
            for (const item of slide.series) total += words(item.goalTitle, item.label, item.unit);
            return total;
        case "closing":
            for (const item of slide.commitments) total += words(item.goalTitle, item.text);
            return total;
        case "appendix":
            for (const item of slide.entries) total += words(item.goalTitle, item.metricText);
            return total;
    }
}

export function suggestedSecondsForSlide(slide: DeckSlide, repeated?: ReturnType<typeof repeatedBuildCopy>): number {
    return DECK_SLIDE_BASE_SECONDS +
        Math.ceil(countDeckWords(slide, repeated) / DECK_WORDS_PER_MINUTE * 60);
}

export function suggestedSecondsForSlides(slides: readonly DeckSlide[]): number[] {
    const titlesByGroup = new Map<string, Set<string>>();
    const groupsWithBuildNotes = new Set<string>();
    return slides.map(slide => {
        const part = slide.part;
        if (!part) return suggestedSecondsForSlide(slide);
        const titles = titlesByGroup.get(part.groupId) ?? new Set<string>();
        const hasBuildNotes = slide.notes === part.originalNotes;
        const seconds = suggestedSecondsForSlide(slide, {
            title: titles.has(slide.title),
            notes: hasBuildNotes && groupsWithBuildNotes.has(part.groupId),
        });
        titles.add(slide.title);
        titlesByGroup.set(part.groupId, titles);
        if (hasBuildNotes) groupsWithBuildNotes.add(part.groupId);
        return seconds;
    });
}

export function hasAppendixEntries(slides: readonly DeckSlide[]): boolean {
    return slides.some(slide => slide.kind === "appendix" && slide.entries.length > 0);
}

export function isEmptyAppendixPart(slide: DeckSlide, hasRosterEntries: boolean): boolean {
    return slide.kind === "appendix" && !!slide.part && !hasRosterEntries;
}

export function visibleDeckSlides(plan: DeckPlan): DeckSlide[] {
    const hasRosterEntries = hasAppendixEntries(plan.slides);
    return plan.slides.filter(slide => !slide.isHidden &&
        !(slide.kind === "recap" && slide.placement === "appendix") &&
        !isEmptyAppendixPart(slide, hasRosterEntries));
}

export function estimateDeck(plan: DeckPlan): DeckEstimate {
    const rendered = visibleDeckSlides(plan);
    const totalSeconds = rendered.reduce((total, slide) => total + slide.suggestedSeconds, 0);
    return {
        visibleSlides: rendered.length,
        totalSeconds,
        targetSeconds: DECK_TARGET_SECONDS,
        overTarget: totalSeconds > DECK_TARGET_SECONDS,
        wordsPerMinute: DECK_WORDS_PER_MINUTE,
    };
}

export function recapGroups(slides: readonly DeckSlide[]): Map<string, DeckRecapSlide[]> {
    const groups = new Map<string, DeckRecapSlide[]>();
    for (const slide of slides) {
        if (slide.kind !== "recap") continue;
        const group = groups.get(slide.goalId);
        if (group) group.push(slide);
        else groups.set(slide.goalId, [slide]);
    }
    return groups;
}

export function contiguousSlideGroups(slides: readonly DeckSlide[]): DeckSlide[][] {
    const groups: DeckSlide[][] = [];
    for (const slide of slides) {
        const previous = groups[groups.length - 1];
        if (previous && deckSlideGroupId(previous[0]) === deckSlideGroupId(slide)) previous.push(slide);
        else groups.push([slide]);
    }
    return groups;
}

function recapHasProgress(recap: DeckRecapSlide): boolean {
    const hasDid = recap.did.trim() !== "" && recap.did !== MISSING_PROGRESS_DID;
    const hasCurrent = recap.current.trim() !== "";
    const hasEvidence = recap.evidenceTaskTitles.some(title => title.trim() !== "");
    return hasDid || hasCurrent || hasEvidence;
}

export function findThinWarnings(plan: DeckPlan): DeckThinWarning[] {
    const groups = [...recapGroups(plan.slides).values()];
    const recapOrder = new Map(groups.map(([recap], index) => [recap.goalId, index]));
    const warnings: DeckThinWarning[] = [];

    const missItems = plan.slides.flatMap(slide => slide.kind === "misses" ? slide.items : []);
    const missGoals = new Map<string, DeckMissItem[]>();
    for (const item of missItems) {
        const items = missGoals.get(item.goalId) ?? [];
        items.push(item);
        missGoals.set(item.goalId, items);
    }
    const orderedMissGoals = [...missGoals.entries()].sort((left, right) =>
        (recapOrder.get(left[0]) ?? Number.MAX_SAFE_INTEGER) -
        (recapOrder.get(right[0]) ?? Number.MAX_SAFE_INTEGER));
    for (const [goalId, items] of orderedMissGoals) {
        const missingReason = items.some(item => item.text.trim() !== "" && item.reason.trim() === "");
        if (!missingReason) continue;
        const goalTitle = items.find(item => item.text.trim() !== "")?.goalTitle ?? goalId;
        warnings.push({
            id: `thin:miss-without-reason:${goalId}`,
            kind: "miss-without-reason",
            goalId,
            message: `Misses for ${goalTitle} have no reason.`,
        });
    }

    for (const group of groups) {
        const [recap] = group;
        if (group.some(part => part.planned.some(item => item.text.trim() !== ""))) continue;
        warnings.push({
            id: `thin:goal-without-plans:${recap.goalId}`,
            kind: "goal-without-plans",
            goalId: recap.goalId,
            message: `${recap.goalTitle} has no plans for the next period.`,
        });
    }

    for (const [recap] of groups) {
        if (recap.metric?.unavailable !== true) continue;
        warnings.push({
            id: `thin:habit-link-missing:${recap.goalId}`,
            kind: "habit-link-missing",
            goalId: recap.goalId,
            message: `${recap.goalTitle}'s linked habit is missing.`,
        });
    }

    if (groups.every(group => !group.some(recapHasProgress))) {
        warnings.push({
            id: "thin:empty-period",
            kind: "empty-period",
            goalId: null,
            message: "No progress was recorded for any goal this period.",
        });
    }

    return warnings;
}

function cloneAppendixEntry(entry: DeckAppendixEntry): DeckAppendixEntry {
    return { ...entry };
}

function cloneSlide(slide: DeckSlide): DeckSlide {
    switch (slide.kind) {
        case "title":
            return { ...slide };
        case "recap":
            return {
                ...slide,
                planned: slide.planned.map(item => ({ text: item.text, dueDate: item.dueDate })),
                metric: slide.metric ? { ...slide.metric } : null,
                evidenceTaskTitles: [...slide.evidenceTaskTitles],
            };
        case "misses":
            return { ...slide, items: slide.items.map(item => ({ ...item })) };
        case "next-plans":
            return { ...slide, items: slide.items.map(item => ({ ...item })) };
        case "progress":
            return {
                ...slide,
                series: slide.series.map(series => ({
                    ...series,
                    points: series.points.map(point => ({ ...point })),
                })),
            };
        case "closing":
            return { ...slide, commitments: slide.commitments.map(item => ({ ...item })) };
        case "appendix":
            return { ...slide, entries: slide.entries.map(cloneAppendixEntry) };
    }
}

/**
 * Recompute seconds, thin warnings, estimate, and appendix roster membership.
 * Retained appendix copy is keyed by stable goal ID and is never replaced by
 * newly derived recap values.
 */
export function refreshDeckDerivations(plan: DeckPlan): DeckPlan {
    const slides = plan.slides.map(cloneSlide);
    const recaps = recapGroups(slides);

    const retained: Record<string, DeckAppendixEntry> = {};
    for (const [goalId, entry] of Object.entries(plan.appendixEntriesByGoal)) {
        if (recaps.has(goalId)) retained[goalId] = cloneAppendixEntry(entry);
    }

    const appendixSlides = slides.filter(slide => slide.kind === "appendix");
    for (const appendix of appendixSlides) {
        for (const entry of appendix.entries) {
            if (recaps.has(entry.goalId) && !retained[entry.goalId]) {
                retained[entry.goalId] = cloneAppendixEntry(entry);
            }
        }
    }

    const rosterEntries: DeckAppendixEntry[] = [];
    for (const [recap] of recaps.values()) {
        const entry = retained[recap.goalId] ?? appendixEntryFromRecap(recap);
        retained[recap.goalId] = { ...entry, goalId: recap.goalId, recapSlideId: recap.id };
        if (recap.placement === "appendix") rosterEntries.push(cloneAppendixEntry(retained[recap.goalId]));
    }

    if (appendixSlides.length) {
        const lastAppendix = appendixSlides[appendixSlides.length - 1];
        const builtSlideByGoal = new Map<string, DeckAppendixSlide>();
        for (const appendix of appendixSlides) {
            appendix.entries = [];
            for (const goalId of appendix.builtGoalIds ?? []) builtSlideByGoal.set(goalId, appendix);
        }
        for (const entry of rosterEntries) {
            (builtSlideByGoal.get(entry.goalId) ?? lastAppendix).entries.push(entry);
        }
    } else if (rosterEntries.length) {
        slides.push(buildAppendixSlide(rosterEntries));
    }

    const orderedSlides = slides.filter(slide => slide.kind !== "appendix" || slide.part || rosterEntries.length);
    const timings = suggestedSecondsForSlides(orderedSlides);
    const draft: DeckPlan = {
        ...plan,
        slides: orderedSlides.map((slide, index) => ({ ...slide, suggestedSeconds: timings[index] })),
        appendixEntriesByGoal: retained,
        warnings: [],
        estimate: {
            visibleSlides: 0,
            totalSeconds: 0,
            targetSeconds: DECK_TARGET_SECONDS,
            overTarget: false,
            wordsPerMinute: DECK_WORDS_PER_MINUTE,
        },
    };
    const warnings = findThinWarnings(draft);
    const withWarnings: DeckPlan = { ...draft, warnings };
    return { ...withWarnings, estimate: estimateDeck(withWarnings) };
}

function slideIndexById(plan: DeckPlan, slideId: string): number {
    const matches = plan.slides
        .map((slide, index) => slide.id === slideId ? index : -1)
        .filter(index => index >= 0);
    if (matches.length === 0) throw new RangeError(`Unknown deck slide: ${slideId}`);
    if (matches.length > 1) throw new RangeError(`Duplicate deck slide: ${slideId}`);
    return matches[0];
}

function blockIndex(slide: DeckSlide): number {
    return DECK_SLIDE_ORDER.indexOf(slide.kind);
}

function validatedSlideGroups(slides: readonly DeckSlide[]): DeckSlide[][] {
    if (slides.length === 0 || slides[0].kind !== "title") {
        throw new RangeError("Invalid deck slide block order");
    }
    const ids = new Set<string>();
    for (const slide of slides) {
        if (ids.has(slide.id)) throw new RangeError(`Duplicate deck slide: ${slide.id}`);
        ids.add(slide.id);
    }
    const groups = contiguousSlideGroups(slides);
    const groupIds = new Set<string>();
    let previousBlock = -1;
    for (const [slide] of groups) {
        const block = blockIndex(slide);
        const groupId = deckSlideGroupId(slide);
        if (groupIds.has(groupId) || block < previousBlock || (block === previousBlock && slide.kind !== "recap")) {
            throw new RangeError("Invalid deck slide block order");
        }
        groupIds.add(groupId);
        previousBlock = block;
    }
    return groups;
}

export function setSlideHidden(plan: DeckPlan, slideId: string, hidden: boolean): DeckPlan {
    const index = slideIndexById(plan, slideId);
    const groupId = deckSlideGroupId(plan.slides[index]);
    const slides = plan.slides.map(slide => deckSlideGroupId(slide) === groupId ? { ...slide, isHidden: hidden } : slide);
    return refreshDeckDerivations({ ...plan, slides });
}

function slideGroupIndex(groups: readonly DeckSlide[][], slideId: string): number {
    const index = groups.findIndex(group => group.some(slide => slide.id === slideId));
    if (index < 0) throw new RangeError(`Unknown deck slide: ${slideId}`);
    return index;
}

function moveGroup(plan: DeckPlan, groups: DeckSlide[][], from: number, to: number): DeckPlan {
    if (from === to) return plan;
    if (!groups[to] || groups[to][0].kind !== groups[from][0].kind) {
        throw new RangeError("Cannot move a deck slide across blocks");
    }
    const [group] = groups.splice(from, 1);
    groups.splice(to, 0, group);
    return refreshDeckDerivations({ ...plan, slides: groups.flat() });
}

export function moveSlide(plan: DeckPlan, slideId: string, direction: "up" | "down"): DeckPlan {
    const groups = validatedSlideGroups(plan.slides);
    const from = slideGroupIndex(groups, slideId);
    return moveGroup(plan, groups, from, direction === "up" ? from - 1 : from + 1);
}

export function moveSlideTo(plan: DeckPlan, slideId: string, targetSlideId: string): DeckPlan {
    const groups = validatedSlideGroups(plan.slides);
    return moveGroup(plan, groups, slideGroupIndex(groups, slideId), slideGroupIndex(groups, targetSlideId));
}

function setGoalPlacement(plan: DeckPlan, goalId: string, placement: "body" | "appendix"): DeckPlan {
    const matches = plan.slides.filter(slide => slide.kind === "recap" && slide.goalId === goalId);
    if (matches.length === 0) throw new RangeError(`Unknown deck goal: ${goalId}`);
    const [first] = matches;
    if (matches.length > 1 && matches.some((slide, index) =>
        slide.part?.groupId !== deckSlideGroupId(first) ||
        slide.part.index !== index + 1 || slide.part.count !== matches.length)) {
        throw new RangeError(`Duplicate deck goal: ${goalId}`);
    }
    const slides = plan.slides.map(slide => slide.kind === "recap" && slide.goalId === goalId ? { ...slide, placement } : slide);
    return refreshDeckDerivations({ ...plan, slides });
}

export function moveGoalToAppendix(plan: DeckPlan, goalId: string): DeckPlan {
    return setGoalPlacement(plan, goalId, "appendix");
}

export function moveGoalToBody(plan: DeckPlan, goalId: string): DeckPlan {
    return setGoalPlacement(plan, goalId, "body");
}
