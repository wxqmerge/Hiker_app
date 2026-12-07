# SOTHH Hike Scheduler — Usage Guide

## Getting Started

**With server (recommended):** `npm run dev:all` starts Vite (5173) + Express API (3000).
The app fetches all data from the API server — there is no static-JSON fallback.

**With production build:** the server serves the built `dist/` static files; the client
calls the API via the same origin.

## Landing: Calendar

The default view (`/`) is the **Calendar** — scheduled hikes for the selected month.
Calendar and Schedule Builder share the same schedule data (server-authoritative).

## Browse Trails (`/browse`)

Filterable trail list. Use the filters at the top:

- **Search** — matches trail name, hike name, full name, notes, parking, difficulty,
  seasonal months
- **Distance** — range slider
- **Elevation** — range slider
- **Difficulty** — toggle one or more levels (Easy, Easy to Mod, Moderate, Mod to Diff,
  Difficult)
- **Months** — toggle month abbreviations (Jan–Dec) to filter by seasonal availability
- **Sort** — A-Z, Pop (popularity), Elev ↑/↓, Dist ↑/↓
- **Wilderness** — toggle to show only wilderness trails

Click any trail card to see full details (description, pros, cons, leaders, alternate
names).

## Next Hike Banner

The green **Next Hike Banner** appears on every page when an upcoming hike is scheduled.

- Trail name, date tile (e.g. "Wed 24 Sep"), weather (temp/rain), tide (coastal hikes),
  difficulty badge, early-start indicator, trail stats, action buttons.
- **ETC** (estimated completion time) = base 8:30am (or earlier for an early start) +
  hike duration (from GPX) + 2A- travel time (from range). Shown in the banner and on
  calendar cards.

Each trail card shows: name, difficulty badge, distance (+extended), elevation range,
parking, ride cost, duration, ETC, available months, best season.

## Trail Detail (`/trail/:id`)

Rich trail page with navigation (Browse, trail X of N, Prev/Next), stat tiles, sections
(description, notes, months, season, pros, others, leaders, alternate names), and an
edit modal (pencil). Editable fields: name, difficulty, parking, range, distance,
distance max, elevation min/max, duration (auto-extracted from GPX), best season,
available months, description, notes, pros, others, leaders, alternate names.

Changes save to the API server immediately; an "EDITED" badge appears while in edit
mode.

**Copy Report** (detail page or card) copies a formatted report:

```
Trail Name♦  [Difficulty]    distance / elevation    parking    ride-$X
[full description text]
```

Ride cost is derived from the range value: <30 = ride-$3, <60 = ride-$5, <90 = ride-$7,
≥90 = ride-$10.

## Schedule Builder (`/schedule`)

Plan hikes for a month. Layout:

- **Left panel** — unassigned hikes, filterable with the same filters as browse
- **Right panel** — the configured hike days for the month (any of the 7 weekdays, up to
  `MAX_HIKES_PER_DAY` slots per day, from `HIKE_DAYS`/`MAX_HIKES_PER_DAY` — not hardcoded
  Wed/Fri)

Workflow:

1. Pick a month (dropdown at top, shows hike count per month)
2. (optional) filter hikes
3. Drag a hike onto a date — reschedules it there; drag back to the left panel to
   unassign

Each month has its own schedule, stored server-side; switching months swaps the grid
and the cards. Editing is guarded by ETag/`If-Match` — if someone else saves first, the
app reloads the latest version automatically.

The gear menu has four tabs — **About** (version, legend, links to the HTML User/Admin
guides, PWA install), **Schedule**
(fetch weather, Export Monthly HTML, Export Quarterly Schedule, Import Quarterly
Schedule TSV, Schedule History, Verify Pushed to Server, Debug Mode, Reload Server
Data, Clear Schedule), **User** (units, New Trail, JSON/ZIP/GPX/schedule/monthly-pop
exports, Validate DB), and **Admin** (API key entry, JSON/ZIP/schedule/pop-TSV imports,
Cleanup Orphaned Details, Validate Data, Re-sync GPX Coords, Check GPX Integrity).
Key-gated actions stay disabled until a verified key is stored.

