---
id: F-006
title: Change a Goal tracker’s Cadence from This period
scale: feature
parent: none
depends_on: []
status: ready
executor: opus-5.5
adrs: [0003]
---

# F-006 Change a Goal tracker’s Cadence from This period

## How It Works

Open **This period** on an active **Goal tracker** to change its **Cadence** or **Cadence anchor**. The dialog previews the revised **Periods** and how saved **Check-ins** will move. Review any Check-ins that need a decision, then save the change on the existing Goal tracker.

## User Flows

1. Correct a tracker that runs on the wrong alternating Sundays. Open **This period**, select a Sunday one week earlier, and check the first and current Periods in the preview. Save to see the revised dates in Goals.
2. Change a weekly tracker to monthly. See which Check-ins for the same **Goal** land in the same Period. Choose a Check-in to keep in each collision or use **Keep all** to combine the entries in every remaining collision. Review the result before saving.
3. Move the first Period forward. For each Check-in that falls before the revised first Period, choose whether to move it into that Period or discard it. Change the anchor if you prefer a revised schedule that keeps those Check-ins in range.

## Acceptance Criteria

- AC-1 — **This period** is a keyboard-operable control within the Period heading of an active tracker, including one whose first Period is in the future. It looks interactive at rest, on hover, and on focus. Hover and focus explain that it opens the Cadence editor. The labelled modal stays fully usable over the Goals page scroller, keeps focus inside while open, and returns focus to the trigger on dismissal. Escape and the close control dismiss it. Archived trackers have no Cadence trigger. The rail’s **Edit** form edits tracker details.
- AC-2 — The dialog shows the saved Cadence and previews the proposed anchor, first Period range, and current Period range as the selection changes. The first Period follows the creation-date rule in the [glossary](../../../GLOSSARY.md#goals). When the proposal starts in the future, the preview shows the first range and indicates that there is no current Period.
- AC-3 — Users can switch between every-N-weeks and monthly-weekday Cadences, choose the weekday, and choose an interval of one or more whole weeks for every-N-weeks. Any date on the selected weekday can anchor an every-N-weeks Cadence. Monthly users choose the starting month under the existing monthly boundary rule, including boundaries that fall in the preceding month. Earlier and later controls move by whole Periods across the supported dates. A rule change suggests the valid anchor closest to the saved anchor, with the earlier date used on a tie.
- AC-4 — Each saved Check-in maps to the revised Period containing the later of its original Period start and the Goal’s creation date. If that date precedes the revised first Period, the dialog shows the original and proposed destination ranges and requires an explicit choice to move the Check-in to the first Period or discard it. A move into an occupied Period enters collision review. A Check-in moved on its own keeps its Goal and content.
- AC-5 — Each collision shows the Goal, the original and destination Period ranges, and the candidate Check-ins’ contents. The user can choose the survivor and review the entries that will be discarded. **Keep all** resolves every remaining collision using the [merge rules](../../adr/0003-remap-check-ins-on-cadence-change.md). The preview shows the merged Check-in, including the resulting Goal health and Focus goal values. Saving requires a decision for every Check-in before the revised first Period and every collision.
- AC-6 — A successful save applies the chosen Cadence and anchor and all reviewed Check-in changes together. Goals immediately reflects the revised ranges, countdown, due state, and Check-in and Review deck availability. Changing the saved Cadence or anchor clears the **Built period**, and that reset survives reload and Sync. Dismissing the editor discards pending selections. A failed save leaves the previous dates and Check-ins in place and shows an error in the dialog.
- AC-7 — An offline edit can be saved on the current **Surface**. Sync applies the Cadence change, reviewed Check-in changes, and Built period reset together. If a new or changed Check-in on another Surface affects the reviewed result, WorkTime asks the user to review the change again and the rest of Sync continues.
- AC-8 — The Check-in wizard, due nudge, Habit-backed **Goal metric**, Slip history, and Review deck use the revised Periods. Ordinary Review deck builds continue to advance the Built period. Importing a Goal tracker file still creates a new Goal tracker with a fresh anchor.

## Edge Cases

- A Goal tracker created November 10, 2026 with an every-two-weeks Sunday Cadence and a November 1 anchor has its first Period on November 15. Changing the anchor to November 8 moves the first Period to November 22.
- With the existing monthly Sunday rule, November 29, 2026 begins the December Period. The preview identifies it as December and shows the actual date range.
- A Goal created December 12 can have a Check-in in that December Period. When switching to weekly Sundays, the Check-in goes to December 6–12, the revised Period containing the Goal’s creation date.

## UI and Behavior Details

Show the chosen Cadence anchor and actual first Period as separate values. Keep the preview and history decisions in the same dialog so users can change dates and review the effect before saving.

## Decisions

- [ADR 0003 — Remap Check-ins when a Goal tracker’s Cadence changes](../../adr/0003-remap-check-ins-on-cadence-change.md)

## Issues

| Order | Issue | Parallel / Sequential |
|---|---|---|
| 1 | [issue-232](../../issues/issue-232.md) | Sequential |

## Open Questions

- None
