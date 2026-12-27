import type { ActiveTimer } from "../../state/types";

export type MotionSetting = "on" | "breaks" | "off";

/** Both run from 0 to 100. */
export interface MotionLevel {
    speed: number;
    amount: number;
}

export const STILL: MotionLevel = { speed: 0, amount: 0 };

const WORK: MotionLevel = { speed: 18, amount: 19 };
const BREAK: MotionLevel = { speed: 72, amount: 78 };
/** Paused, finished, or no timer. */
const IDLE: MotionLevel = { speed: 48, amount: 55 };

/** How lively a Scene is. Equal levels are the same object. */
export function motionLevel(setting: MotionSetting, timer: ActiveTimer | null, remainingMs: number): MotionLevel {
    if (setting === "off") return STILL;
    const running = timer !== null && !timer.paused && remainingMs > 0;
    if (running && timer.kind !== "Work") return BREAK;
    if (setting === "breaks") return STILL;
    return running ? WORK : IDLE;
}
