---
id: S-002
title: Merged Week calendar
scale: segment
parent: none
depends_on: []
status: ready
executor: opus-5.5
adrs: [0004]
---

# S-002 Merged Week calendar

## Goal

The **Week overview** page gains a **Week calendar** below its summary cards. Each day shows Google Calendar events and **Schedule items** as fixed anchors, **Work blocks** placed in the free time around them, and **To-dos** and **Done** **Tasks** as day-level chips. Together they show the order the week's work should be done in. The plan recomputes from current state (ADR 0004), so when work finishes early, runs late, or time passes, the remaining Work blocks shift on their own. The user can step forward week by week until the last Work block, and never back.

Along the way, **Projects** get a priority. **Schedule items** get an optional duration, which also counts in the Timer page's projected finish (closes #171). And every Google Calendar read moves to one cached source.

## Feature Order

| Order | Feature | Depends on | Parallel / Sequential |
|---|---|---|---|
| 1 | F-007 | | Parallel with order 2 |
| 2 | F-008 | | Parallel with order 1 |
| 3 | F-009 | F-007, F-008 | Sequential |
| 4 | F-010 | F-009 | Sequential |
| 5 | F-011 | F-010 | Sequential |

## Dependency Check

F-007 and F-008 run in parallel. F-009 depends on both. F-010 depends on F-009. F-011 depends on F-010. No cycles, and `workfiles.py check` passes.

## Done When

- The Week overview shows the Week calendar for the current week by default, with forward-only navigation that ends at the week holding the last Work block.
- Summary cards and Work blocks come from one placement and never disagree.
- Project priority can be set and edited in **Project Manager**, and it changes placement order.
- Schedule item durations can be set on the Pet page, block time on the Week calendar, and count in the Timer page's projected finish. #171 is closed.
- Every Google Calendar read goes through the cached source. The Week calendar and the integration card behave as below when a refresh fails.
- The `docs/architecture.md` Local storage table lists the calendar cache key. The Week overview section describes the new placement.

## PR Plan

One PR per feature.

## Orchestrator Notes

- Glossary terms in use: **Week overview**, **Week calendar**, **Work block**. There is no term for the reshuffle; it is just recomputing (ADR 0004). Don't use **Reflow** for Tasks; that word belongs to Pet. Say "remaining **Work periods**", never "remaining cycles".
- Blocks can't be dragged in this segment, by choice (ADR 0004).
- Project priority affects only the Week calendar. **What's next**, **Top pick**, and the **Start-of-Day plan** are unchanged, but the sort is a shared utility they could adopt later.
- Habits are out of scope.

## Sketch

Each feature is designed in its own file. The files are the source of truth.

1. [F-007 Project priority](../features/F-007-project-priority.md): issues #261–#262.
2. [F-008 Schedule item durations](../features/F-008-schedule-item-durations.md): issues #263–#265 (#266 is a related bug outside this segment).
3. [F-009 Week placement engine](../features/F-009-week-placement-engine.md): issues #267–#271.
4. [F-010 Week calendar agenda](../features/F-010-week-calendar-agenda.md): issues #272–#274.
5. [F-011 Day chips](../features/F-011-day-chips.md): issues #275–#276.

## Open Questions

- None
