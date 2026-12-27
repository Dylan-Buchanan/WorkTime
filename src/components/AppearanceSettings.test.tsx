import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AppearanceSettings } from "./AppearanceSettings";
import { ARTWORK_STORAGE_KEY, artworkPreference } from "../lib/seasonalScenes/artworkPreference";
import {
    PALETTE_STORAGE_KEY,
    SEASONAL_STORAGE_KEY,
    SEASONAL_THEME_IDS,
    SEASONAL_THEME_LABELS,
    palettePreference,
    refreshLookDay,
    seasonalPreference,
    setLookDayHeld,
} from "../lib/theme";

const playClip = vi.fn<(src: string) => void>();

beforeAll(() => {
    vi.stubGlobal("Audio", class {
        constructor(readonly src: string) {}

        play() {
            playClip(this.src);
            return Promise.resolve();
        }
    });
});

afterAll(() => vi.unstubAllGlobals());

function setToday(year: number, month: number, day: number) {
    vi.setSystemTime(new Date(year, month - 1, day, 12));
    refreshLookDay();
}

function expandAppearance() {
    const group = screen.getByRole("group", { name: "Seasonal themes" });
    return {
        group,
        chooseMode(name: string) {
            fireEvent.click(within(group).getByRole("radio", { name }));
        },
        choosePalette(name: string) {
            const palette = screen.getByRole("group", { name: "Your palette" });
            fireEvent.click(within(palette).getByRole("radio", { name }));
        },
    };
}

beforeEach(() => {
    localStorage.clear();
    playClip.mockClear();
    document.documentElement.removeAttribute("data-look");
    document.documentElement.removeAttribute("data-theme");
    vi.useFakeTimers({ toFake: ["Date"] });
    setToday(2026, 12, 28);
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setLookDayHeld(false);
    refreshLookDay();
});

