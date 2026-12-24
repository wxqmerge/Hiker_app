import { Router } from 'express';
import fs from 'fs/promises';
import path from 'path';
import zlib from 'zlib';
import AdmZip from 'adm-zip';
import multer from 'multer';
import { requireAdminKey } from '../middleware/auth.middleware.js';
import { withErrorTag } from '../middleware/error.middleware.js';
import { validateGpxContent } from '../utils/gpxValidation.js';
import { loadData, getScheduleFile, getTrails, getGpxIndex, setGpxIndex, removeUploadedGpxFile } from '../services/dataService.js';
import { DATA_DIR, GPX_UPLOAD_DIR, SNAPSHOT_DIR, TMP_DIR, HISTORY_DIR } from '../utils/paths.js';
import { createZipWriter } from '../utils/zipWriter.js';

// Ensure tmp directory exists
await fs.mkdir(TMP_DIR, { recursive: true });

const router = Router();
const upload = multer({ dest: TMP_DIR, limits: { fileSize: 200 * 1024 * 1024 } });

// Decompression guards: multer caps the COMPRESSED upload at 200MB, but
// expansion happens entry-by-entry via extractEntryCapped (streaming, aborts
// at the cap - see below) and the import aborts once total expanded bytes
// exceed the (env-tunable) budget. The JSON export zip is ~11MB (2026-12-22
// measurement; gpx/*.gpx text compresses ~12x), so the 1 GiB default never
// bites legitimate imports. Snapshots travel via export-media-zip below
// (import-zip accepts them back - see the .png guard in the entry loop).
const MAX_ENTRY_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES =
  Math.max(1, Number(process.env.MAX_IMPORT_UNCOMPRESSED_MB) || 1024) * 1024 * 1024;

const JSON_FILES = ['trails.json', 'trail_details.json', 'lookup.json', getScheduleFile(), 'gpx_index.json'];

// AdmZip's getData() expands an entry FULLY in memory before any actual-size
// check can run, so a crafted high-ratio entry (small compressed payload,
// multi-GB expansion) could OOM the process before the backstop fires.
// Decompress via stream instead and abort the moment the cap is crossed, so
// at most one chunk of overshoot ever accumulates. Structurally typed to
// avoid depending on adm-zip's internal entry class name.
async function extractEntryCapped(
  entry: { getCompressedData(): Buffer; header: { method: number } },
  maxBytes: number
): Promise<Buffer> {
  const compressed = entry.getCompressedData();
  // STORED (method 0) or empty: nothing to decompress - the compressed bytes
  // ARE the content, and an over-cap payload is rejected without expanding.
  if (entry.header.method === 0 || compressed.length === 0) return compressed;
  const chunks: Buffer[] = [];
  let total = 0;
  const inflate = new zlib.InflateRaw();
  inflate.end(compressed);
  await new Promise<void>((resolve, reject) => {
    inflate.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        inflate.destroy(new Error(`exceeds ${maxBytes}-byte cap during decompression`));
        return;
      }
      chunks.push(chunk);
    });
    inflate.on('end', () => resolve());
    inflate.on('error', reject);
  });
  return Buffer.concat(chunks);
}

async function collectFiles(): Promise<Map<string, Buffer>> {
  const files = new Map();
  for (const name of JSON_FILES) {
    const fp = path.join(DATA_DIR, name);
    try {
      const content = await fs.readFile(fp, 'utf-8');
      files.set(name, Buffer.from(content, 'utf-8'));
    } catch {
      // skip missing files
    }
  }
  // schedule_history/*.json
  const historyDir = HISTORY_DIR;
  try {
    const entries = await fs.readdir(historyDir);
    for (const name of entries.filter(n => n.endsWith('.json'))) {
      const fp = path.join(historyDir, name);
      const content = await fs.readFile(fp, 'utf-8');
      files.set(`schedule_history/${name}`, Buffer.from(content, 'utf-8'));
    }
  } catch {
    // directory may not exist
  }
  // gpx/*.gpx
  const gpxDir = GPX_UPLOAD_DIR;
  try {
    const entries = await fs.readdir(gpxDir);
    for (const name of entries.filter(n => n.endsWith('.gpx'))) {
      const fp = path.join(gpxDir, name);
      const content = await fs.readFile(fp);
      files.set(`gpx/${name}`, content);
    }
  } catch {
    // directory may not exist
  }
  return files;
}