Two self-contained HTML guides ship in `public/` and are linked from the gear menu:
**User Guide** (`about.html` — every page, the Next Hike Banner, and what the numbers
mean, written for hikers) and **Admin Guide** (`admin.html` — API keys, the data model,
schedule operations, imports/exports, integrity, the API, configuration, and deployment).

## Calendar (`/`)

View-only schedule grid for the selected month. Cards show ETC, duration, early-start
badge, day-number badge. Same data as the Schedule Builder (server-authoritative).

## Data Persistence

All data lives in `exported_data/` on the server, never committed:

| File | Content |
|------|---------|
| `trails.json` | All trails (with edits) |
| `trail_details.json` | Extended trail info keyed by trail ID (description, leaders, pros, others, popularity) |
| `lookup.json` | Reference data (difficulties, parking levels) |
| `schedule_<name>.json` | Per-month schedule data |
| `gpx_index.json` | trail ID → GPX filename (GPX files live in `GPX/`) |

Changes made through the app (edits, deletes, schedule assignments) are written via the
API. To push JSON directly, use the admin API (`POST /api/data/import-zip`).

## API Endpoints

See [README.md](./README.md#api-endpoints) for the full route list. Key notes:

- Mutating endpoints and admin reads require an `X-API-Key` header (stored client-side
  from `#apikey=` URL fragments, verified via `/api/auth/verify` before storing).
- `GET /api/config` (and `/api/schedule/group`) return `{ scheduleName, hikeDays,
  maxHikesPerDay, minSpeedMph, maxSpeedMph, isBikeTrip }` — the client reads this instead
  of hardcoding dates/slots.
- All fetch calls must go through the API client; never hardcode `/api/` paths.

## Server Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Server port |
| `HOST` | `127.0.0.1` | Bind address; only set when intentionally exposing Node |
| `NODE_ENV` | `development` | `production` serves static `dist/` |
| `ADMIN_API_KEY` | (none) | Admin API key for mutating/admin-read operations |
| `SCHEDULE_NAME` | — | Human name for the schedule |
| `HIKE_DAYS` | `3,5` | Comma-separated day-of-week `0`–`6` (repeat to give a day multiple slots, e.g. `3,3,3` = Wed ×3) |
| `MAX_HIKES_PER_DAY` | `3` | Slots per day, `1`–`7` |
| `TRUST_PROXY` | — | Hop count; `2` behind Cloudflare + nginx |
| `CORS_ORIGINS` | unset | Comma-separated origins; unset disables CORS |

For production, run `sudo bash ./deploy/secure-env.sh <admin-user>` to move
`ADMIN_API_KEY` into `/etc/hiker/<instance>.env` (mode 0640). Systemd loads it via
`EnvironmentFile`. Rotate keys with `./deploy/rotate-key-all.sh`.

## Data Pipeline

1. Excel source (`Hike Data Base.xls` — gitignored)
2. `python extract_trails_xls.py` → `exported_data/*.json`
3. `python match_schedule.py` → schedule scores
4. `npm run build:all` → `dist/` + `server/dist/`

## Technical Notes

- BrowserRouter with `BASE_URL` support
- Drag and drop uses native HTML5 API (no external library)
- Schedule dates/slots come from `/api/config`, not from a hardcoded year or weekday set
- Trail ID lookup falls back to the first `-` segment (`360-rd` → `360`)
- Schedule `findTrailById` matches exact → case-insensitive → slug word-match
- Alternate names let schedule hikes match trails by different names
- `schedule` entries are `{ day, slot, trail_id, early_start, leader }`; `early_start`
  accepts `true` (-30m), `false`/`null` (on time), or a numeric offset
- Server includes rate limiting, CORS, helmet security headers; SW uses network-first
  for API reads with cache fallback
