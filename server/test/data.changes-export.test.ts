import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import AdmZip from 'adm-zip';

// Env is read at module-load time, so it is set here before the router is
// dynamically imported (same pattern as data.import.test.ts).
const ADMIN_KEY = 'vitest-changes-key';

let DATA_DIR: string;
let base: string;
let server: import('node:http').Server;

const OLD = new Date(Date.now() - 30 * 86400 * 1000);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function get(qs = '') {
  const res = await fetch(`${base}/api/data/export-changes-zip${qs}`, {
    headers: { 'X-API-Key': ADMIN_KEY },
  });
  return res;
}

beforeAll(async () => {
  const dataDirName = `tmp/vitest-changes-${process.pid}`;
  process.env.DATA_DIR = dataDirName;
  process.env.SCHEDULE_NAME = 'vitest';
  process.env.ADMIN_API_KEY = ADMIN_KEY;
  process.env.ADMIN_AUTH_FAILURE_DELAY_MS = '0';

  const paths = await import('../src/utils/paths.js');
  DATA_DIR = paths.DATA_DIR;
  await fs.mkdir(path.join(DATA_DIR, 'gpx'), { recursive: true });
  await fs.mkdir(path.join(DATA_DIR, 'snapshots'), { recursive: true });

  // fresh = inside the 7-day window; old = 30 days
  await fs.writeFile(path.join(DATA_DIR, 'gpx', 'fresh.gpx'), '<gpx>fresh</gpx>');
  await fs.writeFile(path.join(DATA_DIR, 'gpx', 'big.gpx'), Buffer.alloc(1500 * 1024, 'x'));
  await fs.writeFile(path.join(DATA_DIR, 'gpx', 'old.gpx'), '<gpx>old</gpx>');
  await fs.utimes(path.join(DATA_DIR, 'gpx', 'old.gpx'), OLD, OLD);
  await fs.writeFile(path.join(DATA_DIR, 'snapshots', 'fresh.png'), Buffer.concat([PNG_MAGIC, Buffer.alloc(600 * 1024, 7)]));
  await fs.writeFile(path.join(DATA_DIR, 'snapshots', 'old.png'), Buffer.concat([PNG_MAGIC, Buffer.alloc(1024, 7)]));
  await fs.utimes(path.join(DATA_DIR, 'snapshots', 'old.png'), OLD, OLD);
  await fs.writeFile(path.join(DATA_DIR, 'trails.json'), JSON.stringify({ trails: [] }));
  await fs.writeFile(path.join(DATA_DIR, 'gpx_index.json'), JSON.stringify({ t: 't.gpx' }));
  await fs.writeFile(path.join(DATA_DIR, 'lookup.json'), JSON.stringify({}));
  await fs.writeFile(path.join(DATA_DIR, 'schedule_vitest.json'), JSON.stringify({ entries: [] }));
  await fs.writeFile(path.join(DATA_DIR, 'trail_details.json'), JSON.stringify({}));
  await fs.utimes(path.join(DATA_DIR, 'trail_details.json'), OLD, OLD);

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

function entryNames(buf: Buffer): string[] {
  return new AdmZip(buf).getEntries().map(e => e.entryName).sort();
}

describe('GET /api/data/export-changes-zip', () => {
  it('requires the admin key', async () => {
    const res = await fetch(`${base}/api/data/export-changes-zip`);
    expect(res.status).toBe(401);
  });

  it('includes only files modified inside the 7-day window by default', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="hiker-changes-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(res.headers.get('x-changes-parts')).toBeNull();
    const names = entryNames(Buffer.from(await res.arrayBuffer()));
    expect(names).toEqual([
      'gpx/big.gpx',
      'gpx/fresh.gpx',
      'gpx_index.json',
      'lookup.json',
      'schedule_vitest.json',
      'snapshots/fresh.png',
      'trails.json',
    ]);
  });

  it('widens the window with ?days=', async () => {
    const res = await get('?days=60');
    expect(res.status).toBe(200);
    const names = entryNames(Buffer.from(await res.arrayBuffer()));
    expect(names).toContain('gpx/old.gpx');
    expect(names).toContain('snapshots/old.png');
    expect(names).toContain('trail_details.json');
  });

  it('rejects bad days / split / part params', async () => {
    expect((await get('?days=0')).status).toBe(400);
    expect((await get('?days=366')).status).toBe(400);
    expect((await get('?days=abc')).status).toBe(400);
    expect((await get('?split=0')).status).toBe(400);
    expect((await get('?split=1&part=0')).status).toBe(400);
    expect((await get('?part=1')).status).toBe(400); // part requires split
  });

  it('splits into deterministic parts with walk headers', async () => {
    // 1.5 MB big.gpx alone exceeds split=1 -> greedy chunks by name order:
    // part 1 = [gpx/big.gpx], part 2 = the rest.
    const p1 = await get('?split=1&part=1');
    expect(p1.status).toBe(200);
    expect(p1.headers.get('x-changes-parts')).toBe('2');
    expect(p1.headers.get('x-changes-part')).toBe('1');
    expect(p1.headers.get('content-disposition')).toMatch(/part-1-of-2\.zip"$/);
    expect(entryNames(Buffer.from(await p1.arrayBuffer()))).toEqual(['gpx/big.gpx']);

    const p2 = await get('?split=1&part=2');
    expect(p2.headers.get('x-changes-part')).toBe('2');
    const names2 = entryNames(Buffer.from(await p2.arrayBuffer()));
    expect(names2).not.toContain('gpx/big.gpx');
    expect(names2).toContain('gpx/fresh.gpx');
    expect(names2).toContain('snapshots/fresh.png');

    expect((await get('?split=1&part=3')).status).toBe(400);
  });

  it('budget mode fills newest date-groups first; support JSONs always ride', async () => {
    // today's payload group = big.gpx + fresh.gpx + fresh.png ~= 2.05 MB.
    // budget=1: that group overflows -> payload skipped entirely, JSONs only.
    const tiny = await get('?budget=1');
    expect(tiny.status).toBe(200);
    expect(entryNames(Buffer.from(await tiny.arrayBuffer()))).toEqual([
      'gpx_index.json',
      'lookup.json',
      'schedule_vitest.json',
      'trail_details.json',
      'trails.json',
    ]);
    expect(tiny.headers.get('x-changes-files')).toBe('5');

    // budget=3: today's group fits, then the 30-day-old group fits too.
    const roomy = await get('?budget=3');
    expect(roomy.status).toBe(200);
    const names = entryNames(Buffer.from(await roomy.arrayBuffer()));
    expect(names).toContain('gpx/big.gpx');
    expect(names).toContain('snapshots/fresh.png');
    expect(names).toContain('gpx/old.gpx');
    expect(names).toContain('snapshots/old.png');
    expect(roomy.headers.get('x-changes-files')).toBe(String(names.length));

    expect((await get('?budget=0')).status).toBe(400);
    expect((await get('?budget=abc')).status).toBe(400);
  });
});
