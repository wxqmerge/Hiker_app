# AGENTS.md

## Repo Layout
- `server/`: Express/TS API server (reads/writes `exported_data/` JSON files)
- `shared/types/`: Shared TypeScript interfaces, compiled to JS via `scripts/compile-shared.js`
- `scripts/`: Build helpers (`compile-shared.js`, `patch-shared-imports.js`, `flatten-server-dist.js`)
- `tools/`: One-off data/utility scripts (Python, PowerShell, CJS) — not part of the build; the documented pipeline scripts `extract_trails_xls.py` / `match_schedule.py` / `export_to_xls.py` stay at the repo root
- `deploy/`: Deployment scripts (committed; the secrets `deploy/.env` and `deploy/hiker.conf` are never committed)
- `exported_data/`: Server-side JSON data (never commit)
- **Never commit**: `*.xls*`, `exported_data/`, `node_modules/`, `dist/`, `server/dist/`, `deploy/.env`, `deploy/hiker.conf`, `server/.env`

## Commands
```
npm run dev:all        # Vite (5173) + Express (3000) concurrently
npm run build:all      # Vite build + server TypeScript build
npm run test:run       # Client tests only (Vitest + jsdom, src/**)
npm run test:server    # Server route tests only (Vitest + node env, server/test)
npm run test:all       # Client then server tests
npm run test:coverage  # Client tests with V8 coverage
npm run lint           # ESLint via flat config (src/, public/, root configs; .js/.jsx only)
```

## Architecture

### Data Flow
```
Excel → python extract_trails_xls.py → exported_data/*.json
      → python match_schedule.py     → schedule scores
      → npm run build:all            → dist/ + server/dist/
```

### State Management (Non-Obvious)
`useTrailStore.js` uses **module-level mutable state** (`_trails`, `_trailDetails`, etc.) with a subscriber pattern — not React context or Redux. `initSharedState()` runs at module evaluation time. Components subscribe via `useEffect`.

**Critical for tests**: Shared state persists across test files. Always call `resetFiltersStore()` in `beforeEach`. The test setup re-mocks `fetch` per test via `beforeEach`.

### Server Data Persistence
All writes go to `exported_data/` JSON files via `dataService.ts` — **not IndexedDB**. There is no client-side storage.

### Config (Server Is Source of Truth)
**Single build shared across deployments** (sothh, ramblers). The client does NOT read config from env vars at build time. Instead, the server exposes `/api/config` (`{ scheduleName, hikeDays, maxHikesPerDay }`) and the client fetches it at runtime. Server reads only root `.env` — `server/.env` is ignored (local-only, never committed).

**Full-week / multi-slot scheduling**: hikes can be scheduled on **any of the 7 days** with **up to `MAX_HIKES_PER_DAY` slots per day** (default `3`, slots A/B/C).
- `HIKE_DAYS` — comma-separated day-of-week numbers `0`–`6` (0=Sun). Repeat a day to give it multiple slots, e.g. `HIKE_DAYS=3,3,3` = Wednesday ×3. For all 7 days: `HIKE_DAYS=0,1,2,3,4,5,6`.
- `MAX_HIKES_PER_DAY` — integer `1`–`7` (default `3`). Caps the number of slots rendered per day-of-week and the `slot` index accepted at the API write boundary (`slot` 0..N-1).
- The data model is already multi-slot (`ScheduleEntry.slot` is an unbounded non-negative int); no migration needed. Existing groups (sothh `3,5`, ramblers `1,1`) are unaffected because their per-day count (≤2) is below the default cap.

### Shared Types Compilation
`server/package.json` build script runs 4 steps in order:
1. `compile-shared.js` — copies TS to temp dir, compiles with tsc
2. `npx tsc` — TypeScript compilation
3. `patch-shared-imports.js` — adds `.js` extensions to relative imports
4. `flatten-server-dist.js` — flattens nested output

