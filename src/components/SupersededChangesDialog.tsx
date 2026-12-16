import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useOptionalSync } from "../state/SyncContext";
import type { SupersededResolution } from "../lib/data/DataAccess";
import type { SupersededChange, SupersededSide } from "../lib/data/staging/types";

/** Stable id for the superseded-changes Review dialog. */
export const SUPERSEDED_REVIEW_ID = "sync-superseded-review";

const SUPERSEDED_ENTITY_WORDS: Readonly<Record<string, string>> = {
    task: "Task", log: "Work period", habit: "Habit", habitCompletion: "Habit check-off",
    todo: "To-do", todoCompletion: "To-do completion", goalTracker: "Goal tracker", goal: "Goal",
    goalCheckIn: "Check-in", petActivity: "Pet activity", petSchedule: "Pet schedule item", petNap: "Pet nap",
    energy: "Energy rating", petWeight: "Pet weight", petTrainingSkill: "Training skill", petFixation: "Fixation",
    petNotableEvent: "Pet event", pm_project: "Project", pm_task: "Task", settings: "Settings", timer: "Timer",
    pmMeta: "Project Manager settings", petProfile: "Pet profile",
};

function primaryName(side: SupersededSide): string | null {
    if (side.kind !== "value" || side.value === null || typeof side.value !== "object") return null;
    const value = side.value as Record<string, unknown>;
    const candidate = [value.name, value.title, value.label].find(
        (entry) => typeof entry === "string" && entry !== "",
    );
    return typeof candidate === "string" ? candidate : null;
}

/** The record's entity word plus its name from either side of the journal. */
export function supersededChangeLabel(change: SupersededChange): string {
    const word = SUPERSEDED_ENTITY_WORDS[change.entity] ?? "Record";
    const name = primaryName(change.localValue) ?? primaryName(change.accountValue);
    return name === null ? word : `${word} '${name}'`;
}

function SideValue({ side }: { side: SupersededSide }) {
    if (side.kind === "deleted") {
        return <span className="text-neutral-300">Deleted</span>;
    }
    const value = side.value;
    if (value === null) return <span className="text-neutral-300">None</span>;
    if (typeof value !== "object") {
        return <span className="text-neutral-200">{String(value)}</span>;
    }
    const record = value as Record<string, unknown>;
    const primary = primaryName(side);
    if (primary !== null) {
        const rest = Object.fromEntries(
            Object.entries(record).filter(([key]) => key !== "name" && key !== "title" && key !== "label"),
        );
        const hasRest = Object.keys(rest).length > 0;
        return (
            <span className="text-neutral-200">
                <span>{primary}</span>
                {hasRest && (
                    <span className="ml-1 break-all text-[10px] text-neutral-400">{JSON.stringify(rest)}</span>
                )}
            </span>
        );
    }
    return <span className="break-all text-neutral-200">{JSON.stringify(record)}</span>;
}

export interface SupersededChangesDialogProps {
    onClose: () => void;
    changes?: SupersededChange[];
    onResolve?: (key: string, resolution: SupersededResolution) => Promise<void>;
}

/**
 * Per-item Review for the superseded-changes journal. Every entry offers the
 * default primary action "Use the account's" and the secondary "Keep mine".
 * Closing, dismissing or navigating away never edits the journal or any staged
 * value; only an explicit row action resolves one entry.
 */
export const SupersededChangesDialog: React.FC<SupersededChangesDialogProps> = ({
    onClose,
    changes: changesProp,
    onResolve,
}) => {
    const sync = useOptionalSync();
    const changes = changesProp ?? sync?.supersededChanges ?? [];
    const resolve = onResolve ?? sync?.resolveSupersededChange;
    const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [onClose]);

    if (changes.length === 0) return null;

    const choose = async (key: string, resolution: SupersededResolution) => {
        if (!resolve) return;
        setFailure(null);
        try {
            await resolve(key, resolution);
        } catch (err) {
            setFailure({ key, message: err instanceof Error ? err.message : String(err) });
        }
    };

    return createPortal(
        <div
            className="fixed inset-0 z-50 bg-black/70 px-4 backdrop-blur-sm"
            onClick={onClose}
        >
            <div
                id={SUPERSEDED_REVIEW_ID}
                role="dialog"
                aria-modal="true"
                aria-labelledby="superseded-changes-title"
                data-testid="superseded-review"
                onClick={(event) => event.stopPropagation()}
                className="absolute left-1/2 top-1/2 max-h-[calc(100vh-2rem)] w-[min(42rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-neutral-700 bg-neutral-900 p-4 text-neutral-200 shadow-xl"
            >
                <h2 id="superseded-changes-title" className="text-sm font-semibold">Superseded changes</h2>
                <p className="mt-1 text-xs leading-relaxed text-neutral-400">
                    Choose what to keep for each staged change the account source of truth already replaced.
                </p>
                <ul className="mt-3 space-y-2">
                    {changes.map((change) => (
                        <li
                            key={change.key}
                            data-testid="superseded-review-item"
                            data-superseded-key={change.key}
                            className="rounded border border-neutral-800 bg-neutral-950/50 p-3 text-xs"
                        >
                            <h3 className="font-medium text-neutral-100">{supersededChangeLabel(change)}</h3>
                            <dl className="mt-2 grid gap-1">
                                <div className="flex flex-wrap gap-x-2">
                                    <dt className="text-neutral-500">This Surface had</dt>
                                    <dd><SideValue side={change.localValue} /></dd>
                                </div>
                                <div className="flex flex-wrap gap-x-2">
                                    <dt className="text-neutral-500">Account source of truth has</dt>
                                    <dd><SideValue side={change.accountValue} /></dd>
                                </div>
                            </dl>
                            {failure?.key === change.key && (
                                <p role="alert" className="mt-2 text-red-300">
                                    Couldn't save your choice. {failure.message}
                                </p>
                            )}
                            <div className="mt-3 flex flex-wrap gap-2">
                                <button
                                    type="button"
                                    onClick={() => choose(change.key, "use-account")}
                                    className="rounded bg-amber-600 px-2.5 py-1 text-xs font-medium text-black hover:bg-amber-500"
                                >
                                    Use the account's
                                </button>
                                <button
                                    type="button"
                                    onClick={() => choose(change.key, "keep-mine")}
                                    className="rounded border border-neutral-700 px-2.5 py-1 text-xs text-neutral-200 hover:bg-neutral-800"
                                >
                                    Keep mine
                                </button>
                            </div>
                        </li>
                    ))}
                </ul>
                <div className="mt-4 flex justify-end">
                    <button
                        type="button"
                        onClick={onClose}
                        className="rounded border border-neutral-700 px-3 py-1.5 text-xs hover:bg-neutral-800"
                    >
                        Close
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    );
};

export default SupersededChangesDialog;
