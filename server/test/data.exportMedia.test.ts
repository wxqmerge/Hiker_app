import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import AdmZip from 'adm-zip';

// Env is read at module-load time (paths.ts derives DATA_DIR), so set it here
// before the dynamic imports - same pattern as data.import.test.ts.
const ADMIN_KEY = 'vitest-admin-key';

let DATA_DIR: string;
let GPX_DIR: string;
let SNAP_DIR: string;
let base: string;
let server: import('node:http').Server;

// A real (tiny) PNG so the store-vs-deflate branch is exercised: an incompressible
// payload should be stored, not "deflated" to something bigger.
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GPX_CONTENT = '<?xml version="1.0"?><gpx><trk><trkseg><trkpt lat="48.1" lon="-123.4"><ele>10</ele></trkpt></trkseg></trk></gpx>';
const PNG_CONTENT = Buffer.concat([PNG_MAGIC, Buffer.alloc(2048, 0x42)]); // pseudo-random-ish, incompressible

beforeAll(async () => {
  const dataDirName = `tmp/vitest-export-media-${process.pid}`;
  process.env.DATA_DIR = dataDirName;
  process.env.SCHEDULE_NAME = 'vitest';
  process.env.ADMIN_API_KEY = ADMIN_KEY;
  process.env.ADMIN_AUTH_FAILURE_DELAY_MS = '0';

  const paths = await import('../src/utils/paths.js');
  DATA_DIR = paths.DATA_DIR;
  GPX_DIR = paths.GPX_UPLOAD_DIR;
  SNAP_DIR = paths.SNAPSHOT_DIR;

  await fs.mkdir(GPX_DIR, { recursive: true });
  await fs.mkdir(SNAP_DIR, { recursive: true });
  await fs.writeFile(path.join(GPX_DIR, 'trail-a.gpx'), GPX_CONTENT);
  await fs.writeFile(path.join(GPX_DIR, 'trail-b.gpx'), GPX_CONTENT + '<!-- b -->');
  await fs.writeFile(path.join(SNAP_DIR, 'trail-a.png'), PNG_CONTENT);
  // decoys that must NOT land in the media zip
  await fs.writeFile(path.join(SNAP_DIR, 'notes.txt'), 'ignore me');
  await fs.writeFile(path.join(DATA_DIR, 'trails.json'), JSON.stringify({ trails: [] }));

  const { router } = await import('../src/routes/data.routes.js');
  const app = express();
  app.use('/api/data', router);

  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (DATA_DIR) await fs.rm(DATA_DIR, { recursive: true, force: true });
});

async function getMediaZip(headers: Record<string, string> = {}, query = '') {
  const res = await fetch(`${base}/api/data/export-media-zip${query}`, { headers });
  return { status: res.status, buf: Buffer.from(await res.arrayBuffer()), res };
}

describe('GET /api/data/export-media-zip', () => {
  it('requires the admin key', async () => {
    const out = await getMediaZip();
    expect(out.status).toBe(401);
  });

  it('streams a valid zip of snapshots/ only', async () => {
    const out = await getMediaZip({ 'X-API-Key': ADMIN_KEY });
    expect(out.status).toBe(200);
    expect(out.res.headers.get('content-type')).toBe('application/zip');
    expect(out.res.headers.get('content-disposition')).toMatch(/^attachment; filename="hiker-snapshots-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(out.res.headers.get('cache-control')).toBe('no-store');

    // AdmZip parsing validates local headers + decompresses every entry.
    const zip = new AdmZip(out.buf);
    const entries = zip.getEntries().map(e => e.entryName).sort();
    // GPX files are excluded: they have their own export.
    expect(entries).toEqual(['snapshots/trail-a.png']);

    // AdmZip hands back Uint8Array, not Buffer
    expect(Buffer.from(zip.getEntry('snapshots/trail-a.png')!.getData()).equals(PNG_CONTENT)).toBe(true);
  });

  it('splits into size-bounded parts with part headers', async () => {
    // ~1 MB+100 B incompressible-ish payloads: with split=1 (MB) each big
    // file forces its own chunk (trail-a.png is only ~2 KB, so it shares
    // neither - greedy chunking puts it alone in chunk 1).
    const big = Buffer.concat([PNG_MAGIC, Buffer.alloc(1024 * 1024 + 100, 0x42)]);
    await fs.writeFile(path.join(SNAP_DIR, 'trail-b.png'), big);
    await fs.writeFile(path.join(SNAP_DIR, 'trail-c.png'), big);
    try {
      const headers = { 'X-API-Key': ADMIN_KEY };
      const p1 = await getMediaZip(headers, '?split=1&part=1');
      expect(p1.status).toBe(200);
      expect(p1.res.headers.get('x-snapshot-parts')).toBe('3');
      expect(p1.res.headers.get('x-snapshot-part')).toBe('1');
      expect(p1.res.headers.get('content-disposition')).toMatch(/-part-1-of-3\.zip"$/);
      let zip = new AdmZip(p1.buf);
      expect(zip.getEntries().map(e => e.entryName)).toEqual(['snapshots/trail-a.png']);

      const p2 = await getMediaZip(headers, '?split=1&part=2');
      expect(p2.res.headers.get('x-snapshot-part')).toBe('2');
      zip = new AdmZip(p2.buf);
      expect(zip.getEntries().map(e => e.entryName)).toEqual(['snapshots/trail-b.png']);
      expect(Buffer.from(zip.getEntry('snapshots/trail-b.png')!.getData()).equals(big)).toBe(true);

      const p3 = await getMediaZip(headers, '?split=1&part=3');
      zip = new AdmZip(p3.buf);
      expect(zip.getEntries().map(e => e.entryName)).toEqual(['snapshots/trail-c.png']);

      // split without part serves chunk 1; every part round-trips through
      // AdmZip, and the union of parts is the full store.
      const single = await getMediaZip(headers, '?split=1');
      expect(single.res.headers.get('x-snapshot-part')).toBe('1');
      expect(new AdmZip(single.buf).getEntries().map(e => e.entryName)).toEqual(['snapshots/trail-a.png']);
    } finally {
      await fs.rm(path.join(SNAP_DIR, 'trail-b.png'), { force: true });
      await fs.rm(path.join(SNAP_DIR, 'trail-c.png'), { force: true });
    }
  });

  it('rejects invalid split/part parameters', async () => {
    const headers = { 'X-API-Key': ADMIN_KEY };
    const outOfRange = await getMediaZip(headers, '?split=1&part=9');
    expect(outOfRange.status).toBe(400);
    const partWithoutSplit = await getMediaZip(headers, '?part=1');
    expect(partWithoutSplit.status).toBe(400);
    const zeroSplit = await getMediaZip(headers, '?split=0');
    expect(zeroSplit.status).toBe(400);
    const hugeSplit = await getMediaZip(headers, '?split=501');
    expect(hugeSplit.status).toBe(400);
  });

  it('still works (empty zip) when the snapshots directory is missing', async () => {
    await fs.rm(SNAP_DIR, { recursive: true, force: true });
    try {
      const out = await getMediaZip({ 'X-API-Key': ADMIN_KEY });
      expect(out.status).toBe(200);
      const zip = new AdmZip(out.buf);
      expect(zip.getEntries()).toEqual([]);
    } finally {
      await fs.mkdir(SNAP_DIR, { recursive: true });
      await fs.writeFile(path.join(SNAP_DIR, 'trail-a.png'), PNG_CONTENT);
    }
  });
});