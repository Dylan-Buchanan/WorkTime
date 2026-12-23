# WorkTime

WorkTime is a personal focus-time tracker: it times focused work against tasks, and plans and reviews that work alongside to-dos, habits, goals, and daily routines.

## Language

### Timer

**Work period**:
A single timed stretch of focused work, 25 minutes by default.
_Avoid_: Pomodoro, work window, session, focus session, interval

**Cycle**:
One **Work period** that ran to its planned end, together with the break that follows it, even if that break was a **Skipped break**. A **Work period** ended by **End focus** does not complete a cycle.
_Avoid_: Pomodoro, round

**Skipped break**:
A break offered after a **Work period** and passed over instead of taken.
_Avoid_: Missed break

**Estimate**:
The number of **Work periods** a **Task** or a **To-do** **Occurrence** is expected to take.
_Avoid_: Pomodoro estimate, points

**Active task**:
The **Task** the timer is currently crediting.
_Avoid_: Current task, selected task

**Switch**:
Handing the rest of the running **Work period** to another **Task**.
_Avoid_: Swap, change task

**End focus**:
Stopping a **Work period** before its planned end.
_Avoid_: Discard, stop, cancel

**Break discipline**:
The share of **Cycles** whose break was taken at its full length.
_Avoid_: Break compliance, rest score

**Resume note**:
A short record left on a **Task** when stepping away from it, saying where you are, the next action, and any open question.
_Avoid_: Exit memo, memo, handoff note

**Energy rating**:
The energy, clarity, and caffeine record attached to one **Work period**.
_Avoid_: Energy check-in, energy entry, mood

**Carried**:
Describes an energy or clarity value copied forward from an earlier **Energy rating** on the same day.
_Avoid_: Prefilled, inherited

**Pomodoro**:
The run of **Cycles** that ends in a **Long break**, four by default.
_Avoid_: Set, cycle, segment

**Short break**:
The break that ends every **Cycle** in a **Pomodoro** except the last.
_Avoid_: Rest

**Long break**:
The break that ends the last **Cycle** of a **Pomodoro**.
_Avoid_: Rest

**Slice**:
The part of a **Work period** credited to one **Task**. A **Work period** has more than one slice when work switches between **Tasks** partway through.
_Avoid_: Partial, partial pomodoro, log row

### Tasks & Projects

**Project**:
A named, coloured group of **Tasks**.
_Avoid_: Workspace, list

**Project priority**:
A number from 0 to 99 ranking a **Project** against others when planning the week and in **What's next**; lower goes first. A **Project** without one comes after every **Project** that has one. Duplicate priorities are allowed, and 0 is a real priority, not blank.
_Avoid_: Project rank, project order, sort order

**Project arrangement**:
The order the user has placed **Projects** in by hand on the timer page. It is separate from **Project priority** and wins over it there.
_Avoid_: Project order, group order

**Off hours**:
Describes a **Project** whose workable hours or days do not cover the current time, or that has less than 10 minutes of them left. Its **Tasks** can still be started.
_Avoid_: Closed, inactive, unavailable

**Task**:
A unit of work, usually in a **Project**, that has a **Status** and is worked on in **Work periods**.
_Avoid_: PM task, app task, timer task

**Task link**:
The connection between a timer **Task** and its **Project Manager** Task. A **Task** without one is incomplete, and a missing or stale link is repaired by matching; zero or several matches go to the duplicate review instead of creating a Task.
_Avoid_: appTaskId, foreign key, heuristic link

**Status**:
Where a **Task** stands in its workflow: Backlog, Next, In Progress, **Blocked**, or **Done**.
_Avoid_: State, stage, column

**Manual order**:
The order the user has arranged **Tasks** in within one **Status**.
_Avoid_: Column order, sort order, position

**Relevance**:
The order of the timer page's **Task** list that shows what to act on first, following **Project priority**, **Status**, and **Manual order**. Unlike **What's next**, it lists every **Task**, including **Waiting** and **Blocked** ones.
_Avoid_: Default order, smart sort, recommended

**Blocked**:
The **Status** of a **Task** that can't move forward because of an obstacle.
_Avoid_: Stuck, on hold

