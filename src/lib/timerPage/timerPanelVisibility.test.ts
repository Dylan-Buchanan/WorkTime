import { afterEach, expect, it, vi } from "vitest";
import {
    DEFAULT_TIMER_PANEL_VISIBILITY,
    TIMER_PANEL_VISIBILITY_STORAGE_KEY,
    clearTimerPanelVisibility,
    createTimerPanelVisibilityStore,
    getTimerPanelVisibility,
    setTimerPanelVisibility,
    subscribeToTimerPanelVisibility,
    type TimerPanelVisibility,
} from ".";

const OTHER_KEYS = [
    "worktime:agent:startOfDayPlan:v1",
    "worktime:resume:v1",
    "worktime:theme:v1",
    "worktime:sound:v1",
    "worktime:todo-banner:v1",
    "worktime:staging:v1:x",
];

function createFakeStorage(seed: Record<string, string> = {}) {
    const values = new Map(Object.entries(seed));
    return {
        values,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key),
    };
}

const HIDDEN_PROJECTIONS: TimerPanelVisibility = { projections: false, today: true };
const HIDDEN_BOTH: TimerPanelVisibility = { projections: false, today: false };

afterEach(() => {
    clearTimerPanelVisibility();
});

it("defaults to showing both timer page blocks", () => {
    expect(createTimerPanelVisibilityStore(createFakeStorage()).get()).toEqual(DEFAULT_TIMER_PANEL_VISIBILITY);
    expect(DEFAULT_TIMER_PANEL_VISIBILITY).toEqual({ projections: true, today: true });
});

it("round-trips one hidden block without touching the other", () => {
    const storage = createFakeStorage();
    const store = createTimerPanelVisibilityStore(storage);

    expect(store.set(HIDDEN_PROJECTIONS)).toEqual(HIDDEN_PROJECTIONS);
    expect(JSON.parse(storage.getItem(TIMER_PANEL_VISIBILITY_STORAGE_KEY)!)).toEqual(HIDDEN_PROJECTIONS);
    expect(createTimerPanelVisibilityStore(storage).get()).toEqual(HIDDEN_PROJECTIONS);
});

it("persists both blocks hidden and clears back to both visible", () => {
    const storage = createFakeStorage();
    const store = createTimerPanelVisibilityStore(storage);

    expect(store.set(HIDDEN_BOTH)).toEqual(HIDDEN_BOTH);
    expect(createTimerPanelVisibilityStore(storage).get()).toEqual(HIDDEN_BOTH);

    expect(store.clear()).toEqual(DEFAULT_TIMER_PANEL_VISIBILITY);
    expect(storage.values.size).toBe(0);
    expect(createTimerPanelVisibilityStore(storage).get()).toEqual(DEFAULT_TIMER_PANEL_VISIBILITY);
});

it.each([
    null,
    [],
    "nope",
    42,
    { projections: false },
    { today: false },
    { ...HIDDEN_BOTH, extra: true },
    { projections: "false", today: true },
    { projections: false, today: 0 },
].map((invalid) => ({ invalid })))("rejects unsupported stored values and falls back to both visible ($invalid)", ({ invalid }) => {
    const storage = createFakeStorage({ [TIMER_PANEL_VISIBILITY_STORAGE_KEY]: JSON.stringify(invalid) });
    const store = createTimerPanelVisibilityStore(storage);

    expect(store.get()).toEqual(DEFAULT_TIMER_PANEL_VISIBILITY);
    expect(() => store.set(invalid as TimerPanelVisibility)).toThrow("Unsupported timer panel visibility");
    expect(store.get()).toEqual(DEFAULT_TIMER_PANEL_VISIBILITY);
});

it("falls back to both visible for malformed JSON and a missing key", () => {
    expect(createTimerPanelVisibilityStore(createFakeStorage({
        [TIMER_PANEL_VISIBILITY_STORAGE_KEY]: "{broken",
    })).get()).toEqual(DEFAULT_TIMER_PANEL_VISIBILITY);
    expect(createTimerPanelVisibilityStore(createFakeStorage()).get()).toEqual(DEFAULT_TIMER_PANEL_VISIBILITY);
});

it("keeps the chosen visibility in memory when storage throws", () => {
    const unavailable = () => {
        throw new Error("storage blocked");
    };
    const store = createTimerPanelVisibilityStore({
        getItem: unavailable,
        setItem: unavailable,
        removeItem: unavailable,
    });

    expect(store.get()).toEqual(DEFAULT_TIMER_PANEL_VISIBILITY);
    expect(() => store.set(HIDDEN_BOTH)).not.toThrow();
    expect(store.get()).toEqual(HIDDEN_BOTH);
    expect(() => store.clear()).not.toThrow();
    expect(store.get()).toEqual(DEFAULT_TIMER_PANEL_VISIBILITY);
});

it("publishes singleton updates synchronously until unsubscribed", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToTimerPanelVisibility(listener);

    setTimerPanelVisibility(HIDDEN_PROJECTIONS);
    expect(getTimerPanelVisibility()).toEqual(HIDDEN_PROJECTIONS);
    clearTimerPanelVisibility();
    expect(listener.mock.calls).toEqual([[HIDDEN_PROJECTIONS], [DEFAULT_TIMER_PANEL_VISIBILITY]]);

    unsubscribe();
    setTimerPanelVisibility(HIDDEN_BOTH);
    expect(listener).toHaveBeenCalledTimes(2);
});

it("keeps isolated stores and their subscribers independent", () => {
    const first = createTimerPanelVisibilityStore(createFakeStorage());
    const second = createTimerPanelVisibilityStore(createFakeStorage());
    const listener = vi.fn();
    const unsubscribe = first.subscribe(listener);

    second.set(HIDDEN_BOTH);
    expect(first.get()).toEqual(DEFAULT_TIMER_PANEL_VISIBILITY);
    expect(listener).not.toHaveBeenCalled();

    first.set(HIDDEN_PROJECTIONS);
    expect(listener).toHaveBeenCalledExactlyOnceWith(HIDDEN_PROJECTIONS);

    unsubscribe();
    first.clear();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(second.get()).toEqual(HIDDEN_BOTH);
    expect(getTimerPanelVisibility()).toEqual(DEFAULT_TIMER_PANEL_VISIBILITY);
});

it("writes only its own key and leaves the other surface keys untouched", () => {
    const storage = createFakeStorage(Object.fromEntries(OTHER_KEYS.map((key) => [key, "keep"])));
    const setItem = vi.spyOn(storage, "setItem");

    createTimerPanelVisibilityStore(storage).set(HIDDEN_BOTH);

    expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledWith(TIMER_PANEL_VISIBILITY_STORAGE_KEY, expect.any(String));
    for (const key of OTHER_KEYS) expect(storage.getItem(key)).toBe("keep");
});

it("clears only its own key and never throws when storage is blocked", () => {
    const storage = createFakeStorage({
        [TIMER_PANEL_VISIBILITY_STORAGE_KEY]: JSON.stringify(HIDDEN_BOTH),
        ...Object.fromEntries(OTHER_KEYS.map((key) => [key, "keep"])),
    });

    createTimerPanelVisibilityStore(storage).clear();

    expect(storage.getItem(TIMER_PANEL_VISIBILITY_STORAGE_KEY)).toBeNull();
    for (const key of OTHER_KEYS) expect(storage.getItem(key)).toBe("keep");
    expect(() => clearTimerPanelVisibility()).not.toThrow();
});
