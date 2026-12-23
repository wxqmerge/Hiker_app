import { Router } from 'express';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import multer from 'multer';
import {
  getTrails,
  getTrailById,
  updateTrail,
  deleteTrail,
  getTrailDetails,
  getTrailDetailById,
  updateTrailDetail,
  getGpxFileName,
  getGpxIndex,
  getGpxUploadFileName,
} from '../services/dataService.js';
import { requireAdminKey } from '../middleware/auth.middleware.js';
import { withErrorTag } from '../middleware/error.middleware.js';
import { validateGpxContent, isSafeGpxFilename } from '../utils/gpxValidation.js';
import {
  whitelistTrailFields,
  whitelistTrailDetailFields,
  isSafeTrailId,
} from '../middleware/validation.middleware.js';
import { extractFirstCoordinateFromGpx } from '../utils/gpxCoord.js';
import { extractDurationFromGpxContent } from '../utils/gpxDuration.js';
import { sendWithEtag } from '../utils/etag.js';
import { GPX_DIR, GPX_UPLOAD_DIR, SNAPSHOT_DIR } from '../utils/paths.js';

// Express 5 types widen ParamsDictionary to `string | string[]` (named
// wildcards like /*splat capture arrays). ':id' params are always strings
// at runtime, hence the `as string` casts where ids feed string-typed APIs.

const gpxUpload = multer({ dest: GPX_UPLOAD_DIR, limits: { fileSize: 5 * 1024 * 1024 } });

async function resolveGpxPath(gpxFile: string): Promise<string | null> {
  if (!isSafeGpxFilename(gpxFile)) return null;
  const uploadPath = path.join(GPX_UPLOAD_DIR, gpxFile);
  const originalPath = path.join(GPX_DIR, gpxFile);
  try {
    await fs.access(uploadPath);
    return uploadPath;
  } catch { /* not in upload dir */ }
  try {
    await fs.access(originalPath);
    return originalPath;
  } catch { /* not in original dir either */ }
  return null;
}

const router = Router();

router.get('/', (req, res) => {
  sendWithEtag(req, res, { trails: getTrails() }, 0);
});

router.get('/snapshots', async (_req, res) => {
  // Public discovery list: which trails have a map+elevation snapshot image.
  // The client shows the snapshot icon only for these ids (no schema change).
  let ids: string[] = [];
  try {
    const files = await fs.readdir(SNAPSHOT_DIR);
    ids = files.filter(f => f.endsWith('.png')).map(f => f.slice(0, -4)).sort();
  } catch { /* no snapshots dir yet */ }
  res.json({ ids });
});

router.get('/details', (req, res) => {
  sendWithEtag(req, res, getTrailDetails(), 0);
});
 
router.put('/details/:id', requireAdminKey, withErrorTag('TRAILS')(async (req, res) => {
  // Guard the trailDetails[id] write: '__proto__' would replace the object's
  // prototype instead of creating an entry.
  if (!isSafeTrailId(req.params.id as string)) {
    return res.status(400).json({ success: false, error: { message: 'Invalid trail detail id' } });
  }
  const existing = getTrailDetailById(req.params.id as string);
  const whitelisted = whitelistTrailDetailFields(req.body);
  await updateTrailDetail(req.params.id as string, (existing ? { ...existing, ...whitelisted } : whitelisted) as any);
  res.json({ success: true, detail: getTrailDetailById(req.params.id as string) });
}));

router.put('/:id', requireAdminKey, withErrorTag('TRAILS')(async (req, res) => {
  // Same write-boundary guard as the details route: a trail id like
  // '__proto__' would create a phantom record whose gpx_index assignment is
  // a silent no-op yet still reports hasGpx: true.
  if (!isSafeTrailId(req.params.id as string)) {
    return res.status(400).json({ success: false, error: { message: 'Invalid trail id' } });
  }
  const existing = getTrailById(req.params.id as string);
  const whitelisted = whitelistTrailFields(req.body);
  const trailData = existing ? { ...existing, ...whitelisted } : { ...whitelisted, id: req.params.id };
  await updateTrail(trailData as any);
  res.json({ success: true, trail: getTrailById(req.params.id as string) });
}));

