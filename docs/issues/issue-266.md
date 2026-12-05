# Title: Pet placement around calendar busy time ignores Schedule item duration

## Issue Summary

When a **Flexible** **Schedule item** collides with calendar **Busy time**, the Pet schedule moves it to a free spot. But the clash check gives each item the wrong length:

- **Interval items are treated as instants (length 0).** A potty break at 13:55 before a 14:00 meeting doesn't count as a clash, even though the walk runs into the meeting. Interval items also never mark time as taken, so later moved items can be placed over them.
- **Fixed-time items use their whole *window* as their length.** A 12:00 feeding with a 60-minute window is treated as taking the full hour. So it gets moved whenever any meeting touches that hour, even though the feeding takes 10 minutes and would fit.

Now that Schedule items can have a duration (#263), placement should use it.

**Issues Required**: #263

## Requirements to Complete the Issue

1. R-1: In `placeAroundBusyTime`, an item **with** `durationMinutes` clashes with a busy run when `[start, start + duration)` overlaps it. When placed, it marks that range as taken.
2. R-2: An item with a duration must still sit inside its window:
   - an interval item may start no later than its window max (`entry.end`)
   - a fixed-time item must finish by its window end (latest start = window end − duration)
   - if no slot fits, `blockedBy` is set as today
3. R-3: An item **without** a duration keeps today's behaviour exactly (interval = instant, fixed-time = window length), so existing schedules don't change until a duration is set.
4. R-4: When a moved item has a duration, the shift text and `deltaMinutes` stay as they are today.

## Steps to Reproduce the Problem

1. On the Pet page, create a Flexible interval potty item (2–3 h) and log a potty so the next one is due at 13:55. Connect a calendar with a meeting 14:00–14:30.
2. The schedule keeps potty at 13:55 with no shift, even though a 10-minute potty break runs into the meeting.
3. Create a Flexible fixed-time feeding at 12:00 with a 60-minute window and add a meeting 12:45–13:00. The feeding moves to 13:00, even though a 10-minute feeding at 12:00 fits.

## Testing

- `src/lib/pets/schedule.test.ts`: add cases where:
  - an interval item with a 10-min duration at 13:55 moves to 14:30 for a 14:00 meeting
  - a fixed-time 12:00 item with a 60-min window and a 10-min duration stays put for a 12:45 meeting
  - a fixed-time item whose duration can't fit before its window end gets `blockedBy`
  - two moved items with durations don't overlap
  - items without durations produce exactly today's results (existing tests pass unchanged)
- Run `pnpm install`, `pnpm run build`, and the test file.

## Context

### Change Files

#### Busy-time placement (R-1 to R-4)

Code Source: `src/lib/pets/schedule.ts:418` `placeAroundBusyTime(entries, input, dayStart, dayEnd)`
Code Description: For each Flexible, unpaused entry, it finds a busy run that "hits" the entry's start and moves the entry to the earliest taken-range end that's free and within `limit`.
Code Change Description: Get `length` from the item's `durationMinutes` when set, and use the window (fixed-time) or the window max (interval) only for `limit`. The entry needs access to its item's duration: add `durationMinutes?: number` to `PetScheduleEntry` when entries are built, or look it up from `input.scheduleItems`.

```ts
const length = entry.mode === "fixed-time" ? entry.end.getTime() - start : 0;
const limit = entry.mode === "fixed-time" ? dayEnd.getTime() - length : entry.end.getTime();
const hits = (range, candidate) => length > 0
    ? range.start < candidate + length && candidate < range.end
    : range.start <= candidate && candidate < range.end;
```

## Notes

- This bug is outside S-002 (Merged Week calendar). The nap **Reflow** proposal (`src/lib/pets/reflow.ts`) may have the same length assumption. Check it while you're there, and either fix it the same way or note it in the PR.
