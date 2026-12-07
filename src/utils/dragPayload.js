/**
 * HTML5 dragstart payload wiring for the schedule's draggable hike sources.
 *
 * A drag that never calls `dataTransfer.setData()` is an empty-payload
 * generic drag, and browsers react badly to those:
 * - Firefox cancels the drag outright (a dragstart without setData is
 *   treated as "no drag happened").
 * - Chromium/Brave keeps the drag but treats it as ambiguous; when the
 *   gesture starts on one of the card's `<a target="_blank">` links (links
 *   are natively draggable), the browser can fall back to a *link drag*:
 *   it draws its own "open in new tab/window" affordance (the small dashed
 *   badge with a + near the cursor) and can open the trail page on drop
 *   instead of letting the app's drop zones move the hike.
 *
 * Declaring `text/plain` (the trail id) + `effectAllowed = 'move'` makes
 * every drag unambiguously the app's: Firefox works, Chromium/Brave stop
 * guessing, and a drag dropped outside the page carries a meaningful
 * payload. Reads `e.dataTransfer` or `e.nativeEvent.dataTransfer` so it
 * works with React synthetic events and with jsdom test dispatches.
 */
export function setDragPayload(e, trailId) {
  const dataTransfer = e?.dataTransfer || e?.nativeEvent?.dataTransfer;
  if (!dataTransfer) return;
  dataTransfer.setData('text/plain', trailId || '');
  dataTransfer.effectAllowed = 'move';
}
