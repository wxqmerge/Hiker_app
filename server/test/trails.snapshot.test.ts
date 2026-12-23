import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';

// Env is read at module-load time by paths/dataService, so everything is set
// up in beforeAll and modules are imported dynamically (same pattern as
// trails.gpx.test.ts).
const ADMIN_KEY = 'vitest-admin-key';
// 1x1 transparent PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let DATA_DIR: string;
let base: string;
let server: import('node:http').Server;

beforeAll(async () => {
  const dataDirName = `tmp/vitest-snapshot-${process.pid}`;
  process.env.DATA_DIR = dataDirName;
  process.env.SCHEDULE_NAME = 'vitest';
  process.env.ADMIN_API_KEY = ADMIN_KEY;
  process.env.ADMIN_AUTH_FAILURE_DELAY_MS = '0';

  const paths = await import('../src/utils/paths.js');
  const ds = await import('../src/services/dataService.js');
  DATA_DIR = paths.DATA_DIR;

  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(path.join(DATA_DIR, 'schedule_history'), { recursive: true });
  await fs.writeFile(path.join(DATA_DIR, 'trails.json'), JSON.stringify({ trails: [] }));
  await fs.writeFile(path.join(DATA_DIR, ds.getScheduleFile()), JSON.stringify({}));
  await fs.writeFile(path.join(DATA_DIR, 'gpx_index.json'), JSON.stringify({}));
  await ds.loadData();

  // two snapshots on disk (out of order on purpose - the list sorts)
  await fs.mkdir(paths.SNAPSHOT_DIR, { recursive: true });
  await fs.writeFile(path.join(paths.SNAPSHOT_DIR, 'zeta.png'), PNG);
  await fs.writeFile(path.join(paths.SNAPSHOT_DIR, 'alpha.png'), PNG);
  await fs.writeFile(path.join(paths.SNAPSHOT_DIR, 'notes.txt'), 'not an image');

  const { router } = await import('../src/routes/trails.routes.js');
  const app = express();
  app.use(express.json());
  app.use('/api/trails', router);

  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (DATA_DIR) await fs.rm(DATA_DIR, { recursive: true, force: true });
});

describe('GET /api/trails/snapshots', () => {
  it('lists png snapshot ids sorted, ignoring non-png files', async () => {
    const res = await fetch(`${base}/api/trails/snapshots`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ids).toEqual(['alpha', 'zeta']);
  });
});

describe('GET /api/trails/:id/snapshot', () => {
  it('serves the png for an existing snapshot', async () => {
    const res = await fetch(`${base}/api/trails/alpha/snapshot`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
  });

  it('404s for a trail without a snapshot file', async () => {
    const res = await fetch(`${base}/api/trails/nope/snapshot`);
    expect(res.status).toBe(404);
  });

  it('400s for an unsafe trail id', async () => {
    const res = await fetch(`${base}/api/trails/__proto__/snapshot`);
    expect(res.status).toBe(400);
  });

  it('sets a public cache header', async () => {
    const res = await fetch(`${base}/api/trails/alpha/snapshot`);
    expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
  });

  it('allows cross-origin embedding (CORP) so apex+path pages can load it', async () => {
    const res = await fetch(`${base}/api/trails/alpha/snapshot`);
    // Helmet defaults to same-origin, which blocks the <img> embed when the
    // page is served at hiker4.us/<name>/ and loads through the rewritten
    // API base (https://<name>.hiker4.us).
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
  });
});