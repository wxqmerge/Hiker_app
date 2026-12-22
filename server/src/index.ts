import './utils/env.js';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getCurrentDir } from './utils/path.js';

const __dirname = getCurrentDir(import.meta.url);

import express, { Application, Request, Response } from 'express';
import compression from 'compression';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import http from 'http';

import { router as trailsRouter } from './routes/trails.routes.js';
import { router as scheduleRouter } from './routes/schedule.routes.js';
import { router as lookupRouter } from './routes/lookup.routes.js';
import { router as dataRouter } from './routes/data.routes.js';
import { router as tideRouter } from './routes/tide.routes.js';
import { getWriteHealth, serverVersion, waitForDataReady, getScheduleFile, getGpxUploadFileName, cleanupOrphanedTrailDetails } from './services/dataService.js';
import { buildVersion } from './utils/version.js';
import { logSafe } from './utils/logSafe.js';
import { DATA_DIR, HISTORY_DIR, GPX_DIR, GPX_UPLOAD_DIR } from './utils/paths.js';
import { getPublicConfig } from './utils/publicConfig.js';
import { requireAdminKey } from './middleware/auth.middleware.js';
import { withErrorTag } from './middleware/error.middleware.js';

const isDev = process.env.NODE_ENV !== 'production';

// Number of proxy hops to trust for X-Forwarded-For. Production topology is
// Cloudflare -> nginx -> Node, so rp5 sets TRUST_PROXY=2: with 1, Express
// picks nginx's peer (a Cloudflare SHARED egress IP) as req.ip, collapsing
// the per-IP rate limiters into one global bucket and recording Cloudflare
// IPs in [ADMIN_AUTH] lines. TRUST_PROXY=0 disables trust entirely (Node
// bound directly); anything unparsable falls back to 1 (lone nginx hop).
function parseTrustProxy(): number | false {
  const raw = (process.env.TRUST_PROXY || '').trim().toLowerCase();
  if (raw === '' || raw === 'true') {
    if (process.env.NODE_ENV === 'production') {
      console.warn('[CONFIG] ⚠️  TRUST_PROXY is unset (or "true") in production: Express trusts ONE proxy hop, so behind Cloudflare -> nginx every visitor collapses into the shared Cloudflare egress IP - per-IP rate limiting becomes one global bucket and [ADMIN_AUTH] log lines record Cloudflare IPs. Set TRUST_PROXY=2 in the root .env.');
    }
    return 1;
  }
  if (raw === '0' || raw === 'false') return false;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}
const TRUST_PROXY = parseTrustProxy();

// Header-derived names reach JSON bodies and logs; keep them path-segment safe.
function sanitizeAppName(value: unknown): string {
  const s = String(value ?? '').trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 40);
  return s || 'hiker';
}

const { hash: buildHash, ts: buildTs, full: buildFull } = buildVersion();

const app: Application = express();
const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST?.trim() || '127.0.0.1';

app.set('trust proxy', TRUST_PROXY);

app.use((_req, res, next) => {
  res.set('X-Build-Version', buildHash);
  res.set('X-Build-Timestamp', buildTs);
  next();
});

app.use((req, res, next) => {
  const startTime = Date.now();
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const originalEnd = res.end;
  res.end = function(chunk?: any, encoding?: any, callback?: any) {
    const duration = Date.now() - startTime;
    const status = res.statusCode;
    console.log(`[API] ${clientIp} ${req.method.padEnd(4)} ${logSafe(req.path).padEnd(35)} ${status.toString().padStart(3)} ${duration}ms`);
    return originalEnd.call(res, chunk, encoding, callback);
  };
  next();
});

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 2000,
  message: { success: false, error: { message: 'Too many requests' } },
  standardHeaders: true,
  legacyHeaders: false,
});

const adminKeyVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  message: { success: false, error: { message: 'Too many failed API key attempts. Try again later.' } },
  standardHeaders: true,
  legacyHeaders: false,
});

