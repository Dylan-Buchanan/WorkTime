import type { SeasonalThemeId } from "../theme";
import { fall } from "./fall";
import { spring } from "./spring";
import { summer } from "./summer";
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
 * The Scenes drawn so far. A Seasonal theme without one shows only its colours.
 * Importing this module loads every drawing, so the app imports it on demand.
 * Keep in step with AVAILABLE_SCENES in available.ts until all eight Seasonal
 * themes have a Scene; the backdrop uses that list to decide whether to load
 * this module.
 */
export const SCENES: Partial<Record<SeasonalThemeId, SceneDefinition>> = { winter, spring, summer, fall };
