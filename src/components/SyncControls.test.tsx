import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { behindText, supersededNoticeText, SyncControls, UnsyncedBanner, UNSYNCED_DETAILS_ID } from "./SyncControls";
import { SyncProvider, MAY_BE_BEHIND_TEXT, OFFLINE_STATUS_TEXT, UPDATING_TO_ACCOUNT_TEXT } from "../state/SyncContext";
import { DataProvider } from "../state/DataContext";
import { TauriCloseProvider } from "../state/TauriCloseContext";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import { StagingStorageError } from "../lib/data/staging/types";
import { DataAccessAuthError, DataAccessNetworkError, type SyncOptions, type SyncResult } from "../lib/data/DataAccess";
import { makeAppState } from "../test/mockTauri";
import { isTauri } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn() }));

const OWNER = "owner-1";

/** A Surface that has never completed its first sync. */
class UninitializedDataAccess extends InMemoryDataAccess {
    override isInitialized(): boolean {
        return false;
    }

    override async sync(options: SyncOptions): Promise<SyncResult> {
        return { ...(await super.sync(options)), initialized: false };
    }
}

/** A fake whose upload succeeds but whose timer-completion step still failed. */
class CompletionPendingDataAccess extends InMemoryDataAccess {
    override async sync(options: SyncOptions): Promise<SyncResult> {
        return { ...(await super.sync(options)), completionPending: true };
    }
}

const PARTIAL_NOTICE = "Synced. A finished Work period couldn't be confirmed yet and will retry.";

function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

function wrap(data: InMemoryDataAccess, children: React.ReactNode) {
    return (
        <TauriCloseProvider>
            <DataProvider dataAccess={data}><SyncProvider ownerId={OWNER}>{children}</SyncProvider></DataProvider>
        </TauriCloseProvider>
    );
}

beforeEach(() => {
    vi.mocked(isTauri).mockReset();
    vi.mocked(isTauri).mockReturnValue(false);
});

describe("SyncControls", () => {
    it("calls sync({ reason: \"manual\" }) when clicked", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));
        const button = screen.getByRole("button", { name: /sync data/i });
        act(() => button.click());
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "manual")).toBe(true));
    });

    it("holds the pending badge steady while syncing and adds a local edit (#247)", async () => {
        const gate = deferred();
        const data = new InMemoryDataAccess(makeAppState(), { onSync: () => gate.promise });
        await data.createTask("Pending", 1);
        render(wrap(data, <SyncControls />));
        const button = screen.getByRole("button", { name: /sync data/i });
        expect(screen.getByTestId("pending-badge")).toHaveTextContent("1");
        expect(button).toBeDisabled();

        // The badge keeps its pre-sync value and grows only for the new edit.
        await act(async () => {
            await data.createTask("During sync", 1);
        });
        expect(screen.getByTestId("pending-badge")).toHaveTextContent("2");
        expect(button).toBeDisabled();

        await act(async () => {
            gate.resolve(undefined);
        });
        await waitFor(() => expect(button).not.toBeDisabled());
        expect(screen.queryByTestId("pending-badge")).not.toBeInTheDocument();
    });

    it("shows the success live-region text after a clean sync", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));
    });

    it("shows no badge number and 'Not synced yet' before the first sync", async () => {
        const data = new UninitializedDataAccess(makeAppState());
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Not synced yet"));
        expect(screen.queryByTestId("pending-badge")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Delete Changes" })).not.toBeInTheDocument();

        await act(async () => {
            await data.createTask("Pending", 1);
        });
        expect(screen.queryByTestId("pending-badge")).not.toBeInTheDocument();
        expect(screen.getByTestId("sync-status")).toHaveTextContent("Not synced yet");
        expect(screen.queryByRole("button", { name: "Delete Changes" })).not.toBeInTheDocument();
    });

    it("shows an ordinary sync error without implying data loss", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: () => {
                throw new Error("network down");
            },
        });
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent(/Sync failed/i));
        expect(screen.getByTestId("sync-status")).toHaveTextContent(/your local changes are safe/i);
    });

    it("shows auth-specific copy that asks to reauthenticate", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: () => {
                throw new DataAccessAuthError("DATA_ACCESS_NO_SESSION");
            },
        });
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent(/reauthenticate/i));
        expect(screen.getByTestId("sync-status")).toHaveTextContent(/your local changes are safe/i);
    });

    it("retries from an error state", async () => {
        let attempts = 0;
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: () => {
                attempts += 1;
                if (attempts === 1) throw new Error("network down");
            },
        });
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent(/Sync failed/i));
        const button = screen.getByRole("button", { name: /sync data/i });
        act(() => button.click());
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));
    });

    it("has no Delete Changes control or typed confirmation", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));
        await act(async () => {
            await data.createTask("Pending", 1);
        });

        expect(screen.queryByRole("button", { name: "Delete Changes" })).not.toBeInTheDocument();
        expect(screen.queryByRole("dialog", { name: "Delete staged changes?" })).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Confirmation")).not.toBeInTheDocument();
        expect(data.pendingCount()).toBe(1);
    });
});

