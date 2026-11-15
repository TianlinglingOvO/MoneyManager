# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

`AGENTS.md` (imported above) is the authoritative list of domain and safety invariants: funds, matters, budgets, health, OpenClaw, UI and motion rules, and versioning. Read it before changing behavior. If you change an invariant, update `AGENTS.md`, `CHANGELOG.md`, and the relevant `docs/*.md` in the same change. This file adds only what `AGENTS.md` does not cover: commands, the production topology, and the operational hazards.

SMB — Sutady Moneybook is a single-owner personal ledger, and most of the docs and UI copy are in Chinese. Machine-specific notes, if any, live in the gitignored `CLAUDE.local.md`.

## Commands (Windows; use `npm.cmd`, Node 22+ for `node:sqlite`)

```powershell
npm.cmd test                                   # vitest run (all)
npm.cmd test -- tests/funds.test.ts            # single file
npm.cmd test -- tests/funds.test.ts -t "baseline"   # single test by name
npm.cmd run typecheck                          # browser tsconfig + tsconfig.server.json
npm.cmd run format                             # Prettier --write (format:check verifies)
npm.cmd run lint                               # ESLint (typescript-eslint + react-hooks)
npm.cmd run check                              # format:check + lint + typecheck + test
npm.cmd run build                              # fonts → tsc → vite build → esbuild server to dist-server/index.js
npm.cmd run backup:snapshot -- pre-deploy      # integrity-checked SQLite snapshot into backups/local/
npm.cmd run backup:verify-restore              # restore latest snapshot into a temp dir and verify
```

`format:check`, `lint`, and `typecheck` are the static gates, and `.github/workflows/ci.yml` runs them with the tests and build on Linux and Windows. `npm install` of several packages at once, `npm update`, and `npm audit fix` can crash here with an npm arborist error (`reading 'edgesOut'`); install one package at a time with an explicit version. Run PowerShell scripts in `scripts/` with `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\<name>.ps1`, because the machine's execution policy blocks direct `.ps1` runs.

Tests never touch the real ledger. `tests/helpers.ts#createTestContext` builds a fresh temp-dir SQLite database with `authMode: "disabled"` and blanks the backup upload and OpenClaw hook settings that `.env` would otherwise supply, so tests never reach Google Drive or OpenClaw. API tests use Supertest against `createApp(config, database)`.

## Dev and production share `.env`

On a deployed machine, `.env` is the production configuration: `AUTH_MODE=cloudflare`, `PORT=8788`, and `DATABASE_PATH=./data/money-manager.sqlite`, which is the real ledger. `server/config.ts` loads it through `dotenv/config`, so **`npm.cmd run dev` uses the same database and port as the running production service**:

- Port 8788 is normally already taken by the production service, so `dev:server` fails to bind. `vite.config.ts` hard-codes the proxy `/api` → `127.0.0.1:8788`, so `dev:web` on its own talks to the **production** API.
- Any server start, dev or prod, applies pending migrations in `db/migrations.ts` to whatever `DATABASE_PATH` points at. It takes a verified pre-migration snapshot first.
- With `AUTH_MODE=cloudflare`, direct localhost requests have no Access JWT and return 401.

`dotenv` does not override variables that are already set. To run a throwaway server, set `$env:AUTH_MODE`, `$env:DATABASE_PATH` (for example under `output/`), and `$env:PORT` in the shell first. Check with the owner before starting anything that could write to `data/money-manager.sqlite`, and prefer covering changes with tests.

Never read or print values from `.env` or `~/.openclaw/.env`. Key names are fine.

## Production topology (Cloudflare, OpenClaw)

```
Browser / Android PWA ──HTTPS──► Cloudflare Access app "web" (root hostname; email OTP; Allow = one email)
                                   │
OpenClaw (WSL) ──HTTPS /mcp──► Cloudflare Access app "mcp" (path /mcp; Service Auth = service token)
                                   │
                            Cloudflare Tunnel ──► cloudflared Windows service ──► http://127.0.0.1:8788 (Node)
```

