import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SupersededChangesDialog } from "./SupersededChangesDialog";
import { SyncControls } from "./SyncControls";
import { SyncProvider } from "../state/SyncContext";
import { DataProvider } from "../state/DataContext";
import { TauriCloseProvider } from "../state/TauriCloseContext";
import { InMemoryDataAccess } from "../lib/data/InMemoryDataAccess";
import { StagingStorageError } from "../lib/data/staging/types";
import { makeAppState } from "../test/mockTauri";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn(() => false) }));

const OWNER = "owner-1";

const TASK_ENTRY = {
    key: "task:t1", entity: "task", id: "t1",
    localValue: { kind: "value" as const, value: { id: "t1", name: "Mine" } },
    accountValue: { kind: "value" as const, value: { id: "t1", name: "Account" } },
    supersededAt: "2026-01-08T00:00:03.000000Z",
};
const SETTINGS_ENTRY = {
    key: "settings", entity: "settings", id: null,
    localValue: { kind: "value" as const, value: { work_minutes: 50 } },
    accountValue: { kind: "value" as const, value: { work_minutes: 30 } },
    supersededAt: "2026-01-08T00:00:02.000000Z",
};
const DELETED_ENTRY = {
    key: "task:t2", entity: "task", id: "t2",
    localValue: { kind: "deleted" as const, deletedAt: "2026-01-02T00:00:00.000000Z" },
    accountValue: { kind: "value" as const, value: { id: "t2", name: "Alive" } },
    supersededAt: "2026-01-08T00:00:01.000000Z",
};

function wrap(data: InMemoryDataAccess, children: React.ReactNode) {
    return (
        <TauriCloseProvider>
            <DataProvider dataAccess={data}><SyncProvider ownerId={OWNER}>{children}</SyncProvider></DataProvider>
        </TauriCloseProvider>
    );
}

