# Title: Cache Google Calendar reads in one shared Surface-local source

## Issue Summary

Google Calendar data is fetched live in three separate places, and it's lost the moment a fetch fails:
- `CalendarBusyContext` fetches today's busy time for the Pet page and reminders
- the Project Manager agent fetches busy time itself
- the integration card fetches the week's events itself

Replace these with one cached source: busy time and events for any time range, stored Surface-local, returned from cache immediately, and refreshed in the background. The Week overview needs multi-week busy time and per-week events from it (#271).

**Issues Required**: None

**Feature**: F-009 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-3, AC-4, AC-5, AC-6

## Requirements to Complete the Issue

1. R-1: A cache module stores, per account (owner id):
   - busy intervals by range, with the `refreshedAt` of the last successful fetch
   - event lists by week (Monday start key), with their fetch time
   It lives in localStorage under `worktime:calendar-cache:v1`. Ranges ending before the current week's Monday are pruned on every write. Corrupt or unexpected stored data is treated as empty.
2. R-2: The cache is cleared for the account on sign-out and when Google Calendar is disconnected (or the last connection is removed).
3. R-3: The `CalendarBusyContext` provider exposes range reads on top of today's existing `snapshot`/`refresh`:
   - `getBusy(rangeStart, rangeEnd, options?)` returns the cached intervals at once and starts a background fetch if they're stale or missing. `options.force` waits for a fresh fetch and passes its errors on.
   - `getEvents(weekStart, options?)` does the same for one week's event list.
   - Each read reports `{ data, refreshedAt, status: "fresh" | "stale" | "missing", error }`, and consumers re-render when the data arrives.
4. R-4: A fetch for a range counts as stale after 10 minutes. While the Week overview is visible, it refreshes its ranges every 10 minutes, and once when it opens.
5. R-5: Requests for overlapping ranges in flight at the same time are merged into one.
6. R-6: The existing today `snapshot` (used by `PetTodayTab`, `PetReminderContext` and nap reflow) behaves exactly as now, but reads through the cache. So after a reload with no network, it shows the cached intervals with status `unavailable`, not empty.
7. R-7: `AgentPanel` reads busy time via `getBusy(..., { force: true })` and keeps its current error handling (per-account Reconnect targeting).
8. R-8: `GoogleCalendarIntegrationCard` reads the current week via `getEvents`. It shows cached events immediately, and shows its existing error UI when the refresh fails, even when cached events are on screen.
9. R-9: No component calls `fetchBusyIntervals` or `fetchEvents` directly except the cached source.
10. R-10: Add the key to the Local storage table in `docs/architecture.md` (purpose: "Google Calendar busy time and events cache", implementation: the new module path).

## Testing

- New unit tests for the cache module: store/read round trip per account, pruning of past ranges, corrupt data treated as empty, clear on sign-out and disconnect.
- `CalendarBusyContext` tests (extend the existing ones):
  - cached data returned before the fetch resolves
  - stale data triggers a background refresh
  - `force` waits for a fresh fetch and passes errors on
  - concurrent identical requests are merged
  - today's snapshot is unchanged in the existing tests
- `GoogleCalendarIntegrationCard.test.tsx`: cached events plus a failed refresh shows both the events and the error.
- AgentPanel: an existing busy-time test still passes, using the forced read.
- Run `pnpm install`, `pnpm run build`, and the touched tests.

## Context

### New Files

#### `src/lib/calendar/calendarCache.ts` (R-1, R-2)

```ts
export const CALENDAR_CACHE_KEY = "worktime:calendar-cache:v1";
export interface CachedBusyRange { start: string; end: string; intervals: { start: string; end: string }[]; refreshedAt: string }
export interface CachedEventWeek { weekStartKey: string; events: GoogleCalendarEvent[]; fetchedAt: string }
export function readCalendarCache(ownerId: string): { busy: CachedBusyRange[]; events: CachedEventWeek[] };
export function writeBusyRange(ownerId: string, range: CachedBusyRange, now: Date): void;
export function writeEventWeek(ownerId: string, week: CachedEventWeek, now: Date): void;
export function clearCalendarCache(ownerId: string): void;
```

### Change Files

#### Shared source (R-3 to R-6)

Code Source: `src/state/CalendarBusyContext.tsx`
Code Description: Today it fetches `fetchBusyIntervals` for the current Pet schedule day only (`resolvePetScheduleDay`), keeps the last good intervals when a fetch fails, and refetches on focus and day rollover. `BusyDataAccess` is `Pick<GoogleCalendarDataAccess, "fetchBusyIntervals">`. Widen it to include `fetchEvents`.

```ts
export interface CalendarBusyContextValue {
    snapshot: CalendarBusySnapshot;
    refresh(): void;
}
```

#### Readers (R-7, R-8)

- `src/components/ProjectManager/AgentPanel.tsx:288` calls `googleCalendarDataAccess.fetchBusyIntervals({ timeMin, timeMax })`.
- `src/components/GoogleCalendarIntegrationCard.tsx:129` calls `dataAccess.fetchEvents(...)` for `currentWeek()`.

#### Sign-out and disconnect (R-2)

Find the sign-out path in `src/auth/` and the disconnect action in `GoogleCalendarIntegrationCard.tsx`. Clear the cache in both.

## Notes

- The event list is limited to 8 days per request. Fetch one week per request.
- Event titles are cached only for weeks someone actually asked for, so this doesn't cache more personal data than needed.
