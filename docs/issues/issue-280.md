# Title: Allow hiding repositories in the GitHub integration card

## Issue Summary

Add the ability to hide repositories in the GitHub integration card (`src/components/GithubIntegrationCard.tsx`) so a **Hidden repository** does not appear in any repository list and is not synced while hidden, while remaining recoverable from the same card via a show-hidden toggle. This is the implementation issue for feature F-013 (`docs/work/features/F-013-hiding-github-repositories.md`), which owns the acceptance criteria (AC-1…AC-14) and the product decisions summarized below.

**Issues Required**: None

**Feature**: F-013 · **Executor**: opus-5.5 · **Covers**: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, AC-12, AC-13, AC-14

## Requirements to Complete the Issue

1. R-1: A synced per-repository hidden flag exists end-to-end: a new `github_repos` column (default visible), returned by repository enumeration, modelled in the client row type and its strict wire validation, and writable by the authenticated owner through the same direct table-write path the card already uses for `selected`/options. It is scoped per GitHub owner and survives re-enumeration (upserts preserve it; brand-new rows default to visible). (AC-5)
2. R-2: Each visible repository row offers Hide. Activating it hides the repository immediately with no confirmation dialog and offers Undo, which restores the row exactly. (AC-1)
3. R-3: The card header shows a "Hidden repositories (n)" indicator whenever n > 0, plus a page-local show-hidden toggle that defaults to off on every card load and is never persisted. When on, hidden repositories render in a separate labelled section below the visible list with their normal row controls plus Unhide. (AC-6, AC-8)
4. R-4: Search filters only visible repositories when the toggle is off, and both sections when it is on. Select-all applies only to visible repositories and never changes a hidden repository's selection. (AC-7, AC-10)
5. R-5: A hidden repository is not synced: bulk sync excludes it even when `selected` is true, and its row exposes no Sync action while hidden, including inside the show-hidden section. Hiding does not change `selected`, `project_id`, `label_filter`, or `include_closed`; unhiding restores the repository with those values intact, and its selection checkbox remains changeable while hidden (effective after unhide). (AC-3, AC-4)
6. R-6: Hidden repositories are excluded from the External issue attach picker's repository list (`attachRepositories`) in all modes; the attach picker itself gains no show-hidden control. (AC-2)
7. R-7: When every repository is hidden and the toggle is off, the visible list shows a distinct all-hidden empty state (with the show-hidden control reachable), separate from the existing zero-repositories and no-search-match states. (AC-9)
8. R-8: Stale repositories (`isStale`) can be hidden and unhidden like any other; their existing exclusion from sync eligibility and the attach picker is unchanged. (AC-11)
9. R-9: Removing a repository or disconnecting the integration erases its hidden flag with its row; no tombstone/kept list of hidden repositories is introduced. Disconnect also clears the ephemeral show-hidden state, as it already clears the search filter. (AC-12)
10. R-10: Hiding/unhiding changes nothing on GitHub, deletes no other WorkTime data, and does not unlink or alter any Task or External issue. UI copy uses hide/unhide wording only (never "archive" for a repository), matching the new **Hidden repository** glossary term. `docs/FEATURES.md` (GitHub card summary) and `supabase/README.md` (GitHub storage/sync contract, including "hidden repositories are not synced") are updated. (AC-13, AC-14)

## Steps to Reproduce the Problem

Current unwanted behavior (no code change needed to observe):

1. Open **Integrations** (`/integrations`) and connect GitHub.
2. The card lists every accessible repository; repositories that will never be selected again clutter the list and there is no way to remove them from view short of fully removing the repository row (which also destroys its stored preferences).
3. Selected-but-unwanted repositories keep appearing in the list and in the External issue attach picker.

## Testing

