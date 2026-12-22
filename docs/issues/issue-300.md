# Title: GitHub connection verification fails with invalid enumeration response

## Issue Summary

After GitHub sign-in completes, the GitHub integration card stays on Unverified with "GitHub enumeration returned an invalid response." Retry and a fresh connection both fail the same way, so no repository action is available.

The client and the `github-enumerate-repos` Edge Function disagree about the response shape:

- Commit `aff08e6` (#280, Hidden repositories) added `is_hidden` to the function's response and made the client reject any repository row without a boolean `is_hidden`.
- Pushing to `main` deploys migrations through `.github/workflows/supabase-migrations.yml`, but nothing deploys Edge Functions. They are deployed by hand.
- A production function that predates `aff08e6` returns rows without `is_hidden`. `repositoryRow` throws `GITHUB_INVALID_RESPONSE`, and the card uses this same call as its connection check, so it reports Unverified.

The client also rejects unknown row fields, so the reverse mismatch fails too: an installed desktop app older than `aff08e6` breaks once the new function is deployed.

Fix both causes: make the row parser tolerate added fields, and deploy Edge Functions automatically after migrations.

**Issues Required**: None

## Requirements to Complete the Issue

1. **R-1**: A repository row without `is_hidden` is accepted and treated as not hidden (`isHidden: false`). A row where `is_hidden` is present but not a boolean, including `null`, is still rejected.
2. **R-2**: Unknown fields on a repository row are ignored and never copied into `GitHubRepoRow`. Missing or mistyped required fields are still rejected. The checks on the top-level response and on labels do not change.
3. **R-3**: A push to `main` that changes `supabase/functions/**`, `supabase/config.toml`, or `supabase/migrations/**` deploys migrations first, then all Edge Functions. A failed migration stops the function deploy.
4. **R-4**: The automated deploy keeps each function's `verify_jwt` value from `supabase/config.toml`. It must not pass `--no-verify-jwt`, which would apply to every function.
5. **R-5**: The docs describe the automated deploy and state the compatibility rule: a new response field must be optional in the client.
6. **R-6**: The current `github-enumerate-repos` is deployed to production, and the GitHub integration card shows Connected there.

## Steps to Reproduce the Problem (if the issue is a bug or a current unwanted behavior)

1. Use a client at or after `aff08e6` with a `github-enumerate-repos` function from before that commit.
2. Connect GitHub on the Integrations page and approve access.
3. The card shows Unverified, the signed-in username, and "GitHub enumeration returned an invalid response."
4. Press Retry, or disconnect and connect again. The result is the same.

An account with no repository rows does not reproduce it, because an empty `repos` list is valid.

## Testing

- **R-1**: In `src/lib/data/GitHubDataAccess.test.ts`, add a `listRepos` test that removes `is_hidden` from `repoWire` and expects `isHidden: false`. Keep the existing `is_hidden: "yes"` rejection case and add one for `null`.
- **R-2**: In the same file, move the `{ ...repoWire, is_archived: false }` case out of the "rejects invalid enumeration payload" table. Replace it with a test that the row is accepted and the parsed row has no extra key. The other rejection cases must still pass, including the top-level `token` case.
- Run `pnpm vitest run src/lib/data/GitHubDataAccess.test.ts src/components/GithubIntegrationCard.test.tsx`, then `pnpm run build`.
- **R-3, R-4**: After the workflow runs on `main`, confirm that the migration step ran before the function step. Then run `npx supabase functions list --project-ref <ref>` and confirm that every function has a new update time. Confirm that `invite-signup` and `google-calendar-auth` still accept requests without a JWT, and the other functions still require one.
- **R-6**: In production, press Retry on the GitHub integration card. Confirm that it shows Connected and lists repositories. Hide a repository, reload, and confirm that it stays hidden.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Repository row parser (R-1, R-2)

Code Source: `src/lib/data/GitHubDataAccess.ts` (`repositoryRow`)
Code Description: Validates one row from `github-enumerate-repos` and maps it to `GitHubRepoRow`.
Code Change Description: Remove the `fields` allowlist and its unknown-key check. Accept an undefined `is_hidden` and default it to `false`. The mapping already copies named fields only, so unknown fields cannot reach the rest of the app.
Files Using: `listRepos()` in the same file, called by `src/components/GithubIntegrationCard.tsx`

Current checks that cause the failure:

```ts
if (!isRecord(value) || Object.keys(value).some((key) => !fields.includes(key)) || !Array.isArray(value.labels)) {
    throw invalidResponse("GitHub enumeration returned an invalid response.");
}
// ...
|| typeof value.is_hidden !== "boolean"
```

Target behavior:

```ts
if (!isRecord(value) || !Array.isArray(value.labels)) {
    throw invalidResponse("GitHub enumeration returned an invalid response.");
}
// ...
|| (value.is_hidden !== undefined && typeof value.is_hidden !== "boolean")
// ...
isHidden: value.is_hidden ?? false,
```

#### Production deploy workflow (R-3, R-4)

Code Source: `.github/workflows/supabase-migrations.yml`
Code Description: Links the production project and runs `supabase db push` when migrations change on `main`.
Code Change Description: Add `supabase/functions/**` and `supabase/config.toml` to `paths`. Add a step after "Run Supabase migrations" that deploys all functions. Keep it in the same job so that migrations always finish first: the current function selects `github_repos.is_hidden` and fails if the column does not exist. Update the workflow name and status messages to cover functions.

```yaml
- name: Deploy Edge Functions
  env:
    SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}
    SUPABASE_PROJECT_ID: ${{ secrets.SUPABASE_PROJECT_ID_PRODUCTION }}
  run: supabase functions deploy --project-ref "$SUPABASE_PROJECT_ID"
```

The workflow pins Supabase CLI 3.0.0. Check `supabase functions deploy --help` for that version before relying on this command. `supabase/config.toml` already sets `verify_jwt` for all eight functions.

#### Deploy documentation (R-5)

Code Source: `README.md` (Updating), `supabase/README.md` (function deploy sections), `docs/architecture.md` (Desktop and auth)
Code Change Description: Replace the manual deploy line in `README.md` with the automated behavior, and keep the manual commands in `supabase/README.md` as a fallback. Add the compatibility rule to `docs/architecture.md`: browser, desktop, and Edge Function versions can differ, so clients ignore unknown response fields and treat newly added ones as optional.

## Notes

- **Confirmed**: running the current `listRepos()` against a row without `is_hidden` produces the exact error in the report. Adding `is_hidden: false` makes it pass, and adding an unknown field makes it fail again.
- **Not confirmed**: the version of the function deployed in production was not inspected. Check its update time with `npx supabase functions list --project-ref <ref>` before deploying. If it is newer than `aff08e6`, capture the response body from the browser's network panel before continuing.
- **Immediate fix**: `npx supabase functions deploy github-enumerate-repos --project-ref <ref>` should restore current clients without waiting for the code change. Desktop apps built before `aff08e6` must then be updated, because they reject `is_hidden`.
- **Who is affected**: new and existing connections alike, because the card makes this call on every load. Stored tokens are not the problem, so reconnecting does not help.
- With the R-1 fallback, an outdated function makes Hidden repositories appear as visible after a reload. The stored flag is not changed. R-3 keeps that window short.
- The first automated run redeploys all eight functions, so check for production functions that intentionally differ from `main`.
