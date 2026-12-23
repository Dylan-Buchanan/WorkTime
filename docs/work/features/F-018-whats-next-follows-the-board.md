---
id: F-018
title: What's next follows the board
scale: feature
parent: none
depends_on: []
status: ready
executor: gemini-4-neon-medium
adrs: []
---

# F-018 What's next follows the board

From GitHub issue 224, "Include project status column order in the next-task top pick".

## How It Works

The user plans by setting **Project priority**, moving **Tasks** between **Statuses**, and dragging them into **Manual order**. The Switch sheet ignores most of that plan: when priority and due date tie, it offers the shortest **Task**, even one at the bottom of its column.

After this feature **What's next** follows the board. **Tasks** that can be worked on now come first. Within that, the first difference decides:

1. **Project priority**
2. **Status**: In Progress, Next, Backlog
3. **Manual order**
4. Due date, soonest first, none last
5. **Task** priority: High, Medium, Low
6. Fewest **Work periods** remaining, then title, then id

**Manual order** also becomes reliable, because the ranking now depends on it: ties are settled the same way everywhere, and a **Task** that changes **Status** without being dragged goes to the bottom of its new column.

## User Flows

**Switching to the planned Task.** WorkTime / Next holds a 3-period **Task** above a 1-period **Task**. The user presses Switch. The 3-period **Task** is the **Top pick** and the 1-period **Task** is the **Quick win**.

**A Project whose hours are over.** At 5:30 PM the top **Project** closed at 5:00 PM and a second **Project** is open until 9:00 PM. The **Top pick** comes from the second **Project**. **Tasks** from the first can still be picked further down.

**Late at night.** Every **Project** is closed. The sheet uses the normal order instead of going empty.

**Starting a Task.** The user starts a Next **Task**. It moves to the bottom of In Progress, below the **Tasks** already there.

**Switching away and back.** The user switches from **Task** A to **Task** B in the same **Project**. A stays In Progress, so the next Switch ranks it above every Next **Task**. Marking A as **Waiting** or moving it back to Next avoids that.

**Changing Status in the inspector or list.** The **Task** goes to the bottom of its new column. Dragging still puts it exactly where it is dropped.

## Acceptance Criteria

Manual order:

- AC-1: When two **Tasks** in one **Status** hold the same position, the one created first comes first, then the lower id. The board, the list, drag and drop, and **What's next** all agree.
- AC-2: A **Task** whose **Status** changes by any route other than dragging goes to the bottom of its new column. This includes the inspector, the list, completing a **Task**, and starting work.
- AC-3: A new **Task** goes to the bottom of its column.
- AC-4: Dragging still puts a **Task** where it is dropped. An edit that leaves the **Status** unchanged never moves a **Task**.

Ranking:

- AC-5: A **Task** can be worked on now when it has no **Project**, or when the current time is inside its **Project**'s workable hours with at least 10 minutes left before they close. These **Tasks** rank above all others for the **Top pick**, **Quick win**, and **Next up**. If none can be worked on now, the rest of the order applies unchanged.
- AC-6: Lower **Project priority** goes first, 0 is the highest, and a **Project** without one comes after every **Project** that has one. Between **Projects** that tie, the one with less total work remaining goes first, then the lower **Project** id.
- AC-7: **Tasks** with no **Project** come after all **Project** **Tasks** that are equally workable now. They skip **Manual order** and use every other step.
- AC-8: Within a **Project**, In Progress goes before Next, and Next before Backlog, whatever the size of the **Task**.
- AC-9: Within a **Project** and **Status**, **Manual order** decides.
- AC-10: The **Top pick** is the first **Task** in this order.
- AC-11: The **Quick win** looks at what is left after the **Top pick**, takes the **Project** that now comes first, and offers its shortest **Task**, ignoring **Status** and **Manual order**. **Tasks** with no **Project** count together as one last group. Equal lengths use the order above.
- AC-12: **Next up** is the first remaining **Task** in this order that is High priority or due by the end of this week, including overdue.
- AC-13: **Tasks** without an **Estimate** are never the **Top pick**, **Quick win**, or **Next up**.
- AC-14: Other options keeps its current grouping and order.
- AC-15: No **Task** is hidden or refused because its **Project**'s hours are closed. **Projects** that are not workable today stay excluded, as they are now.

## UI and Behavior Details

- The Switch sheet looks exactly the same, in both its switch and **Waiting** versions. No new labels, badges, or explanations.
- "Now" is the moment the sheet opened. The order does not shift for closing hours while it is open.
- Cards that share a position today may change places once on the board.

## Out of Scope

- The **Week calendar** and **Week order**.
- The **Today** card and its **Next task**.
- The **Projected finish**.
- Checking **Busy time**, **Working hours**, or whether all of a **Task**'s work fits today.
- Lifting overdue or due-today **Tasks** above the board order.
- Renumbering positions that are already saved.

## Decisions

- **The board is the plan.** Due date and **Task** priority sit below **Manual order**, so they never decide between **Tasks** in a **Project**, only between **Tasks** with no **Project**. The user moves urgent **Tasks** up by hand.
- **"Can be worked on now", not "can be finished today".** Requiring a full fit would skip a large **Task** at the top of a column every afternoon. **Busy time** affects every **Task** equally, so it cannot change the order.
- **What's next and Week order stay different.** They share **Project priority**, remaining work, and **Status**. **Week order** then uses priority and due date, which matter more when planning several days.
- **The Quick win stays inside one Project.** It can be a long **Task** when that **Project** has nothing shorter.
- **The bottom of the column is the default**, so a high position always means the user put the **Task** there or the ones above it left.

## Issues

| Order | Issue | Depends on | Parallel / Sequential |
| ----- | ----- | ---------- | --------------------- |
| 1 | issue-303 | - | - |
| 2 | issue-224 | issue-303 | Sequential |

## Dependency Check

issue-224 uses the Manual order comparison that issue-303 adds. There are no cycles and no dependency on F-017.

## Open Questions

- None
