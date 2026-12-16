import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2 } from "lucide-react";
import { MAY_BE_BEHIND_TEXT, OFFLINE_STATUS_TEXT, UPDATING_TO_ACCOUNT_TEXT, useSync } from "../state/SyncContext";
import type { SupersededChange } from "../lib/data/staging/types";

/** Stable id for the Details list, referenced by the button's `aria-controls`. */
export const UNSYNCED_DETAILS_ID = "sync-unsynced-details";

/** How many Pending items the Delete Changes confirmation names by default. */
export const DELETE_CHANGES_ITEM_LIMIT = 10;

/** Stable id for the superseded-changes Review list. */
export const SUPERSEDED_REVIEW_ID = "sync-superseded-review";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * "This Surface is N days behind": how long ago this Surface last pulled, in
 * whole days, or hours or minutes when it is less than a day.
 */
export function behindText(lastPulledAt: string, now: Date): string {
    const elapsed = Math.max(0, now.getTime() - Date.parse(lastPulledAt));
    const [count, unit] = elapsed >= DAY_MS
        ? [Math.floor(elapsed / DAY_MS), "day"]
        : elapsed >= HOUR_MS
            ? [Math.floor(elapsed / HOUR_MS), "hour"]
            : [Math.max(1, Math.floor(elapsed / MINUTE_MS)), "minute"];
    return `This Surface is ${count} ${unit}${count === 1 ? "" : "s"} behind`;
}

/** The amber notice sentence for a non-empty superseded-changes journal. */
export function supersededNoticeText(count: number): string {
    return `${count} of your changes were replaced by newer account changes`;
}

const SUPERSEDED_ENTITY_WORDS: Readonly<Record<string, string>> = {
    task: "Task", log: "Work period", habit: "Habit", habitCompletion: "Habit check-off",
    todo: "To-do", todoCompletion: "To-do completion", goalTracker: "Goal tracker", goal: "Goal",
    goalCheckIn: "Check-in", petActivity: "Pet activity", petSchedule: "Pet schedule item", petNap: "Pet nap",
    energy: "Energy rating", petWeight: "Pet weight", petTrainingSkill: "Training skill", petFixation: "Fixation",
    petNotableEvent: "Pet event", pm_project: "Project", pm_task: "Task", settings: "Settings", timer: "Timer",
    pmMeta: "Project Manager settings", petProfile: "Pet profile",
};

/** One Review row: the record's type word and the name this Surface gave it. */
function supersededLabel(change: SupersededChange): string {
    const word = SUPERSEDED_ENTITY_WORDS[change.entity] ?? "Record";
    const side = change.localValue.kind === "value" ? change.localValue.value : null;
    const named = side && typeof side === "object" ? side as Record<string, unknown> : null;
    const name = [named?.name, named?.title, named?.label].find((candidate) => typeof candidate === "string" && candidate !== "");
    const label = typeof name === "string" ? `${word} '${name}'` : word;
    return change.localValue.kind === "deleted" ? `${label} (your deletion)` : label;
}

/**
 * Global authenticated sync controls: an accessible "Sync data" button with a
 * pending-change badge and an adjacent live region exposing idle/syncing/
 * success/error states. Auth failures tell the user to reauthenticate and
 * retry without claiming staged data was lost.
 *
 * A sync that left records behind shows a non-blocking amber warning sentence
 * inside the same live region, with a Details button visually beside it
 * (outside the live region, so the control is not re-announced) and a list of
 * each named record and its plain reason. A sync whose upload succeeded but
 * whose timer-completion step failed shows a separate amber partial-success
 * notice after that warning while the status text stays "Synced". The warning
 * survives a later local edit that moves the status from success to idle,
 * because those records are still pending; a thrown error always wins.
 */
