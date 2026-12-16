import { useEffect, useRef, useState } from "react";
import type { DuplicateGroup } from "../../lib/pm/duplicates";

interface Props {
    groups: DuplicateGroup[];
    onClose: () => void;
    onKeep: (key: string, keeperId: string) => Promise<void>;
}

export function DuplicateTasksDialog({ groups, onClose, onKeep }: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [choices, setChoices] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const previous = document.activeElement;
        const element = dialog.current!;
        element.showModal();
        element.querySelector("button")?.focus();
        return () => {
            element.close();
            if (previous instanceof HTMLElement) previous.focus();
        };
    }, []);

    async function keep(key: string) {
        setError(null);
        setSaving(true);
        try {
            await onKeep(key, choices[key]);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not archive the other Tasks. Try again.");
        } finally {
            setSaving(false);
        }
    }

    return (
        <dialog ref={dialog} role="dialog" aria-modal="true" aria-labelledby="duplicate-title"
            className="m-auto max-h-[85vh] w-[min(42rem,94vw)] rounded-xl border border-neutral-700 bg-neutral-950 p-0 text-sm text-neutral-100 backdrop:bg-black/60"
            onClick={event => { if (event.target === event.currentTarget) onClose(); }}
            onKeyDown={event => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    onClose();
                }
            }}>
            <div className="space-y-4 p-5">
                <div className="flex items-center justify-between">
                    <h2 id="duplicate-title" className="text-lg font-semibold">Possible duplicates</h2>
                    <button type="button" className="rounded bg-neutral-800 px-3 py-1" onClick={onClose}>Close</button>
                </div>
                <p>Choose one Task to keep in each group. Keep will archive the others in that group.</p>
                {error && <p role="alert" className="text-red-300">{error}</p>}
                {groups.map(({ key, members }, index) => (
                    <section key={key} aria-label={`Group ${index + 1}`} className="space-y-2 border-t border-neutral-800 pt-3">
                        <h3 className="font-medium">Group {index + 1}</h3>
                        {members.map(member => (
                            <label key={member.pmTaskId} className="block cursor-pointer space-y-2 rounded-lg border border-neutral-700 p-3 has-[:checked]:border-amber-600">
                                <strong className="block break-words">{member.title || "Untitled"}{member.isDone && " (Done)"}</strong>
                                <span className="grid gap-1 text-xs text-neutral-300 sm:grid-cols-2">
                                    <span>{member.projectName ?? "No Project"}</span>
                                    <span>Created {new Date(member.createdAt).toLocaleDateString()}</span>
                                    <span>Work periods {member.workedPomos}</span>
                                    <span>Time worked {member.timeSpentMinutes} min</span>
                                    <span>Last worked {member.lastWorkedAt ? new Date(member.lastWorkedAt).toLocaleString() : "Never"}</span>
                                    <span>Estimate {member.estimatePomos || "None"}</span>
                                    <span>Resume note {member.hasResumeNote ? "Yes" : "No"}</span>
                                </span>
                                <span className="flex items-center gap-2">
                                    <input type="radio" name={key} disabled={saving} checked={choices[key] === member.pmTaskId}
                                        onChange={() => setChoices({ ...choices, [key]: member.pmTaskId })} />
                                    Keep this one
                                </span>
                            </label>
                        ))}
                        <button type="button" className="rounded bg-amber-200 px-4 py-1.5 font-medium text-neutral-950 disabled:opacity-40"
                            disabled={saving || !choices[key]} onClick={() => void keep(key)}>Keep</button>
                    </section>
                ))}
            </div>
        </dialog>
    );
}
