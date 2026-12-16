import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { DuplicateGroup } from "../../lib/pm/duplicates";
import { DuplicateTasksDialog } from "./DuplicateTasksDialog";

const created = "2026-01-01T12:00:00Z";
const last = "2026-02-03T14:00:00Z";
const member = {
    pmTaskId: "a", appTaskId: "shared", title: "Draft plan", projectName: "Launch",
    workedPomos: 2, timeSpentMinutes: 50, lastWorkedAt: last, createdAt: created,
    estimatePomos: 4, hasResumeNote: true, isDone: false,
};
const group: DuplicateGroup = { key: "one", members: [
    member, { ...member, pmTaskId: "b", title: "Review plan", projectName: null, workedPomos: 0,
        timeSpentMinutes: 0, lastWorkedAt: null, estimatePomos: null, hasResumeNote: false },
] };

describe("DuplicateTasksDialog", () => {
    it("shows history and requires a separate choice for each group", async () => {
        const user = userEvent.setup();
        const onKeep = vi.fn().mockResolvedValue(undefined);
        render(<DuplicateTasksDialog groups={[group, { ...group, key: "two" }]} onKeep={onKeep} onClose={vi.fn()} />);
        expect(screen.getByRole("dialog", { name: "Possible duplicates" })).toHaveAttribute("aria-modal", "true");
        const first = within(screen.getByRole("region", { name: "Group 1" }));
        for (const text of ["Draft plan", "Launch", "Work periods 2", "Time worked 50 min",
            "Last worked " + new Date(last).toLocaleString(), "Created " + new Date(created).toLocaleDateString(),
            "Estimate 4", "Resume note Yes", "Review plan", "No Project", "Work periods 0", "Time worked 0 min",
            "Last worked Never", "Estimate None", "Resume note No"]) {
            expect(first.getAllByText(text).length).toBeGreaterThan(0);
        }
        const keep = first.getByRole("button", { name: "Keep" });
        expect(keep).toBeDisabled();
        await user.click(first.getByRole("radio", { name: /Review plan/ }));
        expect(onKeep).not.toHaveBeenCalled();
        expect(screen.getAllByRole("button", { name: "Keep" })[1]).toBeDisabled();
        await user.click(keep);
        expect(onKeep).toHaveBeenCalledWith("one", "b");
    });

    it("shows a failed Keep and allows retry", async () => {
        const user = userEvent.setup();
        const onKeep = vi.fn().mockRejectedValue(new Error("Review again"));
        render(<DuplicateTasksDialog groups={[group]} onKeep={onKeep} onClose={vi.fn()} />);
        await user.click(screen.getByRole("radio", { name: /Draft plan/ }));
        const keep = screen.getByRole("button", { name: "Keep" });
        await user.click(keep);
        expect(await screen.findByRole("alert")).toHaveTextContent("Review again");
        expect(keep).toBeEnabled();
    });

    it.each(["Escape", "backdrop", "Close"])("dismisses via %s without saving and restores focus", async method => {
        const user = userEvent.setup();
        const onKeep = vi.fn();
        const onClose = vi.fn();
        render(<button>Open</button>);
        const opener = screen.getByRole("button", { name: "Open" });
        opener.focus();
        const view = render(<DuplicateTasksDialog groups={[group]} onKeep={onKeep} onClose={onClose} />);
        await user.click(screen.getByRole("radio", { name: /Draft plan/ }));
        if (method === "Escape") await user.keyboard("{Escape}");
        else if (method === "backdrop") await user.click(screen.getByRole("dialog"));
        else await user.click(screen.getByRole("button", { name: "Close" }));
        expect(onClose).toHaveBeenCalledOnce();
        expect(onKeep).not.toHaveBeenCalled();
        view.unmount();
        expect(opener).toHaveFocus();
    });
});
