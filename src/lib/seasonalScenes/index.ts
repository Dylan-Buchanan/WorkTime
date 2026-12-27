import type { SeasonalThemeId } from "../theme";
import { christmas } from "./christmas";
import { fall } from "./fall";
import { halloween } from "./halloween";
import { spring } from "./spring";
import { summer } from "./summer";
import { thanksgiving } from "./thanksgiving";
import { valentines } from "./valentines";
import { winter } from "./winter";

export type SceneStyle = "horizon" | "atmosphere";

export interface SceneFrame {
    width: number;
    height: number;
    light: boolean;
}

export interface MotionFrame extends SceneFrame {
    /** Seconds of motion so far, already scaled by speed: time += dt * speed / 50. */
    time: number;
    /** 0 to 1. Scales how many pieces show, and fades the last one in and out. */
    amount: number;
}

export interface SceneDefinition {
    drawScene(ctx: CanvasRenderingContext2D, style: SceneStyle, frame: SceneFrame): void;
    /**
     * The pieces that move over the still Scene, on a cleared canvas of their
     * own. Work out every position from `time` and `noise`, and keep no state.
     */
    drawMotion?(ctx: CanvasRenderingContext2D, style: SceneStyle, frame: MotionFrame): void;
}

/**
 * The Scene of each Seasonal theme. Importing this module loads every drawing,
 * so the app imports it on demand. AVAILABLE_SCENES in available.ts lists the
 * same Seasonal themes, for the backdrop to decide whether to load this module.
 */
export const SCENES: Record<SeasonalThemeId, SceneDefinition> = {
    winter, valentines, spring, summer, fall, halloween, thanksgiving, christmas,
};