**Done**:
The **Status** of a finished **Task**.
_Avoid_: Complete, finalized, closed

**Waiting**:
A marker on a **Task** that has been handed to an agent or a person and is expected back. It is independent of **Status**.
_Avoid_: On hold, delegated, paused

**Prerequisite**:
A **Task** that must be **Done** before another **Task** can start.
_Avoid_: Related task, dependency, blocker

**Archived**:
Describes a **Task** or **Project** hidden from active work but kept for history.
_Avoid_: Deleted, removed

**External issue**:
An item from Linear, GitHub, or Shortcut that a **Task** is linked to.
_Avoid_: Ticket, story, card

**Hidden repository**:
A GitHub repository that has been hidden in the GitHub integration card. It does not appear in repository lists and is not synced while hidden, but its sync selection and options are kept, so unhiding restores it as it was.
_Avoid_: Archived repository, removed repository

### Planning

**Working hours**:
The span from the configured Start of day to End of day in which **Work periods**, **Busy time**, and reminders are planned.
_Avoid_: Work day, shift, office hours

**Start-of-Day plan**:
The ordered set of **Tasks** and **Estimates** chosen for a day.
_Avoid_: Daily plan, SOD

**End-of-Day brief**:
The review of a day against its **Start-of-Day plan**, quoting each remaining **Task**'s **Resume note**.
_Avoid_: EOD, recap, summary

**Proposal**:
A change to **Tasks** suggested by the agent that only takes effect once approved.
_Avoid_: Suggestion, draft

**Next task**:
The **Task** the Today card offers to start now: the first due **Task** in Today's order that isn't **Waiting**, or failing that the first due **To-do** **Occurrence**. It presents Today's order rather than ranking it; **What's next** and **Top pick** stay separate.
_Avoid_: Next up, up next

**What's next**:
The ranked suggestion of which **Task** to work on now.
_Avoid_: Recommendations, queue

**Top pick**:
The single **Task** **What's next** ranks first.
_Avoid_: Best task

**Quick win**:
The shortest **Task** in the first remaining **Project** group of **What's next**, ignoring **Status** and **Manual order**. It can be a long **Task** when that **Project** has nothing shorter.
_Avoid_: Easy task, low-hanging fruit

**Busy time**:
Time taken by calendar events, which isn't available for **Work periods**.
_Avoid_: Busy intervals, meetings, blocks

**Projected finish**:
The time today's remaining work is expected to be done, given **Working hours**, **Busy time**, and **Schedule items**. It is never later than End of day.
_Avoid_: Today estimate, daily projection, ETA

### To-dos

**To-do**:
A one-off or repeating item that has at most one pending **Occurrence** at a time. Working on an occurrence creates a **Task** for it.
_Avoid_: Chore, reminder, recurring task

**Recurrence rule**:
The one-off, weekly, monthly, or yearly pattern that decides when a **To-do**'s **Occurrences** fall due.
_Avoid_: Schedule, repeat

**Occurrence**:
A single due instance of a **To-do**. Checking it off records a completion and advances the **To-do** to its next occurrence.
_Avoid_: Instance, iteration

**Aging to-do**:
An undated **To-do** that has been around a week or more without being done, and is surfaced for attention.
_Avoid_: Stale to-do, old to-do

### Goals

**Goal tracker**:
A named group of **Goals** that are reviewed together on one **Cadence**.
_Avoid_: Goal set, tracker group, board

**Goal**:
An outcome being pursued inside a **Goal tracker**. It is active, achieved, or dropped.
_Avoid_: Objective, target, OKR

**Cadence**:
How often a **Goal tracker**'s **Periods** repeat, either every N weeks on a weekday or monthly on a weekday.
_Avoid_: Frequency, schedule

**Cadence anchor**:
The date a **Goal tracker** uses to place its recurring **Periods** on the calendar. Its first **Period** starts on the first **Cadence** boundary on or after both the anchor and the **Goal tracker**'s creation date.
_Avoid_: First period date, start date

**Period**:
One repeating review span of a **Goal tracker**.
_Avoid_: Sprint, cycle, interval

**Check-in**:
The record of one **Goal**'s progress for one **Period**. Each **Goal** has at most one per **Period**.
_Avoid_: Update, report, review

