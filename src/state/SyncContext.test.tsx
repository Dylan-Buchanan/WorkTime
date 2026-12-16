import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { SyncProvider, useSync, PARTIAL_SUCCESS_NOTICE } from "./SyncContext";
import { DataProvider } from "./DataContext";
import { TauriCloseProvider } from "./TauriCloseContext";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import type { InMemoryDataAccessOptions } from "../lib/data/InMemoryDataAccess";
import { stagingKey, type StoreChangeOrigin } from "../lib/data/staging/LocalStagingStore";
import { DataAccessNetworkError, type SyncOptions, type SyncResult } from "../lib/data/DataAccess";
import { makeAppState } from "../test/mockTauri";
import { isTauri } from "@tauri-apps/api/core";
import { createTauriCloseAdapter, type TauriCloseAdapter } from "../lib/platform/tauriClose";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn() }));
// These tests exercise sync lifecycle behavior, not the native close bridge.
// The Tauri branch below runs in jsdom, which has no native window metadata.
vi.mock("../lib/platform/tauriClose", () => ({
    createTauriCloseAdapter: vi.fn().mockResolvedValue(null),
}));

const OWNER = "owner-1";

function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

function Probe() {
    const ctx = useSync();
    return (
        <div>
            <div data-testid="status">{ctx.status}</div>
            <div data-testid="error-kind">{ctx.errorKind ?? "none"}</div>
            <div data-testid="error">{ctx.error ?? "none"}</div>
            <div data-testid="notice">{ctx.notice ?? "none"}</div>
            <div data-testid="pending">{ctx.pendingCount}</div>
            <div data-testid="revision">{ctx.revision}</div>
            <div data-testid="unsynced">{ctx.unsynced.map((item) => item.label).join(" | ") || "none"}</div>
            <div data-testid="unsynced-reasons">{ctx.unsynced.map((item) => item.reason).join(" | ") || "none"}</div>
            <div data-testid="banner">{ctx.showUnsyncedBanner ? "yes" : "no"}</div>
            <div data-testid="lock">{ctx.lockActive ? "on" : "off"}</div>
            <div data-testid="superseded">{ctx.supersededChanges.length}</div>
            <button disabled={ctx.status === "syncing"} onClick={() => { void ctx.sync({ reason: "manual" }).catch(() => undefined); }}>sync-manual</button>
            <button onClick={ctx.dismissUnsyncedBanner}>dismiss</button>
            <button onClick={() => { void ctx.takeAccountSourceOfTruth().catch(() => undefined); }}>take-account</button>
        </div>
    );
}

function wrapFor(ownerId: string, data: InMemoryDataAccess, children: React.ReactNode) {
    return (
        <TauriCloseProvider>
            <DataProvider dataAccess={data}><SyncProvider ownerId={ownerId}>{children}</SyncProvider></DataProvider>
        </TauriCloseProvider>
    );
}

function wrap(data: InMemoryDataAccess, children: React.ReactNode) {
    return wrapFor(OWNER, data, children);
}

/** A fake whose successful sync still has one unconfirmed Work period. */
class CompletionPendingDataAccess extends InMemoryDataAccess {
    completionPending = true;
    pendingAfterEachSync = 1;

    override async sync(options: SyncOptions): Promise<SyncResult> {
        const result = await super.sync(options);
        this.pending = this.pendingAfterEachSync;
        return { ...result, pendingCount: this.pending, completionPending: this.completionPending };
    }
}

beforeEach(() => {
    vi.mocked(isTauri).mockReset();
    vi.mocked(isTauri).mockReturnValue(false);
});

afterEach(() => {
    delete (document as unknown as { visibilityState?: string }).visibilityState;
});

describe("SyncContext lifecycle triggers", () => {
    it("keeps pending work on failure and clears the error after a successful manual retry", async () => {
        let attempts = 0;
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: async () => {
                if (attempts++ === 0) throw new Error("JWT issued at future");
            },
        });
        await data.createTask("Pending", 1);
        render(wrap(data, <Probe />));

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("error"));
        expect(screen.getByTestId("error-kind")).toHaveTextContent("sync");
        expect(screen.getByTestId("error")).toHaveTextContent("JWT issued at future");
        expect(screen.getByTestId("pending")).toHaveTextContent("1");

        act(() => screen.getByText("sync-manual").click());
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(screen.getByTestId("error-kind")).toHaveTextContent("none");
        expect(screen.getByTestId("error")).toHaveTextContent("none");
        expect(screen.getByTestId("pending")).toHaveTextContent("0");
    });

    it("re-enables manual sync after a hung coordinator watchdog", async () => {
        vi.useFakeTimers();
        const gate = deferred();
        const data = new InMemoryDataAccess(makeAppState(), { onSync: () => gate.promise });
        render(wrap(data, <Probe />));

        expect(screen.getByTestId("status")).toHaveTextContent("syncing");
        act(() => vi.advanceTimersByTime(60_000));
        expect(screen.getByTestId("status")).toHaveTextContent("error");
        expect(screen.getByText("sync-manual")).not.toBeDisabled();

        await act(async () => {
            gate.resolve(undefined);
        });
        vi.useRealTimers();
    });

    it("bootstraps a sync on authenticated mount", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));
    });

    it("syncs on window focus", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));
        const before = data.syncCalls.length;
        act(() => window.dispatchEvent(new Event("focus")));
        await waitFor(() => expect(data.syncCalls.length).toBe(before + 1));
        expect(data.syncCalls[data.syncCalls.length - 1].reason).toBe("focus");
    });

    it("syncs only when the document becomes visible", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));

        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        const beforeHidden = data.syncCalls.length;
        act(() => document.dispatchEvent(new Event("visibilitychange")));
        expect(data.syncCalls.length).toBe(beforeHidden);

        Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
        const beforeVisible = data.syncCalls.length;
        act(() => document.dispatchEvent(new Event("visibilitychange")));
        await waitFor(() => expect(data.syncCalls.length).toBe(beforeVisible + 1));
        expect(data.syncCalls[data.syncCalls.length - 1].reason).toBe("visibility");
    });

    it("registers pagehide for web builds as best effort", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));
        const before = data.syncCalls.length;
        act(() => window.dispatchEvent(new Event("pagehide")));
        expect(data.syncCalls.length).toBe(before + 1);
        expect(data.syncCalls[data.syncCalls.length - 1]).toEqual({ reason: "pagehide", bestEffort: true });
    });

    it("does not register pagehide inside Tauri", async () => {
        vi.mocked(isTauri).mockReturnValue(true);
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));
        const before = data.syncCalls.length;
        act(() => window.dispatchEvent(new Event("pagehide")));
        expect(data.syncCalls.length).toBe(before);
    });
});

describe("SyncContext cross-tab storage", () => {
    it("reloads local views on a matching owner storage event without calling sync", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));
        const before = data.syncCalls.length;
        act(() => {
            window.dispatchEvent(new StorageEvent("storage", { key: stagingKey(OWNER), newValue: "{}" }));
        });
        await waitFor(() => expect(screen.getByTestId("revision")).toHaveTextContent("1"));
        expect(data.syncCalls.length).toBe(before);
    });

    it("ignores storage events for other owners", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));
        const before = data.syncCalls.length;
        act(() => {
            window.dispatchEvent(new StorageEvent("storage", { key: stagingKey("other-owner"), newValue: "{}" }));
        });
        expect(screen.getByTestId("revision")).toHaveTextContent("0");
        expect(data.syncCalls.length).toBe(before);
    });

    it("reloads only the current local view on a localStorage clear without calling sync", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));
        const before = data.syncCalls.length;
        act(() => {
            window.dispatchEvent(new StorageEvent("storage", { key: null, newValue: null }));
        });
        await waitFor(() => expect(screen.getByTestId("revision")).toHaveTextContent("1"));
        expect(data.syncCalls.length).toBe(before);
    });
});

describe("SyncContext pending state and banner", () => {
    it("tracks a local edit as pending and leaves the success state for a new edit", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        await act(async () => {
            await data.createTask("New", 1);
        });
        await waitFor(() => expect(screen.getByTestId("pending")).toHaveTextContent("1"));
        expect(screen.getByTestId("status")).toHaveTextContent("idle");
    });

    it("shows the previous-visit banner and clears it after a successful clean sync", async () => {
        const gate = deferred();
        const data = new InMemoryDataAccess(makeAppState(), { onSync: () => gate.promise });
        await data.createTask("Previous", 1);
        render(wrap(data, <Probe />));
        expect(screen.getByTestId("banner")).toHaveTextContent("yes");
        await act(async () => {
            gate.resolve(undefined);
        });
        await waitFor(() => expect(screen.getByTestId("banner")).toHaveTextContent("no"));
        expect(screen.getByTestId("pending")).toHaveTextContent("0");
    });

    it("keeps the previous-visit banner when a successful sync still leaves work pending", async () => {
        const data = new InMemoryDataAccess(makeAppState(), { pendingAfterSync: 2 });
        await data.createTask("Previous", 1);
        render(wrap(data, <Probe />));
        expect(screen.getByTestId("banner")).toHaveTextContent("yes");
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));
        // A sync that succeeds while residual completion work stays pending must
        // not retire the backstop banner or clear the reported pending count.
        await waitFor(() => expect(screen.getByTestId("pending")).toHaveTextContent("2"));
        expect(screen.getByTestId("banner")).toHaveTextContent("yes");
    });

    it("stays hidden on a clean store", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));
        expect(screen.getByTestId("banner")).toHaveTextContent("no");
    });

    it("dismisses without clearing staged data and is not re-shown by current-visit edits", async () => {
        const gate = deferred();
        const data = new InMemoryDataAccess(makeAppState(), { onSync: () => gate.promise });
        await data.createTask("Previous", 1);
        render(wrap(data, <Probe />));
        expect(screen.getByTestId("banner")).toHaveTextContent("yes");
        act(() => screen.getByText("dismiss").click());
        expect(screen.getByTestId("banner")).toHaveTextContent("no");
        await act(async () => {
            await data.createTask("Later", 1);
        });
        expect(screen.getByTestId("banner")).toHaveTextContent("no");
        expect(screen.getByTestId("pending")).toHaveTextContent("2");
    });
});

