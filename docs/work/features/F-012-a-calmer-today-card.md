---
id: F-012
title: A calmer Today card that leads with the next task
scale: feature
parent: none
depends_on: []
status: ready
executor: deepseek-v4.1-flash
adrs: []
---

# F-012 A calmer Today card that leads with the next task

## How It Works

The Today card on the Timer page stops being a header full of summary chips above a scrolling stack of every list. It becomes one calm card:

- a **TODAY** eyebrow with today's date, and the day's remaining **Work periods** in the top-right corner;
- **NEXT TASK** — the one item to start now, what it is, and how much is left;
- a full-width **Start focus** button;
- a footer with the day's focused time on the left and the **Habits** as tappable circles on the right.

Everything else — the full Tasks and To-dos lists, what was finished today, and today's completed **Work periods** — is still there, one click away behind a chevron. The card opens collapsed every time.

The next task is the first due **Task** in the order Today already uses. A **Waiting** Task is never offered, because it has been handed to someone else. When no Task is due, the card offers the first due **To-do** **Occurrence** instead; starting focus on it creates its **Task**, as it does today.

## User Flows

**Opening the app.** The card shows the date, how many work periods remain, the next task, a big Start focus button, and the day's progress footer. Nothing needs to be expanded to answer "what do I do now?".

**Starting the next task.** Pressing Start focus starts the Task exactly as Today does today, including linking or creating the app Task. The button shows "Starting…" until the timer starts, then becomes a non-interactive "Focusing" for as long as a Work period runs.

**A to-do is the next thing.** When no Task is due but a To-do Occurrence is, the card shows it under the same NEXT TASK heading, with "To-do" in the meta line. Start focus creates its Task and begins the Work period. Pressing the title does nothing, because there is no Task to inspect yet.

**A break is running.** The Start focus button becomes a non-interactive "On break" and comes back when the break ends.

**Nothing is due.** The card drops the NEXT TASK heading and shows "Nothing left for today" where the title would be. There is no Start focus button. The footer still shows the day's focused time and habits.

**Checking in on habits.** Each habit is a circle in its colour. Pressing it marks it done for its period and fills the circle with a check; pressing it again clears the mark. The accessible name says the habit and its state.

**Looking at the whole day.** Pressing the header row expands the Tasks, To-dos, Done today, and Work periods lists under the Start focus button. The footer stays at the bottom. Pressing it again collapses them.

**A start is blocked or fails.** Pressing Start focus while a break runs, or when the start fails, shows the same amber notice Today shows now.

## Acceptance Criteria

- AC-1: The collapsed card shows the TODAY eyebrow with today's date, the remaining work-period count top right, the next task block, a full-width Start focus button, and a footer with today's focused line and habit circles.
- AC-2: The next task is the first due Task in Today's existing order and is never a Waiting Task; when no Task is due it is the first due To-do Occurrence.
- AC-3: When nothing is due, the card shows "Nothing left for today" with no NEXT TASK heading and no Start focus button, and the footer is unchanged.
- AC-4: The meta line names the Task's Project with its dot and name ("No project" when unassigned) or says "To-do" with a neutral dot, then the remaining Work periods, then an Overdue or This week badge only when it applies.
- AC-5: Pressing the next Task's title opens the task inspector; a To-do title is not interactive.
- AC-6: Start focus uses the same path Today uses today, including creating the Task for a To-do Occurrence, and shows "Starting…" while the start is in flight.
- AC-7: While a Work period runs the Start focus button is replaced by a non-interactive "Focusing"; while a break runs it is replaced by a non-interactive "On break".
- AC-8: The header count is the sum of the remaining Work periods of every Task and To-do in Today's scope, rounded up to whole Work periods, and hidden when it is zero.
- AC-9: The footer reads "No work periods yet today" when none are complete, otherwise "N work periods · Mm focused", counting Work periods as work windows.
- AC-10: Each Habit is a circle in its colour, filled with a check when complete and an outlined ring when not; pressing it toggles completion; each has an accessible name with the habit name and its state; the row wraps; the block is hidden when there are no Habits.
- AC-11: A chevron at the far right of the header toggles the expanded lists, which open above the footer and contain Tasks, To-dos, Done today, and Work periods, but no Habits group.
- AC-12: The expanded lists keep today's per-row actions, Waiting pinning, and deferred-finalize hints, and use work-period wording instead of pomodoro shorthand.
- AC-13: A start blocked by a running break still shows its notice, and a failed start still shows its error.
- AC-14: The card uses neutral chrome — neutral border and surface, no emerald glow, no calendar icon tile — with emerald only on the eyebrow, the Start focus button, and habit fills, and it renders correctly in both themes.
- AC-15: The "Today view" panel toggle still shows and hides the card.

