import React, { useEffect, useId, useRef, useState } from "react";
import { useGoals } from "../../state/GoalContext";
import type { GoalCadence, GoalCheckIn, GoalTracker, Weekday } from "../../state/types";
import type { LocalDateKey } from "../../lib/todos/types";
import { localDateFromKey } from "../../lib/todos/calendar";
import { isGoalDateKey } from "../../lib/goals/factories";
import { isCadenceOccurrence, periodLabel, periodRangeLabel, daysUntil, type GoalMonthKey, type GoalPeriod } from "../../lib/goals/periods";
import {
    anchorMonth,
    cadencePreview,
    isPlanResolved,
    keepAllRemaining,
    mergeCheckIns,
    missingDecisions,
    monthlyAnchor,
    NO_CADENCE_DECISIONS,
    planCadenceRemap,
    sourcePeriodLabel,
    stepCadenceAnchor,
    suggestCadenceAnchor,
    type CadenceCollision,
    type CadenceDecisions,
    type CadencePreview,
    type CadenceProposal,
    type CadenceRemapPlan,
} from "../../lib/goals/cadenceEdit";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const HEALTH: Record<GoalCheckIn["statusPill"], string> = { "on-track": "On track", "at-risk": "At risk", blocked: "Blocked" };
const longDate = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const control = "rounded border border-neutral-700 bg-neutral-900 px-3 py-2 text-xs";
const button = `${control} hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50`;
const primary = "rounded bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50";
const weeks = (count: number) => `${count} ${count === 1 ? "week" : "weeks"}`;
const formatDate = (key: LocalDateKey) => longDate.format(localDateFromKey(key));

export function cadenceSummary(cadence: GoalCadence): string {
    return cadence.kind === "monthly-weekday"
        ? `Monthly on ${WEEKDAYS[cadence.weekday]}`
        : `Every ${weeks(cadence.intervalWeeks)} on ${WEEKDAYS[cadence.weekday]}`;
}

function rangeWithMonth(period: GoalPeriod, cadence: GoalCadence): string {
    return cadence.kind === "monthly-weekday" ? `${periodLabel(period)} · ${periodRangeLabel(period)}` : periodRangeLabel(period);
}

/** The editor's rule inputs; the interval stays text while the user types. */
interface Draft {
    kind: GoalCadence["kind"];
    weekday: Weekday;
    interval: string;
    anchor: string;
}

function ruleOf(draft: Draft): GoalCadence | null {
    if (draft.kind === "monthly-weekday") return { kind: "monthly-weekday", weekday: draft.weekday };
    const interval = Number(draft.interval);
    return Number.isSafeInteger(interval) && interval >= 1 ? { kind: "every-n-weeks", weekday: draft.weekday, intervalWeeks: interval } : null;
}

function draftOf(proposal: CadenceProposal): Draft {
    return {
        kind: proposal.cadence.kind,
        weekday: proposal.cadence.weekday,
        interval: String(proposal.cadence.kind === "every-n-weeks" ? proposal.cadence.intervalWeeks : 1),
        anchor: proposal.cadenceAnchorAt,
    };
}

type Evaluation =
    | { ok: true; proposal: CadenceProposal; preview: CadencePreview; plan: CadenceRemapPlan }
    | { ok: false; message: string };

function evaluate(draft: Draft, tracker: GoalTracker, input: { goals: Parameters<typeof planCadenceRemap>[0]["goals"]; checkIns: readonly GoalCheckIn[] }, decisions: CadenceDecisions, today: LocalDateKey): Evaluation {
    const cadence = ruleOf(draft);
    if (!cadence) return { ok: false, message: "Choose an interval of one or more whole weeks." };
    if (!isGoalDateKey(draft.anchor)) return { ok: false, message: "Choose a valid date for the Cadence anchor." };
    if (!isCadenceOccurrence(cadence, draft.anchor)) {
        return {
            ok: false,
            message: cadence.kind === "monthly-weekday"
                ? "Choose a starting month."
                : `The Cadence anchor must be a ${WEEKDAYS[cadence.weekday]}.`,
        };
    }
    const proposal: CadenceProposal = { cadence, cadenceAnchorAt: draft.anchor };
    try {
        return {
            ok: true,
            proposal,
            preview: cadencePreview(tracker, proposal, today),
            plan: planCadenceRemap({ tracker, goals: input.goals, checkIns: input.checkIns, proposal, decisions }),
        };
    } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : "This Cadence can't be used." };
    }
}