## API Quirks
- Mutating endpoints (`PUT`, `DELETE`, `POST`) and admin reads such as `/api/data/export-zip`, `/api/validate`, and `/api/schedule/history` require the `X-API-Key` header. Do not add `apikey` query-param auth; client bootstrap accepts `#apikey=` fragments, verifies them through `/api/auth/verify`, and strips them locally.
- **`PUT /api/schedule`**: honors `If-Match` — a mismatch against the current schedule version returns `412` with the current version in the `ETag` header (client `updateSchedule` adopts it and rethrows). Omitting `If-Match` is still accepted for legacy/curl callers. The client tracks the version via `getSchedule()`, `restoreSchedule()`, and polling (`setScheduleEtag`).
- `seasonal` is a dict `{ "Jan": 3, ... }`, not an array
- `importJSON` accepts both `trailDetails` (camelCase) and `trail_details` (snake_case)
- Trail ID lookup falls back: `"360-rd"` → `"360"` (first segment)
- Schedule `findTrailById` uses 3-tier matching: exact → case-insensitive → slug word matching
- **API Base URL**: `getApiBase()` auto-detects from URL — subdomain (`sothh-dev.example.com`) or path (`example.com/sothh-dev`). All `fetch()` calls must use this or `request()` wrapper. Never hardcode `/api/` paths in production code.
- **`/api/config`**: Returns `{ scheduleName, hikeDays, maxHikesPerDay }` — client should not hardcode these values. `/api/schedule/group` returns the same three fields.

## Dev Server Gotchas
- Dev: Vite proxies `/api` and `/health` to `localhost:3000`
- Dev: Express proxies non-API routes to `localhost:5173` (Vite)
- Production: Express serves `dist/` static files and falls back to `index.html` for SPA routing
- Production port is `$PORT` env var (default 3000), not hardcoded. The server binds `$HOST` (default `127.0.0.1`); set `HOST=0.0.0.0` only when intentionally exposing the Node process directly. In that case also set `TRUST_PROXY=0` — otherwise clients can spoof `X-Forwarded-For` past the rate limiter.
- `TRUST_PROXY` is a **hop count**: behind Cloudflare → nginx (all rp5 deployments) set `TRUST_PROXY=2` in root `.env`. With `1`, `req.ip` is a shared Cloudflare egress IP, which collapses the per-IP rate limiters into one global bucket and records Cloudflare IPs in `[ADMIN_AUTH]`/`[API]` log lines.
- CORS is disabled unless `CORS_ORIGINS` is explicitly set to a comma-separated origin list.

## Testing
- Client: Vitest 4 + jsdom + testing-library (`test:run`). Server: Vitest + node env (`test:server`, config `server/vitest.config.ts`, tests in `server/test/`). `test:all` runs both.
- Server tests set `DATA_DIR`/`SCHEDULE_NAME`/`ADMIN_API_KEY` env then dynamic-import the router (env is read at module-load time); data lives in a temp dir under `tmp/`.
- Tests use `MemoryRouter` wrapping `BrowserRouter` (App uses `BrowserRouter`)
- Mock data in `src/test/setup.ts`: 3 trails (`trail-1`, `trail-2`, `trail-3`)
- `globalThis.__TEST_MOCK_DATA__` exposes mock data for test modifications
- `src/test/setup.ts` installs the fetch mock BEFORE loading the store (the store runs `initSharedState()` at module-load, so it must not be a static import)
- ESLint ignores `server/`, `scripts/`, `shared/`, `dist/`; it lints `.js/.jsx` only (ESLint config has no TS parser — `*.ts` in `src/` are type-checked by Vitest/esbuild instead; server TS via `server: typecheck`)

## Deployment
- Nginx serves subpath `/<SUBDOMAIN>/` from `/var/www/html` with `root` and SPA `try_files` fallback — not `alias`. Access via `https://main-domain/<SUBDOMAIN>/`, NOT `https://<SUBDOMAIN>.main-domain/`
- Hairpin NAT: server may not reach its own public domain; use `localhost` fallbacks

