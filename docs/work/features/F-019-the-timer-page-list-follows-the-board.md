---
id: F-019
title: The timer page list follows the board
scale: feature
parent: none
depends_on: [F-018]
status: ready
executor: gemini-4-neon-medium
adrs: []
---

# F-019 The timer page list follows the board

From GitHub issue 286, "Add relevance sort type to the timer page task list".

## How It Works

The user plans on the board, but the **Task** list on the left of the timer page ignores that plan. Seeing what comes next in a **Project** means opening the board or the Switch sheet.

A new sort, **Relevance**, shows each **Project**'s plan in the order to act on it, and becomes the default. **Waiting** **Tasks** go on top so the user notices work that may have come back. **Blocked** **Tasks** go to the bottom because nothing can be done with them.

The list stays grouped by **Project**. **Projects** that can be worked on now come first, then **Project priority** decides. A **Project arrangement** made with the arrows wins over that, and can now be reset.

## User Flows

**Choosing the next Task.** The user opens the timer page. The first **Project** that is not **Off hours** and has the best **Project priority** is on top. Inside it are its **Waiting** **Tasks**, then In Progress, Next, and Backlog, each in **Manual order**.

**A Project goes Off hours.** At 4:51 PM a **Project** that ends at 5:00 PM moves below the **Projects** that are still open and shows a moon icon. Its **Tasks** can still be started. If the timer is running on one of them, it keeps running.

**Arranging by hand, then resetting.** The user moves a **Project** up with its arrow. The **Projects** now stay where they are, whatever their priority or hours. A "Reset order" button appears beside the Sort menu. Pressing it brings the automatic order back.

**A Blocked Task that is also Waiting.** It sits with the **Blocked** **Tasks** at the bottom and shows a red dot, not the **Waiting** dot.

## Acceptance Criteria

Order inside a **Project**, under **Relevance**:

- AC-1: **Tasks** appear in this order: **Waiting**, In Progress, Next, Backlog, **Tasks** with no **Status**, **Blocked**, **Done**.
- AC-2: A **Task** that is both **Blocked** and **Waiting** counts as **Blocked**.
- AC-3: **Waiting** **Tasks** are ordered among themselves by **Status** (In Progress, Next, Backlog).
- AC-4: Remaining ties follow **Manual order**, settled exactly as on the board: position, then the **Task** created first, then the lower **Task** id.
- AC-5: Timer **Tasks** with no **Project Manager** **Task**, such as one created by starting a **To-do**, are the ones with no **Status**. They keep their stored order.
- AC-6: The "No project" group uses the same rules.
- AC-7: The **Active task** is not moved to the top.

Order of the **Projects**, under **Relevance**:

- AC-8: Without a **Project arrangement**, **Projects** that are not **Off hours** come first. Within each part: lower **Project priority**, with blank last, then less total work remaining, then lower **Project** id.
- AC-9: A **Project** is **Off hours** on a day that is not workable, before its start time, and when less than 10 minutes are left before its end time.
- AC-10: The order catches up with the clock within a minute while the page is visible, and at once when the user returns to it. This applies even to the **Project** being worked on.
- AC-11: An **Off hours** **Project** shows a moon icon with a tooltip giving its workable days and hours. It shows with or without a **Project arrangement**, and only under **Relevance**.
- AC-12: With a **Project arrangement**, arranged **Projects** stay exactly where the user put them. **Projects** that are not in it follow in the automatic order.
- AC-13: "No project" is always last, even below **Off hours** **Projects**.

The Sort menu:

- AC-14: The menu lists Relevance, Project, Importance, Due date, Estimate (asc), Estimate (desc). The "Default" entry is gone.
- AC-15: **Relevance** is used when no sort is saved, when the saved value is not valid, and when the saved value is the old "Default". Any other saved sort is kept.

Reset:

- AC-16: "Reset order" shows only while a **Project arrangement** exists, under every sort.
- AC-17: Pressing it clears the **Project arrangement** for every sort at once, with no confirmation. It stays cleared after a reload.

**Blocked** dot:

- AC-18: Every **Blocked** row in this list shows a red dot, under every sort. It replaces the **Waiting** dot when both apply.

## UI and Behavior Details

- The moon is small and muted, beside the **Project** name, and never pushes out the name, count, or arrows. **Off hours** rows are not dimmed.
- "Reset order" is a small, quiet button on the same line as the Sort menu. After it disappears, keyboard focus goes to the Sort menu.
- The **Blocked** dot has the same size and place as the **Waiting** dot. The row tooltip gains a "Blocked" line and keeps its "Waiting on" line when both apply.
- No section headings or dividers are added between **Statuses**.

## Out of Scope

- Any change to **What's next**, the Switch sheet, the Today card, or the **Week calendar**.
- Changing how the other sorts order **Tasks** or **Projects**.
- A **Blocked** dot anywhere other than this list.
- Remembering which **Projects** are collapsed (GitHub issue 285).
- Syncing the sort or the **Project arrangement** between browsers.
- Hiding **Done** **Tasks** from the list.

## Decisions

- **Relevance shows, What's next suggests.** They share the board order, but this list also places **Waiting**, **Blocked**, and **Done** **Tasks**, which the Switch sheet hides. The top **Task** here can therefore differ from the **Top pick**.
- **The arrangement wins completely.** A **Project** placed by hand never moves because of its hours or priority. One arrow press saves the place of every **Project** in the list, so the automatic order stops for all of them until it is reset.
- **"No project" follows Manual order here.** F-018 skips **Manual order** for these **Tasks** in the Switch sheet. In this list, one rule for every group is easier to trust.
- **"Default" is removed.** It showed the order **Tasks** happen to be stored in, and an entry with that name that is not the default would confuse. This goes further than issue 286 first asked.
- **Moon icon instead of a word.** The group heading is too narrow for a label without cutting off **Project** names.

## Issues

| Order | Issue | Depends on | Parallel / Sequential |
| ----- | ----- | ---------- | --------------------- |
| 1 | issue-286 | - | - |
| 2 | issue-304 | issue-286 | Sequential |
| 3 | issue-305 | issue-304 | Sequential |

## Dependency Check

F-018 must be finished first: issue-286 uses the Manual order comparison from issue-303 and the workable-now rule from issue-224. The three issues do not need each other's behavior, but all of them edit the same component and test file, so they run one after another. There are no cycles.

## Open Questions

- None