const rawCors = process.env.CORS_ORIGINS?.trim() || '';
if (rawCors) {
  const corsOrigins = rawCors === '*' ? true : rawCors.split(',').map(o => o.trim()).filter(Boolean);
  app.use(cors({
    origin: corsOrigins,
    credentials: false,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    // If-Match is the schedule-concurrency header every client save sends
    // (after the first). Missing from this list = the browser preflight
    // silently blocks ALL saves from cross-origin pages (e.g. the apex
    // hiker4.us path calling the subdomain API) - only the very first save,
    // sent before any ETag was adopted, ever gets through.
    // If-None-Match joins it for the same reason: once ANY header (e.g.
    // X-API-Key) forces a preflight, the browser requires EVERY header of
    // the real request - even conditionals - to appear in this list, so the
    // schedule poller's conditional GETs failed cross-origin (2026-11-28).
    // X-Confirm-Empty is the third member of that family: the explicit
    // "Clear Schedule" PUT sends it, and a missing entry preflight-blocks
    // that write from cross-origin pages.
    allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'If-Match', 'If-None-Match', 'X-Confirm-Empty'],
    // ETag is not a CORS-safelisted response header: without exposing it,
    // cross-origin clients cannot read the schedule version from GET or 412
    // responses, and the If-Match / 412-heal flow breaks.
    exposedHeaders: ['ETag'],
    maxAge: 3600,
  }));
}

app.use('/api', apiLimiter);
app.use(compression());
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      // The page fetches NWS/Open-Meteo forecasts directly (io.js); tides go
      // through /api/tide-proxy so they stay same-origin.
      connectSrc: ["'self'", 'https://api.weather.gov', 'https://api.open-meteo.com'],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
    },
  },
}));

app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

app.get('/health', (_req: Request, res: Response) => {
  const wh = getWriteHealth();
  // Public endpoint: expose liveness + last-write outcome only. Raw error
  // strings (which can embed filesystem paths) and failure counters stay
  // server-side - they were leaking operational internals unauthenticated.
  res.json({
    status: 'ok',
    version: serverVersion(),
    build: { hash: buildHash, ts: buildTs, full: buildFull },
    timestamp: new Date().toISOString(),
    writeHealth: {
      lastWriteTime: wh.lastWriteTime,
      lastWriteSuccess: wh.lastWriteSuccess,
    },
  });
});

app.get('/api/config', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  const appName = sanitizeAppName(req.headers['x-app-name'] ?? 'hiker');
  res.json({
    appName,
    ...getPublicConfig(),
  });
});

app.get('/api/auth/verify', adminKeyVerifyLimiter, requireAdminKey, (_req: Request, res: Response) => {
  res.status(204).end();
});

