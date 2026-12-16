# Hike Database Web App

A React web application for browsing Olympic Peninsula hiking trails, planning a monthly
schedule (drag-and-drop), and managing trail data — backed by an Express API that owns the
JSON data files.

## Tech Stack

- **Frontend**: React 19, Vite 8, React Router (BrowserRouter), Tailwind CSS 4
- **Backend**: Express/TypeScript, Helmet, CORS, express-rate-limit, multer
- **Data**: JSON files in `exported_data/` (never committed), shared TypeScript types
- **Testing**: Vitest 5, jsdom, testing-library (client: 891 tests / 64 files) + Node-env
  server suite (44 tests / 5 files)
- **Shared types**: `shared/types/` compiled to `shared/types/index.js` via
  `scripts/compile-shared.js`

## Quick Start

```bash
npm install
npm run dev:all        # Vite (5173) + Express API (3000)
npm run build:all      # Vite build + server TypeScript build
npm run test:all       # client suite then server suite
npm run lint
```

See [USAGE.md](./USAGE.md) for end-user documentation and [ARCHITECTURE.md](./ARCHITECTURE.md)
for the full architecture.

## Architecture

```
Excel → python extract_trails_xls.py → exported_data/*.json
      → python match_schedule.py     → schedule scores
      → Express API (server/)        → serves /api + static dist/
      → React SPA (src/)             → client-side routing, module-level shared state
```

- **Server is the source of truth.** All writes (trail edits, schedule assignments,
  deletions) go through the Express API to `exported_data/`; the client has no local
  persistence.
- **Downloads/uploads**: the client fetches data from the API; GPX files are served from
  `GPX/` on demand via `gpx_index.json` (full GPX is not embedded in trails.json).
- **In production**, Express serves `dist/` static files and falls back to `index.html`
  for client-side routing; nginx proxies the subpath to it.

## Routes

| Route | Page |
|-------|------|
| `/` | Calendar (default landing) |
| `/browse` | Browse Trails |
| `/trail/:id` | Trail Detail |
| `/trails` | Redirects to `/browse` |
| `/schedule` | Schedule Builder |
| `/descriptions` | Descriptions |

## API Endpoints

### Trails (`/api/trails`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/trails` | — | All trails |
| GET | `/api/trails/:id` | — | Single trail |
| GET | `/api/trails/details` | — | All trail details |
| GET | `/api/trails/details/:id` | — | Single trail detail |
| PUT | `/api/trails/:id` | Admin Key | Update trail |
| PUT | `/api/trails/details/:id` | Admin Key | Update trail detail |
| DELETE | `/api/trails/:id` | Admin Key | Delete trail |
| GET | `/api/trails/gpx/:id` | — | GPX file for a trail |
| POST | `/api/trails/gpx/:id` | Admin Key | Upload/replace GPX file |
| POST | `/api/trails/resync-gpx-coords` | Admin Key | Resync trail coordinates |

### Schedule (`/api/schedule`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/schedule` | — | All schedule data |
| GET | `/api/schedule/group` | — | `{ name, hikeDays, maxHikesPerDay, minSpeedMph, maxSpeedMph, isBikeTrip }` |
| PUT | `/api/schedule` | Admin Key | Update schedule (If-Match ETag) |
| GET | `/api/schedule/history` | Admin Key | Schedule history |
| POST | `/api/schedule/history/restore` | Admin Key | Restore a history entry |
| POST | `/api/schedule/reload` | Admin Key | Reload schedule from disk |
| POST | `/api/schedule/ensure-writable` | Admin Key | Health-check writability |

### Data / Lookup / Health

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/data/export-zip` | Admin Key | Full data ZIP |
| POST | `/api/data/import-zip` | Admin Key | Import data from ZIP |
| GET | `/api/validate` | Admin Key | Per-file validation report for the stored data |
| POST | `/api/cleanup/orphaned-details` | Admin Key | Remove detail entries with no matching trail |
| GET | `/api/lookup` | — | Reference data (difficulties, parking) |
| GET | `/api/config` | — | `{ appName, scheduleName, hikeDays, maxHikesPerDay, minSpeedMph, maxSpeedMph, isBikeTrip }` |
| GET | `/api/auth/verify` | Admin Key | `204` when the submitted key is valid |
| GET | `/api/tide-proxy` | — | NOAA tide proxy |
| GET | `/health` | — | Server + write health status |

**Auth**: mutating endpoints and admin reads require the `X-API-Key` header. The client
stores keys from `#apikey=` URL fragments (validated via `/api/auth/verify`), never from
query parameters. Keys are compared via SHA-256 digests + `crypto.timingSafeEqual`, with
delayed failure responses and rate limiting.