- `src/lib/data/GitHubDataAccess.test.ts`: extend the wire fixture/parsing tests for the new field (valid payload round-trips; strict unknown-key rejection still holds for other unknown keys), and add a write test in the style of the existing selection/options write tests (`:193-226`) asserting the hidden-flag write targets the repository row by owner/name and surfaces errors like the existing writes.
- `src/components/GithubIntegrationCard.test.tsx` (extend the existing fake access at `:62-74` with the hidden flag/write):
  - Hide removes the row from the visible list immediately and Undo restores it (R-2, AC-1).
  - Header shows "Hidden repositories (1)" while the toggle is off; toggling on reveals the hidden section with Unhide; Unhide returns the row with its prior selected/options state (R-3, AC-4, AC-8); a fresh mount defaults the toggle off.
  - Search with toggle off never matches a hidden repository; with toggle on it filters the hidden section too (AC-7).
  - Bulk sync excludes a selected-but-hidden repository; the hidden row in the revealed section offers no Sync action; per-row sync is likewise unavailable while hidden (AC-3). Existing bulk-sync tests (`:430-498`) must keep passing for visible repositories.
  - Select-all changes visible rows only, leaving a hidden row's selection untouched (AC-10).
  - Attach picker list contains no hidden repository (AC-2), alongside existing attach coverage (`:216-285`).
  - All-repositories-hidden renders the distinct all-hidden state, not the zero-repo or no-match copy (AC-9); existing zero-repo (`:287-294`) and search no-match (`:500-514`) assertions unchanged.
  - A stale repository can be hidden/unhidden with its stale badge and exclusions intact (AC-11, cf. `:384-407`).
- `integration/githubSettings.integration.test.ts`: add column coverage in the style of the existing preference-update tests (`:69-130`): owner can set/clear the flag on their own row, cannot touch another owner's row, default is visible for newly enumerated rows, and enumeration upsert preserves a stored flag.
- `supabase/functions/github-enumerate-repos/reconcile.test.ts`: confirm/extend that the upsert still omits preference columns so a stored hidden flag survives re-enumeration and new rows insert visible.
- Run after changes (per repo guidance): `pnpm install`, `pnpm run build`, `pnpm run test:unit` (at minimum the three suites above), `pnpm run lint`; run `pnpm run test:integration` against the local Supabase stack if available.

## Context

### New Files

- `supabase/migrations/<next-timestamp>_github_repo_hidden.sql` — the only new file. Adds the hidden flag column to `github_repos` (boolean, not null, default false) and extends the existing authenticated UPDATE column grant to include it, following the grants in `supabase/migrations/20260831000000_github_integration.sql:60-72`. Row-level security is already row-based (`:74-94`), so no policy change is expected; verify rather than assume. Pick the next migration timestamp after the latest existing migration; do not edit the original GitHub migration.

### Remove Files

None.

### Change Files

#### Enums/repositories — synced hidden flag (R-1)

Code Source: `src/lib/data/GitHubDataAccess.ts`
Code Description: `GitHubRepoRow` (`:25-34`) has no hidden field; `repositoryRow()` (`:227-264`) rejects unknown wire keys (`:228-232`); `toggleSelection()`/`updateRepoOptions()` (`:459-474`) write preferences via `writeRepoPreferences()` (`:551-568`) directly to `github_repos` filtered by owner/name.
Code Change Description: Add the flag to `GitHubRepoRow` (name it distinctly from `selected` and `isStale`, e.g. `isHidden`), accept and validate it in `repositoryRow()`, and add a write (extending `writeRepoPreferences` or a sibling following its exact pattern) used by the card's Hide/Unhide. Keep the direct-write path; do **not** change the `public.update_github_repo_preferences` RPC signature (that would drag in `integration/rpcPrivileges.integration.test.ts:156-165` for no benefit), so the new column only needs the authenticated UPDATE grant from the new migration.
Files Using: `src/components/GithubIntegrationCard.tsx`

```ts
// GitHubDataAccess.ts:25-34 (shape to extend, field name illustrative)
export interface GitHubRepoRow {
    ownerId: string;
    fullName: string;
    selected: boolean;
    projectId: string | null;
    labelFilter: string[];
    includeClosed: boolean;
    isStale: boolean;
    isHidden: boolean; // new
    updatedAt: string;
}
```

#### Repository enumeration returns the flag (R-1)

Code Source: `supabase/functions/github-enumerate-repos/index.ts`
Code Description: The rows returned to the client use an explicit select list (`:109`); `listRepos()` in the data layer invokes this function (`GitHubDataAccess.ts:435-457`).
Code Change Description: Add the new column to the explicit select list so enumerated rows carry it. No change should be needed in `reconcile.ts` (`:19-27`): its upsert already omits preference columns, so existing rows keep their stored flag on conflict and new rows insert with the column default (visible). Confirm this by test rather than editing blindly.
Files Using: `src/lib/data/GitHubDataAccess.ts` (`listRepos`)

