import { useState, useCallback, useRef, useEffect } from 'react';
import { getGpx } from '../api/client';
import { downloadBlob, openGoogleMapsTrailhead, sanitizeFilename, shareGpxFile, hasValidCoords } from '../utils/io';
import { getTrailName } from '../utils/data';
import { showToast } from './useToast';

export function useGpxActions(trail) {
  const [downloadingIds, setDownloadingIds] = useState(() => new Set());
  const timersRef = useRef(new Set());

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach(t => clearTimeout(t));
      timers.clear();
    };
  }, []);

  const isDownloading = useCallback(
    (trailId) => downloadingIds.has(trailId),
    [downloadingIds]
  );

  const downloadGpx = useCallback(async (trailId, trailName) => {
    if (!trailId || downloadingIds.has(trailId)) return;
    setDownloadingIds(prev => {
      const next = new Set(prev);
      next.add(trailId);
      return next;
    });
    try {
      const gpx = await getGpx(trailId);
      if (gpx) {
        // Android: blob-URL anchor clicks are silently ignored in installed
        // PWAs (and some Android browsers). The share sheet is the native
        // save/open path there — Save to Files, Drive, or a maps app.
        if (/android/i.test(navigator.userAgent)) {
          await shareGpxFile(gpx, trailName || 'route');
          return;
        }
        const safeName = sanitizeFilename(trailName || 'route');
        downloadBlob(gpx, `${safeName}.gpx`, 'application/gpx+xml');
      } else {
        // getGpx returns null only on 404 - the trail is flagged hasGpx but
        // this instance has no file/index entry (e.g. stale exported_data).
        showToast('No GPX file on this server for this trail.', 'error');
      }
    } catch (err) {
      console.error('[useGpxActions] download failed:', err);
    } finally {
      const timer = setTimeout(() => {
        timersRef.current.delete(timer);
        setDownloadingIds(prev => {
          const next = new Set(prev);
          next.delete(trailId);
          return next;
        });
      }, 1000);
      timersRef.current.add(timer);
    }
  }, [downloadingIds]);

  const openTrailhead = useCallback((trailObj) => {
    if (hasValidCoords(trailObj?.trailHeadLat, trailObj?.trailHeadLon)) {
      openGoogleMapsTrailhead(trailObj.trailHeadLat, trailObj.trailHeadLon);
    }
  }, []);

  const shareGpx = useCallback(async (trailId, trailName) => {
    if (!trailId) return;
    try {
      const gpx = await getGpx(trailId);
      if (gpx) {
        shareGpxFile(gpx, trailName || 'route');
      } else {
        showToast('No GPX file on this server for this trail.', 'error');
      }
    } catch (err) {
      console.error('[useGpxActions] share failed:', err);
    }
  }, []);

  if (trail) {
    const gpxDownloading = trail.id ? downloadingIds.has(trail.id) : false;
    return {
      gpxDownloading,
      handleGpxDownload: async (e) => {
        if (e) { e.preventDefault(); e.stopPropagation(); }
        await downloadGpx(trail.id, getTrailName(trail));
      },
      handleTrailhead: (e) => {
        if (e) { e.preventDefault(); e.stopPropagation(); }
        openTrailhead(trail);
      },
      handleGpxShare: async (e) => {
        if (e) { e.preventDefault(); e.stopPropagation(); }
        await shareGpx(trail.id, getTrailName(trail));
      },
    };
  }

  return {
    isDownloading,
    downloadGpx,
    openTrailhead,
    shareGpx,
  };
}
