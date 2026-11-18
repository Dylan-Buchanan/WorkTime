# Title: Google Calendar: stop re-requesting granted permissions on reconnect and fix/explain repeated reconnects

## Tags

Complexity Classification: T3
Classification Reason: Cross-system OAuth change spanning the Deno Edge Functions (`google-calendar-auth`, `google-calendar`, `_shared/googleCalendarTypes.ts`), the React data layer (`src/lib/data/GoogleCalendarDataAccess.ts`), and multiple UI surfaces, with existing tests asserting the current `GOOGLE_TOKEN_INVALID` behaviour. The `prompt=consent` defect and the blanket 400/401 → `GOOGLE_TOKEN_INVALID` mapping are verified in code, but the cause of the random reconnect cadence (Google Cloud publishing status, refresh-token churn from repeated re-consent, or `invalid_client` misclassification) is undetermined and must be researched before a fix can be judged correct.

Severity: Medium
Severity Reason: The integration is degraded: users are forced through a full consent screen on every reconnect and are told an account "needs reconnection" for failures that reconnecting may not fix, while the card still renders the account as connected. Busy-time shaping and focus-event scheduling silently stop contributing for that account until the user notices. A reconnect workaround exists and there is no data loss, credential exposure, or cross-owner access issue.

Needs research before implementation: Yes

### Research Needed

The reported behaviour has one confirmed cause (the forced consent prompt) and one unknown cause (why stored credentials keep failing). The unknowns cannot be resolved by reading code alone, and a wrong fix would either hide a genuine auth failure or break certificate-free scheduling, so the cause must be established first.

- Confirm the Google Cloud OAuth client's consent-screen publishing status (Testing vs Production) and whether Google's Testing-mode refresh-token expiry (`supabase/README.md:212` documents the policy) accounts for the reported cadence. This is a Google Cloud setting, not a code path.
- Confirm whether every reconnect — which currently always re-consents — issues and stores a new refresh token that replaces the previous one, and whether Google's live-refresh-token cap means that churn itself causes the next invalidation.
- Establish the exact token-endpoint error bodies Google returns for `invalid_grant`, `invalid_client`, `invalid_request`, and `unauthorized_client` so 400/401 can be split into "reconnectable" and "configuration/transient" outcomes instead of guessing.
- Decide the error taxonomy: whether `GOOGLE_TOKEN_INVALID` is narrowed, whether a new code is introduced, and how every consumer (`GoogleCalendarIntegrationCard`, `AgentPanel`, `GoogleCalendarTaskSection`, `GoogleCalendarDataAccess`, `googleCalendarOperations` status mapping) and their tests change with it.
- Decide the diagnostic trail (function logging vs a persisted record). A persisted record needs a migration and raises this to T4.
- Check `resolveExistingRefreshToken` in `supabase/functions/google-calendar-auth/googleConnectionAuthorization.ts` and `exchangeGoogleAuthorizationCode` to confirm whether retaining the existing refresh token is safe and whether `prompt=select_account` alone still lets a scope upgrade (`calendar.app.created`) complete.
- Read issue #185 (`docs/issues/issue-185.md`) — it solved the same class of problem for GitHub (three-state status, reachable reconnect, verified disconnect) and should be the pattern followed here.

## Summary

Two symptoms are reported and they are not the same defect.

**Confirmed:** the authorization request forces a consent screen on every reconnect. `buildGoogleAuthorizationUrl` in `supabase/functions/google-calendar-auth/googleOAuth.ts:103` sets `prompt` to `"select_account consent"`. Google shows the permission screen again whenever `consent` is requested, even when the same scopes were already granted — this is exactly the reported "asked to give the same permissions I already gave previously". The repo's own documentation says the opposite: `supabase/README.md:214` describes the consent as requesting `calendar.readonly` "with `prompt=select_account`".

**Unknown:** connected Google accounts are reported as needing reconnection far more often than expected, with no discernible pattern (not a clean 7-day cycle, not tied to restarts). Three candidate causes are visible in the code and cannot be separated with the current evidence:

1. `tokenRequest` (`googleOAuth.ts:117-150`) maps **any** 400/401 from `https://oauth2.googleapis.com/token` to `GOOGLE_TOKEN_INVALID` ("Google Calendar must be reconnected") without reading Google's JSON error body, so `invalid_client`, `invalid_request`, and other non-reconnectable failures are surfaced as "reconnect required".
2. Every reconnect re-consents and overwrites the stored refresh token (`private.save_google_calendar_connection`, `supabase/migrations/20261027000000_google_calendar_connections.sql:129-134`), which can interact with Google's live-refresh-token cap.
3. Google's own policy can expire refresh tokens (Testing-mode consent screen; user revocation; inactivity), which would be an operator/configuration cause rather than a code cause.