export const SyncControls: React.FC = () => {
    const {
        status, error, errorKind, notice, pendingCount, initialized, hasUnsyncedWork, unsynced, pendingItems, sync,
        discardPendingChanges, isBehind, behindSince, lockActive, mayBeBehind, supersededChanges,
        showSupersededNotice, dismissSupersededNotice, takeAccountSourceOfTruth,
    } = useSync();
    const [showSupersededReview, setShowSupersededReview] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [deleteItems, setDeleteItems] = useState<string[]>([]);
    const [confirmation, setConfirmation] = useState("");
    const [deleteError, setDeleteError] = useState<string | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [showUnsyncedDetails, setShowUnsyncedDetails] = useState(false);
    const detailsButtonRef = useRef<HTMLButtonElement | null>(null);
    const confirmationMatches = confirmation.trim().toLowerCase() === "confirm";
    const handleSync = () => {
        void sync({ reason: "manual" }).catch(() => undefined);
    };
    // A local edit flips status from "success" to "idle" while the named
    // records stay pending, so keep the warning for every settled state. The
    // offline status stays a single muted sentence.
    const showUnsyncedWarning = status !== "error" && status !== "syncing" && status !== "offline" && unsynced.length > 0;
    // The partial-success notice describes the last result, so it stays for the
    // same settled states as the warning. A new sync or a thrown error hides it.
    const showPartialNotice = status !== "error" && status !== "syncing" && status !== "offline" && notice !== null;

    // The warning only exists for one sync result; close its list when it goes
    // away (a clean result or an error), and let Escape return focus.
    useEffect(() => {
        if (!showUnsyncedWarning) setShowUnsyncedDetails(false);
    }, [showUnsyncedWarning]);

    useEffect(() => {
        if (!showUnsyncedDetails) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            setShowUnsyncedDetails(false);
            detailsButtonRef.current?.focus();
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [showUnsyncedDetails]);

    let statusText: string;
    let offline = false;
    if (status === "syncing") {
        statusText = "Syncing…";
    } else if (status === "error") {
        statusText =
            errorKind === "auth"
                ? "Sync error: please reauthenticate and retry. Your local changes are safe."
                : `Sync failed: ${error ?? "unknown error"}. Your local changes are safe.`;
    } else if (status === "offline") {
        // Muted and not red or amber: the connection is gone, not the data.
        offline = true;
        statusText = OFFLINE_STATUS_TEXT;
    } else if (!initialized) {
        // No baseline yet: there is no record count to show and nothing has been
        // uploaded, so the bar must not claim to be Ready or Synced.
        statusText = "Not synced yet";
    } else if (status === "success") {
        statusText = "Synced";
    } else {
        statusText = "Ready";
    }

    // Before the first sync the pending rule is empty by design, so the badge
    // would claim 0; show no number at all instead.
    const badgeCount = initialized ? pendingCount : 0;

    // A failed Behind pull says "may be behind"; while the check knows the
    // Surface is Behind the line says by how much.
    const behindLine = mayBeBehind
        ? MAY_BE_BEHIND_TEXT
        : isBehind && behindSince !== null ? behindText(behindSince, new Date()) : null;

    useEffect(() => {
        if (!showSupersededNotice) setShowSupersededReview(false);
    }, [showSupersededNotice]);

    return (
        <div className="flex flex-wrap items-center gap-2">
            {lockActive ? (
                <span
                    role="status"
                    aria-live="polite"
                    data-testid="sync-lock-spinner"
                    className="inline-flex items-center gap-1 rounded px-2.5 py-1.5 sm:px-2 sm:py-1 text-sky-300"
                >
                    <Loader2 size={12} aria-hidden className="animate-spin" />
                    {UPDATING_TO_ACCOUNT_TEXT}
                </span>
            ) : (
                <button
                    type="button"
                    onClick={handleSync}
                    disabled={status === "syncing"}
                    aria-label={`Sync data${badgeCount > 0 ? ` (${badgeCount} pending changes)` : ""}`}
                    className="relative rounded px-2.5 py-1.5 sm:px-2 sm:py-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100 disabled:opacity-50"
                >
                    Sync data
                    {badgeCount > 0 && (
                        <span
                            data-testid="pending-badge"
                            className="ml-1 rounded-full bg-amber-500/90 px-1.5 py-0.5 text-[10px] font-semibold text-black"
                        >
                            {badgeCount}
                        </span>
                    )}
                </button>
            )}
            {behindLine !== null && (
                <span data-testid="sync-behind" className="text-amber-300">{behindLine}</span>
            )}
            <button
                type="button"
                onClick={() => {
                    setDeleteError(null);
                    // Read the named records only when the dialog opens. Before
                    // bootstrap there is no baseline to name, so the dialog keeps
                    // its count-free wording and shows no list.
                    let items: string[] = [];
                    if (initialized) {
                        try {
                            items = pendingItems();
                        } catch {
                            items = [];
                        }
                    }
                    setDeleteItems(items);
                    setShowDeleteConfirm(true);
                }}
                disabled={!hasUnsyncedWork || status === "syncing"}
                className="rounded px-2.5 py-1.5 sm:px-2 sm:py-1 text-red-400 hover:bg-red-950/50 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40"
            >
                Delete Changes
            </button>
            <span className="inline-flex flex-wrap items-center">
                <span role="status" aria-live="polite" data-testid="sync-status" className="text-neutral-500">
                    {offline ? (
                        <span data-testid="sync-offline-status" className="text-neutral-500">{statusText}</span>
                    ) : statusText}
                    {showUnsyncedWarning && (
                        <span data-testid="sync-warning" className="ml-2 text-amber-400">
                            {unsynced.length === 1
                                ? `1 item couldn't sync: ${unsynced[0].label}`
                                : `${unsynced.length} items couldn't sync`}
                        </span>
                    )}
                    {showPartialNotice && (
                        <span data-testid="sync-partial-notice" className="ml-2 text-amber-400">
                            {notice}
                        </span>
                    )}
                </span>
                {showUnsyncedWarning && (
                    <button
                        ref={detailsButtonRef}
                        type="button"
                        onClick={() => setShowUnsyncedDetails((open) => !open)}
                        aria-expanded={showUnsyncedDetails}
                        aria-controls={UNSYNCED_DETAILS_ID}
                        className="ml-1 rounded px-1 text-amber-400 underline hover:bg-amber-950/50"
                    >
                        Details
                    </button>
                )}
            </span>
            {showSupersededNotice && (
                <div
                    role="region"
                    aria-label="Superseded changes"
                    data-testid="superseded-notice"
                    className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded border border-amber-900/60 bg-amber-950/40 px-2 py-1 text-amber-200"
                >
                    <span data-testid="superseded-notice-text">{supersededNoticeText(supersededChanges.length)}</span>
                    <button
                        type="button"
                        onClick={() => {
                            if (takeAccountSourceOfTruth) void takeAccountSourceOfTruth().catch(() => undefined);
                        }}
                        disabled={takeAccountSourceOfTruth === null}
                        className="rounded bg-amber-600 px-2 py-0.5 font-medium text-black hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        Take the account source of truth
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowSupersededReview((open) => !open)}
                        aria-expanded={showSupersededReview}
                        aria-controls={SUPERSEDED_REVIEW_ID}
                        className="rounded px-2 py-0.5 text-amber-300 underline hover:bg-amber-900/60"
                    >
                        Review
                    </button>
                    <button
                        type="button"
                        onClick={dismissSupersededNotice}
                        className="rounded px-2 py-0.5 text-amber-300 hover:bg-amber-900/60"
                    >
                        Dismiss
                    </button>
                    {showSupersededReview && (
                        <ul id={SUPERSEDED_REVIEW_ID} data-testid="superseded-review" className="w-full space-y-0.5 text-xs text-neutral-200">
                            {supersededChanges.map((change) => (
                                <li key={change.key} data-testid="superseded-review-item">{supersededLabel(change)}</li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
            {showUnsyncedWarning && showUnsyncedDetails && (
                <div
                    id={UNSYNCED_DETAILS_ID}
                    role="group"
                    aria-label="Items that couldn't sync"
                    data-testid="unsynced-details"
                    className="w-full rounded border border-neutral-700 bg-neutral-900 p-2 text-xs text-neutral-200 shadow-lg"
                >
                    <ul className="space-y-1">
                        {unsynced.map((item, index) => (
                            <li key={`${index}-${item.label}`} data-testid="unsynced-details-item">
                                <span className="text-amber-300">{item.label}</span>
                                <span className="text-neutral-400"> — {item.reason}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {showDeleteConfirm && createPortal(
                <div
                    className="fixed inset-0 z-50 bg-black/70 px-4 backdrop-blur-sm"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="delete-changes-title"
                >
                    <div className="absolute left-1/2 top-1/3 w-80 max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-neutral-700 bg-neutral-900 p-4 text-neutral-200 shadow-xl">
                        <h2 id="delete-changes-title" className="text-sm font-semibold">Delete staged changes?</h2>
                        <p className="mt-2 text-xs leading-relaxed text-neutral-400">
                            {initialized && pendingCount > 0
                                ? `This permanently removes all ${pendingCount} staged change${pendingCount === 1 ? "" : "s"} from this device and restores the last synced data.`
                                : "This permanently removes your staged changes from this device and restores the last synced data."}
                            {" "}Type <strong className="text-red-400">confirm</strong> to continue.
                        </p>
                        {initialized && deleteItems.length > 0 && (
                            <>
                                <ul
                                    data-testid="delete-changes-items"
                                    className="mt-2 max-h-40 space-y-0.5 overflow-y-auto text-xs text-neutral-300"
                                >
                                    {deleteItems.slice(0, DELETE_CHANGES_ITEM_LIMIT).map((label, index) => (
                                        <li key={`${index}-${label}`}>{label}</li>
                                    ))}
                                </ul>
                                {deleteItems.length > DELETE_CHANGES_ITEM_LIMIT && (
                                    <p data-testid="delete-changes-more" className="mt-1 text-xs text-neutral-400">
                                        and {deleteItems.length - DELETE_CHANGES_ITEM_LIMIT} more
                                    </p>
                                )}
                            </>
                        )}
                        <label className="mt-3 block text-xs text-neutral-300" htmlFor="delete-changes-confirmation">
                            Confirmation
                        </label>
                        <input
                            id="delete-changes-confirmation"
                            autoFocus
                            value={confirmation}
                            onChange={(event) => setConfirmation(event.target.value)}
                            placeholder="Type confirm"
                            className="mt-1 w-full rounded border border-neutral-700 bg-neutral-800/60 px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-red-500"
                        />
                        {deleteError && <p role="alert" className="mt-2 text-xs text-red-300">{deleteError}</p>}
                        <div className="mt-4 flex gap-2">
                            <button
                                type="button"
                                disabled={deleting}
                                onClick={() => {
                                    setShowDeleteConfirm(false);
                                    setConfirmation("");
                                    setDeleteError(null);
                                    setDeleteItems([]);
                                }}
                                className="flex-1 rounded border border-neutral-700 px-3 py-1.5 text-xs hover:bg-neutral-800 disabled:opacity-50"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={!confirmationMatches || deleting || status === "syncing"}
                                onClick={async () => {
                                    if (!confirmationMatches) return;
                                    setDeleting(true);
                                    setDeleteError(null);
                                    try {
                                        await discardPendingChanges();
                                        setShowDeleteConfirm(false);
                                        setConfirmation("");
                                        setDeleteItems([]);
                                    } catch (discardError) {
                                        setDeleteError(discardError instanceof Error ? discardError.message : String(discardError));
                                    } finally {
                                        setDeleting(false);
                                    }
                                }}
                                className="flex-1 rounded border border-red-500 bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                                {deleting ? "Deleting…" : "Delete Changes"}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body,
            )}
        </div>
    );
};

/**
 * Backstop banner for the authenticated shell: "Unsynced changes from your
 * previous visit" with "Sync now" and dismiss controls. It is a backstop, not
 * a success guarantee — dismissal never clears staged data.
 */
export const UnsyncedBanner: React.FC = () => {
    const { showUnsyncedBanner, sync, dismissUnsyncedBanner } = useSync();
    if (!showUnsyncedBanner) return null;
    return (
        <div
            role="region"
            aria-label="Unsynced changes"
            data-testid="unsynced-banner"
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-amber-900/60 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-200"
        >
            <span className="font-medium">Unsynced changes from your previous visit</span>
            <button
                type="button"
                onClick={() => {
                    void sync({ reason: "manual" }).catch(() => undefined);
                }}
                className="rounded bg-amber-600 px-2 py-0.5 text-black hover:bg-amber-500"
            >
                Sync now
            </button>
            <button
                type="button"
                onClick={dismissUnsyncedBanner}
                className="rounded px-2 py-0.5 text-amber-300 hover:bg-amber-900/60"
            >
                Dismiss
            </button>
        </div>
    );
};

export default SyncControls;