describe("AppearanceSettings Seasonal themes", () => {
    it("starts Off with no switches or tiles and lives inside data-surface-local", () => {
        render(<AppearanceSettings />);
        const { group } = expandAppearance();

        expect(within(group).getByRole("radio", { name: "Off" })).toBeChecked();
        expect(within(group).getByRole("radio", { name: "Automatic" })).not.toBeChecked();
        expect(within(group).getByRole("radio", { name: "Pick one" })).not.toBeChecked();
        expect(within(group).queryAllByRole("switch")).toEqual([]);
        expect(within(group).getAllByRole("radio")).toHaveLength(3);
        expect(group.closest("[data-surface-local]")).not.toBeNull();
        expect(localStorage.getItem(SEASONAL_STORAGE_KEY)).toBeNull();
        expect(document.documentElement).toHaveAttribute("data-look", "default");
    });

    it("shows eight switches in calendar order and marks the current one Showing now", () => {
        render(<AppearanceSettings />);
        const { group, chooseMode } = expandAppearance();

        chooseMode("Automatic");

        expect(document.documentElement).toHaveAttribute("data-look", "winter");
        expect(JSON.parse(localStorage.getItem(SEASONAL_STORAGE_KEY) ?? "{}")).toEqual({
            mode: "automatic",
            off: [],
            picked: null,
        });
        expect(playClip).toHaveBeenCalledWith(expect.stringContaining("press-sidepanel-button.mp3"));

        const switches = within(group).getAllByRole("switch");
        expect(switches.map((element) => document.getElementById(element.getAttribute("aria-labelledby") ?? "")?.textContent)).toEqual(
            SEASONAL_THEME_IDS.map((id) => SEASONAL_THEME_LABELS[id]),
        );
        for (const element of switches) expect(element).toBeChecked();

        const winter = within(group).getByRole("switch", { name: "Winter" });
        expect(winter).toHaveAccessibleDescription(/Dec 1 – Feb 28/);
        expect(winter).toHaveAccessibleDescription(/Showing now/);
        expect(within(group).getByRole("switch", { name: "Thanksgiving" })).toHaveAccessibleDescription("Nov 22 – Nov 28");
        expect(within(group).getByRole("switch", { name: "Thanksgiving" })).not.toHaveAccessibleDescription(/Showing now/);
    });

    it("shows Thanksgiving week around Nov 26, 2026", () => {
        setToday(2026, 11, 26);
        render(<AppearanceSettings />);
        const { group, chooseMode } = expandAppearance();

        chooseMode("Automatic");

        const thanksgiving = within(group).getByRole("switch", { name: "Thanksgiving" });
        expect(thanksgiving).toHaveAccessibleDescription(/Nov 23 – Nov 29/);
        expect(thanksgiving).toHaveAccessibleDescription(/Showing now/);
        expect(document.documentElement).toHaveAttribute("data-look", "thanksgiving");
    });

    it("turning Winter off shows the Palette", () => {
        palettePreference.set("ocean");
        render(<AppearanceSettings />);
        const { group, chooseMode } = expandAppearance();

        chooseMode("Automatic");
        expect(document.documentElement).toHaveAttribute("data-look", "winter");

        fireEvent.click(within(group).getByRole("switch", { name: "Winter" }));

        expect(document.documentElement).toHaveAttribute("data-look", "ocean");
        expect(within(group).getByRole("switch", { name: "Winter" })).not.toBeChecked();
        expect(seasonalPreference.get()).toEqual({ mode: "automatic", off: ["winter"], picked: null });
    });

    it("Pick one starts on today's Seasonal theme and keeps the chosen one across Off", () => {
        render(<AppearanceSettings />);
        const { group, chooseMode } = expandAppearance();

        chooseMode("Pick one");
        expect(document.documentElement).toHaveAttribute("data-look", "winter");
        expect(
            Array.from(group.querySelectorAll<HTMLInputElement>('input[name="seasonal-theme-pick"]')).map((input) => input.value),
        ).toEqual([...SEASONAL_THEME_IDS]);
        expect(within(group).getByRole("radio", { name: "Winter" })).toBeChecked();
        expect(playClip).toHaveBeenCalledWith(expect.stringContaining("press-sidepanel-button.mp3"));

        fireEvent.click(within(group).getByRole("radio", { name: "Fall" }));
        expect(document.documentElement).toHaveAttribute("data-look", "fall");
        expect(within(group).getByRole("radio", { name: "Fall" })).toBeChecked();

        chooseMode("Off");
        expect(document.documentElement).toHaveAttribute("data-look", "default");
        expect(within(group).queryAllByRole("radio")).toHaveLength(3);

        chooseMode("Pick one");
        expect(document.documentElement).toHaveAttribute("data-look", "fall");
        expect(within(group).getByRole("radio", { name: "Fall" })).toBeChecked();
    });

    it("saves a Palette while a Seasonal theme shows and lets the user use it now", () => {
        render(<AppearanceSettings />);
        const { group, chooseMode, choosePalette } = expandAppearance();

        chooseMode("Automatic");
        fireEvent.click(within(group).getByRole("switch", { name: "Valentine's Day" }));
        const switchesBefore = within(group).getAllByRole("switch").map((element) => element.getAttribute("aria-checked"));

        choosePalette("Ocean");

        expect(document.documentElement).toHaveAttribute("data-look", "winter");
        expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toBe("ocean");
        const note = screen.getByText("Saved. Winter is showing instead of Ocean.");
        expect(note.closest('[role="status"]')).toHaveAttribute("aria-live", "polite");

        fireEvent.click(screen.getByRole("button", { name: "Use Ocean now" }));

        expect(document.documentElement).toHaveAttribute("data-look", "ocean");
        expect(screen.queryByText(/Saved\./)).not.toBeInTheDocument();
        expect(within(group).getByRole("radio", { name: "Off" })).toBeChecked();
        expect(seasonalPreference.get()).toEqual({ mode: "off", off: ["valentines"], picked: null });

        chooseMode("Automatic");
        expect(document.documentElement).toHaveAttribute("data-look", "winter");
        expect(within(group).getAllByRole("switch").map((element) => element.getAttribute("aria-checked"))).toEqual(switchesBefore);
        expect(within(group).getByRole("switch", { name: "Valentine's Day" })).not.toBeChecked();
    });

    it("keeps the picked Seasonal theme when Use now turns Seasonal themes off", () => {
        render(<AppearanceSettings />);
        const { group, chooseMode, choosePalette } = expandAppearance();

        chooseMode("Pick one");
        fireEvent.click(within(group).getByRole("radio", { name: "Fall" }));
        chooseMode("Automatic");
        choosePalette("Ocean");

        fireEvent.click(screen.getByRole("button", { name: "Use Ocean now" }));
        expect(document.documentElement).toHaveAttribute("data-look", "ocean");
        expect(seasonalPreference.get()).toEqual({ mode: "off", off: [], picked: "fall" });

        chooseMode("Pick one");
        expect(within(group).getByRole("radio", { name: "Fall" })).toBeChecked();
        expect(document.documentElement).toHaveAttribute("data-look", "fall");
    });

    it("shows no note when a Palette is chosen with Seasonal themes Off", () => {
        render(<AppearanceSettings />);
        const { choosePalette } = expandAppearance();

        choosePalette("Ocean");

        expect(document.documentElement).toHaveAttribute("data-look", "ocean");
        expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toBe("ocean");
        expect(screen.queryByText(/Saved\./)).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Use Ocean now" })).not.toBeInTheDocument();
    });

    it("replaces the note on a new Palette and clears it when the Palette shows or the section closes", () => {
        const view = render(<AppearanceSettings expanded onToggle={() => {}} />);
        let sections = expandAppearance();

        sections.chooseMode("Automatic");
        sections.choosePalette("Ocean");
        expect(screen.getByText("Saved. Winter is showing instead of Ocean.")).toBeInTheDocument();

        sections.choosePalette("Forest");
        expect(screen.queryByText("Saved. Winter is showing instead of Ocean.")).not.toBeInTheDocument();
        expect(screen.getByText("Saved. Winter is showing instead of Forest.")).toBeInTheDocument();

        fireEvent.click(within(sections.group).getByRole("switch", { name: "Winter" }));
        expect(document.documentElement).toHaveAttribute("data-look", "forest");
        expect(screen.queryByText(/Saved\./)).not.toBeInTheDocument();

        fireEvent.click(within(sections.group).getByRole("switch", { name: "Winter" }));
        expect(document.documentElement).toHaveAttribute("data-look", "winter");
        sections.choosePalette("Ocean");
        expect(screen.getByText("Saved. Winter is showing instead of Ocean.")).toBeInTheDocument();

        view.rerender(<AppearanceSettings expanded={false} onToggle={() => {}} />);
        expect(screen.queryByText(/Saved\./)).not.toBeInTheDocument();

        view.rerender(<AppearanceSettings expanded onToggle={() => {}} />);
        expect(screen.queryByText(/Saved\./)).not.toBeInTheDocument();
        sections = expandAppearance();
        expect(within(sections.group).getByRole("radio", { name: "Automatic" })).toBeChecked();
    });

    it("picks today's Seasonal theme when a held look date has crossed midnight", () => {
        setToday(2026, 10, 14);
        setLookDayHeld(true);
        render(<AppearanceSettings />);
        const { group, chooseMode } = expandAppearance();

        setToday(2026, 10, 15);
        chooseMode("Pick one");

        expect(seasonalPreference.get()).toEqual({ mode: "pick", off: [], picked: "halloween" });
        expect(within(group).getByRole("radio", { name: "Halloween" })).toBeChecked();
        expect(document.documentElement).toHaveAttribute("data-look", "halloween");
    });

    it("keeps the saved Palette swatch checked while a Seasonal theme shows", () => {
        render(<AppearanceSettings />);
        const { chooseMode, choosePalette } = expandAppearance();
        const palettes = screen.getByRole("group", { name: "Your palette" });

        chooseMode("Automatic");
        expect(document.documentElement).toHaveAttribute("data-look", "winter");
        expect(within(palettes).getByRole("radio", { name: "Default" })).toBeChecked();

        choosePalette("Ocean");
        expect(document.documentElement).toHaveAttribute("data-look", "winter");
        expect(within(palettes).getByRole("radio", { name: "Ocean" })).toBeChecked();
        expect(within(palettes).getByRole("radio", { name: "Default" })).not.toBeChecked();
    });

    it("updates the Palette note when another tab changes the saved Palette", () => {
        render(<AppearanceSettings />);
        const { chooseMode, choosePalette } = expandAppearance();

        chooseMode("Automatic");
        choosePalette("Ocean");
        expect(screen.getByText("Saved. Winter is showing instead of Ocean.")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Use Ocean now" })).toBeInTheDocument();

        localStorage.setItem(PALETTE_STORAGE_KEY, "forest");
        act(() => void window.dispatchEvent(new StorageEvent("storage", { key: PALETTE_STORAGE_KEY })));

        expect(screen.queryByText(/instead of Ocean/)).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Use Ocean now" })).not.toBeInTheDocument();
        expect(screen.getByText("Saved. Winter is showing instead of Forest.")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Use Forest now" })).toBeInTheDocument();
        expect(within(screen.getByRole("group", { name: "Your palette" })).getByRole("radio", { name: "Forest" })).toBeChecked();

        fireEvent.click(screen.getByRole("button", { name: "Use Forest now" }));
        expect(document.documentElement).toHaveAttribute("data-look", "forest");
        expect(screen.queryByText(/Saved\./)).not.toBeInTheDocument();
    });
});

describe("AppearanceSettings Artwork", () => {
    const artwork = () => screen.queryByRole("group", { name: "Artwork" });
    const sceneStyle = () => screen.queryByRole("group", { name: "Scene style" });
    const choose = (group: HTMLElement | null, name: string) =>
        fireEvent.click(within(group!).getByRole("radio", { name }));

    it("shows Artwork unless Seasonal themes is Off, and Scene style unless Artwork is Off", () => {
        render(<AppearanceSettings />);
        const { group, chooseMode } = expandAppearance();
        expect(artwork()).toBeNull();
        expect(sceneStyle()).toBeNull();

        for (const mode of ["Automatic", "Pick one"]) {
            chooseMode(mode);
            expect(group.compareDocumentPosition(artwork()!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
            expect(artwork()!.compareDocumentPosition(sceneStyle()!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        }
        expect(within(artwork()!).getByRole("radio", { name: "Full" })).toBeChecked();
        expect(within(sceneStyle()!).getByRole("radio", { name: "Horizon" })).toBeChecked();
        // The lock on synced data leaves everything in here alone.
        expect(artwork()!.closest("[data-surface-local]")).toHaveClass("pointer-events-auto");
        expect(sceneStyle()!.closest("[data-surface-local]")).toHaveClass("pointer-events-auto");

        choose(artwork(), "Subtle");
        expect(sceneStyle()).not.toBeNull();
        choose(artwork(), "Off");
        expect(artwork()).not.toBeNull();
        expect(sceneStyle()).toBeNull();
    });

    it("stores both at once and keeps them when Seasonal themes is turned off and on", () => {
        render(<AppearanceSettings />);
        const { chooseMode } = expandAppearance();
        chooseMode("Automatic");
        choose(artwork(), "Subtle");
        expect(playClip).toHaveBeenLastCalledWith(expect.stringContaining("press-sidepanel-button.mp3"));
        choose(sceneStyle(), "Atmosphere");
        expect(JSON.parse(localStorage.getItem(ARTWORK_STORAGE_KEY) ?? "{}")).toEqual({
            artwork: "subtle",
            sceneStyle: "atmosphere",
            motion: "on",
        });

        chooseMode("Off");
        expect(artwork()).toBeNull();
        expect(sceneStyle()).toBeNull();
        chooseMode("Automatic");
        expect(within(artwork()!).getByRole("radio", { name: "Subtle" })).toBeChecked();
        expect(within(sceneStyle()!).getByRole("radio", { name: "Atmosphere" })).toBeChecked();

        choose(artwork(), "Off");
        choose(artwork(), "Full");
        expect(artworkPreference.get()).toEqual({ artwork: "full", sceneStyle: "atmosphere", motion: "on" });
    });

    it("follows another tab", () => {
        render(<AppearanceSettings />);
        expandAppearance().chooseMode("Automatic");
        localStorage.setItem(ARTWORK_STORAGE_KEY, JSON.stringify({ artwork: "off", sceneStyle: "atmosphere" }));
        act(() => void window.dispatchEvent(new StorageEvent("storage", { key: ARTWORK_STORAGE_KEY })));
        expect(within(artwork()!).getByRole("radio", { name: "Off" })).toBeChecked();
        expect(sceneStyle()).toBeNull();
    });
});

describe("AppearanceSettings Motion", () => {
    const group = (name: string) => screen.queryByRole("group", { name });
    const motion = () => group("Motion");
    const choose = (name: string, option: string) =>
        fireEvent.click(within(group(name)!).getByRole("radio", { name: option }));
    const checked = () => within(motion()!).getAllByRole<HTMLInputElement>("radio").find((radio) => radio.checked)?.value;

    /** Lets a test turn the device's reduced motion on and off. */
    function deviceMotion(reduced: boolean) {
        const original = window.matchMedia.bind(window);
        const listeners = new Set<(event: MediaQueryListEvent) => void>();
        vi.spyOn(window, "matchMedia").mockImplementation((query) => query.includes("prefers-reduced-motion") ? {
            ...original(query),
            matches: reduced,
            addEventListener: (_: string, listener: unknown) => void listeners.add(listener as never),
            removeEventListener: (_: string, listener: unknown) => void listeners.delete(listener as never),
        } : original(query));
        return (next: boolean) => act(() => {
            reduced = next;
            listeners.forEach((listener) => listener({ matches: next } as MediaQueryListEvent));
        });
    }

    it("shows below Scene style unless Seasonal themes is Off, and starts On", () => {
        render(<AppearanceSettings />);
        const { chooseMode } = expandAppearance();
        expect(motion()).toBeNull();

        for (const mode of ["Automatic", "Pick one"]) {
            chooseMode(mode);
            expect(group("Scene style")!.compareDocumentPosition(motion()!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        }
        expect(within(motion()!).getAllByRole("radio").map((radio) => radio.parentElement?.textContent))
            .toEqual(["On", "Breaks only", "Off"]);
        expect(checked()).toBe("on");
        expect(motion()).toBeEnabled();
        expect(motion()).not.toHaveAccessibleDescription();

        chooseMode("Off");
        expect(motion()).toBeNull();
    });

    it("stores the choice with Artwork and Scene style", () => {
        render(<AppearanceSettings />);
        expandAppearance().chooseMode("Automatic");
        choose("Scene style", "Atmosphere");
        choose("Motion", "Breaks only");
        expect(playClip).toHaveBeenLastCalledWith(expect.stringContaining("press-sidepanel-button.mp3"));
        expect(checked()).toBe("breaks");
        expect(JSON.parse(localStorage.getItem(ARTWORK_STORAGE_KEY) ?? "{}")).toEqual({
            artwork: "full",
            sceneStyle: "atmosphere",
            motion: "breaks",
        });
    });

    it("needs Artwork Full, and keeps the choice without it", () => {
        render(<AppearanceSettings />);
        expandAppearance().chooseMode("Automatic");
        choose("Motion", "Breaks only");

        for (const artwork of ["Subtle", "Off"]) {
            choose("Artwork", artwork);
            expect(motion()).toBeDisabled();
            expect(motion()).toHaveAccessibleDescription("Needs Artwork set to Full");
            expect(checked()).toBe("breaks");
        }
        choose("Artwork", "Full");
        expect(motion()).toBeEnabled();
        expect(screen.queryByText("Needs Artwork set to Full")).toBeNull();
        expect(artworkPreference.get().motion).toBe("breaks");
    });

    it("follows the device's reduced motion live, ahead of Artwork, and keeps the choice", () => {
        const setReduced = deviceMotion(true);
        artworkPreference.set({ artwork: "subtle", sceneStyle: "horizon", motion: "breaks" });
        render(<AppearanceSettings />);
        expandAppearance().chooseMode("Automatic");
        expect(motion()).toBeDisabled();
        expect(motion()).toHaveAccessibleDescription("Your device is set to reduce motion");
        expect(screen.queryByText("Needs Artwork set to Full")).toBeNull();

        choose("Artwork", "Full");
        expect(motion()).toBeDisabled();
        setReduced(false);
        expect(motion()).toBeEnabled();
        expect(checked()).toBe("breaks");
        setReduced(true);
        expect(motion()).toHaveAccessibleDescription("Your device is set to reduce motion");
        expect(artworkPreference.get().motion).toBe("breaks");
    });
});
