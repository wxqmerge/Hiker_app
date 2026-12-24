import { describe, it, expect, vi, beforeEach } from 'vitest';
import { request, getTrails, getGpx, uploadGpxFile, updateTrail, deleteTrail, getTrailDetails, updateTrailDetail, getLookup, getSchedule, updateSchedule, getScheduleHistory, restoreSchedule, ensureScheduleWritable, reloadSchedule, exportDataZip, importDataZip } from '../../api/client';

vi.mock('../../utils/url', () => ({
  getApiBase: () => 'http://test.local',
}));

beforeEach(() => {
  vi.resetModules();
  globalThis.fetch = vi.fn();
  Object.defineProperty(global, 'localStorage', {
    value: { getItem: vi.fn(() => 'test-key'), setItem: vi.fn() },
    writable: true,
  });
});

describe('request', () => {
  it('does not wrap array responses with metadata', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => 'test-etag' },
      json: () => Promise.resolve([{ id: 1 }, { id: 2 }]),
    });

    const { request } = await import('../../api/client');
    const data = await request('/api/test');
    expect(Array.isArray(data)).toBe(true);
    expect(data).toHaveLength(2);
    expect(data).not.toHaveProperty('_etag');
    expect(data).not.toHaveProperty('_status');
  });

  it('wraps object responses with metadata', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'test-etag' },
      json: () => Promise.resolve({ key: 'value' }),
    });

    const { request } = await import('../../api/client');
    const data = await request('/api/test');
    expect(data).toEqual({ key: 'value', _etag: 'test-etag', _status: 200 });
  });

  it('strips metadata when stripMetadata is true', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => 'test-etag' },
      json: () => Promise.resolve({ key: 'value' }),
    });

    const { request } = await import('../../api/client');
    const data = await request('/api/test', { stripMetadata: true });
    expect(data).toEqual({ key: 'value' });
    expect(data).not.toHaveProperty('_etag');
    expect(data).not.toHaveProperty('_status');
  });

  it('handles empty array responses', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: () => Promise.resolve([]),
    });

    const { request } = await import('../../api/client');
    const data = await request('/api/test');
    expect(Array.isArray(data)).toBe(true);
    expect(data).toHaveLength(0);
  });

  it('makes GET request', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: 'test' }),
      headers: { get: () => null },
      status: 200,
    });
    const { request } = await import('../../api/client');
    const result = await request('/api/test');
    expect(result).toHaveProperty('data');
  });

  it('throws on error when throwOnError is true', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({ error: { message: 'Not found' } }),
      status: 404,
    });
    const { request } = await import('../../api/client');
    await expect(request('/api/test')).rejects.toThrow('Not found');
  });

  it('returns error object when throwOnError is false', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({ error: { message: 'Not found' } }),
      status: 404,
    });
    const { request } = await import('../../api/client');
    const result = await request('/api/test', { throwOnError: false });
    expect(result).toHaveProperty('error');
    expect(result).toHaveProperty('status', 404);
  });

  it('returns blob response', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(new Blob(['test'])),
      status: 200,
    });
    const { request } = await import('../../api/client');
    const result = await request('/api/test', { responseType: 'blob' });
    expect(result).toBeInstanceOf(Blob);
  });

  it('returns text response', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      text: () => Promise.resolve('test text'),
      status: 200,
    });
    const { request } = await import('../../api/client');
    const result = await request('/api/test', { responseType: 'text' });
    expect(result).toBe('test text');
  });
});

describe('getTrails', () => {
  it('returns trails array', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ trails: [{ id: 'trail-1' }] }),
      headers: { get: () => null },
      status: 200,
    });
    const { getTrails } = await import('../../api/client');
    const trails = await getTrails();
    expect(trails).toHaveLength(1);
    expect(trails[0].id).toBe('trail-1');
  });

  it('returns empty array when no trails', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({}),
      headers: { get: () => null },
      status: 200,
    });
    const { getTrails } = await import('../../api/client');
    const trails = await getTrails();
    expect(trails).toEqual([]);
  });
});

