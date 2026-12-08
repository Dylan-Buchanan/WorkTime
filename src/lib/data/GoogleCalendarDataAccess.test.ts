import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { SupabaseGoogleCalendarDataAccess } from "./GoogleCalendarDataAccess";

function clientMock(options: { settings?: unknown; link?: unknown; links?: unknown[]; linksError?: unknown; invokeData?: unknown; invokeError?: unknown } = {}) {
    const settingsSingle = vi.fn().mockResolvedValue({ data: Array.isArray(options.settings) ? options.settings : options.settings ? [options.settings] : [], error: null });
    const linkSingle = vi.fn().mockResolvedValue({ data: options.link ?? null, error: null });
    const linkList = vi.fn().mockResolvedValue({ data: options.links ?? [], error: options.linksError ?? null });
    const settingsEq = vi.fn(() => ({ order: () => ({ order: settingsSingle }) }));
    const taskEq = vi.fn(() => ({ maybeSingle: linkSingle }));
    const ownerEq = vi.fn((_column: string, _value: string) => ({
        eq: taskEq,
        maybeSingle: settingsSingle,
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => linkList().then(resolve, reject),
    }));
    const select = vi.fn((columns: string) => ({ eq: columns.includes("scope_level") ? settingsEq : ownerEq }));
    const from = vi.fn(() => ({ select }));
    const rpc = vi.fn().mockResolvedValue({ error: null } as { error: unknown });
    const invoke = vi.fn().mockResolvedValue({ data: options.invokeData ?? {}, error: options.invokeError ?? null });
    return { client: { from, rpc, functions: { invoke } } as unknown as SupabaseClient, select, settingsEq, ownerEq, taskEq, rpc, invoke };
}

const linkRow = {
    connection_id: "connection-1",
    task_id: "task-1", calendar_id: "calendar-1", event_id: "event-1",
    scheduled_start: "2026-08-29T14:00:00.000Z", scheduled_end: "2026-08-29T15:15:00.000Z",
    estimate_pomos: 3, work_minutes: 25, updated_at: "2026-08-29T13:00:00.000Z",
};

