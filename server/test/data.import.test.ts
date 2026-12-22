import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import AdmZip from 'adm-zip';

// Env (incl. the import decompression cap) is read at module-load time, so
// it is set here before the router is dynamically imported.
const ADMIN_KEY = 'vitest-admin-key';

let DATA_DIR: string;
let base: string;
let server: import('node:http').Server;
let loadData: () => Promise<void>;

beforeAll(async () => {
  const dataDirName = `tmp/vitest-import-${process.pid}`;
  process.env.DATA_DIR = dataDirName;
  process.env.SCHEDULE_NAME = 'vitest';
  process.env.ADMIN_API_KEY = ADMIN_KEY;
  process.env.ADMIN_AUTH_FAILURE_DELAY_MS = '0';
  process.env.MAX_IMPORT_UNCOMPRESSED_MB = '1'; // tiny budget: 1 MiB

  const paths = await import('../src/utils/paths.js');
  const ds = await import('../src/services/dataService.js');
  loadData = ds.loadData;
  DATA_DIR = paths.DATA_DIR;

  await fs.mkdir(DATA_DIR, { recursive: true });
  await loadData();

  const { router } = await import('../src/routes/data.routes.js');
  const app = express();
  app.use('/api/data', router);

  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  delete process.env.MAX_IMPORT_UNCOMPRESSED_MB;
  if (server) await new Promise((r) => server.close(r));
  if (DATA_DIR) await fs.rm(DATA_DIR, { recursive: true, force: true });
});

function makeZip(entries: Array<[string, Buffer]>): Buffer {
  const zip = new AdmZip();
  for (const [name, buf] of entries) zip.addFile(name, buf);
  return zip.toBuffer();
}

async function importZip(zipBuf: Buffer) {
  const fd = new FormData();
  fd.append('zip', new Blob([zipBuf], { type: 'application/zip' }), 'data.zip');
  const res = await fetch(`${base}/api/data/import-zip`, {
    method: 'POST',
    headers: { 'X-API-Key': ADMIN_KEY },
    body: fd,
  });
  return { status: res.status, json: await res.json() };
}

describe('import-zip decompression caps', () => {
  it('stops the import once the total uncompressed budget is blown', async () => {
    const trails = Buffer.from(JSON.stringify({ trails: [{ id: 'zip-ok', name: 'ZipOk' }] }));
    // 2 MiB of highly compressible bytes: tiny zip, oversized declaration.
    const bomb = Buffer.alloc(2 * 1024 * 1024, 0x41);
    const out = await importZip(makeZip([
      ['trails.json', trails],
      ['trail_details.json', bomb],
    ]));

    expect(out.status).toBe(200);
    expect(out.json.success).toBe(false);
    expect(out.json.errors.join(' ')).toMatch(/uncompressed size cap/i);

    // The bomb never got expanded or written. (Which, if any, of the small
    // legit entries landed depends on AdmZip's entry ordering - not part of
    // the contract; the guarantee is that the oversized entry is refused.)
    await expect(fs.stat(path.join(DATA_DIR, 'trail_details.json'))).rejects.toThrow();
  });

  it('aborts the whole import when a zip header lies about entry size', async () => {
    const trails = Buffer.from(JSON.stringify({ trails: [{ id: 'zip-ok', name: 'ZipOk' }] }));
    const zip = makeZip([['trails.json', trails]]);
    // Patch the central-directory uncompressed size (PK\x01\x02 record,
    // field at offset +24) to a lying small value: declared 3 bytes, ~50
    // actual. Legit round-trips always match, so a mismatch is fatal.
    const cdSig = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
    const cdOff = zip.indexOf(cdSig);
    expect(cdOff).toBeGreaterThan(0);
    zip.writeUInt32LE(3, cdOff + 24);

    const out = await importZip(zip);
    expect(out.status).toBe(200);
    expect(out.json.success).toBe(false);
    expect(out.json.imported).toBe(0);
    expect(out.json.errors.join(' ')).toMatch(/declared 3 bytes but expanded/);
  });

  it('imports a media zip: snapshots/*.png and gpx/*.gpx land in place', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
    const gpx = Buffer.from('<?xml version="1.0"?><gpx version="1.1" creator="test"><trk><trkseg><trkpt lat="48.0" lon="-123.0"><ele>10</ele><time>2026-01-01T00:00:00Z</time></trkpt><trkpt lat="48.001" lon="-123.0"><ele>11</ele><time>2026-01-01T00:01:00Z</time></trkpt></trkseg></trk></gpx>');
    const out = await importZip(makeZip([
      ['snapshots/barnes.png', png],
      ['gpx/cassidy-creek.gpx', gpx],
      ['trails.json', Buffer.from(JSON.stringify({ trails: [] }))],
    ]));

    expect(out.status).toBe(200);
    expect(out.json.success).toBe(true);
    expect(out.json.imported).toBe(3);
    expect(await fs.readFile(path.join(DATA_DIR, 'snapshots', 'barnes.png'))).toEqual(png);
    expect(await fs.readFile(path.join(DATA_DIR, 'gpx', 'cassidy-creek.gpx'))).toEqual(gpx);
  });

  it('refuses PNGs outside snapshots/ and non-PNG .png content', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
    const out = await importZip(makeZip([
      ['barnes.png', png],
      ['snapshots/fake.png', Buffer.from('not a png at all')],
    ]));

    expect(out.status).toBe(200);
    expect(out.json.success).toBe(false);
    expect(out.json.errors.join(' ')).toMatch(/directly under snapshots/);
    expect(out.json.errors.join(' ')).toMatch(/not a PNG/);
    await expect(fs.stat(path.join(DATA_DIR, 'barnes.png'))).rejects.toThrow();
    await expect(fs.stat(path.join(DATA_DIR, 'snapshots', 'fake.png'))).rejects.toThrow();
  });
});
