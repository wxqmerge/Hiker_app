# Deployment Guide — Hike Database Web App

This app is **not static**: an Express server (`server/`) reads/writes JSON files in
`exported_data/` and serves the built SPA from `dist/`. The server is the source of truth —
the client has no local persistence.

---

## Production Deploy (rp5, Ubuntu + nginx)

The rp5 topology is documented in AGENTS.md (Cloudflare Tunnel → nginx → per-instance
Node services). Each app is a systemd unit reading a root `.env`:

- `PORT` — rp5 deployment port (see AGENTS.md for the inventory)
- `HOST` — default `127.0.0.1` (never expose Node directly)
- `NODE_ENV=production` — enables static `dist/` serving + fail-fast key guard
- `ADMIN_API_KEY` — protected file, see below
- `SCHEDULE_NAME`, `HIKE_DAYS`, `MAX_HIKES_PER_DAY` — schedule layout
- `TRUST_PROXY=2` — Cloudflare + nginx hops (see below)
- `CORS_ORIGINS` — leave unset unless an origin is required

`server/.env` is ignored (local-only). Outward access is via the shared nginx vhost
(`mysite.conf`), which serves `<SUBDOMAIN>/` static files and proxies `/api/*`, `/health`,
`/manifest.webmanifest` back to the Node service — never proxied directly to a bare
`subdomain.conf.template`; there is no such template anymore.

`TRUST_PROXY` is a **hop count**: `2` behind Cloudflare + nginx. With `1`, `req.ip`
collapses to Cloudflare's shared egress IP and the per-IP rate limiters/logs break.
`TRUST_PROXY=0` only when Node is exposed directly with no nginx in front.

### Key deployment scripts (all in `deploy/`)

| Script | Purpose |
|--------|---------|
| `update.sh [service]` | Pull, build, restart systemd unit |
| `update-all.sh` / `migrate-hiker4.sh` (deleted) | Per-deployment update helpers |
| `verify.sh [service]` | Post-deploy health/URL/CORS checks |
| `patch-mysite-all.sh` | Regenerate `mysite.conf` (shared apex vhost) |
| `secure-env.sh` | Move `ADMIN_API_KEY` to `/etc/hiker/<instance>.env` (mode 0640) |
| `rotate-key-all.sh` / `rotate-key.sh` | Rotate keys, write mode-0600 reports |
| `hiker.conf.example` | Per-instance nginx vhost template (inert :8081 stub + 443 ssl) |

Deployment is an owner-run operation: the agent prepares, the owner pastes commands.

## Quick Local Test

```bash
npm run dev:all        # Vite (5173) + Express (3000)
npm run build:all      # client dist/ + server build
npm run test:all       # client + server suites
npm run lint
```

---

## Updating Data After Deploy

The Excel pipeline lives in the repo root:

```bash
python extract_trails_xls.py <path-to-xls> <exported_data-dir>
python match_schedule.py     # reads SOTHH schedule data, writes trails.json/schedule.json
```

Source Excel files (`Hike Data Base.xls`, `SOTHH schedule.xls`, `hiker_export.xlsx`) are
gitignored and live in `data/`. After extracting, push the resulting JSON to the
server — either by copying to `exported_data/` on the server, or through the admin API
(`POST /api/data/import-zip`). There is no client-side cache of trail data; edits live
in `exported_data/` on the server.

To export trail data to Excel: use Trail Manager / trail detail export in the app, or
`python export_to_xls.py` to convert `export_for_excel.json` back to Excel format.

---

## Troubleshooting

### Data not loading
- Check `[API]` request logs and `systemctl status hiker-*`.
- Verify the JSON files in `exported_data/` on the server (`trails.json`,
  `trail_details.json`, `lookup.json`, `schedule_<name>.json`, `gpx_index.json`).

### Filters not working
- Clear browser cache / service worker (the SW uses network-first for API reads).

### Schedule Builder issues
- Schedule state is server-side; `GET /api/schedule` should return the expected JSON.
- A 412 on save means another editor changed the schedule first — the app reloads the
  latest version automatically.

---

## Build Pipeline

```
Excel files (data/) → extract_trails_xls.py → exported_data/*.json
                    → match_schedule.py     → trails.json + schedule.json
                    → npm run build:all     → dist/ (client) + server/dist/ (Express)
                    → deploy/update.sh      → systemd restart → nginx serves /<SUBDOMAIN>/
```
