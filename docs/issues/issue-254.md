# Title: Sync: classify network, timeout and expired-login errors correctly

## Issue Summary

Every Supabase failure is reported as a generic `Error("Supabase <table> query failed: …")` from `SupabaseDataAccess.fail()` (`src/lib/data/SupabaseDataAccess.ts:169-188`). As a result:
- an offline `TypeError: Failed to fetch` shows as "Sync failed";
- an expired login token (PostgREST `PGRST303` "JWT expired", or `PGRST301` / HTTP 401) never triggers the existing one-time session refresh;
- a network failure inside `requireSessionOwner` / `refreshSession` (:196-203, :717-731) becomes `DATA_ACCESS_REFRESH_FAILED`, so being offline is reported as "please reauthenticate".

There is also no request timeout, so a hung request runs until the 60 s UI watchdog.

This issue adds error types that the retry logic in #257 can act on, and a 20 s per-request limit.

Feature file: `docs/work/features/F-004-auto-sync-that-runs.md`. Segment: S-001.

**Issues Required**: #253 (F-003 ships first)

**Feature**: F-004 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-6

## Requirements to Complete the Issue

1. R-1: New `DataAccessNetworkError` (in `src/lib/data/DataAccess.ts`, next to `DataAccessAuthError` :73-104 and `DataAccessJwtTimingError` :107), with `kind: "offline" | "network" | "timeout"`:
   - `"offline"` when `navigator.onLine === false` at the time of failure;
   - `"timeout"` for aborts from R-3;
   - `"network"` otherwise.
2. R-2: `fail()` throws `DataAccessNetworkError` when the PostgREST error has `code === ""` and its message matches `/^(TypeError|FetchError|AbortError)/`, or when the HTTP status is 0, 502, 503, 504 or 520 (updated by user decision 2026-12-01: Cloudflare 521, 522, 523, 524 and 530 are transport failures too). Pass the response status into `fail()`. It throws `DataAccessAuthError` (new code `DATA_ACCESS_TOKEN_EXPIRED`) for `PGRST303` with `/jwt expired/i`, `PGRST301`, or status 401, so the coordinator's one refresh (`SyncCoordinator.ts:249-252`) runs. The existing `PGRST303` "issued at future" → `DataAccessJwtTimingError` mapping is unchanged. Everything else stays a plain `Error` (a permanent failure).
3. R-3: Every Supabase request made by sync (`pull` pages, the `maybeSingle` reads, `apply_staged_sync`, `complete_timer`, `persist_transition`, `auth.refreshSession`, `auth.getSession`) is aborted after 20 s, through an `AbortSignal.timeout(20_000)` (or an equivalent helper, if the runtime lacks it) passed with `.abortSignal(...)`, or through a global `fetch` wrapper in `src/lib/supabase.ts`. An abort becomes `DataAccessNetworkError("timeout")`. (updated by user decision 2026-12-01: Supabase Edge Function calls under `/functions/v1/` get a 120 s limit; every other Supabase request keeps 20 s.)
4. R-4: In `requireSessionOwner` and `refreshSession`, a network-type failure throws `DataAccessNetworkError`, not `DATA_ACCESS_REFRESH_FAILED`. Genuine auth failures keep their existing codes.
5. R-5: `StagingStorageError` and `MergeError` are unchanged (permanent).

## Testing

- `src/lib/data/SupabaseDataAccess.test.ts`:
  - The `fail()` mapping table: a fetch `TypeError` gives `network`; `navigator.onLine=false` gives `offline`; 503 gives `network`; `PGRST303` "JWT expired" gives an auth error with `DATA_ACCESS_TOKEN_EXPIRED`; `PGRST301` / 401 gives auth; `PGRST303` "issued at future" gives timing; a check-constraint error stays a plain `Error`.
  - A network failure during `refreshSession` gives `DataAccessNetworkError`.
  - A request exceeding the limit (fake timers plus a never-resolving fetch) gives `timeout`.
- `src/lib/data/sync/SyncCoordinator.test.ts`: a push that fails once with `DATA_ACCESS_TOKEN_EXPIRED` refreshes the session and succeeds on the retry.
- `pnpm test:unit` passes.

## Context

### New Files

None.

### Remove Files

None.

### Change Files

#### Error mapping (R-1, R-2, R-4)

Code Source: `src/lib/data/SupabaseDataAccess.ts` (`fail` :169-188, `requireSessionOwner` :196-203, `refreshSession` :717-731)
Code Description: `fail()` builds a message from `response.error`. Only `PGRST303` "issued at future" is special-cased today.
Files Using: every `this.fail(...)` call site in the file (pull pages, RPCs).

#### Request limit (R-3)

Code Source: `src/lib/supabase.ts` (client creation; no fetch timeout today)

## Notes

- postgrest-js 2.112 already retries GET requests up to 3 times internally. RPCs (POST) are not retried. Keep that; #257 adds retry at the sync level.
