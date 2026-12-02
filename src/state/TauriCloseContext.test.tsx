import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import {
    TauriCloseProvider,
    useTauriClose,
    type CloseSyncHandler,
    type TauriCloseContextValue,
} from "./TauriCloseContext";
import { DataProvider } from "./DataContext";
import { SyncProvider } from "./SyncContext";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import { DataAccessNetworkError } from "../lib/data/DataAccess";
import { makeAppState } from "../test/mockTauri";
import { createTauriCloseAdapter, type TauriCloseAdapter } from "../lib/platform/tauriClose";

vi.mock("../lib/platform/tauriClose", () => ({
    createTauriCloseAdapter: vi.fn(),
}));

/**
 * Counts close-handler registrations. The wrapped functions keep the same
 * identities the real context hands out (they are stable useCallbacks), so only
 * a real re-registration moves the counters.
 */
const closeBridgeSpy = vi.hoisted(() => ({ register: 0, unregister: 0 }));

vi.mock("./TauriCloseContext", async (importOriginal) => {
    const actual = await importOriginal<typeof import("./TauriCloseContext")>();
    const latest: { current: TauriCloseContextValue | null } = { current: null };
    const register = (handler: CloseSyncHandler) => {
        closeBridgeSpy.register += 1;
        latest.current?.registerCloseSyncHandler(handler);
    };
    const unregister = () => {
        closeBridgeSpy.unregister += 1;
        latest.current?.unregisterCloseSyncHandler();
    };
    const cache = new WeakMap<TauriCloseContextValue, TauriCloseContextValue>();
    return {
        ...actual,
        useTauriClose: (): TauriCloseContextValue => {
            const value = actual.useTauriClose();
            latest.current = value;
            const cached = cache.get(value);
            if (cached) return cached;
            const wrapped: TauriCloseContextValue = {
                ...value,
                registerCloseSyncHandler: register,
                unregisterCloseSyncHandler: unregister,
            };
            cache.set(value, wrapped);
            return wrapped;
        },
    };
});

const mockedCreateAdapter = vi.mocked(createTauriCloseAdapter);

function createFakeAdapter() {
    const log: string[] = [];
    let handler: (() => void) | null = null;
    const unlisten = vi.fn(() => {
        log.push("unlisten");
    });
    const adapter: TauriCloseAdapter = {
        async listen(fn) {
            log.push("listen");
            handler = fn;
            return unlisten;
        },
        async signalReady() {
            log.push("ready");
        },
        async signalUnready() {
            log.push("unready");
        },
        async approveAndClose() {
            // Assertion target: approve must always precede close.
            log.push("approve");
            log.push("close");
        },
    };
    return { adapter, log, fire: () => handler?.() };
}

function createRejectingAdapter() {
    const log: string[] = [];
    const adapter: TauriCloseAdapter = {
        async listen() {
            log.push("listen");
            throw new Error("subscription failed");
        },
        async signalReady() {
            log.push("ready");
        },
        async signalUnready() {
            log.push("unready");
        },
        async approveAndClose() {
            log.push("approve");
            log.push("close");
        },
    };
    return { adapter, log };
}

function makeHandler(pending: number, syncForClose: () => Promise<number>, hasUnsyncedWork = pending > 0) {
    const handler: CloseSyncHandler = {
        hasUnsyncedWork: vi.fn(() => hasUnsyncedWork),
        pendingCount: vi.fn(() => pending),
        syncForClose: vi.fn(syncForClose),
    };
    return { handler };
}

/** Registers the injected handler the way SyncProvider does while authenticated. */
function Registrar({ handler }: { handler: CloseSyncHandler }) {
    const { registerCloseSyncHandler, unregisterCloseSyncHandler } = useTauriClose();
    useEffect(() => {
        registerCloseSyncHandler(handler);
        return () => unregisterCloseSyncHandler();
    }, [handler, registerCloseSyncHandler, unregisterCloseSyncHandler]);
    return null;
}

/** Surfaces the context flag auto-sync uses to stop scheduling timers. */
function CloseDialogProbe() {
    const { closeDialogOpen } = useTauriClose();
    return <div data-testid="close-open">{closeDialogOpen ? "yes" : "no"}</div>;
}

function renderProvider(fake: ReturnType<typeof createFakeAdapter>, handler?: CloseSyncHandler) {
    mockedCreateAdapter.mockResolvedValue(fake.adapter);
    const result = render(
        <TauriCloseProvider>
            {handler && <Registrar handler={handler} />}
        </TauriCloseProvider>,
    );
    return result;
}