- **Tunnel.** `cloudflared` runs as its own Windows service. For a dashboard-created (remotely managed) tunnel, the public hostname and ingress live in the Cloudflare Zero Trust dashboard, not in this repo. `deploy/cloudflared-config.yml.example` applies only to a locally managed tunnel. The Node server must keep listening on `127.0.0.1`; `validateProductionConfig` enforces the auth settings.
- **Access** has two apps with different Audience tags. The more specific `/mcp` path app overrides the root app. `server/auth.ts` verifies `Cf-Access-Jwt-Assertion` against `https://<CF_ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`:
  - `createUserAuth` (all of `/api/v1`): audience `CF_ACCESS_AUD`, and the JWT `email` must equal `ALLOWED_EMAIL`.
  - `createMcpAuth` (`/mcp`): `Authorization: Bearer MCP_API_TOKEN` (constant-time compare, at least 32 chars in production) **and** a JWT with audience `CF_ACCESS_MCP_AUD`. With `MCP_REQUIRE_CF_ACCESS=false` only the Bearer token is checked, so any MCP client that can send a header can connect; the `/mcp` Access app must then use a Bypass policy (deleting it would put `/mcp` under the web app's email login). A failure-only rate limiter sits in front of the auth.
- **OpenClaw** runs in WSL and connects with `deploy/openclaw-money-manager.json` (streamable-http). It sends the Bearer token plus `CF-Access-Client-Id` and `CF-Access-Client-Secret` from `~/.openclaw/.env`. `scripts/configure-openclaw-wsl.sh`, launched by `配置OpenClaw凭据.cmd`, writes those values.
- **Coupled values.** Renaming the domain, recreating an Access app (which changes its AUD), changing the team domain, or rotating the service token or `MCP_API_TOKEN` requires matching updates in `.env` and/or `~/.openclaw/.env`, then a service restart. Changing any one side alone breaks login or MCP.
- Session expiry is handled by the `/auth/refresh`, `/auth/complete`, and `/auth/refresh-boot.js` routes in `server/app.ts`, together with the PWA. This is why `/api`, `/auth`, `/cdn-cgi`, and `/mcp` must stay out of service-worker navigation caching.
- Claude cannot see or change the Cloudflare dashboard. Don't guess its state. Treat `docs/DEPLOYMENT.md` as the intended configuration and ask the owner to check the dashboard when something doesn't match.

## Running and deploying production

- `打开 SMB.cmd`, `npm.cmd start`, and `scripts/start-production.ps1` all run `scripts/start-server.mjs`. It is a supervisor that spawns `dist-server/index.js` with `SMB_SUPERVISED=1` and restarts it when the child exits with code **82** (`RELOAD_EXIT_CODE` in `server/reload.ts`; the two values must stay equal). `scripts/install-startup-task.ps1` registers a Windows logon task. The tunnel is a separate Windows service.
- Deploy flow: `backup:snapshot` → `test`, `typecheck`, `build` → in the app, Settings → 检查并刷新 (`POST /api/v1/system/reload`, same-origin only), which restarts onto the new `dist-server` → confirm `http://127.0.0.1:8788/health` reports the `package.json` version. The reload never compiles; it only loads what `build` produced.
- Backups: a daily scheduler in production (`server/backup.ts`) writes local snapshots plus `age`-encrypted uploads to Google Drive via `rclone`, using the owner's own Google OAuth client (`配置Google Drive授权.cmd`). Restore steps are in `docs/RECOVERY.md`.

## Architecture

- **Server** (`server/`, Express 5, ESM, bundled with esbuild). `server/index.ts` loads config, opens the `node:sqlite` `DatabaseSync` singleton (`server/database.ts`: WAL, `synchronous=FULL`, ordered migrations from `db/migrations.ts`), and calls `createApp`. `server/app.ts` is the composition root: security middleware, `/health`, `/auth`, `/mcp`, then `/api/v1` behind the rate limiter and `userAuth`, then `dist/` with an SPA fallback. `server/services.ts#createServices` builds the service graph once, and each `server/routes/*.ts` module (`ledger`, `funds`, `budgets`, `matters`, `system`) receives it as an `AppContext`. Handlers throw instead of calling `next(error)`; Express 5 forwards the throw to the error handler in `app.ts`.
  - The domain services are `repository/` (categories, transactions, proposals), `funds/`, `matters/`, `budgets.ts`, `health.ts`, `settings.ts`, `backup.ts`, `openclaw-reminder.ts`, and `openclaw-control/`. The four folders each export one class from `index.ts` (`LedgerRepository`, `FundsService`, `MattersRepository`, `OpenClawControlService`) and split its methods into layered files, e.g. `funds/base.ts` → `accounts.ts` → `movements.ts` → `transfers.ts` → `adjustments.ts`; a layer is an abstract class that extends the one below, so `this`, the shared savepoint, and the public API are unchanged. A method needed by a lower layer but implemented higher up is declared `abstract` there (see `purgeExpiredTrash` in `repository/transactions.ts`). Small shared helpers sit beside them: `ledger-date.ts` (today in the ledger timezone), `stable-hash.ts`, `csv.ts`, and `exports.ts`. Routes and MCP tools call the same service methods, so business rules belong in the services, never in route or tool handlers.
  - `db/schema.ts` is a typed reference of the current schema, written with `drizzle-orm` table builders; `tests/schema-mirror.test.ts` fails when it and the migrated database disagree. Nothing generates migrations from it (`drizzle-kit` was removed in 2.10.1). The runtime uses raw SQL. Schema changes go in a new numbered entry in `db/migrations.ts` and need a matching update to the "current version" in `AGENTS.md`.
- **MCP** (`server/mcp/`). `transport.ts#attachMcpRoutes` keeps one `StreamableHTTPServerTransport` per `mcp-session-id`, and `server.ts#createLedgerMcpServer` registers about 77 tools from `ledger-tools.ts` (read-only lookups and proposals), `direct-tools.ts`, `funds-tools.ts`, `budget-tools.ts`, and `matter-tools.ts` (which calls `matter-read-tools.ts`, `loan-tools.ts`, `subscription-tools.ts`, and `plan-tools.ts` in that order); `shared.ts` holds the annotations and amount helpers. Registration order is the order clients see in `tools/list`, so keep it stable. `server/openclaw-control/` owns the `confirm`/`direct` mode, proposals, `requestId` idempotency and request hashes, reversible operation snapshots, and the 15-minute stale-operation sweep. New write tools must follow that pattern. Tool descriptions are the contract OpenClaw's model reads, so keep them accurate. `scripts/mcp-smoke.mjs` is a smoke client.
- **Shared** (`shared/`). Zod schemas and types are used by the API, MCP, and client. `app-metadata.ts` re-exports the version from `package.json`.
- **Client** (`src/`, React 19, React Router 7, TanStack Query, Vite PWA). `src/api.ts` is the single fetch layer; writes send `expectedUpdatedAt`. `App.tsx` defines routes and `components/AppShell.tsx` provides the navigation and badges. Pages live in `src/pages/`; the Matters, Funds, and Insights pages keep their forms, tabs, and sections in `src/pages/matters/`, `src/pages/funds/`, and `src/pages/insights/`, and the entry sheet keeps its field groups in `src/components/entry/`. The ledger "today" comes from `ledger-clock.tsx` (the server timezone setting), never from the browser clock.
  - Routes: `/` insights, `/bills`, `/matters`, `/funds`, `/categories`, `/proposals` (OpenClaw 操作中心), and `/settings`. `/analytics` and the retired `/ai` redirect to `/`. The phone bottom bar shows 洞察, 账单, 事项, and 资金 plus 记一笔; 分类, the operation centre, and 设置 sit in the phone header.
  - Appearance: `public/theme-boot.js` applies the cached theme before React loads, then `appearance.tsx` takes over. Both resolve `auto` from `prefers-color-scheme`, so change them together.
  - Forms track unsaved edits with `src/form-state.ts#useDirtyCheck` and pass it to `BottomSheet`'s `dirty`. `.text-button` has a base style near the top of `src/styles.css`; component rules refine it.
  - Styling is one ordered cascade: `src/styles.css` only lists `@import "./styles/NN-area.css"` lines, and that order is part of the design (the built CSS is byte-identical to the former single file). Add a rule to the partial of its area. Generic component rules in later partials (for example `.segmented-control`) override earlier page rules of equal specificity. When a page-specific rule must win, raise its specificity instead of relying on order; the 2.8.0 plan-scope bug came from this. The page background is the fixed `body::before` layer, and `body` must keep `isolation: isolate` (guarded by `tests/styles.test.ts`).
  - The Claude desktop in-app browser pauses `requestAnimationFrame` in background tabs and when the page reports `visibilityState: hidden`, and its colour-scheme emulation does not fire `matchMedia` change events. Measure animations only in a visible, front tab.

## Repo notes

- The repository is published publicly as an open-source template. Keep real domains, emails, Access AUD tags, tokens, and personal screenshots or notes out of tracked files, including test fixtures; use `money.example.com`-style placeholders.