# Title: Resolve Task links instead of creating a second Task

## Issue Summary

A **Task** exists twice: a timer Task the engine times, and a **Project Manager** Task the board shows, joined by `appTaskId`. When the link is missing or stale, three code paths create a brand-new timer Task, and a fourth creates a Project Manager Task for any unlinked timer Task — so one piece of work becomes two, permanently, and on every Surface that loads. This issue makes the link part of the Task: resolve by matching before creating, repair a stale link instead of creating a twin, and make To-do and Start paths resolve the same way.

**Issues Required**: #292, #293

**Feature**: F-015 · **Executor**: opencode-go/deepseek-v4.1-flash · **Covers**: AC-1, AC-2, AC-3, AC-4, AC-5, AC-10

## Requirements to Complete the Issue

1. R-1: One pure resolver owns link matching. Given a timer Task or a Project Manager Task, it returns the counterpart: first by `appTaskId`, then by the same Project, normalised title, and creation day. It returns exactly-one, none, or several; it never creates, stamps, or writes. (AC-2)
2. R-2: The `StateSyncBridge` legacy linker never creates a timer Task on load. An unlinked Project Manager Task is linked when the resolver finds exactly one timer Task, cleared and re-resolved when its `appTaskId` points at nothing, and left for the duplicate review when the resolver finds several. Only a Task the user creates in this session may create its counterpart. (AC-1, AC-2, AC-4)
3. R-3: The Start paths (`TaskInspector`, `TodaySurface`, and the Timer switch sheet) resolve before creating: when the Task has a link, start it; when the resolver finds a match, link and start it; only when nothing matches do they create one timer Task and write the link. Starting the same unlinked Task twice, or on two Surfaces, leaves one Task. (AC-1, AC-3)
4. R-4: `ensureMetadataForAppTask` never creates a second Project Manager Task for a timer Task. It links to an existing Project Manager Task when the resolver finds one and only creates metadata when none exists, inside the same functional state update that checks again, so two tabs cannot both insert. (AC-1, AC-4)
5. R-5: A stale `appTaskId` is repaired, not preserved: when it points at a missing timer Task, the link is cleared and the resolver runs; the Project Manager Task is never duplicated and the missing timer Task is not recreated. (AC-4)
6. R-6: Starting a **To-do** **Occurrence** whose `currentTaskId` points at a timer Task that does not exist looks for a timer Task whose normalised name equals the To-do's normalised title and whose `created_at` is on the same UTC day as now, excluding Archived timer Tasks. Exactly one match stores its id and starts it; none or several create exactly one timer Task and store its id. A pointer that cannot be resolved is cleared rather than left to create another Task on the next start, and a second Start reuses the stored id. (AC-5)
7. R-7: Removing or archiving one side does not leave the other creating a replacement: a Project Manager Task linked to an Archived timer Task stays linked, and starting it resumes that Task rather than minting a new one. (AC-1)
8. R-8: No load path creates a Task, Project, or link that did not exist. The bridge's derived-field writes (`workedPomos`, `timeSpentMinutes`, `lastWorkedAt`, `estimatePomos`, `status: Done`) and the title re-link heuristic either write only to items that are genuinely linked or are removed if they cannot be made safe. (AC-10)

## Steps to Reproduce the Problem

1. Sign in on two Surfaces and create one Task from the Project Manager on Surface A, with a timer Task and a link, then sync.
2. On Surface B, open **Project Manager** so the Task arrives.
3. Delete `appTaskId` from that Task's stored Project Manager record on B (this is what a stale whole-document merge does to links), reload B.
4. `StateSyncBridge` creates a new timer Task for it. Sync, open A: A now also creates one for its own copy.
5. Result: three timer Tasks on the board for one piece of work, and no path ever merges them.

## Testing

- New `src/lib/pm/taskLink.test.ts` for the resolver: match by `appTaskId`; match by Project + normalised title + creation day; case/whitespace differences in the title; same title in different Projects is no match; same title and Project but a different creation day is no match; several candidates return ambiguous; no candidates return none; nothing is mutated.
- `src/state/ProjectManagerContext.test.tsx`: an unlinked Project Manager Task on load with exactly one timer Task match links and creates nothing (extend the existing bridge tests around `:1159-1190`); with several matches it creates nothing and appears in the review list; a stale `appTaskId` is cleared and re-resolved; `ensureMetadataForAppTask` running twice for the same app task creates one Project Manager Task.
- `src/components/ProjectManager/TaskInspector.test.tsx` and `src/components/TodaySurface.test.tsx`: Start on an unlinked Task with a match links and starts that Task; with no match creates one and stores the link; pressing Start twice creates one.
- `src/state/TodoContext.test.tsx`: a stale `currentTaskId` resolves to the existing Task; an unresolvable pointer clears and then creates at most one.
- `e2e/sync-two-surfaces.spec.ts`: open the same Project Manager Task on both Surfaces and start it on both; assert one timer Task and one Project Manager Task after two syncs.
- `pnpm run build`, `pnpm run lint`, `pnpm run test:unit`, integration suite.