describe("SupabaseGoogleCalendarDataAccess", () => {
    it("loads only public connection fields for the bound owner", async () => {
        const mocks = clientMock({ settings: {
            id: "connection-1", google_account_id: "sub-1", google_account_email: "a@example.com", primary_calendar_id: "primary",
            identity_source: "userinfo", is_scheduling_target: true,
            scope_level: "readonly", selected_calendar_ids: ["primary"], worktime_calendar_id: null,
            connected_at: "2026-08-29T12:00:00.000Z", updated_at: "2026-08-29T12:00:00.000Z",
        } });
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");
        await expect(access.loadConnections()).resolves.toEqual([
            expect.objectContaining({ connectionId: "connection-1", scopeLevel: "readonly", selectedCalendarIds: ["primary"], isSchedulingTarget: true }),
        ]);
        expect(mocks.select).toHaveBeenCalledWith("id, google_account_id, google_account_email, primary_calendar_id, scope_level, selected_calendar_ids, worktime_calendar_id, is_scheduling_target, identity_source, connected_at, updated_at");
        expect(mocks.select.mock.calls[0][0]).not.toContain("refresh_token");
        expect(mocks.settingsEq).toHaveBeenCalledWith("owner_id", "owner-1");
    });

    it.each([
        [{ id: "connection-1", is_scheduling_target: true, scope_level: "readonly" }],
        [{
            id: "connection-1", google_account_id: null, google_account_email: null, primary_calendar_id: null,
            identity_source: "legacy", is_scheduling_target: true, scope_level: "readonly",
            selected_calendar_ids: ["primary", 42], worktime_calendar_id: null,
            connected_at: "2026-08-29T12:00:00.000Z", updated_at: "2026-08-29T12:00:00.000Z",
        }],
    ])("rejects malformed connection row %# instead of guessing its shape", async (settings) => {
        const mocks = clientMock({ settings });
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");
        await expect(access.loadConnections()).rejects.toMatchObject({ code: "GOOGLE_INVALID_RESPONSE" });
    });

    it("addresses each preference write and scheduling switch to an explicit connection", async () => {
        const mocks = clientMock();
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");
        await access.updateSelectedCalendars("oldest", [" primary ", "primary"]);
        expect(mocks.rpc).toHaveBeenCalledWith("update_google_calendar_preferences", { p_connection_id: "oldest", p_selected_calendar_ids: ["primary"] });
        await access.updateSelectedCalendars("target", ["team"]);
        expect(mocks.rpc).toHaveBeenCalledWith("update_google_calendar_preferences", { p_connection_id: "target", p_selected_calendar_ids: ["team"] });
        await access.setSchedulingConnection("oldest");
        expect(mocks.rpc).toHaveBeenCalledWith("set_google_calendar_scheduling_connection", { p_connection_id: "oldest" });
        await expect(access.updateSelectedCalendars("  ", ["team"])).rejects.toMatchObject({ code: "GOOGLE_CONNECTION_NOT_FOUND" });
    });

    it("preserves unknown-connection and selection errors raised by preference RPCs", async () => {
        const mocks = clientMock();
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");
        mocks.rpc.mockResolvedValueOnce({ error: { message: "GOOGLE_CONNECTION_NOT_FOUND" } });
        await expect(access.updateSelectedCalendars("missing", ["team"])).rejects.toMatchObject({ code: "GOOGLE_CONNECTION_NOT_FOUND" });
        mocks.rpc.mockResolvedValueOnce({ error: { message: "GOOGLE_CALENDAR_SELECTION_INVALID" } });
        await expect(access.updateSelectedCalendars("target", ["team"])).rejects.toMatchObject({ code: "GOOGLE_CALENDAR_SELECTION_INVALID" });
        mocks.rpc.mockResolvedValueOnce({ error: { message: "GOOGLE_CONNECTION_NOT_FOUND" } });
        await expect(access.setSchedulingConnection("missing")).rejects.toMatchObject({ code: "GOOGLE_CONNECTION_NOT_FOUND" });
        mocks.rpc.mockResolvedValueOnce({ error: { message: "connection reset" } });
        await expect(access.setSchedulingConnection("target")).rejects.toMatchObject({ code: "UNKNOWN_ERROR" });
    });

    it("keeps per-account calendar sources so a failed account is attributable", async () => {
        const mocks = clientMock({ invokeData: {
            calendars: [{
                id: "primary", summary: "Personal", primary: true, selected: true, access_role: "owner",
                connection_id: "connection-1", account_email: "a@example.com",
            }],
            sources: [
                { connection_id: "connection-1", account_email: "a@example.com", calendar_count: 1, busy_minutes: 0, error_code: null },
                { connection_id: "connection-2", account_email: "b@example.com", calendar_count: 0, busy_minutes: 0, error_code: "GOOGLE_TOKEN_INVALID" },
            ],
        } });
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");
        await expect(access.listCalendars()).resolves.toMatchObject({
            calendars: [{ id: "primary", connectionId: "connection-1", accountEmail: "a@example.com" }],
            sources: [
                { connectionId: "connection-1", calendarCount: 1, errorCode: null },
                { connectionId: "connection-2", accountEmail: "b@example.com", errorCode: "GOOGLE_TOKEN_INVALID" },
            ],
        });
    });

    it("passes targeted upgrades/disconnects and preserves busy source attribution", async () => {
        const mocks = clientMock({ invokeData: { authorization_url: "https://accounts.google.com/o/oauth2/v2/auth?state=safe" } });
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");
        await access.beginAuthorization({ scopeLevel: "schedule", connectionId: "connection-1", returnTo: "https://worktime.test/" });
        expect(mocks.invoke).toHaveBeenCalledWith("google-calendar-auth", { method: "POST", body: expect.objectContaining({ connection_id: "connection-1" }) });
        await access.disconnect("connection-1");
        expect(mocks.invoke).toHaveBeenCalledWith("google-calendar", { method: "POST", body: { action: "disconnect", connection_id: "connection-1" } });
        const bounds = { start: "2026-10-27T14:00:00.000Z", end: "2026-10-27T14:30:00.000Z" };
        mocks.invoke.mockResolvedValue({ error: null, data: { intervals: [bounds], refreshed_at: bounds.start,
            blocks: [{ ...bounds, connection_id: "connection-1", account_email: null, calendar_id: "primary" }],
            sources: [{ connection_id: "connection-1", account_email: null, calendar_count: 1, busy_minutes: 30, error_code: null }],
        } });
        await expect(access.fetchBusyIntervals({ timeMin: bounds.start, timeMax: bounds.end })).resolves.toMatchObject({
            blocks: [{ ...bounds, connectionId: "connection-1", accountEmail: null, calendarId: "primary" }],
            sources: [{ connectionId: "connection-1", busyMinutes: 30, calendarCount: 1, errorCode: null }],
        });
    });

    it.each(["GOOGLE_CONNECTION_NOT_FOUND", "GOOGLE_ACCOUNT_LIMIT_REACHED", "GOOGLE_ACCOUNT_MISMATCH", "GOOGLE_SCHEDULING_ACCOUNT_REQUIRED"])("preserves the %s server error", async (code) => {
        const mocks = clientMock({ invokeError: { context: { json: async () => ({ code, error: "Calendar request failed" }) } } });
        await expect(new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1").disconnect()).rejects.toMatchObject({ code });
    });

    it("starts same-window authorization with pending metadata and rejects untrusted URLs", async () => {
        const mocks = clientMock({ invokeData: { authorization_url: "https://accounts.google.com/o/oauth2/v2/auth?state=safe" } });
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");
        await expect(access.beginAuthorization({ scopeLevel: "schedule", returnTo: "https://worktime.test/projects", pendingTaskId: "task-1", pendingScheduledStart: "2026-08-29T14:00:00Z" }))
            .resolves.toContain("accounts.google.com");
        expect(mocks.invoke).toHaveBeenCalledWith("google-calendar-auth", { method: "POST", body: expect.objectContaining({ pending_task_id: "task-1" }) });

        const unsafe = new SupabaseGoogleCalendarDataAccess(clientMock({ invokeData: { authorization_url: "https://evil.test/steal" } }).client, "owner-1");
        await expect(unsafe.beginAuthorization({ scopeLevel: "readonly", returnTo: "https://worktime.test/integrations" })).rejects.toMatchObject({ code: "GOOGLE_INVALID_RESPONSE" });
    });

    it("attributes a public linkage to its owning account and sends a title only in an explicit push body", async () => {
        const mocks = clientMock({ link: linkRow, invokeData: { link: linkRow }, settings: {
            id: "connection-1", google_account_id: "sub-1", google_account_email: "a@example.com", primary_calendar_id: "primary",
            identity_source: "userinfo", is_scheduling_target: true, scope_level: "schedule",
            selected_calendar_ids: ["primary"], worktime_calendar_id: null,
            connected_at: "2026-08-29T12:00:00.000Z", updated_at: "2026-08-29T12:00:00.000Z",
        } });
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");
        await expect(access.loadTaskLink("task-1")).resolves.toMatchObject({ taskId: "task-1", connectionId: "connection-1", accountEmail: "a@example.com", estimatePomos: 3 });
        await expect(access.pushTask({ taskId: "task-1", title: " Focus ", scheduledStart: "2026-08-29T14:00:00Z", estimatePomos: 3, workMinutes: 25 })).resolves.toMatchObject({ eventId: "event-1" });
        expect(mocks.invoke).toHaveBeenCalledWith("google-calendar", { method: "POST", body: expect.objectContaining({ action: "push_task", title: "Focus" }) });
        expect(mocks.select.mock.calls.some(([columns]) => String(columns).includes("title"))).toBe(false);
    });

    it("preserves interval-only conflict details and rate-limit metadata", async () => {
        const error = { context: { json: vi.fn().mockResolvedValue({
            error: "Busy", code: "CALENDAR_CONFLICT", retry_after_seconds: 2.1,
            conflicts: [{ start: "2026-08-29T14:00:00Z", end: "2026-08-29T14:30:00Z" }],
        }) } };
        const access = new SupabaseGoogleCalendarDataAccess(clientMock({ invokeError: error }).client, "owner-1");
        await expect(access.pushTask({ taskId: "task-1", title: "Focus", scheduledStart: "2026-08-29T14:00:00Z", estimatePomos: 1, workMinutes: 25 }))
            .rejects.toMatchObject({ code: "CALENDAR_CONFLICT", retryAfterSeconds: 3, conflicts: [{ start: "2026-08-29T14:00:00.000Z", end: "2026-08-29T14:30:00.000Z" }] });
    });

    it("loads named calendar events and preserves per-account source errors", async () => {
        const mocks = clientMock({ invokeData: {
            events: [{
                id: "primary:event-1", title: "Team planning", start: "2026-08-31T13:00:00Z",
                end: "2026-08-31T14:00:00Z", allDay: false,
            }],
            sources: [{
                connection_id: "connection-1", account_email: "a@example.com", calendar_count: 1,
                busy_minutes: 0, error_code: "GOOGLE_TOKEN_INVALID",
            }],
        } });
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");

        await expect(access.fetchEvents({ timeMin: "2026-08-31T04:00:00Z", timeMax: "2026-09-07T04:00:00Z" }))
            .resolves.toEqual({
                events: [expect.objectContaining({ title: "Team planning", allDay: false })],
                sources: [expect.objectContaining({ connectionId: "connection-1", errorCode: "GOOGLE_TOKEN_INVALID" })],
            });
        expect(mocks.invoke).toHaveBeenCalledWith("google-calendar", { method: "POST", body: expect.objectContaining({ action: "list_events" }) });
    });
    it.each([null, 42, "invalid"])("rejects malformed source %s with the domain error", async (source) => {
        const mocks = clientMock({ invokeData: { intervals: [], refreshed_at: "2026-10-27T12:00:00Z", sources: [source] } });
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");
        await expect(access.fetchBusyIntervals({ timeMin: "2026-10-27T08:00Z", timeMax: "2026-10-27T18:00Z" }))
            .rejects.toMatchObject({ code: "GOOGLE_INVALID_RESPONSE" });
    });

    it("parses a pushed-task event's Task id and leaves other events untagged", async () => {
        const mocks = clientMock({ invokeData: {
            events: [
                { id: "primary:event-1", title: "Focus", start: "2026-08-31T13:00:00Z", end: "2026-08-31T13:30:00Z", allDay: false, task_id: "task-1" },
                { id: "primary:event-2", title: "Team planning", start: "2026-08-31T14:00:00Z", end: "2026-08-31T15:00:00Z", allDay: false },
                { id: "primary:event-3", title: "Blank tag", start: "2026-08-31T15:00:00Z", end: "2026-08-31T16:00:00Z", allDay: false, task_id: "" },
            ],
            sources: [],
        } });
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");

        const result = await access.fetchEvents({ timeMin: "2026-08-31T04:00:00Z", timeMax: "2026-09-07T04:00:00Z" });
        expect(result.events[0].taskId).toBe("task-1");
        expect(result.events[1].taskId).toBeUndefined();
        expect(result.events[2].taskId).toBeUndefined();
    });

    it("loads every Google task link for the owner and skips a malformed row", async () => {
        const mocks = clientMock({ links: [
            linkRow,
            { ...linkRow, task_id: 42 },
            { ...linkRow, task_id: "task-2", event_id: "event-2" },
        ] });
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");

        await expect(access.loadTaskLinks()).resolves.toEqual([
            expect.objectContaining({ taskId: "task-1", eventId: "event-1" }),
            expect.objectContaining({ taskId: "task-2", eventId: "event-2" }),
        ]);
        expect(mocks.select).toHaveBeenCalledWith("connection_id, task_id, calendar_id, event_id, scheduled_start, scheduled_end, estimate_pomos, work_minutes, updated_at");
        expect(mocks.ownerEq).toHaveBeenCalledWith("owner_id", "owner-1");
    });

    it("propagates a task-link response error", async () => {
        const mocks = clientMock({ linksError: { message: "boom" } });
        const access = new SupabaseGoogleCalendarDataAccess(mocks.client, "owner-1");

        await expect(access.loadTaskLinks()).rejects.toMatchObject({ code: "UNKNOWN_ERROR" });
    });

});