describe("SyncContext unsynced warning", () => {
    it("reports the unsynced records from each successful result and clears them on a clean one", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
        });
        render(wrap(data, <Probe />));

        // The fake data layer has no record names, so the fallback label applies.
        await waitFor(() => expect(screen.getByTestId("unsynced")).toHaveTextContent("Task (unnamed)"));
        expect(screen.getByTestId("unsynced-reasons")).toHaveTextContent("A value is out of range");

        data.unsyncedAfterSync = [];
        act(() => screen.getByText("sync-manual").click());

        await waitFor(() => expect(screen.getByTestId("unsynced")).toHaveTextContent("none"));
        expect(screen.getByTestId("unsynced-reasons")).toHaveTextContent("none");
        expect(screen.getByTestId("status")).toHaveTextContent("success");
    });
});

describe("SyncContext unsynced warning", () => {
    it("takes unsynced items from each successful result and clears them on a clean result", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
        });
        render(wrap(data, <Probe />));

        // The fake store has no record names, so the label is the typed fallback.
        await waitFor(() => expect(screen.getByTestId("unsynced")).toHaveTextContent("Task (unnamed)"));

        data.unsyncedAfterSync = [];
        act(() => screen.getByText("sync-manual").click());

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(screen.getByTestId("unsynced")).toHaveTextContent("none");
    });

    it("clears the reported records when a later sync throws", async () => {
        let attempts = 0;
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
            onSync: () => {
                attempts += 1;
                if (attempts > 1) throw new Error("network down");
            },
        });
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("unsynced")).toHaveTextContent("Task (unnamed)"));

        act(() => screen.getByText("sync-manual").click());

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("error"));
        expect(screen.getByTestId("unsynced")).toHaveTextContent("none");
        expect(screen.getByTestId("unsynced-reasons")).toHaveTextContent("none");
    });
});

describe("SyncContext partial-success notice", () => {
    it("treats a completionPending result as success with the badge and notice, then clears it on a clean result", async () => {
        const data = new CompletionPendingDataAccess(makeAppState());
        render(wrap(data, <Probe />));

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(screen.getByTestId("notice")).toHaveTextContent(PARTIAL_SUCCESS_NOTICE);
        expect(screen.getByTestId("pending")).toHaveTextContent("1");
        expect(screen.getByTestId("error-kind")).toHaveTextContent("none");
        expect(screen.getByTestId("error")).toHaveTextContent("none");

        data.completionPending = false;
        data.pendingAfterEachSync = 0;
        act(() => screen.getByText("sync-manual").click());

        await waitFor(() => expect(screen.getByTestId("notice")).toHaveTextContent("none"));
        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expect(screen.getByTestId("pending")).toHaveTextContent("0");
    });

    it("clears the notice when a later sync throws", async () => {
        const data = new CompletionPendingDataAccess(makeAppState(), {
            onSync: () => {
                if (data.syncCalls.length > 1) throw new Error("network down");
            },
        });
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("notice")).toHaveTextContent(PARTIAL_SUCCESS_NOTICE));

        act(() => screen.getByText("sync-manual").click());

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("error"));
        expect(screen.getByTestId("notice")).toHaveTextContent("none");
    });
});

/**
 * A DataAccess fake that drives origin-tagged notifications and the exact
 * pending-key set. The plain in-memory fake derives keys from a count, which
 * cannot express "the sync cleared a key and a local edit added a different
 * one", so the steady-badge rule needs an explicit key set.
 */
class SteadyDataAccess extends InMemoryDataAccess {
    /** Pending key sets the sync's own (origin "sync") writes install. */
    syncWrites: string[][] = [];
    /** Pending key set the sync leaves behind when it ends successfully. */
    keysAfterSync: string[] = [];
    gate: Promise<void> | null = null;
    syncError: Error | null = null;
    private keys = new Set<string>();

    override pendingKeys(): ReadonlySet<string> {
        return new Set(this.keys);
    }

    setPendingKeys(keys: string[]): void {
        this.keys = new Set(keys);
        this.pending = keys.length;
    }

    emit(origin: StoreChangeOrigin): void {
        this.notify(origin);
    }

    override async sync(options: SyncOptions): Promise<SyncResult> {
        this.syncCalls.push(options);
        for (const keys of this.syncWrites) {
            this.setPendingKeys(keys);
            this.emit("sync");
        }
        if (this.gate) await this.gate;
        if (this.syncError) throw this.syncError;
        this.setPendingKeys(this.keysAfterSync);
        return {
            state: this.store.state,
            pmState: this.store.pmState,
            pendingCount: this.pending,
            initialized: true,
            unsynced: [],
            completionPending: false,
        };
    }
}

/**
 * A fake that can replay the coordinator's lock-skipped result: no server
 * visit happened, so the result carries `skipped: true`.
 */
class ScriptedDataAccess extends InMemoryDataAccess {
    modes: Array<"ok" | "network" | "permanent" | "skip"> = [];
    completionPendingOnSkip = false;

    override async sync(options: SyncOptions): Promise<SyncResult> {
        const mode = this.modes.shift() ?? "ok";
        if (mode === "network") {
            this.syncCalls.push(options);
            throw networkFailure("network");
        }
        if (mode === "permanent") {
            this.syncCalls.push(options);
            throw new Error("server exploded");
        }
        if (mode === "skip") {
            this.syncCalls.push(options);
            return {
                state: this.store.state,
                pmState: this.store.pmState,
                pendingCount: this.pending,
                initialized: true,
                unsynced: [],
                completionPending: this.completionPendingOnSkip,
                skipped: true,
            };
        }
        return super.sync(options);
    }
}

/** A fake successful sync that also leaves one unconfirmed Work period. */
class NoticeDataAccess extends SteadyDataAccess {
    override async sync(options: SyncOptions): Promise<SyncResult> {
        const result = await super.sync(options);
        return { ...result, completionPending: true };
    }
}

interface TracePoint {
    status: string;
    pending: number;
}

function TraceProbe({ trace }: { trace: TracePoint[] }) {
    const ctx = useSync();
    trace.push({ status: ctx.status, pending: ctx.pendingCount });
    return (
        <div>
            <div data-testid="status">{ctx.status}</div>
            <div data-testid="pending">{ctx.pendingCount}</div>
            <button onClick={() => { void ctx.sync({ reason: "manual" }).catch(() => undefined); }}>sync-manual</button>
        </div>
    );
}

/** Mounts the provider, lets the bootstrap sync finish, and marks one record pending. */
async function mountWithOnePending(trace: TracePoint[]): Promise<SteadyDataAccess> {
    const data = new SteadyDataAccess(makeAppState());
    render(wrap(data, <TraceProbe trace={trace} />));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
    data.setPendingKeys(["task:a"]);
    await act(async () => data.emit("local"));
    expect(screen.getByTestId("pending")).toHaveTextContent("1");
    return data;
}