## UI and Behavior Details

Layout, top to bottom:

1. **Header row** — a full-width toggle button. Left: "TODAY" in emerald uppercase with wide tracking, and the date ("Sun, Dec 13") in secondary text below it. Right: the remaining count ("3 work periods left"), hidden at zero. Far right: a chevron, pointing right when collapsed and down when expanded.
2. **Notice** — the existing amber status line, only when a start is blocked or fails.
3. **Next task block** — a "NEXT TASK" heading in the small uppercase secondary style, the title in large semibold, and the meta line.
4. **Start focus** — a full-width solid emerald button with the Play icon and the label "Start focus".
5. **Expanded lists** — only when expanded: Tasks, To-dos, Done today, and Work periods, each keeping its current rows, headings, and actions. No Habits group.
6. **Footer** — a divider, then a row: the focused line on the left, and "Habits" with the habit circles right-aligned.

Copy:

| Place | Copy |
| --- | --- |
| Eyebrow | `TODAY` |
| Date | Short weekday, short month, day number — e.g. `Sun, Dec 13` |
| Header count | `3 work periods left`, `1 work period left`; hidden at zero |
| Heading | `NEXT TASK` |
| Meta, Task | `<project dot> WorkTime · 3 work periods left` |
| Meta, unassigned Task | `<neutral dot> No project · 3 work periods left` |
| Meta, To-do | `<neutral dot> To-do · 1 work period left` |
| CTA | `Start focus`, `Starting…`, `Focusing`, `On break` |
| Footer, focused | `No work periods yet today` or `2 work periods · 50m focused` |
| Footer, habits | `Habits` |
| Empty day | `Nothing left for today` |
| Expanded group headings | `Tasks`, `To-dos`, `Done today (n)`, `Work periods` |

States:

| State | Card |
| --- | --- |
| Idle | Full next task block and Start focus button |
| Starting | CTA disabled, label "Starting…" |
| Work period running | CTA replaced by non-interactive "Focusing" |
| Break running | CTA replaced by non-interactive "On break" |
| Nothing due | No heading, "Nothing left for today", no CTA |
| No habits | Footer habits block absent |
| No work periods | Footer reads "No work periods yet today" |
| Start failed | Amber notice above the next task block |

Sizing and theme:

- The card keeps the Timer page's `max-w-md` column width; no new widths or breakpoints.
- Rounded corners, neutral border and surface, and a soft shadow, with no emerald glow and no icon tile.
- The emerald button uses the app's canonical solid fill with white text.
- Every colour comes from the neutral and emerald ramp remapped by `docs/theme.md`, so dark and light both read correctly.
- The habit circles are about 1.5rem across, with a white check on the fill and the habit colour as the ring when incomplete.

## Out of Scope

- Pomodoro wording anywhere else: Analytics ("Pomodoros"), the Timer page's "Focus progress", the to-do and habit pages. This card is the only surface that changes wording.
- The `/todos` page, which is a separate page and keeps its bucket layout.
- Choosing the next task with the What's next or switch ranking. That is a future feature; this card uses Today's existing order.
- Persisting the expanded state. The card opens collapsed on every load, as the current card does.
- Changing the Timer page column width or adding a second column.
- New sounds, animations, or transitions beyond the existing press sound and colour transitions.

## Decisions

- **Next task is a presentation of Today's order, not a ranking.** It is the first due Task (Waiting skipped), else the first due To-do Occurrence. "What's next" and "Top pick" remain separate concepts.
- **The block is named "Next task", not "Next up".** `SwitchSheet` already uses "Next up" as a promotion-tier badge, and a future switch-ordered next task will reuse the "next task" idea properly.
- **UI wording is the glossary's Work period**, not the mock's "focus block" or the current "pomodoro" shorthand. The header and next-task counts round up to whole Work periods; the expanded rows keep a fractional remaining while a Work period is partly done.
- **Habits live in the footer only.** The expanded lists drop the Habits group so the card does not show the same habits twice.
- **Neutral chrome.** The emerald border, glow, and icon tile go away; emerald is kept for the eyebrow, the primary action, and habit fills.
- **The expander opens above the footer**, so the focused line and habits stay the card's closing row.

## Issues

| Order | Issue | Depends on | Parallel / Sequential |
| ----- | ----- | ---------- | --------------------- |
| 1     | issue-291 | -       | -                     |

## Dependency Check

One issue with no dependencies, so there are no cycles and no ordering constraints. `workfiles.py check` passes.

## Open Questions

- None
