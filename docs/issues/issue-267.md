# Title: Google Calendar edge function: drop declined and free events, mark pushed-task events

## Issue Summary

The `google-calendar` edge function counts meetings you **declined** as busy time. Its event list also can't tell "free" (transparent) events or WorkTime's own pushed-task events apart from real meetings. Filter declined events out of both busy time and the event list, filter transparent events out of the event list, and tag pushed-task events with their Task id. The **Week calendar** needs this. It also fixes declined meetings blocking the **Start-of-Day plan** and Pet placement.

**Issues Required**: None

**Feature**: F-009 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-2

## Requirements to Complete the Issue

1. R-1: Busy time (`listTimedBusyEvents`) requests `attendees(self,responseStatus)` and leaves out any event whose attendee with `self: true` has `responseStatus: "declined"`. Events without `attendees`, or without a `self` attendee, are kept.
2. R-2: The event list (`listCalendarEvents`) requests `transparency`, `attendees(self,responseStatus)` and `extendedProperties/private`. It leaves out cancelled, transparent and self-declined events.
3. R-3: Each event-list item whose private extended property `worktime:taskId` is a string is returned with `task_id: <that id>`. The client type `GoogleCalendarEvent` gets `taskId?: string`, parsed in `SupabaseGoogleCalendarDataAccess.fetchEvents`.
4. R-4: Nothing else changes: all-day handling, pushed-task removal from busy time, the 8-day limit on the event list, sorting, sources and errors.

## Testing

- Edge function tests next to `googleCalendarApi.ts` (follow the existing test file in `supabase/functions/google-calendar/`):
  - a self-declined event is left out of busy time and the event list
  - an accepted or no-attendee event is kept
  - a transparent event is left out of the event list
  - a pushed event in the list carries `task_id`
- `src/lib/data/GoogleCalendarDataAccess` tests: `taskId` is parsed when present and absent otherwise.
- Run `pnpm install`, `pnpm run build`, and the touched tests. Redeploy the `google-calendar` function per [supabase/README.md](../../supabase/README.md#local-setup).

## Context

### Change Files

#### Busy-time event filter (R-1)

Code Source: `supabase/functions/google-calendar/googleCalendarApi.ts:118` `eventInterval(value)` and `:160` `listTimedBusyEvents`

```ts
fields: "nextPageToken,items(start,end,status,transparency,extendedProperties/private)",
// ...
if (event.status === "cancelled" || event.transparency === "transparent") return null;
```

Code Change Description: Add `attendees(self,responseStatus)` to `fields`, and return null when `attendees.some(a => a.self === true && a.responseStatus === "declined")`.

#### Event list (R-2, R-3)

Code Source: `supabase/functions/google-calendar/googleCalendarApi.ts:193` `listCalendarEvents`

```ts
fields: "nextPageToken,items(id,summary,start,end,status)",
```

Code Change Description: Widen `fields`, apply the filters, and add `task_id`. The connection fan-out in `googleCalendarConnections.ts:190` passes events through unchanged.

#### Client type (R-3)

Code Source: `src/lib/data/GoogleCalendarDataAccess.ts:55` `GoogleCalendarEvent`, and `fetchEvents` around line 365.

## Notes

- `freeBusy` is only used as a gate before the per-calendar event listing, so no change is needed there.
- The visible side effect: declined meetings stop blocking time everywhere busy time is used.
