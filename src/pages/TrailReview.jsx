import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTrails } from '../hooks/useTrails';
import { getTrailSnapshotIds } from '../api/client';
import { getApiBase } from '../utils/url.js';
import { buildTrailLineParts } from '../utils/formatTrail';
import LoadingSpinner from '../components/LoadingSpinner';

// GPS Review: every trail sorted by its LONG name (fullName), each showing the
// description next to the baked map+elevation snapshot. Purpose: walk the whole
// database and verify each GPS track actually matches what the description says.
// Trails without a baked snapshot are listed too (marked), so coverage gaps are
// visible at a glance.

const ATTR = 'Map data © OpenStreetMap contributors, SRTM | Map rendering © OpenTopoMap (CC-BY-SA)';

function fullNameOf(trail) {
  return (trail.fullName || trail.name || trail.id || '').trim();
}

function ReviewCard({ trail, hasSnapshot, isCurrent, cardRef }) {
  const { trailDetails } = useTrails();
  const { distanceText, elevationText } = buildTrailLineParts(trail);
  const desc = trailDetails[trail.id]?.fullDescription?.trim();
  const imgSrc = `${getApiBase()}/api/trails/${trail.id}/snapshot`;

  return (
    <div
      ref={cardRef}
      className={`border rounded-lg bg-white p-4 md:p-5 scroll-mt-24 ${isCurrent ? 'border-green-500 ring-2 ring-green-300' : 'border-gray-200'}`}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Link to={`/trail/${trail.id}`} className="text-lg font-bold text-gray-900 hover:underline">
          {fullNameOf(trail)}
        </Link>
        <span className="text-sm text-gray-500">
          [{trail.difficulty}] {distanceText} / {elevationText}
        </span>
      </div>

      {desc ? (
        <p className="mt-2 text-base leading-relaxed text-gray-800 whitespace-pre-line">{desc}</p>
      ) : (
        <p className="mt-2 text-sm italic text-gray-400">No description on record.</p>
      )}

      {hasSnapshot ? (
        <figure className="mt-3">
          <a href={imgSrc} target="_blank" rel="noopener noreferrer" title="Open full-size snapshot">
            <img
              src={imgSrc}
              alt={`Map and elevation snapshot for ${fullNameOf(trail)}`}
              loading="lazy"
              className="w-full rounded border border-gray-200 hover:opacity-95"
            />
          </a>
          <figcaption className="mt-1 text-xs text-gray-400">{ATTR}</figcaption>
        </figure>
      ) : (
        <p className="mt-3 text-sm text-gray-400">No map snapshot baked yet.</p>
      )}
    </div>
  );
}

export default function TrailReview() {
  const { trails, loading } = useTrails();
  const [snapshotIds, setSnapshotIds] = useState([]);
  const [onlyWithSnapshots, setOnlyWithSnapshots] = useState(false);
  const [currentIdx, setCurrentIdx] = useState(0);
  const cardRefs = useRef([]);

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

  // Derived (not synced via effect): keep the highlight in range when the
  // filter shrinks the list.
  const idx = Math.min(currentIdx, Math.max(0, sorted.length - 1));

  // <- / -> walk the list; never steal keys from form fields or modified chords.
  const step = useCallback((delta) => {
    setCurrentIdx(Math.min(sorted.length - 1, Math.max(0, idx + delta)));
  }, [idx, sorted.length]);

  // Scroll to the card when navigation moves it (prev-idx guard: no scroll on
  // mount, StrictMode double-effect safe).
  const prevIdx = useRef(idx);
  useEffect(() => {
    if (prevIdx.current === idx) return;
    prevIdx.current = idx;
    cardRefs.current[idx]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [idx]);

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

  return (
    <div className="max-w-3xl mx-auto px-4 py-6 text-gray-900">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-2xl md:text-3xl font-bold">GPS Review</h1>
        <span className="text-sm text-gray-500">
          {trails?.length || 0} trails · {withSnapshots} with snapshots
        </span>
      </div>
      <p className="mt-1 text-sm text-gray-500">
        Sorted by long name. Check that each map matches its description.
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-4">
        <label className="inline-flex items-center gap-2 text-sm text-gray-700">
          <input
            type="checkbox"
            checked={onlyWithSnapshots}
            onChange={(e) => setOnlyWithSnapshots(e.target.checked)}
            className="h-4 w-4 rounded border-gray-300"
          />
          Only trails with snapshots
        </label>
        {sorted.length > 0 && (
          <span className="text-sm text-gray-500" aria-live="polite">
            {idx + 1} / {sorted.length} &nbsp;(<kbd className="px-1 border border-gray-300 rounded text-xs">&#8592;</kbd>&#8202;<kbd className="px-1 border border-gray-300 rounded text-xs">&#8594;</kbd> to move)
          </span>
        )}
      </div>

      <div className="mt-4 space-y-4">
        {sorted.length === 0 ? (
          <p className="text-gray-600">No trails to review.</p>
        ) : (
          sorted.map((trail, i) => (
            <ReviewCard
              key={trail.id}
              trail={trail}
              hasSnapshot={snapshotIds.includes(trail.id)}
              isCurrent={i === idx}
              cardRef={(el) => { cardRefs.current[i] = el; }}
            />
          ))
        )}
      </div>
    </div>
  );
}