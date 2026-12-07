# Hiker Trail App — Architecture

## System Overview

```
Excel → python extract_trails_xls.py → exported_data/*.json
      → python match_schedule.py     → schedule scores
      → Express API (server/)        → /api/*, /health, static dist/
      → React SPA (src/)             → BrowserRouter, module-level shared state
```

- **Frontend**: React SPA with client-side routing (`BrowserRouter`).
- **Backend**: Express API serving trail data, schedule data, lookup data, and GPX files
  from `exported_data/` and `GPX/`. In production it also serves `dist/` static files and
  falls back to `index.html` for client-side routing.
- **Data flow**: `exported_data/` JSON files are the source of truth, written server-side
  by the API. There is no client-side persistence — no IndexedDB, no localStorage data
  store, no static-JSON fallback.

## Client State Management

The client uses a **module-level shared-state pattern**, not React Context for the core
data (contexts exist for smaller concerns).

### `useTrailStore.js` — trail/detail/schedule/lookup state

Module-level mutable singleton (`_trails`, `_trailDetails`, `_lookup`, `_schedule`,
`_loading`, `_subscribers`). `initSharedState()` runs at module evaluation time and loads
all data in parallel with `Promise.allSettled` (with a background retry). Components
subscribe via `useEffect`; mutations call `setState()` / `notifySubscribers()`.

`useTrails()` is a thin wrapper returning `{ trails, trailDetails, lookup, schedule,
loading }` — components never read `useTrailStore` directly.

### Filter state — `useFilters.js`

Same shared-state pattern (`filterTrails` + `sortTrails` derived via `useMemo`). The
filter store is shared so browse and schedule pages filter consistently.

### Schedule state — `useScheduleData` + `useScheduleStore` + `useSchedulePolling`

The schedule is server-authoritative:

- `useScheduleStore(schedule)` derives the store shape (`serverScheduleToStore`) from
  the server payload.
- `useSchedulePolling(store)` polls `GET /api/schedule` every ~5s (skipping when the tab
  is hidden or a save is in flight, and honouring `If-None-Match`/`304`).
- Writes use `PUT /api/schedule` with an `If-Match` ETag; a `412` returns the current
  version, which the client adopts and rethrows.
- `useHikeDays()` / `useMaxHikesPerDay()` expose the configured 7-day multi-slot layout
  (`HIKE_DAYS`, `MAX_HIKES_PER_DAY`) — the client never hardcodes Wed/Fri.

Local `useState` is reserved for ephemeral UI (drag-and-drop data, modals, edit buffers).

### Config — `utils/config.js`

`setGroupConfig(config)` is populated from `GET /api/config` (`{ appName, scheduleName,
hikeDays, maxHikesPerDay, minSpeedMph, maxSpeedMph, isBikeTrip }`) — the server is the
source of truth for schedule layout. Small client-only additions (e.g. unit system) are
kept in `localStorage`.

## Component Hierarchy

```
App (BrowserRouter, basename=import.meta.env.BASE_URL)
├── Layout (nav, NextHikeBanner, UnofficialBanner)
├── /            → Calendar
├── /browse      → Home (browse trails: FilterPanel + TrailList/TrailCard)
├── /trail/:id   → TrailDetail (rich detail + edit modal)
├── /trails      → redirect → /browse
├── /schedule    → ScheduleBuilder (drag-and-drop; shared filters; scheduled/available)
└── /descriptions → Descriptions
```

## Server Architecture

### Express app (`server/src/index.ts`)

```
Request
  → request-timing logger
  → rate limiter (/api only)
  → CORS (disabled unless CORS_ORIGINS is set)
  → Helmet (CSP, security headers)
  → JSON/urlencoded body parsers (1mb)
  → routes
  → /health (uptime + write health)
  → /api/config, /manifest.webmanifest (app-name aware)
  → static dist/ + index.html fallback (production only)
```