// Public route: withErrorTag ensures async rejections (e.g. a bad trail id)
// become a 500 response instead of an unhandled rejection that kills Node.
router.get('/gpx/:id', withErrorTag('TRAILS')(async (req, res) => {
  const gpxFile = getGpxFileName(req.params.id as string);
  if (!gpxFile) {
    return res.status(404).json({ success: false, error: { message: 'GPX not found for this trail' } });
  }
  const gpxPath = await resolveGpxPath(gpxFile);
  if (!gpxPath) {
    return res.status(404).json({ success: false, error: { message: 'GPX file not found' } });
  }
  try {
    const content = await fs.readFile(gpxPath, 'utf-8');
    // Fingerprint check: served file must match what the trail record says it
    // is. Mismatch means the GPX was swapped/confused on disk — serve anyway
    // (availability first) but log loudly and flag in the response headers.
    const trail = getTrailById(req.params.id as string);
    if (trail && (trail.gpxBytes != null || trail.gpxSha1)) {
      const bytes = Buffer.byteLength(content, 'utf-8');
      const sha1 = crypto.createHash('sha1').update(content).digest('hex');
      if ((trail.gpxBytes != null && bytes !== trail.gpxBytes) || (trail.gpxSha1 && sha1 !== trail.gpxSha1)) {
        console.warn(`[GPX-INTEGRITY] trail "${req.params.id}": "${path.basename(gpxPath)}" differs from recorded fingerprint (${bytes}B/sha1=${sha1.slice(0, 8)} vs ${trail.gpxBytes ?? '?'}B/sha1=${(trail.gpxSha1 || '?').slice(0, 8)})`);
        res.set('X-GPX-Integrity', 'mismatch');
      }
    }
    res.set('Content-Type', 'application/gpx+xml');
    res.set('Cache-Control', 'no-cache');
    // Lets direct-URL saves (browser download managers) name the file after
    // the HIKE, not the internal disk filename (which may predate a Strava
    // rename). Underscore-joined \w only, so the header stays ASCII-safe.
    const hikeName = (trail && (trail.fullName || trail.name)) || path.basename(gpxFile, '.gpx');
    const safeName = String(hikeName).replace(/[^\w.-]+/g, '_').replace(/^[._]+|[._]+$/g, '') || 'route';
    res.set('Content-Disposition', `attachment; filename="${safeName}.gpx"`);
    res.send(content);
  } catch {
    res.status(404).json({ success: false, error: { message: 'GPX file not found' } });
  }
}));

// Public route: map+elevation snapshot image for a trail (baked PNG under
// DATA_DIR/snapshots/<id>.png). Attribution (OSM/OpenTopoMap CC-BY-SA) is
// baked into the image and repeated as a caption in the client lightbox.
router.get('/:id/snapshot', withErrorTag('TRAILS')(async (req, res) => {
  const id = req.params.id as string;
  if (!isSafeTrailId(id)) {
    return res.status(400).json({ success: false, error: { message: 'Invalid trail id' } });
  }
  const snapPath = path.join(SNAPSHOT_DIR, `${id}.png`);
  // Defense in depth: id is validated above, but never let the resolved path
  // escape the snapshots dir.
  if (!path.resolve(snapPath).startsWith(path.resolve(SNAPSHOT_DIR) + path.sep)) {
    return res.status(400).json({ success: false, error: { message: 'Invalid trail id' } });
  }
  try {
    await fs.access(snapPath);
  } catch {
    return res.status(404).json({ success: false, error: { message: 'No snapshot for this trail' } });
  }
  res.set('Cache-Control', 'public, max-age=3600');
  // Helmet's default Cross-Origin-Resource-Policy: same-origin blocks the
  // <img> embed when a page served at hiker4.us/<name>/ loads this through
  // the rewritten API base (https://<name>.hiker4.us) - ERR_BLOCKED_BY_RESPONSE
  // .NotSameOrigin. Snapshots are public (no admin key) with baked
  // attribution, so allow cross-origin embedding; JSON/GPX stay same-origin
  // (they are fetched in CORS mode, which CORP does not block).
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.sendFile(snapPath);
}));