**Goal health**:
The On track, At risk, or Blocked judgement recorded in a **Check-in**. Its Blocked is not the **Task** **Status** of the same name.
_Avoid_: Status pill, goal status

**Planned item**:
Something a **Check-in** commits to doing in the next **Period**, with an optional due date.
_Avoid_: Plan, next step, commitment

**Miss reason**:
The explanation in a **Check-in** for why earlier **Planned items** did not happen.
_Avoid_: Excuse, blocker

**Focus goal**:
A **Goal** marked as a priority in a **Check-in**.
_Avoid_: Priority goal, starred goal

**Slip**:
A **Period** whose **Check-in** shows that a **Planned item** from the previous **Check-in** was not done.
_Avoid_: Miss, failure

**Escalated**:
Describes a **Goal** with two or more consecutive **Slips**.
_Avoid_: Flagged, at risk

**Linked project**:
The **Project** a **Goal** draws **Evidence** from, either its own or its **Goal tracker**'s.
_Avoid_: Goal project

**Evidence**:
**Done** **Tasks** from a **Goal**'s **Linked project** that were accepted as proof of progress in a **Check-in**.
_Avoid_: Proof, attachments

**Goal metric**:
A numeric target for a **Goal**, with its progress either entered by hand or taken from a **Habit** or an outside tracker.
_Avoid_: KPI, measure

**Review deck**:
A slide presentation summarising one **Goal tracker**'s **Period**. "Deck" alone is fine.
_Avoid_: Presentation, report

**Recap**:
The summary of one **Goal** in a **Review deck**, shown on one slide or across consecutive **Slide parts**.
_Avoid_: Goal slide, summary

**Slide part**:
One numbered slide that carries a portion of a **Review deck** slide's content when it needs more room.
_Avoid_: Continuation card, subslide

**Appendix**:
The trailing section of a **Review deck** that holds **Recaps** moved out of the main flow.
_Avoid_: Backup slides

**Built period**:
The latest **Period** a **Goal tracker** has had a **Review deck** produced for.
_Avoid_: Last export

### Habits

**Habit**:
A daily, weekly, or monthly practice that is checked off once per day, week, or month. Unlike a **To-do**, it is never timed and never goes overdue.
_Avoid_: Routine, streak item

**Habit completion**:
One check-off of a **Habit** for one day, week, or month.
_Avoid_: Check, tick

### Pet

**Pet**:
The animal being cared for, with a name and a birth date.
_Avoid_: Dog, animal

**Care activity**:
A kind of care given to the **Pet**: potty, feeding, training, or playtime.
_Avoid_: Event, task, chore

**Activity record**:
One logged **Care activity** at a moment in time.
_Avoid_: Log, entry

**Schedule item**:
A repeating **Care activity**, due either at a fixed time of day or a set interval after its last **Activity record**. It may carry an optional duration of 1–240 minutes, the time it takes and blocks in planning.
_Avoid_: Routine, reminder

**Fixed**:
Describes a **Schedule item** that never moves.
_Avoid_: Locked, pinned

**Flexible**:
Describes a **Schedule item** that may be moved by a **Reflow**.
_Avoid_: Movable, floating

**Nap**:
A stretch of time the **Pet** sleeps, which pushes back the schedule.
_Avoid_: Sleep, rest

**Reflow**:
The proposed reshuffle of **Flexible** **Schedule items** after a **Nap** ends.
_Avoid_: Reschedule, shift

**Training skill**:
A command the **Pet** is learning. It only moves forward, from Introduced to Progressing to Reliable.
_Avoid_: Trick, command

**Skill stamp**:
The keepsake badge for a **Training skill** that has been marked done.
_Avoid_: Badge, award, trophy

**Fixation**:
A current obsession or problem behaviour of the **Pet**. It stays active until it is resolved with a note on how it went away.
_Avoid_: Issue, problem, habit

**Notable event**:
A hand-recorded milestone moment in the **Pet**'s life, kept apart from **Activity records**.
_Avoid_: Milestone, memory

**Weight entry**:
One recorded weighing of the **Pet**. The latest entry is its current weight.
_Avoid_: Weigh-in, measurement

