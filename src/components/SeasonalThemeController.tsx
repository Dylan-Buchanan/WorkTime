import { useEffect, useSyncExternalStore } from "react";
import {
    SEASONAL_THEME_LABELS,
    announcedPreference,
    announcementFor,
    checkLookDay,
    getLookDay,
    seasonalPreference,
    setLookDayHeld,
    subscribeToLookDay,
    withSwitch,
    type SeasonalChoice,
    type SeasonalThemeId,
} from "../lib/theme";
import { useAppState } from "../state/AppStateContext";
import { useToast, type ToastContextValue } from "../state/ToastContext";

const toast = { durationMs: 12_000, tone: "neutral" } as const;

function markRun(choice: SeasonalChoice) {
    const previous = announcedPreference.get();
    const { announce, announced } = announcementFor(choice, getLookDay(), previous);
    if (announced !== previous) announcedPreference.set(announced);
    return announce;
}

function setSwitch(id: SeasonalThemeId, on: boolean) {
    seasonalPreference.set(withSwitch(seasonalPreference.get(), id, on));
}

function announceRun(showToast: ToastContextValue["showToast"]) {
    const result = markRun(seasonalPreference.get());
    if (!result) return;
    const { id, until } = result;
    const name = SEASONAL_THEME_LABELS[id];
    const end = new Date(until.year, until.month - 1, until.day)
        .toLocaleDateString("en-US", { month: "short", day: "numeric" });
    showToast(`${name} is here until ${end}`, {
        ...toast,
        action: {
            label: "Hide",
            onAction() {
                setSwitch(id, false);
                showToast(`${name} is hidden. Turn it back on in Settings › Appearance.`, {
                    ...toast,
                    action: { label: "Undo", onAction: () => setSwitch(id, true) },
                });
            },
        },
    });
}

export default function SeasonalThemeController() {
    const { state, isPaused, remainingMs } = useAppState();
    const held = state?.timer?.kind === "Work" && !isPaused && remainingMs() > 0;
    const { showToast } = useToast();
    const day = useSyncExternalStore(subscribeToLookDay, getLookDay);

    useEffect(() => setLookDayHeld(held), [held]);
    useEffect(() => () => setLookDayHeld(false), []);
    // Settings changes in either tab silently consume the newly visible run.
    useEffect(() => seasonalPreference.subscribe(markRun), []);

    useEffect(() => {
        let active = true;
        function announce() {
            if (active && document.visibilityState === "visible" && day === getLookDay()) announceRun(showToast);
        }
        function check() {
            if (document.visibilityState !== "visible") return;
            checkLookDay();
            if (day !== getLookDay() || seasonalPreference.get().mode !== "automatic") return;
            // Serialize the read and write when two visible windows wake together.
            if (navigator.locks) void navigator.locks.request("worktime:seasonal-announced", announce).catch(announce);
            else announce();
        }
        check();
        document.addEventListener("visibilitychange", check);
        return () => {
            active = false;
            document.removeEventListener("visibilitychange", check);
        };
    }, [day, showToast]);

    return null;
}
