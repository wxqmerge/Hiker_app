import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTrails } from '../hooks/useTrails';
import { getTrailSnapshotIds } from '../api/client';
import { getApiBase } from '../utils/url.js';
import { buildTrailLineParts } from '../utils/formatTrail';
import LoadingSpinner from '../components/LoadingSpinner';

// GPS Review: ONE hike per page, every trail sorted by its LONG name (fullName),
// showing the description next to the baked map+elevation snapshot. Purpose:
// step through the whole database (<- / -> keys or the prev/next buttons) and
// verify each GPS track actually matches what the description says. Trails
// without a baked snapshot are included too (marked), so coverage gaps show.

const ATTR = 'Map data © OpenStreetMap contributors, SRTM | Map rendering © OpenTopoMap (CC-BY-SA)';

function fullNameOf(trail) {
  return (trail.fullName || trail.name || trail.id || '').trim();
}

function ReviewCard({ trail, hasSnapshot }) {
  const { trailDetails } = useTrails();
  const { distanceText, elevationText } = buildTrailLineParts(trail);
  const desc = trailDetails[trail.id]?.fullDescription?.trim();
  const imgSrc = `${getApiBase()}/api/trails/${encodeURIComponent(trail.id)}/snapshot`;

  return (
    <div className="border border-gray-200 rounded-lg bg-white p-4 md:p-6">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Link to={`/trail/${encodeURIComponent(trail.id)}`} className="text-xl md:text-2xl font-bold text-gray-900 hover:underline">
          {fullNameOf(trail)}
        </Link>
        <span className="text-sm text-gray-500">
          [{trail.difficulty}] {distanceText} / {elevationText}
        </span>
      </div>

      {desc ? (
        <p className="mt-3 text-base leading-relaxed text-gray-800 whitespace-pre-line">{desc}</p>
      ) : (
        <p className="mt-3 text-sm italic text-gray-400">No description on record.</p>
      )}

      {hasSnapshot ? (
        <figure className="mt-4">
          <a href={imgSrc} target="_blank" rel="noopener noreferrer" title="Open full-size snapshot">
            <img
              src={imgSrc}
              alt={`Map and elevation snapshot for ${fullNameOf(trail)}`}
              className="w-full rounded border border-gray-200 hover:opacity-95"
            />
          </a>
          <figcaption className="mt-1 text-xs text-gray-400">{ATTR}</figcaption>
        </figure>
      ) : (
        <div className="mt-4 text-sm text-gray-400">
          <p>No map snapshot baked yet.</p>
          {trail.hasGpx || trail.gpxFile ? (
            <p>GPX present{trail.gpxFile ? ` (${trail.gpxFile})` : ''}.</p>
          ) : (
            <p>No GPX file on record for this trail.</p>
          )}
        </div>
      )}
    </div>
  );
}

function NavButton({ label, onClick, disabled }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="px-3 py-1 rounded-lg border border-green-300 text-green-700 font-medium hover:bg-green-50 disabled:opacity-40 disabled:hover:bg-transparent transition-colors"
    >
      {label === 'Previous hike' ? '\u2039' : '\u203A'}
    </button>
  );
}

export default function TrailReview() {
  const { trails, loading } = useTrails();
  const [snapshotIds, setSnapshotIds] = useState([]);
  const [onlyWithSnapshots, setOnlyWithSnapshots] = useState(false);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    let cancelled = false;
    getTrailSnapshotIds()
      .then((ids) => { if (!cancelled) setSnapshotIds(ids); })
      // 404/offline: no gating - every trail renders, images just won't load.
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const sorted = useMemo(() => {
    const list = [...(trails || [])].sort((a, b) =>
      fullNameOf(a).localeCompare(fullNameOf(b), undefined, { sensitivity: 'base' }));
    return onlyWithSnapshots ? list.filter((t) => snapshotIds.includes(t.id)) : list;
  }, [trails, onlyWithSnapshots, snapshotIds]);

  // Deep link: ?trail=<id> (from a trail card's GPS glyph) pins the review to
  // that hike's page. Derived at render time - the param stays until released
  // by stepping or toggling the filter, so no setState-in-effect is needed.
  const deepLinkTarget = searchParams.get('trail');
  const deepIdx = deepLinkTarget ? sorted.findIndex((t) => t.id === deepLinkTarget) : -1;
  const pinned = deepLinkTarget !== null && deepIdx >= 0;

  // Derived (not synced via effect): keep the page in range when the filter
  // shrinks the list.
  const clamped = Math.min(currentIdx, Math.max(0, sorted.length - 1));
  const idx = pinned ? deepIdx : clamped;

  const releaseDeepLink = useCallback(() => {
    if (searchParams.get('trail') === null) return;
    const next = new URLSearchParams(searchParams);
    next.delete('trail');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const step = useCallback((delta) => {
    const base = pinned ? deepIdx : clamped;
    releaseDeepLink();
    setCurrentIdx(Math.min(sorted.length - 1, Math.max(0, base + delta)));
  }, [pinned, deepIdx, clamped, sorted.length, releaseDeepLink]);

  // One hike per page: reset to the top when the page flips (prev-idx guard:
  // no scroll on mount, StrictMode double-effect safe).
  const prevIdx = useRef(idx);
  useEffect(() => {
    if (prevIdx.current === idx) return;
    prevIdx.current = idx;
    window.scrollTo(0, 0);
  }, [idx]);

  // <- / -> flip pages; never steal keys from form fields or modified chords.
  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step]);

  if (loading) {
    return <LoadingSpinner message="Loading trails..." />;
  }

  const withSnapshots = (trails || []).filter((t) => snapshotIds.includes(t.id)).length;
  const current = sorted[idx];

  return (
    <div className="max-w-3xl mx-auto px-4 py-6 text-gray-900">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-2xl md:text-3xl font-bold">GPS Review</h1>
        <span className="text-sm text-gray-500">
          {trails?.length || 0} trails · {withSnapshots} with snapshots
        </span>
      </div>
      <p className="mt-1 text-sm text-gray-500">
        Sorted by long name, one hike per page. Check that each map matches its description.
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-4">
        <label className="inline-flex items-center gap-2 text-sm text-gray-700">
          <input
            type="checkbox"
            checked={onlyWithSnapshots}
            onChange={(e) => { setOnlyWithSnapshots(e.target.checked); releaseDeepLink(); }}
            className="h-4 w-4 rounded border-gray-300"
          />
          Only trails with snapshots
        </label>
        {sorted.length > 0 && (
          <span className="inline-flex items-center gap-2 text-sm text-gray-500">
            <NavButton label="Previous hike" onClick={() => step(-1)} disabled={idx === 0} />
            <span aria-live="polite">
              {idx + 1} / {sorted.length}
            </span>
            <NavButton label="Next hike" onClick={() => step(1)} disabled={idx === sorted.length - 1} />
            <span className="hidden sm:inline">
              (<kbd className="px-1 border border-gray-300 rounded text-xs">&#8592;</kbd>&#8202;<kbd className="px-1 border border-gray-300 rounded text-xs">&#8594;</kbd> or click)
            </span>
          </span>
        )}
      </div>

      <div className="mt-4">
        {!current ? (
          <p className="text-gray-600">No trails to review.</p>
        ) : (
          // key = trail id: a full remount per hike, so the fresh snapshot
          // image never inherits the previous trail's decoded frame.
          <ReviewCard key={current.id} trail={current} hasSnapshot={snapshotIds.includes(current.id)} />
        )}
      </div>
    </div>
  );
}