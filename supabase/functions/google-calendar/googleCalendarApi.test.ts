import { describe, expect, it } from "vitest";
import { fetchGoogleBusyIntervals, fetchGoogleCalendarEvents } from "./googleCalendarApi.ts";

const timeMin = "2026-10-27T08:00:00.000Z";
const timeMax = "2026-10-27T18:00:00.000Z";
const calendarId = "primary";

type Event = Record<string, unknown>;

function timed(id: string, start: string, end: string, overrides: Event = {}): Event {
    return { id, summary: id, status: "confirmed", start: { dateTime: start }, end: { dateTime: end }, ...overrides };
}

const declined = timed("declined", "2026-10-27T12:00:00.000Z", "2026-10-27T12:30:00.000Z", {
    attendees: [{ self: true, responseStatus: "declined" }],
});
const accepted = timed("accepted", "2026-10-27T09:00:00.000Z", "2026-10-27T09:30:00.000Z", {
    attendees: [{ self: true, responseStatus: "accepted" }],
});
const otherDeclined = timed("other-declined", "2026-10-27T10:00:00.000Z", "2026-10-27T10:30:00.000Z", {
    attendees: [{ email: "x@example.com", responseStatus: "declined" }],
});
const noAttendees = timed("no-attendees", "2026-10-27T11:00:00.000Z", "2026-10-27T11:30:00.000Z");
const transparent = timed("transparent", "2026-10-27T13:00:00.000Z", "2026-10-27T13:30:00.000Z", {
    transparency: "transparent",
});
const cancelled = timed("cancelled", "2026-10-27T14:00:00.000Z", "2026-10-27T14:30:00.000Z", { status: "cancelled" });

function google(items: Event[]) {
    const requests: string[] = [];
    const fetcher = async (input: string | URL | Request): Promise<Response> => {
        const url = new URL(String(input));
        requests.push(url.toString());
        if (url.pathname.endsWith("/freeBusy")) {
            return Response.json({ calendars: { [calendarId]: { busy: [{ start: timeMin, end: timeMax }] } } });
        }
        return Response.json({ items });
    };
    return { fetcher, requests };
}

describe("Google Calendar event reads", () => {
    it("leaves self-declined events out of busy time but keeps other replies", async () => {
        const fake = google([declined, accepted, otherDeclined, noAttendees]);
        const intervals = await fetchGoogleBusyIntervals({ accessToken: "token", calendarIds: [calendarId], timeMin, timeMax }, fake.fetcher);
        expect(intervals).toEqual([
            { start: "2026-10-27T09:00:00.000Z", end: "2026-10-27T09:30:00.000Z" },
            { start: "2026-10-27T10:00:00.000Z", end: "2026-10-27T10:30:00.000Z" },
            { start: "2026-10-27T11:00:00.000Z", end: "2026-10-27T11:30:00.000Z" },
        ]);
        const eventsRequest = fake.requests.find((request) => request.includes("/events"));
        expect(new URL(eventsRequest!).searchParams.get("fields")).toContain("attendees(self,responseStatus)");
    });

    it("keeps the existing busy-time handling of transparent and pushed-task events", async () => {
        const pushed = timed("pushed", "2026-10-27T15:00:00.000Z", "2026-10-27T15:30:00.000Z", {
            extendedProperties: { private: { "worktime:taskId": "task-1" } },
        });
        const fake = google([transparent, accepted, pushed]);
        const intervals = await fetchGoogleBusyIntervals({ accessToken: "token", calendarIds: [calendarId], timeMin, timeMax }, fake.fetcher);
        expect(intervals).toEqual([{ start: "2026-10-27T09:00:00.000Z", end: "2026-10-27T09:30:00.000Z" }]);
    });

    it("leaves self-declined, transparent and cancelled events out of the event list", async () => {
        const fake = google([declined, accepted, otherDeclined, noAttendees, transparent, cancelled]);
        const events = await fetchGoogleCalendarEvents({ accessToken: "token", calendarIds: [calendarId], timeMin, timeMax }, fake.fetcher);
        expect(events.map((event) => event.id)).toEqual([
            "primary:accepted",
            "primary:other-declined",
            "primary:no-attendees",
        ]);
        const eventsRequest = fake.requests.find((request) => request.includes("/events"));
        const fields = new URL(eventsRequest!).searchParams.get("fields");
        expect(fields).toContain("transparency");
        expect(fields).toContain("attendees(self,responseStatus)");
        expect(fields).toContain("extendedProperties/private");
    });

    it("tags a pushed-task event with its Task id and leaves other events untagged", async () => {
        const pushed = timed("pushed", "2026-10-27T15:00:00.000Z", "2026-10-27T15:30:00.000Z", {
            extendedProperties: { private: { "worktime:taskId": "task-1" } },
        });
        const privateButUntagged = timed("private", "2026-10-27T16:00:00.000Z", "2026-10-27T16:30:00.000Z", {
            extendedProperties: { private: { "worktime:taskId": 42 } },
        });
        const fake = google([pushed, privateButUntagged, accepted]);
        const events = await fetchGoogleCalendarEvents({ accessToken: "token", calendarIds: [calendarId], timeMin, timeMax }, fake.fetcher);
        expect(events.find((event) => event.id === "primary:pushed")).toMatchObject({ task_id: "task-1" });
        expect("task_id" in events.find((event) => event.id === "primary:private")!).toBe(false);
        expect("task_id" in events.find((event) => event.id === "primary:accepted")!).toBe(false);
    });

    it("keeps all-day events, sorting and the read window unchanged", async () => {
        const allDay = { id: "all-day", summary: "Holiday", start: { date: "2026-10-27" }, end: { date: "2026-10-28" } };
        const late = timed("late", "2026-10-27T17:00:00.000Z", "2026-10-27T17:30:00.000Z");
        const early = timed("early", "2026-10-27T08:30:00.000Z", "2026-10-27T09:00:00.000Z");
        const fake = google([late, allDay, early]);
        const events = await fetchGoogleCalendarEvents({ accessToken: "token", calendarIds: [calendarId], timeMin, timeMax }, fake.fetcher);
        expect(events.map((event) => event.id)).toEqual(["primary:all-day", "primary:early", "primary:late"]);
        expect(events[0]).toMatchObject({ allDay: true, start: "2026-10-27", end: "2026-10-28" });
        const eventsRequest = new URL(fake.requests.find((request) => request.includes("/events"))!);
        expect(eventsRequest.searchParams.get("timeMin")).toBe(timeMin);
        expect(eventsRequest.searchParams.get("timeMax")).toBe(timeMax);
    });
});