/**
 * The Cadence editor (F-006). Changes a Goal tracker's Cadence or Cadence
 * anchor, previews the revised Periods, and reviews how saved Check-ins move
 * before saving everything together.
 */
export function CadenceEditor({ tracker, today, initial, triggerRef, onClose }: {
    tracker: GoalTracker;
    today: LocalDateKey;
    /** A proposal to start from, such as one Sync sent back for review. */
    initial?: CadenceProposal;
    triggerRef: React.RefObject<HTMLElement | null>;
    onClose: () => void;
}): React.ReactElement {
    const goals = useGoals();
    const titleId = useId();
    const dialogRef = useRef<HTMLDivElement>(null);
    const closeRef = useRef<HTMLButtonElement>(null);
    const [draft, setDraft] = useState<Draft>(() => draftOf(initial ?? { cadence: tracker.cadence, cadenceAnchorAt: tracker.cadenceAnchorAt }));
    const [decisions, setDecisions] = useState<CadenceDecisions>(NO_CADENCE_DECISIONS);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        closeRef.current?.focus();
        const trigger = triggerRef.current;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                onClose();
                return;
            }
            const dialog = dialogRef.current;
            if (event.key !== "Tab" || !dialog) return;
            const controls = [...dialog.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]")]
                .filter(element => !element.hasAttribute("disabled") && element.tabIndex >= 0);
            const first = controls[0];
            const last = controls[controls.length - 1];
            const boundary = event.shiftKey ? first : last;
            if (document.activeElement === boundary || !dialog.contains(document.activeElement)) {
                event.preventDefault();
                (event.shiftKey ? last : first)?.focus();
            }
        };
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("keydown", onKeyDown);
            trigger?.focus({ preventScroll: true });
        };
    }, [onClose, triggerRef]);

    const trackerGoals = Object.values(goals.state.goals).filter(goal => goal.trackerId === tracker.id);
    const goalIds = new Set(trackerGoals.map(goal => goal.id));
    const checkIns = Object.values(goals.state.checkIns).filter(row => goalIds.has(row.goalId));
    const result = evaluate(draft, tracker, { goals: trackerGoals, checkIns }, decisions, today);
    const resolved = result.ok && isPlanResolved(result.plan, decisions);
    const missing = result.ok ? missingDecisions(result.plan, decisions) : null;
    const canSave = result.ok && resolved && !result.plan.unchanged && !saving;

    const changeRule = (patch: Partial<Draft>) => {
        setError(null);
        setDraft(previous => {
            const next = { ...previous, ...patch };
            const rule = ruleOf(next);
            // A rule change suggests the valid anchor closest to the saved one.
            return rule ? { ...next, anchor: suggestCadenceAnchor(rule, tracker.cadenceAnchorAt) } : next;
        });
    };
    const setAnchor = (anchor: string) => {
        setError(null);
        setDraft(previous => ({ ...previous, anchor }));
    };
    const rule = ruleOf(draft);
    const step = (steps: number) => rule && isGoalDateKey(draft.anchor) && isCadenceOccurrence(rule, draft.anchor)
        ? stepCadenceAnchor(rule, draft.anchor, steps)
        : null;
    const earlier = step(-1);
    const later = step(1);
    const month = rule && rule.kind === "monthly-weekday" && isGoalDateKey(draft.anchor) ? anchorMonth(rule, draft.anchor) : null;

    async function save() {
        if (!result.ok) return;
        setSaving(true);
        setError(null);
        try {
            await goals.changeTrackerCadence(tracker.id, { proposal: result.proposal, decisions, sourceSignature: result.plan.sourceSignature });
            onClose();
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : "Unable to save the Cadence change. Please try again.");
            setSaving(false);
        }
    }

    return <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6" data-testid="cadence-editor-overlay">
        <div className="absolute inset-0 bg-black/60" aria-hidden="true" data-testid="cadence-editor-scrim" onClick={onClose} />
        <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
            className="relative flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-neutral-700 bg-neutral-950 text-sm text-neutral-200 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-neutral-800 px-4 py-3 sm:px-5">
                <div className="min-w-0">
                    <h2 id={titleId} className="text-base font-semibold text-neutral-100">Change Cadence</h2>
                    <p className="truncate text-xs text-neutral-400">{tracker.name}</p>
                </div>
                <button ref={closeRef} type="button" className={button} onClick={onClose}>Close</button>
            </div>
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-5" data-goals-slot="cadence-editor-body">
                <p className="text-xs text-neutral-400" data-goals-slot="cadence-saved">
                    Saved Cadence: <span className="text-neutral-200">{cadenceSummary(tracker.cadence)}</span>, anchored on <time dateTime={tracker.cadenceAnchorAt}>{formatDate(tracker.cadenceAnchorAt)}</time>
                </p>

                <fieldset className="flex flex-wrap items-end gap-3">
                    <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-400">Cadence</legend>
                    <label className="grid gap-1 text-xs">Repeats<select className={control} value={draft.kind} onChange={event => changeRule({ kind: event.target.value as GoalCadence["kind"] })}>
                        <option value="every-n-weeks">Every N weeks</option>
                        <option value="monthly-weekday">Monthly weekday</option>
                    </select></label>
                    {draft.kind === "every-n-weeks" && <label className="grid gap-1 text-xs">Every N weeks<input className={`${control} w-24`} type="number" min="1" step="1" value={draft.interval}
                        onChange={event => changeRule({ interval: event.target.value })} /></label>}
                    <label className="grid gap-1 text-xs">Weekday<select className={control} value={draft.weekday} onChange={event => changeRule({ weekday: Number(event.target.value) as Weekday })}>
                        {WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}
                    </select></label>
                </fieldset>

                <fieldset className="space-y-2">
                    <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-400">Cadence anchor</legend>
                    <div className="flex flex-wrap items-end gap-2">
                        {draft.kind === "monthly-weekday"
                            ? <label className="grid gap-1 text-xs">Starting month<input className={control} type="month" value={month ?? ""}
                                onChange={event => {
                                    if (!rule || !/^\d{4}-\d{2}$/.test(event.target.value)) return;
                                    setAnchor(monthlyAnchor(rule, event.target.value as GoalMonthKey));
                                }} /></label>
                            : <label className="grid gap-1 text-xs">Anchor date<input className={control} type="date" value={draft.anchor}
                                onChange={event => setAnchor(event.target.value)} /></label>}
                        <button type="button" className={button} disabled={!earlier} onClick={() => earlier && setAnchor(earlier)}>Earlier period</button>
                        <button type="button" className={button} disabled={!later} onClick={() => later && setAnchor(later)}>Later period</button>
                    </div>
                    {draft.kind === "monthly-weekday"
                        ? <p className="text-xs text-neutral-500">Periods start on the first {WEEKDAYS[draft.weekday]} of each month; when the 1st is a Monday or Tuesday, they start on the matching {WEEKDAYS[draft.weekday]} before it.</p>
                        : <p className="text-xs text-neutral-500">Any {WEEKDAYS[draft.weekday]} can anchor the Cadence. Earlier and later move it by one whole Period.</p>}
                </fieldset>

                <section aria-label="Preview" aria-live="polite" className="rounded-lg border border-neutral-800 bg-neutral-900/40 p-3" data-goals-slot="cadence-preview">
                    {result.ok ? <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
                        <dt className="text-neutral-400">Cadence</dt><dd>{cadenceSummary(result.proposal.cadence)}</dd>
                        <dt className="text-neutral-400">Cadence anchor</dt><dd><time dateTime={result.preview.anchor}>{formatDate(result.preview.anchor)}</time></dd>
                        <dt className="text-neutral-400">First period</dt><dd data-goals-slot="cadence-preview-first"><time dateTime={result.preview.first.periodStart}>{rangeWithMonth(result.preview.first, result.proposal.cadence)}</time></dd>
                        <dt className="text-neutral-400">Current period</dt><dd data-goals-slot="cadence-preview-current">{result.preview.current
                            ? <time dateTime={result.preview.current.periodStart}>{rangeWithMonth(result.preview.current, result.proposal.cadence)}</time>
                            : `No current period. The first period starts in ${daysUntil(result.preview.first, today)} ${daysUntil(result.preview.first, today) === 1 ? "day" : "days"}.`}</dd>
                    </dl> : <p role="alert" className="text-xs text-amber-300">{result.message}</p>}
                </section>

                {result.ok && <CheckInReview plan={result.plan} decisions={decisions} onChange={next => { setError(null); setDecisions(next); }} />}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-neutral-800 px-4 py-3 sm:px-5">
                {error && <p role="alert" className="mr-auto text-xs text-red-300">{error}</p>}
                {!error && result.ok && result.plan.unchanged && <p className="mr-auto text-xs text-neutral-400">This is the saved Cadence.</p>}
                {!error && missing && (missing.beforeFirst.length > 0 || missing.collisions.length > 0) && <p className="mr-auto text-xs text-amber-300" data-goals-slot="cadence-missing">
                    {missing.beforeFirst.length + missing.collisions.length} {missing.beforeFirst.length + missing.collisions.length === 1 ? "Check-in decision" : "Check-in decisions"} left
                </p>}
                <button type="button" className={button} onClick={onClose}>Cancel</button>
                <button type="button" className={primary} disabled={!canSave} onClick={() => void save()}>{saving ? "Saving…" : "Save Cadence"}</button>
            </div>
        </div>
    </div>;
}

