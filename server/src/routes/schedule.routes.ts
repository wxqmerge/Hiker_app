import { Router } from 'express';
import { getSchedule, updateSchedule, loadData, getScheduleHistory, restoreScheduleByTimestamp, getScheduleVersion } from '../services/dataService.js';
import { requireAdminKey } from '../middleware/auth.middleware.js';
import { ScheduleSchema, RestoreTimestampSchema } from '../middleware/validation.middleware.js';
import { withErrorTag } from '../middleware/error.middleware.js';
import fs from 'fs';
import path from 'path';
import { etagMatches } from '../utils/etagCompare.js';
import { DATA_DIR } from '../utils/paths.js';
import { getPublicConfig } from '../utils/publicConfig.js';
import { countScheduleEntries } from '../../../shared/schedule.js';

const router = Router();

// Serialize schedule mutations: the If-Match precondition check and the write
// must not interleave. Two PUTs arriving within milliseconds would otherwise
// both pass the version check (the first write hasn't landed yet), both 200 -
// last-write-wins with no 412 - and archive the pre-save state twice. Restore
// joins the chain because it overwrites the same file without a precondition.
let scheduleMutationChain: Promise<unknown> = Promise.resolve();
function withScheduleMutex<T>(fn: () => Promise<T>): Promise<T> {
  const run = scheduleMutationChain.then(fn, fn);
  // Keep the chain alive regardless of this call's outcome.
  scheduleMutationChain = run.then(() => undefined, () => undefined);
  return run;
}

router.get('/group', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  const { scheduleName, ...cfg } = getPublicConfig();
  res.json({
    name: scheduleName,
    ...cfg,
  });
});

router.post('/reload', requireAdminKey, withErrorTag('SCHEDULE')(async (_req, res) => {
  await loadData();
  const schedule = getSchedule();
  const hasHikes = countScheduleEntries(schedule);
  const message = hasHikes > 0
    ? 'Schedule and trail data reloaded from disk'
    : 'Schedule and trail data reloaded from disk — → use TSV import (Import Hike Tsv) or ScheduleBuilder to add hikes';
  res.json({ success: true, message });
}));

router.get('/', (req, res) => {
  // Always revalidate (ETag makes it cheap): never heuristic HTTP caching.
  res.set('Cache-Control', 'no-cache');
  const schedule = getSchedule();
  const version = getScheduleVersion();
  if (version && etagMatches(req.headers['if-none-match'] as string | undefined, version)) {
    return res.status(304).end();
  }
  if (version) {
    // RFC 7232: entity-tags must be quoted; strict clients reject raw hex.
    res.set('ETag', `"${version}"`);
  }
  res.json(schedule);
});

router.put('/', requireAdminKey, withErrorTag('SCHEDULE')(async (req, res) => {
  const result = ScheduleSchema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({ success: false, error: { message: 'Invalid schedule data', details: result.error.issues } });
  }
  const entryCount = countScheduleEntries(result.data);
  console.log('[SCHEDULE] PUT schedule -', entryCount, 'entries');

  // Precondition check + write run as one serialized unit (see mutex above).
  await withScheduleMutex(async () => {
    // Precondition: reject saves based on a stale view of the schedule so two
    // concurrent editors can't silently overwrite each other (lost update).
    const ifMatch = req.headers['if-match'];
    if (typeof ifMatch === 'string' && ifMatch.trim()) {
      const currentVersion = getScheduleVersion();
      if (!currentVersion) {
        // Fail open (write proceeds) so a corrupted schedule file stays recoverable,
        // but make the skipped precondition visible in logs.
        console.warn('[SCHEDULE] Cannot read current schedule version; If-Match precondition skipped');
      } else if (!etagMatches(ifMatch, currentVersion)) {
        console.warn('[SCHEDULE] 412 precondition failed - stale If-Match rejected');
        res.status(412).set('ETag', `"${currentVersion}"`).json({
          success: false,
          error: { message: 'Schedule changed on the server since it was loaded. Reload the latest schedule before saving.' },
        });
        return;
      }
    }

    const oldSchedule = getSchedule();
    const oldCount = countScheduleEntries(oldSchedule);
    console.log('[SCHEDULE] Previous:', oldCount, 'entries');
    if (entryCount === 0 && req.headers['x-confirm-empty'] !== 'true' && req.headers['x-confirm-empty'] !== '1') {
      console.warn('[SCHEDULE] Refusing to save empty schedule without confirmation');
      res.status(400).json({ success: false, error: { message: 'Refusing to save an empty schedule. Use an explicit clear action to confirm.' } });
      return;
    }
    await updateSchedule(result.data);
    const newVersion = getScheduleVersion();
    console.log('[SCHEDULE] Save complete, new version:', newVersion.substring(0, 8));
    res.json({ success: true, etag: `"${newVersion}"` });
  });
}));

router.get('/history', requireAdminKey, withErrorTag('SCHEDULE')(async (_req, res) => {
  const history = await getScheduleHistory();
  res.json(history);
}));

router.post('/history/restore', requireAdminKey, withErrorTag('SCHEDULE')(async (req, res) => {
  const result = RestoreTimestampSchema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({ success: false, error: { message: 'Invalid restore request' } });
  }
  // Joins the mutation mutex: restore overwrites the same file a PUT writes.
  const restored = await withScheduleMutex(() => restoreScheduleByTimestamp(result.data.timestamp));
  res.json({ success: true, schedule: restored, etag: `"${getScheduleVersion()}"` });
}));
 
router.post('/ensure-writable', requireAdminKey, withErrorTag('SCHEDULE')(async (_req, res) => {
  const dataDir = DATA_DIR;
  const files = await fs.promises.readdir(dataDir);
  const results: Array<{ file: string; success: boolean; error?: string }> = [];

  for (const file of files) {
    if (file === 'schedule_history') continue;
    const filePath = path.join(dataDir, file);
    try {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isDirectory()) {
        // 0o664: owner (deploy user) rw, group (www-data) rw, other r.
        // Matches deploy/update.sh permissions. Group ownership is set by the deploy script.
        await fs.promises.chmod(filePath, 0o664);
        results.push({ file, success: true });
      }
    } catch (error) {
      // Raw fs messages embed absolute server paths - log them, never send them.
      console.error(`[SCHEDULE] ensure-writable failed for ${file}:`, error);
      results.push({ file, success: false, error: 'could not check or set permissions' });
    }
  }

  res.json({ success: true, results });
}));

export { router };