router.post('/gpx/:id', requireAdminKey, gpxUpload.single('gpx'), withErrorTag('TRAILS')(async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: { message: 'No GPX file uploaded' } });
  }
  const existing = getTrailById(req.params.id as string);
  if (!existing) {
    await fs.unlink(req.file.path).catch(() => {});
    return res.status(404).json({ success: false, error: { message: 'Trail not found' } });
  }

  // Validate GPX file before saving
  let content;
  try {
    content = await fs.readFile(req.file.path, 'utf-8');
  } catch (err) {
    // Raw fs messages embed absolute server paths - log them, never send them.
    console.error('[TRAILS] Could not read uploaded GPX file:', err);
    return res.status(500).json({ success: false, error: { message: 'Could not read uploaded GPX file' } });
  }
  const validationError = validateGpxContent(content);
  if (validationError) {
    await fs.unlink(req.file.path).catch(() => {});
    return res.status(400).json({ success: false, error: { message: validationError } });
  }

  // Same-bytes guard: every GPX mixup we have traced (the OAT trio, the
  // olympics mislabels) started with one activity file attached to several
  // trails. Refuse a re-attachment unless the caller confirms ?force=true.
  const incomingSha1 = crypto.createHash('sha1').update(content).digest('hex');
  if (req.query.force !== 'true') {
    const idx = getGpxIndex();
    for (const t of getTrails()) {
      if (t.id === req.params.id) continue;
      let isSame = t.gpxSha1 === incomingSha1;
      if (!isSame && !t.gpxSha1) {
        // Legacy bindings carry no fingerprint — compare the file on disk.
        const otherFile = typeof idx[t.id] === 'string' ? idx[t.id] : t.gpxFile;
        if (otherFile && isSafeGpxFilename(otherFile)) {
          try {
            const otherBuf = await fs.readFile(await resolveGpxPath(otherFile) as string);
            isSame = crypto.createHash('sha1').update(otherBuf).digest('hex') === incomingSha1;
          } catch { /* missing/unresolvable — not a duplicate */ }
        }
      }
      if (isSame) {
        await fs.unlink(req.file.path).catch(() => {});
        return res.status(409).json({
          success: false,
          error: {
            message: `This exact GPX is already attached to "${t.fullName || t.name || t.id}"`,
            duplicateOf: t.id,
          },
        });
      }
    }
  }

  // Ensure upload directory exists
  await fs.mkdir(GPX_UPLOAD_DIR, { recursive: true });

  // Save using the canonical trail-ID filename
  const gpxFileName = getGpxUploadFileName(req.params.id as string);
  const destPath = path.join(GPX_UPLOAD_DIR, gpxFileName);
  try {
    await fs.copyFile(req.file.path, destPath);
    await fs.unlink(req.file.path);
  } catch (err) {
    await fs.unlink(req.file.path).catch(() => {});
    // Raw fs messages embed absolute server paths - log them, never send them.
    console.error('[TRAILS] Could not save uploaded GPX file:', err);
    return res.status(500).json({ success: false, error: { message: 'Could not save GPX file' } });
  }

  const oldGpxFile = existing.gpxFile;
  if (oldGpxFile && oldGpxFile !== gpxFileName && isSafeGpxFilename(oldGpxFile)) {
    await fs.unlink(path.join(GPX_UPLOAD_DIR, oldGpxFile)).catch(() => {});
  }

  // Update trail with gpxFile and extracted trailhead coordinates
  const whitelisted = whitelistTrailFields(req.body);
  const coord = extractFirstCoordinateFromGpx(content);
  const duration = extractDurationFromGpxContent(content);
  const trailUpdates: any = {
    gpxFile: gpxFileName,
    hasGpx: true,
    ...(duration ? { durationMinutes: duration.minutes, duration: duration.formatted } : {})
  };
  if (coord) {
    trailUpdates.trailHeadLat = coord.lat;
    trailUpdates.trailHeadLon = coord.lon;
  }
  // If this trail already had a parking location and the new file's first
  // point is far from it, the wrong activity may be getting attached —
  // surface the distance so the uploader can double-check (non-blocking).
  let trailheadMovedKm: number | undefined;
  const prevLat = Number(existing.trailHeadLat), prevLon = Number(existing.trailHeadLon);
  if (coord && Number.isFinite(prevLat) && Number.isFinite(prevLon) && (prevLat || prevLon)) {
    const R = 6371;
    const dLat = ((coord.lat - prevLat) * Math.PI) / 180;
    const dLon = ((coord.lon - prevLon) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos((prevLat * Math.PI) / 180) * Math.cos((coord.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
    const km = 2 * R * Math.asin(Math.sqrt(a));
    if (km > 5) trailheadMovedKm = Math.round(km * 10) / 10;
  }
  // `existing` is guaranteed by the 404 check at the top of this handler.
  await updateTrail({ ...existing, ...whitelisted, ...trailUpdates } as any);
  res.json({ success: true, gpxFile: gpxFileName, trailHeadLat: coord?.lat ?? null, trailHeadLon: coord?.lon ?? null, duration: duration?.formatted ?? null, durationMinutes: duration?.minutes ?? null, ...(trailheadMovedKm ? { trailheadMovedKm } : {}) });
}));

router.post('/resync-gpx-coords', requireAdminKey, withErrorTag('TRAILS')(async (_req, res) => {
  const trails = getTrails();
  const gpxIndex = getGpxIndex();
  let updated = 0;
  const errors = [];

  for (const trail of trails) {
    if (!trail.hasGpx) continue;
    const gpxFile = gpxIndex[trail.id];
    if (!gpxFile) {
      errors.push(trail.id + ': no gpxFile');
      continue;
    }
    try {
      const gpxPath = await resolveGpxPath(gpxFile);
      if (!gpxPath) throw new Error('GPX file not found');
      const content = await fs.readFile(gpxPath, 'utf-8');
      const coord = extractFirstCoordinateFromGpx(content);
      if (coord) {
        await updateTrail({ ...trail, trailHeadLat: coord.lat, trailHeadLon: coord.lon });
        updated++;
      } else {
        errors.push(trail.id + ': no coords in GPX');
      }
    } catch (err) {
      console.error(`[TRAILS] resync-gpx-coords failed for ${trail.id}:`, err);
      errors.push(trail.id + ': could not resync coordinates');
    }
  }

  res.json({ success: true, updated, errors });
}));

router.delete('/:id', requireAdminKey, withErrorTag('TRAILS')(async (req, res) => {
  if (!isSafeTrailId(req.params.id as string)) {
    return res.status(400).json({ success: false, error: { message: 'Invalid trail id' } });
  }
  const existing = getTrailById(req.params.id as string);
  if (!existing) {
    return res.status(404).json({ success: false, error: { message: 'Trail not found' } });
  }
  await deleteTrail(req.params.id as string);
  res.json({ success: true });
}));

export { router };
