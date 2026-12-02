import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CheckInWizard, type CheckInWizardProps } from "./CheckInWizard";
import { GoalProvider, useGoals } from "../../state/GoalContext";
import { HabitProvider, useHabits } from "../../state/HabitContext";
import { AppStateProvider } from "../../state/AppStateContext";
import { ProjectManagerProvider } from "../../state/ProjectManagerContext";
import { DataProvider } from "../../state/DataContext";
import { SyncProvider } from "../../state/SyncContext";
import { TauriCloseProvider } from "../../state/TauriCloseContext";
import { InMemoryDataAccess } from "../../lib/data/InMemoryDataAccess";
import { canonicalTimestamp } from "../../lib/data/sync/timestamps";
import { makeAppState } from "../../test/mockTauri";
import { goalGrid, periodAt, type GoalPeriod } from "../../lib/goals/periods";
import {
    buildCheckInHistoryFixture,
    buildGoalCheckInFixture,
    buildGoalFixture,
    buildGoalTrackerFixture,
} from "../../lib/goals/testFixtures";
import type { GoalTracker, GoalMetric, Habit, HabitCompletion, PMTask, PomodoroLogEntry, Project, Task } from "../../state/types";
import type { LocalDateKey } from "../../lib/todos/types";
import { unmetPlannedItems } from "../../lib/goals/slips";
import { seedCollections } from "../../test/seedCollections";

function WizardHarness(props: CheckInWizardProps) {
    const { hydrated } = useGoals();
    return hydrated ? <CheckInWizard {...props} /> : <p>hydrating</p>;
}

function periodFor(tracker: GoalTracker, today: LocalDateKey): GoalPeriod {
    const period = periodAt(goalGrid(tracker), today);
    if (!period) throw new RangeError("Tracker has no open period");
    return period;
}

function habit(id: string, frequency: Habit["frequency"] = "daily"): Habit {
    return {
        id,
        name: id,
        description: "",
        color: "#6366F1",
        frequency,
        position: 0,
        isArchived: false,
        createdAt: "2026-09-20T12:00:00.000Z",
        updatedAt: "2026-09-20T12:00:00.000Z",
    };
}

function habitCompletion(habitId: string, bucket: string): HabitCompletion {
    return {
        id: `${habitId}:${bucket}`,
        habitId,
        bucket,
        createdAt: "2026-09-20T12:00:00.000Z",
        updatedAt: "2026-09-20T12:00:00.000Z",
    };
}

function habitMetric(habitId: string, target: number, unit = "sessions"): GoalMetric {
    return { label: "Sessions", target, current: 0, unit, source: "habit", habitId, overridePinned: false };
}

/** Test-only control: records a completion through the habits provider. */
function HabitCheckButton({ habitId, bucket }: { habitId: string; bucket: string }) {
    const { hydrated, checkCompletion } = useHabits();
    return <button type="button" disabled={!hydrated} onClick={() => checkCompletion(habitId, bucket)}>check {bucket}</button>;
}

function project(overrides: Partial<Project> = {}): Project {
    return {
        id: "project-1",
        name: "Deep Work",
        color: "#6366F1",
        workableStart: "09:00",
        workableEnd: "17:00",
        workableDays: [1, 2, 3, 4, 5],
        isArchived: false,
        sortOrder: 0,
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
        ...overrides,
    };
}

function pmTask(overrides: Partial<PMTask> = {}): PMTask {
    return {
        id: "pm-1",
        title: "Ship the release",
        projectId: "project-1",
        status: "Done",
        priority: "Medium",
        timeSpentMinutes: 0,
        tags: [],
        links: [],
        checklist: [],
        sortOrder: 0,
        isArchived: false,
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
        appTaskId: "app-1",
        relatedTo: [],
        ...overrides,
    };
}

function backendTask(overrides: Partial<Task> = {}): Task {
    return {
        id: "app-1",
        name: "Ship the release",
        target_pomodoros: 1,
        completed_pomodoros: 1,
        created_at: "2026-10-01T00:00:00.000Z",
        completed_at: new Date(2026, 9, 20, 12).toISOString(),
        break_skips: 0,
        archived: false,
        ...overrides,
    };
}

function log(overrides: Partial<PomodoroLogEntry> = {}): PomodoroLogEntry {
    return {
        id: "log-1",
        task_id: "app-1",
        duration_minutes: 25,
        finished_at: new Date(2026, 9, 20, 12).toISOString(),
        was_break: false,
        break_skipped: false,
        ...overrides,
    };
}

async function mountWizard(
    data: InMemoryDataAccess,
    trackerId: string,
    period: GoalPeriod,
    onClose: () => void,
    controls?: ReactNode,
) {
    const view = render(
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId="wizard-owner">
                    <AppStateProvider>
                        <ProjectManagerProvider>
                            <HabitProvider>
                                <GoalProvider>
                                    <WizardHarness trackerId={trackerId} period={period} onClose={onClose} />
                                    {controls}
                                </GoalProvider>
                            </HabitProvider>
                        </ProjectManagerProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>,
    );
    await screen.findByLabelText("Check-in period");
    return { user: userEvent.setup(), ...view };
}

beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 20, 12));
});
afterEach(() => {
    vi.useRealTimers();
});

