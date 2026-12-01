---
id: F-001
title: Uploads that never stall or quietly lose edits
scale: feature
parent: S-001
depends_on: []
status: ready
executor: opus-5.5
adrs: [0001, 0002]
---

# F-001 Uploads that never stall or quietly lose edits

Tracking issue: #231 (`docs/issues/issue-231.md`). This feature's implementation issues are its children.

## How It Works

Pressing Sync data, or any **Auto-sync**, always sends every **Staged change** it can. A record that differs from its **Last-synced copy** but has no **Edit time** is sent with the sync's time as its **Edit time** (ADR-0002). A difference that is only a rounding artifact in fractional **Work period** credit counts as no change (ADR-0001). If one record still can't be sent, the others go anyway, and that record stays a **Pending item** with a named warning. When another **Surface** has a newer edit to the same record row, the two are merged field by field. The local edit is never silently dropped. **Settings**, the **Timer** state and the **Project Manager** document are whole-value: the newer copy wins.

## User Flows

1. **Ordinary day.** Complete several fractional **Work periods** and edit some **Tasks**, then sync. The sync finishes, the bar shows "Synced", and the badge is 0. The next sync sends nothing.
2. **A record the server refuses.** One record breaks a database rule. The other records sync, and the bar shows "1 item couldn't sync: Task 'Write report'" with **Details** giving the reason. Every later sync retries that record until it goes through or is discarded.
3. **Two Surfaces, one record.** The desktop app changes a **Task**'s name while the browser app changes its **Estimate**. After both have synced, both changes appear everywhere. In the B/A/B order the e2e test uses (D2), both **Surfaces** show exactly one known **Pending item** until each syncs once more, because each re-derives its whole-value **Project Manager** title from the **Task** after adopting the other **Surface**'s newer **Project Manager** document.

## Acceptance Criteria

- AC-1: After any mix of fractional **Work periods** and **Task** edits, a sync finishes without an error and leaves 0 **Pending items**. The following sync sends nothing.
- AC-2: A record created or changed with no **Edit time**, or with an unreadable one on this **Surface**, is sent with the sync's time as its **Edit time**, for every record type. After the push it is no longer pending.
- AC-3: A difference in `completed_pomodoros` or `duration_minutes` that matches at single precision counts as no change, so the record is neither counted nor sent. A real change to any other field is never hidden.
- AC-4: After the migration, fractional `completed_pomodoros` and `duration_minutes` values come back from the server exactly as they were sent.
- AC-5: A record the server refuses doesn't stop the rest of the sync. It stays a **Pending item**, appears in the named "couldn't sync" warning with a reason, and is retried on every sync.
- AC-6: A record whose server copy has an unreadable **Edit time** is skipped and named in the warning. Every other record syncs.
- AC-7: When the server already has a newer edit to a record row (**Task**, **Habit**, **To-do**, **Goal**, **Pet**, **Energy rating** and the other record types), the local **Staged change** isn't recorded as sent. The next sync merges the two field by field, and no local edit is silently lost. **Settings**, the **Timer** state and the **Project Manager** document are whole-value: when another **Surface** saved a newer copy, the newer copy wins and replaces the whole local copy. No message is shown.
- AC-8: After a timer completion, the **Last-synced copy** of the **Task**, the timer state and the Work period log match what the server stored. The next sync raises no error and shows no phantom **Pending item**.
- AC-9: A Playwright e2e test covers User Flow 3.
- AC-10: Existing behavior is unchanged for deletions, the completion journal and its conflict check, full wipe staying all-or-nothing, the "cannot build a push plan before bootstrap" guard, and checks that apply to the whole upload (e.g. missing login).

## Edge Cases

- Another **Surface** edited the same record row: fields merge one by one. Different fields both survive; the same field goes to the later **Edit time**. No message is shown. **Settings**, the **Timer** state and the **Project Manager** document are whole-value instead: the newer copy wins.
- A record keeps failing: it is retried on every sync with no limit. The warning stays until it goes through or the user discards it with Delete Changes. It is never given up on silently.

## UI and Behavior Details

