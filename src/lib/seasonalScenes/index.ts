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

export interface SceneDefinition {
    drawScene(ctx: CanvasRenderingContext2D, style: SceneStyle, frame: SceneFrame): void;
}

/**
 * The Scene of each Seasonal theme. Importing this module loads every drawing,
 * so the app imports it on demand. AVAILABLE_SCENES in available.ts lists the
 * same Seasonal themes, for the backdrop to decide whether to load this module.
 */
export const SCENES: Record<SeasonalThemeId, SceneDefinition> = {
    winter, valentines, spring, summer, fall, halloween, thanksgiving, christmas,
};