describe('getGpx', () => {
  it('returns GPX content', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      text: () => Promise.resolve('<gpx></gpx>'),
      status: 200,
    });
    const { getGpx } = await import('../../api/client');
    const gpx = await getGpx('trail-1');
    expect(gpx).toBe('<gpx></gpx>');
  });

  it('returns null for 404', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({ error: { message: 'HTTP 404' } }),
      status: 404,
    });
    const { getGpx } = await import('../../api/client');
    const gpx = await getGpx('trail-1');
    expect(gpx).toBeNull();
  });
});

describe('gpx cache invalidation', () => {
  it('refetches GPX after an upload replaces the file', async () => {
    const { getGpx, uploadGpxFile } = await import('../../api/client');
    const responses = [
      { ok: true, status: 200, headers: { get: () => null }, text: () => Promise.resolve('<gpx>A</gpx>') },
      { ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve({ success: true }) },
      { ok: true, status: 200, headers: { get: () => null }, text: () => Promise.resolve('<gpx>B</gpx>') },
    ];
    (globalThis.fetch as any).mockImplementation(() => Promise.resolve(responses.shift()));

    expect(await getGpx('trail-1')).toBe('<gpx>A</gpx>');
    expect(await getGpx('trail-1')).toBe('<gpx>A</gpx>'); // served from cache
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    await uploadGpxFile('trail-1', new Blob(['<gpx/>'], { type: 'application/gpx+xml' }));
    expect(await getGpx('trail-1')).toBe('<gpx>B</gpx>'); // stale entry evicted
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
  });
});

describe('updateTrail', () => {
  it('sends PUT request with trail data', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { updateTrail } = await import('../../api/client');
    await updateTrail({ id: 'trail-1', name: 'Updated' });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/trails/trail-1'),
      expect.objectContaining({ method: 'PUT' })
    );
  });
});

describe('deleteTrail', () => {
  it('sends DELETE request', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { deleteTrail } = await import('../../api/client');
    await deleteTrail('trail-1');
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/trails/trail-1'),
      expect.objectContaining({ method: 'DELETE' })
    );
  });
});

describe('getSchedule', () => {
  it('returns schedule data', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ Jan: [] }),
      headers: { get: () => null },
      status: 200,
    });
    const { getSchedule } = await import('../../api/client');
    const schedule = await getSchedule();
    expect(schedule).toHaveProperty('Jan');
  });
});

describe('updateSchedule', () => {
  it('sends PUT request with schedule data', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { updateSchedule } = await import('../../api/client');
    await updateSchedule({ Jan: [{ day: 1, trail_id: 'trail-1' }] });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/schedule'),
      expect.objectContaining({ method: 'PUT' })
    );
  });

  it('refuses to save an empty schedule without confirmation', async () => {
    const { updateSchedule } = await import('../../api/client');
    await expect(updateSchedule({ Jan: [] })).rejects.toThrow('Refusing to save an empty schedule');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('sends an empty schedule when confirmation is provided', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { updateSchedule } = await import('../../api/client');
    await updateSchedule({ Jan: [] }, { confirmEmpty: true });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/schedule'),
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ 'X-Confirm-Empty': 'true' }),
      })
    );
  });
});