### rp5 Live Architecture (verified 2026-12-01 — trust this over older prose)
- rp5 sits behind **Cloudflare Tunnel** (token-managed connector, systemd unit `cloudflared`, tunnel name `rp5`; ingress lives in the CF dashboard, no local config.yml). Public hostnames: `sothh-app`/`ramblers-app`/`www.hiker4.us` → `https://localhost` **with TLS Server name + No TLS Verify** (cloudflared rewrites Host to the service host, so nginx vhost routing MUST rely on SNI/Server name); `hiker4.us`, `chess4.us`, `*.hiker4.us`, `*.chess4.us` → `http://localhost:80`.
- DNS zones are all Proxied Tunnel records (hiker4.us: apex/www/*/sothh-app/ramblers-app). **Never delete a DNS record other records chain to** (the apex incident, 2026-12-01). New app = tunnel hostname + Server name.
- `mysite.conf` (generated by `deploy/patch-mysite-all.sh`, v3 big-config): ONE apex 443 server (`server_name chess4.us hiker4.us www.chess4.us www.hiker4.us`) holds the `$apex_index` landing map, BOTH www→apex 301s (`$host` and `$server_name` variants), the nginx CSP, per-deployment api/health/manifest proxy blocks + `/NAME/` alias→`dist/` locations, and `*-dev` host policies (dev pages 302-pinned to chess4.us; dev api/health/manifest 404 under `*.hiker4.us`). A second `:80` server 301s BARE apex hosts to https and 404s everything else (incl. www on :80). `listen 443 ssl` (chess4.us cert) sits at the END of the big block; `listen 80` in the second.
- **mysite's effective 443 identity is `hiker4.us` + `www.hiker4.us` ONLY.** `chess4-landing.conf` loads first (alphabetical include) and also declares `chess4.us`/`www.chess4.us` → mysite's copies are IGNORED (the permanent "conflicting server name" warnings). All `chess4.us/<app>/` traffic is served by **chess4-landing.conf**, so mysite's `if ($host = chess4.us) 302 → hiker4.us` belts inside app locations are dead code. The same 443/80 conflict also means ladder subdomains (`bughouse-ladder.chess4.us` etc.) belong to their own legacy confs.
- Deployment ports on rp5 (nginx proxy_pass targets): travel 29963, ramblers-app 29965, ramblers-dev 29966, sothh-dev 29967, round-robin-ladder 29968, sothh-app 29969, dc-dojo-ladder 29970, dev-ladder 29971, bughouse-ladder 29972. API proxy blocks exist for ALL nine deployments — dev "dead API" symptoms on chess4.us paths come from chess4-landing.conf (which owns that host and has no dev proxies) and/or stopped Node processes, NOT from missing mysite blocks.
- **No `default_server` exists on rp5 443** (the "This vhost is default_server" comment inside `patch-mysite-all.sh` is stale). Implicit defaults = alphabetically-first block per port (the legacy chess-era confs). Unexplained quirk preserved here for the record: SNI `www.hiker4.us` + Host `localhost` to rp5:443 answered with a Node/helmet 645KB chess response instead of mysite static — never root-caused, sidestepped by the CF edge redirect.
- **www canonicalization lives in Cloudflare Rules → Redirect Rules** (static `https://hiker4.us/`, 301) — not nginx (nginx www rules are belt-only and blind to cloudflared's Host rewrite when the entry lacks a Server name).
- CORS_ORIGINS inventory (from live `.env`s): both apexes — `ramblers-app`, `sothh-app`, all three chess ladders; **chess4-only** — `ramblers-dev`, `sothh-dev`, `travel`, `exercise-app`. Prod instances therefore already answer ACAO for both apexes; the missing-ACAO symptoms on `chess4.us/<hiker-app>/api` paths are because `chess4-landing.conf` owns that host and simply has no proxy for those paths (404 without CORS headers), not a CORS misconfig.
- `exercise-app` (was PORT=29964, chess4-only) — **DELETED by user 2026-12-01** (dir removed, no service; edge 404s confirmed). If a stale `exercise` reference turns up in `chess4-landing.conf`, it's harmless (alias to missing dir = 404).
- `ramblers-dev`/`sothh-dev` on rp5: fully configured (PORT 29966/29967, SERVER_NAMES="chess4.us", nginx proxy blocks) but 302-pinned relics whose APIs are unreachable through the public edge (chess4-landing owns chess4.us paths; mysite 404-guards dev api under `*.hiker4.us`) — **known state, deliberately left alone** (user decision 2026-12-01); don't treat their 404s as bugs.
- `deploy/migrate-hiker4.sh` — **DELETED 2026-12-01** (one-shot hiker4 vhost migration is complete; nothing left for it to do; recover from git history only if ever needed). An old rp5 checkout may still carry the file until its next `git pull` — do not run it from there.
- `deploy/manage_versions.sh` — **DELETED 2026-12-01** (era of the removed `./instances` symlink scheme; sed-edited the generated mysite.conf and rm -rf'd directories by cwd name — footgun with no live workflow). Rollback = git checkout + `deploy/update.sh`.
- DNS-panel/local-resolver views lag record changes up to ~1h (negative caching). Verify truth via `nslookup hiker4.us aurora.ns.cloudflare.com`, `8.8.8.8`, or edge-pinned `curl --resolve hiker4.us:443:172.67.200.31 https://hiker4.us/`.

## File Conventions
- F12 console logs are saved to `C:\Users\wxqme\Downloads\` with the pattern `<host>-<timestamp>.log` (e.g. `chess4.us-1788367055155.log`). When the user says "the log" or "the console log" without a specific filename, glob `C:\Users\wxqme\Downloads\*.log` and use the most recent one.
