# Dev-server startup (`pnpm dev`)

This note explains what Vite does when `pnpm dev` starts, why a cold start used to stall at `[optimizer] scanning dependencies...`, and what changed (issue #193).

## What happens on startup

`pnpm dev` runs `vite`. The server starts listening in about 0.2 s. Before the app can load, two more things have to finish.

1. **Dependency optimizer (cold cache only).** It runs when `node_modules/.vite/deps/_metadata.json` is missing or out of date.
   - **Scan.** A Rolldown scanner build reads the entry HTML (`index.html` → `/src/main.tsx`), crawls every static and dynamic import in `src/` through the Vite plugin container, and collects the bare-package imports. It finds 17 packages: `@dnd-kit/{core,sortable,utilities}`, `@supabase/supabase-js`, `@tauri-apps/api/{core,window}`, `@tauri-apps/plugin-notification`, `date-fns`, `lucide-react`, `pptxgenjs`, `react`, `react-dom`, `react-dom/client`, `react-router-dom`, `react/jsx-dev-runtime`, `recharts`.
   - **Pre-bundle.** Rolldown bundles those packages into `node_modules/.vite/deps`. This step is cheap, about 0.3 s. `recharts` (7.1 MB on disk) and `pptxgenjs` (2.5 MB) are the largest, but neither costs much here. Bundled alone, `lucide-react` takes about 140 ms and `recharts` about 80 ms.
   - Requests for app modules wait until the scan finishes. The `[optimizer] scanning dependencies...` line is printed only when the scan runs longer than 1 s, so a missing line does not mean no scan ran.
2. **File watcher.** Chokidar walks the project root so it can watch for changes. This happens on every start, cold or warm. Only paths in `server.watch.ignored` (plus `.git` and `node_modules`) are skipped.

The cache is invalidated by changes to `pnpm-lock.yaml`, to the optimizer-relevant parts of `vite.config.ts` (its `configHash`), or by deleting `node_modules/.vite/deps`. A fresh `pnpm install` that changes the lockfile forces a new scan.

## Root causes

Both causes are directory walks over large trees in the repository root that the app never imports.

| Directory | Size | Files | Walked by |
| --- | --- | --- | --- |
| `src-tauri/target/` (Cargo build output) | ~15 GB | ~24,900 | Optimizer scan (`**/*.html` glob) |
| `.pnpm-store/` (stray repo-local pnpm store) | ~284 MB | ~26,800 | Optimizer scan **and** the file watcher |

- Vite's default scan entry is the glob `**/*.html`. It ignores only `node_modules`, `build.outDir`, `__tests__` and `coverage`. On this repo it walked both trees above and picked up 68 brotli-compressed `tauri-codegen-assets/*.html` files from `src-tauri/target` as scan entries.
- The watcher already ignored `src-tauri/**` but not `.pnpm-store/**`. Walking ~26,800 files kept Node's main thread busy for about 7.5 s after the server started. That time showed up in whichever phase was running: the scan before the fix, or pre-bundling and module transforms on a warm start.
- On a cold OS file cache (the first run after a reboot or a big install), real-time antivirus scanning makes both walks much slower. The first measured run spent **141 s** in the scan. Later runs on a warm file cache took about 8 s.

## Fix (`vite.config.ts`, dev-only)

```ts
optimizeDeps: { entries: ["index.html"] },
server: { watch: { ignored: ["**/src-tauri/**", "**/.pnpm-store/**"] } },
```

`optimizeDeps` and `server.watch` apply only to the dev server. `vite build` output is unchanged. `index.html` is the only app entry, and the build has no custom `rolldownOptions.input`. `src/viteDevConfig.test.ts` checks both settings.

## Measurements

Machine: Windows 11, Node 24.16.0, Vite 8.2.0. Each run spawns `vite` with `DEBUG=vite:deps`. **Cold** means `node_modules/.vite/deps` was deleted first. **Warm** means it was kept. "App loaded" is the time from process start until `/src/main.tsx` and all 172 modules it imports statically, including the pre-bundled deps, have been served. That is roughly when a browser tab finishes loading. All of these runs had a warm OS file cache.

| Run | Scan | Pre-bundle | `/src/main.tsx` served | App loaded |
| --- | --- | --- | --- | --- |
| Before, cold ×3 | 7.4 / 7.7 / 7.8 s | 0.34 s | 7.6 / 7.9 / 8.1 s | **8.1 / 8.4 / 8.6 s** |
| Before, warm ×3 | — | — | 0.4 s | **8.1 / 7.9 / 7.8 s** |
| After, cold ×3 | 1.2 / 1.4 / 1.4 s | 0.31 s | 1.4 / 1.6 / 1.6 s | **1.8 / 2.1 / 2.1 s** |
| After, warm ×3 | — | — | 0.4 s | **1.9 / 1.6 / 1.6 s** |

Each change alone, cold, 2 runs:

- Watcher ignore only: app loaded in 2.0 / 2.2 s. On a warm file cache this accounts for the whole win.
- `optimizeDeps.entries` only: app loaded in 8.8 / 9.0 s. The scan drops to 0.26 s, but the watcher's walk still blocks the main thread, so pre-bundling takes 8 s.

The scan-entry change matters mainly on a **cold OS file cache**. There the scan glob walked the 15 GB `src-tauri/target` tree, and that walk accounts for most of the 141 s first run. Reproducing a cold OS file cache needs admin tools to flush the standby list, so the after-fix cold-file-cache time has not been measured. After the fix, the scan opens only `index.html` and the files it imports.

## Contributor checklist

- **Delete a repo-local `.pnpm-store/` if you have one.** pnpm's real store is `%LOCALAPPDATA%\pnpm\store\v3` (see `storeDir` in `node_modules/.modules.yaml`). A `.pnpm-store/` in the repo is left over from an old install, is git-ignored, and is now skipped by the watcher. Deleting it still saves disk space: `Remove-Item -Recurse -Force .pnpm-store`.
- **Optional: exclude the repo from real-time antivirus scanning.** Windows Defender scans `node_modules` (~69,000 files) and `src-tauri/target` when they are first read. Adding the repository folder as a Defender exclusion, or using a Dev Drive, shortens the first `pnpm dev`, `pnpm install` and `cargo` build after a reboot. This is a personal security trade-off, not a requirement.
- **Forcing a re-optimize** (after a dependency looks stale): delete `node_modules/.vite/deps` or run `pnpm dev --force`.
- **Re-measuring:** `pnpm dev --debug` (or `$env:DEBUG="vite:deps"; pnpm dev`) prints `Scan completed in <ms>ms` followed by the discovered dependency list, and then `Dependencies bundled in <ms>ms`.
