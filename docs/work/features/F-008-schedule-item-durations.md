---
id: F-008
title: Schedule item durations
scale: feature
parent: S-002
depends_on: []
status: ready
executor: opus-5.5
adrs: []
---

# F-008 Schedule item durations

## How It Works

A **Schedule item** can have an optional duration: how long the **Care activity** takes. The Pet page uses it to fit **Flexible** Schedule items around calendar **Busy time**. The Daily and Weekly projected finish on the Timer page count that time (#171), and the **Week calendar** (F-009) uses the same occurrence projection. Schedule items without a duration contribute no time to that projection.

## User Flows

1. On the Pet page, the user adds a "Potty" Schedule item with 10 in Duration (min). The schedule card now reads "· 10 min".
2. On the Timer page, the Daily projected finish moves later by the potty breaks that fall between now and the finish.
3. The user logs a potty **Activity record**. That occurrence stops counting, and the finish moves earlier again.

## Acceptance Criteria

- AC-1: A Schedule item can store an optional duration of 1–240 whole minutes. Existing and new items have none until one is set.
- AC-2: The Schedule item form has an optional "Duration (min)" field. Blank saves none. Out-of-range or non-integer input is rejected.
- AC-3: Schedule item cards show "· N min" when a duration is set.
- AC-4: The duration syncs like other Schedule item fields.
- AC-5: A projection returns, for a time range, every occurrence of each active Schedule item with a duration, as a blocked time range:
  - **Today**: each item's next occurrence comes from the Pet page's own day schedule, including **Nap** and calendar shifts. Later occurrences today chain from it.
  - **Future days**: fixed-time items start at their window start each day. Interval items start at day start plus their minimum interval, then chain every minimum interval.
  - Each occurrence blocks from the earliest point of its window. One whose window is already open blocks from now. Everything stays within **Working hours**.
- AC-6: An occurrence fulfilled by an Activity record blocks no time. An overdue, unfulfilled occurrence blocks its duration starting now.
- AC-7: The Daily and Weekly projected finish both count Schedule item time:
  - Each occurrence starting before the finish pushes the finish later by the part not already overlapping another counted block.
  - This repeats until no new occurrence falls before the finish.
  - Occurrences after the finish don't count.
- AC-8: With no Schedule item durations set, both projected finish values are unchanged.
- AC-9: On the Pet page, a Flexible, unpaused occurrence with a duration uses the full activity time when checking for Busy time. If it collides, it moves to the earliest available slot around Busy time and earlier placements.
  - A fixed-time occurrence must finish by its window close. An interval occurrence can start up to its resolved interval maximum. Both must finish within Working hours.
  - If no slot fits, the Pet page keeps the original timing and shows the conflict. If the fixed-time window prevents the move, the message shows that window's close.
  - A move keeps the original deadline for overdue status and the association with Activity records. The shift explanation includes any prior Nap shift. Occurrences without a duration use their existing timing rules.

## Edge Cases

- Two occurrences with overlapping time count the overlap once.
- An interval chain that runs past the end of Working hours stops for that day. The next day starts fresh from day start.
- A paused interval item (the Pet is napping) follows the Pet page schedule for today.
- An inactive Schedule item never blocks time.
- Pushing the finish into the next day brings that day's occurrences in, through the future-day rule.

## UI and Behavior Details

- The duration field sits with the other timing fields on the Schedule item form, as a narrow number input.
- When a Flexible fixed-time Schedule item's window is not longer than its Duration (min), the form shows the muted hint "To move around Busy time, the window must be longer than the duration." It is advice only, not an error, and it does not block submit.
- The projected finish info text is not changed.

## Out of Scope

- Counting calendar Busy time in the projected finish (follow-up idea).
- Shifting future-day occurrences around meetings. On the Week calendar they may overlap.
- Per-Care-activity default durations.
- Editing an existing Schedule item.

## Decisions

- Duration is optional, from 1 to 240 minutes, with no defaults.
- Both the Daily and Weekly finish count it. Only occurrences before the finish count, rather than a flat sum.
- Today's next occurrence comes from the Pet page schedule, so the Pet page, the finish estimates and the Week calendar agree.
- Schedule items stay add-only. An existing item gets a duration by removing it and adding it again, and editing is out of scope.
- Schedule item time is added straight onto the projected finish. It does not roll over to the next Working hours period or skip non-workable days, so a small overrun can show past the end of the working day.
- The fixed-time window keeps its 0-minute default. When a Flexible fixed-time item's window is not longer than its duration, the form shows a hint, because such an item cannot move around Busy time.

## Issues

| Order | Issue | Depends on | Parallel / Sequential |
|---|---|---|---|
| 1 | issue-263 | | Parallel with issue-264 |
| 2 | issue-264 | | Parallel with issue-263 and issue-266 |
| 3 | issue-265 | issue-263, issue-264 | Parallel with issue-266 |
| 4 | issue-266 | issue-263 | Parallel with issue-264 and issue-265 |

## Open Questions

- None