describe("SyncContext steady pending badge during a sync", () => {
    it("holds the pre-sync count through the sync's own writes and shows the real count after", async () => {
        const gate = deferred();
        const trace: TracePoint[] = [];
        const data = await mountWithOnePending(trace);

        // Three sync-origin writes that change the count, then the final count.
        data.syncWrites = [["task:b", "task:c"], ["task:b"], ["task:b", "task:c", "task:d"]];
        data.keysAfterSync = ["task:e", "task:f"];
        data.gate = gate.promise;
        const from = trace.length;
        act(() => screen.getByText("sync-manual").click());

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("syncing"));
        expect(screen.getByTestId("pending")).toHaveTextContent("1");

        await act(async () => { gate.resolve(undefined); });
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(screen.getByTestId("pending")).toHaveTextContent("2");

        // Nothing between the click and the final render left the pre-sync count.
        const during = trace.slice(from);
        expect(during.slice(0, -1).every((point) => point.pending === 1)).toBe(true);
        expect(during[during.length - 1].pending).toBe(2);
    });

    it("raises the badge by one for a local edit to a new record during the sync", async () => {
        const gate = deferred();
        const data = await mountWithOnePending([]);
        data.syncWrites = [[]];
        data.gate = gate.promise;
        act(() => screen.getByText("sync-manual").click());
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("syncing"));
        expect(screen.getByTestId("pending")).toHaveTextContent("1");

        // The sync cleared the pre-sync record; the local edit adds a new one.
        await act(async () => {
            data.setPendingKeys(["task:new"]);
            data.emit("local");
        });

        expect(screen.getByTestId("pending")).toHaveTextContent("2");
        expect(screen.getByTestId("status")).toHaveTextContent("syncing");

        await act(async () => { gate.resolve(undefined); });
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
    });

    it("does not raise the badge for a local edit to a record already pending before the sync", async () => {
        const gate = deferred();
        const data = await mountWithOnePending([]);
        data.gate = gate.promise;
        act(() => screen.getByText("sync-manual").click());
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("syncing"));

        await act(async () => {
            data.setPendingKeys(["task:a"]);
            data.emit("local");
        });

        expect(screen.getByTestId("pending")).toHaveTextContent("1");

        await act(async () => { gate.resolve(undefined); });
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
    });

    it("shows the real count after a sync error", async () => {
        const gate = deferred();
        const data = await mountWithOnePending([]);
        data.syncWrites = [["task:b", "task:c"]];
        data.syncError = new Error("network down");
        data.gate = gate.promise;
        act(() => screen.getByText("sync-manual").click());
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("syncing"));
        expect(screen.getByTestId("pending")).toHaveTextContent("1");

        await act(async () => { gate.resolve(undefined); });
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("error"));
        expect(screen.getByTestId("pending")).toHaveTextContent("2");
    });

    it("recounts every notification outside a sync", async () => {
        const data = await mountWithOnePending([]);

        await act(async () => {
            data.setPendingKeys(["task:a", "task:b", "task:c"]);
            data.emit("local");
        });
        expect(screen.getByTestId("pending")).toHaveTextContent("3");

        await act(async () => {
            data.setPendingKeys([]);
            data.emit("sync");
        });
        expect(screen.getByTestId("pending")).toHaveTextContent("0");
    });

    it("keeps syncing on the sync's own write and success after its commit write (R-6)", async () => {
        const gate = deferred();
        const data = await mountWithOnePending([]);
        data.keysAfterSync = ["task:c", "task:d"];
        data.gate = gate.promise;
        act(() => screen.getByText("sync-manual").click());
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("syncing"));
        expect(screen.getByTestId("pending")).toHaveTextContent("1");

        // A sync-origin write is never a local edit, so it cannot flip status.
        await act(async () => data.emit("sync"));
        expect(screen.getByTestId("status")).toHaveTextContent("syncing");
        expect(screen.getByTestId("pending")).toHaveTextContent("1");

        await act(async () => { gate.resolve(undefined); });
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(screen.getByTestId("pending")).toHaveTextContent("2");

        // A late sync-origin write (the coordinator's commit) must not reset
        // "Synced" to idle.
        await act(async () => data.emit("sync"));
        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expect(screen.getByTestId("pending")).toHaveTextContent("2");
    });

    it("recounts a cross-tab storage refresh during a sync as an external write", async () => {
        const gate = deferred();
        const data = await mountWithOnePending([]);
        data.syncWrites = [["task:b"]];
        data.keysAfterSync = ["task:c"];
        data.gate = gate.promise;
        act(() => screen.getByText("sync-manual").click());
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("syncing"));
        expect(screen.getByTestId("pending")).toHaveTextContent("1");

        // Another Surface wrote this owner's staging key mid-sync; the refresh is
        // an external write, so the badge may recount before the sync settles.
        await act(async () => {
            data.setPendingKeys(["task:b", "task:x", "task:y"]);
            window.dispatchEvent(new StorageEvent("storage", { key: stagingKey(OWNER), newValue: "{}" }));
        });
        expect(screen.getByTestId("pending")).toHaveTextContent("3");

        await act(async () => { gate.resolve(undefined); });
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(screen.getByTestId("pending")).toHaveTextContent("1");
    });
});

/** Throws on the next pending-key read, then reports the keys it switched to. */
class FlakyKeyDataAccess extends SteadyDataAccess {
    throwNextKeys = false;

    override pendingKeys(): ReadonlySet<string> {
        if (this.throwNextKeys) {
            this.throwNextKeys = false;
            this.setPendingKeys(["task:after"]);
            throw new Error("staging key read failed");
        }
        return super.pendingKeys();
    }
}

describe("SyncContext sync-run review findings", () => {
    it("settles a failed pre-sync key read as an error and retries normally", async () => {
        const data = new FlakyKeyDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));

        data.setPendingKeys(["task:a", "task:b"]);
        await act(async () => data.emit("local"));
        expect(screen.getByTestId("pending")).toHaveTextContent("2");

        // The capture read fails once: the run must not strand "syncing".
        data.throwNextKeys = true;
        act(() => screen.getByText("sync-manual").click());
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("error"));
        expect(screen.getByTestId("error")).toHaveTextContent("staging key read failed");
        expect(screen.getByTestId("pending")).toHaveTextContent("1");
        expect(screen.getByText("sync-manual")).not.toBeDisabled();

        // The next attempt captures and syncs normally.
        act(() => screen.getByText("sync-manual").click());
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(screen.getByTestId("pending")).toHaveTextContent("0");
    });

    it("keeps the new owner's count when the previous owner's sync finishes", async () => {
        const gate = deferred();
        const ownerA = new SteadyDataAccess(makeAppState());
        const ownerB = new SteadyDataAccess(makeAppState());
        ownerB.keysAfterSync = ["task:b1"];

        const view = render(wrapFor("owner-a", ownerA, <Probe />));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));

        ownerA.setPendingKeys(["task:a1", "task:a2", "task:a3"]);
        await act(async () => ownerA.emit("local"));
        expect(screen.getByTestId("pending")).toHaveTextContent("3");

        // Hold owner A's sync open, then swap the provider onto owner B.
        ownerA.gate = gate.promise;
        act(() => screen.getByText("sync-manual").click());
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("syncing"));
        expect(screen.getByTestId("pending")).toHaveTextContent("3");

        ownerB.setPendingKeys(["task:b1"]);
        view.rerender(wrapFor("owner-b", ownerB, <Probe />));
        await waitFor(() => expect(ownerB.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));
        await waitFor(() => expect(screen.getByTestId("pending")).toHaveTextContent("1"));

        // Owner A's sync ends with an empty count; it must not overwrite B's.
        await act(async () => { gate.resolve(undefined); });
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(screen.getByTestId("pending")).toHaveTextContent("1");
    });
});

/** Reads `pendingItems()` on click so the test can prove it is not cached state. */
function PendingItemsProbe() {
    const ctx = useSync();
    const [items, setItems] = useState<string[]>([]);
    return (
        <div>
            <div data-testid="items">{items.join(" | ") || "none"}</div>
            <div data-testid="revision">{ctx.revision}</div>
            <button onClick={() => setItems(ctx.pendingItems())}>read-items</button>
        </div>
    );
}

describe("SyncContext pending items", () => {
    it("reads the Pending items list on demand instead of caching it", async () => {
        const data = new SteadyDataAccess(makeAppState());
        render(wrap(data, <PendingItemsProbe />));
        await waitFor(() => expect(data.syncCalls.some((call) => call.reason === "bootstrap")).toBe(true));

        // A key change without a notification or revision bump: only a fresh
        // read can see it, so the list must not be provider state.
        data.setPendingKeys(["task:a"]);
        const revisionBefore = screen.getByTestId("revision").textContent;
        act(() => screen.getByText("read-items").click());
        expect(screen.getByTestId("items")).toHaveTextContent("Pending item 1");
        expect(screen.getByTestId("revision")).toHaveTextContent(revisionBefore ?? "");

        data.setPendingKeys(["task:a", "task:b", "task:c"]);
        act(() => screen.getByText("read-items").click());
        expect(screen.getByTestId("items")).toHaveTextContent("Pending item 1 | Pending item 2 | Pending item 3");
    });
});

/** A close adapter whose native event the test can fire synchronously. */
function createFakeCloseAdapter() {
    let handler: (() => void) | null = null;
    const adapter: TauriCloseAdapter = {
        async listen(fn) {
            handler = fn;
            return () => {};
        },
        async signalReady() {},
        async signalUnready() {},
        async approveAndClose() {},
    };
    return { adapter, fire: () => handler?.(), isListening: () => handler !== null };
}