## Context

### New Files

- `src/lib/pm/taskLink.ts` — the pure resolver (R-1). Keep it beside `src/lib/pm/workStart.ts` so the work-start observer can use it too.

```ts
export type TaskLinkMatch = { kind: "linked"; appTaskId: string } | { kind: "unique"; appTaskId: string } | { kind: "none" } | { kind: "ambiguous"; candidates: string[] };

export function resolveTaskLink(input: {
    pmTask: { id: string; title: string; projectId: string | null; createdAt: string; appTaskId?: string };
    tasks: Record<string, { id: string; name: string; created_at: string }>;
}): TaskLinkMatch;
```

### Remove Files

None. Remove the "create for every unlinked Project Manager Task" branch in `StateSyncBridge` and, if it cannot be made safe, the normalized-title re-link heuristic.

### Change Files

#### Legacy linker creates Tasks on load (R-2, R-8)

Code Source: `src/state/StateSyncBridge.tsx:232-313`

Code Description: A `useEffect` selects every non-archived Project Manager Task without `appTaskId`, calls `data.createTask(...)` for each, then writes the link with `data.savePMState(...)`. The guard (`linkingTaskIdsRef`) is per mount and per tab, so a reload or a second Surface runs it again.

Code Change Description: Replace creation with `resolveTaskLink`. Linked or uniquely matched: write the link only. Ambiguous: leave it alone and surface it to the duplicate review (issue-294). Never create from this effect. Remove the per-mount reservation once creation is gone; keep a single in-flight guard if the save is async.

```tsx
// current shape at :246-293 — selection that feeds creation
.filter((t) => !t.isArchived && !t.appTaskId && !linkingTaskIdsRef.current.has(t.id) && !linkFailures[t.id])
```

#### Derived metadata creates Project Manager rows (R-4)

Code Source: `src/state/StateSyncBridge.tsx:217-230`, `src/state/ProjectManagerContext.tsx:718-739` (`ensureMetadataForAppTask`)

Code Description: Every timer Task without Project Manager metadata gets a row created for it, deduped only against the render-time snapshot.

Code Change Description: Resolve first; create only when no Project Manager Task matches, and re-check inside the functional update (the `createTaskLocal` dedupe at `ProjectManagerContext.tsx:563-589` is the pattern). A match writes the link instead.

#### Start paths (R-3)

Code Source: `src/components/ProjectManager/TaskInspector.tsx:264-272`, `src/components/TodaySurface.tsx:194-199`

Code Description: Both do `if (!appId) { createTask(); updateTask({ appTaskId }) }`, creating without looking for an existing Task.

Code Change Description: Call the resolver; link and start on `unique`, start directly on `linked`, create only on `none`. Put the resolve-then-create in one async helper so both call sites cannot drift.

#### Stale links (R-5)

Code Source: `src/lib/pm/workStart.ts:10-15` (`findPMTaskByAppTaskId`)

Code Description: Returns `null` when no timer Task matches, and sorts when several Project Manager Tasks share one `appTaskId` — the code already anticipates duplicates.

Code Change Description: Keep the lookup but make its callers treat `null` as "clear and resolve", not "create another". Add the reverse lookup (Project Manager Task whose `appTaskId` is missing from the timer Tasks) for the bridge's repair pass.

#### To-do occurrence (R-6)

Code Source: `src/state/TodoContext.tsx:336-355`, `src/lib/todos/integration.ts:69-87`

Code Description: Starting an Occurrence uses `todo.currentTaskId`; when the Task is absent it calls `createTask`, and the reconciler later nulls the pointer, which causes another create on the next start.

Code Change Description: Use the resolver before creating. When the pointer is cleared for a stale Task, resolve the existing Task rather than leaving a null that creates on the next start.

#### Derived-field writes that touch unrelated Tasks (R-8)

Code Source: `src/state/StateSyncBridge.tsx:316-393`

Code Description: Rewrites `workedPomos`, `timeSpentMinutes`, `lastWorkedAt`, `estimatePomos`, and `status: Done` for every linked Project Manager Task on mount and on each change, with no baseline guard.

Code Change Description: Only write when the value actually differs, and only for the Tasks whose value differs. This is also what F-014 AC-9 requires; issue-292 removed the blanket document stamp, and this removes the needless per-Task writes that remain.

## Notes

- AC-2's "creation day" comparison uses the same UTC day to avoid a timezone boundary turning a match into a miss.
- The normalised title rule is deliberately narrow: same Project, same day, case- and whitespace-insensitive. It is a repair for legacy data, not a general dedupe.
- Do not archive or delete anything in this issue. Existing duplicate pairs are issue-294's review list.
- The `workStart.ts` comment at `:12-14` shows duplicates were already expected; after this issue that tolerance should be unreachable, but leave the sort as a defensive measure rather than removing it.

- Part of the S-003 fix for #277: a stale Surface must not damage the account.