describe("SyncControls partial success", () => {
    it("shows the amber notice with the updated badge instead of a failure", async () => {
        const data = new CompletionPendingDataAccess(makeAppState(), { pendingAfterSync: 1 });
        render(wrap(data, <SyncControls />));

        await waitFor(() => expect(screen.getByTestId("sync-partial-notice")).toBeInTheDocument());
        const notice = screen.getByTestId("sync-partial-notice");
        expect(notice).toHaveTextContent(PARTIAL_NOTICE);
        expect(notice.className).toContain("text-amber-400");
        expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced");
        expect(screen.getByTestId("sync-status")).not.toHaveTextContent(/Sync failed/i);
        expect(screen.getByTestId("pending-badge")).toHaveTextContent("1");
    });

    it("shows the couldn't-sync warning before the partial-success notice", async () => {
        const data = new CompletionPendingDataAccess(makeAppState(), {
            pendingAfterSync: 1,
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
        });
        data.describeUnsynced = (records) =>
            records.length === 0
                ? []
                : [{ label: "Task 'Write report'", reason: "A value is out of range" }];
        render(wrap(data, <SyncControls />));

        await waitFor(() => expect(screen.getByTestId("sync-warning")).toBeInTheDocument());
        const warning = screen.getByTestId("sync-warning");
        const notice = screen.getByTestId("sync-partial-notice");
        expect(warning).toHaveTextContent("1 item couldn't sync: Task 'Write report'");
        expect(notice).toHaveTextContent(PARTIAL_NOTICE);
        // The warning comes first, then the partial-success sentence.
        expect(warning.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced");
        expect(screen.getByTestId("sync-status")).not.toHaveTextContent(/Sync failed/i);
    });
});

describe("SyncControls couldn't-sync warning", () => {
    function namedUnsynced(data: InMemoryDataAccess, items: Array<{ label: string; reason: string }>) {
        data.describeUnsynced = (records) => (records.length === 0 ? [] : items);
    }

    it("names a single unsynced task in amber", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
        });
        namedUnsynced(data, [{ label: "Task 'Write report'", reason: "A value is out of range" }]);
        render(wrap(data, <SyncControls />));

        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));
        const warning = screen.getByTestId("sync-warning");
        expect(warning).toHaveTextContent("1 item couldn't sync: Task 'Write report'");
        expect(warning.className).toContain("text-amber-400");
        expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced");
    });

    it("summarises three items and lists each label with its reason", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [
                { entity: "taskUpserts", id: "t1", reason: "check_violation" },
                { entity: "habitUpserts", id: "h1", reason: "unique_violation" },
                { entity: "settings", id: OWNER, reason: "invalid_value" },
            ],
        });
        const items = [
            { label: "Task 'Write report'", reason: "A value is out of range" },
            { label: "Habit 'Stretch'", reason: "It conflicts with another item" },
            { label: "Settings", reason: "A value isn't valid" },
        ];
        namedUnsynced(data, items);
        render(wrap(data, <SyncControls />));

        await waitFor(() => expect(screen.getByTestId("sync-warning")).toHaveTextContent("3 items couldn't sync"));
        expect(screen.queryByTestId("unsynced-details")).not.toBeInTheDocument();

        act(() => screen.getByRole("button", { name: "Details" }).click());

        const details = screen.getByTestId("unsynced-details");
        expect(details).toHaveTextContent("Task 'Write report'");
        expect(details).toHaveTextContent("A value is out of range");
        expect(details).toHaveTextContent("Habit 'Stretch'");
        expect(details).toHaveTextContent("It conflicts with another item");
        expect(details).toHaveTextContent("Settings");
        expect(details).toHaveTextContent("A value isn't valid");
        expect(screen.getAllByTestId("unsynced-details-item")).toHaveLength(3);
    });

    it("shows the error instead of the warning when a sync throws", async () => {
        let attempts = 0;
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
            onSync: () => {
                attempts += 1;
                if (attempts > 1) throw new Error("network down");
            },
        });
        namedUnsynced(data, [{ label: "Task 'Write report'", reason: "A value is out of range" }]);
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-warning")).toBeInTheDocument());

        act(() => screen.getByRole("button", { name: /sync data/i }).click());

        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent(/Sync failed/i));
        expect(screen.queryByTestId("sync-warning")).not.toBeInTheDocument();
    });

    it("clears the warning after a clean result", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
        });
        namedUnsynced(data, [{ label: "Task 'Write report'", reason: "A value is out of range" }]);
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-warning")).toBeInTheDocument());

        data.unsyncedAfterSync = [];
        act(() => screen.getByRole("button", { name: /sync data/i }).click());

        await waitFor(() => expect(screen.queryByTestId("sync-warning")).not.toBeInTheDocument());
        expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced");
    });

    it("closes Details on Escape and returns focus to its button", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
        });
        namedUnsynced(data, [{ label: "Task 'Write report'", reason: "A value is out of range" }]);
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-warning")).toBeInTheDocument());

        const detailsButton = screen.getByRole("button", { name: "Details" });
        act(() => detailsButton.click());
        expect(screen.getByTestId("unsynced-details")).toBeInTheDocument();

        fireEvent.keyDown(document, { key: "Escape" });

        expect(screen.queryByTestId("unsynced-details")).not.toBeInTheDocument();
        expect(detailsButton).toHaveFocus();
    });

    it("points the Details button at the list it controls", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
        });
        namedUnsynced(data, [{ label: "Task 'Write report'", reason: "A value is out of range" }]);
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-warning")).toBeInTheDocument());

        const detailsButton = screen.getByRole("button", { name: "Details" });
        expect(detailsButton).toHaveAttribute("aria-controls", UNSYNCED_DETAILS_ID);
        expect(detailsButton).toHaveAttribute("aria-expanded", "false");

        act(() => detailsButton.click());

        expect(screen.getByTestId("unsynced-details")).toHaveAttribute("id", UNSYNCED_DETAILS_ID);
        expect(detailsButton).toHaveAttribute("aria-expanded", "true");
    });

    it("keeps the Details button outside the live region", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
        });
        namedUnsynced(data, [{ label: "Task 'Write report'", reason: "A value is out of range" }]);
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-warning")).toBeInTheDocument());

        const liveRegion = screen.getByTestId("sync-status");
        const detailsButton = screen.getByRole("button", { name: "Details" });
        expect(liveRegion).toContainElement(screen.getByTestId("sync-warning"));
        expect(liveRegion).not.toContainElement(detailsButton);
    });

    it("keeps the warning after a local edit moves the status from success to idle", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
        });
        namedUnsynced(data, [{ label: "Task 'Write report'", reason: "A value is out of range" }]);
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-warning")).toBeInTheDocument());

        await act(async () => {
            await data.createTask("Pending", 1);
        });

        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Ready"));
        expect(screen.getByTestId("sync-warning")).toHaveTextContent("1 item couldn't sync: Task 'Write report'");
    });

    it("hides the warning while a new sync is in flight and restores it on a successful result", async () => {
        const retryGate = deferred();
        let attempts = 0;
        const data = new InMemoryDataAccess(makeAppState(), {
            unsyncedAfterSync: [{ entity: "taskUpserts", id: "t1", reason: "check_violation" }],
            onSync: () => {
                attempts += 1;
                if (attempts === 2) throw new Error("network down");
                if (attempts === 3) return retryGate.promise;
            },
        });
        namedUnsynced(data, [{ label: "Task 'Write report'", reason: "A value is out of range" }]);
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-warning")).toBeInTheDocument());

        act(() => screen.getByRole("button", { name: /sync data/i }).click());
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent(/Sync failed/i));
        expect(screen.queryByTestId("sync-warning")).not.toBeInTheDocument();

        act(() => screen.getByRole("button", { name: /sync data/i }).click());
        expect(screen.getByTestId("sync-status")).toHaveTextContent(/Syncing/i);
        expect(screen.queryByTestId("sync-warning")).not.toBeInTheDocument();

        await act(async () => {
            retryGate.resolve(undefined);
        });

        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));
        expect(screen.getByTestId("sync-warning")).toHaveTextContent("1 item couldn't sync: Task 'Write report'");
    });
});