describe("SyncContext auto-sync triggers", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.mocked(createTauriCloseAdapter).mockResolvedValue(null);
        vi.useRealTimers();
    });

    async function flushAsync() {
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });
    }

    function editCount(data: InMemoryDataAccess) {
        return data.syncCalls.filter((call) => call.reason === "edit").length;
    }

    it("syncs 30 s after the last local write and restarts the wait on each edit", async () => {
        const data = new SteadyDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();

        await act(async () => data.emit("local"));
        await act(async () => {
            await vi.advanceTimersByTimeAsync(29_000);
        });
        expect(editCount(data)).toBe(0);

        await act(async () => data.emit("local"));
        await act(async () => {
            await vi.advanceTimersByTimeAsync(29_000);
        });
        expect(editCount(data)).toBe(0);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        expect(editCount(data)).toBe(1);
    });

    it("syncs at the 2 min ceiling when edits keep restarting the 30 s wait and does not restart the ceiling", async () => {
        const data = new SteadyDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();

        await act(async () => data.emit("local"));
        for (let index = 0; index < 5; index += 1) {
            await act(async () => {
                await vi.advanceTimersByTimeAsync(20_000);
            });
            await act(async () => data.emit("local"));
        }
        // 100 s in, with the next 30 s wait due at 130 s.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(19_000);
        });
        expect(editCount(data)).toBe(0);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        expect(editCount(data)).toBe(1);

        // The ceiling cleared the 30 s wait that was due at 130 s; later edits
        // would start a fresh run, but none arrived.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(editCount(data)).toBe(1);
    });

    it("never schedules from sync or external writes, or from storage events", async () => {
        const data = new SteadyDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();

        await act(async () => {
            data.emit("sync");
            data.emit("external");
        });
        await act(async () => {
            window.dispatchEvent(new StorageEvent("storage", { key: stagingKey(OWNER), newValue: "{}" }));
        });

        await act(async () => {
            await vi.advanceTimersByTimeAsync(2 * 60_000);
        });
        expect(editCount(data)).toBe(0);
    });

    it("syncs every 10 min only while the document is visible", async () => {
        const data = new SteadyDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();
        const intervalCount = () => data.syncCalls.filter((call) => call.reason === "interval").length;

        await act(async () => {
            await vi.advanceTimersByTimeAsync(10 * 60_000);
        });
        expect(intervalCount()).toBe(1);

        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        await act(async () => {
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(20 * 60_000);
        });
        expect(intervalCount()).toBe(1);

        Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
        await act(async () => {
            document.dispatchEvent(new Event("visibilitychange"));
        });
        expect(data.syncCalls.some((call) => call.reason === "visibility")).toBe(true);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(10 * 60_000);
        });
        expect(intervalCount()).toBe(2);
    });

    it("syncs when the connection returns", async () => {
        const data = new SteadyDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();

        await act(async () => {
            window.dispatchEvent(new Event("online"));
        });
        expect(data.syncCalls.filter((call) => call.reason === "online")).toHaveLength(1);
    });

    it("runs exactly one follow-up after several local edits during a sync, and clears the edit timers", async () => {
        const data = new SteadyDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();

        const gate = deferred();
        data.gate = gate.promise;
        act(() => screen.getByText("sync-manual").click());
        expect(screen.getByTestId("status")).toHaveTextContent("syncing");

        await act(async () => data.emit("local"));
        await act(async () => data.emit("local"));
        await act(async () => data.emit("local"));
        expect(data.syncCalls.filter((call) => call.reason === "followup")).toHaveLength(0);

        await act(async () => {
            gate.resolve(undefined);
            await vi.advanceTimersByTimeAsync(0);
        });
        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expect(data.syncCalls.filter((call) => call.reason === "followup")).toHaveLength(1);

        // The follow-up carried those edits, so the pending 30 s and 2 min
        // timers were cleared rather than firing a separate edit sync.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(2 * 60_000);
        });
        expect(editCount(data)).toBe(0);
    });

    it("clears the after-edit timers on unmount", async () => {
        const data = new SteadyDataAccess(makeAppState());
        const view = render(wrap(data, <Probe />));
        await flushAsync();

        await act(async () => data.emit("local"));
        view.unmount();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(2 * 60_000);
        });
        expect(editCount(data)).toBe(0);
    });

    it("clears the previous owner's after-edit timers on owner change", async () => {
        const ownerA = new SteadyDataAccess(makeAppState());
        const ownerB = new SteadyDataAccess(makeAppState());
        const view = render(wrapFor("owner-a", ownerA, <Probe />));
        await flushAsync();

        await act(async () => ownerA.emit("local"));
        view.rerender(wrapFor("owner-b", ownerB, <Probe />));
        await flushAsync();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(2 * 60_000);
        });
        expect(editCount(ownerA)).toBe(0);
        expect(editCount(ownerB)).toBe(0);
    });

    it("clears the after-edit timers when the close dialog opens", async () => {
        const fake = createFakeCloseAdapter();
        vi.mocked(createTauriCloseAdapter).mockResolvedValue(fake.adapter);
        const data = new SteadyDataAccess(makeAppState());
        data.keysAfterSync = ["task:a"];
        render(wrap(data, <Probe />));
        await flushAsync();
        for (let attempt = 0; attempt < 10 && !fake.isListening(); attempt += 1) {
            await flushAsync();
        }
        expect(fake.isListening()).toBe(true);

        await act(async () => data.emit("local"));
        await act(async () => fake.fire());
        expect(screen.getByRole("dialog")).toBeInTheDocument();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(2 * 60_000);
        });
        expect(editCount(data)).toBe(0);
    });
});

describe("SyncContext lock-skipped results and timer cleanup", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.mocked(createTauriCloseAdapter).mockResolvedValue(null);
        vi.useRealTimers();
    });

    async function flushAsync() {
        await act(async () => {
            for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        });
    }

    async function fire(event: "focus" | "online") {
        await act(async () => {
            window.dispatchEvent(new Event(event));
            for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        });
    }

    function followupCount(data: InMemoryDataAccess) {
        return data.syncCalls.filter((call) => call.reason === "followup").length;
    }

    it("keeps a displayed Sync failed and does not raise the notice from a skipped result", async () => {
        const data = new ScriptedDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();
        expect(screen.getByTestId("status")).toHaveTextContent("success");

        data.modes = ["permanent"];
        await fire("focus");
        expect(screen.getByTestId("status")).toHaveTextContent("error");
        expect(screen.getByTestId("error")).toHaveTextContent("server exploded");

        // The next automatic attempt finds the lock held by another tab.
        data.modes = ["skip"];
        data.completionPendingOnSkip = true;
        await fire("focus");

        expect(data.syncCalls).toHaveLength(3);
        expect(screen.getByTestId("status")).toHaveTextContent("error");
        expect(screen.getByTestId("error-kind")).toHaveTextContent("sync");
        expect(screen.getByTestId("error")).toHaveTextContent("server exploded");
        expect(screen.getByTestId("notice")).toHaveTextContent("none");
    });

    it("does not cancel a waiting retry chain when a later trigger is skipped", async () => {
        const data = new ScriptedDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();
        expect(data.syncCalls).toHaveLength(1);

        data.modes = ["network"];
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);
        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expect(screen.getByTestId("error")).toHaveTextContent("none");

        // A second trigger gets skipped while the 5 s retry still waits.
        data.modes = ["skip"];
        await fire("focus");
        expect(data.syncCalls).toHaveLength(3);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(data.syncCalls).toHaveLength(4);
        expect(data.syncCalls[3].reason).toBe("focus");
        expect(screen.getByTestId("status")).toHaveTextContent("success");
    });

    it("restores the prior settled status for a skipped result instead of reporting success", async () => {
        const data = new ScriptedDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();
        expect(screen.getByTestId("status")).toHaveTextContent("success");

        await act(async () => {
            await data.createTask("New", 1);
        });
        expect(screen.getByTestId("status")).toHaveTextContent("idle");

        data.modes = ["skip"];
        await fire("focus");

        expect(screen.getByTestId("status")).toHaveTextContent("idle");
    });

    it("keeps the partial-success notice when an automatic failure schedules a quiet retry", async () => {
        const data = new NoticeDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();
        expect(screen.getByTestId("notice")).toHaveTextContent(PARTIAL_SUCCESS_NOTICE);

        data.syncError = networkFailure("network");
        await fire("focus");

        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expect(screen.getByTestId("error")).toHaveTextContent("none");
        expect(screen.getByTestId("notice")).toHaveTextContent(PARTIAL_SUCCESS_NOTICE);
    });

    it("clears a pending after-edit timer after a successful sync with no mid-sync write", async () => {
        const data = new SteadyDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();

        await act(async () => data.emit("local"));
        act(() => screen.getByText("sync-manual").click());
        await flushAsync();
        expect(screen.getByTestId("status")).toHaveTextContent("success");

        await act(async () => {
            await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(data.syncCalls.filter((call) => call.reason === "edit")).toHaveLength(0);
    });

    it("clears the after-edit timer armed before Take the account source of truth", async () => {
        const data = new SteadyDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();

        data.setPendingKeys(["task:a"]);
        await act(async () => {
            screen.getByText("take-account").click();
        });
        await flushAsync();

        expect(data.syncCalls.filter((call) => call.reason === "manual")).toHaveLength(1);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(data.syncCalls.filter((call) => call.reason === "edit")).toHaveLength(0);
    });

    it("does not start a follow-up after the provider unmounts mid-sync", async () => {
        const data = new SteadyDataAccess(makeAppState());
        const view = render(wrap(data, <Probe />));
        await flushAsync();

        const gate = deferred();
        data.gate = gate.promise;
        act(() => screen.getByText("sync-manual").click());
        expect(screen.getByTestId("status")).toHaveTextContent("syncing");
        await act(async () => data.emit("local"));

        view.unmount();
        await act(async () => {
            gate.resolve(undefined);
        });
        await flushAsync();

        expect(followupCount(data)).toBe(0);
    });

    it("keeps a follow-up across a cancelled close dialog and runs it exactly once on Cancel", async () => {
        const fake = createFakeCloseAdapter();
        vi.mocked(createTauriCloseAdapter).mockResolvedValue(fake.adapter);
        const data = new SteadyDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();
        for (let attempt = 0; attempt < 10 && !fake.isListening(); attempt += 1) {
            await flushAsync();
        }
        expect(fake.isListening()).toBe(true);
        data.setPendingKeys(["task:a"]);

        const gate = deferred();
        data.gate = gate.promise;
        act(() => screen.getByText("sync-manual").click());
        expect(screen.getByTestId("status")).toHaveTextContent("syncing");
        await act(async () => data.emit("local"));

        await act(async () => fake.fire());
        expect(screen.getByRole("dialog")).toBeInTheDocument();

        await act(async () => {
            gate.resolve(undefined);
        });
        await flushAsync();
        expect(followupCount(data)).toBe(0);

        await act(async () => {
            screen.getByText("Cancel").click();
        });
        await flushAsync();
        expect(followupCount(data)).toBe(1);
    });
});

