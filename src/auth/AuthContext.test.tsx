import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { AuthProvider, useAuth } from "./AuthContext";
import { readCalendarCache, writeBusyRange } from "../lib/calendar/calendarCache";

vi.mock("../lib/supabase", () => ({ supabase: {} }));

const OWNER = "sign-out-owner";

function session(userId: string): Session {
    return { access_token: "token", refresh_token: "refresh", user: { id: userId } } as unknown as Session;
}

function clientFor(signedIn: Session): { client: SupabaseClient; signOut: ReturnType<typeof vi.fn> } {
    const signOut = vi.fn().mockResolvedValue({ error: null });
    const client = {
        auth: {
            onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
            getSession: vi.fn().mockResolvedValue({ data: { session: signedIn } }),
            signOut,
        },
    } as unknown as SupabaseClient;
    return { client, signOut };
}

function SignOutProbe() {
    const { user, signOut } = useAuth();
    return <button type="button" onClick={() => { void signOut().catch(() => undefined); }}>{user?.id ?? "signed-out"}</button>;
}

function seedCalendarCache(ownerId: string): void {
    const now = new Date(2026, 11, 9, 12, 0, 0, 0);
    writeBusyRange(ownerId, {
        start: new Date(2026, 11, 9, 7, 0).toISOString(),
        end: new Date(2026, 11, 9, 22, 0).toISOString(),
        intervals: [],
        refreshedAt: now.toISOString(),
    }, now);
}

describe("AuthProvider signOut", () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it("clears the signed-in account's Google Calendar cache after signing out", async () => {
        seedCalendarCache(OWNER);
        seedCalendarCache("other-owner");
        const { client, signOut } = clientFor(session(OWNER));

        render(<AuthProvider client={client}><SignOutProbe /></AuthProvider>);

        const button = await screen.findByRole("button", { name: OWNER });
        fireEvent.click(button);

        await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
        await waitFor(() => expect(readCalendarCache(OWNER).busy).toEqual([]));
        expect(readCalendarCache("other-owner").busy).toHaveLength(1);
    });

    it("keeps the cache when sign-out is rejected", async () => {
        seedCalendarCache(OWNER);
        const signOut = vi.fn().mockResolvedValue({ error: { message: "network", status: 500 } });
        const client = {
            auth: {
                onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
                getSession: vi.fn().mockResolvedValue({ data: { session: session(OWNER) } }),
                signOut,
            },
        } as unknown as SupabaseClient;

        render(<AuthProvider client={client}><SignOutProbe /></AuthProvider>);

        const button = await screen.findByRole("button", { name: OWNER });
        fireEvent.click(button);

        await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
        expect(readCalendarCache(OWNER).busy).toHaveLength(1);
    });
});
