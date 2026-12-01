# Title: Sync bar: keep the pending badge steady while a sync runs

## Issue Summary

During a sync, the coordinator writes to the staging store several times: after the merge, after each timer-completion pull and resolution, and after the push commit. `SyncContext` recounts the badge on every store notification (`src/state/SyncContext.tsx:174-181`), so the number jumps around mid-sync even when nothing the user did changed. This issue holds the badge at its pre-sync value, adds records the user edits during the sync, and updates to the real count when the sync ends.

Feature file: `docs/work/features/F-002-pending-count-you-can-trust.md`. Segment: S-001.

**Issues Required**: #246

**Feature**: F-002 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-7

## Requirements to Complete the Issue

1. R-1: `LocalStagingStore.update` accepts an optional origin, `update(ownerId, mutate, { origin: "sync" })`. Listeners receive `{ origin: "sync" | "local" | "external" }`. All `SyncCoordinator` writes pass `"sync"`. `replaceFromExternal` and `storage`-event refreshes are `"external"`. Everything else defaults to `"local"`.
2. R-2: When a sync starts, `SyncContext` captures `K0 = pendingRecordKeys` (from #246). Until the sync ends, the badge shows `|K0 ∪ K_local|`, where `K_local` is the set of keys pending at the latest `"local"` write that weren't in the last observed set. `"sync"` writes never change the badge mid-sync. Either expose the keys through `DataAccess`, or expose a `pendingKeys()` accessor and compute the union in the context.
3. R-3: When the sync ends (success, warning or error), the badge shows the real `pendingCount()`.
4. R-4: `"external"` writes during a sync may update the badge (another tab's sync). It settles at sync end.
5. R-5: Outside a sync, behavior is unchanged: every notification recounts.
6. R-6: The "success → idle on a new local edit" status behavior (`SyncContext.tsx:179`) reacts only to `"local"` writes, so the sync's own commit no longer resets "Synced".

## Testing

- `src/state/SyncContext.test.tsx`:
  - With a fake data layer whose sync performs three `"sync"`-origin writes that change the count, the badge value stays at the pre-sync count throughout and equals the final count after resolve.
  - A `"local"` edit to a new record during the sync raises the badge by 1 immediately.
  - A `"local"` edit to a record already in `K0` doesn't raise it.
  - After a sync error, the badge shows the real count.
  - Outside a sync, a notification recounts.
- `src/lib/data/staging/LocalStagingStore.test.ts`: listeners receive the origin passed to `update`. The default is `"local"`.
- `src/lib/data/sync/SyncCoordinator.test.ts`: every coordinator write passes `"sync"`. Use a spy store or a listener assertion.
- `src/components/SyncControls.test.tsx` (~:47, badge during sync): update to the new steady behavior.
- `pnpm test:unit` passes.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Store notifications (R-1)

Code Source: `src/lib/data/staging/LocalStagingStore.ts` (`update` ~:437, `subscribe` / `notify` ~:550-584)
Code Change Description: Thread an origin through `update` → `notify` → listeners. Keep the Web Locks behavior unchanged.

```ts
private notify(ownerId: string): void {
    const set = this.listeners.get(ownerId);
    if (!set) return;
    for (const listener of [...set]) {
        try { listener(); } catch { /* … */ }
    }
}
```

#### Coordinator writes (R-1)

Code Source: `src/lib/data/sync/SyncCoordinator.ts` (`store.update` calls at ~:271, :303, :335, :350, :353)
Code Change Description: Pass `{ origin: "sync" }`.

#### Sync context (R-2 to R-6)

Code Source: `src/state/SyncContext.tsx` (`sync` callback ~:48-85; subscription ~:174-181)

```ts
useEffect(() => {
    return data.subscribe(() => {
        setPendingCount(data.pendingCount());
        setInitialized(data.isInitialized());
        setRevision((value) => value + 1);
        setStatus((prev) => (prev === "success" ? "idle" : prev));
    });
}, [data]);
```

Code Change Description: Track whether a sync is in flight, along with `K0` and the keys seen so far. Use the listener's origin to decide whether to recount, union, or ignore. `revision` still bumps on every write so consumer contexts reread their views.

## Notes

- `StagedDataAccess.subscribe` wraps the store subscription. Pass the origin through it.