describe("SupersededChangesDialog (#297)", () => {
    it("lists one row per entry with both sides including deletions, and closing mutates nothing", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        data.setAccountSyncState({ supersededChanges: [TASK_ENTRY, SETTINGS_ENTRY, DELETED_ENTRY] });
        const onClose = vi.fn();
        render(wrap(data, <SupersededChangesDialog onClose={onClose} />));

        const dialog = await screen.findByRole("dialog", { name: "Superseded changes" });
        const rows = within(dialog).getAllByTestId("superseded-review-item");
        expect(rows).toHaveLength(3);

        expect(rows[0]).toHaveTextContent("Task 'Mine'");
        expect(rows[0]).toHaveTextContent("This Surface had");
        expect(rows[0]).toHaveTextContent("Mine");
        expect(rows[0]).toHaveTextContent("Account source of truth has");
        expect(rows[0]).toHaveTextContent("Account");
        expect(within(rows[0]).getAllByRole("button").map((button) => button.textContent))
            .toEqual(["Use the account's", "Keep mine"]);

        expect(rows[1]).toHaveTextContent("Settings");
        expect(rows[1]).toHaveTextContent("50");
        expect(rows[1]).toHaveTextContent("30");

        expect(rows[2]).toHaveTextContent("Task 'Alive'");
        expect(rows[2]).toHaveTextContent("Deleted");
        expect(rows[2]).toHaveTextContent("Alive");

        const stateBefore = data.store.state;
        fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(data.supersededChanges()).toHaveLength(3);
        expect(data.store.state).toEqual(stateBefore);
        expect(data.pendingCount()).toBe(0);
        expect(dialog.textContent).not.toMatch(/stale|out of date|conflict|discard all changes/i);
    });

    it.each(["Use the account's", "Keep mine"])("shows a write failure on the row for %s and allows retry", async (choice) => {
        const data = new InMemoryDataAccess(makeAppState());
        data.setAccountSyncState({ supersededChanges: [TASK_ENTRY, SETTINGS_ENTRY] });
        vi.spyOn(data, "resolveSupersededChange").mockRejectedValueOnce(new StagingStorageError("Storage full"));
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));
        fireEvent.click(screen.getByRole("button", { name: "Review" }));
        const dialog = screen.getByRole("dialog");
        const row = within(dialog).getAllByTestId("superseded-review-item")[0];
        const button = within(row).getByRole("button", { name: choice });
        fireEvent.click(button);

        expect(await within(row).findByRole("alert")).toHaveTextContent("Storage full");
        expect(row).toBeVisible();
        expect(data.supersededChanges()).toEqual([TASK_ENTRY, SETTINGS_ENTRY]);
        fireEvent.click(button);
        await waitFor(() => expect(row).not.toBeInTheDocument());
        expect(within(dialog).queryByRole("alert")).toBeNull();
        expect(data.supersededChanges()).toEqual([SETTINGS_ENTRY]);
    });

    it("Use the account's removes only its row and updates the notice count", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        data.setAccountSyncState({ supersededChanges: [TASK_ENTRY, SETTINGS_ENTRY] });
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));

        const notice = await screen.findByTestId("superseded-notice");
        fireEvent.click(within(notice).getByRole("button", { name: "Review" }));
        const dialog = screen.getByRole("dialog", { name: "Superseded changes" });
        const rows = within(dialog).getAllByTestId("superseded-review-item");
        expect(rows).toHaveLength(2);

        fireEvent.click(within(rows[0]).getByRole("button", { name: "Use the account's" }));

        await waitFor(() => expect(within(dialog).getAllByTestId("superseded-review-item")).toHaveLength(1));
        expect(data.supersededChanges().map((entry) => entry.key)).toEqual(["settings"]);
        expect(within(screen.getByTestId("superseded-notice")).getByTestId("superseded-notice-text"))
            .toHaveTextContent("1 of your changes were replaced by newer account changes");
        expect(data.pendingCount()).toBe(0);
    });

    it("Keep mine re-stages the local value and removes the row", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: {
                t1: {
                    id: "t1", name: "Account", target_pomodoros: 1, completed_pomodoros: 0,
                    created_at: "2026-01-01T00:00:00Z", completed_at: null, break_skips: 0, archived: false,
                },
            },
        }));
        data.setAccountSyncState({ supersededChanges: [TASK_ENTRY] });
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));

        const notice = await screen.findByTestId("superseded-notice");
        fireEvent.click(within(notice).getByRole("button", { name: "Review" }));
        const row = screen.getByTestId("superseded-review-item");
        fireEvent.click(within(row).getByRole("button", { name: "Keep mine" }));

        await waitFor(() => expect(screen.queryByTestId("superseded-notice")).toBeNull());
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(data.supersededChanges()).toEqual([]);
        expect(data.store.state.tasks.t1.name).toBe("Mine");
        expect(data.pendingCount()).toBe(1);
        await waitFor(() => expect(screen.getByTestId("pending-badge")).toHaveTextContent("1"));
    });

    it("Escape, Dismiss and syncing again leave the journal and staged values untouched", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        data.setAccountSyncState({ supersededChanges: [TASK_ENTRY, SETTINGS_ENTRY] });
        render(wrap(data, <SyncControls />));
        await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("Synced"));

        fireEvent.click(screen.getByRole("button", { name: "Review" }));
        expect(screen.getByRole("dialog", { name: "Superseded changes" })).toBeInTheDocument();
        fireEvent.keyDown(document, { key: "Escape" });
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(data.supersededChanges()).toHaveLength(2);

        fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
        expect(screen.queryByTestId("superseded-notice")).toBeNull();
        expect(data.supersededChanges()).toHaveLength(2);

        fireEvent.click(screen.getByRole("button", { name: /sync data/i }));
        await waitFor(() => expect(data.syncCalls.filter((call) => call.reason === "manual")).toHaveLength(1));
        expect(data.supersededChanges()).toHaveLength(2);
    });
});