type SyncHandler = (options: SyncOptions) => void | Promise<void>;

/** A data layer whose behaviour the test swaps between steps. */
function retryData(options: InMemoryDataAccessOptions = {}) {
    let handler: SyncHandler = () => undefined;
    const data = new InMemoryDataAccess(makeAppState(), {
        ...options,
        onSync: (call) => handler(call),
    });
    return {
        data,
        behave(next: SyncHandler) {
            handler = next;
        },
    };
}

function networkFailure(kind: "network" | "timeout", message = "network down"): DataAccessNetworkError {
    return new DataAccessNetworkError(kind, message);
}

describe("SyncContext quiet retries and offline status", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.mocked(createTauriCloseAdapter).mockResolvedValue(null);
        vi.useRealTimers();
    });

    async function settle() {
        await act(async () => {
            for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        });
    }

    async function fire(event: "focus" | "online") {
        await act(async () => {
            window.dispatchEvent(new Event(event));
            for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        });
    }

    async function syncManually() {
        await act(async () => {
            screen.getByText("sync-manual").click();
            for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        });
    }

    async function advance(ms: number) {
        await act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
        });
    }

    function expectQuiet() {
        expect(screen.getByTestId("error")).toHaveTextContent("none");
        expect(screen.getByTestId("error-kind")).toHaveTextContent("none");
    }

    it("retries a brief automatic failure at 5 s, 30 s and 2 min quietly, then shows Sync failed", async () => {
        const { data, behave } = retryData();
        render(wrap(data, <Probe />));
        await settle();
        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expect(data.syncCalls).toHaveLength(1);

        behave(() => {
            throw networkFailure("network");
        });
        await fire("focus");
        // The failed attempt left the previous success on the bar: no error yet.
        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expectQuiet();
        expect(data.syncCalls).toHaveLength(2);

        await advance(4_999);
        expect(data.syncCalls).toHaveLength(2);
        await advance(1);
        expect(data.syncCalls).toHaveLength(3);
        expectQuiet();
        expect(screen.getByTestId("status")).toHaveTextContent("success");

        await advance(29_999);
        expect(data.syncCalls).toHaveLength(3);
        await advance(1);
        expect(data.syncCalls).toHaveLength(4);
        expectQuiet();

        await advance(119_999);
        expect(data.syncCalls).toHaveLength(4);
        await advance(1);
        expect(data.syncCalls).toHaveLength(5);

        // The retries ran out: the existing failure text appears and stays.
        expect(screen.getByTestId("status")).toHaveTextContent("error");
        expect(screen.getByTestId("error")).toHaveTextContent("network down");
        expect(screen.getByTestId("error-kind")).toHaveTextContent("sync");
        expect(data.syncCalls.slice(2).every((call) => call.reason === "focus")).toBe(true);
    });

    it("ends the chain with no error ever shown when a retry succeeds", async () => {
        const { data, behave } = retryData();
        render(wrap(data, <Probe />));
        await settle();

        let failures = 0;
        behave(() => {
            failures += 1;
            if (failures === 1) throw networkFailure("timeout", "request timed out");
        });
        await fire("focus");
        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expectQuiet();

        await advance(5_000);
        expect(data.syncCalls).toHaveLength(3);
        expect(data.syncCalls[2].reason).toBe("focus");
        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expectQuiet();

        // The chain is over: nothing else fires later.
        await advance(2 * 60_000 + 35_000);
        expect(data.syncCalls).toHaveLength(3);
        expectQuiet();
    });

    it("shows the muted offline status on an offline failure, never retries, and clears it on reconnect", async () => {
        const { data, behave } = retryData();
        render(wrap(data, <Probe />));
        await settle();

        behave(() => {
            throw networkFailure("network", "network down");
        });
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);

        behave(() => {
            throw new DataAccessNetworkError("offline", "you are offline");
        });
        // A retry comes due and fails offline while the connection is gone.
        await advance(5_000);
        expect(data.syncCalls).toHaveLength(3);
        expect(screen.getByTestId("status")).toHaveTextContent("offline");
        expectQuiet();

        // No retries happen while offline.
        await advance(2 * 60_000);
        expect(data.syncCalls).toHaveLength(3);

        behave(() => undefined);
        await fire("online");
        expect(data.syncCalls).toHaveLength(4);
        expect(data.syncCalls[3].reason).toBe("online");
        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expectQuiet();
    });

    it("treats an offline failure from a manual sync as offline, not Sync failed", async () => {
        const { data, behave } = retryData();
        render(wrap(data, <Probe />));
        await settle();

        behave(() => {
            throw new DataAccessNetworkError("offline", "you are offline");
        });
        await syncManually();

        expect(screen.getByTestId("status")).toHaveTextContent("offline");
        expectQuiet();
        await advance(2 * 60_000);
        expect(data.syncCalls).toHaveLength(2);
    });

    it("shows a manual brief failure immediately with no retry", async () => {
        const { data, behave } = retryData();
        render(wrap(data, <Probe />));
        await settle();

        behave(() => {
            throw networkFailure("network");
        });
        await syncManually();

        expect(screen.getByTestId("status")).toHaveTextContent("error");
        expect(screen.getByTestId("error")).toHaveTextContent("network down");
        expect(data.syncCalls).toHaveLength(2);

        await advance(2 * 60_000);
        expect(data.syncCalls).toHaveLength(2);
    });

    it("cancels a scheduled retry when a manual sync runs now", async () => {
        const { data, behave } = retryData();
        render(wrap(data, <Probe />));
        await settle();

        let failures = 0;
        behave(() => {
            failures += 1;
            if (failures === 1) throw networkFailure("network");
        });
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);

        await syncManually();
        expect(data.syncCalls).toHaveLength(3);
        expect(data.syncCalls[2].reason).toBe("manual");
        expect(screen.getByTestId("status")).toHaveTextContent("success");

        // The waiting 5 s retry was cancelled, so no fourth attempt arrives.
        await advance(2 * 60_000);
        expect(data.syncCalls).toHaveLength(3);
    });

    it("shows a permanent error immediately, cancels the chain, and keeps the text until a success", async () => {
        const { data, behave } = retryData();
        render(wrap(data, <Probe />));
        await settle();

        behave(() => {
            throw networkFailure("network");
        });
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);
        expectQuiet();

        behave(() => {
            throw new Error("server exploded");
        });
        await fire("focus");
        expect(data.syncCalls).toHaveLength(3);
        expect(screen.getByTestId("status")).toHaveTextContent("error");
        expect(screen.getByTestId("error")).toHaveTextContent("server exploded");

        // The waiting retry was cancelled; a later brief failure cannot hide
        // the displayed failure behind fresh quiet retries.
        await advance(2 * 60_000);
        expect(data.syncCalls).toHaveLength(3);
        behave(() => {
            throw networkFailure("network");
        });
        await fire("focus");
        expect(data.syncCalls).toHaveLength(4);
        expect(screen.getByTestId("status")).toHaveTextContent("error");
        expect(screen.getByTestId("error")).toHaveTextContent("network down");
        await advance(2 * 60_000);
        expect(data.syncCalls).toHaveLength(4);

        behave(() => undefined);
        await syncManually();
        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expectQuiet();
    });

    it("does not start a second chain when another automatic trigger fails while a retry waits", async () => {
        const { data, behave } = retryData();
        render(wrap(data, <Probe />));
        await settle();

        behave(() => {
            throw networkFailure("network");
        });
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);

        await advance(1_000);
        await fire("focus");
        expect(data.syncCalls).toHaveLength(3);

        // Only the one chain's retry runs at 5 s; a second chain would double it.
        await advance(4_000);
        expect(data.syncCalls).toHaveLength(4);
        await advance(30_000);
        expect(data.syncCalls).toHaveLength(5);
        await advance(2 * 60_000);
        expect(data.syncCalls).toHaveLength(6);
        expect(screen.getByTestId("status")).toHaveTextContent("error");
    });

    it("shows offline without calling sync when a retry comes due while the browser is offline", async () => {
        const { data, behave } = retryData();
        render(wrap(data, <Probe />));
        await settle();

        behave(() => {
            throw networkFailure("network");
        });
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);

        Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
        try {
            await advance(5_000);
        } finally {
            delete (navigator as unknown as { onLine?: boolean }).onLine;
        }

        expect(data.syncCalls).toHaveLength(2);
        expect(screen.getByTestId("status")).toHaveTextContent("offline");
        expectQuiet();
    });

    it("suppresses the watchdog text while a retry is scheduled", async () => {
        const { data, behave } = retryData();
        render(wrap(data, <Probe />));
        await settle();

        behave(() => {
            throw networkFailure("network");
        });
        await fire("focus");          // fails, 5 s retry
        await advance(5_000);         // fails, 30 s retry
        await advance(30_000);        // fails, 2 min retry
        expect(data.syncCalls).toHaveLength(4);

        // An overlapping automatic attempt hangs while the 2 min retry waits.
        const gate = deferred();
        behave(() => gate.promise);
        await fire("focus");
        expect(screen.getByTestId("status")).toHaveTextContent("syncing");

        await advance(60_000);
        expect(screen.getByTestId("status")).toHaveTextContent("syncing");
        expectQuiet();

        await act(async () => {
            gate.resolve(undefined);
        });
        await settle();
        expect(screen.getByTestId("status")).toHaveTextContent("success");
    });

    it("shows the watchdog text when no retry is scheduled", async () => {
        const gate = deferred();
        const data = new InMemoryDataAccess(makeAppState(), { onSync: () => gate.promise });
        render(wrap(data, <Probe />));
        expect(screen.getByTestId("status")).toHaveTextContent("syncing");

        await advance(60_000);
        expect(screen.getByTestId("status")).toHaveTextContent("error");
        expect(screen.getByTestId("error")).toHaveTextContent("Sync timed out");

        await act(async () => {
            gate.resolve(undefined);
        });
        await settle();
    });

    it("clears a scheduled retry on unmount", async () => {
        const { data, behave } = retryData();
        const view = render(wrap(data, <Probe />));
        await settle();

        behave(() => {
            throw networkFailure("network");
        });
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);

        view.unmount();
        await advance(2 * 60_000);
        expect(data.syncCalls).toHaveLength(2);
    });

    it("clears the previous owner's scheduled retry on owner change", async () => {
        const ownerA = retryData();
        const ownerB = retryData();
        const view = render(wrapFor("owner-a", ownerA.data, <Probe />));
        await settle();

        ownerA.behave(() => {
            throw networkFailure("network");
        });
        await fire("focus");
        expect(ownerA.data.syncCalls).toHaveLength(2);

        view.rerender(wrapFor("owner-b", ownerB.data, <Probe />));
        await settle();
        expect(ownerB.data.syncCalls).toHaveLength(1);

        await advance(2 * 60_000);
        expect(ownerA.data.syncCalls).toHaveLength(2);
        expect(ownerB.data.syncCalls).toHaveLength(1);
    });

    it("clears a scheduled retry when the close dialog opens", async () => {
        const fake = createFakeCloseAdapter();
        vi.mocked(createTauriCloseAdapter).mockResolvedValue(fake.adapter);
        const { data, behave } = retryData({ pendingAfterSync: 1 });
        render(wrap(data, <Probe />));
        await settle();
        for (let attempt = 0; attempt < 10 && !fake.isListening(); attempt += 1) {
            await settle();
        }
        expect(fake.isListening()).toBe(true);

        behave(() => {
            throw networkFailure("network");
        });
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);

        await act(async () => {
            fake.fire();
        });
        expect(screen.getByRole("dialog")).toBeInTheDocument();

        await advance(2 * 60_000);
        expect(data.syncCalls).toHaveLength(2);
    });
});

