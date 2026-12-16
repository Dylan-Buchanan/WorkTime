import { useEffect, useRef, useState } from "react";
import { useAppState } from "./AppStateContext";
import { usePM } from "./ProjectManagerContext";
import { TaskStatus, PMTask } from "./types";
import { useData } from "./DataContext";
import { useSync } from "./SyncContext";
import { findPMTasksWithMissingAppTask, findPMTaskByAppTaskId, registerSyncBridgeMount, workOccupantKey } from "../lib/pm/workStart";
import { isTimerTaskLinkPending, resolveTaskLink } from "../lib/pm/taskLink";

/** One backend task whose estimate diverges from its PM metadata estimate. */
interface PropagationTarget {
    appTaskId: string;
    pmTaskId: string;
    estimatePomos: number;
    desired: number;
    /** True only when the desired target differs from the current backend value. */
    push: boolean;
}

/**
 * Pure divergence scan for the estimate-propagation effect. For every PM task
 * with an app link and a numeric estimate, computes the normalized desired
 * backend target (an integer of at least one). A task only needs a
 * push when its desired target differs from the current backend value; the
 * estimate normalization itself applies on the main path even when no push is
 * needed.
 */
function collectPropagationTargets(
    pmState: { tasks: Record<string, PMTask> },
    appState: { tasks: Record<string, { id: string; target_pomodoros: number; completed_pomodoros: number }> },
): PropagationTarget[] {
    const backendTargets: Record<string, number> = {};
    for (const task of Object.values(appState.tasks)) {
        backendTargets[task.id] = task.target_pomodoros;
    }
    const targets: PropagationTarget[] = [];
    for (const pmTask of Object.values(pmState.tasks)) {
        if (!pmTask.appTaskId) continue;
        if (typeof pmTask.estimatePomos !== "number") continue;
        const current = backendTargets[pmTask.appTaskId];
        if (current === undefined) continue;
        let desired = Math.round(pmTask.estimatePomos);
        if (!Number.isFinite(desired)) desired = 1;
        desired = Math.max(1, desired);
        targets.push({
            appTaskId: pmTask.appTaskId,
            pmTaskId: pmTask.id,
            estimatePomos: pmTask.estimatePomos,
            desired,
            push: desired !== current,
        });
    }
    return targets;
}

