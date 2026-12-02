# Tauri + React + Typescript

## Local development

```powershell
pnpm dev
```

The app is served at <http://127.0.0.1:3000> and <http://localhost:3000>.

Git Bash/mintty can return the shell to its prompt while the `cmd.exe -> node` child tree keeps running, so port 3000 stays bound and the next `pnpm dev` fails with `Port 3000 is already in use`. When that happens, run:

```powershell
pnpm dev:stop
```

If `pnpm dev` is slow to become usable, especially the first run after an install, see [docs/dev-startup.md](docs/dev-startup.md). It explains the dependency optimizer's `scanning dependencies...` phase and the local cleanup steps (stray `.pnpm-store/`, antivirus exclusions).

## Checks and packaging

Use the smallest checks that cover the changes.

| Command                 | Coverage and prerequisites                                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test:unit`        | Frontend, auth, context, and pure-engine tests in Vitest.                                                                                                  |
| `pnpm test:pwa`         | Production build and generated manifest, service worker, and mobile metadata checks. Requires the public build environment.                                |
| `pnpm test:platform`    | Static checks for the native shell, retained capabilities, local `dist` packaging, and workflow cleanup.                                                   |
| `pnpm test:integration` | Supabase configuration and data checks. Requires the local stack and resets its database.                                                                  |
| `pnpm test:e2e`         | Playwright against local Supabase. Requires Chromium, the local stack, and the served invite function.                                                     |
| `pnpm test:all`         | Unit, PWA output, platform, integration, and E2E checks. Build the production app first to generate the PWA files.                                         |
| `pnpm tauri build`      | Windows packaging smoke check. Requires Rust/Tauri tooling and the public build environment. The MSI is written to `src-tauri/target/release/bundle/msi/`. |

See the [Supabase setup guide](supabase/README.md#local-setup) for the local stack and public build variables.

## Updating

Run `pnpm install` to make sure dependencies are up to date, then use the commands below. The explicit `run` is required: bare `pnpm version` invokes pnpm's own version-bump command instead of this project script.

```powershell
pnpm run version patch git
pnpm run version minor git
pnpm run version major git
```

Each command bumps `package.json`, synchronizes `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, and runs `pnpm tauri build` (which also updates `src-tauri/Cargo.lock`). After a successful build, the optional `git` argument runs `git add .` and `git commit -m "vX.X.X"`. This includes all current changes, including untracked files that Git does not ignore. It does not create a tag or push.

Run `pnpm app` to check the app, or install the new MSI from `src-tauri/target/release/bundle/msi/`.

Push supabase edge functions `npx supabase functions deploy <name> --no-verify-jwt` using no verify jwt as needed.
