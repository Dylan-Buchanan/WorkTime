---
id: F-007
title: Project priority
scale: feature
parent: S-002
depends_on: []
status: draft
executor: opus-5.5
adrs: []
---

# F-007 Project priority

## How It Works

Each **Project** can have a **Project priority**, a whole number from 0 to 99, where lower goes first. It's set in **Project Manager** and decides which Project's **Tasks** the **Week calendar** plans first. Projects without one come after every Project that has one. This Feature adds the field, the editor, and the shared Task sort. It changes no existing ranking: the Week calendar (F-3 in S-002) is the first user of the sort.

## User Flows

1. In Project Manager, the user selects a Project. In the Active project panel, under Workable hours, they type `1` into Priority. The sidebar list shows a `P1` badge next to that Project's name, and the list keeps its order.
2. The user clicks the clear (×) button. The badge disappears and the Project goes back to having no priority.
3. The user gives two Projects priority `2`. Both are accepted. On the Week calendar, the one with fewer remaining **Work periods** goes first.

## Acceptance Criteria

- AC-1: A Project can store a Project priority from 0 to 99 or none. New Projects have none.
- AC-2: On load, any stored value that isn't a whole number from 0 to 99 is treated as none.
- AC-3: The Active project panel has a Priority field with a clear (×) button and the hint "Lower goes first on the Week calendar. Blank = after all prioritised projects." Editing it saves the Project, and the value syncs like other Project fields.
- AC-4: The Project list shows a `P<n>` badge (including `P0`) beside each prioritised Project. Its order doesn't change.
- AC-5: A shared Task sort orders Tasks by:
  1. **Status**: In Progress → Next → Backlog → **Blocked** → **Done**.
  2. Project priority, with none and no Project last. Ties go to the Project with fewer remaining Work periods.
  3. Task priority: High → Medium → Low.
  4. Due date, earliest first, with no date last.
  5. Fewest remaining Work periods first.
  6. Task manual order, then title, then id.
- AC-6: For the AC-5 tie-break, a Project's remaining Work periods is the sum over its Tasks that aren't Blocked, **Waiting**, Done or **Archived**. Each unfinished Task counts at least 1.
- AC-7: The task panel, **What's next**, and the new sort share one High/Medium/Low order, and the task panel's and What's next's behaviour is unchanged.

## Edge Cases

- Two Projects with the same priority and the same remaining work fall through to the Task-level keys.
- A Task whose Project is Archived or missing is treated as having no Project priority.
- `0` is a real priority (the highest), not blank.
- Cleared input and invalid typed input (e.g. `100`, `-1`, `1.5`) leave the Project with no priority, or keep the last valid value while typing. The field never saves an out-of-range value.

## UI and Behavior Details

- The Priority row matches the Workable hours rows in style: a small label, a narrow number input, and a clear button shown only when a value is set.
- The badge is small, muted, and sits after the Project name in the sidebar list.

## Out of Scope

- Changing What's next, **Top pick**, the **Start-of-Day plan**, or any list's order.
- The Project Manager agent reading or proposing Project priorities.
- Re-sorting the Project list by priority.

## Decisions

- The range is 0–99, lower goes first, duplicates are allowed, and blank comes last.
- It's stored as an optional field on Project inside the Project Manager document. No database migration is needed.
- The status order in the new sort is separate from What's next's board order (Backlog → Next → In Progress), which is unchanged.

## Issues

| Order | Issue | Parallel / Sequential |
|---|---|---|
| 1 | issue-261 | Sequential |
| 2 | issue-262 | Sequential (after issue-261) |

## Sketch

1. **Project priority field and shared Task sort**: optional `priority` on Project, cleanup on load, the shared High/Medium/Low order (task panel and What's next switch to it), and the Week calendar Task sort with its Project tie-break. Unit tests. Covers AC-1, AC-2, AC-5, AC-6, AC-7. Executor: deepseek-v4.1-flash.
2. **Project priority editor and badge**: the Priority row in the Active project panel and the `P<n>` badge in the Project list. Component tests. Covers AC-3, AC-4. Needs issue 1, so sequential. Executor: deepseek-v4.1-flash.

## Open Questions

- None
