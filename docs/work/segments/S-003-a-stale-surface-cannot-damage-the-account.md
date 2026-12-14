---
id: S-003
title: A stale Surface cannot damage the account
scale: segment
parent: none
depends_on: []
status: draft
executor: opus-5.5
adrs: [0005]
---

# S-003 A stale Surface cannot damage the account

GitHub issue: #277.

## Goal

A **Surface** that has been away — a phone opened after a week, a browser that just updated, a second machine — cannot delete, move, replace, or duplicate a **Project** or **Task** it never saw. Its own changes still reach the account when nothing contradicts them. When something does, it can take the **account source of truth** in one action.

## Feature Order

| Order | Feature | Depends on | Parallel / Sequential |
| ----- | ------- | ---------- | --------------------- |
| 1     | F-014   | -          | -                     |
| 2     | F-015   | F-014      | Sequential            |
| 3     | F-016   | F-014      | Parallel              |

## Dependency Check

F-014 is the foundation: no other feature can promise anything while one Surface's snapshot can replace another's. F-015 repairs and prevents duplicate **Tasks**, which are caused by links lost in that replacement, so it follows F-014. F-016 is the user's escape hatch and needs an honest merge underneath it; it can run alongside F-015. No cycles, every feature is in this segment, and `workfiles.py check` passes.

## Done When

- Two **Surfaces** that both changed **Project Manager** state converge, with no **Task** or **Project** dropped, moved to the wrong **Status**, or created twice.
- One **Task** is one **Task** on every Surface after any sequence of loads and syncs.
- A Surface that is behind can take the **account source of truth** in one press, with no typed confirmation.
- Opening the app on an unchanged Surface stages nothing.

## Orchestrator Notes

- Do F-014 first. Do not ship F-016's take action on top of a whole-document merge; it would present a choice that cannot hold.
- `docs/architecture.md` "Upload and merge" changes with F-014: [ADR 0005](../../adr/0005-project-manager-merges-per-task-and-project.md) replaces whole-value last-write-wins for the **Project Manager** document only. **Settings**, **Timer** state, habits, to-dos, goals, pets, energy, and GitHub repository preferences keep their current rules.
- The regression proof is `e2e/sync-two-surfaces.spec.ts`, which already models two Surfaces against the real stack. Extend it; do not replace its existing assertions about field merges and Pending item counts.
- The three features sit in different layers (merge core plus the `apply_staged_sync` RPC, Project Manager linking and read normalization, sync UX). The segment is one PR if the user chooses; say so in the PR description rather than splitting by feature.
- F-015's duplicate review is the only new destructive-looking control. It must never merge automatically; work history moves to the keeper and the duplicate is **Archived**, never destroyed.

## Test Environment

- Start command (and how to stop it): `pnpm dev` (Vite dev server); stop with Ctrl+C.
- Base URL / port: <http://localhost:3000> and <http://127.0.0.1:3000>.
- Test accounts and fixtures: local Supabase test user `dbuchananh@gmail.com` / `Test123!`, created by `supabase/seed.sql` with representative projects, tasks, habits, to-dos, goals, and pet data.
- Seed / reset procedure: `supabase db reset` (replays the seed; it is idempotent). Never run the seed against a hosted project.
- Surface type: web. Two Surfaces are two separate browser profiles or two Playwright contexts; `e2e/helpers.ts` already provides `openSecondSurface`.

## Sketch

- F-014 **Project Manager changes merge per Task and Project** — per-item merge on the client and in the RPC, no derived writes, no invented reads. Rough issues: the merge core and RPC change.
- F-015 **One Task stays one Task** — link integrity on every write path, no invented data on read, duplicate review. Rough issues: link integrity plus read normalization; duplicate review and folding.
- F-016 **A Surface that is behind takes the account source of truth** — behind marker, lock and spinner, notice, take, per-item keep. Rough issues: detection, lock and notice; take and keep review.

## Open Questions

- The exact scope of F-016's editing lock, and what happens when the pull that would clear it fails. See F-016.
- The storage shape for F-014's per-item merge. See F-014.