describe('schedule etag precondition (If-Match)', () => {
  it('getSchedule captures the response ETag', async () => {
    (globalThis.fetch as any).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ Jan: [] }),
      headers: { get: (h: string) => (h === 'etag' ? 'v1' : null) },
    });
    const { getSchedule, getScheduleEtag } = await import('../../api/client');
    const schedule = await getSchedule();
    expect(schedule).toEqual({ Jan: [] });
    expect(schedule).not.toHaveProperty('_etag');
    expect(getScheduleEtag()).toBe('v1');
  });

  it('updateSchedule sends If-Match and adopts the returned ETag', async () => {
    (globalThis.fetch as any)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: () => Promise.resolve({ Jan: [] }),
        headers: { get: (h: string) => (h === 'etag' ? 'v1' : null) },
      })
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: () => Promise.resolve({ success: true, etag: 'v2' }),
        headers: { get: () => null },
      });
    const { getSchedule, updateSchedule, getScheduleEtag } = await import('../../api/client');
    await getSchedule();
    await updateSchedule({ Jan: [{ day: 1, trail_id: 'trail-1' }] });
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      expect.stringContaining('/api/schedule'),
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ 'If-Match': 'v1' }),
      })
    );
    expect(getScheduleEtag()).toBe('v2');
  });

  it('updateSchedule omits If-Match when no ETag was seen', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true, status: 200,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
    });
    const { updateSchedule } = await import('../../api/client');
    await updateSchedule({ Jan: [{ day: 1, trail_id: 'trail-1' }] });
    const sentHeaders = (globalThis.fetch as any).mock.calls.at(-1)[1].headers;
    expect(sentHeaders['If-Match']).toBeUndefined();
  });

  it('updateSchedule adopts the server ETag on 412 and rethrows', async () => {
    (globalThis.fetch as any)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: () => Promise.resolve({ Jan: [] }),
        headers: { get: (h: string) => (h === 'etag' ? 'v1' : null) },
      })
      .mockResolvedValueOnce({
        ok: false, status: 412,
        json: () => Promise.resolve({ success: false, error: { message: 'Schedule changed on the server since it was loaded. Reload the latest schedule before saving.' } }),
        headers: { get: (h: string) => (h === 'etag' ? 'v9' : null) },
      });
    const { getSchedule, updateSchedule, getScheduleEtag } = await import('../../api/client');
    await getSchedule();
    await expect(updateSchedule({ Jan: [{ day: 1, trail_id: 'trail-1' }] })).rejects.toThrow('Schedule changed');
    expect(getScheduleEtag()).toBe('v9');
  });

  it('restoreSchedule adopts the post-restore ETag', async () => {
    (globalThis.fetch as any).mockResolvedValueOnce({
      ok: true, status: 200,
      json: () => Promise.resolve({ success: true, schedule: {}, etag: 'v3' }),
      headers: { get: () => null },
    });
    const { restoreSchedule, getScheduleEtag } = await import('../../api/client');
    await restoreSchedule('1700000000000');
    expect(getScheduleEtag()).toBe('v3');
  });

  it('ignores a poll ETag from a GET issued before a completed save', async () => {
    (globalThis.fetch as any)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: () => Promise.resolve({ Jan: [] }),
        headers: { get: (h: string) => (h === 'etag' ? 'v1' : null) },
      })
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: () => Promise.resolve({ success: true, etag: 'v2' }),
        headers: { get: () => null },
      });
    const { getSchedule, updateSchedule, getScheduleEtag, setScheduleEtag } = await import('../../api/client');
    await getSchedule();
    await updateSchedule({ Jan: [{ day: 1, trail_id: 'trail-1' }] });
    expect(getScheduleEtag()).toBe('v2');

    // A poll GET started before the save may answer with the pre-save ETag;
    // adopting it would make the next save a spurious 412.
    expect(setScheduleEtag('v1', { startedAt: Date.now() - 60_000 })).toBe(false);
    expect(getScheduleEtag()).toBe('v2');

    // A poll GET started after the save is adopted normally.
    expect(setScheduleEtag('v3', { startedAt: Date.now() + 5_000 })).toBe(true);
    expect(getScheduleEtag()).toBe('v3');

    // A legacy call without startedAt (bootstrap paths) is unrestricted.
    expect(setScheduleEtag('v4')).toBe(true);
    expect(getScheduleEtag()).toBe('v4');
  });

  it('reports save-in-flight only while the PUT is pending', async () => {
    let resolvePut: (v: unknown) => void;
    (globalThis.fetch as any)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: () => Promise.resolve({ Jan: [] }),
        headers: { get: (h: string) => (h === 'etag' ? 'v1' : null) },
      })
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePut = resolve; }));
    const { getSchedule, updateSchedule, isScheduleSaveInFlight } = await import('../../api/client');
    await getSchedule();
    expect(isScheduleSaveInFlight()).toBe(false);
    const put = updateSchedule({ Jan: [{ day: 1, trail_id: 'trail-1' }] });
    expect(isScheduleSaveInFlight()).toBe(true);
    resolvePut!({
      ok: true, status: 200,
      json: () => Promise.resolve({ success: true, etag: 'v2' }),
      headers: { get: () => null },
    });
    await put;
    expect(isScheduleSaveInFlight()).toBe(false);
  });

  it('joins a concurrent identical save instead of racing it (false "Save failed" fix)', async () => {
    let resolvePut: (v: unknown) => void;
    (globalThis.fetch as any)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: () => Promise.resolve({ Jan: [] }),
        headers: { get: (h: string) => (h === 'etag' ? 'v1' : null) },
      })
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePut = resolve; }));
    const { getSchedule, updateSchedule, getScheduleEtag } = await import('../../api/client');
    await getSchedule();

    // Same snapshot from two paths (leader PUT + debounced autosave):
    // the second call must JOIN the in-flight PUT, not race it with the
    // same If-Match (the loser of that race used to 412 despite the data
    // having saved - the user-visible false failure).
    const payload = { Jan: [{ day: 1, trail_id: 'trail-1' }] };
    const a = updateSchedule(payload);
    const b = updateSchedule(JSON.parse(JSON.stringify(payload)));

    expect(globalThis.fetch).toHaveBeenCalledTimes(2); // GET + exactly ONE PUT

    resolvePut!({
      ok: true, status: 200,
      json: () => Promise.resolve({ success: true, etag: 'v2' }),
      headers: { get: () => null },
    });
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toMatchObject({ success: true, etag: 'v2' });
    expect(rb).toBe(ra);
    expect(getScheduleEtag()).toBe('v2');
  });

  it('queues a different payload behind the in-flight save and sends the refreshed If-Match', async () => {
    let resolve1: (v: unknown) => void;
    let resolve2: (v: unknown) => void;
    (globalThis.fetch as any)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: () => Promise.resolve({ Jan: [] }),
        headers: { get: (h: string) => (h === 'etag' ? 'v1' : null) },
      })
      .mockImplementationOnce(() => new Promise((resolve) => { resolve1 = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolve2 = resolve; }));
    const { getSchedule, updateSchedule, getScheduleEtag } = await import('../../api/client');
    await getSchedule();

    const a = updateSchedule({ Jan: [{ day: 1, trail_id: 'trail-1' }] });
    const b = updateSchedule({ Jan: [{ day: 2, trail_id: 'trail-2' }] });
    // second, DIFFERENT payload is queued, not fired with a stale If-Match
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);

    resolve1!({
      ok: true, status: 200,
      json: () => Promise.resolve({ success: true, etag: 'v2' }),
      headers: { get: () => null },
    });
    await a;
    await new Promise((r) => setTimeout(r, 0)); // let the queued PUT start

    const put2 = (globalThis.fetch as any).mock.calls[2];
    expect(put2).toBeDefined();
    expect(put2[1].headers['If-Match']).toBe('v2'); // captured at send time

    resolve2!({
      ok: true, status: 200,
      json: () => Promise.resolve({ success: true, etag: 'v3' }),
      headers: { get: () => null },
    });
    await b;
    expect(getScheduleEtag()).toBe('v3');
  });

  it('getSchedule does not rewind the ETag when a save completed while it was in flight', async () => {
    let resolveStaleGet: (v: unknown) => void;
    let resolvePut: (v: unknown) => void;
    (globalThis.fetch as any)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: () => Promise.resolve({ Jan: [] }),
        headers: { get: (h: string) => (h === 'etag' ? 'v1' : null) },
      })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveStaleGet = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePut = resolve; }));
    const { getSchedule, updateSchedule, getScheduleEtag } = await import('../../api/client');
    await getSchedule();

    const staleGet = getSchedule(); // served pre-save state once it resolves
    const put = updateSchedule({ Jan: [{ day: 1, trail_id: 'trail-1' }] });
    resolvePut!({
      ok: true, status: 200,
      json: () => Promise.resolve({ success: true, etag: 'v2' }),
      headers: { get: () => null },
    });
    await put;

    resolveStaleGet!({
      ok: true, status: 200,
      json: () => Promise.resolve({ Feb: [] }),
      headers: { get: (h: string) => (h === 'etag' ? 'v1' : null) },
    });
    const data = await staleGet;
    expect(data).toEqual({ Feb: [] }); // payload still returned to the caller
    expect(getScheduleEtag()).toBe('v2'); // but the stale ETag was not adopted
  });
});

