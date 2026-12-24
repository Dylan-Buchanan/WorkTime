import { afterEach, describe, expect, it, vi } from "vitest";
import { PALETTE_IDS, PALETTE_LABELS, PALETTE_STORAGE_KEY, createSurfacePreference, palettePreference } from ".";

// A fresh store per test, so a failed write in one cannot reach the next.
function createStore() {
    return createSurfacePreference<string>({
        key: "test:v1",
        fallback: "none",
        parse: (raw) => (raw.startsWith("ok:") ? raw.slice(3) : null),
        serialize: (value) => `ok:${value}`,
    });
}

function storageEvent(key: string | null) {
    window.dispatchEvent(new StorageEvent("storage", { key }));
}

function blockWrites() {
    return vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("quota exceeded");
    });
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("palettePreference", () => {
    it("offers six labelled Palettes and starts with Default", () => {
        expect(PALETTE_IDS).toEqual(["default", "ocean", "forest", "ember", "rose", "dusk"]);
        expect(Object.keys(PALETTE_LABELS)).toEqual([...PALETTE_IDS]);
        expect(palettePreference.get()).toBe("default");
    });

    it("round-trips every Palette", () => {
        for (const palette of PALETTE_IDS) {
            palettePreference.set(palette);
            expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toBe(palette);
            expect(palettePreference.get()).toBe(palette);
        }
    });

    it("falls back to Default for unknown stored values", () => {
        for (const unknown of ["", "Forest", "forest ", "neon", "toString"]) {
            localStorage.setItem(PALETTE_STORAGE_KEY, unknown);
            expect(palettePreference.get()).toBe("default");
        }
    });
});

describe("createSurfacePreference", () => {
    it("keeps the choice when a write throws and reads then return null", () => {
        const store = createStore();
        const write = blockWrites();
        store.set("a");
        expect(localStorage.getItem("test:v1")).toBeNull();
        expect(store.get()).toBe("a");
        expect(store.get()).toBe("a");

        write.mockRestore();
        store.set("b");
        expect(localStorage.getItem("test:v1")).toBe("ok:b");
        localStorage.setItem("test:v1", "ok:c");
        expect(store.get()).toBe("c");
    });

    it("prefers the unsaved choice over an older stored one", () => {
        const store = createStore();
        store.set("old");
        blockWrites();
        store.set("new");
        expect(localStorage.getItem("test:v1")).toBe("ok:old");
        expect(store.get()).toBe("new");
    });

    it("keeps the choice when reads and writes both throw", () => {
        const store = createStore();
        blockWrites();
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new Error("blocked");
        });
        expect(store.get()).toBe("none");
        store.set("a");
        expect(store.get()).toBe("a");
    });

    it("notifies subscribers until they unsubscribe", () => {
        const store = createStore();
        const listener = vi.fn();
        const unsubscribe = store.subscribe(listener);
        store.set("a");
        unsubscribe();
        store.set("b");
        expect(listener.mock.calls).toEqual([["a"]]);
    });

    it("follows changes from another tab and ignores other keys", () => {
        const store = createStore();
        const listener = vi.fn();
        const unsubscribe = store.subscribe(listener);

        localStorage.setItem("test:v1", "ok:a");
        storageEvent("other:v1");
        expect(listener).not.toHaveBeenCalled();
        storageEvent("test:v1");
        expect(listener.mock.calls).toEqual([["a"]]);

        localStorage.clear();
        storageEvent(null);
        expect(listener.mock.calls).toEqual([["a"], ["none"]]);
        expect(store.get()).toBe("none");
        unsubscribe();
    });

    it("takes a newer choice from another tab after a failed write", () => {
        const store = createStore();
        const unsubscribe = store.subscribe(() => {});
        const write = blockWrites();
        store.set("a");
        write.mockRestore();

        localStorage.setItem("test:v1", "ok:b");
        storageEvent("test:v1");
        expect(store.get()).toBe("b");
        unsubscribe();
    });

    it("listens for storage events only while it has subscribers", () => {
        const add = vi.spyOn(window, "addEventListener");
        const remove = vi.spyOn(window, "removeEventListener");
        const count = (spy: { mock: { calls: unknown[][] } }) =>
            spy.mock.calls.filter(([type]) => type === "storage").length;
        const store = createStore();
        expect(count(add)).toBe(0);
        const first = store.subscribe(() => {});
        const second = store.subscribe(() => {});
        expect(count(add)).toBe(1);
        first();
        first();
        expect(count(remove)).toBe(0);
        second();
        expect(count(remove)).toBe(1);
    });
});