router.get('/export-zip', requireAdminKey, withErrorTag('DATA')(async (_req, res) => {
  const files = await collectFiles();
  const zip = new AdmZip();
  for (const [name, content] of files) {
    zip.addFile(name, content);
  }
  const buffer = zip.toBuffer();
  const date = new Date().toISOString().slice(0, 10);
  res.set('Content-Type', 'application/zip');
  res.set('Content-Disposition', `attachment; filename="hiker-data-${date}.zip"`);
  res.send(buffer);
}));

// Separate SNAPSHOT export: snapshots/*.png only. GPX tracks already have
// their own export (Export GPX ZIP), so this zip carries just the baked
// map+elevation PNGs. ~117 MB raw today, so it STREAMS via the minimal zip
// writer instead of AdmZip's in-memory model - peak memory stays at roughly
// one file. Import side: import-zip accepts snapshots/*.png entries, so a
// snapshots zip restores in one import.
//
// Split export: `?split=<MB>` chunks the sorted snapshot list by raw file
// size (PNGs are already deflate-compressed, so raw ~= zipped) so each part
// stays under a transfer limit - Cloudflare's proxy caps request bodies at
// 100 MB, which blocks importing one 121 MB zip through the edge. `?part=<i>`
// (1-based) selects one chunk; every response carries X-Snapshot-Parts /
// X-Snapshot-Part so a client can walk the parts. Parts import independently
// (import-zip writes each entry in place), so N sequential imports restore
// the full set. No params = today's single-zip behavior.
router.get('/export-media-zip', requireAdminKey, withErrorTag('DATA')(async (req, res) => {
  const files: Array<[string, string]> = [];
  const sizes = new Map<string, number>();
  try {
    const names = (await fs.readdir(SNAPSHOT_DIR)).filter(n => n.endsWith('.png')).sort();
    for (const n of names) {
      // Symlink guard: only stream real files from the snapshots dir.
      const fp = path.join(SNAPSHOT_DIR, n);
      try {
        const st = await fs.lstat(fp);
        if (st.isSymbolicLink()) {
          console.warn(`[DATA] Skipping symlinked snapshot on export: ${n}`);
          continue;
        }
        // Per-file cap: readFile + deflateRawSync hold ~2x the file in memory.
        if (st.size > 200 * 1024 * 1024) {
          console.warn(`[DATA] Skipping oversized snapshot on export: ${n} (${st.size} bytes)`);
          continue;
        }
        files.push([`snapshots/${n}`, fp]);
        sizes.set(n, st.size);
      } catch {
        continue; // vanished between readdir and lstat
      }
    }
  } catch {
    // directory may not exist
  }
  const date = new Date().toISOString().slice(0, 10);

  // Split parameters. split = max raw MB per part; part = 1-based chunk index.
  const splitParam = req.query.split !== undefined ? parseInt(String(req.query.split), 10) : NaN;
  const partParam = req.query.part !== undefined ? parseInt(String(req.query.part), 10) : NaN;
  if (req.query.split !== undefined && (!Number.isInteger(splitParam) || splitParam < 1 || splitParam > 500)) {
    return res.status(400).json({ success: false, error: { message: 'split must be an integer MB between 1 and 500' } });
  }
  if (req.query.part !== undefined && (!Number.isInteger(partParam) || partParam < 1)) {
    return res.status(400).json({ success: false, error: { message: 'part must be a positive integer (1-based)' } });
  }
  if (req.query.part !== undefined && Number.isNaN(splitParam)) {
    return res.status(400).json({ success: false, error: { message: 'part requires split' } });
  }

  // Greedy size-based chunking (deterministic: files are sorted by name).
  let chunks: Array<Array<[string, string]>> = [files];
  if (!Number.isNaN(splitParam)) {
    const limit = splitParam * 1024 * 1024;
    chunks = [];
    let cur: Array<[string, string]> = [];
    let curSize = 0;
    for (const [name, fp] of files) {
      const size = sizes.get(path.basename(fp)) ?? 0;
      if (cur.length > 0 && curSize + size > limit) {
        chunks.push(cur);
        cur = [];
        curSize = 0;
      }
      cur.push([name, fp]);
      curSize += size;
    }
    if (cur.length > 0) chunks.push(cur);
    if (chunks.length === 0) chunks = [[]]; // empty store still serves part 1
  }

  let chunk = chunks[0];
  let partIndex = 1;
  if (!Number.isNaN(partParam)) {
    if (partParam > chunks.length) {
      return res.status(400).json({ success: false, error: { message: `part ${partParam} out of range (1-${chunks.length})` } });
    }
    chunk = chunks[partParam - 1];
    partIndex = partParam;
  }

  res.set('Content-Type', 'application/zip');
  const filename = chunks.length > 1
    ? `hiker-snapshots-${date}-part-${partIndex}-of-${chunks.length}.zip`
    : `hiker-snapshots-${date}.zip`;
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.set('Cache-Control', 'no-store');
  if (!Number.isNaN(splitParam)) {
    res.set('X-Snapshot-Parts', String(chunks.length));
    res.set('X-Snapshot-Part', String(partIndex));
  }
  const zip = createZipWriter(res);
  try {
    for (const [name, fp] of chunk) {
      await zip.addEntry(name, await fs.readFile(fp));
    }
    await zip.finish();
    res.end();
  } catch (err) {
    // mid-stream failure: headers are already out, so the only honest signal
    // is truncation - destroy the socket rather than emit a broken archive.
    console.error('[DATA] export-media-zip failed mid-stream:', err);
    res.destroy(err as Error);
  }
}));