describe('getTrailDetails', () => {
  it('returns trail details', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ 'trail-1': { fullDescription: 'Test' } }),
      headers: { get: () => null },
      status: 200,
    });
    const { getTrailDetails } = await import('../../api/client');
    const details = await getTrailDetails();
    expect(details).toHaveProperty('trail-1');
  });
});

describe('getLookup', () => {
  it('returns lookup data', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ lookup: {} }),
      headers: { get: () => null },
      status: 200,
    });
    const { getLookup } = await import('../../api/client');
    const lookup = await getLookup();
    expect(lookup).toHaveProperty('lookup');
  });
});

describe('ensureScheduleWritable', () => {
  it('returns null on failure', async () => {
    (globalThis.fetch as any).mockRejectedValue(new Error('Failed'));
    const { ensureScheduleWritable } = await import('../../api/client');
    const result = await ensureScheduleWritable();
    expect(result).toBeNull();
  });
});

describe('exportDataZip', () => {
  it('returns blob', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(new Blob(['zip'])),
      status: 200,
    });
    const { exportDataZip } = await import('../../api/client');
    const result = await exportDataZip();
    expect(result).toBeInstanceOf(Blob);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/data/export-zip'),
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-API-Key': 'test-key' }),
      })
    );
  });
});

describe('exportChangesZipParts', () => {
  it('walks the parts and returns blob/part/parts per part', async () => {
    const partRes = (part: number, parts: number) => ({
      ok: true,
      blob: () => Promise.resolve(new Blob([`part${part}`])),
      headers: {
        get: (h: string) =>
          h === 'x-changes-part' ? String(part) : h === 'x-changes-parts' ? String(parts) : null,
      },
      status: 200,
    });
    (globalThis.fetch as any)
      .mockResolvedValueOnce(partRes(1, 2))
      .mockResolvedValueOnce(partRes(2, 2));
    const { exportChangesZipParts } = await import('../../api/client');
    const parts = await exportChangesZipParts(7, 90);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({ part: 1, parts: 2 });
    expect(parts[1]).toMatchObject({ part: 2, parts: 2 });
    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('/api/data/export-changes-zip?days=7&split=90&part=1'),
      expect.objectContaining({ headers: expect.objectContaining({ 'X-API-Key': 'test-key' }) })
    );
    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('part=2'),
      expect.anything()
    );
  });
});