describe("SyncControls offline status", () => {
    it("renders the offline status muted, with its own test id and no failure wording", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: () => {
                throw new DataAccessNetworkError("offline", "you are offline");
            },
        });
        render(wrap(data, <SyncControls />));

        await waitFor(() => expect(screen.getByTestId("sync-offline-status")).toBeInTheDocument());
        const offline = screen.getByTestId("sync-offline-status");
        expect(offline).toHaveTextContent(OFFLINE_STATUS_TEXT);
        expect(offline.className).toContain("text-neutral-500");
        expect(offline.className).not.toContain("text-red");
        expect(offline.className).not.toContain("text-amber");
        expect(screen.getByTestId("sync-status")).toHaveTextContent("Offline — will sync when reconnected");
        expect(screen.getByTestId("sync-status")).not.toHaveTextContent(/Sync failed/i);
    });

    it("shows an offline manual failure as the offline status, not Sync failed", async () => {
        let offline = false;
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: () => {
                if (offline) throw new DataAccessNetworkError("offline", "you are offline");
            },
        });
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));

        offline = true;
        act(() => screen.getByRole("button", { name: /sync data/i }).click());

        await waitFor(() => expect(screen.getByTestId("sync-offline-status")).toBeInTheDocument());
        expect(screen.getByTestId("sync-status")).not.toHaveTextContent(/Sync failed/i);
    });

    it("keeps the existing Sync failed text for a real failure", async () => {
        const data = new InMemoryDataAccess(makeAppState(), {
            onSync: () => {
                throw new Error("network down");
            },
        });
        render(wrap(data, <SyncControls />));

        await waitFor(() =>
            expect(screen.getByTestId("sync-status")).toHaveTextContent(
                "Sync failed: network down. Your local changes are safe.",
            ),
        );
        expect(screen.queryByTestId("sync-offline-status")).not.toBeInTheDocument();
    });
});

