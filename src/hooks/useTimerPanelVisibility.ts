import { useCallback, useEffect, useState } from "react";
import {
    getTimerPanelVisibility,
    setTimerPanelVisibility,
    subscribeToTimerPanelVisibility,
    type TimerPanelVisibility,
} from "../lib/timerPage";

export interface TimerPanelVisibilityState {
    visibility: TimerPanelVisibility;
    setVisibility: (next: TimerPanelVisibility) => void;
}

export function useTimerPanelVisibility(): TimerPanelVisibilityState {
    const [visibility, setVisibilityState] = useState(() => getTimerPanelVisibility());

    useEffect(() => {
        const unsubscribe = subscribeToTimerPanelVisibility(setVisibilityState);
        setVisibilityState(getTimerPanelVisibility());
        return unsubscribe;
    }, []);

    const setVisibility = useCallback((next: TimerPanelVisibility) => {
        setTimerPanelVisibility(next);
    }, []);

    return { visibility, setVisibility };
}