describe('getScheduleHistory', () => {
  it('returns schedule history', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ history: [] }),
      headers: { get: () => null },
      status: 200,
    });
    const { getScheduleHistory } = await import('../../api/client');
    const history = await getScheduleHistory();
    expect(history).toHaveProperty('history');
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/schedule/history'),
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-API-Key': 'test-key' }),
      })
    );
  });
});

describe('restoreSchedule', () => {
  it('sends POST request with timestamp', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { restoreSchedule } = await import('../../api/client');
    await restoreSchedule('2024-01-01');
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/schedule/history/restore'),
      expect.objectContaining({ method: 'POST' })
    );
  });
});

describe('reloadSchedule', () => {
  it('sends POST request', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { reloadSchedule } = await import('../../api/client');
    await reloadSchedule();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/schedule/reload'),
      expect.objectContaining({ method: 'POST' })
    );
  });
});

describe('uploadGpxFile', () => {
  it('sends POST request with FormData', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { uploadGpxFile } = await import('../../api/client');
    const file = new File(['test'], 'test.gpx', { type: 'application/gpx+xml' });
    await uploadGpxFile('trail-1', file);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/trails/gpx/trail-1'),
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('appends ?force=true only when the duplicate override is confirmed', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { uploadGpxFile } = await import('../../api/client');
    const file = new File(['test'], 'test.gpx', { type: 'application/gpx+xml' });
    await uploadGpxFile('trail-1', file, { force: true });
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      expect.stringContaining('/api/trails/gpx/trail-1?force=true'),
      expect.objectContaining({ method: 'POST' })
    );
    await uploadGpxFile('trail-1', file);
    const plainUrl = (globalThis.fetch as any).mock.calls.at(-1)[0];
    expect(plainUrl).not.toContain('force=');
  });
});

