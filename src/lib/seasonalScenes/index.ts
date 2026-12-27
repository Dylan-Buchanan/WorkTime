import type { SeasonalThemeId } from "../theme";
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
 */
export const SCENES: Partial<Record<SeasonalThemeId, SceneDefinition>> = { winter };
