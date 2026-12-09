import { describe, expect, it } from "vitest";
import type { GoogleCalendarEvent } from "./data/GoogleCalendarDataAccess";
import type { PlannedBlock, WeekPlan } from "./engine/weekPlan";
import { computeDayTotals } from "../components/weekOverview/weekPlanView";
import { buildWeekAgenda } from "./weekAgenda";
import type { AgendaDay, AgendaEntry, BuildWeekAgendaInput } from "./weekAgenda";

const MON = "2026-12-07";
const TUE = "2026-12-08";

function at(day: number, hours: number, minutes = 0): Date {
    return new Date(2026, 11, day, hours, minutes);
}

function block(
    taskId: string,
    kind: "work" | "break",
    start: Date,
    end: Date,
    overrides: Partial<PlannedBlock> = {},
): PlannedBlock {
    return { taskId, kind, start, end, workPeriodIndex: 0, ...overrides };
}

function planWith(blocksByDay: Record<string, PlannedBlock[]>): WeekPlan {
    return { blocksByDay, horizonWeekStartKey: MON, cutOff: [], unplaced: [], lateTaskIds: [] };
}

function event(id: string, title: string, start: Date, end: Date, overrides: Partial<GoogleCalendarEvent> = {}): GoogleCalendarEvent {
    return { id, title, start: start.toISOString(), end: end.toISOString(), allDay: false, ...overrides };
}

/** Busy time for the timed events, as the calendar would report it. */
function busyOf(events: readonly GoogleCalendarEvent[]): { start: string; end: string }[] {
    return events.filter((item) => !item.allDay).map((item) => ({ start: item.start, end: item.end }));
}

function build(overrides: Partial<BuildWeekAgendaInput> = {}): AgendaDay[] {
    return buildWeekAgenda({
        weekStartKey: MON,
        now: at(7, 8),
        plan: planWith({}),
        events: [],
        busyIntervals: busyOf(overrides.events ?? []),
        scheduleItemBlocks: [],
        scheduleItemMarkers: [],
        workMinutes: 25,
        startOfDay: "09:00",
        endOfDay: "17:00",
        ...overrides,
    });
}

function day(days: readonly AgendaDay[], key: string): AgendaDay {
    const found = days.find((candidate) => candidate.dateKey === key);
    if (!found) throw new Error(`No agenda day for ${key}`);
    return found;
}

function entriesOf(agendaDay: AgendaDay): AgendaEntry[] {
    return agendaDay.items.flatMap((item) => (item.kind === "overlap" ? item.entries : [item]));
}

function entriesOn(days: readonly AgendaDay[], key: string, kind: AgendaEntry["kind"]): AgendaEntry[] {
    return entriesOf(day(days, key)).filter((entry) => entry.kind === kind);
}