// Recent-changes export: ONE zip carrying every gpx/schedule/snapshot file -
// plus the support JSONs import-zip needs to stay consistent (gpx_index
// bindings are reconciled, never rebuilt from scratch, and trails.json
// carries the gpxBytes/gpxSha1 fingerprint stamp) - whose mtime falls inside
// a window (default 7 days, `?days=N`). This is the manual cross-instance
// sync payload (local -> rp5). schedule_history is deliberately excluded:
// per-instance restore records, not sync content.
// Same split/part machinery as export-media-zip: a week of changes can blow
// past Cloudflare's 100 MB request-body cap on import (measured 2026-12-24:
// 124 gpx + 124 snapshots + JSONs ~= 134 MB zipped), so `?split=<MB>&part=<i>`
// chunks by raw file size and each part imports independently via import-zip.
//
// Budget mode (`?budget=<MB>`, owner rule 2026-12-24): ignore the days window
// and fill a raw-size budget newest-date-first - whole mtime date-groups, so a
// half-synced day never rides along; stop at the first date-group that would
// overflow. The support JSONs (JSON_FILES, ~0.5 MB total) ALWAYS ride: they
// are the consistency layer (gpx_index bindings, trails.json fingerprint
// stamp) and are too small to starve on a budget. X-Changes-Files /
// X-Changes-Bytes report what was selected before anything imports.
router.get('/export-changes-zip', requireAdminKey, withErrorTag('DATA')(async (req, res) => {
  const daysParam = req.query.days !== undefined ? parseInt(String(req.query.days), 10) : 7;
  const budgetParam = req.query.budget !== undefined ? parseInt(String(req.query.budget), 10) : NaN;
  const splitParam = req.query.split !== undefined ? parseInt(String(req.query.split), 10) : NaN;
  const partParam = req.query.part !== undefined ? parseInt(String(req.query.part), 10) : NaN;
  if (req.query.days !== undefined && (!Number.isInteger(daysParam) || daysParam < 1 || daysParam > 365)) {
    return res.status(400).json({ success: false, error: { message: 'days must be an integer between 1 and 365' } });
  }
  if (req.query.split !== undefined && (!Number.isInteger(splitParam) || splitParam < 1 || splitParam > 500)) {
    return res.status(400).json({ success: false, error: { message: 'split must be an integer MB between 1 and 500' } });
  }
  if (req.query.part !== undefined && (!Number.isInteger(partParam) || partParam < 1)) {
    return res.status(400).json({ success: false, error: { message: 'part must be a positive integer (1-based)' } });
  }
  if (req.query.part !== undefined && Number.isNaN(splitParam)) {
    return res.status(400).json({ success: false, error: { message: 'part requires split' } });
  }
  if (req.query.budget !== undefined && (!Number.isInteger(budgetParam) || budgetParam < 1 || budgetParam > 500)) {
    return res.status(400).json({ success: false, error: { message: 'budget must be an integer MB between 1 and 500' } });
  }
  const cutoffMs = Date.now() - daysParam * 24 * 60 * 60 * 1000;

  // [zipEntryName, filePath, rawSize, mtimeMs] - name-sorted for deterministic chunks.
  const candidates: Array<[string, string, number, number]> = [];
  // Budget mode ignores the days window entirely: every file is a candidate,
  // grouped by mtime date and filled newest-first; the support JSONs always
  // ride regardless of the budget (consistency layer, ~0.5 MB).
  const noWindow = !Number.isNaN(budgetParam);
  const pushIfRecent = async (zipName: string, fp: string, ignoreCutoff = false) => {
    try {
      const st = await fs.lstat(fp);
      // Symlink guard: only stream real files from the data dirs.
      if (st.isSymbolicLink()) {
        console.warn(`[DATA] Skipping symlinked file on changes export: ${zipName}`);
        return;
      }
      if (!ignoreCutoff && st.mtimeMs < cutoffMs) return;
      // Per-file cap: readFile + deflateRawSync hold ~2x the file in memory.
      if (st.size > 200 * 1024 * 1024) {
        console.warn(`[DATA] Skipping oversized file on changes export: ${zipName} (${st.size} bytes)`);
        return;
      }
      candidates.push([zipName, fp, st.size, st.mtimeMs]);
    } catch {
      // vanished between readdir and lstat
    }
  };
  try {
    for (const n of (await fs.readdir(GPX_UPLOAD_DIR)).filter(n => n.endsWith('.gpx')).sort()) {
      await pushIfRecent(`gpx/${n}`, path.join(GPX_UPLOAD_DIR, n), noWindow);
    }
  } catch {
    // directory may not exist
  }
  try {
    for (const n of (await fs.readdir(SNAPSHOT_DIR)).filter(n => n.endsWith('.png')).sort()) {
      await pushIfRecent(`snapshots/${n}`, path.join(SNAPSHOT_DIR, n), noWindow);
    }
  } catch {
    // directory may not exist
  }
  for (const name of JSON_FILES) {
    await pushIfRecent(name, path.join(DATA_DIR, name), noWindow);
  }
  // Codepoint order (not localeCompare): deterministic across ICU versions.
  candidates.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  // Selection: days window by default; budget mode ignores the window and
  // fills newest mtime date-groups first (whole groups only), stopping at the
  // first group that would overflow. Support JSONs always ride.
  let selected = candidates;
  if (!Number.isNaN(budgetParam)) {
    const budgetBytes = budgetParam * 1024 * 1024;
    const isPayload = (c: [string, string, number, number]) =>
      c[0].startsWith('gpx/') || c[0].startsWith('snapshots/');
    const jsons = candidates.filter(c => !isPayload(c));
    const byDate = new Map<string, Array<[string, string, number, number]>>();
    for (const c of candidates) {
      if (!isPayload(c)) continue;
      const d = new Date(c[3]);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const g = byDate.get(key);
      if (g) g.push(c); else byDate.set(key, [c]);
    }
    let used = 0;
    const picked: Array<[string, string, number, number]> = [];
    for (const key of [...byDate.keys()].sort().reverse()) {
      const g = byDate.get(key)!;
      const gsize = g.reduce((a, c) => a + c[2], 0);
      if (used + gsize > budgetBytes) break;
      picked.push(...g);
      used += gsize;
    }
    selected = [...picked, ...jsons];
  }
  const selectedSorted = [...selected].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  // Greedy size-based chunking (deterministic: selectedSorted is name-sorted).
  let chunks: Array<Array<[string, string, number, number]>> = [selectedSorted];
  if (!Number.isNaN(splitParam)) {
    const limit = splitParam * 1024 * 1024;
    chunks = [];
    let cur: Array<[string, string, number, number]> = [];
    let curSize = 0;
    for (const cand of selectedSorted) {
      if (cur.length > 0 && curSize + cand[2] > limit) {
        chunks.push(cur);
        cur = [];
        curSize = 0;
      }
      cur.push(cand);
      curSize += cand[2];
    }
    if (cur.length > 0) chunks.push(cur);
    if (chunks.length === 0) chunks = [[]]; // empty store still serves part 1
  }

  let chunk = chunks[0];
  let partIndex = 1;
  if (!Number.isNaN(partParam)) {
    if (partParam > chunks.length) {
      return res.status(400).json({ success: false, error: { message: `part ${partParam} out of range (1-${chunks.length})` } });
    }
    chunk = chunks[partParam - 1];
    partIndex = partParam;
  }

  const date = new Date().toISOString().slice(0, 10);
  res.set('Content-Type', 'application/zip');
  const filename = chunks.length > 1
    ? `hiker-changes-${date}-part-${partIndex}-of-${chunks.length}.zip`
    : `hiker-changes-${date}.zip`;
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.set('Cache-Control', 'no-store');
  res.set('X-Changes-Files', String(selectedSorted.length));
  res.set('X-Changes-Bytes', String(selectedSorted.reduce((a, c) => a + c[2], 0)));
  if (!Number.isNaN(splitParam)) {
    res.set('X-Changes-Parts', String(chunks.length));
    res.set('X-Changes-Part', String(partIndex));
  }
  const zip = createZipWriter(res);
  try {
    for (const [name, fp] of chunk) {
      await zip.addEntry(name, await fs.readFile(fp));
    }
    await zip.finish();
    res.end();
  } catch (err) {
    // mid-stream failure: headers are already out, so the only honest signal
    // is truncation - destroy the socket rather than emit a broken archive.
    console.error('[DATA] export-changes-zip failed mid-stream:', err);
    res.destroy(err as Error);
  }
}));