function CheckInReview({ plan, decisions, onChange }: { plan: CadenceRemapPlan; decisions: CadenceDecisions; onChange: (next: CadenceDecisions) => void }) {
    const moved = plan.sources.filter(source => source.destination && source.destination.periodStart !== source.checkIn.periodStart).length;
    const missing = missingDecisions(plan, decisions);
    return <section aria-label="Check-ins" className="space-y-4" data-goals-slot="cadence-check-ins">
        <p className="text-xs text-neutral-400">
            {plan.sources.length === 0
                ? "No saved Check-ins to move."
                : `${plan.sources.length} saved ${plan.sources.length === 1 ? "Check-in" : "Check-ins"}; ${moved} ${moved === 1 ? "moves" : "move"} to a revised Period.`}
        </p>
        {plan.beforeFirst.length > 0 && <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-200/80">Before the first period</h3>
            <p className="text-xs text-neutral-400">These Check-ins fall before the revised first Period ({periodRangeLabel(plan.first)}). Move each one into the first Period or discard it, or change the anchor to keep them in range.</p>
            {plan.beforeFirst.map(source => {
                const choice = decisions.beforeFirst[source.checkIn.id];
                const name = `before-first-${source.checkIn.id}`;
                return <fieldset key={source.checkIn.id} className="rounded border border-neutral-800 p-3" aria-label={`${source.goal.title}, ${sourcePeriodLabel(source)}`}>
                    <p className="text-xs"><span className="font-medium text-neutral-100">{source.goal.title}</span> · from {sourcePeriodLabel(source)} to {periodRangeLabel(plan.first)}</p>
                    <CheckInContent checkIn={source.checkIn} />
                    <div className="mt-2 flex flex-wrap gap-4 text-xs">
                        <label className="flex items-center gap-2"><input type="radio" name={name} checked={choice === "move"}
                            onChange={() => onChange({ ...decisions, beforeFirst: { ...decisions.beforeFirst, [source.checkIn.id]: "move" } })} />Move to the first period</label>
                        <label className="flex items-center gap-2"><input type="radio" name={name} checked={choice === "discard"}
                            onChange={() => onChange({ ...decisions, beforeFirst: { ...decisions.beforeFirst, [source.checkIn.id]: "discard" } })} />Discard</label>
                    </div>
                </fieldset>;
            })}
        </div>}
        {plan.collisions.length > 0 && <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-200/80">Check-ins in the same Period</h3>
                <button type="button" className={button} disabled={missing.collisions.length === 0}
                    onClick={() => onChange(keepAllRemaining(plan, decisions))}>Keep all</button>
            </div>
            <p className="text-xs text-neutral-400">Each Goal keeps one Check-in per Period. Choose the one to keep, or combine them with Keep all.</p>
            {plan.collisions.map(collision => <CollisionReview key={collision.key} collision={collision} decisions={decisions} onChange={onChange} />)}
        </div>}
    </section>;
}