Nothing currently records which of these produced a failure, so the reconnect cadence cannot be diagnosed from existing data.

The Integrations card also contradicts itself while in this state: it renders a green `Connected — read only` / `Connected — can schedule` badge from the mere presence of a connection row (`GoogleCalendarIntegrationCard.tsx:365-367`) at the same time as per-account "needs reconnection" text (`:350-379`) and a Reconnect button (`:372`, `:455`).

## Steps to Reproduce Context

1. Open **Integrations** and connect one or more Google accounts. The card shows `Connected — read only` (or `Connected — can schedule`).
2. Use the app normally (planner busy-time shaping, task push/resync) for a period of time. Accounts intermittently begin reporting that access needs reconnection, with no reproducible trigger.
3. Press **Reconnect** on the flagged account. The browser is sent to Google's authorization URL and the **full consent/permission screen is displayed again**, listing scopes that were already granted for this account.
4. Grant the permissions and return. The card reports connected again, until the next unexplained failure.

## Requirements for completed issue

1. Reconnecting an account that already granted the requested scopes does not display the permission screen again; it reuses the existing grant and returns straight to WorkTime (an account chooser and Google's own re-consent requirements are still allowed).
2. Every reconnect still produces a usable long-lived credential, including the `calendar.app.created` scope upgrade path used by task push.
3. Token failures are classified from Google's own error response, so "needs reconnection" is shown only for failures a reconnect can actually resolve, and configuration/transient failures are reported as such.
4. The cause of the reported repeated reconnects is identified and addressed where it is in our control, or documented as a deployment/configuration requirement where it is not (with the exact Google Cloud setting and its consequence stated in `supabase/README.md`).
5. A failure records enough evidence to identify its cause on the next occurrence, without exposing refresh tokens or user email addresses.
6. The Integrations card never presents an account as connected while it needs reconnecting, and a Reconnect control is reachable from every state that requires reconnection.
7. Existing behaviour is preserved: five-account cap, scheduling-target selection, busy-time and event reads with per-source error codes, push/resync/unpush, disconnect revocation, and the legacy-identity adoption path.

## Expected Behavior

- Reconnect goes through Google's authorization with no repeat permission screen when nothing changed, and returns to a connected card.
- An account that genuinely lost its grant shows a distinct needs-reconnecting state with a working Reconnect control.
- A failure that reconnecting cannot fix (bad client configuration, upstream outage) is reported as a failure, not as "needs reconnection".
- Reconnects are rare: the stored credential keeps working across normal planner reads and task scheduling until Google actually invalidates it, and any unavoidable expiry policy is documented.
- The status badge and the card body always agree.

## Actual Behavior

- Every reconnect re-displays the full permission screen for scopes already granted.
- Connected accounts intermittently surface "needs reconnection" with no identifiable pattern, and the card shows the account as connected at the same time.
- Any 400/401 from the token endpoint is reported as `GOOGLE_TOKEN_INVALID`, so the displayed reason may be wrong and no diagnostic data is kept.
- Nothing distinguishes a revoked grant from a misconfiguration or a transient upstream failure, either in the UI or in the logs.

### Testing

1. `supabase/functions/google-calendar-auth` (`googleOAuth` tests, or a new test file): assert `buildGoogleAuthorizationUrl` does not force consent when scopes are unchanged, and that a scope upgrade path still requests `calendar.app.created`.
2. Same suite: assert `refreshGoogleAccessToken` / `tokenRequest` maps a 400 `invalid_grant` body to `GOOGLE_TOKEN_INVALID` and a 401 `invalid_client` (or other non-grant) body to a non-reconnectable classification, using a mocked `fetcher`.
3. `supabase/functions/google-calendar/googleCalendarConnections.test.ts`: keep existing `GOOGLE_TOKEN_INVALID` source-error assertions passing with the new classification.
4. `src/lib/data/GoogleCalendarDataAccess.test.ts`: assert the new code(s) survive the function-error mapping in `KNOWN_CODES` and reach callers unchanged.
5. `src/components/GoogleCalendarIntegrationCard.test.tsx`: assert the card does not render a connected badge while a source reports a reconnectable token failure, that Reconnect stays reachable in that state, and that a non-reconnectable failure renders as an error without a reconnect instruction.
6. Manual check against the local stack (or a staging Google client): connect an account, confirm reconnect shows no permission screen, downgrade the client secret to confirm a configuration failure is not reported as "needs reconnection", then restore it and confirm reconnect works.
7. Manual check of the schedule upgrade: push a task to Google from a read-only account and confirm the incremental `calendar.app.created` consent completes and the account becomes `schedule`.
8. Confirm the documented Google Cloud requirement matches the deployed client and update `supabase/README.md` accordingly.

## Issue Context

### New Files

Unknown. A small helper/test file may be warranted for token-error classification, but no new file is required by the current findings.

### Remove Files

None.

### Change Files

#### Forced consent on every authorization

Code Source: `supabase/functions/google-calendar-auth/googleOAuth.ts`
Code Description: `buildGoogleAuthorizationUrl` sets `prompt` to `select_account consent`, forcing Google to re-display the permission screen on every reconnect.
Code Change Description: The prompt must not re-request already granted permissions while still supporting account selection and the scope-upgrade flow.
Files Using: `supabase/functions/google-calendar-auth/index.ts` (start action), `src/lib/data/GoogleCalendarDataAccess.ts` (`beginAuthorization`)

```ts
url.searchParams.set("access_type", "offline");
url.searchParams.set("include_granted_scopes", "true");
url.searchParams.set("prompt", "select_account consent");
url.searchParams.set("state", input.state);
```

Documented intent that contradicts the code — `supabase/README.md:214`:

```
Consent requests `openid email` plus `calendar.readonly`, with `prompt=select_account`.
```

Testing-mode token policy already documented — `supabase/README.md:212`:

```
Consent screens left in Google Testing mode follow Google's testing-token expiration policy; promotion to Production is a Google Cloud setting, not a WorkTime client setting.
```

#### All token-endpoint 400/401 fail as `GOOGLE_TOKEN_INVALID`

Code Source: `supabase/functions/google-calendar-auth/googleOAuth.ts`
Code Description: `tokenRequest` converts any 400/401 into the supplied `invalidCredentialsCode` and never inspects Google's `error` field.
Code Change Description: The classification must follow Google's response body so only a genuine invalid/revoked grant becomes reconnectable.
Files Using: `googleCalendarConnections.ts` (`prepareGoogleConnection`), `googleCalendarOperations.ts` (`connectionToken`), `src/lib/data/GoogleCalendarDataAccess.ts` (`KNOWN_CODES`)

```ts
if (!response.ok) {
    if (invalidCredentialsCode && (response.status === 400 || response.status === 401)) {
        throw new GoogleOAuthError(invalidCredentialsCode, 401, "Google Calendar must be reconnected");
    }
    const retry = Number(response.headers.get("Retry-After"));
    throw new GoogleOAuthError(
        response.status === 429 ? "GOOGLE_RATE_LIMITED" : "GOOGLE_OAUTH_EXCHANGE_FAILED",
        response.status === 429 ? 429 : 502,
        "Google authorization failed",
        Number.isFinite(retry) ? Math.max(0, Math.ceil(retry)) : undefined,
    );
}
```

```ts
export async function refreshGoogleAccessToken(input: {
    refreshToken: string;
    clientId: string;
    clientSecret: string;
}, fetcher: typeof fetch = fetch): Promise<string> {
    const result = await tokenRequest(new URLSearchParams({
        refresh_token: input.refreshToken,
        client_id: input.clientId,
        client_secret: input.clientSecret,
        grant_type: "refresh_token",
    }), fetcher, "GOOGLE_TOKEN_INVALID");
    if (typeof result.access_token !== "string" || !result.access_token) {
        throw new GoogleOAuthError("GOOGLE_TOKEN_INVALID", 401, "Google Calendar must be reconnected");
    }
    return result.access_token;
}
```

Client-side code set that must absorb any taxonomy change — `src/lib/data/GoogleCalendarDataAccess.ts:161-167`:

```ts
const KNOWN_CODES = new Set<GoogleCalendarIntegrationErrorCode>([
    "INVALID_REQUEST", "GOOGLE_CALENDAR_NOT_CONFIGURED", "GOOGLE_SCOPE_REQUIRED",
    "GOOGLE_TOKEN_INVALID", "GOOGLE_RATE_LIMITED", "GOOGLE_UPSTREAM_ERROR",
    "GOOGLE_INVALID_RESPONSE", "GOOGLE_CALENDAR_SELECTION_INVALID",
    "GOOGLE_TASK_LINK_NOT_FOUND", "GOOGLE_TASK_OUT_OF_SYNC", "CALENDAR_CONFLICT",
    "GOOGLE_CONNECTION_NOT_FOUND", "GOOGLE_ACCOUNT_LIMIT_REACHED", "GOOGLE_ACCOUNT_MISMATCH", "GOOGLE_SCHEDULING_ACCOUNT_REQUIRED",
]);
```

#### Reconnect always overwrites the stored refresh token

Code Source: `supabase/functions/google-calendar-auth/googleOAuth.ts`
Code Description: `exchangeGoogleAuthorizationCode` prefers a newly issued refresh token and falls back to the resolved existing one; the callback then persists it.
Code Change Description: Confirm whether always replacing the stored token is correct given Google's live-refresh-token cap, and keep the schedule-upgrade path intact.
Files Using: `supabase/functions/google-calendar-auth/index.ts`, `googleConnectionAuthorization.ts` (`resolveExistingRefreshToken`), migration `20261027000000_google_calendar_connections.sql`

```ts
const refreshToken = typeof result.refresh_token === "string" && result.refresh_token.trim()
    ? result.refresh_token.trim()
    : existingRefreshToken?.trim() ?? "";
if (!refreshToken) {
    throw new GoogleOAuthError("GOOGLE_OAUTH_INVALID_RESPONSE", 502, "Google authorization returned incomplete credentials");
}
```

```sql
update public.google_calendar_connections set
    google_account_id = p_google_account_id,
    google_account_email = coalesce(p_google_account_email, google_account_email),
    primary_calendar_id = coalesce(p_primary_calendar_id, primary_calendar_id),
    refresh_token = btrim(p_refresh_token), scope_level = p_scope_level, identity_source = 'userinfo'
where owner_id = p_owner_id and id = v_id;
```

#### Card shows connected while needing reconnection

Code Source: `src/components/GoogleCalendarIntegrationCard.tsx`
Code Description: The connected badge is derived only from the presence of a connection row, while token failures arrive separately as per-source error codes from a calendar read.
Code Change Description: Status, badge, and available actions must agree, following the three-state pattern established for GitHub in issue #185.
Files Using: `src/components/IntegrationsPage.tsx`, `src/components/ProjectManager/GoogleCalendarTaskSection.tsx:310`

```tsx
<span className="rounded-full border border-emerald-800 bg-emerald-950/40 px-2 py-0.5 text-[9px] text-emerald-300">
    {account.scopeLevel === "schedule" ? "Connected — can schedule" : "Connected — read only"}
</span>
```

```tsx
const sourceError = sourceErrors[account.connectionId];
const invalidToken = sourceError === "GOOGLE_TOKEN_INVALID";
const canReconnect = invalidToken || tokenFailureWithoutAttribution;
```

#### Per-read credential refresh is the only place a failure is observed

Code Source: `supabase/functions/google-calendar/googleCalendarConnections.ts`
Code Description: `prepareGoogleConnection` refreshes the access token on every read; failures become `sources[].error_code`, which is the only path that informs the card.
Code Change Description: Any new classification must keep per-source reporting working and must not turn a single account's failure into a global error.
Files Using: `googleCalendarOperations.ts`, `src/lib/data/GoogleCalendarDataAccess.ts` (`fetchBusyIntervals`, `fetchEvents`, `listCalendars`)

```ts
const accessToken = await refreshGoogleAccessToken({
    refreshToken: connection.refresh_token, clientId: env.clientId, clientSecret: env.clientSecret,
}, fetcher);
```

## Notes

- Reported by the repository owner: reconnects happen "far more than expected" with no discernible pattern; the permission screen is re-shown on every reconnect; the owner suspects either a bug or an artifact of the multi-account migration (`20261027000000_google_calendar_connections.sql`) and could not tell which.
- The reconnection prompt observed by the owner appears on the Integrations page card.
- To check the cause that is outside the codebase: Google Cloud Console → **APIs & Services → OAuth consent screen** (newer consoles label it **Google Auth Platform → Audience/Branding**) → **Publishing status**. `Testing` expires refresh tokens for test users after 7 days; `In production` does not. This status is unknown at the time of writing and must be confirmed during research.
- The legacy migration path throws `GOOGLE_LEGACY_CONNECTION_UNVERIFIED` (`googleConnectionAuthorization.ts:24-27`) for migrated rows whose primary calendar could not be verified, and asks the user to disconnect and reconnect. If the affected accounts predate the multi-account migration, this should be checked as a contributing cause.
- `googleCalendarOperations.ts:71-84` revokes the refresh token at `https://oauth2.googleapis.com/revoke` on disconnect; a partially failed disconnect followed by a reconnect is worth ruling out as a churn source.
