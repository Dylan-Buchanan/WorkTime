---
id: F-013
title: Hiding GitHub repositories
scale: feature
parent: none
depends_on: []
status: ready
executor: opus-5.5
adrs: []
---

# F-013 Hiding GitHub repositories

GitHub issue: #280.

## How It Works

The GitHub integration card on the Integrations page gains a per-repository **Hide** action. Hiding a repository makes it a **Hidden repository** (see `GLOSSARY.md`): it disappears from the card's repository list and from every other repository list fed by the same source, and it is not synced while hidden. Hiding is reversible in the card itself — a header indicator shows how many repositories are hidden, and a show-hidden toggle reveals them in their own labelled section where each can be unhidden.

Hiding changes nothing on GitHub, deletes nothing, and unlinks nothing. The repository's existing sync selection and per-repository options (project, label filter, include-closed) are stored untouched, so unhiding restores the repository exactly as it was — except that while hidden it takes no part in syncing.

The hidden flag is synced account data, stored alongside the repository's other preferences, so it applies on every **Surface** and survives the repository list being re-enumerated. The show-hidden toggle itself is not stored: it is page-local view state, off every time the card loads, like the existing "Show archived" toggles elsewhere in the app.

## User Flows

**Hiding a repository.** Pressing Hide on a repository row removes it from the visible list immediately, with an Undo affordance. Undoing restores it to its place in the list. There is no confirmation dialog — hiding is reversible, and undo catches a misclick.

**Finding hidden repositories.** The card header shows a "Hidden repositories (n)" indicator whenever at least one repository is hidden, even while the toggle is off, so recovery is always discoverable from the card.

**Unhiding.** Turning on the show-hidden toggle reveals a separate "Hidden repositories" section below the visible list. Each hidden repository keeps its full row — selection checkbox, stale badge if any, project/label/include-closed options — plus an Unhide action. Pressing Unhide returns the repository to the visible list with its previous selection and options intact; the hidden count drops.

**Searching.** With the toggle off, search matches visible repositories only. With it on, search filters both the visible list and the hidden section.

**Syncing.** A hidden repository is never synced: bulk sync excludes it even if it is selected, and its row offers no Sync action while hidden, including when revealed by the show-hidden toggle (the toggle is for managing hidden repositories, not for using them). Its selection checkbox can still be changed in the hidden section, taking effect once it is unhidden.

**Selecting all.** Select-all in the header applies to the visible list only; it never silently selects hidden repositories.

**Everything is hidden.** If every repository is hidden, the visible list shows a distinct empty state naming that fact, with the show-hidden control still reachable — distinct from both the no-repositories-yet state and the no-search-match state.

**Stale repositories.** A repository that is no longer accessible on GitHub can be hidden like any other. Hiding it changes nothing about its existing stale treatment (already excluded from sync and from the attach picker).

**Removing.** Removing a repository, or disconnecting the GitHub integration, erases its hidden state with its row. There is no kept list of formerly hidden repositories.

## Acceptance Criteria

- AC-1: Each repository row in the card offers a Hide action; pressing it hides the repository immediately (no confirmation dialog) and offers Undo, which fully restores it.
- AC-2: A Hidden repository does not appear in any repository list: not in the card's visible list, and not in the External issue attach picker.
- AC-3: A Hidden repository is not synced: bulk sync excludes it even when it is selected, and no per-repository Sync action is available for it while hidden, including in the show-hidden section.
- AC-4: Hiding preserves the repository's `selected` state and its project, label-filter, and include-closed options unchanged; unhiding restores the repository with exactly those values.
- AC-5: The hidden flag is synced account data stored with the repository's other preferences: it applies across Surfaces, is scoped per GitHub owner, and survives repository re-enumeration (new or reappearing rows do not lose a stored hidden preference).
- AC-6: The show-hidden toggle is page-local and defaults to off on every card load; when on, hidden repositories appear in a separate labelled section below the visible list with their normal row controls (selection, options) plus Unhide.
- AC-7: Search filters the visible list when the toggle is off; when the toggle is on, search filters both sections.
- AC-8: When at least one repository is hidden, the card header shows a "Hidden repositories (n)" indicator regardless of toggle state.
- AC-9: When every repository is hidden, the visible list shows a distinct all-hidden empty state with the show-hidden control reachable, separate from the zero-repositories and no-search-match states.
- AC-10: Select-all applies to visible repositories only and never changes a hidden repository's selection.
- AC-11: A stale (no longer accessible) repository can be hidden and unhidden like any other; its stale sync/attach exclusion is unchanged.
- AC-12: Removing a repository or disconnecting the integration erases its hidden state with its row; no tombstone of hidden repositories is kept.
- AC-13: Hiding and unhiding make no change on GitHub itself, delete no WorkTime data beyond the hidden flag and its clearing, and do not unlink or alter any Task or External issue.
- AC-14: "Hidden repository" is the glossary term (`GLOSSARY.md`); the UI copy uses hide/unhide wording, never "archive" for repositories.

