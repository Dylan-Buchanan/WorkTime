import { existsSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserConfig } from "vite";
import viteConfig from "../vite.config";

// Guards the dev-startup fix documented in docs/dev-startup.md.
async function resolveConfig(command: "serve" | "build"): Promise<UserConfig> {
    const factory = viteConfig as unknown as (env: { mode: string; command: string }) => UserConfig | Promise<UserConfig>;
    return factory({ mode: "development", command });
}

describe("vite dev-server startup config", () => {
    beforeEach(() => {
        vi.stubEnv("VITE_SUPABASE_URL", "http://127.0.0.1:54321");
        vi.stubEnv("VITE_SUPABASE_ANON_KEY", "test-anon-key");
    });
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("seeds the dependency scanner only from the app's HTML entry", async () => {
        const config = await resolveConfig("serve");
        // Vite's default `**/*.html` scan glob walks src-tauri/target and the
        // repo-local .pnpm-store; the explicit entry keeps it out of both.
        expect(config.optimizeDeps?.entries).toEqual(["index.html"]);
        expect(existsSync("index.html")).toBe(true);
        // The scanner entry must match what the build bundles: no custom inputs.
        expect(config.build?.rolldownOptions?.input).toBeUndefined();
    });

    it("keeps the dev file watcher out of the Cargo target and the local pnpm store", async () => {
        const config = await resolveConfig("serve");
        const ignored = config.server?.watch?.ignored;
        expect(ignored).toEqual(expect.arrayContaining(["**/src-tauri/**", "**/.pnpm-store/**"]));
    });
});