app.get(/manifest\.webmanifest$/, (req, res) => {
  // Derive app name from URL path (e.g. /sothh-dev/manifest.webmanifest → "sothh-dev")
  // Fall back to X-App-Name header, then "hiker"
  const pathMatch = req.path.match(/^\/([^/]+)\/manifest\.webmanifest$/);
  const appName = pathMatch
    ? sanitizeAppName(pathMatch[1])
    : sanitizeAppName(req.headers['x-app-name'] ?? 'hiker');
  const basePath = `/${appName}`;
  const manifest = {
    name: appName,
    short_name: appName,
    description: 'Trail schedule, hike planning, weather and tide predictions',
    id: basePath,
    start_url: `${basePath}/`,
    scope: basePath,
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: '#ffffff',
    theme_color: '#1b4332',
    icons: [
      { src: `${basePath}/icons/icon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${basePath}/icons/icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `${basePath}/icons/icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
  res.set('Content-Type', 'application/manifest+json');
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  res.json(manifest);
});

app.use('/api/trails', trailsRouter);
app.use('/api/schedule', scheduleRouter);
app.use('/api/lookup', lookupRouter);
app.use('/api/data', dataRouter);
app.use('/api', tideRouter);

app.post('/api/cleanup/orphaned-details', requireAdminKey, withErrorTag('CLEANUP')(async (_req, res) => {
  // Delegate to dataService so the in-memory trailDetails map is pruned in the
  // same step: rewriting only the JSON file left memory holding the orphans,
  // and the next PUT /api/trails/details/:id re-persisted them (deterministic
  // resurrection on every detail save).
  const { removed, orphaned } = await cleanupOrphanedTrailDetails();
  res.json({ removed, orphaned });
}));

app.get('/api/validate', requireAdminKey, async (_req, res) => {
  const fs = await import('fs/promises');
  const path = (await import('path')).default;

    const MONTH_KEYS = new Set(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
    const YEAR_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
  const results: Array<{ file: string; valid: boolean; error?: string; recordCount?: number; issues?: string[] }> = [];

  function addResult(file: string, valid: boolean, opts?: { error?: string; recordCount?: number; issues?: string[] }) {
    results.push({ file, valid, ...opts });
  }

  // Shared scaffold: read + parse one JSON file, run its validator, record the
  // result. Returns the parsed content (undefined on read/parse error).
  async function checkFile(
    label: string,
    filePath: string,
    validate: (parsed: any) => { recordCount?: number; issues: string[] },
  ): Promise<any> {
    try {
      const content = await fs.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(content);
      const { recordCount, issues } = validate(parsed);
      addResult(label, issues.length === 0, { recordCount, issues: issues.length ? issues : undefined });
      return parsed;
    } catch (err) {
      console.error(`[VALIDATE] ${label} failed:`, err);
      addResult(label, false, { error: 'could not read or parse file' });
      return undefined;
    }
  }

  // Shared preamble for keyed-object data files (trail_details, gpx_index):
  // shape check + emptiness. Returns the keys, or null when the root is invalid.
  function checkKeyedObject(parsed: any, issues: string[]): string[] | null {
    if (!parsed || typeof parsed !== 'object') {
      issues.push('root must be an object keyed by trail ID');
      return null;
    }
    const keys = Object.keys(parsed);
    if (keys.length === 0) issues.push('object is empty');
    return keys;
  }
  const keyedRecordCount = (parsed: any): number =>
    parsed && typeof parsed === 'object' ? Object.keys(parsed).length : 0;

  let trails: any[] = [];

  // trails.json
  {
    const parsed = await checkFile('trails.json', path.join(DATA_DIR, 'trails.json'), (parsed) => {
      const issues: string[] = [];
      if (!parsed || typeof parsed !== 'object') {
        issues.push('root must be an object');
      } else if (!Array.isArray(parsed.trails)) {
        issues.push('missing "trails" array');
      } else if (parsed.trails.length === 0) {
        issues.push('"trails" array is empty');
      } else {
        const sample = parsed.trails[0];
        const requiredFields = ['id', 'name'];
        const missing = requiredFields.filter(f => !(f in sample));
        if (missing.length) issues.push(`trails[0] missing fields: ${missing.join(', ')}`);
        const nonStrings = parsed.trails.filter((t: any) => typeof t.id !== 'string' || !t.id);
        if (nonStrings.length) issues.push(`${nonStrings.length} trail(s) with invalid/missing "id"`);
      }
      return { issues, recordCount: Array.isArray(parsed?.trails) ? parsed.trails.length : 0 };
    });
    if (Array.isArray(parsed?.trails)) trails = parsed.trails;
  }

  // trail_details.json
  {
    await checkFile('trail_details.json', path.join(DATA_DIR, 'trail_details.json'), (parsed) => {
      const issues: string[] = [];
      const keys = checkKeyedObject(parsed, issues);
      if (keys && keys.length > 0) {
        const sample = parsed[keys[0]];
        if (!sample || typeof sample !== 'object' || Array.isArray(sample)) {
          issues.push(`values must be objects, got ${Array.isArray(sample) ? 'array' : typeof sample}`);
        }
        // Check for orphaned detail entries (no matching trail)
        const trailIds = new Set(Array.isArray(trails) ? trails.map((t: any) => t.id) : []);
        const orphaned = keys.filter(k => !trailIds.has(k));
        if (orphaned.length > 0) {
          issues.push(`${orphaned.length} orphaned detail(s): ${orphaned.join(', ')}`);
        }
      }
      return { issues, recordCount: keyedRecordCount(parsed) };
    });
  }

  // lookup.json
  {
    await checkFile('lookup.json', path.join(DATA_DIR, 'lookup.json'), (parsed) => {
      const issues: string[] = [];
      if (!parsed || typeof parsed !== 'object') {
        issues.push('root must be an object');
      } else {
        if (!Array.isArray(parsed.difficulties)) issues.push('missing "difficulties" array');
        if (typeof parsed.parkingLevels !== 'object' || Array.isArray(parsed.parkingLevels)) issues.push('"parkingLevels" must be an object');
      }
      return { issues, recordCount: parsed && typeof parsed === 'object' ? Object.keys(parsed).length : 0 };
    });
  }

  // schedule.json
  {
    const scheduleFile = getScheduleFile();
    await checkFile(scheduleFile, path.join(DATA_DIR, scheduleFile), (parsed) => {
      const issues: string[] = [];
      if (!parsed || typeof parsed !== 'object') {
        issues.push('root must be an object');
      } else {
        const keys = Object.keys(parsed);
        if (keys.length === 0) {
          issues.push('object is empty');
        } else {
          const invalidKeys = keys.filter(k => !MONTH_KEYS.has(k) && !YEAR_MONTH_RE.test(k));
          if (invalidKeys.length) issues.push(`invalid month keys: ${invalidKeys.join(', ')}`);
          const nonArrayEntries = keys.filter(k => !Array.isArray(parsed[k]));
          if (nonArrayEntries.length) issues.push(`month(s) with non-array values: ${nonArrayEntries.join(', ')}`);
          let totalScheduled = 0;
          for (const k of keys) {
            const entries = parsed[k];
            if (Array.isArray(entries)) {
              totalScheduled += entries.filter((e: any) => e?.trail_id).length;
            }
          }
          if (totalScheduled === 0) {
            issues.push('no scheduled hikes found — schedule is empty');
            issues.push('→ use TSV import (Import Hike Tsv) or ScheduleBuilder to add hikes, not direct JSON editing');
          }
        }
      }
      return { issues, recordCount: parsed && typeof parsed === 'object' ? Object.keys(parsed).length : 0 };
    });
  }

  // schedule_history/*.json
  try {
    const historyDir = HISTORY_DIR;
    const files = await fs.readdir(historyDir);
    const historyFiles = files.filter(f => f.startsWith('schedule_') && f.endsWith('.json'));
    for (const filename of historyFiles) {
      await checkFile(`schedule_history/${filename}`, path.join(historyDir, filename), (parsed) => {
        const issues: string[] = [];
        if (!parsed?.schedule) {
          issues.push('missing "schedule" property');
        } else if (typeof parsed.schedule !== 'object') {
          issues.push('"schedule" must be an object');
        }
        return { issues };
      });
    }
  } catch {
    // schedule_history dir may not exist
  }

  // gpx_index.json
  {
    await checkFile('gpx_index.json', path.join(DATA_DIR, 'gpx_index.json'), (parsed) => {
      const issues: string[] = [];
      checkKeyedObject(parsed, issues);
      return { issues, recordCount: keyedRecordCount(parsed) };
    });
  }

  // Cross-reference checks: trail IDs, GPX files, popularity data
  {
    const issues: string[] = [];
    try {
      const trailsContent = await fs.readFile(path.join(DATA_DIR, 'trails.json'), 'utf-8');
      const detailsContent = await fs.readFile(path.join(DATA_DIR, 'trail_details.json'), 'utf-8');
      const gpxContent = await fs.readFile(path.join(DATA_DIR, 'gpx_index.json'), 'utf-8');
      const trails: any[] = JSON.parse(trailsContent).trails || [];
      const details: any = JSON.parse(detailsContent);
      const gpxIndex: Record<string, string> = JSON.parse(gpxContent);

      // Check for duplicate trail IDs
      const trailIds = trails.map((t: any) => t.id);
      const idCounts: Record<string, number> = trailIds.reduce((acc, id: string) => { acc[id] = (acc[id] || 0) + 1; return acc; }, {} as Record<string, number>);
      const duplicates = Object.entries(idCounts).filter(([, count]) => count > 1);
      if (duplicates.length) {
        issues.push(`Duplicate trail IDs: ${duplicates.map(([id]) => `"${id}" (${idCounts[id]} times)`).join(', ')}`);
      }

      // Check trail IDs missing from details
      const detailIds = new Set(Object.keys(details));
      const missingDetails = trails.filter((t: any) => !detailIds.has(t.id));
      if (missingDetails.length) {
        issues.push(`${missingDetails.length} trail(s) missing details: ${missingDetails.slice(0, 5).map((t: any) => `"${t.id}"`).join(', ')}${missingDetails.length > 5 ? ` (+${missingDetails.length - 5} more)` : ''}`);
      }

      // Check trail IDs with hasGpx but missing from gpx_index
      const gpxIds = new Set(Object.keys(gpxIndex));
      const hasGpxMissing = trails.filter((t: any) => t.hasGpx && !gpxIds.has(t.id));
      if (hasGpxMissing.length) {
        issues.push(`${hasGpxMissing.length} trail(s) have hasGpx=true but no GPX mapping: ${hasGpxMissing.slice(0, 5).map((t: any) => `"${t.id}"`).join(', ')}`);
      }

      // Check for GPX files that exist in index but not on disk
      const gpxDir = GPX_UPLOAD_DIR;
      try {
        const gpxFilesOnDisk = await fs.readdir(gpxDir);
        const missingGpxFiles = Object.entries(gpxIndex).filter(([, filename]) => !gpxFilesOnDisk.includes(filename));
        if (missingGpxFiles.length) {
          issues.push(`${missingGpxFiles.length} GPX file(s) in index but missing on disk: ${missingGpxFiles.slice(0, 5).map(([id, file]) => `"${id}" (${file})`).join(', ')}`);
        }
        // Check for orphaned GPX files on disk that have no index entry
        const indexedFiles = new Set(Object.values(gpxIndex));
        const orphanedGpxFiles = gpxFilesOnDisk.filter(f => f.endsWith('.gpx') && !indexedFiles.has(f));
        if (orphanedGpxFiles.length) {
          issues.push(`${orphanedGpxFiles.length} orphaned GPX file(s) on disk (not in index): ${orphanedGpxFiles.slice(0, 5).join(', ')}`);
        }
        // Check for corrupted GPX files (too small)
        const corruptedGpx: string[] = [];
        for (const filename of gpxFilesOnDisk) {
          if (filename.endsWith('.gpx')) {
            const stat = await fs.stat(path.join(gpxDir, filename));
            if (stat.size < 100) {
              corruptedGpx.push(`${filename} (${stat.size} bytes)`);
            }
          }
        }
        if (corruptedGpx.length) {
          issues.push(`${corruptedGpx.length} corrupted GPX file(s) (too small): ${corruptedGpx.join(', ')}`);
        }
        // Single pass over every bound trail: read + hash each GPX ONCE and
        // feed both checks. (1) Fingerprint drift: the trail record's
        // gpxBytes/gpxSha1 must match the file that would actually be served
        // (upload dir first, GPX dir next) - a mismatch means a GPX was
        // swapped/confused on disk after recording. (2) Byte-identical GPX
        // attached to different trails: historically the first stage of every
        // GPX mixup (one activity filed under several trail names). Uploads
        // now block this without ?force=true. Grouping covers gpx_index
        // bindings present in the upload dir only - a legacy GPX_DIR copy
        // legitimately coexists with the uploaded file it duplicates.
        const drift: string[] = [];
        const hashGroups = new Map<string, string[]>();
        for (const t of trails) {
          const fileName = gpxIndex[t.id] || t.gpxFile;
          if (!fileName) continue;
          let fpPath = '';
          for (const dir of [gpxDir, GPX_DIR]) {
            try { await fs.access(path.join(dir, fileName)); fpPath = path.join(dir, fileName); break; } catch { /* try next */ }
          }
          if (!fpPath) continue; // already covered by the missing-file check
          const buf = await fs.readFile(fpPath);
          const hash = crypto.createHash('sha1').update(buf).digest('hex');
          if ((t.gpxBytes != null && buf.length !== t.gpxBytes) || (t.gpxSha1 && hash !== t.gpxSha1)) {
            drift.push(`${t.id} (${fileName})`);
          }
          if (gpxIndex[t.id] && gpxFilesOnDisk.includes(fileName)) {
            if (!hashGroups.has(hash)) hashGroups.set(hash, []);
            hashGroups.get(hash)!.push(t.id);
          }
        }
        if (drift.length) {
          issues.push(`${drift.length} GPX file(s) differ from recorded fingerprint: ${drift.slice(0, 8).join(', ')}${drift.length > 8 ? ', ...' : ''}`);
        }
        const dupGroups = [...hashGroups.values()].filter(ids => ids.length > 1);
        if (dupGroups.length) {
          issues.push(`${dupGroups.length} byte-identical GPX binding group(s): ${dupGroups.slice(0, 5).map(g => g.join(' = ')).join('; ')}`);
        }
        // Naming convention: app uploads save as <trailId>.gpx; any other name
        // is a legacy import that cannot be eyeballed for correctness.
        const legacyNames = Object.entries(gpxIndex).filter(([id, f]) => f !== getGpxUploadFileName(id));
        if (legacyNames.length) {
          issues.push(`${legacyNames.length} GPX file(s) not named <trailId>.gpx: ${legacyNames.slice(0, 5).map(([id, f]) => `${id} -> ${f}`).join(', ')}${legacyNames.length > 5 ? ', ...' : ''}`);
        }
      } catch {
        // gpx dir may not exist
      }

      // Check popularity data structure
      const trailsWithPop = Object.entries(details).filter(([, v]: [string, any]) => v?.popularity?.monthly);
      const invalidMonthly = trailsWithPop.filter(([, v]: [string, any]) => !Array.isArray(v.popularity.monthly) || v.popularity.monthly.length !== 12);
      if (invalidMonthly.length) {
        issues.push(`${invalidMonthly.length} trail(s) with invalid monthly popularity data (must be 12-element array)`);
      }

      addResult('cross-reference', issues.length === 0, { recordCount: trails.length, issues: issues.length ? issues : undefined });
    } catch (err) {
      console.error('[VALIDATE] cross-reference failed:', err);
      addResult('cross-reference', false, { error: 'could not cross-check data files' });
    }
  }

  const allValid = results.every(r => r.valid);
  res.json({ valid: allValid, results });
});

if (isDev) {
  app.use((_req, _res, _next) => {
    const req = _req as http.IncomingMessage;
    const res = _res as http.ServerResponse;
    const proxyReq = http.request(
      { hostname: 'localhost', port: 5173, path: req.url || '/', method: req.method, headers: { ...req.headers, host: 'localhost:5173' } },
      proxyRes => {
        res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
        proxyRes.pipe(res);
      }
    );

    proxyReq.on('error', (err) => {
      console.error('[Proxy Error] Vite server unreachable:', err.message);
      res.statusCode = 502;
      res.end('Bad Gateway: Vite dev server is not responding.');
    });

    req.pipe(proxyReq);
  });
} else {
  app.use(
    express.static(path.join(__dirname, '../../dist'), {
      setHeaders(res, filePath) {
        // Content-hashed bundles: safe to cache for a year, never mutate.
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (filePath.endsWith('sw.js')) {
          // Must revalidate so SW updates are discovered.
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );
  // Express 5 (path-to-regexp v8): bare '*' is invalid — named wildcard.
  app.get('/*splat', (_req: Request, res: Response) => {
    // HTML shell must always revalidate or users get a stale app after deploys.
    res.sendFile(path.join(__dirname, '../../dist/index.html'), {
      headers: { 'Cache-Control': 'no-cache' },
    });
  });
}

const server = http.createServer(app);
const isMainModule = process.argv[1] && (path.basename(process.argv[1]).endsWith('index.ts') || path.basename(process.argv[1]).endsWith('index.js'));
if (isMainModule) {
  (async () => {
    await waitForDataReady();
    server.listen(PORT, HOST, () => {
      console.log(`\n========================================`);
      console.log(`  HIKER TRAIL APP SERVER`);
      console.log(`========================================\n`);
      console.log(`✓ Server running on http://${HOST}:${PORT}`);
      console.log(`✓ Environment: ${process.env.NODE_ENV || 'development'}`);
      if (isDev && fs.existsSync(path.join(__dirname, '../../dist/index.html'))) {
        console.warn('⚠️  NODE_ENV is not "production": non-API requests will proxy to the Vite dev server (localhost:5173) instead of serving dist/. Set NODE_ENV=production for production deploys.');
      }
      console.log(`✓ Build: ${buildFull}`);
      console.log(`✓ CORS Origins: ${process.env.CORS_ORIGINS || 'same-origin only'}`);
      console.log(`✓ Trust proxy: ${TRUST_PROXY === false ? 'DISABLED (direct)' : `${TRUST_PROXY} hop(s)`}`);
      console.log(`✓ Admin API Key: ${process.env.ADMIN_API_KEY ? 'Enabled' : '⚠️  NOT SET'}`);
      console.log(`========================================\n`);
    });
  })();

  const gracefulShutdown = (signal: string) => {
    console.log(`\n[SHUTDOWN] Received ${signal}, shutting down gracefully...`);
    server.close(() => {
      console.log('[SHUTDOWN] HTTP server closed.');
      process.exit(0);
    });
    setTimeout(() => {
      console.error('[SHUTDOWN] Forced exit after timeout.');
      process.exit(1);
    }, 5000);
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

export default app;