`TRUST_PROXY` is a **hop count** (`2` behind Cloudflare + nginx) so `req.ip` is the real
client IP — with `1` the rate limiters and logs collapse onto Cloudflare's shared egress
IP. `HOST` defaults to `127.0.0.1`; only set it when intentionally exposing Node.

### Auth (`middleware/auth.middleware.ts`)

`requireAdminKey`: reads `X-API-Key`, SHA-256 hashes both keys, `crypto.timingSafeEqual`,
delays failure responses (~1s) and attaches delay/rate-limit. Failures are rate-limited.
`GET /api/auth/verify` → `204` when the key is valid (the UI verifies before storing).

### Data service (`services/dataService.ts`)

- `loadData()` reads `trails.json`, `trail_details.json`, `lookup.json`,
  `gpx_index.json`, and the schedule file (`SCHEDULE_NAME` → `schedule_<name>.json`).
- Trails are enriched with `gpxFile` (from `gpx_index.json`) and duration (extracted from
  GPX `<time>` on first load, cached by file fingerprint).
- Writes go through `writeWithHealth(filePath, data)` — an atomic write that tracks
  `lastWriteTime`, `lastWriteSuccess`, `consecutiveFailures` for the `/health` endpoint.
- `normalizeEntry()` coerces schedule entries to `{ day, slot, trail_id, early_start,
  leader }` at the write boundary. Only the `early_start` coercion is shared with the
  client (`normalizeStartOffset` in `shared/schedule.ts`); the full entry shapes differ —
  client store entries carry no day/slot.

### Routes

- `/api/trails` — list/get/PUT/DELETE trail + details, GPX GET/POST, resync coords
- `/api/schedule` — GET/PUT, report/download, history/restore, reload, ensure-writable,
  upload
- `/api/lookup` — reference data
- `/api/data` — export-zip (admin) / import-zip (admin)
- `/api/tide-proxy` — NOAA proxy (bdate AND edate required)

### Shared types

`shared/types/index.ts` (with `shared/schedule.ts`) is the source of truth for the data
model (`Trail`, `TrailDetail`, `ScheduleEntry`, `ScheduleData`, `LookupData`,
`SeasonalData`, …) and the shared schedule helpers. `scripts/compile-shared.js` compiles
them to `shared/*.js` — **gitignored build artifacts** (regenerated by the server build;
never hand-edit or commit them). Server runtime-value imports use relative `.js` paths
(the flattened `server/dist` cannot resolve bare specifiers); type-only imports may use
the `@shared` tsconfig alias because `tsc` elides them.

## Data Model Notes

- `trails.json` — array of trails; `seasonal` is a **dict** of month → score (0–9), not
  an array. No embedded GPX (`gpxData` removed); `hasGpx` flag + `gpx_index.json` instead.
- `trail_details.json` — dict keyed by trail ID (`fullDescription`, `pros`, `others`,
  `leaders`, `popularity`, …).
- Schedule files — `{ "YYYY-MM": [ entries ] }` with `{ day, slot, trail_id, early_start,
  leader }` entries; hikes can occupy **any of the 7 days**, up to `MAX_HIKES_PER_DAY`
  slots per day (`HIKE_DAYS` controls which days exist, by repeating a day).
- Trail ID lookup falls back to the first `-` segment (`360-rd` → `360`).

## Deployment

See [DEPLOY.md](./DEPLOY.md). In short: the repo builds `dist/` (client) + `server/dist/`
(Express), systemd runs the server, nginx serves the static subpath and proxies `/api`
back. All rp5 wiring lives in `deploy/` and is owned by the security workspace — this doc
is not the authoritative runbook.

## Testing

- **Client**: Vitest 4 + jsdom + testing-library; `src/test/setup.ts` installs a `fetch`
  mock before the store module-load (the store runs at import time, so a static import
  would hit real fetch) and exposes mock data via `globalThis.__TEST_MOCK_DATA__`. No
  IndexedDB mock — the app no longer uses it.
- **Server**: Vitest + Node env; tests set `DATA_DIR`/env, then dynamic-import the router
  against a temp directory.
