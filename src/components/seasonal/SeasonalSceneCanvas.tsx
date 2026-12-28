import React, { useLayoutEffect, useRef } from "react";
import type { SceneDefinition, SceneStyle } from "../../lib/seasonalScenes";

// SeasonalBackdrop loads this module on demand, and every drawing with it.
export { SCENES } from "../../lib/seasonalScenes";

const MAX_PIXEL_RATIO = 2;

export interface SeasonalSceneCanvasProps {
    definition: SceneDefinition;
    sceneStyle: SceneStyle;
    light: boolean;
    className?: string;
}

/** One still Scene, drawn at the size of its container. */
export const SeasonalSceneCanvas: React.FC<SeasonalSceneCanvasProps> = ({ definition, sceneStyle, light, className = "" }) => {
    const ref = useRef<HTMLCanvasElement | null>(null);

    useLayoutEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;
        let drawn = "";
        const draw = () => {
            const { clientWidth: width, clientHeight: height } = canvas;
            if (width === 0 || height === 0) return;
            const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
            const size = `${width} ${height} ${ratio}`;
            if (size === drawn) return;
            drawn = size;
            // Setting the size also clears the canvas and resets its transform.
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(height * ratio);
            ctx.scale(canvas.width / width, canvas.height / height);
            definition.drawScene(ctx, sceneStyle, { width, height, light });
        };
        draw();
        const observer = new ResizeObserver(draw);
        observer.observe(canvas);
        // A move to a screen with another pixel ratio may keep the size.
        window.addEventListener("resize", draw);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", draw);
        };
    }, [definition, sceneStyle, light]);

    return <canvas ref={ref} className={`absolute inset-0 h-full w-full ${className}`} />;
};