- Records that can't be sent show amber, non-error text in the sync bar: "1 item couldn't sync: Task 'Write report'", or "3 items couldn't sync" for more than one. A **Details** link opens a short list of each item with a plain reason.
- Everything else in that sync shows as synced. The badge still counts the records that failed.
- Verification includes a Playwright e2e test against local Supabase: two browser contexts signed in as the same owner edit different fields of the same **Task**. Both edits must survive. In the B/A/B order the test uses, both **Surfaces** end with exactly one known **Pending item** until each syncs once more, because each re-derives its whole-value **Project Manager** title after adopting the other **Surface**'s newer **Project Manager** document (D2). The test asserts that known item on both **Surfaces** instead of draining it silently, then syncs each once more to 0.

## Out of Scope

- **Pending item** count accuracy beyond #231's phantom rows (F-B in S-001), list saves (F-C), and **Auto-sync** triggers and retries (F-D).
- Per-task **Project Manager** merge (follow-up).

## Decisions

- Recovery for a record with no **Edit time**: ADR-0002.
- Full-precision credit columns (`completed_pomodoros`, `duration_minutes`) and the legacy comparison: ADR-0001.
- No repair migration or staging schema bump. Stuck records recover on their next sync.
- No compatibility with older installed desktop apps is needed. The owner is the only desktop user and updates after production deploys. Database functions may change signatures freely.
- The database's upload function saves each record on its own and reports two lists: rejected as older (no warning; field-merged next sync) and failed (named warning). Only accepted records advance the **Last-synced copy**. Checks on the whole upload still fail the sync.
- Warning names: the record's own name; derived names for logs, completions and deletions (deletions are named from the **Last-synced copy**); fixed labels for Settings, Timer and Project Manager.
- User decision (D1): the field-by-field merge covers record rows only. **Settings**, the **Timer** state and the **Project Manager** document stay whole-value last-write-wins, so when another **Surface** saved a newer copy, the newer copy wins. A per-task **Project Manager** merge is a follow-up, not part of F-001.
- User decision (D2): after two **Surfaces** edit the same **Task**, each **Surface** may briefly show one **Pending item** until its next sync. Its **Project Manager** title is re-derived from the **Task** after it adopts the other **Surface**'s newer **Project Manager** document. This is accepted known behavior, and the e2e test asserts it openly. Observed in F-002 #246: with the test's B/A/B order, both **Surfaces** show exactly one **Pending item** after the third sync; one more sync each drains both to 0.

## Issues

| Order | Issue | Parallel / Sequential |
|---|---|---|
| 1 | issue-239 | Sequential |
| 2 | issue-240 | Sequential |
| 3 | issue-241 | Sequential |
| 4 | issue-242 | Sequential |
| 5 | issue-243 | Sequential |
| 6 | issue-244 | Sequential (last) |

## Sketch

Proposed issues, all children of #231:

1. **Full-precision Work period credit** (AC-3, AC-4). Migrate both columns and every `::real` cast. Add a single-precision comparison for the two named fields wherever records are compared.
2. **Recover records with missing or unreadable Edit times** (AC-2, AC-6 local half). Covers all 8 push-plan guards, the full-wipe branch, the 4 "locally-created" merge throws, and unreadable local **Edit times**. Task merges move the **Edit time** past the server's.
3. **Completion uses what the server stored** (AC-8). Task, timer and log copies come from the pull. Update the two tests that expect the prediction.
4. **Per-record upload results** (AC-5, AC-7, AC-10). The upload function saves each record on its own and returns rejected-as-older and failed lists. The completion function needs no change once issue 3 reads the task from the pull. The client advances the **Last-synced copy** only for accepted records.
5. **"Couldn't sync" warning** (AC-5, AC-6 server half). A warnings channel from the sync result to the sync bar: amber text, **Details** list, derived names. Server rows with unreadable **Edit times** are skipped into it.
6. **End-to-end verification** (AC-1, AC-9). The Playwright two-**Surface** test, plus the coordinator test that a pull with a rounded value completes with 0 pending and sends nothing next time.

Order: sequential, 1 → 6. Issues 1–3 are logically independent, but all of them edit `merge.ts` and its tests, so running them in parallel would cause merge conflicts inside the single F-001 PR.

## Open Questions

- None