describe("buildWeekAgenda", () => {
    it("merges three back-to-back Work periods of one Task into one entry with no breaks", () => {
        const days = build({
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 25)),
                    block("a", "break", at(7, 9, 25), at(7, 9, 30)),
                    block("a", "work", at(7, 9, 30), at(7, 9, 55), { workPeriodIndex: 1 }),
                    block("a", "break", at(7, 9, 55), at(7, 10)),
                    block("a", "work", at(7, 10), at(7, 10, 25), { workPeriodIndex: 2 }),
                ],
            }),
        });

        const work = entriesOn(days, MON, "work");
        expect(work).toHaveLength(1);
        expect(work[0]).toMatchObject({
            taskId: "a",
            id: `work:a:${at(7, 9).getTime()}`,
            start: at(7, 9),
            end: at(7, 10, 25),
            workPeriods: 3,
            late: false,
            pinned: false,
            running: false,
        });
        expect(entriesOn(days, MON, "break")).toHaveLength(0);
    });

    it("splits one Task into two entries when a meeting interrupts it", () => {
        const days = build({
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 25)),
                    block("a", "work", at(7, 10), at(7, 10, 25), { workPeriodIndex: 1 }),
                ],
            }),
            events: [event("meeting", "Meeting", at(7, 9, 25), at(7, 10))],
        });

        const work = entriesOn(days, MON, "work");
        expect(work.map((entry) => (entry.kind === "work" ? [entry.start, entry.end] : null))).toEqual([
            [at(7, 9), at(7, 9, 25)],
            [at(7, 10), at(7, 10, 25)],
        ]);
    });

    it("keeps split pieces of one Work period as fractions of a Work period", () => {
        const days = build({
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 20)),
                    block("a", "work", at(7, 9, 40), at(7, 9, 45), { workPeriodIndex: 0 }),
                ],
            }),
            events: [event("meeting", "Meeting", at(7, 9, 20), at(7, 9, 40))],
        });

        const work = entriesOn(days, MON, "work");
        expect(work.map((entry) => entry.kind === "work" ? entry.workPeriods : null)).toEqual([0.8, 0.2]);
    });

    it("keeps a break before a different Task as a break entry", () => {
        const days = build({
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 25)),
                    block("a", "break", at(7, 9, 25), at(7, 9, 30)),
                    block("b", "work", at(7, 9, 30), at(7, 9, 55)),
                ],
            }),
        });

        expect(entriesOn(days, MON, "break")).toEqual([
            expect.objectContaining({ start: at(7, 9, 25), end: at(7, 9, 30) }),
        ]);
        expect(entriesOn(days, MON, "work")).toHaveLength(2);
    });

    it("shows free gaps of 30 minutes or more and hides shorter ones", () => {
        const long = build({
            events: [
                event("m1", "First", at(8, 9), at(8, 9, 15)),
                event("m2", "Second", at(8, 10), at(8, 10, 15)),
            ],
        });
        expect(entriesOn(long, TUE, "free")).toContainEqual(
            expect.objectContaining({ start: at(8, 9, 15), end: at(8, 10), minutes: 45 }),
        );

        const exact = build({
            events: [
                event("m1", "First", at(8, 9), at(8, 9, 15)),
                event("m2", "Second", at(8, 9, 45), at(8, 10)),
            ],
        });
        expect(entriesOn(exact, TUE, "free")).toContainEqual(
            expect.objectContaining({ start: at(8, 9, 15), end: at(8, 9, 45), minutes: 30 }),
        );

        const short = build({
            events: [
                event("m1", "First", at(8, 9), at(8, 9, 15)),
                event("m2", "Second", at(8, 9, 40), at(8, 9, 55)),
            ],
        });
        expect(entriesOn(short, TUE, "free").some((entry) => entry.kind === "free" && entry.minutes === 25)).toBe(false);
        expect(entriesOn(short, TUE, "free").some((entry) => entry.start.getTime() === at(8, 9, 15).getTime())).toBe(false);
    });

    it("shows free time before the first entry and after the last", () => {
        const days = build({
            events: [event("meeting", "Meeting", at(8, 10), at(8, 11))],
        });

        const free = entriesOn(days, TUE, "free");
        expect(free).toContainEqual(
            expect.objectContaining({ start: at(8, 9), end: at(8, 10), minutes: 60 }),
        );
        expect(free).toContainEqual(
            expect.objectContaining({ start: at(8, 11), end: at(8, 17), minutes: 360 }),
        );
    });

    it("puts two overlapping meetings side by side and three stacked", () => {
        const two = build({
            events: [
                event("a", "A", at(8, 9), at(8, 10)),
                event("b", "B", at(8, 9, 30), at(8, 10, 30)),
            ],
        });
        const twoGroup = day(two, TUE).items.find((item) => item.kind === "overlap");
        expect(twoGroup).toMatchObject({ kind: "overlap", layout: "side-by-side" });
        if (twoGroup?.kind === "overlap") expect(twoGroup.entries).toHaveLength(2);

        const three = build({
            events: [
                event("a", "A", at(8, 9), at(8, 10)),
                event("b", "B", at(8, 9, 30), at(8, 10, 30)),
                event("c", "C", at(8, 10), at(8, 11)),
            ],
        });
        const threeGroup = day(three, TUE).items.find((item) => item.kind === "overlap");
        expect(threeGroup).toMatchObject({ kind: "overlap", layout: "stacked" });
        if (threeGroup?.kind === "overlap") expect(threeGroup.entries).toHaveLength(3);
    });

    it("groups a tick with a meeting at the same start minute", () => {
        const days = build({
            events: [event("meeting", "Meeting", at(8, 11, 30), at(8, 12, 30))],
            scheduleItemMarkers: [
                { itemId: "potty", label: "Potty", activityType: "potty", start: at(8, 12) },
            ],
        });

        const group = day(days, TUE).items.find((item) => item.kind === "overlap");
        expect(group).toMatchObject({ kind: "overlap", layout: "side-by-side" });
        if (group?.kind === "overlap") {
            expect(group.entries.map((entry) => entry.kind).sort()).toEqual(["event", "tick"]);
        }
    });

    it("passes late, pinned and running through a merge", () => {
        const days = build({
            now: at(7, 9, 5),
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 25), { late: true }),
                    block("a", "break", at(7, 9, 25), at(7, 9, 30)),
                    block("a", "work", at(7, 9, 30), at(7, 9, 55), { workPeriodIndex: 1, pinned: true }),
                ],
            }),
            activeWork: { taskId: "a", start: at(7, 9, 10), end: at(7, 9, 20) },
        });

        expect(entriesOn(days, MON, "work")).toEqual([
            expect.objectContaining({ late: true, pinned: true, running: true }),
        ]);
    });

    it("sets nowIndex and past for today, and past for earlier but not later days", () => {
        const today = build({
            now: at(7, 10),
            events: [
                event("past", "Past", at(7, 9), at(7, 9, 30)),
                event("just-past", "Just past", at(7, 9, 30), at(7, 10)),
                event("next", "Next", at(7, 10, 15), at(7, 11)),
            ],
        });
        const todayItems = day(today, MON).items;
        expect(day(today, MON).nowIndex).toBe(2);
        expect(todayItems[0]).toMatchObject({ past: true });
        expect(todayItems[1]).toMatchObject({ past: true });
        expect(todayItems[2]).toMatchObject({ past: false });
        expect(todayItems[3]).toMatchObject({ kind: "free", past: false });

        const earlier = build({
            now: at(8, 10),
            events: [event("past", "Past", at(7, 9), at(7, 10))],
        });
        expect(day(earlier, MON).nowIndex).toBeNull();
        expect(entriesOf(day(earlier, MON)).every((entry) => entry.past)).toBe(true);

        const later = build({
            now: at(7, 10),
            events: [event("next", "Next", at(8, 9), at(8, 10))],
        });
        expect(day(later, TUE).nowIndex).toBeNull();
        expect(entriesOf(day(later, TUE)).every((entry) => entry.past === false)).toBe(true);
    });

    it("keeps all-day events out of items and drops an event pushed for a Task its pinned Work block shows", () => {
        const allDay: GoogleCalendarEvent = {
            id: "holiday",
            title: "Holiday",
            start: "2026-12-08",
            end: "2026-12-09",
            allDay: true,
        };
        const pushed = event("focus", "Focus", at(8, 9), at(8, 9, 25), { taskId: "a" });
        const plain = event("standup", "Standup", at(8, 10), at(8, 11));
        const days = build({
            events: [allDay, pushed, plain],
            plan: planWith({ [TUE]: [block("a", "work", at(8, 9), at(8, 9, 25), { pinned: true })] }),
        });

        expect(day(days, TUE).allDayEvents).toEqual([allDay]);
        expect(days.flatMap((agendaDay) => agendaDay.allDayEvents)).toEqual([allDay]);
        expect(entriesOn(days, TUE, "event").map((entry) => entry.id)).toEqual([`event:standup:${TUE}`]);
    });

    it("is stable for the same input", () => {
        const input: BuildWeekAgendaInput = {
            weekStartKey: MON,
            now: at(7, 10),
            plan: planWith({
                [MON]: [
                    block("a", "work", at(7, 9), at(7, 9, 25)),
                    block("a", "break", at(7, 9, 25), at(7, 9, 30)),
                    block("a", "work", at(7, 9, 30), at(7, 9, 55), { workPeriodIndex: 1 }),
                ],
            }),
            events: [
                event("meeting", "Meeting", at(7, 10, 30), at(7, 11)),
                event("meeting-2", "Meeting 2", at(7, 10, 45), at(7, 11, 15)),
            ],
            busyIntervals: [
                { start: at(7, 10, 30), end: at(7, 11) },
                { start: at(7, 10, 45), end: at(7, 11, 15) },
            ],
            scheduleItemBlocks: [
                { itemId: "feed", activityType: "feeding", label: "Feed", start: at(7, 12), end: at(7, 12, 10) },
            ],
            scheduleItemMarkers: [
                { itemId: "potty", label: "Potty", activityType: "potty", start: at(7, 13) },
            ],
            activeWork: { taskId: "a", start: at(7, 9, 10), end: at(7, 9, 20) },
            workMinutes: 25,
            startOfDay: "09:00",
            endOfDay: "17:00",
        };

        expect(buildWeekAgenda(input)).toEqual(buildWeekAgenda(input));
    });

    describe("timed entries across midnight and Busy time", () => {
        it("shows an overnight meeting on each day it touches, with a per-day id", () => {
            const overnight = event("late", "Late call", at(7, 22), at(8, 10));
            const days = build({ events: [overnight] });

            expect(entriesOn(days, MON, "event")).toEqual([
                expect.objectContaining({ id: `event:late:${MON}`, start: at(7, 22), end: at(8, 0) }),
            ]);
            expect(entriesOn(days, TUE, "event")).toEqual([
                expect.objectContaining({ id: `event:late:${TUE}`, start: at(8, 0), end: at(8, 10) }),
            ]);
        });

        it("shows no Free row inside the overnight meeting the next morning", () => {
            const days = build({ events: [event("late", "Late call", at(7, 22), at(8, 10))] });

            const free = entriesOn(days, TUE, "free");
            expect(free.some((entry) => entry.start.getTime() < at(8, 10).getTime())).toBe(false);
            expect(free).toEqual([expect.objectContaining({ start: at(8, 10), end: at(8, 17), minutes: 420 })]);
        });

        it("takes Free rows from Busy time even when the event list leaves an event out", () => {
            const days = build({
                events: [],
                busyIntervals: [{ start: at(8, 13).toISOString(), end: at(8, 14).toISOString() }],
            });

            expect(entriesOn(days, TUE, "free")).toEqual([
                expect.objectContaining({ start: at(8, 9), end: at(8, 13) }),
                expect.objectContaining({ start: at(8, 14), end: at(8, 17) }),
            ]);
        });

        it("splits a Schedule item block at local midnight", () => {
            const days = build({
                scheduleItemBlocks: [
                    { itemId: "night", activityType: "potty", label: "Night out", start: at(7, 23, 50), end: at(8, 0, 20) },
                ],
            });

            expect(entriesOn(days, MON, "schedule")).toEqual([
                expect.objectContaining({ start: at(7, 23, 50), end: at(8, 0) }),
            ]);
            expect(entriesOn(days, TUE, "schedule")).toEqual([
                expect.objectContaining({ start: at(8, 0), end: at(8, 0, 20) }),
            ]);
            const ids = [...entriesOn(days, MON, "schedule"), ...entriesOn(days, TUE, "schedule")].map((entry) => entry.id);
            expect(new Set(ids).size).toBe(2);
        });

        it("clips an overnight meeting at real midnight on the fall-back day in America/New_York", () => {
            const previousTZ = process.env.TZ;
            process.env.TZ = "America/New_York";
            try {
                // 2026-11-01 is a Sunday with 25 hours.
                const sat = new Date(2026, 9, 31, 22);
                const sunEnd = new Date(2026, 10, 1, 10);
                const days = buildWeekAgenda({
                    weekStartKey: "2026-10-26",
                    now: new Date(2026, 9, 26, 8),
                    plan: planWith({}),
                    events: [event("late", "Late call", sat, sunEnd)],
                    busyIntervals: [{ start: sat, end: sunEnd }],
                    scheduleItemBlocks: [],
                    scheduleItemMarkers: [],
                    workMinutes: 25,
                    startOfDay: "09:00",
                    endOfDay: "17:00",
                });

                expect(entriesOn(days, "2026-10-31", "event")).toEqual([
                    expect.objectContaining({ start: sat, end: new Date(2026, 10, 1, 0) }),
                ]);
                expect(entriesOn(days, "2026-11-01", "event")).toEqual([
                    expect.objectContaining({ id: "event:late:2026-11-01", start: new Date(2026, 10, 1, 0), end: sunEnd }),
                ]);
                expect(entriesOn(days, "2026-11-01", "free")).toEqual([
                    expect.objectContaining({ start: sunEnd, end: new Date(2026, 10, 1, 17), minutes: 420 }),
                ]);
            } finally {
                if (previousTZ === undefined) delete process.env.TZ;
                else process.env.TZ = previousTZ;
            }
        });

        it("counts Free minutes that equal the day totals for the same inputs", () => {
            const now = at(7, 8);
            const basePlan = planWith({
                [TUE]: [
                    block("a", "work", at(8, 11), at(8, 11, 25)),
                    // A reserved break before a different item still takes time.
                    block("a", "break", at(8, 11, 25), at(8, 11, 30)),
                ],
            });
            const busyIntervals = [
                { start: at(7, 22).toISOString(), end: at(8, 10).toISOString() },
                // Busy time with no matching event in the list.
                { start: at(8, 13).toISOString(), end: at(8, 14).toISOString() },
                { start: at(9, 12).toISOString(), end: at(9, 13).toISOString() },
            ];
            const scheduleItemBlocks = [
                { itemId: "walk", activityType: "playtime" as const, label: "Walk", start: at(8, 15), end: at(8, 15, 30) },
            ];
            const activeWork = { taskId: "x", start: at(7, 9), end: at(7, 9, 25) };
            // A pin held as Busy time under D2, with no Busy interval of its own.
            const heldPlan: WeekPlan = { ...basePlan, heldBusy: [{ start: at(9, 15), end: at(9, 16) }] };
            for (const [endOfDay, plan] of [["17:00", basePlan], ["00:00", basePlan], ["17:00", heldPlan]] as const) {
                const days = buildWeekAgenda({
                    weekStartKey: MON,
                    now,
                    plan,
                    events: [event("late", "Late call", at(7, 22), at(8, 10))],
                    busyIntervals,
                    scheduleItemBlocks,
                    scheduleItemMarkers: [],
                    activeWork,
                    workMinutes: 25,
                    startOfDay: "09:00",
                    endOfDay,
                });
                const totals = computeDayTotals({
                    plan,
                    weekStartKey: MON,
                    now,
                    startOfDay: "09:00",
                    endOfDay,
                    workMinutes: 25,
                    anchors: [...busyIntervals, ...scheduleItemBlocks, activeWork],
                });

                for (const agendaDay of days) {
                    const freeMinutes = entriesOf(agendaDay)
                        .reduce((total, entry) => total + (entry.kind === "free" ? entry.minutes : 0), 0);
                    expect({ day: agendaDay.dateKey, endOfDay, freeMinutes })
                        .toEqual({ day: agendaDay.dateKey, endOfDay, freeMinutes: totals[agendaDay.dateKey].freeMinutes });
                }
            }
        });
    });

    describe("pins held as Busy time", () => {
        it("shows no Free row inside a pin held Busy before its Prerequisite finishes", () => {
            // Google Busy reads leave out pushed events, so the pin's time is only in heldBusy.
            const pushed = event("focus", "Focus", at(8, 9), at(8, 10), { taskId: "b" });
            const plan: WeekPlan = { ...planWith({}), heldBusy: [{ start: at(8, 9), end: at(8, 10) }] };
            const days = build({ events: [pushed], busyIntervals: [], plan });

            expect(entriesOn(days, TUE, "event")).toEqual([
                expect.objectContaining({ id: `event:focus:${TUE}`, start: at(8, 9), end: at(8, 10) }),
            ]);
            expect(entriesOn(days, TUE, "free")).toEqual([
                expect.objectContaining({ start: at(8, 10), end: at(8, 17), minutes: 420 }),
            ]);
            const totals = computeDayTotals({
                plan,
                weekStartKey: MON,
                now: at(7, 8),
                startOfDay: "09:00",
                endOfDay: "17:00",
                workMinutes: 25,
                anchors: [],
            });
            expect(totals[TUE].freeMinutes).toBe(420);
        });
    });

    describe("multi-day all-day events", () => {
        it("shows a chip on every viewed date from the start up to the exclusive end", () => {
            const trip: GoogleCalendarEvent = { id: "trip", title: "Trip", start: "2026-12-08", end: "2026-12-11", allDay: true };
            const days = build({ events: [trip] });

            expect(days.filter((agendaDay) => agendaDay.allDayEvents.includes(trip)).map((agendaDay) => agendaDay.dateKey))
                .toEqual(["2026-12-08", "2026-12-09", "2026-12-10"]);
        });

        it("shows a chip for an all-day event that started before the viewed week", () => {
            const leave: GoogleCalendarEvent = { id: "leave", title: "Leave", start: "2026-12-03", end: "2026-12-09", allDay: true };
            const days = build({ events: [leave] });

            expect(days.filter((agendaDay) => agendaDay.allDayEvents.includes(leave)).map((agendaDay) => agendaDay.dateKey))
                .toEqual([MON, TUE]);
        });
    });

    describe("events pushed for a Task", () => {
        it("shows a pushed event as a neutral event when no pinned Work block of its Task overlaps it", () => {
            const pushed = event("focus", "Focus", at(8, 9), at(8, 9, 25), { taskId: "a" });
            const days = build({ events: [pushed] });

            expect(entriesOn(days, TUE, "event")).toEqual([
                expect.objectContaining({ id: `event:focus:${TUE}`, title: "Focus", start: at(8, 9), end: at(8, 9, 25) }),
            ]);
        });

        it("still shows a pushed event when only another Task's pinned Work block overlaps it", () => {
            const pushed = event("focus", "Focus", at(8, 9), at(8, 9, 25), { taskId: "a" });
            const days = build({
                events: [pushed],
                plan: planWith({ [TUE]: [block("b", "work", at(8, 9), at(8, 9, 25), { pinned: true })] }),
            });

            expect(entriesOn(days, TUE, "event")).toHaveLength(1);
        });
    });
});