export const StateSyncBridge: React.FC = () => {
    const { state: appState, snapshotRevision: appRevision, refresh } = useAppState();
    const { state: pmState, snapshotRevision: pmRevision, updateTask, recordWorkStart, ensureMetadataForAppTask } = usePM();
    const { sync } = useSync();
    const data = useData();

    // Keep a stable reference to updateTask for effects that should only react to app state changes.
    const updateTaskRef = useRef(updateTask);
    useEffect(() => {
        updateTaskRef.current = updateTask;
    }, [updateTask]);

    const pendingTargetsRef = useRef<Record<string, number>>({});
    // Non-null while an estimate propagation batch is running. New effect runs
    // return early so staged writes can never start a second overlapping batch.
    const batchInFlightRef = useRef<Promise<void> | null>(null);
    // Set when a bail-out observed a still-divergent target while a batch was
    // running. The batch's completion schedules one more pass so that edit is
    // propagated instead of silently dropped (React does not re-run an effect
    // just because a ref changed).
    const rerunPendingRef = useRef(false);
    const [rerunTick, setRerunTick] = useState(0);
    const mountedRef = useRef(false);

    useEffect(() => {
        mountedRef.current = true;
        const releaseBridge = registerSyncBridgeMount();
        return () => {
            mountedRef.current = false;
            releaseBridge();
        };
    }, []);

    const lastObservedOccupantRef = useRef<string | null | undefined>(undefined);
    const pendingWorkStartRef = useRef(false);
    const timer = appState?.timer ?? null;
    useEffect(() => {
        if (!appState) {
            lastObservedOccupantRef.current = undefined;
            pendingWorkStartRef.current = false;
            return;
        }
        const key = workOccupantKey(timer);
        if (lastObservedOccupantRef.current === undefined) {
            // The first loaded snapshot is a baseline, not a new occupancy.
            // Reloading must preserve manual status changes and waiting flags.
            lastObservedOccupantRef.current = key;
            return;
        }
        if (key !== lastObservedOccupantRef.current) {
            // Observe null too: stop -> start of the same task is a new
            // occupancy even for historical timers without a window id.
            lastObservedOccupantRef.current = key;
            pendingWorkStartRef.current = key !== null;
        }
        if (!pendingWorkStartRef.current || timer?.kind !== "Work") return;
        const task = findPMTaskByAppTaskId(pmState.tasks, timer.task_id);
        // To-do promotion can start the timer before its metadata row exists.
        // Retry on PM changes until this occupancy has been applied once.
        if (!task) return;
        pendingWorkStartRef.current = false;
        recordWorkStart(task.id);
    }, [appState, timer, pmState.tasks, recordWorkStart]);

    // Propagate estimate changes from PM -> backend targets. Runs before the
    // metadata/progress effects so its pending targets are pre-seeded before
    // they can overwrite a divergent estimate. Every divergent target is staged
    // locally as one batch, the local app view refreshes once, then one bridge
    // sync pushes the batch. A cleanup cancels the remaining work on unmount;
    // a divergent edit observed during the batch schedules one follow-up pass.
    useEffect(() => {
        let cancelled = false;
        const cleanup = () => {
            // Dependency changes re-run this effect while the same batch is
            // notifying AppStateProvider. Only the component's unmount should
            // cancel the detached work; the lifecycle effect runs first and
            // marks mountedRef false during an actual unmount.
            if (!mountedRef.current) cancelled = true;
        };
        if (!pmState || !appState) return cleanup;
        if (batchInFlightRef.current) {
            if (collectPropagationTargets(pmState, appState).some((target) => target.push)) {
                rerunPendingRef.current = true;
            }
            const inFlight = batchInFlightRef.current;
            void inFlight.then(() => {
                if (!cancelled && mountedRef.current && rerunPendingRef.current) {
                    rerunPendingRef.current = false;
                    setRerunTick((value) => value + 1);
                }
            });
            return cleanup;
        }

        const targets = collectPropagationTargets(pmState, appState);
        if (targets.length === 0) return cleanup;

        for (const target of targets) {
            if (target.desired !== target.estimatePomos) {
                updateTaskRef.current(target.pmTaskId, { estimatePomos: target.desired });
            }
            if (target.push) {
                // Pre-seed the pending target before any await so the
                // metadata/progress effects defer to this propagation.
                pendingTargetsRef.current[target.appTaskId] = target.desired;
            }
        }
        const plan = targets.filter((target) => target.push);
        if (plan.length === 0) return cleanup;

        const batch = (async () => {
            let changed = false;
            for (const { appTaskId, desired } of plan) {
                if (cancelled || !mountedRef.current) return;
                try {
                    await data.setTaskTarget(appTaskId, desired);
                    changed = true;
                } catch {
                    // Clear only the pending entry that still holds the
                    // attempted value; a later edit that rekeyed the pending
                    // target survives.
                    if (pendingTargetsRef.current[appTaskId] === desired) {
                        delete pendingTargetsRef.current[appTaskId];
                    }
                }
            }
            if (!changed) return;
            if (cancelled || !mountedRef.current) return;
            try {
                await refresh();
            } catch (err) {
                console.warn("[bridge] failed to refresh the app view", err);
            }
            if (cancelled || !mountedRef.current) return;
            try {
                await sync({ reason: "bridge" });
            } catch (err) {
                console.warn("[bridge] estimate sync failed", err);
            }
        })()
            .catch((err) => {
                console.warn("[bridge] unexpected propagation failure", err);
            })
            .finally(() => {
                batchInFlightRef.current = null;
                // Re-check any divergence that arrived while the batch ran.
                if (!cancelled && mountedRef.current && rerunPendingRef.current) {
                    rerunPendingRef.current = false;
                    setRerunTick((value) => value + 1);
                }
            });
        batchInFlightRef.current = batch;
        return cleanup;
    }, [pmState?.tasks, appState?.tasks, refresh, sync, data, updateTask, rerunTick]);

    // Ensure every backend task has corresponding PM metadata entry. Metadata
    // resolution links an existing unlinked PM Task before considering creation.
    // A timer Task a Start is still linking gets its PM Task from that link.
    useEffect(() => {
        if (!appState) return;
        Object.values(appState.tasks).forEach((task) => {
            if (isTimerTaskLinkPending(task.id)) return;
            const pending = pendingTargetsRef.current[task.id];
            const includeEstimate = pending === undefined || pending === task.target_pomodoros;
            ensureMetadataForAppTask(task.id, {
                title: task.name,
                createdAt: task.created_at,
                ...(includeEstimate ? { estimatePomos: task.target_pomodoros } : {}),
            });
        });
    }, [appState?.tasks, ensureMetadataForAppTask]);

    // Repair missing or stale PM links by resolution only. Loading never
    // creates a timer Task or PM Task; ambiguous matches are left for review.
    // Claims are computed before any write: a timer Task that more than one
    // PM Task resolves to is left alone (never archived, deleted or relinked).
    useEffect(() => {
        // Project Manager can finish a pull while the timer is still archiving completed Tasks.
        if (!pmState || !appState || appRevision < pmRevision) return;
        const timerTasks = appState.tasks;
        const staleIds = new Set(findPMTasksWithMissingAppTask(pmState.tasks, timerTasks).map((task) => task.id));
        const toCheck = Object.values(pmState.tasks).filter(
            (task) => !task.isArchived && (!task.appTaskId || staleIds.has(task.id)),
        );
        const matches = toCheck.map((pmTask) => ({
            pmTask,
            match: resolveTaskLink({ pmTask, tasks: timerTasks, pmTasks: pmState.tasks }),
        }));
        const claims = new Map<string, number>();
        for (const { match } of matches) {
            if (match.kind === "unique") claims.set(match.appTaskId, (claims.get(match.appTaskId) ?? 0) + 1);
        }
        for (const { pmTask, match } of matches) {
            if (match.kind === "linked") continue;
            if (match.kind === "unique") {
                if ((claims.get(match.appTaskId) ?? 0) > 1) {
                    // Several PM Tasks claim this timer Task: ambiguous, left
                    // for the duplicate review. A stale pointer is still cleared.
                    if (pmTask.appTaskId && staleIds.has(pmTask.id)) updateTaskRef.current(pmTask.id, { appTaskId: undefined });
                    continue;
                }
                if (pmTask.appTaskId !== match.appTaskId) updateTaskRef.current(pmTask.id, { appTaskId: match.appTaskId });
            } else if (match.kind === "none") {
                if (pmTask.appTaskId) updateTaskRef.current(pmTask.id, { appTaskId: undefined });
            } else if (pmTask.appTaskId && staleIds.has(pmTask.id)) {
                updateTaskRef.current(pmTask.id, { appTaskId: undefined });
            }
        }
    }, [pmState?.tasks, appState?.tasks, appRevision, pmRevision]);

    // Sync time spent & worked pomodoros to PM metadata. Re-runs when PM Tasks
    // change so a link written by the repair pass picks up its progress; each
    // write is guarded by a value comparison, so it settles instead of looping.
    useEffect(() => {
        if (!appState || !pmState) return;
        const workMinutesSetting = appState.settings.work_minutes;
        const active = appState.timer;
        let activeExtraPomos = 0;
        let activeTaskId: string | null = null;
        if (active && active.kind === "Work" && !active.paused && workMinutesSetting > 0) {
            const start = new Date(active.started_at).getTime();
            const end = new Date(active.ends_at).getTime();
            const now = Date.now();
            const elapsedMs = Math.max(0, Math.min(now, end) - start);
            activeExtraPomos = elapsedMs / 60000 / workMinutesSetting;
            activeTaskId = active.task_id;
        }

        Object.values(pmState.tasks).forEach((pmTask) => {
            if (!pmTask.appTaskId) return;
            const backendTask = appState.tasks[pmTask.appTaskId];
            if (!backendTask) return;
            let worked = backendTask.completed_pomodoros || 0;
            if (pmTask.appTaskId === activeTaskId && activeExtraPomos > 0) {
                worked += Math.min(1, activeExtraPomos);
            }
            const workedRounded = +worked.toFixed(2);
            const minutes = +(workedRounded * Math.max(workMinutesSetting, 0)).toFixed(2);
            const patch: Partial<PMTask> = {};
            let touchedProgress = false;
            if (Math.abs((pmTask.workedPomos || 0) - workedRounded) > 0.01) {
                patch.workedPomos = workedRounded;
                touchedProgress = true;
            }
            if (Math.abs((pmTask.timeSpentMinutes || 0) - minutes) > 0.05) {
                patch.timeSpentMinutes = minutes;
                touchedProgress = true;
            }
            const pendingTarget = pmTask.appTaskId ? pendingTargetsRef.current[pmTask.appTaskId] : undefined;
            const shouldSkipEstimateUpdate = pendingTarget !== undefined && backendTask.target_pomodoros !== pendingTarget;
            if (pendingTarget !== undefined && backendTask.target_pomodoros === pendingTarget && pmTask.appTaskId) {
                delete pendingTargetsRef.current[pmTask.appTaskId];
            }
            if (!shouldSkipEstimateUpdate && typeof pmTask.estimatePomos !== "number") {
                patch.estimatePomos = backendTask.target_pomodoros;
            }
            if (touchedProgress) {
                let latest: string | undefined;
                for (const log of appState.logs ?? []) {
                    if (log.task_id !== pmTask.appTaskId || log.was_break) continue;
                    if (!latest || Date.parse(log.finished_at) >= Date.parse(latest)) latest = log.finished_at;
                }
                if (active && active.kind === "Work" && active.task_id === pmTask.appTaskId) {
                    if (!latest || Date.parse(active.started_at) > Date.parse(latest)) latest = active.started_at;
                }
                if (latest && latest !== pmTask.lastWorkedAt) patch.lastWorkedAt = latest;
            }
            if (Object.keys(patch).length > 0) {
                updateTaskRef.current(pmTask.id, patch);
            }
        });
    }, [pmState?.tasks, appState?.tasks, appState?.timer, appState?.settings.work_minutes, appState?.logs]);

    // Mark PM tasks done when backend tasks complete.
    useEffect(() => {
        if (!pmState || !appState) return;
        Object.values(pmState.tasks).forEach((pmTask) => {
            if (!pmTask.appTaskId) return;
            const backend = appState.tasks[pmTask.appTaskId];
            if (!backend) return;
            if (backend.completed_at && pmTask.status !== "Done") {
                updateTaskRef.current(pmTask.id, { status: "Done" as TaskStatus, completedAt: backend.completed_at });
            }
        });
    }, [pmState?.tasks, appState?.tasks, updateTask]);

    return null;
};

export default StateSyncBridge;
