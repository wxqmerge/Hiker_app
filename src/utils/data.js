// Data utilities for trail lookup and manipulation
import { MONTH_ABBR } from './constants';

/**
 * Get the canonical display name for a trail.
 * Returns `fullName` if set, otherwise falls back to `name`.
 * @param {Object} trail - Trail object
 * @returns {string} - Display name
 */
export function getTrailName(trail) {
  return trail?.fullName || trail?.name || '';
}

/**
 * Wilderness predicate: a ◆ (U+25C6) in the display name marks a wilderness
 * trail (12-hiker limit). Single source of truth for filter, sort, report.
 * @param {Object} trail - Trail object
 * @returns {boolean}
 */
export function isWilderness(trail) {
  return getTrailName(trail).includes('\u25C6');
}

/**
 * Find a trail by ID with fallback matching strategies:
 * 1. Exact match
 * 2. Case-insensitive match
 * 3. Slug word matching (e.g. "mount-rainier" matches "Mount Rainier")
 * @param {Array} trails - Array of trail objects
 * @param {string} trailId - Trail ID to lookup
 * @returns {Object|null} - Trail object or null
 */
export function findTrailById(trails, trailId) {
  if (!trails || !trailId) return null;

  // Exact match
  const exact = trails.find(t => t.id === trailId);
  if (exact) return exact;

  // Case-insensitive match
  const lower = trailId.toLowerCase();
  const ciMatch = trails.find(t => t.id && t.id.toLowerCase() === lower);
  if (ciMatch) return ciMatch;

  // Slug word matching
  const slugWords = lower.split('-').filter(Boolean);
  if (slugWords.length > 1) {
    return trails.find(t => {
      const name = getTrailName(t).toLowerCase();
      return slugWords.every(w => name.includes(w));
    }) || null;
  }

  return null;
}

/**
 * Get the index of a trail by ID with fallback matching
 * @param {Array} trails - Array of trail objects
 * @param {string} trailId - Trail ID to lookup
 * @returns {number} - Index or -1
 */
export function findTrailIndexById(trails, trailId) {
  if (!trails || !trailId) return -1;

  let idx = trails.findIndex(t => t.id === trailId);
  if (idx >= 0) return idx;

  const lower = trailId.toLowerCase();
  idx = trails.findIndex(t => t.id && t.id.toLowerCase() === lower);
  return idx;
}

/**
 * Extract scored months from seasonal data
 * @param {Object} seasonal - Seasonal data object
 * @param {Object} opts - Options
 * @param {boolean} opts.sort - Sort by month order (default: true)
 * @param {boolean} opts.asIndices - Return 1-based month indices instead of abbreviations (default: false)
 * @returns {Array} - Array of month abbreviations or 1-based indices
 */
export function getScoredMonths(seasonal, { sort = true, asIndices = false } = {}) {
  if (!seasonal) return [];
  let months = Object.entries(seasonal)
    .filter(([k, v]) => typeof v === 'number' && v > 0 && MONTH_ABBR.indexOf(k) !== -1);
  if (sort) months.sort(([a], [b]) => MONTH_ABBR.indexOf(a) - MONTH_ABBR.indexOf(b));
  return asIndices
    ? months.map(([k]) => MONTH_ABBR.indexOf(k) + 1)
    : months.map(([k]) => k);
}

/**
 * Extract available months from seasonal data (1-based indices, backward compat)
 * @param {Object} seasonal - Seasonal data object
 * @returns {Array<number>} - Array of 1-based month indices
 */
export function getAvailableMonthsFromSeasonal(seasonal) {
  return getScoredMonths(seasonal, { asIndices: true });
}

/**
 * Rebuild the canonical month-abbrev keys of a seasonal object from a set of
 * checked 1-based months. The server's normalizeSeasonal ignores "availableMonths"
 * whenever month-abbrev keys exist, so month edits MUST rewrite the abbrev keys
 * themselves or they silently revert on reload. Values of months that stay in
 * the set are preserved; newly checked months get 1. The legacy "availableMonths"
 * side-key is dropped. Other keys (e.g. bestSeason) are untouched.
 * @param {Object} prevSeasonal - Existing seasonal object (may be null)
 * @param {Array<number>} monthIndices - 1-based month indices to keep
 * @returns {Object} - New seasonal object (input not mutated)
 */
export function seasonalFromMonthIndices(prevSeasonal, monthIndices) {
  const next = { ...(prevSeasonal || {}) };
  delete next.availableMonths;
  for (const abbr of MONTH_ABBR) delete next[abbr];
  for (const m of monthIndices || []) {
    const abbr = MONTH_ABBR[m - 1];
    if (!abbr) continue;
    const prevVal = Number((prevSeasonal || {})[abbr]);
    next[abbr] = prevVal > 0 ? prevVal : 1;
  }
  return next;
}

/**
 * Get trail details with fallback for ID mismatch
 * Handles cases like "360-rd" vs "360"
 * @param {Object} details - Trail details object
 * @param {string} trailId - Trail ID to lookup
 * @returns {Object|null} - Formatted details or null
 */
export function getTrailDetailsById(details, trailId) {
  if (!details || !trailId) return null;

  // Try exact match first (own-property only: 'constructor', '__proto__' etc.
  // must not resolve through the prototype chain).
  if (Object.prototype.hasOwnProperty.call(details, trailId) && details[trailId]) {
    return { [trailId]: details[trailId] };
  }

  // Fallback: trail ID with extra segment (e.g. "360-rd" -> look for "360")
  const segments = trailId.split('-');
  if (segments.length > 1) {
    const baseId = segments.slice(0, -1).join('-');
    if (Object.prototype.hasOwnProperty.call(details, baseId) && details[baseId]) {
      return { [trailId]: details[baseId] };
    }
  }

  return null;
}

/**
 * Monthly popularity array for a trail from a details map, or [] when absent.
 * Direct key access — no ID fallback. Callers needing the "360-rd" → "360"
 * fallback should resolve via getTrailDetailsById first and pass the mini-map.
 * @param {Object} details - Trail details map (or getTrailDetailsById mini-map)
 * @param {string} trailId - Trail ID key
 * @returns {Array} - Monthly popularity array (12 entries when populated)
 */
export function getMonthlyPopularity(details, trailId) {
  return details?.[trailId]?.popularity?.monthly || [];
}
