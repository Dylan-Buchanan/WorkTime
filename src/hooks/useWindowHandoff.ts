import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppState } from "../state/AppStateContext";
import { isWhatsNextCandidate } from "../lib/whatsNext";
import { findPMTaskByAppTaskId, isSyncBridgeMounted } from "../lib/pm/workStart";
import { ensureLinkedTimerTask } from "../lib/pm/taskLink";
import { usePM } from "../state/ProjectManagerContext";

/** Observe the existing linker; all timer commands use the latest contexts. */
export function useWindowHandoff(onSuccess: () => void, sheet?: { reference: Date }) {
    const fallbackReference = useRef(new Date());
    const reference = sheet?.reference ?? fallbackReference.current;
    const app = useAppState();
    const pm = usePM();
    const current = useRef({ app, pm, onSuccess, reference });
    useLayoutEffect(() => { current.current = { app, pm, onSuccess, reference }; });
    const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
    const [linkErrors, setLinkErrors] = useState<Record<string, string>>({});
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const operation = useRef(0);
    const joining = useRef(false);
    const pendingId = useRef<string | null>(null);

    const cancel = () => {
        operation.current += 1;
        pendingId.current = null;
        joining.current = false;
        setBusyTaskId(null);
        setError(null);
        setNotice(null);
        setLinkErrors({});
    };
    useEffect(() => () => { operation.current += 1; }, []);

    const eligibleTask = (id: string) => {
        const { app: latest, pm: latestPM, reference: at } = current.current;
        const task = latestPM.state.tasks[id];
        const occupant = latest.state?.timer?.kind === "Work"
            ? findPMTaskByAppTaskId(latestPM.state.tasks, latest.state.timer.task_id)?.id ?? null
            : null;
        if (!isWhatsNextCandidate(task, {
            backendTasks: latest.state?.tasks ?? {}, projects: latestPM.state.projects,
            currentOccupantId: occupant, reference: at,
        })) throw new Error("This task is no longer eligible. Choose another task.");
        return task;
    };

    const start = async (id: string, token: number) => {
        joining.current = true;
        try {
            const task = eligibleTask(id);
            const latest = current.current.app;
            const latestPM = current.current.pm;
            if (!latest.state) throw new Error("Timer state is still loading. Try again.");
            let appTaskId: string;
            try {
                const result = await ensureLinkedTimerTask({
                    pmTask: task,
                    pmTasks: latestPM.state.tasks,
                    tasks: latest.state.tasks ?? {},
                    createTimerTask: (title, target, id) => latest.createTask(title, target, id),
                    writeLink: (linkedId) => latestPM.updateTask(id, { appTaskId: linkedId }),
                });
                appTaskId = result.appTaskId;
            } catch (err) {
                if (operation.current === token) {
                    setLinkErrors((prev) => ({ ...prev, [id]: err instanceof Error ? err.message : String(err) }));
                }
                return;
            }
            // Closing during an awaited create/link cancels the pending choice.
            if (operation.current !== token) return;
            try {
                const ready = eligibleTask(id);
                const timerState = current.current.app.state ?? latest.state;
                if (timerState.timer && timerState.timer.kind !== "Work") {
                    await current.current.app.setActiveTask(appTaskId);
                    if (operation.current === token) setNotice(`${ready.title} is lined up for the next focus window.`);
                } else {
                    if (timerState.timer?.paused) await current.current.app.resumeTimer({ handoff: true });
                    // Closing during an awaited resume cancels the pending choice.
                    if (operation.current !== token) return;
                    eligibleTask(id);
                    await current.current.app.startTaskWork(appTaskId);
                    if (operation.current === token) current.current.onSuccess();
                }
            } catch (err) {
                if (operation.current === token) setError(err instanceof Error ? err.message : String(err));
            }
        } catch (err) {
            if (operation.current === token) setError(err instanceof Error ? err.message : String(err));
        } finally {
            if (operation.current === token) {
                joining.current = false;
                setBusyTaskId(null);
            }
        }
    };

    const select = (id: string) => {
        if (joining.current || pendingId.current) return;
        const token = ++operation.current;
        setError(null);
        setNotice(null);
        try { eligibleTask(id); } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
            return;
        }
        setBusyTaskId(id);
        const legacySheetWait = sheet !== undefined && !isSyncBridgeMounted() && !!current.current.pm.state.meta;
        if (legacySheetWait && !current.current.pm.state.tasks[id]?.appTaskId) {
            pendingId.current = id;
            return;
        }
        void start(id, token);
    };

    // Without the mounted bridge, keep the sheet's out-of-band link wait only
    // for legacy harnesses; the app's mounted bridge always uses the helper.
    useEffect(() => {
        if (!busyTaskId || pendingId.current !== busyTaskId) return;
        try { eligibleTask(busyTaskId); } catch (err) {
            pendingId.current = null;
            operation.current += 1;
            setBusyTaskId(null);
            setError(err instanceof Error ? err.message : String(err));
            return;
        }
        const failure = pm.linkFailures[busyTaskId];
        if (failure !== undefined) {
            pendingId.current = null;
            setBusyTaskId(null);
        } else if (pm.state.tasks[busyTaskId]?.appTaskId) {
            pendingId.current = null;
            void start(busyTaskId, operation.current);
        }
    });
    useEffect(() => {
        if (!busyTaskId || pendingId.current !== busyTaskId) return;
        const id = busyTaskId;
        const timeout = window.setTimeout(() => {
            if (pendingId.current !== id) return;
            pendingId.current = null;
            operation.current += 1;
            setLinkErrors((prev) => ({ ...prev, [id]: "Preparing this task timed out after 15 seconds. Please retry." }));
            setBusyTaskId(null);
        }, 15_000);
        return () => window.clearTimeout(timeout);
    }, [busyTaskId]);

    return {
        busyTaskId, error, notice, select, cancel,
        linkErrorOf: (id: string) => linkErrors[id] ?? pm.linkFailures[id],
        linkStateOf: (id: string): "ready" | "preparing" | "failed" => {
            if (linkErrors[id] !== undefined || pm.linkFailures[id] !== undefined) return "failed";
            return busyTaskId === id ? "preparing" : "ready";
        },
        retry: (id: string) => {
            setLinkErrors((prev) => { const next = { ...prev }; delete next[id]; return next; });
            pm.retryLink(id);
            select(id);
        },
    };
}
