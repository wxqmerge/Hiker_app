const START_HOUR = 8;
const START_MINUTE = 30;

import { getMinSpeedMph, getMaxSpeedMph } from './config';
import { normalizeStartOffset } from '../../shared/schedule';

// Re-exported for backwards compatibility (tests, hooks, scheduleFormat).
export { normalizeStartOffset };

export const DEFAULT_START_MINUTES = START_HOUR * 60 + START_MINUTE;

export const START_OFFSET_OPTIONS = [
  { value: 0, label: '8:30 AM' },
  { value: -30, label: '8:00 AM (30m early)' },
  { value: -60, label: '7:30 AM (60m early)' },
  { value: -90, label: '7:00 AM (90m early)' },
  { value: 30, label: '9:00 AM (30m late)' },
];

/**
 * Single source of truth for early/late start badges.
 * @returns {{ offset: number, label: string, shortLabel: string, className: string }|null}
 *   `label` is the badge form ("8:00 AM (30m early)"), `shortLabel` the
 *   report form ("30m early"). Null for on-time starts.
 */
export function formatStartOffset(earlyStart) {
  const offset = normalizeStartOffset(earlyStart);
  if (offset === 0) return null;
  const opt = START_OFFSET_OPTIONS.find((o) => o.value === offset);
  return {
    offset,
    label: opt ? opt.label : `${offset > 0 ? '+' : ''}${offset}m`,
    shortLabel: offset < 0 ? `${Math.abs(offset)}m early` : `${offset}m late`,
    className: offset > 0 ? 'bg-green-700' : 'bg-orange-500',
  };
}

export function getEtcBounds(distance) {
  const dist = Math.max(distance || 0, 0);
  // Normalize in case a group's config has min/max swapped: slow is always
  // the lower speed (longer bound), fast the higher (shorter bound).
  const slow = Math.min(getMinSpeedMph(), getMaxSpeedMph());
  const fast = Math.max(getMinSpeedMph(), getMaxSpeedMph());
  return {
    minMinutes: (dist / fast) * 60,
    maxMinutes: (dist / slow) * 60,
  };
}

export function clampHikeMinutes(distance, durationMinutes) {
  const { minMinutes, maxMinutes } = getEtcBounds(distance);
  const gpxMinutes = durationMinutes || 0;
  if (gpxMinutes <= 0) return { minutes: minMinutes, source: 'min' };
  if (gpxMinutes < minMinutes) return { minutes: minMinutes, source: 'min' };
  if (gpxMinutes > maxMinutes) return { minutes: maxMinutes, source: 'max' };
  return { minutes: gpxMinutes, source: 'gpx' };
}

/**
 * Extract start offset (minutes from 8:30) from a hike name string.
 * Handles: "(Early Start)" → -30, "(Late Start)" → +30,
 *         "(30m early)" → -30, "(60m late)" → +60, etc.
 * Returns 0 if no start marker found.
 */
export function extractStartOffset(hikeName) {
  if (!hikeName) return 0;
  const s = hikeName.toLowerCase();
  if (/\(early start\)/.test(s)) return -30;
  if (/\(late start\)/.test(s)) return 30;
  const m = s.match(/\((\d+)m\s+(early|late)\)/);
  if (m) return m[2] === 'early' ? -parseInt(m[1], 10) : parseInt(m[1], 10);
  return 0;
}

export function calculateETC(distance, range, earlyStart, durationMinutes) {
  const travel = Math.max(range || 0, 0);
  const offset = normalizeStartOffset(earlyStart);
  const startTotal = START_HOUR * 60 + START_MINUTE + offset;
  const { minutes: hikeMinutes } = clampHikeMinutes(distance, durationMinutes);

  const totalMinutes = Math.round(startTotal + hikeMinutes + travel * 2);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  const ampm = hours >= 12 ? 'PM' : 'AM';
  const displayHours = hours % 12 || 12;
  return `${displayHours}:${String(mins).padStart(2, '0')} ${ampm}`;
}

/**
 * ETC for a trail as scheduled on a hike card/banner: the longest route
 * variant sets distance, range ×2 is the round-trip drive time, and
 * earlyStart shifts the 8:30 base (see calculateETC).
 */
export function getTrailEtc(trail, earlyStart) {
  return calculateETC(Math.max(trail.distance, trail.distanceExtended || 0), trail.range, earlyStart, trail.durationMinutes);
}

/**
 * Tide lookup parameters for a scheduled hike: when it starts and how long
 * the hike itself takes (drive time excluded — the tide question is about
 * the trailhead). Callers pass this to io.js; io.js must not import config.
 */
export function tideInfoForEntry(trail, earlyStart) {
  const distance = Math.max(trail?.distance || 0, trail?.distanceExtended || 0);
  return {
    startMinutes: DEFAULT_START_MINUTES + normalizeStartOffset(earlyStart),
    hikeMinutes: clampHikeMinutes(distance, trail?.durationMinutes).minutes,
  };
}