router.post('/import-zip', requireAdminKey, upload.single('zip'), withErrorTag('DATA')(async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: { message: 'No ZIP file uploaded' } });
  }

  const zipPath = req.file.path;
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();

  // Collect schedule files from ZIP and check for conflicts
  const expectedScheduleName = process.env.SCHEDULE_NAME || 'default';
  const zipScheduleEntries = new Map();
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const name = entry.entryName.replace(/^\.\//, '');
    // [^/]+ keeps this classifier at the ROOT level: schedule_history/
    // snapshot files (schedule_history/schedule_<ts>.json) must NOT be
    // captured here - they are history, not instance schedules, and would
    // otherwise be name-checked against SCHEDULE_NAME and silently skipped
    // from the write loop (every export->import round-trip lost the whole
    // restore history).
    const scheduleMatch = name.match(/^schedule_([^/]+)\.json$/);
    if (scheduleMatch) {
      zipScheduleEntries.set(name, scheduleMatch[1]);
    }
  }
  // Determine which schedule files to skip (name mismatch)
  const skipScheduleFiles = new Set();
  const skippedScheduleNames: string[] = [];
  for (const [name, zipScheduleName] of zipScheduleEntries) {
    if (zipScheduleName !== expectedScheduleName) {
      skipScheduleFiles.add(name);
      skippedScheduleNames.push(`'${zipScheduleName}'`);
    }
  }

  let imported = 0;
  let totalUncompressed = 0;
  const errors: string[] = [];

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const name = entry.entryName.replace(/^\.\//, '');

    // Skip schedule files that don't match this instance
    if (skipScheduleFiles.has(name)) {
      console.warn(`[DATA] Skipping schedule file for different instance: ${name}`);
      continue;
    }

    const target = path.join(DATA_DIR, name);

    // Security: only allow .json, .gpx, and .png files within exported_data.
    // .png entries are snapshots only - they must sit directly under
    // snapshots/ (the media zip layout); a stray PNG elsewhere is refused.
    const ext = path.extname(name);
    if (ext !== '.json' && ext !== '.gpx' && ext !== '.png') continue;
    if (ext === '.png' && !/^snapshots\/[\w.-]+\.png$/.test(name)) {
      console.warn(`[DATA] Skipping PNG outside snapshots/: ${name}`);
      errors.push(`${name}: snapshots must live directly under snapshots/`);
      continue;
    }

    // Ensure target is within DATA_DIR (avoid sibling-prefix bypasses)
    const dataRoot = path.resolve(DATA_DIR);
    const realTarget = path.resolve(target);
    if (realTarget !== dataRoot && !realTarget.startsWith(dataRoot + path.sep)) {
      console.warn(`[DATA] Skipping unsafe path: ${name}`);
      continue;
    }

    // Decompression-budget checks BEFORE expanding the entry (see caps
    // above): declared size first, actual expanded size as the backstop for
    // a lying zip header.
    const declaredSize = entry.header.size;
    if (declaredSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      console.warn(`[DATA] Skipping oversized entry: ${name} (${declaredSize} bytes declared)`);
      errors.push(`${name}: exceeds per-file uncompressed limit`);
      continue;
    }
    if (totalUncompressed + declaredSize > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      console.warn(`[DATA] Stopping import at "${name}": total uncompressed cap exceeded`);
      errors.push('import stopped: total uncompressed size cap exceeded');
      break;
    }

    let content: Buffer;
    try {
      content = await extractEntryCapped(entry, MAX_ENTRY_UNCOMPRESSED_BYTES);
    } catch (err) {
      console.warn(`[DATA] Skipping entry that failed decompression: ${name} - ${(err as Error).message}`);
      errors.push(`${name}: could not decompress`);
      continue;
    }
    if (content.length > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      console.warn(`[DATA] Skipping entry with lying header: ${name} (${content.length} actual bytes)`);
      errors.push(`${name}: exceeds per-file uncompressed limit`);
      continue;
    }
    // A declared-vs-actual mismatch means the zip was not produced by a
    // well-behaved tool - refuse the WHOLE import rather than write files
    // whose sizes the archive lied about (legit round-trips always match).
    if (content.length !== declaredSize) {
      console.warn(`[DATA] Aborting import at "${name}": declared ${declaredSize} bytes, expanded to ${content.length}`);
      errors.push(`import stopped: "${name}" declared ${declaredSize} bytes but expanded to ${content.length}`);
      break;
    }
    totalUncompressed += content.length;
    // Validate JSON files
    if (ext === '.json') {
      try {
        JSON.parse(content.toString('utf-8'));
      } catch {
        console.warn(`[DATA] Skipping invalid JSON: ${name}`);
        errors.push(`${name}: invalid JSON`);
        continue;
      }
    }
    // Validate GPX files
    if (ext === '.gpx') {
      const gpxContent = content.toString('utf-8');
      const gpxError = validateGpxContent(gpxContent);
      if (gpxError) {
        console.warn(`[DATA] Skipping invalid GPX: ${name} - ${gpxError}`);
        errors.push(`${name}: ${gpxError}`);
        continue;
      }
    }
    // Validate snapshot PNGs by magic bytes (cheap guard against junk or
    // disguised content riding in as a .png)
    if (ext === '.png') {
      const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      if (content.length < 8 || !PNG_MAGIC.every((b, i) => content[i] === b)) {
        console.warn(`[DATA] Skipping non-PNG content: ${name}`);
        errors.push(`${name}: not a PNG`);
        continue;
      }
    }

    await fs.mkdir(path.dirname(target), { recursive: true });
    // Symlink guard: path.resolve above is lexical only - a planted link
    // in DATA_DIR (or a symlinked parent dir) would redirect the write
    // outside the data root. Refuse symlinked targets / escaped parents.
    try {
      const st = await fs.lstat(target);
      if (st.isSymbolicLink()) {
        console.warn(`[DATA] Skipping symlinked target: ${name}`);
        errors.push(`${name}: target is a symlink`);
        continue;
      }
      const realParent = await fs.realpath(path.dirname(target));
      const realRoot = await fs.realpath(dataRoot);
      if (realParent !== realRoot && !realParent.startsWith(realRoot + path.sep)) {
        console.warn(`[DATA] Skipping entry whose real parent escapes DATA_DIR: ${name}`);
        errors.push(`${name}: unsafe path`);
        continue;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`[DATA] Symlink check failed for ${name}:`, err);
        errors.push(`${name}: could not verify path`);
        continue;
      }
    }
    try {
      await fs.writeFile(target, content);
      imported++;
    } catch (err) {
      // Raw fs messages embed absolute server paths - log them, never send them.
      console.error(`[DATA] Failed to write ${name}:`, err);
      errors.push(`${name}: could not write file`);
    }
  }

  // Clean up temp file
  await fs.unlink(zipPath).catch(() => {});

  // Reload in-memory data from disk
  await loadData();

  // Reconcile gpx_index: remove entries for trail IDs that don't exist, delete orphaned files
  const trailIds = new Set(getTrails().map(t => t.id));
  const gpxIndex = getGpxIndex();
  let reconciled = 0;
  for (const [trailId, gpxFile] of Object.entries(gpxIndex)) {
    if (!trailIds.has(trailId)) {
      reconciled++;
      await removeUploadedGpxFile(gpxFile);
    }
  }
  // Rewrite gpx_index with only valid entries
  const validGpxIndex: Record<string, string> = {};
  for (const [trailId, gpxFile] of Object.entries(gpxIndex)) {
    if (trailIds.has(trailId)) {
      validGpxIndex[trailId] = gpxFile;
    }
  }
  await fs.writeFile(path.join(DATA_DIR, 'gpx_index.json'), JSON.stringify(validGpxIndex, null, 2));
  // Sync in-memory index so it matches the cleaned file on disk
  setGpxIndex(validGpxIndex);

  // Check for orphaned GPX files on disk that have no index entry
  const orphanedGpx: string[] = [];
  try {
    const gpxFilesOnDisk = await fs.readdir(GPX_UPLOAD_DIR);
    const indexedFiles = new Set(Object.values(validGpxIndex));
    for (const f of gpxFilesOnDisk) {
      if (f.endsWith('.gpx') && !indexedFiles.has(f)) {
        orphanedGpx.push(f);
      }
    }
  } catch {
    // gpx dir may not exist
  }

  const result: any = { success: errors.length === 0, imported, reconciled };
  if (skippedScheduleNames.length > 0) {
    result.skippedSchedules = skippedScheduleNames;
  }
  if (orphanedGpx.length > 0) {
    result.orphanedGpx = orphanedGpx;
  }
  if (errors.length > 0) {
    result.errors = errors;
  }
  res.json(result);
}));

export { router };
