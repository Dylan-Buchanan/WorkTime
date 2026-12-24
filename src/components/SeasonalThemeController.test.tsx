import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLook } from "../hooks/useLook";
import {
    SEASONAL_STORAGE_KEY,
    announcedPreference,
    seasonalPreference,
    type SeasonalChoice,
} from "../lib/theme";
import { ToastProvider } from "../state/ToastContext";
import SeasonalThemeController from "./SeasonalThemeController";

let kind: string | null;
let paused: boolean;
let remaining: number;
vi.mock("../state/AppStateContext", () => ({
    useAppState: () => ({
        state: { timer: kind ? { kind } : null },
        isPaused: paused,
        remainingMs: () => remaining,
    }),
}));

const root = document.documentElement;
const automatic: SeasonalChoice = { mode: "automatic", off: [], picked: null };

function Shell({ signedIn = true }) {
    useLook();
    return signedIn ? <ToastProvider><SeasonalThemeController /></ToastProvider> : null;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 14, 23, 59, 30));
    kind = "Work";
    paused = false;
    remaining = 120_000;
    seasonalPreference.set(automatic);
    announcedPreference.set({ fall: "2026-09-01" });
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

function midnight() {
    act(() => { vi.advanceTimersByTime(60_000); });
}

it.each(["end", "stop", "pause", "sign-out"])("holds Fall through midnight until %s", (reason) => {
    const view = render(<Shell />);
    midnight();
    expect(root).toHaveAttribute("data-look", "fall");
    if (reason === "end") remaining = 0;
    if (reason === "stop") kind = null;
    if (reason === "pause") paused = true;
    view.rerender(<Shell signedIn={reason !== "sign-out"} />);
    expect(root).toHaveAttribute("data-look", "halloween");
    expect(root).toHaveClass("look-fading");
    act(() => { vi.advanceTimersByTime(1000); });
    expect(root).not.toHaveClass("look-fading");
    expect(announcedPreference.get().halloween).toBe(reason === "sign-out" ? undefined : "2026-10-15");
});

it.each(["ShortBreak", "LongBreak", null])("updates at midnight with timer %s", (timer) => {
    kind = timer;
    render(<Shell />);
    expect(root).not.toHaveClass("look-fading");
    midnight();
    expect(root).toHaveAttribute("data-look", "halloween");
    expect(screen.getByText("Halloween is here until Oct 31")).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(12_000); });
    expect(screen.queryByRole("status")).toBeNull();
});

it.each(["local", "remote"])("uses today silently for a %s change to Automatic while held", (source) => {
    seasonalPreference.set({ ...automatic, mode: "off" });
    render(<Shell />);
    midnight();
    act(() => {
        if (source === "local") seasonalPreference.set(automatic);
        else {
            localStorage.setItem(SEASONAL_STORAGE_KEY, JSON.stringify(automatic));
            window.dispatchEvent(new StorageEvent("storage", { key: SEASONAL_STORAGE_KEY }));
        }
    });
    expect(root).toHaveAttribute("data-look", "halloween");
    expect(root).not.toHaveClass("look-fading");
    expect(screen.queryByRole("status")).toBeNull();
    expect(announcedPreference.get().halloween).toBe("2026-10-15");
});

it("hides Halloween and restores it with Undo", () => {
    kind = null;
    render(<Shell />);
    midnight();
    fireEvent.click(screen.getByText("Hide"));
    expect(seasonalPreference.get().off).toEqual(["halloween"]);
    expect(root).toHaveAttribute("data-look", "fall");
    expect(root).not.toHaveClass("look-fading");
    expect(screen.getByText("Halloween is hidden. Turn it back on in Settings \u203a Appearance.")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Undo"));
    expect(seasonalPreference.get().off).toEqual([]);
    expect(root).toHaveAttribute("data-look", "halloween");
    expect(screen.queryByRole("status")).toBeNull();
});

it("catches up on visibility and stays silent on a second mount", () => {
    kind = null;
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const view = render(<Shell />);
    midnight();
    expect(screen.queryByRole("status")).toBeNull();
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    expect(screen.getByText("Halloween is here until Oct 31")).toBeInTheDocument();
    view.unmount();
    render(<Shell />);
    expect(screen.queryByRole("status")).toBeNull();
});

it("skips the fade with reduced motion on the sign-in page", () => {
    const media = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media(query), matches: query.includes("reduce") }));
    render(<Shell signedIn={false} />);
    midnight();
    expect(root).toHaveAttribute("data-look", "halloween");
    expect(root).not.toHaveClass("look-fading");
    expect(announcedPreference.get().halloween).toBeUndefined();
});

it("remembers a run in memory when storage is blocked", () => {
    kind = null;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const view = render(<Shell />);
    midnight();
    expect(screen.getByText("Halloween is here until Oct 31")).toBeInTheDocument();
    view.unmount();
    render(<Shell />);
    expect(screen.queryByRole("status")).toBeNull();
});