/**
 * A steady fake that can replay the coordinator's lock-skipped result: no
 * server visit happened, so the result carries `skipped: true` and the current
 * staged count.
 */
class SkippingDataAccess extends SteadyDataAccess {
    skip = false;

    override async sync(options: SyncOptions): Promise<SyncResult> {
        if (!this.skip) return super.sync(options);
        this.syncCalls.push(options);
        return {
            state: this.store.state,
            pmState: this.store.pmState,
            pendingCount: this.pendingCount(),
            initialized: true,
            unsynced: [],
            completionPending: false,
            skipped: true,
        };
    }
}

/** Every sync sees a local write, so each attempt owes another follow-up. */
class EditingDuringSyncDataAccess extends SteadyDataAccess {
    override async sync(options: SyncOptions): Promise<SyncResult> {
        this.emit("local");
        return super.sync(options);
    }
}

describe("SyncContext review follow-ups", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.mocked(createTauriCloseAdapter).mockResolvedValue(null);
        vi.useRealTimers();
    });

    async function flushAsync() {
        await act(async () => {
            for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
        });
    }

    async function fire(event: "focus" | "online" | "pagehide") {
        await act(async () => {
            window.dispatchEvent(new Event(event));
            for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        });
    }

    async function advance(ms: number) {
        await act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
        });
    }

    function editCount(data: InMemoryDataAccess) {
        return data.syncCalls.filter((call) => call.reason === "edit").length;
    }

    function followupCount(data: InMemoryDataAccess) {
        return data.syncCalls.filter((call) => call.reason === "followup").length;
    }

    /** Renders with a working fake close adapter and waits for its listener. */
    async function renderListening(data: InMemoryDataAccess) {
        const fake = createFakeCloseAdapter();
        vi.mocked(createTauriCloseAdapter).mockResolvedValue(fake.adapter);
        render(wrap(data, <Probe />));
        await flushAsync();
        for (let attempt = 0; attempt < 10 && !fake.isListening(); attempt += 1) {
            await flushAsync();
        }
        expect(fake.isListening()).toBe(true);
        return fake;
    }

    it("re-arms the 30 s edit wait when an edit-triggered sync is skipped with pending work", async () => {
        const data = new SkippingDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();

        data.setPendingKeys(["task:a"]);
        await act(async () => data.emit("local"));
        data.skip = true;
        await advance(30_000);
        expect(editCount(data)).toBe(1);

        // The skipped attempt made no server visit. The pending edit gets
        // another 30 s wait instead of waiting for the 10-minute interval.
        data.skip = false;
        await advance(30_000);
        expect(editCount(data)).toBe(2);
        expect(screen.getByTestId("pending")).toHaveTextContent("0");
    });

    it("arms no timer when a skipped sync leaves nothing pending", async () => {
        const data = new SkippingDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();
        expect(data.syncCalls).toHaveLength(1);

        data.skip = true;
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);
        expect(screen.getByTestId("status")).toHaveTextContent("success");

        await advance(2 * 60_000);
        expect(data.syncCalls).toHaveLength(2);
    });

    it("keeps a waiting retry chain moving when its retry is skipped", async () => {
        const data = new SkippingDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();

        data.syncError = networkFailure("network");
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);

        data.syncError = null;
        data.skip = true;
        await advance(5_000);
        expect(data.syncCalls).toHaveLength(3);

        // The chain's next retry still runs instead of stalling forever.
        data.skip = false;
        await advance(30_000);
        expect(data.syncCalls).toHaveLength(4);
        expect(screen.getByTestId("status")).toHaveTextContent("success");
    });

    it("does not arm a retry when the provider unmounts during a failing sync", async () => {
        const data = new SteadyDataAccess(makeAppState());
        const view = render(wrap(data, <Probe />));
        await flushAsync();
        expect(data.syncCalls).toHaveLength(1);

        const gate = deferred();
        data.gate = gate.promise;
        data.syncError = networkFailure("network");
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);

        view.unmount();
        await act(async () => {
            gate.resolve(undefined);
            await Promise.resolve();
        });
        await flushAsync();

        await advance(2 * 60_000);
        expect(data.syncCalls).toHaveLength(2);
    });

    it("does not show the previous owner's failure on the new owner's bar", async () => {
        const gate = deferred();
        const ownerA = new SteadyDataAccess(makeAppState());
        const ownerB = new SteadyDataAccess(makeAppState());
        const view = render(wrapFor("owner-a", ownerA, <Probe />));
        await flushAsync();
        expect(ownerA.syncCalls).toHaveLength(1);

        ownerA.gate = gate.promise;
        ownerA.syncError = networkFailure("network");
        act(() => screen.getByText("sync-manual").click());
        expect(screen.getByTestId("status")).toHaveTextContent("syncing");

        view.rerender(wrapFor("owner-b", ownerB, <Probe />));
        await flushAsync();
        expect(ownerB.syncCalls).toHaveLength(1);
        expect(screen.getByTestId("status")).toHaveTextContent("success");

        await act(async () => {
            gate.resolve(undefined);
            await Promise.resolve();
        });
        await flushAsync();

        expect(screen.getByTestId("status")).toHaveTextContent("success");
        expect(screen.getByTestId("error")).toHaveTextContent("none");
        expect(screen.getByTestId("error-kind")).toHaveTextContent("none");

        await advance(2 * 60_000);
        expect(ownerB.syncCalls).toHaveLength(1);
    });

    it("keeps a displayed Sync failed after a skipped best-effort pagehide result", async () => {
        const data = new SkippingDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();

        data.syncError = new Error("server exploded");
        await fire("focus");
        expect(screen.getByTestId("status")).toHaveTextContent("error");

        data.syncError = null;
        data.skip = true;
        await fire("pagehide");
        expect(data.syncCalls[data.syncCalls.length - 1]).toEqual({ reason: "pagehide", bestEffort: true });
        expect(screen.getByTestId("status")).toHaveTextContent("error");
        expect(screen.getByTestId("error")).toHaveTextContent("server exploded");
    });

    it("keeps a waiting retry chain after a skipped best-effort pagehide result", async () => {
        const data = new SkippingDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();

        data.syncError = networkFailure("network");
        await fire("focus");
        expect(data.syncCalls).toHaveLength(2);

        data.syncError = null;
        data.skip = true;
        await fire("pagehide");
        expect(data.syncCalls).toHaveLength(3);

        data.skip = false;
        await advance(5_000);
        expect(data.syncCalls).toHaveLength(4);
        expect(screen.getByTestId("status")).toHaveTextContent("success");
    });

    it("arms the 30 s edit wait on Cancel when edits stayed pending and no follow-up is owed", async () => {
        const data = new SteadyDataAccess(makeAppState());
        data.keysAfterSync = ["task:a"];
        const fake = await renderListening(data);
        expect(screen.getByTestId("pending")).toHaveTextContent("1");

        await act(async () => fake.fire());
        expect(screen.getByRole("dialog")).toBeInTheDocument();

        // A local edit while the dialog is open cannot arm its own wait; Cancel
        // must start one or the edit waits for the 10-minute interval.
        await act(async () => {
            data.setPendingKeys(["task:a", "task:b"]);
            data.emit("local");
        });
        expect(screen.getByTestId("pending")).toHaveTextContent("2");

        await act(async () => {
            screen.getByText("Cancel").click();
        });
        await flushAsync();
        expect(screen.queryByRole("dialog")).toBeNull();

        await advance(30_000);
        expect(editCount(data)).toBe(1);
    });

    it("caps consecutive follow-ups at three and falls back to the 30 s edit wait", async () => {
        const data = new EditingDuringSyncDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await flushAsync();
        // The mount-time bootstrap runs before the store subscription exists, so
        // start the chain from a trigger after it.
        expect(followupCount(data)).toBe(0);

        await fire("focus");
        for (let round = 0; round < 10; round += 1) await flushAsync();

        expect(followupCount(data)).toBe(3);

        await advance(29_000);
        expect(followupCount(data)).toBe(3);
        expect(editCount(data)).toBe(0);

        await advance(1_000);
        expect(editCount(data)).toBe(1);
    });
});

