# Title: GitHub integration: saved per-repo settings do not persist, and a reconnect destroys them

## Tags

Complexity Classification: T3
Classification Reason: Persistence-plus-durability work that spans the React card, the Supabase data-access layer, the SQL schema/RLS boundary, and at least two Edge Functions. Changing how repository preference rows are anchored to the connection touches a new migration, the enumeration and OAuth functions, the data-access contracts, and the integration tests that currently assert the cascade behaviour. The durability design (how preferences survive a reconnect) is still an open choice, and half of the reported symptom is not yet reproduced.

Severity: High
Severity Reason: Per-repository preferences (Project association, label filter, include-closed, selection) are user configuration that routes imported GitHub issues into the right WorkTime project. They are silently discarded by any disconnect, and open issue #185 shows disconnecting is currently the only recovery the card offers for a revoked token, so a routine reconnect wipes configuration with no warning. A careless migration could additionally destroy preferences that still exist today.

Not blocked by research: ❌

### Research Needed

- Locate the real root cause of "looks saved, gone after reload". Local probes against the local Supabase stack show that an authenticated owner's raw `PATCH` of `github_repos` persists and that the enumeration upsert preserves preferences, so the loss must be confirmed against the schema actually deployed to the linked project (column grants, RLS, migration state) and against the real reload path in `src/components/GithubIntegrationCard.tsx` and `supabase/functions/github-enumerate-repos/index.ts`.
- Confirm whether the reconnect exchange (`supabase/functions/github-oauth-exchange/index.ts:82-86`) ever removes the `github_settings` row before upserting, and whether any client path deletes it (only `GitHubDataAccess.disconnect()` does today), because a settings-row delete cascades into `github_repos`.
- Choose the durability design for preferences across a reconnect: detach the preference rows from the `github_settings` foreign key so they are keyed only by owner + `full_name`, versus snapshot/restore, versus a soft-disconnect marker. Follow the staged, data-preserving precedent in `supabase/migrations/20261027000000_google_calendar_connections.sql`, and decide how stale/remove semantics and the cascade assertions in `integration/githubSettings.integration.test.ts:201-213,260-271` change.
- Decide whether `SupabaseGitHubDataAccess` should write preferences through the existing `public.update_github_repo_preferences(...)` boundary instead of the raw row update, as Linear (`update_linear_preferences`) and Google Calendar (`update_google_calendar_preferences`) already do, and how to sequence that with the disconnect-verification fix in issue #185.
- Confirm backfill safety for owners who already have preference rows, plus web PWA and desktop (Tauri) parity expectations.

## Issue Summary

Per-repository settings in the GitHub integration are not durable. Changing a repository's Project, Label filter, Include closed issues, or Selected state appears to save, but the value is gone the next time the Integrations page loads, and the same settings are destroyed outright whenever the GitHub connection is removed and re-established.

The card writes preferences optimistically to local state and only reverts when the data-access call rejects (`src/components/GithubIntegrationCard.tsx:255-277`), and the card tests stub `GitHubDataAccess` entirely (`src/components/GithubIntegrationCard.test.tsx:176-205`), so nothing today proves a saved value survives a re-read of the stored row.

Separately, `github_repos.owner_id` references `github_settings(owner_id) on delete cascade` (`supabase/migrations/20260831000000_github_integration.sql:48`), so removing the connection deletes every saved preference. Re-enumeration then re-seeds the rows at their defaults (`selected = true`, no project, no label filter), which is why a reconnect cannot recover them.

## Steps to Reproduce the Issue

1. Open **Integrations** with GitHub connected and expand a repository's options.
2. Set **Project** to a WorkTime project, choose a **Label filter**, and tick **Include closed issues**.
3. Reload the page (or navigate away and back to Integrations) and expand the same repository again.
4. Observe that the project association, label filter, and include-closed values are empty again, with no error shown in step 2.
5. Then press **Disconnect** and connect GitHub again. Every repository across the account comes back at defaults, because the stored preference rows were deleted with the connection.

## Requirements to Complete the Issue

1. **R-1** — Changing a per-repository setting (Project, Label filter, Include closed issues, Selected) persists for the owner and is still shown after a full page reload and after the Integrations card remounts, on both the web PWA and the desktop app.
2. **R-2** — A save that did not actually apply is reported to the user; the card never presents a value as saved when the stored row still holds the previous value.
3. **R-3** — Saved per-repository settings survive removing and re-establishing the GitHub connection: after Disconnect + Connect, and after an in-place reconnect of an invalid token, every accessible repository shows its previously saved Project, Label filter, Include closed, and Selected values instead of defaults.
4. **R-4** — Re-establishing the connection with a new token never resets per-repository settings to defaults, and re-enumeration at any time does not overwrite saved preferences.
5. **R-5** — A repository that becomes inaccessible (stale) keeps its saved settings and regains them if it becomes accessible again; removing a repository stays the only way to discard its settings.
6. **R-6** — Preferences stay owner-scoped: no other WorkTime user can read them, and a different signed-in user never inherits another owner's stored preferences when connecting GitHub.
7. **R-7** — A saved Project that is archived or no longer exists is not silently indistinguishable from "No Project"; the card makes the unresolved association clear rather than presenting it as unset.
8. **R-8** — Existing behaviour is preserved: the sync preview and created tasks use the saved Project, label filter, and include-closed values; sync failures do not modify preferences; disconnecting still removes the stored GitHub token.

