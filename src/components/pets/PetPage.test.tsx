import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PetPage } from "./PetPage";
import { DataProvider } from "../../state/DataContext";
import { SyncProvider } from "../../state/SyncContext";
import { TauriCloseProvider } from "../../state/TauriCloseContext";
import { ToastProvider } from "../../state/ToastContext";
import { PetActivityProvider } from "../../state/PetActivityContext";
import { PetProvider } from "../../state/PetContext";
import { AppStateProvider } from "../../state/AppStateContext";
import { CalendarBusyProvider } from "../../state/CalendarBusyContext";
import { InMemoryDataAccess } from "../../lib/data/InMemoryDataAccess";
import { canonicalTimestamp } from "../../lib/data/sync/timestamps";
import type { GoogleCalendarDataAccess } from "../../lib/data/GoogleCalendarDataAccess";
import { makeAppState } from "../../test/mockTauri";
import { seedCollections } from "../../test/seedCollections";
import type {
    PetActivityRecord,
    PetActivityType,
    PetFlexibility,
    PetNapRecord,
    PetNotableEvent,
    PetProfile,
    PetScheduleItem,
    PetTrainingSkill,
    PetWeightEntry,
} from "../../state/types";

// CalendarBusyContext builds its production data access from the Supabase
// client; the provider tests inject their own access, so the client is unused.
vi.mock("../../lib/supabase", () => ({ supabase: {} }));

const OWNER = "owner-1";
const T0 = "2026-01-01T00:00:00.000Z";
/** Pinned reference time: 2026-09-17 15:00 local. */
const NOW = new Date(2026, 8, 17, 15, 0, 0, 0);

/**
 * Stored pet rows travel through the data layer's apply path, which writes
 * timestamp fields in canonical `…ffffffZ` form (as `StagedDataAccess` always
 * has). Assertions on stored rows compare that form.
 */
function stored(date: Date | string): string {
    return canonicalTimestamp(typeof date === "string" ? date : date.toISOString());
}

function at(hour: number, minute = 0): Date {
    return new Date(2026, 8, 17, hour, minute, 0, 0);
}

function profileRow(): PetProfile {
    return { id: "p1", name: "Buddy", birthDate: "2026-07-10", createdAt: T0, updatedAt: T0 };
}

function fixedItem(
    id: string,
    activityType: PetActivityType,
    label: string,
    time: string,
    options: { flexibility?: PetFlexibility; windowMinutes?: number } = {},
): PetScheduleItem {
    const [hours, minutes] = time.split(":").map(Number);
    const startMinutes = hours * 60 + minutes;
    const windowMinutes = options.windowMinutes ?? 0;
    return {
        id,
        activityType,
        label,
        flexibility: options.flexibility ?? "fixed",
        priority: 0,
        recurrence: { mode: "fixed-time", time, startMinutes, endMinutes: startMinutes + windowMinutes },
        isActive: true,
        createdAt: T0,
        updatedAt: T0,
    };
}

function intervalItem(id: string, activityType: PetActivityType, label: string, minMinutes: number, maxMinutes: number): PetScheduleItem {
    return {
        id,
        activityType,
        label,
        flexibility: "flexible",
        priority: 0,
        recurrence: { mode: "interval", minMinutes, maxMinutes },
        isActive: true,
        createdAt: T0,
        updatedAt: T0,
    };
}

function activityRow(id: string, activityType: PetActivityType, timestamp: Date): PetActivityRecord {
    return { id, activityType, timestamp: timestamp.toISOString(), createdAt: T0 };
}

function skillRow(id: string, label: string, resolved = false): PetTrainingSkill {
    return {
        id,
        label,
        notes: "",
        status: resolved ? "reliable" : "introduced",
        resolvedAt: resolved ? T0 : null,
        createdAt: T0,
        updatedAt: T0,
    };
}

function napRow(id: string, start: Date, end: Date | null): PetNapRecord {
    return { id, start: start.toISOString(), end: end ? end.toISOString() : null, createdAt: T0, updatedAt: T0 };
}

function notableEventRow(id: string, title: string, timestamp: Date): PetNotableEvent {
    return { id, title, notes: "", timestamp: timestamp.toISOString(), createdAt: T0, updatedAt: T0 };
}

function wrap(data: InMemoryDataAccess) {
    return (
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId={OWNER}>
                    <AppStateProvider>
                    <ToastProvider>
                        <PetProvider><PetActivityProvider><PetPage /></PetActivityProvider></PetProvider>
                    </ToastProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>
    );
}

type BusyAccess = Pick<GoogleCalendarDataAccess, "fetchBusyIntervals">;

/** A contiguous busy run 14:00–14:30, reported as one healthy source. */
function busyAccess(): BusyAccess {
    const access: BusyAccess = { fetchBusyIntervals: vi.fn<BusyAccess["fetchBusyIntervals"]>() };
    vi.mocked(access.fetchBusyIntervals).mockResolvedValue({
        intervals: [{ start: at(14).toISOString(), end: at(14, 30).toISOString() }],
        refreshedAt: NOW.toISOString(),
        sources: [{ connectionId: "connection-1", accountEmail: null, calendarCount: 1, busyMinutes: 30, errorCode: null }],
    });
    return access;
}

function wrapWithCalendar(data: InMemoryDataAccess, access: BusyAccess) {
    return (
        <TauriCloseProvider>
            <DataProvider dataAccess={data}>
                <SyncProvider ownerId={OWNER}>
                    <AppStateProvider>
                        <CalendarBusyProvider dataAccess={access}>
                            <ToastProvider>
                                <PetProvider><PetActivityProvider><PetPage /></PetActivityProvider></PetProvider>
                            </ToastProvider>
                        </CalendarBusyProvider>
                    </AppStateProvider>
                </SyncProvider>
            </DataProvider>
        </TauriCloseProvider>
    );
}

async function seedNapFlowData(data: InMemoryDataAccess) {
    await data.savePetProfile(profileRow());
    await seedCollections(data, { petSchedule: [
        intervalItem("potty", "potty", "Potty", 60, 90),
        fixedItem("play", "playtime", "Playtime", "15:30", { flexibility: "flexible" }),
        fixedItem("dinner", "feeding", "Dinner", "18:00"),
    ] });
    await seedCollections(data, { petActivity: [activityRow("a1", "potty", at(13, 20))] });
    await seedCollections(data, { petNaps: [napRow("n1", at(14, 0), null)] });
}

beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
});

afterEach(() => {
    vi.useRealTimers();
});

describe("PetPage", () => {
    it("fulfills a due-now fixed item from its schedule card", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [fixedItem("meal", "feeding", "Meal", "15:00")] });
        render(wrap(data));
        await screen.findByText("due now");
        fireEvent.click(screen.getByRole("button", { name: /Log meal/ }));
        expect(screen.queryByText("due now")).toBeNull();
        expect(screen.queryByRole("alert", { name: "Overdue care items" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Show full day" }));
        expect(screen.getByText("done at 3:00 PM")).toBeInTheDocument();
        await waitFor(async () => expect(await data.loadPetActivityRecords()).toEqual([
            expect.objectContaining({ activityType: "feeding", timestamp: stored(NOW), scheduleItemId: "meal" }),
        ]));
    });

    it.each([
        ["card", "feeding"], ["banner", "feeding"],
        ["card", "playtime"], ["banner", "playtime"],
    ] as const)("fulfills a late fixed item from the %s after a later %s item starts", async (surface, laterType) => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [
            fixedItem("breakfast", "feeding", "Breakfast", "08:00"),
            fixedItem("later", laterType, "Later care", "12:00"),
        ] });
        const view = render(wrap(data));
        await screen.findByText("Today's schedule");
        const logBreakfast = () => {
            const target = surface === "banner"
                ? screen.getByRole("alert", { name: "Overdue care items" })
                : screen.getByText("Breakfast").closest("article")!;
            fireEvent.click(within(target).getByRole("button", { name: /Log breakfast/ }));
        };
        logBreakfast();
        expect(screen.queryByRole("button", { name: /Log breakfast/ })).toBeNull();
        expect(screen.getByRole("alert", { name: "Overdue care items" })).not.toHaveTextContent("Breakfast");
        expect(screen.getByRole("alert", { name: "Overdue care items" })).toHaveTextContent("Later care");
        expect(screen.getByText("Done today: 1 feeding")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Show full day" }));
        expect(within(screen.getByText("Breakfast").closest("article")!).getByText("done at 3:00 PM")).toBeInTheDocument();
        expect(within(screen.getByText("Later care").closest("article")!).queryByText(/done at/)).toBeNull();
        await waitFor(async () => expect(await data.loadPetActivityRecords()).toEqual([
            expect.objectContaining({
                activityType: "feeding", timestamp: stored(NOW),
                scheduleItemId: "breakfast", scheduleOccurrenceStart: stored(at(8)),
            }),
        ]));

        fireEvent.click(screen.getByRole("button", { name: "Undo" }));
        expect(screen.getByRole("alert", { name: "Overdue care items" })).toHaveTextContent("Breakfast");
        await waitFor(async () => expect(await data.loadPetActivityRecords()).toEqual([]));
        logBreakfast();
        await waitFor(async () => expect(await data.loadPetActivityRecords()).toHaveLength(1));
        view.unmount();
        const reloaded = render(wrap(data));
        await screen.findByText("Today's schedule");
        expect(screen.queryByRole("button", { name: /Log breakfast/ })).toBeNull();
        expect(screen.getByRole("alert", { name: "Overdue care items" })).toHaveTextContent("Later care");
        reloaded.unmount();
        vi.setSystemTime(new Date(2026, 8, 18, 15));
        render(wrap(data));
        await screen.findByText("Today's schedule");
        expect(screen.getByRole("alert", { name: "Overdue care items" })).toHaveTextContent("Breakfast");
    });

    it("waits for configured hours before rendering the Today schedule", async () => {
        vi.setSystemTime(at(23));
        const data = new InMemoryDataAccess(makeAppState());
        await data.updateSettings({ ...makeAppState().settings, start_of_day: "20:00", end_of_day: "08:00" });
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [fixedItem("lunch", "feeding", "Lunch", "12:00")] });
        const fetchState = data.fetchState.bind(data);
        let release!: () => void;
        const pending = new Promise<void>((resolve) => { release = resolve; });
        vi.spyOn(data, "fetchState").mockImplementationOnce(async () => { await pending; return fetchState(); });
        render(wrap(data));
        expect(screen.queryByText("Today's schedule")).toBeNull();
        release();
        await waitFor(() => expect(screen.getByText("Today's schedule")).toBeInTheDocument());
        expect(screen.getByText(/1 fixed-time item is outside this window/)).toBeInTheDocument();
    });

    it("renders and reflows within a configured overnight window", async () => {
        vi.setSystemTime(at(23));
        const data = new InMemoryDataAccess(makeAppState());
        await data.updateSettings({ ...makeAppState().settings, start_of_day: "20:00", end_of_day: "08:00" });
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [
            fixedItem("walk", "playtime", "Night walk", "23:30", { flexibility: "flexible" }),
            fixedItem("lunch", "feeding", "Lunch", "12:00"),
        ] });
        await seedCollections(data, { petNaps: [napRow("night", at(22), null)] });
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("11:30 PM")).toBeInTheDocument());
        expect(screen.getByText(/1 fixed-time item is outside this window/)).toBeInTheDocument();
        expect(screen.queryByText("Lunch")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: /Napping/ }));
        expect(await screen.findByRole("dialog", { name: "Nap reflow suggestion" })).toHaveTextContent("12:30 AM");
    });

    it("explains a wake after the configured schedule day ends", async () => {
        vi.setSystemTime(at(22, 45));
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [fixedItem("walk", "playtime", "Evening walk", "21:45", { flexibility: "flexible" })] });
        await seedCollections(data, { petNaps: [napRow("late", at(21, 30), null)] });
        render(wrap(data));

        await waitFor(() => expect(screen.getByText(/Schedule ended at 10:00 PM/)).toBeInTheDocument());
        fireEvent.click(screen.getByRole("button", { name: /Napping/ }));
        expect(await screen.findByText("The schedule day has ended. There are no remaining items to shift.")).toBeInTheDocument();
        expect(screen.queryByRole("dialog", { name: "Nap reflow suggestion" })).toBeNull();
    });

    it("runs the first-run onboarding from birth date to first schedule items", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("When was your puppy born?")).toBeInTheDocument());
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Buddy" } });
        fireEvent.change(screen.getByLabelText("Birth date"), { target: { value: "2026-07-10" } });
        fireEvent.click(screen.getByRole("button", { name: "Save profile" }));

        await waitFor(() => expect(screen.getByText("Add your first schedule items")).toBeInTheDocument());
        const saved = await data.loadPetProfile();
        expect(saved).toMatchObject({ name: "Buddy", birthDate: "2026-07-10" });
        expect(screen.getByText(/9 weeks old/)).toBeInTheDocument();
    });

    it("adds the first schedule items and notes a mid-day start gracefully", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("Add your first schedule items")).toBeInTheDocument());
        fireEvent.click(screen.getByRole("button", { name: "+ Add schedule item" }));
        fireEvent.change(screen.getByLabelText("Label"), { target: { value: "Evening meal" } });
        fireEvent.change(screen.getByLabelText("Activity"), { target: { value: "feeding" } });
        fireEvent.change(screen.getByLabelText("Flexibility"), { target: { value: "fixed" } });
        fireEvent.click(screen.getByRole("combobox", { name: "Time hour" }));
        fireEvent.click(screen.getByRole("option", { name: "6" }));
        fireEvent.click(screen.getByRole("button", { name: "PM" }));
        fireEvent.click(screen.getByRole("button", { name: "Add schedule item" }));

        await waitFor(() => expect(screen.getByText("Today's schedule")).toBeInTheDocument());
        expect(screen.getByText("6:00 PM")).toBeInTheDocument();
        expect(screen.getByText(/Tracking started mid-day/)).toBeInTheDocument();
        const items = await data.loadPetScheduleItems();
        expect(items[0].recurrence).toMatchObject({ mode: "fixed-time", time: "18:00" });
    });

    it.each([
        fixedItem("remove", "feeding", "Evening meal", "18:00"),
        intervalItem("remove", "feeding", "Evening meal", 60, 90),
    ])("removes a $recurrence.mode item and keeps other items and care history after reload", async (item) => {
        const data = new InMemoryDataAccess(makeAppState());
        const remaining = fixedItem("play", "playtime", "Evening play", "19:00");
        const history = [activityRow("a1", "feeding", at(8)), activityRow("a2", "playtime", at(9))];
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [item, remaining] });
        await seedCollections(data, { petActivity: history });
        // Compare against the rows as the batch write boundary stored them
        // (canonical timestamps, store-owned Edit times).
        const storedRemaining = (await data.loadPetScheduleItems()).find(row => row.id === remaining.id)!;
        const storedHistory = await data.loadPetActivityRecords();
        const saveHistory = vi.spyOn(data, "applyPetActivityChanges");
        const view = render(wrap(data));

        const removeButtons = await screen.findAllByRole("button", { name: "Remove Evening meal from schedule" });
        fireEvent.click(removeButtons[0]);
        expect(screen.queryByText("Evening meal")).toBeNull();
        expect(screen.getByText("Evening play")).toBeInTheDocument();
        expect(screen.getByText("Done today: 1 playtime, 1 feeding")).toBeInTheDocument();
        await waitFor(async () => expect(await data.loadPetScheduleItems()).toEqual([storedRemaining]));
        expect(await data.loadPetActivityRecords()).toEqual(storedHistory);
        expect(saveHistory).not.toHaveBeenCalled();

        view.unmount();
        // Reload on the following day: removed items must not recur.
        vi.setSystemTime(new Date(2026, 8, 18, 15));
        render(wrap(data));
        await screen.findByText("Today's schedule");
        fireEvent.click(screen.getByRole("button", { name: "Show full day" }));
        expect(screen.queryByText("Evening meal")).toBeNull();
        expect(screen.getByText("Evening play")).toBeInTheDocument();
        expect(await data.loadPetScheduleItems()).toEqual([storedRemaining]);
        expect(await data.loadPetActivityRecords()).toEqual(storedHistory);
    });

    it("removes the last completed item from the full day without deleting its history", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const history = [activityRow("a1", "feeding", at(8, 5))];
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [fixedItem("breakfast", "feeding", "Breakfast", "08:00", { windowMinutes: 30 })] });
        await seedCollections(data, { petActivity: history });
        const storedHistory = await data.loadPetActivityRecords();
        const view = render(wrap(data));

        await screen.findByText("Today's schedule");
        fireEvent.click(screen.getByRole("button", { name: "Show full day" }));
        expect(screen.getByText("done at 8:05 AM")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Remove Breakfast from schedule" }));
        expect(screen.getByText("Add your first schedule items")).toBeInTheDocument();
        await waitFor(async () => expect(await data.loadPetScheduleItems()).toEqual([]));
        expect(await data.loadPetActivityRecords()).toEqual(storedHistory);

        view.unmount();
        render(wrap(data));
        await screen.findByText("Add your first schedule items");
        expect(screen.queryByText("Breakfast")).toBeNull();
        expect(await data.loadPetActivityRecords()).toEqual(storedHistory);
    });

    it.each([at(15), at(23)])("can manage items with no visible occurrences at %s", async (time) => {
        vi.setSystemTime(time);
        const data = new InMemoryDataAccess(makeAppState());
        await data.updateSettings({ ...makeAppState().settings, start_of_day: "08:00", end_of_day: "22:00" });
        const remaining = fixedItem("dinner", "feeding", "Dinner", "18:00");
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [fixedItem("early", "playtime", "Early walk", "04:00"), remaining] });
        const storedRemaining = (await data.loadPetScheduleItems()).find(row => row.id === remaining.id)!;
        render(wrap(data));

        await screen.findByText("Today's schedule");
        expect(screen.queryByText("Early walk")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Manage schedule items" }));
        const manager = screen.getByRole("region", { name: "Manage schedule items" });
        fireEvent.click(within(manager).getByRole("button", { name: "Remove Early walk from schedule" }));
        expect(within(manager).queryByText("Early walk")).toBeNull();
        expect(within(manager).getByText("Dinner")).toBeInTheDocument();
        await waitFor(async () => expect(await data.loadPetScheduleItems()).toEqual([storedRemaining]));
    });

    it("does not mark a newly added interval item overdue", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("Add your first schedule items")).toBeInTheDocument());
        fireEvent.click(screen.getByRole("button", { name: "+ Add schedule item" }));
        fireEvent.change(screen.getByLabelText("Label"), { target: { value: "Potty break" } });
        fireEvent.change(screen.getByLabelText("Recurrence"), { target: { value: "interval" } });
        fireEvent.click(screen.getByRole("button", { name: "Add schedule item" }));

        await waitFor(() => expect(screen.getByText("Today's schedule")).toBeInTheDocument());
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.getByText(/next potty break ~4:30 PM/)).toBeInTheDocument();
    });

    it("collapses completed items into the summary strip and expands the full day", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [
            fixedItem("feed1", "feeding", "Breakfast", "08:00", { windowMinutes: 30 }),
            fixedItem("train1", "training", "Clicker practice", "13:00"),
        ] });
        await seedCollections(data, { petActivity: [
            activityRow("a1", "feeding", at(8, 5)),
            activityRow("a2", "training", at(13, 5)),
        ] });
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("Today's schedule")).toBeInTheDocument());
        expect(screen.getByText("Done today: 1 training, 1 feeding")).toBeInTheDocument();
        expect(screen.queryByText("done at 8:05 AM")).toBeNull();
        expect(screen.getByText("Nothing else due today. 🎉")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Show full day" }));
        expect(screen.getByText("done at 8:05 AM")).toBeInTheDocument();
        expect(screen.getByText("done at 1:05 PM")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Show upcoming only" }));
        expect(screen.queryByText("done at 8:05 AM")).toBeNull();
    });

    it("logs an unscheduled potty from the persistent bar through the single write path", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [intervalItem("potty", "potty", "Potty", 60, 90)] });
        await seedCollections(data, { petActivity: [activityRow("a1", "potty", at(13, 30))] });
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("Today's schedule")).toBeInTheDocument());
        expect(screen.getByText("due now")).toBeInTheDocument();
        expect(screen.queryByRole("alert")).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "🚽 Potty" }));
        await waitFor(() => expect(screen.getByText("Logged potty")).toBeInTheDocument());
        expect(screen.getByText("Done today: 2 potty")).toBeInTheDocument();
        // The interval re-anchors to the fresh record, so the next potty is ~16:00.
        expect(screen.getByText(/next potty ~4:00 PM/)).toBeInTheDocument();

        const records = await data.loadPetActivityRecords();
        expect(records).toHaveLength(2);
        expect(records.some((record) => record.timestamp === stored(NOW))).toBe(true);
    });

    it("logs quick training from the persistent bar and restores its interval when undone", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [intervalItem("training", "training", "Training", 60, 90)] });
        await seedCollections(data, { petActivity: [activityRow("a1", "training", at(13, 0))] });
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("Today's schedule")).toBeInTheDocument());
        const pottyButton = screen.getByRole("button", { name: /Potty/ });
        const trainingButton = screen.getByRole("button", { name: /🎓 Training/ });
        expect(pottyButton.parentElement).toBe(trainingButton.parentElement);
        expect(screen.getByRole("alert")).toHaveTextContent("Training was due 30 min ago");

        fireEvent.click(trainingButton);
        await waitFor(() => expect(screen.getByRole("dialog", { name: "Tag training session" })).toBeInTheDocument());
        expect(screen.getByText(/next training ~4:00 PM/)).toBeInTheDocument();
        expect((await data.loadPetActivityRecords()).some((record) => record.timestamp === stored(NOW))).toBe(true);

        fireEvent.click(screen.getByRole("button", { name: "Undo" }));
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Tag training session" })).toBeNull());
        await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Training was due 30 min ago"));
        expect(screen.getByText("2:00 PM")).toBeInTheDocument();
        expect(screen.getByText("overdue 30m")).toBeInTheDocument();
        expect(await data.loadPetActivityRecords()).toEqual([expect.objectContaining({ id: "a1" })]);
    });

    it("offers optional skill tagging after a one-tap training log while keeping Undo", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [fixedItem("train", "training", "Training", "15:00")] });
        await seedCollections(data, { petTrainingSkills: [skillRow("sit", "Sit"), skillRow("stay", "Stay", true)] });
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("Today's schedule")).toBeInTheDocument());
        fireEvent.click(screen.getByRole("button", { name: /🎓 Training/ }));
        const prompt = await waitFor(() => screen.getByRole("dialog", { name: "Tag training session" }));
        expect(screen.getByTestId("toast-message")).toHaveTextContent("Logged training");
        expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Undo" }));
        await waitFor(() => expect(prompt).not.toBeInTheDocument());
        await waitFor(async () => expect(await data.loadPetActivityRecords()).toEqual([]));

        fireEvent.click(screen.getByRole("button", { name: /🎓 Training/ }));
        const skipPrompt = await waitFor(() => screen.getByRole("dialog", { name: "Tag training session" }));

        expect(screen.getByRole("checkbox", { name: "Stay" })).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Skip" }));
        await waitFor(() => expect(skipPrompt).not.toBeInTheDocument());
        expect((await data.loadPetActivityRecords())[0]).not.toHaveProperty("skillIds");

        fireEvent.click(screen.getByRole("button", { name: "Undo" }));
        await waitFor(async () => expect(await data.loadPetActivityRecords()).toEqual([]));
        fireEvent.click(screen.getByRole("button", { name: /🎓 Training/ }));
        await waitFor(() => expect(screen.getByRole("dialog", { name: "Tag training session" })).toBeInTheDocument());
        fireEvent.click(screen.getByRole("checkbox", { name: "Sit" }));
        fireEvent.click(screen.getByRole("button", { name: "Save tags" }));
        await waitFor(async () => expect((await data.loadPetActivityRecords())[0].skillIds).toEqual(["sit"]));

        fireEvent.click(screen.getByRole("button", { name: /Potty/ }));
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Tag training session" })).toBeNull());
    });

    it("shows the overdue banner with its inline fix action", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [intervalItem("potty", "potty", "Potty", 60, 90)] });
        await seedCollections(data, { petActivity: [activityRow("a1", "potty", at(12, 0))] });
        render(wrap(data));

        await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
        expect(screen.getByRole("alert")).toHaveTextContent("Potty was due 90 min ago");

        fireEvent.click(screen.getByRole("button", { name: "Log potty" }));
        await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
        expect(screen.getByText("Done today: 2 potty")).toBeInTheDocument();
        expect(screen.getByText("Logged potty")).toBeInTheDocument();
    });

    it("pauses the schedule during a nap and proposes a reflow on wake-up", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedNapFlowData(data);
        render(wrap(data));

        await waitFor(() => expect(screen.getByText(/Buddy's napping/)).toBeInTheDocument());
        expect(screen.getByText(/next potty ~3:20 PM/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /Napping — 60m/ })).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: /Napping — 60m/ }));

        const panel = await waitFor(() => screen.getByRole("dialog", { name: "Nap reflow suggestion" }));
        expect(panel).toHaveTextContent("The nap ran 60 minutes.");
        expect(panel).toHaveTextContent("↺ potty → 3:00 PM (was 2:20 PM)");
        expect(panel).toHaveTextContent("↺ playtime → 4:30 PM (was 3:30 PM)");
        const endedNap = (await data.loadPetNapRecords())[0];
        expect(endedNap.end).toBe(stored(NOW));

        fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(screen.getByText("4:30 PM")).toBeInTheDocument();
        expect(screen.getByText("due now")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "✓ Log potty" })).toBeInTheDocument();

        const items = await data.loadPetScheduleItems();
        const playtime = items.find((item) => item.id === "play");
        expect(playtime?.recurrence).toMatchObject({ mode: "fixed-time", time: "16:30", startMinutes: 990 });
        const dinner = items.find((item) => item.id === "dinner");
        expect(dinner?.recurrence).toMatchObject({ time: "18:00" });
    });

    it("Adjust skips the reflow suggestion and keeps the original times", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedNapFlowData(data);
        render(wrap(data));

        await waitFor(() => expect(screen.getByRole("button", { name: /Napping — 60m/ })).toBeInTheDocument());
        fireEvent.click(screen.getByRole("button", { name: /Napping — 60m/ }));
        await waitFor(() => screen.getByRole("dialog", { name: "Nap reflow suggestion" }));

        fireEvent.click(screen.getByRole("button", { name: "Adjust" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(screen.getByText("3:30 PM")).toBeInTheDocument();
        const items = await data.loadPetScheduleItems();
        expect(items.find((item) => item.id === "play")?.recurrence).toMatchObject({ time: "15:30" });
    });

    it("adds notable events with a computed age stamp and filters by date range", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("No weight logged yet")).toBeInTheDocument());
        fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
        await waitFor(() => expect(screen.getByText("No notable events yet.")).toBeInTheDocument());

        // Today's default date: 2026-09-17 is 9 weeks after the 2026-07-10 birth.
        fireEvent.change(screen.getByLabelText("Event"), { target: { value: "First reliable sit" } });
        fireEvent.click(screen.getByRole("button", { name: "Add event" }));
        await waitFor(() => expect(screen.getByText("at 9 weeks: First reliable sit")).toBeInTheDocument());

        // A backdated event is stamped with the age at the event time.
        fireEvent.change(screen.getByLabelText("Event"), { target: { value: "First wag" } });
        fireEvent.change(screen.getByLabelText("Event date"), { target: { value: "2026-08-21" } });
        fireEvent.click(screen.getByRole("button", { name: "Add event" }));
        await waitFor(() => expect(screen.getByText("at 6 weeks: First wag")).toBeInTheDocument());

        // Chronological, newest first.
        const entries = screen.getAllByRole("listitem").map((item) => item.textContent);
        expect(entries[0]).toContain("First reliable sit");
        expect(entries[1]).toContain("First wag");

        // Date-range filtering over the event list.
        fireEvent.change(screen.getByLabelText("Filter from"), { target: { value: "2026-08-01" } });
        fireEvent.change(screen.getByLabelText("Filter to"), { target: { value: "2026-08-31" } });
        expect(screen.queryByText("at 9 weeks: First reliable sit")).toBeNull();
        expect(screen.getByText("at 6 weeks: First wag")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Clear dates" }));
        expect(screen.getByText("at 9 weeks: First reliable sit")).toBeInTheDocument();

        expect(await data.loadPetNotableEvents()).toHaveLength(2);
    });

    it("corrects a notable event in place and offers no delete", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petNotableEvents: [notableEventRow("e1", "First reliable sit", new Date(2026, 7, 21, 12, 0))] });
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("No weight logged yet")).toBeInTheDocument());
        fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
        await waitFor(() => expect(screen.getByText("at 6 weeks: First reliable sit")).toBeInTheDocument());

        fireEvent.click(screen.getByRole("button", { name: "Edit First reliable sit" }));
        fireEvent.change(screen.getByLabelText("Edit event"), {
            target: { value: "First reliable sit (hand signal)" },
        });
        fireEvent.change(screen.getByLabelText("Edit date"), { target: { value: "2026-12-25" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() =>
            expect(screen.getByText("at 24 weeks: First reliable sit (hand signal)")).toBeInTheDocument(),
        );

        // Curated history: no delete control exists anywhere in the tab.
        expect(screen.queryByRole("button", { name: /delete|remove/i })).toBeNull();

        const [saved] = await data.loadPetNotableEvents();
        expect(saved).toMatchObject({ id: "e1", title: "First reliable sit (hand signal)", createdAt: stored(T0) });
        expect(saved.updatedAt).not.toBe(T0);
    });

    it("keeps mechanical records out of the notable timeline", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petActivity: [activityRow("a1", "potty", at(13, 0))] });
        await seedCollections(data, { petNaps: [napRow("n1", at(14, 0), at(15, 0))] });
        await seedCollections(data, { petWeights: [
            { id: "w1", timestamp: at(9, 0).toISOString(), weight: 4.2, createdAt: T0, updatedAt: T0 },
        ] });
        await seedCollections(data, { petNotableEvents: [notableEventRow("e1", "First reliable sit", new Date(2026, 7, 21, 12, 0))] });
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
        await waitFor(() => expect(screen.getByText("at 6 weeks: First reliable sit")).toBeInTheDocument());

        // Only the manually-created notable event is listed, never potty/nap/weight rows.
        const entries = screen.getAllByRole("listitem");
        expect(entries).toHaveLength(1);
        expect(entries[0]).toHaveTextContent("at 6 weeks: First reliable sit");
    });

    it("requires the pet profile before allowing timeline events", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
        await waitFor(() => expect(screen.getByText(/Today tab/)).toBeInTheDocument());
        expect(screen.queryByRole("button", { name: "Add event" })).toBeNull();
        expect(screen.queryByLabelText("Event")).toBeNull();
        expect(await data.loadPetNotableEvents()).toEqual([]);
    });

    it("rejects a blank notable event title without persisting", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
        await waitFor(() => expect(screen.getByText("No notable events yet.")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("Event"), { target: { value: "   " } });
        fireEvent.click(screen.getByRole("button", { name: "Add event" }));
        await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/title/i));
        expect(await data.loadPetNotableEvents()).toEqual([]);
    });

    it("creates, advances, and collects a completed training skill as a stamp", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Training" }));
        await waitFor(() => expect(screen.getByText("What your pet is learning right now.")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("Skill"), { target: { value: "Sit" } });
        fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
        await waitFor(() => expect(screen.getByText("Sit")).toBeInTheDocument());
        expect(await data.loadPetTrainingSkills()).toHaveLength(1);

        fireEvent.click(screen.getByRole("button", { name: "Advance Sit" }));
        await waitFor(() => expect(screen.getByText("Progressing")).toBeInTheDocument());
        fireEvent.click(screen.getByRole("button", { name: "Advance Sit" }));
        await waitFor(() => expect(screen.getByText("Reliable")).toBeInTheDocument());
        // Reliable is the end of the line: no further advance control.
        expect(screen.queryByRole("button", { name: "Advance Sit" })).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Mark done Sit" }));
        await waitFor(async () => expect((await data.loadPetTrainingSkills())[0].resolvedAt).not.toBeNull());
        await waitFor(() => expect(screen.getByText("No skills in progress yet.")).toBeInTheDocument());

        // The completed skill now appears as a stamp in the gallery.
        expect(screen.getByText("Skill Stamps")).toBeInTheDocument();
        expect(screen.getByText("1 skill collected.")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Reopen Sit" })).toBeInTheDocument();
    });

    it("logs and edits tagged training sessions, including resolved and unknown skills", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedCollections(data, { petTrainingSkills: [skillRow("sit", "Sit"), skillRow("stay", "Stay", true)] });
        await seedCollections(data, { petActivity: [{
            ...activityRow("session-1", "training", at(14)),
            skillIds: ["missing-skill", "other-missing"],
        }] });
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Training" }));
        await waitFor(() => expect(screen.getByText("Recent training sessions")).toBeInTheDocument());
        expect(screen.getByText("Unknown skill (missing-skill)")).toBeInTheDocument();
        expect(screen.getByText("Unknown skill (other-missing)")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: /^Edit tags for/ }));
        fireEvent.click(screen.getByRole("button", { name: "Edit session skills" }));
        expect(screen.getByRole("checkbox", { name: "Stay" })).toBeInTheDocument();
        fireEvent.click(screen.getByRole("checkbox", { name: "Sit" }));
        fireEvent.click(screen.getByRole("button", { name: "Save tags" }));
        await waitFor(async () => expect((await data.loadPetActivityRecords())[0].skillIds).toEqual(["missing-skill", "other-missing", "sit"]));

        fireEvent.change(screen.getByLabelText("Training duration (minutes)"), { target: { value: "15" } });
        fireEvent.click(screen.getByRole("button", { name: "Skills practiced" }));
        fireEvent.click(screen.getByRole("checkbox", { name: "Stay" }));
        fireEvent.click(screen.getByRole("button", { name: "Log training session" }));
        await waitFor(async () => expect(await data.loadPetActivityRecords()).toHaveLength(2));
        expect((await data.loadPetActivityRecords()).find((record) => record.id !== "session-1"))
            .toMatchObject({ activityType: "training", durationMinutes: 15, skillIds: ["stay"] });

        fireEvent.click(screen.getByRole("button", { name: "Log training session" }));
        await waitFor(async () => expect(await data.loadPetActivityRecords()).toHaveLength(3));
        const records = await data.loadPetActivityRecords();
        expect(records.filter((record) => record.id !== "session-1").some((record) => record.skillIds === undefined)).toBe(true);

        const originalEditButton = screen.getAllByRole("button", { name: /^Edit tags for/ })
            .find((button) => button.getAttribute("aria-label")?.includes(new Date(at(14)).toLocaleString()));
        expect(originalEditButton).toBeDefined();
        fireEvent.click(originalEditButton as HTMLElement);
        fireEvent.click(screen.getByRole("button", { name: "Edit session skills" }));
        fireEvent.click(screen.getByRole("checkbox", { name: "Unknown skill (missing-skill)" }));
        fireEvent.click(screen.getByRole("checkbox", { name: "Unknown skill (other-missing)" }));
        fireEvent.click(screen.getByRole("checkbox", { name: "Sit" }));
        fireEvent.click(screen.getByRole("button", { name: "Save tags" }));
        await waitFor(async () => expect((await data.loadPetActivityRecords()).find((record) => record.id === "session-1"))
            .not.toHaveProperty("skillIds"));
    });

    it("shows how many training sessions have included each skill", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await seedCollections(data, { petTrainingSkills: [
            skillRow("sit", "Sit"),
            skillRow("stay", "Stay"),
            skillRow("settle", "Settle", true),
        ] });
        await seedCollections(data, { petActivity: [
            { ...activityRow("s1", "training", at(10)), skillIds: ["sit", "stay"] },
            { ...activityRow("s2", "training", at(11)), skillIds: ["sit"] },
            { ...activityRow("s3", "training", at(12)), skillIds: ["settle"] },
            { ...activityRow("s4", "training", at(13)) },
            { ...activityRow("p1", "potty", at(9)), skillIds: ["sit"] },
        ] });
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Training" }));
        await waitFor(() => expect(screen.getByText("What your pet is learning right now.")).toBeInTheDocument());

        const sitCard = screen.getByRole("progressbar", { name: "Sit training progress" }).closest("li") as HTMLElement;
        expect(within(sitCard).getByText("2 sessions")).toBeInTheDocument();

        const stayCard = screen.getByRole("progressbar", { name: "Stay training progress" }).closest("li") as HTMLElement;
        expect(within(stayCard).getByText("1 session")).toBeInTheDocument();

        // Resolved skills keep their count on the stamp.
        const settleStamp = screen.getByRole("button", { name: "Reopen Settle" }).closest("li") as HTMLElement;
        expect(within(settleStamp).getByText("1 session")).toBeInTheDocument();
    });

    it("shows how long each skill has been in training on cards and stamps", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        const started = new Date(2026, 8, 10, 9, 0);
        const finished = new Date(2026, 8, 14, 9, 0);
        await seedCollections(data, { petTrainingSkills: [
            { id: "sit", label: "Sit", notes: "", status: "progressing", resolvedAt: null, createdAt: started.toISOString(), updatedAt: started.toISOString() },
            { id: "stay", label: "Stay", notes: "", status: "reliable", resolvedAt: finished.toISOString(), createdAt: started.toISOString(), updatedAt: finished.toISOString() },
        ] });
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Training" }));
        await waitFor(() => expect(screen.getByText("What your pet is learning right now.")).toBeInTheDocument());

        const sitCard = screen.getByRole("progressbar", { name: "Sit training progress" }).closest("li") as HTMLElement;
        expect(within(sitCard).getByText("1 week in training")).toBeInTheDocument();

        // A completed stamp freezes elapsed time at its resolution date.
        const stayStamp = screen.getByRole("button", { name: "Reopen Stay" }).closest("li") as HTMLElement;
        expect(within(stayStamp).getByText("4 days in training")).toBeInTheDocument();
    });

    it("steps a training skill back and reopens a resolved one", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Training" }));
        await waitFor(() => expect(screen.getByText("What your pet is learning right now.")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("Skill"), { target: { value: "Sit" } });
        fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
        await waitFor(() => expect(screen.getByText("Sit")).toBeInTheDocument());

        // Introduced is the first status: no reverse control.
        expect(screen.queryByRole("button", { name: "Step back Sit" })).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Advance Sit" }));
        await waitFor(() => expect(screen.getByText("Progressing")).toBeInTheDocument());
        fireEvent.click(screen.getByRole("button", { name: "Step back Sit" }));
        await waitFor(() => expect(screen.getByText("Introduced")).toBeInTheDocument());
        expect((await data.loadPetTrainingSkills())[0].status).toBe("introduced");

        fireEvent.click(screen.getByRole("button", { name: "Mark done Sit" }));
        await waitFor(() => expect(screen.getByText("No skills in progress yet.")).toBeInTheDocument());

        // Reopening removes the stamp and restores the active skill.
        expect(screen.getByText("Skill Stamps")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Reopen Sit" }));
        await waitFor(() => expect(screen.getByText("Introduced")).toBeInTheDocument());
        await waitFor(() => expect(screen.queryByText("Skill Stamps")).toBeNull());
        expect(await data.loadPetTrainingSkills()).toMatchObject([
            { label: "Sit", status: "introduced", resolvedAt: null },
        ]);
    });

    it("shows training progress and animates forward versus reverse steps", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Training" }));
        await waitFor(() => expect(screen.getByText("What your pet is learning right now.")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("Skill"), { target: { value: "Sit" } });
        fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
        await waitFor(() => expect(screen.getByText("Sit")).toBeInTheDocument());

        // The card reflects its status and exposes an accessible progress meter.
        expect(screen.getByText("Sit").closest("li")).toHaveAttribute("data-status", "introduced");
        const progress = screen.getByRole("progressbar", { name: "Sit training progress" });
        expect(progress).toHaveAttribute("aria-valuenow", "1");
        expect(progress).toHaveAttribute("aria-valuetext", "Introduced");

        fireEvent.click(screen.getByRole("button", { name: "Advance Sit" }));
        await waitFor(() => expect(screen.getByText("Progressing")).toBeInTheDocument());
        expect(screen.getByRole("progressbar", { name: "Sit training progress" })).toHaveAttribute(
            "aria-valuenow",
            "2",
        );
        expect(screen.getByText("Sit").closest("li")).toHaveClass("training-step-forward");

        fireEvent.click(screen.getByRole("button", { name: "Step back Sit" }));
        await waitFor(() => expect(screen.getByText("Introduced")).toBeInTheDocument());
        expect(screen.getByRole("progressbar", { name: "Sit training progress" })).toHaveAttribute(
            "aria-valuenow",
            "1",
        );
        expect(screen.getByText("Sit").closest("li")).toHaveClass("training-step-back");
    });

    it("edits a training skill without disturbing its status and rejects a blank label", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Training" }));
        await waitFor(() => expect(screen.getByText("What your pet is learning right now.")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("Skill"), { target: { value: "Sit" } });
        fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "lure" } });
        fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
        await waitFor(() => expect(screen.getByText("Sit")).toBeInTheDocument());
        fireEvent.click(screen.getByRole("button", { name: "Advance Sit" }));
        await waitFor(() => expect(screen.getByText("Progressing")).toBeInTheDocument());

        fireEvent.click(screen.getByRole("button", { name: "Edit Sit" }));
        fireEvent.change(screen.getByLabelText("Edit skill"), { target: { value: "Sit (hand signal)" } });
        fireEvent.change(screen.getByLabelText("Edit notes"), { target: { value: "lure + marker" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(screen.getByText("Sit (hand signal)")).toBeInTheDocument());
        expect(await data.loadPetTrainingSkills()).toMatchObject([
            { label: "Sit (hand signal)", notes: "lure + marker", status: "progressing", resolvedAt: null },
        ]);

        // A blank label is rejected and nothing is persisted.
        fireEvent.click(screen.getByRole("button", { name: "Edit Sit (hand signal)" }));
        fireEvent.change(screen.getByLabelText("Edit skill"), { target: { value: "   " } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/label/i));
        expect((await data.loadPetTrainingSkills())[0].label).toBe("Sit (hand signal)");
    });

    it("resolves a fixation with a reason and preserves it in the archive", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Fixations" }));
        await waitFor(() => expect(screen.getByText("Current obsessions and behavior problems.")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("Fixation"), { target: { value: "Chasing the vacuum" } });
        fireEvent.click(screen.getByRole("button", { name: "Add fixation" }));
        await waitFor(() => expect(screen.getByText("Chasing the vacuum")).toBeInTheDocument());

        // A blank reason is rejected and the fixation stays active.
        fireEvent.click(screen.getByRole("button", { name: "Resolve Chasing the vacuum" }));
        await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/reason/i));
        expect((await data.loadPetFixations())[0].resolvedAt).toBeNull();

        fireEvent.change(screen.getByLabelText("Reason for Chasing the vacuum"), {
            target: { value: "grew out of it" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Resolve Chasing the vacuum" }));
        await waitFor(() => expect(screen.getByText("Show resolved fixations (1)")).toBeInTheDocument());

        const [saved] = await data.loadPetFixations();
        expect(saved.resolutionNote).toBe("grew out of it");
        expect(saved.resolvedAt).not.toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Show resolved fixations (1)" }));
        expect(screen.getByText(/grew out of it/)).toBeInTheDocument();
    });

    it("edits a fixation and cancels without persisting the draft", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        render(wrap(data));

        fireEvent.click(screen.getByRole("tab", { name: "Fixations" }));
        await waitFor(() => expect(screen.getByText("Current obsessions and behavior problems.")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("Fixation"), { target: { value: "Chasing the vacuum" } });
        fireEvent.click(screen.getByRole("button", { name: "Add fixation" }));
        await waitFor(() => expect(screen.getByText("Chasing the vacuum")).toBeInTheDocument());

        fireEvent.click(screen.getByRole("button", { name: "Edit Chasing the vacuum" }));
        fireEvent.change(screen.getByLabelText("Edit fixation"), { target: { value: "Chasing brooms" } });
        fireEvent.change(screen.getByLabelText("Edit notes"), { target: { value: "redirection" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(screen.getByText("Chasing brooms")).toBeInTheDocument());
        expect(await data.loadPetFixations()).toMatchObject([
            { label: "Chasing brooms", notes: "redirection", resolvedAt: null, resolutionNote: "" },
        ]);

        // Cancel discards the draft and keeps the persisted record.
        fireEvent.click(screen.getByRole("button", { name: "Edit Chasing brooms" }));
        fireEvent.change(screen.getByLabelText("Edit fixation"), { target: { value: "Discarded" } });
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.getByText("Chasing brooms")).toBeInTheDocument());
        expect((await data.loadPetFixations())[0].label).toBe("Chasing brooms");
    });

    it("appends weight entries and shows the latest as the current weight", async () => {
        const data = new InMemoryDataAccess(makeAppState());
        await data.savePetProfile(profileRow());
        await seedCollections(data, { petSchedule: [fixedItem("dinner", "feeding", "Dinner", "18:00")] });
        render(wrap(data));

        await waitFor(() => expect(screen.getByText("No weight logged yet")).toBeInTheDocument());
        fireEvent.change(screen.getByLabelText("Log weight"), { target: { value: "4.2" } });
        fireEvent.click(screen.getByRole("button", { name: "Add weight" }));

        await waitFor(() => expect(screen.getByText("Current weight 4.2")).toBeInTheDocument());
        const entries: PetWeightEntry[] = await data.loadPetWeightEntries();
        expect(entries).toHaveLength(1);
        expect(entries[0].weight).toBe(4.2);
    });

    describe("calendar busy placement", () => {
        async function seedMovedWalk(): Promise<InMemoryDataAccess> {
            const data = new InMemoryDataAccess(makeAppState());
            await data.savePetProfile(profileRow());
            await seedCollections(data, { petSchedule: [fixedItem("walk", "playtime", "Walk", "14:00", { flexibility: "flexible" })] });
            return data;
        }

        it("moves a flexible fixed-time occurrence inside a busy run to the run end", async () => {
            const data = await seedMovedWalk();
            render(wrapWithCalendar(data, busyAccess()));

            const card = (await screen.findByText("Walk")).closest("article")!;
            expect(within(card).getByText("2:30 PM")).toBeInTheDocument();
            expect(card).toHaveTextContent("↺ walk +30m — busy 2:00 PM–2:30 PM");
            expect(card).toHaveTextContent("Moved:");
        });

        it("logs a moved occurrence against its original time and then shows it fulfilled", async () => {
            const data = await seedMovedWalk();
            render(wrapWithCalendar(data, busyAccess()));

            await screen.findByText("Walk");
            const card = screen.getByText("Walk").closest("article")!;
            fireEvent.click(within(card).getByRole("button", { name: /Log walk/ }));
            await waitFor(async () => expect(await data.loadPetActivityRecords()).toEqual([
                expect.objectContaining({
                    activityType: "playtime",
                    timestamp: stored(NOW),
                    scheduleItemId: "walk",
                    scheduleOccurrenceStart: stored(at(14)),
                }),
            ]));

            fireEvent.click(screen.getByRole("button", { name: "Show full day" }));
            const doneCard = screen.getByText("Walk").closest("article")!;
            expect(doneCard).toHaveTextContent("done at 3:00 PM");
            expect(doneCard).not.toHaveTextContent("Moved:");
        });

        it("does not refetch busy time as the one-second tick advances", async () => {
            const data = await seedMovedWalk();
            const access = busyAccess();
            render(wrapWithCalendar(data, access));

            await screen.findByText("Walk");
            await waitFor(() => expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1));

            await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
            expect(access.fetchBusyIntervals).toHaveBeenCalledTimes(1);
        });
    });
});