## UI and Behavior Details

- **Hide action:** on each repository row in the visible list, alongside the existing row actions (Sync, Remove, expand options). Labelled "Hide" with the repository's name in its accessible name, matching the existing per-row accessible-name pattern (`Select <fullName>`, etc.).
- **Undo:** an immediate, transient Undo affordance after a hide (toast or inline, following whatever feedback pattern the card already uses for row actions), restoring the row at its previous position.
- **Header indicator:** "Hidden repositories (n)" in the card header near the search/select-all controls, present only when n > 0. It is the discoverable counterpart of the toggle.
- **Show-hidden toggle:** a checkbox/toggle next to that indicator, following the existing "Show archived (n)" pattern used in `TrackerRail` and the page-level archived toggles. Page-local `useState`, default off, cleared when the card disconnects/unmounts — deliberately not persisted.
- **Hidden section:** below the visible list, headed "Hidden repositories", rendered only while the toggle is on and at least one hidden repository matches the current search. Rows keep selection checkbox, stale badge, Sync-suppressed state (AC-3), Remove, expand-options, and gain Unhide in place of Hide.
- **All-hidden empty state:** copy along the lines of "All repositories are hidden" with direction to the show-hidden control; shown only when repositories exist, all are hidden, and the toggle is off. Zero-repositories and no-search-match copy remain unchanged for their existing cases.
- **Attach picker:** no new control there; hidden repositories are simply absent from its list in all modes.

## Out of Scope

- Any change on GitHub itself, and any deletion of repositories, Tasks, or External issues (AC-13).
- A Settings-page management view for hidden repositories; recovery lives in the card (no integrations section exists in Settings, and every existing show-archived control sits beside its list).
- Persisting the show-hidden toggle (per Surface or synced); only the hidden flag per repository is stored.
- A show-hidden control inside the External issue attach picker.
- Server-side enforcement in the `github-sync` Edge Function: like the existing `selected` flag, sync eligibility is decided by the client, which is the only caller; the server function still does not check `selected` today and this feature does not change that contract.
- Hiding anything other than GitHub repositories in the card (calendars, labels, projects).
- Bulk hide/unhide, auto-hide rules (e.g. by age or staleness), and sorting changes to the repository list.

## Decisions

- **Standalone feature, no segment/milestone/project.** One user-visible behavior with one issue; parent `none`, as with F-005 and F-012.
- **Hidden is its own flag, distinct from `selected` and `isStale`.** `selected` means included in sync, `isStale` means no longer accessible on GitHub. Hiding sets neither; it adds a third, display-and-sync-exclusion flag. While hidden, a repository is not synced (AC-3) even if selected, but its selection is preserved (AC-4), so unhiding is an exact restore rather than a re-selection.
- **Synced column on `github_repos`, following the existing preference columns** (`selected`, `project_id`, `label_filter`, `include_closed`), written through the same direct authenticated table-write path the card already uses for selection and options. This matches Google Calendar's synced per-item selection precedent and avoids a new Surface-local storage key (which `docs/architecture.md` requires justifying). No ADR: the decision follows the established per-repository preference pattern rather than cutting against it.
- **Hide/unhide live in the card**, because integrations have no Settings subpage and every existing "Show archived" toggle in the app sits beside the list it affects.
- **Show-hidden is ephemeral view state** (default off each load), matching all existing show-archived toggles; only the per-repository hidden flag persists.
- **"Hidden repository" is a new glossary term**, distinct from **Archived** (reserved for Task/Project in `GLOSSARY.md`) and from **External issue** (an item inside a repository, not the repository itself).
- **One issue carries the whole feature**, per the owner's decision: schema, data layer, Edge Function select, card UI, attach-picker exclusion, and tests in a single implementation session (executor `opus-5.5` given the cross-layer touch-points).

## Issues

| Order | Issue | Depends on | Parallel / Sequential |
| ----- | ----- | ---------- | --------------------- |
| 1     | issue-280 | -       | -                     |

## Dependency Check

One standalone feature with one issue and no dependencies, so there are no cycles and no ordering constraints. `workfiles.py check` passes.

## Open Questions

- None
