// Thin re-export shim: the canonical month helpers live in shared/schedule.ts
// (shared between the client and the server, imported at runtime as a relative
// path so the compiled dist resolves them without a bare '@shared' specifier).
export { MONTH_ABBR, resolveScheduleMonthKey } from '../../../shared/schedule.js';
