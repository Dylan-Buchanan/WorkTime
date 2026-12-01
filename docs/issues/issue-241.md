# Title: Sync: after a timer completion, record what the server stored instead of the timer's prediction

## Issue Summary

When a completed timer wins the server's completion check, `applyCompletionWinner` replaces the **Last-synced copy** of the task, the timer state and the Work period log with the journal's own predictions (`entry.taskAfter`, `entry.resultTimerState`, `entry.log`, all at `entry.completedAt`). It does this *after* the coordinator has already pulled and merged the server's actual result. When the server's row differs from the prediction, the local record ends up different from its **Last-synced copy** with no **Edit time**. Examples: `completed_pomodoros` rounded, another **Surface** moved the timer on, or the server rejected the task write as older. That is the verified cause of the "differs from the baseline but has no updated_at stamp" failure in #231, and the source of phantom log **Pending items**.

The fix: the winner path takes the task, timer and log copies from the fresh pull, never from the prediction.

Parent tracking issue: #231. Feature file: `docs/work/features/F-001-uploads-never-stall.md`.

**Issues Required**: #240

**Feature**: F-001 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-8

## Requirements to Complete the Issue

1. R-1: `applyCompletionWinner` receives the fresh pull (`applyCompletionWinner(record, entry, freshPull)`). `SyncCoordinator.resolveCompletion` passes the snapshot it just pulled.
2. R-2: For the completed task, the timer state and the completion's log, the **Last-synced copy** equals the corresponding rows of `freshPull`. If a row is absent from the pull (e.g. the task was deleted on another **Surface**), its **Last-synced copy** entry is absent too. Nothing is ever taken from `entry.taskAfter`, `entry.resultTimerState` or `entry.log`.
3. R-3: The winner still removes exactly the resolved journal entry (generation key + sequence), stays idempotent (applying it twice gives the same record), and never touches a later local timer or later task edits.
4. R-4: After the winner, any record whose local value differs from the new **Last-synced copy** is either equal to the copy or carries an **Edit time** (the merge already stamps divergent values). So the next `buildPushPlan` neither throws nor creates a phantom upsert for a rounded value.
5. R-5: `applyCompletionLoser` is unchanged.

## Steps to Reproduce the Problem

1. On the local stack, run a Work period on a task with fractional `completed_pomodoros`, and let it complete naturally.
2. Sync. The completion wins, but the server stores the rounded value (until #239 lands), or another **Surface** has since edited the task.
3. The next sync stops with `Task "<id>" differs from the baseline but has no updated_at stamp`. After #240 it no longer stops, but the task is needlessly re-sent.

## Testing

- `src/lib/data/sync/timerCompletions.test.ts`:
  - Update "removes the journal entry and incorporates the completion into the baseline" (~:263, assertions ~:274-277). The baseline task, timer and log now equal the fresh pull's rows, not `taskAfter` / `resultTimerState` / `log`.
  - New: the fresh pull holds `completed_pomodoros: 0.3` while `taskAfter` holds `0.30000000000000004`. After the winner, `buildPushPlan` does not throw and contains no task upsert.
  - New: the fresh pull holds a different timer, because another **Surface** moved on. After the winner, the plan does not throw.
  - New: the fresh pull lacks the task. The baseline has no row for it.
  - Keep the idempotency test (~:286), now passing the pull.
- `src/lib/data/sync/SyncCoordinator.test.ts`: update "resolves a completion winner and incorporates it into the baseline" (~:509, assertion ~:528) to expect the pulled rows. Add: a sync whose post-completion pull returns a rounded task completes with `pendingCount` 0, and the following sync pushes nothing.
- `src/lib/data/StagedDataAccess.test.ts` (~:1350): update the call site.
- `pnpm test:unit` passes.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Completion winner (R-1 to R-3)

Code Source: `src/lib/data/sync/timerCompletions.ts` (`applyCompletionWinner`, ~:129-152)
Code Description: Removes the resolved journal entry and moves the completion's effects into the **Last-synced copy**.
Code Change Description: Take the task, timer and log rows from `freshPull` (`SyncSnapshot`: `tasks[id]`, `timerState`, `logs[logId]`) instead of from `entry`. Keep the `completed: true` flag that the pulled timer row carries; if the pull's timer is absent, follow the same convention `mergePulledSnapshot` uses.
Files Using: `src/lib/data/sync/SyncCoordinator.ts` (`resolveCompletion`, ~:344-357), `src/lib/data/StagedDataAccess.test.ts`

```ts
const baseline = {
    ...record.lastSynced,
    timerState: { value: clone(entry.resultTimerState), updatedAt: entry.completedAt, completed: true },
    logs: { ...record.lastSynced.logs, [entry.log.id]: clone(entry.log) },
};
if (entry.taskAfter) {
    baseline.tasks = {
        ...record.lastSynced.tasks,
        [entry.taskAfter.id]: { value: clone(entry.taskAfter), updatedAt: entry.completedAt },
    };
}
```

#### Coordinator call (R-1)

Code Source: `src/lib/data/sync/SyncCoordinator.ts` (~:349-357)

```ts
const freshPull = await this.remote.pull(this.ownerId);
await this.store.update(this.ownerId, (current) => mergePulledSnapshot(current, freshPull, now).record);
await this.store.update(this.ownerId, (current) =>
    applied ? applyCompletionWinner(current, entry) : applyCompletionLoser(current, entry, freshPull, now),
);
```

## Notes

- `mergePulledSnapshot` already sets `lastSynced` from the same pull, so for most records the winner only needs to stop overwriting. Read the merge result before deciding whether any explicit copy is needed. The tests above are the contract.
