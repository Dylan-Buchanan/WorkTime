import { useEffect, useState } from "react";

export const MINUTE_MS = 60_000;

/** A counter that moves once a minute while the page is visible, so a live plan moves with time. */
export function useMinuteTick(): number {
    const [minute, setMinute] = useState(0);
    useEffect(() => {
        const isVisible = () => typeof document === "undefined" || document.visibilityState === "visible";
        const tick = () => {
            if (!isVisible()) return;
            setMinute((value) => value + 1);
        };
        const id = setInterval(tick, MINUTE_MS);
        // A hidden document does not tick; on return, one bump catches the clock up.
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", tick);
        return () => {
            clearInterval(id);
            if (typeof document !== "undefined") document.removeEventListener("visibilitychange", tick);
        };
    }, []);
    return minute;
}
