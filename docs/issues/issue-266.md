# Title: Use Schedule item durations when moving Pet occurrences around Busy time

## Issue Summary

The Pet page can move **Flexible** **Schedule items** around calendar **Busy time**. Its collision check treats an interval occurrence as a single instant and a fixed-time occurrence as occupying its entire configured window. A 10-minute potty break can overlap a calendar event that starts five minutes later, while a 10-minute feeding can move because an event overlaps the last 15 minutes of its hour-long window. Use the optional duration introduced in #263 to find a slot for the **Care activity**.

**Issues Required**: #263

## Requirements to Complete the Issue

1. **R-1. Detect collisions using the activity duration.** For a Flexible, unpaused occurrence with `durationMinutes`, check the half-open range from its current start through `start + durationMinutes`. A calendar event ending at the candidate start or beginning at the candidate finish leaves the slot free. Keep the existing placement order. Calendar Busy time triggers moves, and each earlier Flexible occurrence that has been placed reserves its occupied time for later moves. Fixed and paused occurrences continue to be skipped by this pass.
2. **R-2. Find the earliest later slot within the occurrence's limits.** The slot must fit around Busy time and earlier reservations. An interval occurrence may start as late as its resolved interval maximum, provided it finishes by the end of **Working hours**. A fixed-time occurrence must finish by the close of its configured window, clipped to the end of Working hours. Capture that close from `entry.end` before placement. A duration that exceeds the available window, including a zero-minute fixed-time window, leaves no valid move. If no slot fits after a calendar collision, keep the original timing and report the displacing busy run through `blockedBy`. On the Pet page, a block caused by the fixed-time window should identify that window's close.
3. **R-3. Keep placement separate from schedule deadlines and attribution.** For a duration-aware move, update the occurrence's start and compute the busy shift text and `deltaMinutes` using the existing rules, including any preceding Nap shift. Keep the resolved close used for overdue status and the pre-move fields used for **Activity record** attribution. The reserved activity range ends at the moved start plus duration.
4. **R-4. Preserve the fallback for an omitted duration.** An interval occurrence still uses a point collision check with its resolved maximum as the latest start. A fixed-time occurrence still uses its original window length and can move the entire window up to the end of Working hours. In a mixed schedule, both kinds of occurrence use the same occupied ranges when searching for a slot.

## Steps to Reproduce the Problem

1. After #263 is available, set **Working hours** to cover 09:00–18:00 and connect a calendar. On the Pet page, create a Flexible potty Schedule item with a 2–3 hour interval and a duration of 10 minutes. Log an **Activity record** at 11:55 and add a calendar event from 14:00 to 14:30. Before 13:55, check the schedule. It shows 13:55 even though the activity runs until 14:05. It should move to 14:30 when that slot is free.
2. In a separate schedule, create a Flexible fixed-time feeding at 12:00 with a 60-minute window and a duration of 10 minutes. Add a calendar event from 12:45 to 13:00. Before noon, check the schedule. It shows 13:00 even though the activity fits at 12:00.

## Testing

- In `src/lib/pets/schedule.test.ts`, use fixed dates and pass the two reproduction cases through `buildPetSchedule`. Also cover an activity that finishes exactly as Busy time starts and one that starts exactly when Busy time ends (R-1, R-2).
- Test two Flexible occurrences displaced by the same busy run. The second must wait until the first occurrence's duration ends. Run the case with and without a duration on the second occurrence (R-1, R-4).
- Test a 12:00 fixed-time occurrence with a 60-minute window and a 10-minute duration. It can move to 12:50 after Busy time ending at 12:50, and it gets `blockedBy` if the run ends at 12:55 or the configured window is zero minutes. Test an interval placed exactly at its latest start and one that would finish after Working hours (R-2).
- Verify that a moved occurrence retains its original deadline and attribution anchors, with the expected start, shift text, and delta. Include an interval already shifted by a **Nap** (R-3).
- In `src/components/pets/PetScheduleDeck.test.tsx`, verify that a fixed-time window block shows its actual cutoff. Keep the existing day-end and interval-limit cases passing (R-2, R-4).
- Run `pnpm install`, `pnpm run build`, and `pnpm test:unit src/lib/pets/schedule.test.ts src/components/pets/PetScheduleDeck.test.tsx`.

## Context

### Change Files

#### Pet schedule placement (R-1 to R-4)

Code Source: `src/lib/pets/schedule.ts`

`buildPetSchedule(input: BuildPetScheduleInput): PetDaySchedule` calls `placeAroundBusyTime(entries, input, dayStart, dayEnd)`. Use each `entry.itemId` to read `durationMinutes` from `input.scheduleItems`. Use that duration in the existing overlap check and occupied ranges, and calculate the latest start from the pre-move `entry.end` and `dayEnd`. The `windowEnd` and `unshiftedWindowEnd` fields are used for **Activity record** matching and can point to the next occurrence's start. Use the pre-move `entry.end` for the placement deadline.

#### Blocked fixed-time window (R-2)

Code Sources: `src/lib/pets/types.ts`, `src/components/pets/PetScheduleDeck.tsx`

Add a `fixed-time-window` reason to `PetBlockedReason` for a duration-aware fixed-time move limited by its window before day end. `blockedCopy(entry, dayEnd)` can use `entry.end` for that reason and keep the existing copy for `interval-limit` and `day-end`.

## Notes

- F-008 Schedule item durations (`docs/work/features/F-008-schedule-item-durations.md`) records this as a follow-up outside S-002. The Nap **Reflow** preview already calls `buildPetSchedule` for the calendar part of its preview in `src/lib/pets/reflow.ts`.