function CollisionReview({ collision, decisions, onChange }: { collision: CadenceCollision; decisions: CadenceDecisions; onChange: (next: CadenceDecisions) => void }) {
    const choice = decisions.collisions[collision.key];
    const kept = choice?.kind === "keep" ? collision.candidates.find(source => source.checkIn.id === choice.checkInId) : undefined;
    const name = `collision-${collision.key}`;
    const set = (next: CadenceDecisions["collisions"][string]) => onChange({ ...decisions, collisions: { ...decisions.collisions, [collision.key]: next } });
    const merged = choice?.kind === "merge" ? mergeCheckIns(collision.candidates, collision.destination, new Date().toISOString()) : null;
    return <fieldset className="space-y-2 rounded border border-neutral-800 p-3" aria-label={`${collision.goal.title}, ${periodRangeLabel(collision.destination)}`}>
        <p className="text-xs"><span className="font-medium text-neutral-100">{collision.goal.title}</span> · {collision.candidates.length} Check-ins land in {periodRangeLabel(collision.destination)}</p>
        <ul className="space-y-2">
            {collision.candidates.map(source => <li key={source.checkIn.id} className="rounded border border-neutral-800/70 bg-neutral-900/30 p-2">
                <label className="flex items-center gap-2 text-xs"><input type="radio" name={name} checked={kept?.checkIn.id === source.checkIn.id} onChange={() => set({ kind: "keep", checkInId: source.checkIn.id })} />
                    Keep the Check-in from {sourcePeriodLabel(source)}</label>
                <CheckInContent checkIn={source.checkIn} />
            </li>)}
        </ul>
        <label className="flex items-center gap-2 text-xs"><input type="radio" name={name} checked={choice?.kind === "merge"} onChange={() => set({ kind: "merge" })} />Combine all of them</label>
        {kept && <div className="text-xs text-rose-200/90" data-goals-slot="cadence-discarded">
            Discarded: {collision.candidates.filter(source => source !== kept).map(source => sourcePeriodLabel(source)).join("; ")}
        </div>}
        {merged && <div className="rounded border border-emerald-900/60 bg-emerald-950/20 p-2" data-goals-slot="cadence-merged">
            <p className="text-xs font-medium text-emerald-200">Combined Check-in</p>
            <CheckInContent checkIn={merged} />
        </div>}
    </fieldset>;
}