describe("SyncContext Behind check and edit lock (#296)", () => {
    const LAST_PULL = "2026-01-01T00:00:00.000000Z";
    const ACCOUNT_CHANGE = "2026-01-08T00:00:00.000000Z";
    const SUPERSEDED = {
        key: "task:t1", entity: "task", id: "t1",
        localValue: { kind: "value" as const, value: { name: "Mine" } },
        accountValue: { kind: "value" as const, value: { name: "Theirs" } },
        supersededAt: "2026-01-08T00:00:01.000000Z",
    };

    /** Records every lock value the provider published, in order. */
    function BehindProbe({ seen }: { seen?: boolean[] }) {
        const ctx = useSync();
        seen?.push(ctx.lockActive);
        return (
            <div>
                <div data-testid="behind">{ctx.isBehind ? "yes" : "no"}</div>
                <div data-testid="behind-since">{ctx.behindSince ?? "none"}</div>
                <div data-testid="lock">{ctx.lockActive ? "on" : "off"}</div>
                <div data-testid="may-be-behind">{ctx.mayBeBehind ? "yes" : "no"}</div>
                <div data-testid="status">{ctx.status}</div>
                <div data-testid="superseded">{ctx.supersededChanges.length}</div>
                <div data-testid="superseded-notice">{ctx.showSupersededNotice ? "yes" : "no"}</div>
                <button onClick={ctx.dismissSupersededNotice}>dismiss-superseded</button>
            </div>
        );
    }

    it("reads the marker before the full sync on mount and locks a Behind Surface until the pull lands", async () => {
        const order: string[] = [];
        const gate = deferred();
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: async () => {
                order.push("sync");
                await gate.promise;
            },
        });
        data.setAccountSyncState({ lastPulledAt: LAST_PULL, accountLastChangedAt: ACCOUNT_CHANGE });
        const read = data.fetchAccountLastChangedAt.bind(data);
        vi.spyOn(data, "fetchAccountLastChangedAt").mockImplementation(async () => {
            order.push("marker");
            return read();
        });

        render(wrap(data, <BehindProbe />));

        await waitFor(() => expect(screen.getByTestId("lock")).toHaveTextContent("on"));
        expect(screen.getByTestId("behind")).toHaveTextContent("yes");
        expect(screen.getByTestId("behind-since")).toHaveTextContent(LAST_PULL);
        expect(order).toEqual(["marker", "sync"]);
        expect(data.accountMarkerReads).toBe(1);

        await act(async () => gate.resolve());
        await waitFor(() => expect(screen.getByTestId("lock")).toHaveTextContent("off"));
        expect(screen.getByTestId("behind")).toHaveTextContent("no");
        expect(screen.getByTestId("may-be-behind")).toHaveTextContent("no");
        expect(screen.getByTestId("status")).toHaveTextContent("success");
    });

    it("lifts the lock at once when the Behind pull fails and says the Surface may be behind", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: async () => {
                throw new Error("server said no");
            },
        });
        data.setAccountSyncState({ lastPulledAt: LAST_PULL, accountLastChangedAt: ACCOUNT_CHANGE });

        render(wrap(data, <BehindProbe />));

        await waitFor(() => expect(screen.getByTestId("may-be-behind")).toHaveTextContent("yes"));
        expect(screen.getByTestId("lock")).toHaveTextContent("off");
        expect(screen.getByTestId("status")).toHaveTextContent("error");
    });

    it("keeps the lock off and the quiet retry rules when a Behind pull fails briefly", async () => {
        let attempts = 0;
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: async () => {
                if (attempts++ === 0) throw new DataAccessNetworkError("network", "dropped");
            },
        });
        data.setAccountSyncState({ lastPulledAt: LAST_PULL, accountLastChangedAt: ACCOUNT_CHANGE });

        render(wrap(data, <BehindProbe />));

        await waitFor(() => expect(screen.getByTestId("may-be-behind")).toHaveTextContent("yes"));
        expect(screen.getByTestId("lock")).toHaveTextContent("off");
        // Quiet: the brief failure is retried by Auto-sync, not shown as "Sync failed".
        expect(screen.getByTestId("status")).not.toHaveTextContent("error");
        // A later successful sync clears it.
        act(() => window.dispatchEvent(new Event("online")));
        await waitFor(() => expect(screen.getByTestId("may-be-behind")).toHaveTextContent("no"));
        expect(screen.getByTestId("behind")).toHaveTextContent("no");
    });

    it("never locks a current Surface on ordinary Auto-sync, or a Surface syncing for the first time", async () => {
        const seen: boolean[] = [];
        const data = new InMemoryDataAccess(makeAppState(), {});
        // First sync after sign-in: no last pull time, so no marker read and no lock.
        data.setAccountSyncState({ lastPulledAt: null, accountLastChangedAt: ACCOUNT_CHANGE });
        render(wrap(data, <BehindProbe seen={seen} />));
        await waitFor(() => expect(data.syncCalls.some((call) => call.reason === "bootstrap")).toBe(true));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(data.accountMarkerReads).toBe(0);

        // Now current: the last pull caught up to the marker.
        act(() => window.dispatchEvent(new Event("focus")));
        await waitFor(() => expect(data.syncCalls.some((call) => call.reason === "focus")).toBe(true));
        expect(data.accountMarkerReads).toBe(1);
        await data.createTask("Edited", 1);
        act(() => window.dispatchEvent(new Event("online")));
        await waitFor(() => expect(data.syncCalls.some((call) => call.reason === "online")).toBe(true));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));

        expect(seen.every((locked) => !locked)).toBe(true);
        expect(screen.getByTestId("behind")).toHaveTextContent("no");
    });

    it("runs the check on focus and visibility only, never on pagehide or online", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {});
        data.setAccountSyncState({ lastPulledAt: ACCOUNT_CHANGE, accountLastChangedAt: ACCOUNT_CHANGE });
        render(wrap(data, <BehindProbe />));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        const afterMount = data.accountMarkerReads;
        expect(afterMount).toBe(1);

        act(() => window.dispatchEvent(new Event("pagehide")));
        act(() => window.dispatchEvent(new Event("online")));
        await waitFor(() => expect(data.syncCalls.some((call) => call.reason === "online")).toBe(true));
        expect(data.accountMarkerReads).toBe(afterMount);

        Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
        act(() => document.dispatchEvent(new Event("visibilitychange")));
        await waitFor(() => expect(data.accountMarkerReads).toBe(afterMount + 1));
        act(() => window.dispatchEvent(new Event("focus")));
        await waitFor(() => expect(data.accountMarkerReads).toBe(afterMount + 2));
    });

    it("treats a marker that cannot be read as not behind and runs the ordinary sync", async () => {
        const seen: boolean[] = [];
        const data = new InMemoryDataAccess(makeAppState(), {});
        data.setAccountSyncState({ lastPulledAt: LAST_PULL, accountLastChangedAt: ACCOUNT_CHANGE });
        vi.spyOn(data, "fetchAccountLastChangedAt").mockRejectedValue(new DataAccessNetworkError("offline", "offline"));

        render(wrap(data, <BehindProbe seen={seen} />));

        await waitFor(() => expect(data.syncCalls.some((call) => call.reason === "bootstrap")).toBe(true));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(seen.every((locked) => !locked)).toBe(true);
        expect(screen.getByTestId("behind")).toHaveTextContent("no");
    });

    it("shows the superseded notice only for a non-empty journal and its Dismiss discards nothing", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {});
        render(wrap(data, <BehindProbe />));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(screen.getByTestId("superseded-notice")).toHaveTextContent("no");

        act(() => data.setAccountSyncState({ supersededChanges: [SUPERSEDED] }));
        await waitFor(() => expect(screen.getByTestId("superseded-notice")).toHaveTextContent("yes"));
        expect(screen.getByTestId("superseded")).toHaveTextContent("1");

        act(() => screen.getByText("dismiss-superseded").click());
        expect(screen.getByTestId("superseded-notice")).toHaveTextContent("no");
        expect(screen.getByTestId("superseded")).toHaveTextContent("1");
        expect(data.supersededChanges()).toHaveLength(1);
        expect(data.pendingCount()).toBe(0);

        // A newer loss brings the notice back.
        act(() => data.setAccountSyncState({
            supersededChanges: [SUPERSEDED, { ...SUPERSEDED, key: "settings", entity: "settings", id: null }],
        }));
        await waitFor(() => expect(screen.getByTestId("superseded-notice")).toHaveTextContent("yes"));
    });
});

