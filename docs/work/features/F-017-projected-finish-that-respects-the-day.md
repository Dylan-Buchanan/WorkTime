---
id: F-017
title: A Projected finish that respects the day
scale: feature
parent: none
depends_on: []
status: draft
executor: gemini-4-neon-medium
adrs: []
---

# F-017 A Projected finish that respects the day

From GitHub issue 154, "Include Google Calendar meetings in the today estimate".

## How It Works

The Timer page's **Projected finish** card answers one question: when will today's work really be done? Today it ignores meetings, so it is optimistic and the day slips. It also shows tomorrow's date when the work does not fit.

After this feature the card fits today's remaining work into the time that is actually free:

1. Google Calendar **Busy time** takes its place first.
2. Pet **Schedule items** that have a duration take theirs next.
3. **Tasks** fill what is left inside **Working hours** and their **Project**'s workable hours: due and overdue work first, then flexible work (no due date).

The answer never goes past **End of day**. When due work does not fit, the card stays at **End of day** and warns how much may not get finished.

The "This week" version of the card is removed. The **Week calendar** now does that job.

## User Flows

**A day with meetings.** The card shows a finish time that already allows for the meetings still ahead, and a Meetings figure beside Focus and Breaks that explains the later time.

**Too much due today.** At 6 PM with 5 hours of due work and a 9 PM **End of day**, the card reads "Finish by 9:00 PM" with an amber warning that says how much due work may not get finished.

**Too much flexible work.** Due work ends at 7 PM and flexible work would run past 9 PM. The card reads "Finish by 9:00 PM" and shows no warning.

**Before the day starts.** At 7 AM with a 9 AM **Start of day**, work is counted from 9 AM.

**After the day ends.** At 10 PM with a 9 PM **End of day**, the time is replaced by "Your day ended at 9:00 PM". Due work that is left still shows the warning.

**Due work that cannot be worked on today.** A **Task** is due Saturday but its **Project** is only workable Monday to Friday. It counts in the warning, not in the finish time. If it is the only due work, the warning shows instead of "all caught up".

**Calendar trouble.** If a read fails, the card uses the last known meetings for today without comment. If a calendar is connected but there is nothing for today to use, it shows "Meetings not included". With no calendar connected it shows nothing extra.

## Acceptance Criteria

- AC-1: The "This week" card, the Today / This week switch, the day pill beside the time, and the "Later this week" chip are gone. Only the Projected finish card for today remains.
- AC-2: Work is never placed during Busy time or a Schedule item's block. Where those overlap, the time is counted once.
- AC-3: A meeting that does not take time the work could have used does not move the finish. Example: at 9:00, one hour of work in a Project that opens at 13:00 finishes at 14:00, with or without a 10:00–11:00 meeting.
- AC-4: Due and overdue work is placed before flexible work.
- AC-5: The finish time is never later than End of day.
- AC-6: The amber warning shows only when due or overdue work does not fit today, including when its Project's hours close first, and it states how much is left over. Flexible work never causes or adds to a warning.
- AC-7: Due and overdue work in a Project that is not workable today counts in the warning but not in the finish time, and replaces the "all caught up" message when it is the only due work.
- AC-8: Before Start of day, work is counted from Start of day.
- AC-9: After End of day, the card reads "Your day ended at <time>" instead of a finish time, with the warning when due work is left.
- AC-10: A Work period can split around unavailable time, but no piece is shorter than 10 minutes.
- AC-11: A running, paused, or stopped timer gets no special placement. Minutes already worked reduce the work left, and what is left goes in free time from now on.
- AC-12: Blocked Tasks count in neither the finish time nor the warning. Waiting Tasks count in both.
- AC-13: The time breakdown reads Focus, Breaks, Meetings, and the total includes all three. Meetings is hidden when it is zero and never includes Schedule items.
- AC-14: Busy time is the only source of meetings: all-day, declined, and "Free" events, events WorkTime created for a Task, and unselected calendars do not count.
- AC-15: A failed calendar read uses the last known meetings for today silently. "Meetings not included" shows only when a calendar is connected and nothing is available for today.
- AC-16: The "Projections" show/hide control is labelled "Projected finish" and keeps the visibility the user already chose.

## UI and Behavior Details

- The card keeps its sky-blue daily theme, size, and position.
- Breakdown example: `Focus 3h · Breaks 40m · Meetings 1h 30m`, then the total of all three.
- The warning reuses the card's existing amber line.
- "Meetings not included" is one small muted line, not amber.
- The Info text describes the new rules.

## Out of Scope

- The **Today** card and its "N work periods left" count, including which Tasks it lists.
- The **Week calendar** and its placement rules.
- Listing individual meetings on the card.
- Any new calendar refresh timing. The existing triggers stay: load, window focus, and day rollover.
- All-day events and changes to what counts as Busy time.
- Storing or syncing the Projected finish.

## Decisions

- **Meetings are time that cannot be worked, not minutes added to the end.** Adding minutes makes the finish too late when a meeting falls where no work could happen. Schedule items move to the same rule, so some finish times change on days without meetings.
- **Busy time is used exactly as it is**, which narrows the issue's "all events today", so the card and the Week calendar agree on what a meeting is.
- **The finish stops at End of day** and the warning carries the overflow, instead of showing tomorrow's date.
- **The weekly card is removed, not updated**, because the Week calendar replaced it.

## Issues

| Order | Issue | Depends on | Parallel / Sequential |
| ----- | ----- | ---------- | --------------------- |

## Dependency Check

Written with the issues.

## Sketch

1. Remove the "This week" card and its weekly calculation.
2. Build the calculation that fits today's work around Busy time and Schedule items, with tests.
3. Connect it to the card: today's meeting data, End of day limit, warning, and Meetings figure.

## Open Questions

- Which due work is placed first when Projects have different hours?
- What happens to a break that runs into a meeting?
- Do Tasks with an unfinished Prerequisite count?
- Which meeting minutes does the Meetings figure count?
- How is the leftover amount rounded and worded?
- How do the three issues map to GitHub issue 154?
