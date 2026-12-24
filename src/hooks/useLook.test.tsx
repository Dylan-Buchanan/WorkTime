import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
    PALETTE_STORAGE_KEY,
    THEME_COLOR_BY_LOOK,
    THEME_PREFERENCE_STORAGE_KEY,
    palettePreference,
    setThemePreference,
} from "../lib/theme";
import { useLook } from "./useLook";

const root = document.documentElement;
let meta: HTMLMetaElement;

beforeEach(() => {
    root.removeAttribute("data-look");
    root.removeAttribute("data-theme");
    document.head.querySelector('meta[name="theme-color"]')?.remove();
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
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
});