#### Card list, sync eligibility, and attach picker (R-2…R-8)

Code Source: `src/components/GithubIntegrationCard.tsx`
Code Description: `visibleRepos` (`:149-153`) applies only the transient search `filter`; `syncableSelected` (`:155-166`) is `selected && !isStale` over **all** repos; `attachRepositories` (`:159-162`) is all non-stale repos; the list renders at `:630-652` with `RepoRow` at `:718-861` (selection checkbox `:752-758`, stale badge `:762-766`, Sync/Remove `:767-789`); search and select-all header at `:586-629`; row actions `toggleRepo`/`setAllSelected`/`saveRepoOptions`/`removeRepo` at `:278-371`; disconnect clears the search filter at `:269`.
Code Change Description:
- Split loaded repos into visible and hidden by the new flag. The visible list renders visible repos through the existing search filter; the hidden section (toggle on only) renders hidden repos through the same filter, below the visible list, with full row controls plus Unhide instead of Hide.
- Add ephemeral `showHidden` state (`useState(false)`, cleared on disconnect like `filter`), a "Hidden repositories (n)" indicator + toggle in the header (present whenever n > 0, following the existing "Show archived (n)" pattern in `src/components/goals/TrackerRail.tsx:132-135`), Hide/Unhide row actions calling the new data-layer write, and an immediate Undo affordance for Hide using the card's existing feedback pattern.
- Exclude hidden repos from `syncableSelected`/bulk sync (R-5) and suppress the per-row Sync action for hidden rows even in the hidden section; selection checkbox and options editing remain available there.
- Exclude hidden repos from `attachRepositories` (R-6).
- Restrict select-all-visible math to visible repos (R-4).
- Add the distinct all-hidden empty state when repos exist, all are hidden, and the toggle is off (R-7); leave the zero-repo and no-match states untouched.
- Pass the flag/actions into `RepoRow` (new props alongside the existing ones); keep accessible names in the existing per-repository pattern.
Files Using: `src/App.tsx` (only if the data-access surface passed to the card changes shape, `:126-153`), `src/components/IntegrationsPage.tsx`

```ts
// GithubIntegrationCard.tsx:149-162 (current shapes to rework)
const visibleRepos = repos.filter((repo) => !filter ||
    repo.fullName.toLowerCase().includes(filter.toLowerCase()));
const syncableSelected = repos.filter((repo) => repo.selected && !repo.isStale);
const attachRepositories = repos
    .filter((repo) => !repo.isStale)
    .map((repo) => /* ...synced candidates... */);
```

#### Documentation (R-10)

Code Source: `docs/FEATURES.md:43`, `supabase/README.md:155-204`
Code Description: Both document the GitHub card and its storage/sync contract.
Code Change Description: Note hide/unhide and that hidden repositories are excluded from lists and from sync (client-enforced, like `selected`). No `docs/architecture.md` local-storage entry is needed because the flag is synced, not Surface-local.

## Notes

- Source: GitHub issue #280 (placeholder) refined during grilling on 2026-12-13; product decisions and AC-1…AC-14 live in F-013. This file replaces/updates the #280 body when published — the GitHub issue already exists, so update it rather than creating a duplicate.
- Naming collisions to respect: `selected` = included in sync; `isStale` = no longer accessible on GitHub; `filter` = the transient search text. The hidden flag must not reuse any of these names or meanings. "Archived" is reserved for Tasks/Projects in `GLOSSARY.md` — never call a repository archived.
- Server-side sync enforcement is out of scope: `supabase/functions/github-sync/index.ts:73-93` does not check `selected` today and will not check hidden either; the card is the only sync caller, so client exclusion (R-5) is the contract, mirroring `selected`.
- The show-hidden precedents to copy are the ephemeral page-local toggles in `TodosPage.tsx`, `HabitsPage.tsx`, `GoalsPage.tsx`, `ProjectsSidebar.tsx`, and `TrackerRail.tsx` — none of them persist the toggle.
- Glossary: **Hidden repository** was added to `GLOSSARY.md` alongside F-013 ("does not appear in repository lists and is not synced while hidden, but its sync selection and options are kept").