## Testing

- `src/lib/data/GitHubDataAccess.test.ts`: assert that the preference write path reports success only for a row that was actually written, and reports a failure when nothing was written; cover the reconnect/durability contract if the data-access surface changes.
- `src/components/GithubIntegrationCard.test.tsx`: add a test where `loadSettings()`/`listRepos()` return a repo whose stored preferences were just changed, and assert the Project, Label filter, and Include closed controls render the stored values (closing today's gap where the data access is fully stubbed).
- `integration/githubSettings.integration.test.ts`: assert that preferences written for an owner are still present after the connection row is removed and re-created, plus an owner-isolation case proving another user never sees them.
- `integration/rpcPrivileges.integration.test.ts`: keep the anonymous-denial coverage correct if the preference RPC boundary or grants change.
- `supabase/functions/github-enumerate-repos/reconcile.test.ts`: cover that enumeration after a reconnect cannot reset preferences for repos that reappear.
- Manual check on the local stack: set every per-repository option, reload Integrations, then disconnect, reconnect, and reload again — the options must come back unchanged. Repeat in the packaged Windows build.

## Context

### New Files

None known. The durability change is expected to need one new Supabase migration under `supabase/migrations/` (timestamp and name depend on the chosen design); no new application modules are anticipated.

### Change Files

#### Per-repository preference write path

Code Source: `src/lib/data/GitHubDataAccess.ts`
Code Description: `updateRepoOptions`/`toggleSelection` both funnel into `writeRepoPreferences`, which issues a raw table update and treats an empty result set as "repository not found".
Code Change Description: The write must be verifiably persisted (R-1, R-2) and must keep working for stale rows (R-5). Note the schema already exposes a purpose-built boundary that nothing in the app calls.
Files Using: `src/components/GithubIntegrationCard.tsx`, `src/lib/data/GitHubDataAccess.test.ts`

```ts
async updateRepoOptions(repoFullName: string, options: GitHubRepoOptionsInput): Promise<void> {
    const fullName = normalizeRepoFullName(repoFullName);
    if (typeof options.includeClosed !== "boolean") {
        throw invalidRequest("Include-closed must be a boolean.");
    }
    await this.writeRepoPreferences(fullName, {
        project_id: normalizeOptionalText(options.projectId),
        label_filter: normalizeOptionalText(options.labelFilter),
        include_closed: options.includeClosed,
    });
}
```

```ts
private async writeRepoPreferences(fullName: string, payload: Record<string, unknown>): Promise<void> {
    let response;
    try {
        response = await this.client
            .from("github_repos")
            .update(payload)
            .eq("owner_id", this.ownerId)
            .eq("full_name", fullName)
            .select();
    } catch (error) {
        throw transportError("Unable to save GitHub repository preferences.", error);
    }
    if (response.error) {
        throw new GitHubIntegrationError("REPOSITORY_WRITE_FAILED", "Unable to save GitHub repository preferences.");
    }
    if (!Array.isArray(response.data) || response.data.length === 0) {
        throw new GitHubIntegrationError("GITHUB_REPO_NOT_FOUND", "GitHub repository was not found.");
    }
}
```

#### Unused preference RPC boundary

Code Source: `supabase/migrations/20260831000000_github_integration.sql`
Code Description: The migration ships an invoker-only preference boundary with input validation and a `GITHUB_NOT_CONFIGURED` guard, granted to `authenticated`. No client code calls it — only `integration/githubSettings.integration.test.ts` and `integration/rpcPrivileges.integration.test.ts` do.
Code Change Description: Decide whether this becomes the app's write path (matching `update_linear_preferences` in `src/lib/data/LinearDataAccess.ts:241` and `update_google_calendar_preferences` in `src/lib/data/GoogleCalendarDataAccess.ts:333`), which is part of R-1/R-2.
Files Using: `src/lib/data/GitHubDataAccess.ts`, `src/lib/data/LinearDataAccess.ts`, `src/lib/data/GoogleCalendarDataAccess.ts`

```sql
create function public.update_github_repo_preferences(
    p_full_name text,
    p_selected boolean,
    p_project_id text,
    p_label_filter text,
    p_include_closed boolean
)
returns void
language plpgsql
security invoker
set search_path = ''
```

#### Preferences cascade away with the connection

Code Source: `supabase/migrations/20260831000000_github_integration.sql`
Code Description: Repository preference rows are children of the connection row, so removing the connection deletes every saved preference. This was verified against the local stack: deleting a `github_settings` row removed all of that owner's `github_repos` rows.
Code Change Description: R-3/R-4 require preferences to outlive the connection and be re-attached to the same repository names after a reconnect; the anchor, its backfill, and the tests asserting the cascade all change together.
Files Using: `src/lib/data/GitHubDataAccess.ts` (`disconnect`), `supabase/functions/github-enumerate-repos/index.ts`, `integration/githubSettings.integration.test.ts:201-213,260-271`

```sql
create table public.github_repos (
    owner_id uuid not null references public.github_settings(owner_id) on delete cascade,
    full_name text not null
        check (full_name ~ '^[^/[:space:]]+/[^/[:space:]]+$'),
    selected boolean not null default true,
    project_id text check (project_id is null or length(btrim(project_id)) > 0),
    label_filter text check (label_filter is null or length(btrim(label_filter)) > 0),
    include_closed boolean not null default false,
    is_stale boolean not null default false,
    updated_at timestamptz not null default now(),
    primary key (owner_id, full_name)
);
```

```ts
async disconnect(): Promise<void> {
    let response;
    try {
        response = await this.client.from("github_settings").delete().eq("owner_id", this.ownerId);
    } catch (error) {
        throw transportError("Unable to disconnect GitHub.", error);
    }
    if (response.error) throw new GitHubIntegrationError("SETTINGS_DELETE_FAILED", "Unable to disconnect GitHub.");
}
```

#### Reconnect and re-enumeration re-seed defaults

Code Source: `supabase/functions/github-enumerate-repos/index.ts`, `supabase/functions/github-enumerate-repos/reconcile.ts`
Code Description: Enumeration upserts only identity/staleness columns, so it preserves existing preferences but seeds missing rows at defaults. That is why preferences are unrecoverable once their rows are deleted.
Code Change Description: After R-3/R-4, a reconnect must re-attach existing preferences rather than seed defaults; the stale-marking half of this function must keep working unchanged (R-5).
Files Using: `supabase/README.md:187`, `supabase/functions/github-enumerate-repos/reconcile.test.ts`

```ts
export function githubRepoUpserts(ownerId: string, accessibleFullNames: string[]): GitHubRepoUpsert[] {
    // Omitted preference columns use their defaults for inserts and remain untouched
    // on conflicts. In particular, new rows default to selected=true.
    return [...new Set(accessibleFullNames)].map((fullName) => ({
        owner_id: ownerId,
        full_name: fullName,
        is_stale: false,
    }));
}
```

#### Optimistic card state with no re-read

Code Source: `src/components/GithubIntegrationCard.tsx`
Code Description: The card patches local state before calling the data access layer, reverts only on rejection, and reloads repositories only on mount through `loadSettings()` + `listRepos()`.
Code Change Description: The card must not present an unpersisted value as saved (R-2), and the reload path must show the stored values (R-1, R-7).
Files Using: `src/lib/data/GitHubDataAccess.ts`, `src/components/GithubIntegrationCard.test.tsx`

```tsx
async function saveRepoOptions(
    repo: GitHubRepoRow,
    patch: Partial<Pick<GitHubRepoRow, "projectId" | "labelFilter" | "includeClosed">>,
) {
    if (anyBusy) return;
    clearError();
    const next: GitHubRepoOptionsInput = {
        projectId: repo.projectId,
        labelFilter: repo.labelFilter,
        includeClosed: repo.includeClosed,
        ...patch,
    };
    setRepoBusy({ fullName: repo.fullName, kind: "save" });
    setRepos((current) => current.map((row) => row.fullName === repo.fullName ? { ...row, ...patch } : row));
    try {
        await dataAccess.updateRepoOptions(repo.fullName, next);
    } catch (caught) {
        setRepos((current) => current.map((row) => row.fullName === repo.fullName ? { ...row, ...repo } : row));
        recordError(caught);
    } finally {
        setRepoBusy(null);
    }
}
```

#### Project association display

Code Source: `src/components/GithubIntegrationCard.tsx`
Code Description: The Project select is bound to `repo.projectId` and offers only active projects (`projects.filter((project) => !project.isArchived)`), so a stored id with no matching option falls back to the "No Project" appearance.
Code Change Description: R-7 needs an unresolved/archived stored association to be distinguishable from an unset one.
Files Using: `src/App.tsx:141-152` (projects supplied from PM state)

```tsx
<select
    aria-label={`Project for ${repo.fullName}`}
    value={repo.projectId ?? ""}
    onChange={(event) => onOptionsChange(repo, { projectId: event.target.value || null })}
    disabled={disabled}
>
    <option value="">No Project</option>
    {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
</select>
```

## Notes

- The local stack was probed directly while researching this issue: an authenticated owner's `PATCH` of `project_id`, `label_filter`, `include_closed`, and `selected` persisted and survived a re-read, and replaying the enumeration upsert preserved those values. Deleting the `github_settings` row deleted every `github_repos` row. This is why the "gone after reload" half still needs a runtime root cause against the deployed schema before implementation.
- Disconnecting is currently the only recovery the card offers for a revoked token, tracked separately in issue #185 ("GitHub integration: connection status, a reachable Reconnect, and a Disconnect that actually disconnects").
- `supabase/README.md:187` documents the intended contract that enumeration "preserves existing per-repository preferences" and marks missing repositories stale rather than deleting them; that contract stays true.