describe('importDataZip', () => {
  it('sends POST request with FormData', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { importDataZip } = await import('../../api/client');
    const file = new File(['test'], 'test.zip', { type: 'application/zip' });
    await importDataZip(file);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/data/import-zip'),
      expect.objectContaining({ method: 'POST' })
    );
  });
});

describe('updateTrailDetail', () => {
  it('sends PUT request with detail data', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { updateTrailDetail } = await import('../../api/client');
    await updateTrailDetail('trail-1', { fullDescription: 'Updated' });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/trails/details/trail-1'),
      expect.objectContaining({ method: 'PUT' })
    );
  });
});

describe('api key header', () => {
  it('sends X-API-Key from localStorage on mutating requests', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { updateTrail } = await import('../../api/client');
    await updateTrail({ id: 'trail-1', name: 'Updated' });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'http://test.local/api/trails/trail-1',
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ 'X-API-Key': 'test-key' }),
        body: JSON.stringify({ id: 'trail-1', name: 'Updated' }),
      })
    );
  });

  it('sends an empty X-API-Key when no key is stored', async () => {
    (localStorage.getItem as any).mockReturnValue(null);
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
      headers: { get: () => null },
      status: 200,
    });
    const { updateTrail } = await import('../../api/client');
    await updateTrail({ id: 'trail-1' });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/trails/trail-1'),
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-API-Key': '' }),
      })
    );
  });
});

describe('verifyAdminKey', () => {
  it('returns valid for a 204 response', async () => {
    (globalThis.fetch as any).mockResolvedValue({ status: 204 });
    const { verifyAdminKey } = await import('../../api/client');
    const result = await verifyAdminKey('good-key');
    expect(result).toEqual({ valid: true });
    expect(globalThis.fetch).toHaveBeenCalledWith('http://test.local/api/auth/verify', {
      headers: { 'X-API-Key': 'good-key' },
    });
  });

  it('returns invalid for a 401 response', async () => {
    (globalThis.fetch as any).mockResolvedValue({ status: 401 });
    const { verifyAdminKey } = await import('../../api/client');
    await expect(verifyAdminKey('bad-key')).resolves.toEqual({ valid: false, reason: 'invalid' });
  });

  it('returns a network error without throwing', async () => {
    (globalThis.fetch as any).mockRejectedValue(new Error('offline'));
    const { verifyAdminKey } = await import('../../api/client');
    await expect(verifyAdminKey('good-key')).resolves.toEqual({
      valid: false,
      reason: 'network',
      error: 'Unable to reach the server.',
    });
  });
});

describe('request error handling', () => {
  it('throws generic error when JSON parse fails', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.reject(new Error('Server error')),
    });
    const { getTrails } = await import('../../api/client');
    await expect(getTrails()).rejects.toThrow('Request failed');
  });

  it('handles nested error message format', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: false,
      status: 403,
      json: () => Promise.resolve({ success: false, error: { message: 'Unauthorized' } }),
    });
    const { getTrails } = await import('../../api/client');
    await expect(getTrails()).rejects.toThrow('Unauthorized');
  });
});