async function awaitListener(fake: ReturnType<typeof createFakeAdapter>) {
    await waitFor(() => expect(fake.log).toContain("listen"));
}

describe("TauriCloseContext close decisions", () => {
    beforeEach(() => {
        mockedCreateAdapter.mockReset();
    });

    it("closes immediately on a public/no-handler close request", async () => {
        const fake = createFakeAdapter();
        renderProvider(fake);
        await awaitListener(fake);
        act(() => fake.fire());
        await waitFor(() => expect(fake.log).toContain("approve"));
        expect(fake.log.indexOf("approve")).toBeLessThan(fake.log.indexOf("close"));
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("closes immediately when authenticated work is clean", async () => {
        const fake = createFakeAdapter();
        const { handler } = makeHandler(0, vi.fn().mockResolvedValue(0));
        renderProvider(fake, handler);
        await awaitListener(fake);
        act(() => fake.fire());
        await waitFor(() => expect(fake.log).toContain("approve"));
        expect(handler.syncForClose).not.toHaveBeenCalled();
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("opens the dialog for pending work and does not approve", async () => {
        const fake = createFakeAdapter();
        const { handler } = makeHandler(2, vi.fn().mockResolvedValue(0));
        renderProvider(fake, handler);
        await awaitListener(fake);
        act(() => fake.fire());
        expect(screen.getByRole("dialog")).toHaveTextContent("2 changes not synced");
        expect(fake.log).not.toContain("approve");
        expect(handler.syncForClose).not.toHaveBeenCalled();
    });

    it("exposes the open dialog so auto-sync can clear its timers", async () => {
        const fake = createFakeAdapter();
        const { handler } = makeHandler(1, vi.fn().mockResolvedValue(0));
        mockedCreateAdapter.mockResolvedValue(fake.adapter);
        render(
            <TauriCloseProvider>
                <Registrar handler={handler} />
                <CloseDialogProbe />
            </TauriCloseProvider>,
        );
        await awaitListener(fake);
        expect(screen.getByTestId("close-open")).toHaveTextContent("no");

        act(() => fake.fire());
        expect(screen.getByTestId("close-open")).toHaveTextContent("yes");

        act(() => screen.getByText("Cancel").click());
        expect(screen.getByTestId("close-open")).toHaveTextContent("no");
    });

    it("opens the dialog for edits staged before the first sync, where the count is still zero", async () => {
        const fake = createFakeAdapter();
        const { handler } = makeHandler(0, vi.fn().mockResolvedValue(0), true);
        renderProvider(fake, handler);
        await awaitListener(fake);
        act(() => fake.fire());
        expect(screen.getByRole("dialog")).toHaveTextContent("Your local changes have not been synced");
        expect(fake.log).not.toContain("approve");
        expect(handler.syncForClose).not.toHaveBeenCalled();
    });

    it("syncs then closes exactly once on Sync and exit", async () => {
        const fake = createFakeAdapter();
        const { handler } = makeHandler(1, vi.fn().mockResolvedValue(0));
        renderProvider(fake, handler);
        await awaitListener(fake);
        act(() => fake.fire());
        act(() => screen.getByText("Sync and exit").click());
        await waitFor(() => expect(fake.log).toContain("approve"));
        expect(handler.syncForClose).toHaveBeenCalledTimes(1);
        expect(fake.log.indexOf("approve")).toBeLessThan(fake.log.indexOf("close"));
        expect(fake.log.filter((entry) => entry === "close")).toHaveLength(1);
    });

    it("keeps the dialog open when a close sync still leaves work pending", async () => {
        const fake = createFakeAdapter();
        // The close sync resolves with a pending count of 2: edits made while it
        // ran stayed staged, so the exit is not clean and must not be approved.
        const { handler } = makeHandler(1, vi.fn().mockResolvedValue(2));
        renderProvider(fake, handler);
        await awaitListener(fake);
        act(() => fake.fire());
        act(() => screen.getByText("Sync and exit").click());
        await waitFor(() =>
            expect(screen.getByRole("dialog")).toHaveTextContent("2 changes not synced"),
        );
        expect(handler.syncForClose).toHaveBeenCalledTimes(1);
        expect(fake.log).not.toContain("approve");
        expect(screen.getByText("Sync and exit")).toBeEnabled();
        expect(screen.getByText("Exit without syncing")).toBeEnabled();
    });

    it("keeps the dialog open and retains choices when sync fails", async () => {
        const fake = createFakeAdapter();
        const { handler } = makeHandler(1, vi.fn().mockRejectedValue(new Error("Network down")));
        renderProvider(fake, handler);
        await awaitListener(fake);
        act(() => fake.fire());
        act(() => screen.getByText("Sync and exit").click());
        await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Network down"));
        expect(screen.getByRole("dialog")).toBeInTheDocument();
        expect(fake.log).not.toContain("approve");
        expect(screen.getByText("Sync and exit")).toBeEnabled();
        expect(screen.getByText("Exit without syncing")).toBeEnabled();
        expect(screen.getByText("Cancel")).toBeEnabled();
    });

    it("shows auth-specific copy when the session is invalid", async () => {
        const fake = createFakeAdapter();
        const authError = new Error("session expired");
        authError.name = "DataAccessAuthError";
        const { handler } = makeHandler(1, vi.fn().mockRejectedValue(authError));
        renderProvider(fake, handler);
        await awaitListener(fake);
        act(() => fake.fire());
        act(() => screen.getByText("Sync and exit").click());
        await waitFor(() =>
            expect(screen.getByRole("alert")).toHaveTextContent("Your session is no longer valid"),
        );
        expect(fake.log).not.toContain("approve");
    });

    it("skips sync, preserves staged work, and closes on Exit without syncing", async () => {
        const fake = createFakeAdapter();
        const { handler } = makeHandler(3, vi.fn().mockResolvedValue(0));
        renderProvider(fake, handler);
        await awaitListener(fake);
        act(() => fake.fire());
        act(() => screen.getByText("Exit without syncing").click());
        await waitFor(() => expect(fake.log).toContain("approve"));
        expect(handler.syncForClose).not.toHaveBeenCalled();
        expect(handler.pendingCount).toHaveBeenCalled();
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("dismisses the dialog and keeps the window open on Cancel", async () => {
        const fake = createFakeAdapter();
        const { handler } = makeHandler(1, vi.fn().mockResolvedValue(0));
        renderProvider(fake, handler);
        await awaitListener(fake);
        act(() => fake.fire());
        act(() => screen.getByText("Cancel").click());
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(fake.log).not.toContain("approve");
        expect(handler.syncForClose).not.toHaveBeenCalled();
    });

    it("ignores a duplicate close request while the dialog is open", async () => {
        const fake = createFakeAdapter();
        const { handler } = makeHandler(1, vi.fn().mockResolvedValue(0));
        renderProvider(fake, handler);
        await awaitListener(fake);
        act(() => fake.fire());
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
        act(() => fake.fire());
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
        expect(fake.log).not.toContain("approve");
    });

    it("cleans up the native listener on unmount", async () => {
        const fake = createFakeAdapter();
        const { unmount } = renderProvider(fake);
        await awaitListener(fake);
        unmount();
        await waitFor(() => expect(fake.log).toContain("unlisten"));
        // Disarming native interception on teardown lets a reloaded frontend
        // re-arm readiness only after its new listener is registered.
        await waitFor(() => expect(fake.log).toContain("unready"));
    });

    it("disarms native interception on pagehide so a reload can never trap the window", async () => {
        const fake = createFakeAdapter();
        renderProvider(fake);
        await awaitListener(fake);
        act(() => window.dispatchEvent(new Event("pagehide")));
        await waitFor(() => expect(fake.log).toContain("unready"));
    });

    it("signals native readiness only after the close listener is registered", async () => {
        const fake = createFakeAdapter();
        renderProvider(fake);
        await waitFor(() => expect(fake.log).toContain("ready"));
        expect(fake.log.indexOf("listen")).toBeLessThan(fake.log.indexOf("ready"));
    });

    it("keeps native close interception unarmed when the listener subscription rejects", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const fake = createRejectingAdapter();
        mockedCreateAdapter.mockResolvedValue(fake.adapter);
        render(
            <TauriCloseProvider>{null}</TauriCloseProvider>,
        );
        await waitFor(() => expect(fake.log).toContain("listen"));
        // The rejection is caught (no unhandled rejection) and readiness is
        // never signalled, so Rust continues allowing close requests.
        await waitFor(() => expect(warn).toHaveBeenCalledWith(
            "Failed to subscribe to the Tauri close handshake",
            expect.any(Error),
        ));
        expect(fake.log).not.toContain("ready");
        expect(fake.log).not.toContain("approve");
        warn.mockRestore();
    });

    it("keeps the close provider inert when the adapter cannot be created", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        mockedCreateAdapter.mockResolvedValue(null);
        const result = render(<TauriCloseProvider>{null}</TauriCloseProvider>);
        expect(result.container).toBeInTheDocument();
        expect(screen.queryByRole("dialog")).toBeNull();
        warn.mockRestore();
    });
});

describe("TauriCloseContext close during a quiet auto-sync retry", () => {
    beforeEach(() => {
        mockedCreateAdapter.mockReset();
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("syncs immediately on Sync and exit instead of waiting for the scheduled retry", async () => {
        const fake = createFakeAdapter();
        mockedCreateAdapter.mockResolvedValue(fake.adapter);
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: (options) => {
                if (options.reason === "focus") throw new DataAccessNetworkError("network", "network down");
            },
        });
        const settle = async () => {
            await act(async () => {
                for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
            });
        };
        render(
            <TauriCloseProvider>
                <DataProvider dataAccess={data}>
                    <SyncProvider ownerId="owner-1">{null}</SyncProvider>
                </DataProvider>
            </TauriCloseProvider>,
        );
        await settle();
        expect(fake.log).toContain("listen");

        // A staged edit keeps the exit dirty; an automatic sync then fails with
        // a brief network error, so a 5 s retry is waiting when the close comes.
        await act(async () => {
            await data.createTask("Pending", 1);
        });
        await act(async () => {
            window.dispatchEvent(new Event("focus"));
            for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        });
        expect(data.syncCalls.filter((call) => call.reason === "focus")).toHaveLength(1);
        expect(fake.log).not.toContain("approve");

        act(() => fake.fire());
        expect(screen.getByRole("dialog")).toBeInTheDocument();

        await act(async () => {
            screen.getByText("Sync and exit").click();
            for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        });
        expect(data.syncCalls.some((call) => call.reason === "close")).toBe(true);
        expect(fake.log).toContain("approve");
        expect(screen.queryByRole("dialog")).toBeNull();

        // The waiting retry was cancelled, never run on the way out.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(data.syncCalls.filter((call) => call.reason === "focus")).toHaveLength(1);
    });
});

describe("TauriCloseContext close-handler registration", () => {
    beforeEach(() => {
        mockedCreateAdapter.mockReset();
        closeBridgeSpy.register = 0;
        closeBridgeSpy.unregister = 0;
    });

    it("does not unregister the handler on dialog open or Cancel and keeps it through the close sync", async () => {
        const fake = createFakeAdapter();
        mockedCreateAdapter.mockResolvedValue(fake.adapter);
        let releaseClose: (() => void) | null = null;
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: (options) => {
                if (options.reason !== "close") return undefined;
                return new Promise<void>((resolve) => {
                    releaseClose = resolve;
                });
            },
        });
        const settle = async () => {
            await act(async () => {
                for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
            });
        };
        render(
            <TauriCloseProvider>
                <DataProvider dataAccess={data}>
                    <SyncProvider ownerId="owner-1">{null}</SyncProvider>
                </DataProvider>
            </TauriCloseProvider>,
        );
        await settle();
        await waitFor(() => expect(fake.log).toContain("listen"));
        expect(closeBridgeSpy.register).toBe(1);

        // Opening the dialog must not churn the registration.
        await act(async () => {
            await data.createTask("Pending", 1);
        });
        await act(async () => fake.fire());
        expect(screen.getByRole("dialog")).toBeInTheDocument();
        expect(closeBridgeSpy.unregister).toBe(0);

        // The dialog stays open (and the handler registered) while the close
        // sync is in flight.
        await act(async () => {
            screen.getByText("Sync and exit").click();
            await Promise.resolve();
        });
        expect(data.syncCalls.some((call) => call.reason === "close")).toBe(true);
        expect(screen.getByRole("dialog")).toBeInTheDocument();
        expect(screen.getByText("Sync and exit")).toBeDisabled();
        expect(closeBridgeSpy.unregister).toBe(0);

        await act(async () => {
            releaseClose?.();
            for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
        });
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(fake.log).toContain("approve");
        expect(closeBridgeSpy.unregister).toBe(0);

        // Cancel is the other dialog transition; it must not churn either.
        await act(async () => {
            await data.createTask("Pending again", 1);
        });
        await act(async () => fake.fire());
        expect(screen.getByRole("dialog")).toBeInTheDocument();
        await act(async () => screen.getByText("Cancel").click());
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(closeBridgeSpy.unregister).toBe(0);
        expect(closeBridgeSpy.register).toBe(1);
    });
});
