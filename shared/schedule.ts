// Shared schedule/month helpers. Pure functions, no I/O.
// Shared between the client (Vite/Vitest) and the server (compiled to JS in this
// directory by scripts/compile-shared.js; imported as '@shared/schedule.js').

export const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export const MONTH_FULL = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const YEAR_MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Resolve a schedule month key (legacy month name, abbr, or YYYY-MM) to a
 * canonical "YYYY-MM" string. Month names/abbrs resolve in `defaultYear`.
 */
export function resolveScheduleMonthKey(key: string, defaultYear: number = new Date().getFullYear()): string | null {
  if (typeof key !== 'string') return null;
  const trimmed = key.trim();
  if (YEAR_MONTH_KEY.test(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  const abbrIdx = MONTH_ABBR.findIndex(m => m.toLowerCase() === lower);
  if (abbrIdx >= 0) return `${defaultYear}-${String(abbrIdx + 1).padStart(2, '0')}`;
  const fullIdx = MONTH_FULL.findIndex(m => m.toLowerCase() === lower);
  if (fullIdx >= 0) return `${defaultYear}-${String(fullIdx + 1).padStart(2, '0')}`;
  return null;
}

/**
 * Normalize early_start value for backward compatibility.
 * true → -30 (30m early), false/null/undefined → 0, number → as-is.
 */
export function normalizeStartOffset(earlyStart: unknown): number {
  if (earlyStart === true) return -30;
  if (earlyStart === false || earlyStart == null) return 0;
  return Number(earlyStart) || 0;
}

/** Total number of entries across all months in a schedule object. */
export function countScheduleEntries(schedule: unknown): number {
  if (!schedule || typeof schedule !== 'object') return 0;
  return Object.values(schedule as Record<string, unknown>).reduce<number>(
    (sum, entries) => sum + (Array.isArray(entries) ? entries.length : 0),
    0,
  );
}