## Server Configuration (root `.env`)

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Server port |
| `HOST` | `127.0.0.1` | Bind address; only set when intentionally exposing Node |
| `NODE_ENV` | `development` | `production` serves static `dist/` |
| `ADMIN_API_KEY` | — | Admin key for mutating/admin-read operations |
| `SCHEDULE_NAME` | — | Human name for the schedule |
| `HIKE_DAYS` | `3,5` | Comma-separated day-of-week numbers `0`–`6` (repeat to give a day multiple slots, e.g. `3,3,3` = Wed ×3) |
| `MAX_HIKES_PER_DAY` | `3` | Slots per day, `1`–`7` |
| `MIN_SPEED_MPH` | `1.1` | Slowest group pace (ETC bounds) |
| `MAX_SPEED_MPH` | `2.2` | Fastest group pace (ETC bounds) |
| `IS_BIKE_TRIP` | `false` | Marks the group as a bike trip |
| `TRUST_PROXY` | — | Hop count (`2` behind Cloudflare + nginx) |
| `CORS_ORIGINS` | unset | Comma-separated origins; unset disables CORS |
| `MAX_IMPORT_UNCOMPRESSED_MB` | `1024` | Cap on uncompressed import-ZIP size (MB) |
| `ADMIN_AUTH_FAILURE_DELAY_MS` | `1000` | Delay before auth-failure responses (max `30000`) |
| `DOMAIN` | — | Read only by deploy scripts (`verify.sh`/`update.sh`, from the instance `server/.env`); server code never reads it |
| `VITE_API_BASE` | empty | Client build-time API-base override (`url.js`). Leave empty: one build is shared across deployments and `getApiBase()` auto-detects from the URL |

`server/.env` is ignored (local-only). Production keys live in `/etc/hiker/<instance>.env`
loaded via systemd `EnvironmentFile`; rotate with `./deploy/rotate-key-all.sh`.

## Testing

```bash
npm run test:run       # client suite (jsdom, ~885 tests)
npm run test:server    # server route suite (Node env, ~44 tests)
npm run test:all       # both
npm run test:coverage
```

Client setup in `src/test/setup.ts` installs a `fetch` mock before the store loads (the
store runs `initSharedState()` at module-load time) and exposes mock data via
`globalThis.__TEST_MOCK_DATA__`. Server tests set `DATA_DIR`/env, then dynamic-import the
router against a temp directory.

## Project Structure

```
src/
  App.jsx               — router + layout shell
  pages/                — Calendar, Home (browse), TrailDetail, ScheduleBuilder, Descriptions
  components/           — cards, panels, shared primitives (ui/)
  contexts/             — Month/Day/Page/ScheduleSettings/TrailActions
  hooks/                — useTrailStore, useFilters, useSchedule*, useNextHike, ...
  utils/                — dateUtils, filterTrails, report, etc, config, units
  test/                 — Vitest suite
public/                 — static assets: icons, manifest, sw.js, HTML guides (about/admin)
shared/types/           — shared TS interfaces (source of truth for the data model)
server/src/
  index.ts              — Express app entry (middleware, /api/config, /health, static)
  middleware/           — auth, validation, error
  routes/               — trails, schedule, lookup, data, tide
  services/             — dataService (JSON read/write + health)
  utils/                — monthUtils, slotCap, etag, gpx*, version, ...
scripts/                — compile-shared, flatten/patch build helpers, generate-icons
deploy/                 — rp5 deploy scripts (update.sh, verify.sh, patch-mysite-all.sh)
GPX/                    — GPX files (gitignored), gpx_index.json maps trail → file
data/                   — local scratch/derived data (gitignored or tracked as-is)
exported_data/          — server-side JSON data (never committed)
```

## License

MIT