describe("CheckInWizard", () => {
    it("walks a goal card through status, did, current, planned items, focus, and saves one natural-key row", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release", sortOrder: 0 });
        const achieved = buildGoalFixture({ id: "goal-done", trackerId: tracker.id, title: "Finished earlier", lifecycle: "achieved", sortOrder: 1 });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal, achieved] });
        const period = periodFor(tracker, "2026-10-20");
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        expect(await screen.findByRole("heading", { name: goal.title })).toBeInTheDocument();
        expect(screen.queryByRole("heading", { name: achieved.title })).not.toBeInTheDocument();
        expect(screen.getByLabelText(`Focus for ${goal.title}`)).toBeChecked();

        await user.selectOptions(screen.getByLabelText(`Status for ${goal.title}`), "at-risk");
        await user.type(screen.getByLabelText(`Did for ${goal.title}`), "Reviewed the spec");
        await user.type(screen.getByLabelText(`Current for ${goal.title}`), "Writing the migration");

        await user.click(screen.getByRole("button", { name: `Add planned item for ${goal.title}` }));
        await user.type(screen.getByLabelText(`Planned item 1 for ${goal.title}`), "Ship the migration");
        fireEvent.change(screen.getByLabelText(`Planned due date 1 for ${goal.title}`), { target: { value: "2026-10-30" } });
        await user.click(screen.getByRole("button", { name: `Add planned item for ${goal.title}` }));
        await user.type(screen.getByLabelText(`Planned item 2 for ${goal.title}`), "Write the retro");
        await user.click(screen.getByRole("button", { name: `Remove planned item 2 for ${goal.title}` }));
        await user.click(screen.getByRole("button", { name: `Add planned item for ${goal.title}` }));
        await user.type(screen.getByLabelText(`Planned item 2 for ${goal.title}`), "Write the retro");
        expect(screen.getByLabelText(`Planned due date 2 for ${goal.title}`)).toHaveValue("");

        await user.type(screen.getByLabelText(`Miss reason for ${goal.title}`), "Waited on review");
        await user.click(screen.getByLabelText(`Focus for ${goal.title}`));
        expect(screen.getByLabelText(`Focus for ${goal.title}`)).not.toBeChecked();
        await user.click(screen.getByLabelText(`Focus for ${goal.title}`));

        const apply = vi.spyOn(data, "applyGoalChanges");
        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        // The wizard's whole desired set is sent as one batch of only its rows.
        expect(apply).toHaveBeenCalledTimes(1);
        const [batch] = apply.mock.calls[0];
        expect(batch.checkIns?.create?.map(row => row.goalId)).toEqual([goal.id]);
        expect(batch.checkIns?.patch ?? []).toEqual([]);
        expect(batch.checkIns?.delete ?? []).toEqual([]);
        expect(batch.trackers).toEqual({ create: [], patch: [], delete: [] });
        expect(batch.goals).toEqual({ create: [], patch: [], delete: [] });

        const saved = (await data.loadGoals()).checkIns;
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({
            goalId: goal.id,
            periodStart: period.periodStart,
            statusPill: "at-risk",
            did: "Reviewed the spec",
            current: "Writing the migration",
            missReason: "Waited on review",
            isFocus: true,
            evidenceTaskIds: [],
            planned: [
                { text: "Ship the migration", dueDate: "2026-10-30" },
                { text: "Write the retro", dueDate: null },
            ],
        });
        expect(saved[0].id).toBeTruthy();
    });

    it("minimizes a goal card to a one-line summary and keeps its draft when expanded", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const first = buildGoalFixture({ id: "goal-a", trackerId: tracker.id, title: "Ship the release", sortOrder: 0 });
        const second = buildGoalFixture({ id: "goal-b", trackerId: tracker.id, title: "Grow the team", sortOrder: 1 });
        await seedCollections(data, { goalTrackers: [tracker], goals: [first, second] });
        const period = periodFor(tracker, "2026-10-20");
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        await screen.findByRole("heading", { name: first.title });
        await user.type(screen.getByLabelText(`Did for ${first.title}`), "Reviewed the spec");
        await user.click(screen.getByRole("button", { name: `Add planned item for ${first.title}` }));
        await user.type(screen.getByLabelText(`Planned item 1 for ${first.title}`), "Ship the migration");

        const card = screen.getByRole("article", { name: first.title });
        const body = card.querySelector(`#check-in-goal-${first.id}`) as HTMLElement;
        expect(body).not.toHaveAttribute("hidden");

        await user.click(within(card).getByRole("button", { name: `Minimize ${first.title}` }));
        // The body stays mounted (so drafts survive) and only the summary remains visible.
        expect(body.isConnected).toBe(true);
        expect(body).toHaveAttribute("hidden");
        expect(within(card).getByRole("button", { name: `Expand ${first.title}` })).toHaveAttribute("aria-expanded", "false");
        expect(within(card).getByText("Reviewed the spec · 1 plan for next period")).toBeInTheDocument();
        // Minimizing is per goal: the other card keeps its fields.
        const other = screen.getByRole("article", { name: second.title });
        expect(other.querySelector(`#check-in-goal-${second.id}`)).not.toHaveAttribute("hidden");
        expect(within(other).getByLabelText(`Did for ${second.title}`)).toBeInTheDocument();

        await user.click(within(card).getByRole("button", { name: `Expand ${first.title}` }));
        expect(body).not.toHaveAttribute("hidden");
        expect(screen.getByLabelText(`Did for ${first.title}`)).toHaveValue("Reviewed the spec");
        expect(screen.getByLabelText(`Planned item 1 for ${first.title}`)).toHaveValue("Ship the migration");

        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        const saved = (await data.loadGoals()).checkIns.find(row => row.goalId === first.id)!;
        expect(saved).toMatchObject({
            did: "Reviewed the spec",
            planned: [{ text: "Ship the migration", dueDate: null }],
        });
    });

    it("derives a live Did not do list from the latest previous check-in", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release" });
        const previous = buildGoalCheckInFixture({
            id: "previous-row",
            goalId: goal.id,
            periodStart: "2026-10-04",
            planned: [
                { text: "Ship the migration", dueDate: "2026-10-10" },
                { text: "Write the retro", dueDate: null },
            ],
        });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal], goalCheckIns: [previous] });
        const period = periodFor(tracker, "2026-10-20");
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        const card = await screen.findByRole("article", { name: goal.title });
        const comparison = within(card).getByRole("heading", { name: "Did not do" }).closest("section") as HTMLElement;
        expect(within(comparison).getByText("Ship the migration")).toBeInTheDocument();
        expect(within(comparison).getByText("Write the retro")).toBeInTheDocument();
        expect(within(comparison).getByText("2026-10-10")).toBeInTheDocument();
        expect(within(comparison).getByText("Why not")).toBeInTheDocument();
        expect(within(comparison).getByLabelText(`Miss reason for ${goal.title}`).tagName).toBe("TEXTAREA");
        expect(within(comparison).getByText("Optional notes explaining the items above.")).toBeInTheDocument();

        const did = screen.getByLabelText(`Did for ${goal.title}`);
        await user.type(did, "Ship the migration");
        expect(within(comparison).queryByText("Ship the migration")).not.toBeInTheDocument();
        expect(within(comparison).getByText("Write the retro")).toBeInTheDocument();
        expect(within(comparison).queryByText("2026-10-10")).not.toBeInTheDocument();

        await user.type(did, "{Enter}Write the retro");
        expect(within(comparison).queryByText("Write the retro")).not.toBeInTheDocument();
        expect(within(comparison).getByText("Everything from the previous check-in is marked done.")).toBeInTheDocument();

        const whyNote = within(comparison).getByLabelText(`Miss reason for ${goal.title}`);
        await user.type(whyNote, "Waited on review");
        expect(whyNote).toHaveValue("Waited on review");
        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());

        const saved = (await data.loadGoals()).checkIns.find(row => row.periodStart === period.periodStart)!;
        expect(saved.missReason).toBe("Waited on review");
        expect(saved.did).toBe("Ship the migration\nWrite the retro");
        expect(Object.keys(saved).sort()).toEqual([
            "createdAt", "current", "did", "evidenceTaskIds", "goalId", "id",
            "isFocus", "missReason", "periodStart", "planned", "statusPill", "updatedAt",
        ]);
    });

    it("shows a quiet comparison message when there is no previous check-in", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release" });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        const period = periodFor(tracker, "2026-10-20");
        await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        const comparison = within(card).getByRole("heading", { name: "Did not do" }).closest("section") as HTMLElement;
        expect(within(comparison).getByText("No previous plans to compare.")).toBeInTheDocument();
        expect(within(comparison).getByLabelText(`Miss reason for ${goal.title}`)).toBeInTheDocument();
    });

    it("reflects the selected status pill in a colored chip", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release" });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        const period = periodFor(tracker, "2026-10-20");
        const { user } = await mountWizard(data, tracker.id, period, vi.fn());

        const chip = () => screen.getByRole("article", { name: goal.title }).querySelector("[data-status-pill]") as HTMLElement;
        expect(chip()).toHaveAttribute("data-status-pill", "on-track");
        expect(chip()).toHaveTextContent("On track");
        expect(chip()).toHaveClass("text-emerald-200");

        await user.selectOptions(screen.getByLabelText(`Status for ${goal.title}`), "at-risk");
        expect(chip()).toHaveAttribute("data-status-pill", "at-risk");
        expect(chip()).toHaveTextContent("At risk");
        expect(chip()).toHaveClass("text-amber-200");

        await user.selectOptions(screen.getByLabelText(`Status for ${goal.title}`), "blocked");
        expect(chip()).toHaveAttribute("data-status-pill", "blocked");
        expect(chip()).toHaveTextContent("Blocked");
        expect(chip()).toHaveClass("text-rose-200");
    });

    it("reloads stored values and upserts a single row per goal and period on reopen", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release" });
        const period = periodFor(tracker, "2026-10-20");
        const existing = buildGoalCheckInFixture({
            id: "existing-row",
            goalId: goal.id,
            periodStart: period.periodStart,
            did: "Old did",
            statusPill: "blocked",
            planned: [{ text: "Old plan", dueDate: null }],
            isFocus: false,
            evidenceTaskIds: ["task-1"],
            createdAt: "2026-10-06T12:00:00.000Z",
            updatedAt: "2026-10-06T12:00:00.000Z",
        });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal], goalCheckIns: [existing] });
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        expect(await screen.findByLabelText(`Did for ${goal.title}`)).toHaveValue("Old did");
        expect(screen.getByLabelText(`Focus for ${goal.title}`)).not.toBeChecked();
        expect(screen.getByLabelText(`Planned item 1 for ${goal.title}`)).toHaveValue("Old plan");

        await user.clear(screen.getByLabelText(`Did for ${goal.title}`));
        await user.type(screen.getByLabelText(`Did for ${goal.title}`), "New did");
        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());

        const saved = (await data.loadGoals()).checkIns;
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({
            id: "existing-row",
            goalId: goal.id,
            periodStart: period.periodStart,
            did: "New did",
            isFocus: false,
            evidenceTaskIds: ["task-1"],
        });
        // The staging boundary canonicalizes timestamps; the creation instant is kept.
        expect(saved[0].createdAt).toBe(canonicalTimestamp(existing.createdAt));
    });

    it("shows an explanatory empty state when the tracker has no active goals", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const achieved = buildGoalFixture({ id: "goal-done", trackerId: tracker.id, title: "Finished earlier", lifecycle: "achieved" });
        await seedCollections(data, { goalTrackers: [tracker], goals: [achieved] });
        const period = periodFor(tracker, "2026-10-20");
        await mountWizard(data, tracker.id, period, vi.fn());

        expect(await screen.findByText(/No active goals to check in/)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Save check-ins" })).not.toBeInTheDocument();
    });

    it("renders the slip badge from stored history through the pinned period", async () => {
        vi.setSystemTime(new Date(2026, 10, 2, 12));
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release" });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal], goalCheckIns: buildCheckInHistoryFixture(goal.id) });
        const period = periodFor(tracker, "2026-11-02");
        await mountWizard(data, tracker.id, period, vi.fn());

        expect(await screen.findByRole("heading", { name: goal.title })).toBeInTheDocument();
        expect(screen.getByText("Slipped 2×")).toBeInTheDocument();
    });

    it("edits a chosen stored period and keeps every other row, including off-grid history", async () => {
        vi.setSystemTime(new Date(2026, 10, 2, 12));
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const first = buildGoalFixture({ id: "goal-a", trackerId: tracker.id, title: "Ship the release", sortOrder: 0 });
        const second = buildGoalFixture({ id: "goal-b", trackerId: tracker.id, title: "Grow the team", sortOrder: 1 });
        const old = buildGoalCheckInFixture({ id: "a-old", goalId: first.id, periodStart: "2026-10-04", did: "Old A" });
        const previousA = buildGoalCheckInFixture({ id: "a-prev", goalId: first.id, periodStart: "2026-10-18", did: "Previous A" });
        const previousB = buildGoalCheckInFixture({ id: "b-prev", goalId: second.id, periodStart: "2026-10-18", did: "Previous B" });
        const offGrid = buildGoalCheckInFixture({ id: "a-off", goalId: first.id, periodStart: "2026-01-15", did: "Historical" });
        await seedCollections(data, { goalTrackers: [tracker], goals: [first, second], goalCheckIns: [old, previousA, previousB, offGrid] });
        const period = periodFor(tracker, "2026-11-02");
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        expect(await screen.findByRole("heading", { name: first.title })).toBeInTheDocument();
        await user.selectOptions(screen.getByLabelText("Check-in period"), "2026-10-18");
        await waitFor(() => expect(screen.getByLabelText(`Did for ${first.title}`)).toHaveValue("Previous A"));
        expect(screen.getByLabelText(`Did for ${second.title}`)).toHaveValue("Previous B");

        await user.clear(screen.getByLabelText(`Did for ${first.title}`));
        await user.type(screen.getByLabelText(`Did for ${first.title}`), "Edited A");
        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());

        const saved = (await data.loadGoals()).checkIns;
        const byKey = new Map(saved.map(row => [`${row.goalId}:${row.periodStart}`, row]));
        expect(saved).toHaveLength(4);
        expect(byKey.get(`${first.id}:2026-10-18`)).toMatchObject({ id: "a-prev", did: "Edited A" });
        expect(byKey.get(`${first.id}:2026-10-04`)).toMatchObject({ id: "a-old", did: "Old A" });
        expect(byKey.get(`${first.id}:2026-01-15`)).toMatchObject({ id: "a-off", did: "Historical" });
        expect(byKey.get(`${second.id}:2026-10-18`)).toMatchObject({ id: "b-prev", did: "Previous B" });
        expect(byKey.has(`${first.id}:2026-11-01`)).toBe(false);
    });

    it("warns when the open period is exported and dismisses without discarding drafts", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release" });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        const period = periodFor(tracker, "2026-10-20");
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        expect(await screen.findByRole("heading", { name: goal.title })).toBeInTheDocument();
        const did = screen.getByLabelText(`Did for ${goal.title}`);
        await user.type(did, "Kept editing the pinned period");
        const staged = await data.loadGoals();
        await seedCollections(data, { goalTrackers: [{ ...staged.trackers[0], lastBuiltPeriodStart: "2026-10-18", updatedAt: new Date().toISOString() }], goals: staged.goals, goalCheckIns: staged.checkIns });

        const warning = await screen.findByRole("alert");
        expect(warning).toHaveTextContent("This period’s deck was exported. Rebuild and export the deck again to include your check-in changes.");
        expect(within(warning).queryByRole("button", { name: "Reload current period" })).not.toBeInTheDocument();
        await user.click(within(warning).getByRole("button", { name: "Continue editing" }));
        expect(warning).not.toBeInTheDocument();
        expect(did).toHaveValue("Kept editing the pinned period");

        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());

        const saved = await data.loadGoals();
        expect(saved.checkIns).toHaveLength(1);
        expect(saved.checkIns[0]).toMatchObject({
            periodStart: "2026-10-18",
            did: "Kept editing the pinned period",
        });
        expect(saved.trackers[0].lastBuiltPeriodStart).toBe("2026-10-18");
    });

    it("Reload current period explicitly moves to the newly current grid period", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release" });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        const period = periodFor(tracker, "2026-10-20");
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        expect(await screen.findByRole("heading", { name: goal.title })).toBeInTheDocument();
        expect(screen.getByLabelText("Check-in period")).toHaveValue("2026-10-18");
        vi.setSystemTime(new Date(2026, 10, 2, 12));
        const staged = await data.loadGoals();
        await seedCollections(data, { goalTrackers: [{ ...staged.trackers[0], lastBuiltPeriodStart: "2026-10-18", updatedAt: new Date().toISOString() }], goals: staged.goals, goalCheckIns: staged.checkIns });
        const warning = await screen.findByRole("alert");
        expect(warning).toHaveTextContent("This period was already built elsewhere. You can keep editing it or reload the current period.");
        expect(within(warning).getByRole("button", { name: "Continue editing" })).toBeEnabled();
        await user.click(within(warning).getByRole("button", { name: "Reload current period" }));
        await waitFor(() => expect(screen.getByLabelText("Check-in period")).toHaveValue("2026-11-01"));
        expect(screen.queryByText(/already built elsewhere/)).not.toBeInTheDocument();

        await user.type(screen.getByLabelText(`Did for ${goal.title}`), "New current period");
        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());

        const saved = await data.loadGoals();
        expect(saved.checkIns).toHaveLength(1);
        expect(saved.checkIns[0]).toMatchObject({ periodStart: "2026-11-01", did: "New current period" });
    });

    it("excludes a goal from a past period that ended before the goal was created", async () => {
        vi.setSystemTime(new Date(2026, 9, 31, 12));
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const earlier = buildGoalFixture({
            id: "goal-earlier",
            trackerId: tracker.id,
            title: "Started earlier",
            sortOrder: 0,
        });
        const later = buildGoalFixture({
            id: "goal-later",
            trackerId: tracker.id,
            title: "Started later",
            sortOrder: 1,
            createdAt: "2026-10-25T12:00:00.000Z",
        });
        await seedCollections(data, { goalTrackers: [tracker], goals: [earlier, later] });
        const period = periodFor(tracker, "2026-10-31");
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        expect(await screen.findByRole("heading", { name: later.title })).toBeInTheDocument();
        await user.selectOptions(screen.getByLabelText("Check-in period"), "2026-10-04");
        await waitFor(() =>
            expect(screen.queryByRole("heading", { name: later.title })).not.toBeInTheDocument());
        expect(screen.getByRole("heading", { name: earlier.title })).toBeInTheDocument();

        await user.type(screen.getByLabelText(`Did for ${earlier.title}`), "Older progress");
        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());

        const saved = (await data.loadGoals()).checkIns;
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({
            goalId: earlier.id,
            periodStart: "2026-10-04",
            did: "Older progress",
        });
        expect(saved.some(row => row.goalId === later.id)).toBe(false);
    });

    it("includes an active goal created within the selected period", async () => {
        vi.setSystemTime(new Date(2026, 9, 31, 12));
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const created = buildGoalFixture({
            id: "goal-new",
            trackerId: tracker.id,
            title: "Created this period",
            createdAt: "2026-10-25T12:00:00.000Z",
        });
        await seedCollections(data, { goalTrackers: [tracker], goals: [created] });
        const period = periodFor(tracker, "2026-10-31");
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        expect(await screen.findByRole("heading", { name: created.title })).toBeInTheDocument();
        expect(screen.getByLabelText("Check-in period")).toHaveValue("2026-10-18");
        await user.type(screen.getByLabelText(`Did for ${created.title}`), "First check-in");
        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());

        const saved = (await data.loadGoals()).checkIns;
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({
            goalId: created.id,
            periodStart: "2026-10-18",
            did: "First check-in",
        });
    });

    it("retains a stored row for an excluded goal and period verbatim on save", async () => {
        vi.setSystemTime(new Date(2026, 9, 31, 12));
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const earlier = buildGoalFixture({
            id: "goal-earlier",
            trackerId: tracker.id,
            title: "Started earlier",
            sortOrder: 0,
        });
        const later = buildGoalFixture({
            id: "goal-later",
            trackerId: tracker.id,
            title: "Started later",
            sortOrder: 1,
            createdAt: "2026-10-25T12:00:00.000Z",
        });
        const legacy = buildGoalCheckInFixture({
            id: "legacy-row",
            goalId: later.id,
            periodStart: "2026-10-04",
            did: "Legacy before creation",
            planned: [{ text: "Old plan", dueDate: "2026-10-10" }],
            statusPill: "blocked",
            missReason: "Older reason",
            isFocus: true,
            createdAt: "2026-10-05T12:00:00.000Z",
            updatedAt: "2026-10-05T12:00:00.000Z",
        });
        await seedCollections(data, { goalTrackers: [tracker], goals: [earlier, later], goalCheckIns: [legacy] });
        // The stored row as the batch write boundary kept it.
        const storedLegacy = (await data.loadGoals()).checkIns.find(row => row.id === "legacy-row")!;
        const period = periodFor(tracker, "2026-10-31");
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        await screen.findByRole("heading", { name: earlier.title });
        await user.selectOptions(screen.getByLabelText("Check-in period"), "2026-10-04");
        await waitFor(() =>
            expect(screen.queryByRole("heading", { name: later.title })).not.toBeInTheDocument());

        await user.type(screen.getByLabelText(`Did for ${earlier.title}`), "Edited older goal");
        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());

        const saved = (await data.loadGoals()).checkIns;
        expect(saved).toHaveLength(2);
        expect(saved.find(row => row.id === "legacy-row")).toEqual(storedLegacy);
    });

    it("shows project evidence for a linked goal and persists an accepted task id", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { "app-1": backendTask() },
            logs: [log()],
        }));
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release", projectLink: { mode: "project", projectId: "project-1" } });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await data.savePMState({
            projects: { "project-1": project() },
            tasks: { "pm-1": pmTask() },
            meta: { initializedAt: "2026-10-01T00:00:00.000Z" },
        });
        const period = periodFor(tracker, "2026-10-20");
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        const card = await screen.findByRole("article", { name: goal.title });
        const checkbox = await within(card).findByRole("checkbox", { name: /^Evidence Ship the release for/ });
        expect(within(card).getByRole("heading", { name: "Evidence" })).toBeInTheDocument();
        expect(checkbox).not.toBeChecked();
        await user.click(checkbox);
        expect(checkbox).toBeChecked();

        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));

        const saved = (await data.loadGoals()).checkIns[0];
        expect(saved).toMatchObject({
            goalId: goal.id,
            periodStart: period.periodStart,
            evidenceTaskIds: ["pm-1"],
            did: "",
        });
    });

    it("shows evidence for a goal that inherits the tracker project", async () => {
        const data = new InMemoryDataAccess(makeAppState({
            tasks: { "app-1": backendTask() },
            logs: [log()],
        }));
        const tracker = buildGoalTrackerFixture({ projectId: "project-1" });
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release", projectLink: { mode: "inherit" } });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await data.savePMState({
            projects: { "project-1": project() },
            tasks: { "pm-1": pmTask() },
            meta: { initializedAt: "2026-10-01T00:00:00.000Z" },
        });
        const period = periodFor(tracker, "2026-10-20");
        await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        expect(await within(card).findByRole("checkbox", { name: /^Evidence Ship the release for/ })).toBeInTheDocument();
        expect(within(card).getByRole("heading", { name: "Evidence" })).toBeInTheDocument();
    });

    it("shows no evidence panel for an unlinked goal even when project data exists", async () => {
        const data = new InMemoryDataAccess(makeAppState({ tasks: { "app-1": backendTask() } }));
        const tracker = buildGoalTrackerFixture({ projectId: null });
        const goal = buildGoalFixture({ id: "goal-life", trackerId: tracker.id, title: "Life goal", projectLink: { mode: "inherit" } });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await data.savePMState({
            projects: { "project-1": project() },
            tasks: { "pm-1": pmTask() },
            meta: { initializedAt: "2026-10-01T00:00:00.000Z" },
        });
        const period = periodFor(tracker, "2026-10-20");
        await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        expect(within(card).queryByRole("region", { name: /Evidence/ })).not.toBeInTheDocument();
        expect(within(card).queryByRole("checkbox", { name: /^Evidence/ })).not.toBeInTheDocument();
        expect(screen.queryByText(/only tasks finalized through the timer/)).not.toBeInTheDocument();
    });

    it("shows no evidence panel for an explicit no-project goal even when the tracker has a project", async () => {
        const data = new InMemoryDataAccess(makeAppState({ tasks: { "app-1": backendTask() } }));
        const tracker = buildGoalTrackerFixture({ projectId: "project-1" });
        const goal = buildGoalFixture({ id: "goal-life", trackerId: tracker.id, title: "Life goal", projectLink: { mode: "none" } });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await data.savePMState({
            projects: { "project-1": project() },
            tasks: { "pm-1": pmTask() },
            meta: { initializedAt: "2026-10-01T00:00:00.000Z" },
        });
        const period = periodFor(tracker, "2026-10-20");
        await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        expect(within(card).queryByRole("region", { name: /Evidence/ })).not.toBeInTheDocument();
        expect(within(card).queryByRole("checkbox", { name: /^Evidence/ })).not.toBeInTheDocument();
    });

    it("starts current empty and fills it from In Progress tasks on request", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release", projectLink: { mode: "project", projectId: "project-1" } });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await data.savePMState({
            projects: { "project-1": project() },
            tasks: {
                "pm-a": pmTask({ id: "pm-a", title: "Alpha", status: "In Progress", appTaskId: undefined, sortOrder: 0 }),
                "pm-b": pmTask({ id: "pm-b", title: "Beta", status: "In Progress", appTaskId: undefined, sortOrder: 1 }),
            },
            meta: { initializedAt: "2026-10-01T00:00:00.000Z" },
        });
        const period = periodFor(tracker, "2026-10-20");
        const { user } = await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        const current = screen.getByLabelText(`Current for ${goal.title}`);
        expect(current).toHaveValue("");
        expect(within(card).queryByText(/In Progress:/)).not.toBeInTheDocument();

        const fill = await within(card).findByRole("button", { name: `Fill current from In Progress for ${goal.title}` });
        await user.click(fill);
        expect(current).toHaveValue("Alpha, Beta");
    });

    it("replaces hand-typed current with the In Progress titles", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release", projectLink: { mode: "project", projectId: "project-1" } });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await data.savePMState({
            projects: { "project-1": project() },
            tasks: {
                "pm-a": pmTask({ id: "pm-a", title: "Alpha", status: "In Progress", appTaskId: undefined, sortOrder: 0 }),
                "pm-b": pmTask({ id: "pm-b", title: "Beta", status: "In Progress", appTaskId: undefined, sortOrder: 1 }),
            },
            meta: { initializedAt: "2026-10-01T00:00:00.000Z" },
        });
        const period = periodFor(tracker, "2026-10-20");
        const { user } = await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        const current = screen.getByLabelText(`Current for ${goal.title}`);
        await user.type(current, "Handwritten");
        expect(current).toHaveValue("Handwritten");

        await user.click(await within(card).findByRole("button", { name: `Fill current from In Progress for ${goal.title}` }));
        expect(current).toHaveValue("Alpha, Beta");
    });

    it("offers no fill button for a past period and never writes current", async () => {
        vi.setSystemTime(new Date(2026, 10, 2, 12));
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release", projectLink: { mode: "project", projectId: "project-1" } });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await data.savePMState({
            projects: { "project-1": project() },
            tasks: {
                "pm-a": pmTask({ id: "pm-a", title: "Alpha", status: "In Progress", appTaskId: undefined, sortOrder: 0 }),
                "pm-b": pmTask({ id: "pm-b", title: "Beta", status: "In Progress", appTaskId: undefined, sortOrder: 1 }),
            },
            meta: { initializedAt: "2026-10-01T00:00:00.000Z" },
        });
        const period = periodFor(tracker, "2026-11-02");
        const { user } = await mountWizard(data, tracker.id, period, vi.fn());

        expect(await screen.findByRole("heading", { name: goal.title })).toBeInTheDocument();
        expect(screen.getByLabelText("Check-in period")).toHaveValue("2026-11-01");
        await user.selectOptions(screen.getByLabelText("Check-in period"), "2026-10-18");

        const card = await screen.findByRole("article", { name: goal.title });
        expect(within(card).queryByRole("button", { name: `Fill current from In Progress for ${goal.title}` })).not.toBeInTheDocument();
        expect(screen.getByLabelText(`Current for ${goal.title}`)).toHaveValue("");
    });

    it("offers no fill button for a goal with no project link", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture({ projectId: null });
        const goal = buildGoalFixture({ id: "goal-life", trackerId: tracker.id, title: "Life goal", projectLink: { mode: "inherit" } });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await data.savePMState({
            projects: { "project-1": project() },
            tasks: { "pm-a": pmTask({ id: "pm-a", title: "Alpha", status: "In Progress", appTaskId: undefined }) },
            meta: { initializedAt: "2026-10-01T00:00:00.000Z" },
        });
        const period = periodFor(tracker, "2026-10-20");
        await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        expect(within(card).queryByRole("button", { name: `Fill current from In Progress for ${goal.title}` })).not.toBeInTheDocument();
        expect(screen.getByLabelText(`Current for ${goal.title}`)).toHaveValue("");
    });

    it("offers no fill button when the linked project has no In Progress tasks", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release", projectLink: { mode: "project", projectId: "project-1" } });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await data.savePMState({
            projects: { "project-1": project() },
            tasks: { "pm-done": pmTask({ id: "pm-done", title: "Already done", status: "Done" }) },
            meta: { initializedAt: "2026-10-01T00:00:00.000Z" },
        });
        const period = periodFor(tracker, "2026-10-20");
        await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        expect(within(card).queryByRole("button", { name: `Fill current from In Progress for ${goal.title}` })).not.toBeInTheDocument();
        expect(screen.getByLabelText(`Current for ${goal.title}`)).toHaveValue("");
    });

    it("does not carry a current edit from another period into the open period", async () => {
        vi.setSystemTime(new Date(2026, 10, 2, 12));
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-ship", trackerId: tracker.id, title: "Ship the release", projectLink: { mode: "project", projectId: "project-1" } });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await data.savePMState({
            projects: { "project-1": project() },
            tasks: {
                "pm-a": pmTask({ id: "pm-a", title: "Alpha", status: "In Progress", appTaskId: undefined, sortOrder: 0 }),
                "pm-b": pmTask({ id: "pm-b", title: "Beta", status: "In Progress", appTaskId: undefined, sortOrder: 1 }),
            },
            meta: { initializedAt: "2026-10-01T00:00:00.000Z" },
        });
        const period = periodFor(tracker, "2026-11-02");
        const { user } = await mountWizard(data, tracker.id, period, vi.fn());

        const current = () => screen.getByLabelText(`Current for ${goal.title}`);
        expect(current()).toHaveValue("");
        await user.type(current(), "Handwritten");

        await user.selectOptions(screen.getByLabelText("Check-in period"), "2026-10-18");
        await waitFor(() => expect(current()).toHaveValue(""));

        await user.selectOptions(screen.getByLabelText("Check-in period"), "2026-11-01");
        await waitFor(() => expect(current()).toHaveValue(""));
    });

    it("renders the habit metric strip only for habit-linked goals", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const linked = buildGoalFixture({ id: "goal-habit", trackerId: tracker.id, title: "Practice", sortOrder: 0, metric: habitMetric("habit-1", 3) });
        const manual = buildGoalFixture({
            id: "goal-manual", trackerId: tracker.id, title: "Read books", sortOrder: 1,
            metric: { label: "Books", target: 2, current: 1, unit: "books", source: "manual", overridePinned: false },
        });
        const plain = buildGoalFixture({ id: "goal-plain", trackerId: tracker.id, title: "No metric", sortOrder: 2 });
        await seedCollections(data, { goalTrackers: [tracker], goals: [linked, manual, plain] });
        await seedCollections(data, { habits: [habit("habit-1")] });
        const period = periodFor(tracker, "2026-10-20");
        await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: linked.title });
        const strip = () => within(card).getByLabelText(`Habit metric for ${linked.title}`);
        await waitFor(() => expect(strip()).toHaveTextContent("0 of 3 sessions so far · 11 days left"));
        expect(within(card).getByRole("button", { name: `Insert habit metric into current for ${linked.title}` })).toBeInTheDocument();
        expect(screen.queryByLabelText(`Habit metric for ${manual.title}`)).not.toBeInTheDocument();
        expect(screen.queryByLabelText(`Habit metric for ${plain.title}`)).not.toBeInTheDocument();
    });

    it("uses the metric target instead of the 14 daily buckets for both the strip and inserted prose", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ trackerId: tracker.id, title: "Practice", metric: habitMetric("habit-1", 3) });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await seedCollections(data, { habits: [habit("habit-1")], habitCompletions: ["2026-10-18", "2026-10-19", "2026-10-20"].map(bucket => habitCompletion("habit-1", bucket)) });
        const period = periodFor(tracker, "2026-10-20");
        expect(period).toMatchObject({ periodStart: "2026-10-18", periodEnd: "2026-11-01" });
        const { user } = await mountWizard(data, tracker.id, period, vi.fn());
        const strip = await screen.findByLabelText(`Habit metric for ${goal.title}`);
        const sentence = "3 of 3 sessions so far · 11 days left · target hit";
        await waitFor(() => expect(within(strip).getByText(sentence, { exact: true })).toBeInTheDocument());
        const current = screen.getByLabelText(`Current for ${goal.title}`);
        expect(current).toHaveValue("");
        await user.click(within(strip).getByRole("button", { name: `Insert habit metric into current for ${goal.title}` }));
        expect(current).toHaveValue(sentence);
    });

    it("shows completed-period copy with short-by, over, and an exact hit for a past period", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const short = buildGoalFixture({ id: "goal-short", trackerId: tracker.id, title: "Short goal", sortOrder: 0, metric: habitMetric("habit-short", 8) });
        const over = buildGoalFixture({ id: "goal-over", trackerId: tracker.id, title: "Over goal", sortOrder: 1, metric: habitMetric("habit-over", 3) });
        const hit = buildGoalFixture({ id: "goal-hit", trackerId: tracker.id, title: "Hit goal", sortOrder: 2, metric: habitMetric("habit-hit", 5) });
        const buckets = ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"];
        await seedCollections(data, { goalTrackers: [tracker], goals: [short, over, hit] });
        await seedCollections(data, { habits: [habit("habit-short"), habit("habit-over"), habit("habit-hit")], habitCompletions: [
                ...buckets.map(bucket => habitCompletion("habit-short", bucket)),
                ...buckets.map(bucket => habitCompletion("habit-over", bucket)),
                ...buckets.map(bucket => habitCompletion("habit-hit", bucket)),
            ] });
        const period = periodFor(tracker, "2026-10-20");
        const { user } = await mountWizard(data, tracker.id, period, vi.fn());

        await screen.findByRole("article", { name: short.title });
        await user.selectOptions(screen.getByLabelText("Check-in period"), "2026-10-04");

        const strip = (title: string) => screen.getByLabelText(`Habit metric for ${title}`);
        await waitFor(() => expect(strip(short.title)).toHaveTextContent("5 of 8 sessions · short by 3"));
        expect(strip(over.title)).toHaveTextContent("5 of 3 sessions · 2 over");
        expect(strip(hit.title)).toHaveTextContent("5 of 5 sessions · target hit");
        expect(strip(short.title)).not.toHaveTextContent("so far");
        expect(strip(short.title)).not.toHaveTextContent("left");
    });

    it("singularizes one day left in an in-progress period", async () => {
        vi.setSystemTime(new Date(2026, 9, 30, 12));
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-habit", trackerId: tracker.id, title: "Practice", metric: habitMetric("habit-1", 3) });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await seedCollections(data, { habits: [habit("habit-1")] });
        const period = periodFor(tracker, "2026-10-30");
        await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        const strip = () => within(card).getByLabelText(`Habit metric for ${goal.title}`);
        await waitFor(() => expect(strip()).toHaveTextContent("0 of 3 sessions so far · 1 day left"));
        expect(strip()).not.toHaveTextContent("days left");
    });

    it("clamps days remaining at zero on the final day of the period", async () => {
        vi.setSystemTime(new Date(2026, 9, 31, 12));
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-habit", trackerId: tracker.id, title: "Practice", metric: habitMetric("habit-1", 3) });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await seedCollections(data, { habits: [habit("habit-1")] });
        const period = periodFor(tracker, "2026-10-31");
        await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        const strip = () => within(card).getByLabelText(`Habit metric for ${goal.title}`);
        await waitFor(() => expect(strip()).toHaveTextContent("0 of 3 sessions so far · 0 days left"));
        expect(strip()).not.toHaveTextContent("-1");
    });

    it("shows the explicit zero-bucket message without a fabricated rate or insert", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-habit", trackerId: tracker.id, title: "Practice", metric: habitMetric("habit-1", 2) });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await seedCollections(data, { habits: [habit("habit-1", "monthly")] });
        const period = periodFor(tracker, "2026-10-20");
        await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        const strip = () => within(card).getByLabelText(`Habit metric for ${goal.title}`);
        await waitFor(() => expect(strip()).toHaveTextContent("No buckets in this period."));
        expect(strip()).not.toHaveTextContent("0 of 0");
        expect(within(strip()).queryByRole("button")).not.toBeInTheDocument();
    });

    it("shows the unavailable state for a broken habit link without an insert affordance", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-habit", trackerId: tracker.id, title: "Practice", metric: habitMetric("habit-missing", 3) });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await seedCollections(data, { habits: [habit("habit-other")] });
        const period = periodFor(tracker, "2026-10-20");
        await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        const strip = () => within(card).getByLabelText(`Habit metric for ${goal.title}`);
        await waitFor(() => expect(strip()).toHaveTextContent("Habit metric unavailable: linked habit is missing."));
        expect(strip()).not.toHaveTextContent("0 of");
        expect(within(strip()).queryByRole("button")).not.toBeInTheDocument();
    });

    it("never writes current on mount or when habit completions change", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-habit", trackerId: tracker.id, title: "Practice", metric: habitMetric("habit-1", 3) });
        const stored = buildGoalCheckInFixture({
            id: "habit-row", goalId: goal.id, periodStart: "2026-10-18", current: "Typed by hand",
        });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal], goalCheckIns: [stored] });
        await seedCollections(data, { habits: [habit("habit-1")], habitCompletions: [habitCompletion("habit-1", "2026-10-18")] });
        const period = periodFor(tracker, "2026-10-20");
        const { user } = await mountWizard(
            data, tracker.id, period, vi.fn(),
            <HabitCheckButton habitId="habit-1" bucket="2026-10-19" />,
        );

        const card = await screen.findByRole("article", { name: goal.title });
        const strip = () => within(card).getByLabelText(`Habit metric for ${goal.title}`);
        const current = () => screen.getByLabelText(`Current for ${goal.title}`);
        await waitFor(() => expect(strip()).toHaveTextContent("1 of 3 sessions so far · 11 days left"));
        expect(current()).toHaveValue("Typed by hand");

        await user.click(screen.getByRole("button", { name: "check 2026-10-19" }));
        await waitFor(() => expect(strip()).toHaveTextContent("2 of 3 sessions so far · 11 days left"));
        expect(current()).toHaveValue("Typed by hand");
        expect(screen.getByLabelText(`Did for ${goal.title}`)).toHaveValue("");
    });

    it("preserves authored current byte-for-byte when switching periods with a habit strip", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ trackerId: tracker.id, title: "Practice", metric: habitMetric("habit-1", 3) });
        const authored = "  Typed by hand.\nKeep this spacing:  α & β.  ";
        const stored = buildGoalCheckInFixture({ goalId: goal.id, periodStart: "2026-10-18", current: authored });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal], goalCheckIns: [stored] });
        const storedRow = (await data.loadGoals()).checkIns[0];
        await seedCollections(data, { habits: [habit("habit-1")], habitCompletions: [habitCompletion("habit-1", "2026-10-18")] });
        const apply = vi.spyOn(data, "applyGoalChanges");
        try {
            const { user } = await mountWizard(data, tracker.id, periodFor(tracker, "2026-10-20"), vi.fn());
            const current = () => screen.getByLabelText(`Current for ${goal.title}`);
            const strip = () => screen.getByLabelText(`Habit metric for ${goal.title}`);
            await waitFor(() => expect(strip()).toHaveTextContent("1 of 3 sessions so far · 11 days left"));
            expect(current()).toHaveValue(authored);

            await user.selectOptions(screen.getByLabelText("Check-in period"), "2026-10-04");
            await waitFor(() => expect(strip()).toHaveTextContent("0 of 3 sessions · short by 3"));
            expect(current()).toHaveValue("");

            await user.selectOptions(screen.getByLabelText("Check-in period"), "2026-10-18");
            await waitFor(() => expect(strip()).toHaveTextContent("1 of 3 sessions so far · 11 days left"));
            expect(current()).toHaveValue(authored);
            expect((await data.loadGoals()).checkIns).toEqual([storedRow]);
            expect(apply).not.toHaveBeenCalled();
        } finally {
            apply.mockRestore();
        }
    });

    it("keeps current empty on the open period with a habit metric present and fills it on request", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({
            id: "goal-habit", trackerId: tracker.id, title: "Practice",
            projectLink: { mode: "project", projectId: "project-1" }, metric: habitMetric("habit-1", 3),
        });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await seedCollections(data, { habits: [habit("habit-1")], habitCompletions: [habitCompletion("habit-1", "2026-10-18")] });
        await data.savePMState({
            projects: { "project-1": project() },
            tasks: {
                "pm-a": pmTask({ id: "pm-a", title: "Alpha", status: "In Progress", appTaskId: undefined, sortOrder: 0 }),
                "pm-b": pmTask({ id: "pm-b", title: "Beta", status: "In Progress", appTaskId: undefined, sortOrder: 1 }),
            },
            meta: { initializedAt: "2026-10-01T00:00:00.000Z" },
        });
        const period = periodFor(tracker, "2026-10-20");
        const { user } = await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        const strip = () => within(card).getByLabelText(`Habit metric for ${goal.title}`);
        const current = () => screen.getByLabelText(`Current for ${goal.title}`);
        const fill = () => within(card).getByRole("button", { name: `Fill current from In Progress for ${goal.title}` });
        expect(current()).toHaveValue("");
        await waitFor(() => expect(strip()).toHaveTextContent("1 of 3 sessions so far · 11 days left"));

        await user.click(fill());
        expect(current()).toHaveValue("Alpha, Beta");

        await user.selectOptions(screen.getByLabelText("Check-in period"), "2026-10-04");
        await waitFor(() => expect(current()).toHaveValue(""));
        await waitFor(() => expect(strip()).toHaveTextContent("0 of 3 sessions · short by 3"));
        expect(within(card).queryByRole("button", { name: `Fill current from In Progress for ${goal.title}` })).not.toBeInTheDocument();
    });

    it("inserts the reading once, never duplicates it, and leaves the slip comparison unchanged", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-habit", trackerId: tracker.id, title: "Practice", metric: habitMetric("habit-1", 3) });
        const previousRow = buildGoalCheckInFixture({
            id: "previous-row", goalId: goal.id, periodStart: "2026-10-04",
            planned: [{ text: "Ship the migration", dueDate: null }],
        });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal], goalCheckIns: [previousRow] });
        await seedCollections(data, { habits: [habit("habit-1")], habitCompletions: ["2026-10-18", "2026-10-19", "2026-10-20"].map(bucket => habitCompletion("habit-1", bucket)) });
        const period = periodFor(tracker, "2026-10-20");
        const onClose = vi.fn();
        const { user } = await mountWizard(data, tracker.id, period, onClose);

        const card = await screen.findByRole("article", { name: goal.title });
        const strip = () => within(card).getByLabelText(`Habit metric for ${goal.title}`);
        const sentence = "3 of 3 sessions so far · 11 days left · target hit";
        await waitFor(() => expect(strip()).toHaveTextContent(sentence));

        const comparison = within(card).getByRole("heading", { name: "Did not do" }).closest("section") as HTMLElement;
        expect(within(comparison).getByText("Ship the migration")).toBeInTheDocument();

        const insert = () => screen.getByRole("button", { name: `Insert habit metric into current for ${goal.title}` });
        const current = () => screen.getByLabelText(`Current for ${goal.title}`);
        await user.click(insert());
        expect(current()).toHaveValue(sentence);
        expect(within(comparison).getByText("Ship the migration")).toBeInTheDocument();
        expect(screen.getByLabelText(`Did for ${goal.title}`)).toHaveValue("");

        await user.click(insert());
        expect(current()).toHaveValue(sentence);

        await user.click(screen.getByRole("button", { name: "Save check-ins" }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());

        const saved = (await data.loadGoals()).checkIns.find(row => row.periodStart === period.periodStart)!;
        expect(saved.current).toBe(sentence);
        expect(saved.did).toBe("");
        expect(unmetPlannedItems(previousRow, saved)).toEqual([{ text: "Ship the migration", dueDate: null }]);
    });

    it("appends the reading as a new line when current already has authored prose", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-habit", trackerId: tracker.id, title: "Practice", metric: habitMetric("habit-1", 3) });
        const stored = buildGoalCheckInFixture({
            id: "habit-row", goalId: goal.id, periodStart: "2026-10-18", current: "Typed by hand",
        });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal], goalCheckIns: [stored] });
        await seedCollections(data, { habits: [habit("habit-1")], habitCompletions: ["2026-10-18", "2026-10-19", "2026-10-20"].map(bucket => habitCompletion("habit-1", bucket)) });
        const period = periodFor(tracker, "2026-10-20");
        const { user } = await mountWizard(data, tracker.id, period, vi.fn());

        const card = await screen.findByRole("article", { name: goal.title });
        const strip = () => within(card).getByLabelText(`Habit metric for ${goal.title}`);
        const sentence = "3 of 3 sessions so far · 11 days left · target hit";
        await waitFor(() => expect(strip()).toHaveTextContent(sentence));

        const insert = () => screen.getByRole("button", { name: `Insert habit metric into current for ${goal.title}` });
        const current = () => screen.getByLabelText(`Current for ${goal.title}`);
        await user.click(insert());
        expect(current()).toHaveValue(`Typed by hand\n${sentence}`);
        await user.click(insert());
        expect(current()).toHaveValue(`Typed by hand\n${sentence}`);
    });

    it("updates the in-progress reading as completions arrive and shows a past period's final count", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const tracker = buildGoalTrackerFixture();
        const goal = buildGoalFixture({ id: "goal-habit", trackerId: tracker.id, title: "Practice", metric: habitMetric("habit-1", 3) });
        await seedCollections(data, { goalTrackers: [tracker], goals: [goal] });
        await seedCollections(data, { habits: [habit("habit-1")], habitCompletions: ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-18", "2026-10-19"].map(bucket => habitCompletion("habit-1", bucket)) });
        const period = periodFor(tracker, "2026-10-20");
        const { user } = await mountWizard(
            data, tracker.id, period, vi.fn(),
            <HabitCheckButton habitId="habit-1" bucket="2026-10-20" />,
        );

        const card = await screen.findByRole("article", { name: goal.title });
        const strip = () => within(card).getByLabelText(`Habit metric for ${goal.title}`);
        await waitFor(() => expect(strip()).toHaveTextContent("2 of 3 sessions so far · 11 days left"));

        await user.click(screen.getByRole("button", { name: "check 2026-10-20" }));
        await waitFor(() => expect(strip()).toHaveTextContent("3 of 3 sessions so far · 11 days left · target hit"));

        await user.selectOptions(screen.getByLabelText("Check-in period"), "2026-10-04");
        await waitFor(() => expect(strip()).toHaveTextContent("3 of 3 sessions · target hit"));
        expect(strip()).not.toHaveTextContent("so far");
    });
});