describe("SyncContext Take the account source of truth and Review (#297)", () => {
    const LOCAL_PULL = "2026-01-01T00:00:00.000000Z";
    const NOW = new Date("2026-02-01T00:00:00.000Z");
    const NOW_TEXT = "2026-02-01T00:00:00.000Z";
    const SUPERSEDED = {
        key: "task:t1", entity: "task", id: "t1",
        localValue: { kind: "value" as const, value: { name: "Local" } },
        accountValue: { kind: "deleted" as const, deletedAt: null },
        supersededAt: "2026-01-08T00:00:01.000000Z",
    };

    function task(id: string, name: string) {
        return {
            id, name, target_pomodoros: 1, completed_pomodoros: 0,
            created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false,
        };
    }

    it("reports a discard error without starting a pull or losing staged changes", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        await act(async () => {
            await data.createTask("Pending", 1);
            data.setAccountSyncState({ lastPulledAt: LOCAL_PULL, supersededChanges: [SUPERSEDED] });
        });
        vi.spyOn(data, "discardPendingChanges").mockRejectedValueOnce(new Error("Storage full"));
        act(() => screen.getByText("take-account").click());

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("error"));
        expect(screen.getByTestId("error-kind")).toHaveTextContent("sync");
        expect(screen.getByTestId("error")).toHaveTextContent("Storage full");
        expect(screen.getByTestId("pending")).toHaveTextContent("1");
        expect(screen.getByTestId("superseded")).toHaveTextContent("1");
        expect(data.supersededChanges()).toEqual([SUPERSEDED]);
        expect(data.syncCalls.some((call) => call.reason === "manual")).toBe(false);
    });

    it("clears staged changes and journal, pulls manual with zero pending, advances lastPulledAt, and pushes no local value", async () => {
        let taking = false;
        const observed = {
            pendingAtPull: -1,
            stateAtPull: null as ReturnType<typeof makeAppState> | null,
        };
        const data = new InMemoryDataAccess(makeAppState({ tasks: { base: task("base", "Base") } }), {
            now: () => NOW,
            onSync: async (options) => {
                if (taking && options.reason === "manual") {
                    observed.pendingAtPull = data.pendingCount();
                    observed.stateAtPull = structuredClone(data.store.state);
                    data.store.state = {
                        ...data.store.state,
                        tasks: { ...data.store.state.tasks, account: task("account", "Account") },
                    };
                }
            },
        });
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));

        let local!: { value: { id: string } };
        await act(async () => {
            local = await data.createTask("Local", 1);
            data.setAccountSyncState({
                lastPulledAt: LOCAL_PULL,
                supersededChanges: [{ ...SUPERSEDED, key: `task:${local.value.id}`, id: local.value.id }],
            });
        });
        await waitFor(() => expect(screen.getByTestId("superseded")).toHaveTextContent("1"));
        expect(screen.getByTestId("pending")).toHaveTextContent("1");

        taking = true;
        act(() => screen.getByText("take-account").click());

        await waitFor(() => expect(data.syncCalls.filter((call) => call.reason === "manual")).toHaveLength(1));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        expect(observed.pendingAtPull).toBe(0);
        expect(observed.stateAtPull).not.toBeNull();
        const stateAtPull = observed.stateAtPull as ReturnType<typeof makeAppState>;
        expect(stateAtPull.tasks[local.value.id]).toBeUndefined();
        expect(stateAtPull.tasks.base?.name).toBe("Base");
        expect(data.pendingCount()).toBe(0);
        expect(data.supersededChanges()).toEqual([]);
        expect(screen.getByTestId("superseded")).toHaveTextContent("0");
        expect(data.lastPulledAt()).toBe(NOW_TEXT);
        expect(data.store.state.tasks.account?.name).toBe("Account");
        expect(data.syncCalls.filter((call) => call.reason === "manual")).toHaveLength(1);
        expect(screen.getByTestId("lock")).toHaveTextContent("off");
    });

    it("keeps lastPulledAt and discarded values gone when the pull after Take fails", async () => {
        let failing = false;
        const data = new InMemoryDataAccess(makeAppState({ tasks: { base: task("base", "Base") } }), {
            now: () => NOW,
            onSync: async (options) => {
                if (failing && options.reason === "manual") throw new Error("pull failed");
            },
        });
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));

        let local!: { value: { id: string } };
        await act(async () => {
            local = await data.createTask("Local", 1);
            data.setAccountSyncState({
                lastPulledAt: LOCAL_PULL,
                supersededChanges: [{ ...SUPERSEDED, key: `task:${local.value.id}`, id: local.value.id }],
            });
        });
        await waitFor(() => expect(screen.getByTestId("superseded")).toHaveTextContent("1"));

        failing = true;
        act(() => screen.getByText("take-account").click());

        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("error"));
        expect(screen.getByTestId("error")).toHaveTextContent("pull failed");
        expect(data.lastPulledAt()).toBe(LOCAL_PULL);
        expect(data.store.state.tasks[local.value.id]).toBeUndefined();
        expect(data.store.state.tasks.base?.name).toBe("Base");
        expect(data.pendingCount()).toBe(0);
        expect(data.supersededChanges()).toEqual([]);
        expect(screen.getByTestId("lock")).toHaveTextContent("off");
    });

    it("resolves one review entry while preserving the remaining journal and staged values", async () => {
        const data = new InMemoryDataAccess(makeAppState(), { now: () => NOW });
        render(wrap(data, <Probe />));
        await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("success"));
        let second!: { value: { id: string } };
        await act(async () => {
            await data.createTask("First", 1);
            await data.createTask("Second", 1);
            second = await data.createTask("Third", 1);
        });
        const entries = [
            { ...SUPERSEDED, key: "task:first", id: "first" },
            { ...SUPERSEDED, key: `task:${second.value.id}`, id: second.value.id },
        ];
        act(() => data.setAccountSyncState({ supersededChanges: entries }));
        await waitFor(() => expect(screen.getByTestId("superseded")).toHaveTextContent("2"));

        await act(async () => {
            await data.resolveSupersededChange("task:first", "use-account");
        });
        expect(data.supersededChanges().map((entry) => entry.key)).toEqual([`task:${second.value.id}`]);
        expect(data.store.state.tasks[second.value.id]?.name).toBe("Third");
        expect(data.pendingCount()).toBe(3);

        await act(async () => {
            await data.resolveSupersededChange(`task:${second.value.id}`, "keep-mine");
        });
        expect(data.supersededChanges()).toEqual([]);
        expect(data.store.state.tasks[second.value.id]?.name).toBe("Local");
        expect(data.pendingCount()).toBe(4);
    });
});