describe("UnsyncedBanner", () => {
    it("renders nothing on a clean store", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <UnsyncedBanner />));
        await waitFor(() => expect(data.syncCalls.some((c) => c.reason === "bootstrap")).toBe(true));
        expect(screen.queryByTestId("unsynced-banner")).not.toBeInTheDocument();
    });

    it("syncs on demand and dismisses without clearing staged data", async () => {
        const gate = deferred();
        const data = new InMemoryDataAccess(makeAppState(), { onSync: () => gate.promise });
        await data.createTask("Pending", 1);
        render(wrap(data, <UnsyncedBanner />));
        expect(screen.getByTestId("unsynced-banner")).toBeInTheDocument();
        act(() => screen.getByText("Sync now").click());
        expect(data.syncCalls.some((c) => c.reason === "manual")).toBe(true);
        act(() => screen.getByText("Dismiss").click());
        expect(screen.queryByTestId("unsynced-banner")).not.toBeInTheDocument();
    });
});

describe("SyncControls Behind line, lock spinner and superseded notice (#296)", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const SUPERSEDED = {
        key: "task:t1", entity: "task", id: "t1",
        localValue: { kind: "value" as const, value: { name: "Write report" } },
        accountValue: { kind: "value" as const, value: { name: "Write the report" } },
        supersededAt: "2026-01-08T00:00:01.000000Z",
    };
    const FORBIDDEN = /stale|out of date|conflict/i;

    it("formats the Behind line as relative time", () => {
        const now = new Date("2026-01-10T12:00:00.000Z");
        expect(behindText(new Date(now.getTime() - 3 * DAY).toISOString(), now)).toBe("This Surface is 3 days behind");
        expect(behindText(new Date(now.getTime() - DAY).toISOString(), now)).toBe("This Surface is 1 day behind");
        expect(behindText(new Date(now.getTime() - 5 * 60 * 60 * 1000).toISOString(), now)).toBe("This Surface is 5 hours behind");
        expect(behindText(new Date(now.getTime() - 10_000).toISOString(), now)).toBe("This Surface is 1 minute behind");
    });

    it("replaces Sync data with the spinner and shows the Behind line while the lock is on", async () => {
        const gate = deferred();
        const data = new InMemoryDataAccess(makeAppState(), { onSync: () => gate.promise });
        const lastPulledAt = new Date(Date.now() - 4 * DAY).toISOString();
        data.setAccountSyncState({ lastPulledAt, accountLastChangedAt: new Date().toISOString() });
        render(wrap(data, <SyncControls />));

        const spinner = await screen.findByTestId("sync-lock-spinner");
        expect(spinner).toHaveTextContent(UPDATING_TO_ACCOUNT_TEXT);
        expect(screen.queryByRole("button", { name: /sync data/i })).toBeNull();
        expect(screen.getByTestId("sync-behind")).toHaveTextContent("This Surface is 4 days behind");

        await act(async () => gate.resolve());
        await waitFor(() => expect(screen.queryByTestId("sync-lock-spinner")).toBeNull());
        expect(screen.getByRole("button", { name: /sync data/i })).toBeInTheDocument();
        expect(screen.queryByTestId("sync-behind")).toBeNull();
        expect(screen.queryByRole("button", { name: "Delete Changes" })).not.toBeInTheDocument();
    });

    it("says the Surface may be behind after a failed Behind pull, separately from Sync failed", async () => {
        const data = new InMemoryDataAccess(makeAppState(), { onSync: async () => { throw new Error("refused"); } });
        data.setAccountSyncState({ lastPulledAt: "2026-01-01T00:00:00.000Z", accountLastChangedAt: "2026-01-05T00:00:00.000Z" });
        render(wrap(data, <SyncControls />));

        await waitFor(() => expect(screen.getByTestId("sync-behind")).toHaveTextContent(MAY_BE_BEHIND_TEXT));
        expect(screen.getByTestId("sync-status")).toHaveTextContent("Sync failed");
        expect(screen.getByTestId("sync-status")).not.toHaveTextContent(MAY_BE_BEHIND_TEXT);
        expect(screen.queryByTestId("sync-lock-spinner")).toBeNull();
    });

    it("shows the amber notice with its count and actions only for a non-empty journal; Dismiss discards nothing", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.createTask("Pending", 1);
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));
        expect(screen.queryByTestId("superseded-notice")).toBeNull();

        act(() => data.setAccountSyncState({
            supersededChanges: [SUPERSEDED, { ...SUPERSEDED, key: "settings", entity: "settings", id: null, localValue: { kind: "value", value: { work_minutes: 50 } } }],
        }));
        const notice = await screen.findByTestId("superseded-notice");
        expect(within(notice).getByTestId("superseded-notice-text")).toHaveTextContent(
            "2 of your changes were replaced by newer account changes",
        );
        expect(within(notice).getByRole("button", { name: "Take the account source of truth" })).toBeEnabled();
        fireEvent.click(within(notice).getByRole("button", { name: "Review" }));
        const dialog = screen.getByRole("dialog", { name: "Superseded changes" });
        expect(within(dialog).getAllByTestId("superseded-review-item")).toHaveLength(2);
        expect(dialog).toHaveTextContent("Task 'Write report'");
        expect(dialog).toHaveTextContent("Write report");
        expect(dialog).toHaveTextContent("Write the report");
        expect(dialog).toHaveTextContent("Settings");
        expect(dialog).not.toHaveTextContent(FORBIDDEN);
        expect(notice.textContent).not.toMatch(FORBIDDEN);

        fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
        expect(screen.queryByRole("dialog", { name: "Superseded changes" })).toBeNull();
        expect(data.supersededChanges()).toHaveLength(2);

        const before = data.store.state;
        fireEvent.click(within(notice).getByRole("button", { name: "Dismiss" }));
        expect(screen.queryByTestId("superseded-notice")).toBeNull();
        expect(data.supersededChanges()).toHaveLength(2);
        expect(data.store.state).toEqual(before);
    });

    it("reports a failed discard and keeps the notice and journal for another Take", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        vi.spyOn(data, "discardPendingChanges").mockRejectedValueOnce(new StagingStorageError("Storage full"));
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));
        act(() => data.setAccountSyncState({ supersededChanges: [SUPERSEDED] }));
        const notice = await screen.findByTestId("superseded-notice");
        const take = within(notice).getByRole("button", { name: "Take the account source of truth" });
        fireEvent.click(take);

        expect(await screen.findByRole("alert")).toHaveTextContent("Sync failed: Storage full");
        expect(notice).toBeVisible();
        expect(data.supersededChanges()).toEqual([SUPERSEDED]);
        fireEvent.click(take);
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.queryByTestId("superseded-notice")).toBeNull();
        expect(data.supersededChanges()).toEqual([]);
    });

    it("takes the account source of truth in one press with no typed confirmation", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));
        await act(async () => {
            await data.createTask("Pending", 1);
        });
        act(() => data.setAccountSyncState({ supersededChanges: [SUPERSEDED] }));
        const notice = await screen.findByTestId("superseded-notice");
        const beforeManual = data.syncCalls.filter((call) => call.reason === "manual").length;

        fireEvent.click(within(notice).getByRole("button", { name: "Take the account source of truth" }));

        await waitFor(() => expect(screen.queryByTestId("superseded-notice")).toBeNull());
        await waitFor(() => expect(data.syncCalls.filter((call) => call.reason === "manual")).toHaveLength(beforeManual + 1));
        expect(data.supersededChanges()).toEqual([]);
        expect(data.pendingCount()).toBe(0);
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Confirmation")).not.toBeInTheDocument();
    });

    it("uses no forbidden words in any Behind copy", () => {
        for (const text of [UPDATING_TO_ACCOUNT_TEXT, MAY_BE_BEHIND_TEXT, supersededNoticeText(3), behindText("2026-01-01T00:00:00.000Z", new Date())]) {
            expect(text).not.toMatch(FORBIDDEN);
        }
    });
});
