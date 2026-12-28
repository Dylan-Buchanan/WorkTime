import { describe, expect, it, vi } from "vitest";
import { ARTWORK_STORAGE_KEY, DEFAULT_ARTWORK_CHOICE, artworkPreference } from "./artworkPreference";

describe("artworkPreference", () => {
    it("starts with Artwork Full, Scene style Horizon, and Motion On", () => {
        expect(artworkPreference.get()).toEqual({ artwork: "full", sceneStyle: "horizon", motion: "on" });
        expect(localStorage.getItem(ARTWORK_STORAGE_KEY)).toBeNull();
    });

    it("stores a choice under its own key and reads the same object back", () => {
        artworkPreference.set({ artwork: "subtle", sceneStyle: "atmosphere", motion: "breaks" });

        expect(ARTWORK_STORAGE_KEY).toBe("worktime:artwork:v1");
        expect(JSON.parse(localStorage.getItem(ARTWORK_STORAGE_KEY) ?? "")).toEqual({
            artwork: "subtle",
            sceneStyle: "atmosphere",
            motion: "breaks",
        });
        expect(artworkPreference.get()).toEqual({ artwork: "subtle", sceneStyle: "atmosphere", motion: "breaks" });
        expect(artworkPreference.get()).toBe(artworkPreference.get());
    });

    it.each(["not json", "null", "7", '"full"', "[]", "{}"])("reads %s as the defaults", (raw) => {
        localStorage.setItem(ARTWORK_STORAGE_KEY, raw);
        expect(artworkPreference.get()).toEqual(DEFAULT_ARTWORK_CHOICE);
    });

    it("keeps the usable fields when another is unknown", () => {
        localStorage.setItem(ARTWORK_STORAGE_KEY, JSON.stringify({ artwork: "loud", sceneStyle: "atmosphere" }));
        expect(artworkPreference.get()).toEqual({ artwork: "full", sceneStyle: "atmosphere", motion: "on" });

        localStorage.setItem(ARTWORK_STORAGE_KEY, JSON.stringify({ artwork: "off", sceneStyle: 3 }));
        expect(artworkPreference.get()).toEqual({ artwork: "off", sceneStyle: "horizon", motion: "on" });

        localStorage.setItem(ARTWORK_STORAGE_KEY, JSON.stringify({ artwork: "loud", sceneStyle: 3, motion: "off" }));
        expect(artworkPreference.get()).toEqual({ artwork: "full", sceneStyle: "horizon", motion: "off" });
    });

    it.each([undefined, "fast", null])("reads a record with Motion %s as On and keeps the rest", (motion) => {
        localStorage.setItem(ARTWORK_STORAGE_KEY, JSON.stringify({ artwork: "subtle", sceneStyle: "atmosphere", motion }));
        expect(artworkPreference.get()).toEqual({ artwork: "subtle", sceneStyle: "atmosphere", motion: "on" });
    });

    it("hears a change from another tab", () => {
        const listener = vi.fn();
        const unsubscribe = artworkPreference.subscribe(listener);

        localStorage.setItem(ARTWORK_STORAGE_KEY, JSON.stringify({ artwork: "off", sceneStyle: "horizon", motion: "breaks" }));
        window.dispatchEvent(new StorageEvent("storage", { key: ARTWORK_STORAGE_KEY }));

        expect(listener).toHaveBeenCalledWith({ artwork: "off", sceneStyle: "horizon", motion: "breaks" });
        unsubscribe();
    });
});