### Pages

**Project Manager**:
The page for organising **Projects** and their **Tasks** as a board or a list.
_Avoid_: PM, task board

**Analytics**:
The page that charts past **Work periods** and their outcomes over a chosen date range.
_Avoid_: Reports, stats, insights

**Today**:
The page for the current day's **Tasks**, **To-dos**, and **Habits**, with the day's completed **Work periods**. **Waiting** **Tasks** are pinned to the top.
_Avoid_: Dashboard, home

**Week overview**:
The page that shows the week's planned work, day by day, as summary cards above a **Week calendar**.
_Avoid_: Week view, weekly plan

**Week calendar**:
The day-by-day agenda on the **Week overview** that lists calendar events, **Schedule items**, and **Work blocks** in time order for each day, with **To-dos** as day-level chips. It is recomputed from current state and never edited directly.
_Avoid_: Weekly plan, schedule, timeline, week grid

**Week order**:
The order the **Week calendar** places and lists **Tasks**: **Project priority**, then fewest remaining **Work periods** in the **Project**, then **Status**, then the **Task**'s High/Medium/Low priority, due date, **Manual order**, title, and id. **Blocked**, **Waiting**, and prerequisite-blocked **Tasks** keep this order in the Unplaced tray.
_Avoid_: Week sort, calendar order, priority order

**Work block**:
A stretch of time on the **Week calendar** planned for one **Task**'s remaining **Work periods** and their breaks, placed in free time inside its **Project**'s workable hours.
_Avoid_: Slot, reservation, time block

### Platform

**Surface**:
One installed way of using the app, either the browser app or the desktop app. Some preferences and notes stay on the surface where they were made.
_Avoid_: Client, device, platform

### Appearance

**Colour mode**:
The Light, Dark, or System choice that sets whether a **Palette** or **Seasonal theme** shows its light or dark version.
_Avoid_: Theme, theme preference, appearance mode

**Palette**:
A preset set of app colours the user chooses, shown whenever no **Seasonal theme** is.
_Avoid_: Theme, colour scheme, skin

**Seasonal theme**:
A complete look, with its own colours and artwork, tied to a span of dates. It is either a **Season** or an **Occasion**, and it replaces the **Palette** while it shows.
_Avoid_: Theme, holiday theme, skin

**Season**:
One of the four **Seasonal themes** that together cover the whole year: Winter, Spring, Summer, and Fall.
_Avoid_: Autumn, quarter

**Occasion**:
A **Seasonal theme** that takes the place of the **Season** around it for a short time, such as Halloween.
_Avoid_: Holiday, event

**Scene**:
The artwork a **Seasonal theme** shows behind the app. It comes in two styles: Horizon, a landscape, and Atmosphere, large soft shapes.
_Avoid_: Wallpaper, background image

### Sync

**Staged change**:
An edit saved on one **Surface** that has not yet reached the account's shared data.
_Avoid_: Local change, unsynced change, dirty row

**Pending item**:
One record that holds at least one **Staged change**. The sync bar counts pending items, so several edits to one **Task** count once. A finished **Work period** the server hasn't confirmed counts as one until it does; a pending full wipe counts as one, plus each record it carries.
_Avoid_: Pending change, unsynced item

**Auto-sync**:
A sync the app starts on its own, as opposed to one started with the Sync data button.
_Avoid_: Background sync, scheduled sync

**Account source of truth**:
The newest copy of every synced record across all **Surfaces**, held in the account. A Surface that has taken it holds what every Surface has written.
_Avoid_: Server, cloud, remote, database

**Behind**:
Describes a **Surface** whose last pull is older than the **account source of truth**'s last change. A Surface that was the last writer is never behind.
_Avoid_: Stale, out of date, unsynced

**Last-synced copy**:
The copy of each record as it stood after the last successful sync on this **Surface**. A record that differs from its last-synced copy holds a **Staged change**.
_Avoid_: Baseline, snapshot

**Edit time**:
When a record was last edited on any **Surface**. When two **Surfaces** edit the same record, the later edit time wins. Edit times are stored in one canonical UTC form and compared as moments, never as text.
_Avoid_: Stamp, updated_at, timestamp