function CheckInContent({ checkIn }: { checkIn: GoalCheckIn }) {
    const lines: Array<[string, string]> = [["Did", checkIn.did], ["Current", checkIn.current], ["Miss reason", checkIn.missReason]];
    return <dl className="mt-1 grid gap-x-3 gap-y-0.5 text-xs text-neutral-300 sm:grid-cols-[auto_minmax(0,1fr)]">
        {lines.filter(([, text]) => text.trim()).map(([label, text]) => <React.Fragment key={label}>
            <dt className="text-neutral-500">{label}</dt><dd className="whitespace-pre-wrap break-words">{text}</dd>
        </React.Fragment>)}
        {checkIn.planned.length > 0 && <><dt className="text-neutral-500">Planned</dt><dd>{checkIn.planned.map(item => item.dueDate ? `${item.text} (due ${item.dueDate})` : item.text).join("; ")}</dd></>}
        {checkIn.evidenceTaskIds.length > 0 && <><dt className="text-neutral-500">Evidence</dt><dd>{checkIn.evidenceTaskIds.length} {checkIn.evidenceTaskIds.length === 1 ? "task" : "tasks"}</dd></>}
        <dt className="text-neutral-500">Goal health</dt><dd>{HEALTH[checkIn.statusPill]}{checkIn.isFocus ? " · Focus goal" : ""}</dd>
    </dl>;
}

