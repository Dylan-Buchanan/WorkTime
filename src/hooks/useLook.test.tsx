import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    PALETTE_STORAGE_KEY,
    SEASONAL_STORAGE_KEY,
    THEME_COLOR_BY_LOOK,
    THEME_PREFERENCE_STORAGE_KEY,
    palettePreference,
    refreshLookDay,
    seasonalPreference,
    setThemePreference,
} from "../lib/theme";
import { useLook } from "./useLook";

const root = document.documentElement;
let meta: HTMLMetaElement;

beforeEach(() => {
    root.removeAttribute("data-look");
    root.removeAttribute("data-theme");
    root.classList.remove("look-fading");
    document.head.querySelector('meta[name="theme-color"]')?.remove();
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
});

afterEach(() => {
    vi.useRealTimers();
});

describe("useLook", () => {
    it("applies Default when nothing is stored", () => {
        const { result } = renderHook(() => useLook());
        expect(result.current.look).toBe("default");
        expect(root).toHaveAttribute("data-look", "default");
        expect(meta.content).toBe("#0a0a0a");
    });

    it("follows the Palette and the Colour mode at once", () => {
        renderHook(() => useLook());

        act(() => palettePreference.set("forest"));
        expect(root).toHaveAttribute("data-look", "forest");
        expect(meta.content).toBe(THEME_COLOR_BY_LOOK.forest.dark);

        act(() => void setThemePreference("light"));
        expect(root).toHaveAttribute("data-theme", "light");
        expect(meta.content).toBe(THEME_COLOR_BY_LOOK.forest.light);
    });

    it("follows other tabs, and returns to the defaults when they clear storage", () => {
        renderHook(() => useLook());

        localStorage.setItem(PALETTE_STORAGE_KEY, "ember");
        act(() => void window.dispatchEvent(new StorageEvent("storage", { key: PALETTE_STORAGE_KEY })));
        localStorage.setItem(THEME_PREFERENCE_STORAGE_KEY, "light");
        act(() => void window.dispatchEvent(new StorageEvent("storage", { key: THEME_PREFERENCE_STORAGE_KEY })));
        expect(root).toHaveAttribute("data-look", "ember");
        expect(root).toHaveAttribute("data-theme", "light");
        expect(meta.content).toBe(THEME_COLOR_BY_LOOK.ember.light);

        localStorage.clear();
        act(() => void window.dispatchEvent(new StorageEvent("storage", { key: null })));
        expect(root).toHaveAttribute("data-look", "default");
        expect(root).toHaveAttribute("data-theme", "dark");
        expect(meta.content).toBe("#0a0a0a");
    });

    describe("with Seasonal themes", () => {
        const setToday = (month: number, day: number) => vi.setSystemTime(new Date(2026, month - 1, day, 12));

        beforeEach(() => {
            vi.useFakeTimers({ toFake: ["Date"] });
            setToday(10, 14);
            refreshLookDay();
        });

        it("shows the Seasonal theme over the Palette and returns to it when Off", () => {
            const { result } = renderHook(() => useLook());
            act(() => palettePreference.set("ocean"));
            expect(result.current).toEqual({ look: "ocean", seasonalTheme: null });

            act(() => seasonalPreference.set({ mode: "automatic", off: [], picked: null }));
            expect(result.current).toEqual({ look: "fall", seasonalTheme: "fall" });
            expect(root).toHaveAttribute("data-look", "fall");

            act(() => seasonalPreference.set({ mode: "off", off: [], picked: null }));
            expect(result.current).toEqual({ look: "ocean", seasonalTheme: null });
            expect(root).toHaveAttribute("data-look", "ocean");
        });

        it("follows the look date, and uses today's date for a new choice", () => {
            const { result } = renderHook(() => useLook());
            act(() => seasonalPreference.set({ mode: "automatic", off: [], picked: null }));

            setToday(10, 15);
            act(() => palettePreference.set("rose"));
            expect(result.current.look).toBe("fall");
            act(() => refreshLookDay());
            expect(root).toHaveAttribute("data-look", "halloween");

            setToday(12, 5);
            act(() => seasonalPreference.set({ mode: "automatic", off: ["fall"], picked: null }));
            expect(root).toHaveAttribute("data-look", "christmas");
        });

        it("follows a choice from another tab with today's date", () => {
            renderHook(() => useLook());
            setToday(10, 15);
            localStorage.setItem(SEASONAL_STORAGE_KEY, JSON.stringify({ mode: "automatic", off: [], picked: null }));
            act(() => void window.dispatchEvent(new StorageEvent("storage", { key: SEASONAL_STORAGE_KEY })));
            expect(root).toHaveAttribute("data-look", "halloween");
        });

        it("keeps a date-driven fade when a second consumer unmounts mid-fade", () => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            setToday(10, 14);
            refreshLookDay();
            seasonalPreference.set({ mode: "automatic", off: [], picked: null });
            const primary = renderHook(() => useLook());
            const secondary = renderHook(() => useLook());
            expect(root).toHaveAttribute("data-look", "fall");
            expect(root).not.toHaveClass("look-fading");

            setToday(10, 15);
            act(() => refreshLookDay());
            expect(root).toHaveAttribute("data-look", "halloween");
            expect(root).toHaveClass("look-fading");

            act(() => palettePreference.set("ocean"));
            expect(root).toHaveClass("look-fading");

            secondary.unmount();
            expect(root).toHaveClass("look-fading");
            act(() => { vi.advanceTimersByTime(999); });
            expect(root).toHaveClass("look-fading");
            act(() => { vi.advanceTimersByTime(1); });
            expect(root).not.toHaveClass("look-fading");
            primary.unmount();
        });
    });
});
