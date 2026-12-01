import { DAY_NAMES, MONTH_ABBR } from '../utils/constants';
import { getTrailName } from '../utils/data';
import { getDayEntries, setDayEntry, clearDayEntry } from '../utils/scheduleFormat';
import { getMonthKey, createDate } from '../utils/dateUtils';

/**
 * Shared drag-and-drop swap logic for ScheduleBuilder and Calendar.
 * @param {Object} deps
 * @param {Object} deps.scheduleStore
 * @param {number} deps.selectedMonth
 * @param {number} deps.year
 * @param {Object} deps.dragData
 * @param {Function} deps.setDragData
 * @param {Object} deps.pendingSwap
 * @param {Function} deps.setPendingSwap
 * @param {Function} deps.findTrailById
 * @param {Object} deps.trailIndexToId
 * @param {Function} deps.updateScheduleFn - (monthKey, updater) => void|Promise
 * @param {boolean} [deps.hasApiKey] - If true, gates operations behind API key check
 *
 * Moves may cross months (the Move dialog offers the whole quarter); drags are
 * always inside the viewed month. A move's endpoints are therefore resolved as
 * { month, year } with the viewed month as fallback: source comes from
 * `source.sourceMonth`/`source.sourceYear`, target from the trailing args.
 */
export function useScheduleDragDrop({
  scheduleStore,
  selectedMonth,
  year,
  dragData,
  setDragData,
  pendingSwap,
  setPendingSwap,
  findTrailById,
  trailIndexToId,
  updateScheduleFn,
  hasApiKey,
}) {
  const confirmSwap = () => {
    if (!pendingSwap) return;
    const { duplicate, sourceDay, sourceSlot, targetDay, targetSlot, targetEntry, trailId, earlyStart, leader: swapLeader } = pendingSwap;
    const srcKey = getMonthKey(pendingSwap.sourceYear ?? year, pendingSwap.sourceMonth ?? selectedMonth);
    const dstKey = getMonthKey(pendingSwap.targetYear ?? year, pendingSwap.targetMonth ?? selectedMonth);

    const swapBack = (data) => setDayEntry(data, sourceDay, sourceSlot, {
      trail_id: targetEntry.trail_id,
      early_start: targetEntry.early_start,
      leader: targetEntry.leader || '',
    });

    if (srcKey === dstKey) {
      updateScheduleFn(dstKey, prev => {
        let next = prev;
        const isSwap = !duplicate && sourceDay !== null && sourceDay !== undefined;
        if (isSwap) {
          next = setDayEntry(next, targetDay, targetSlot, { trail_id: trailId, early_start: earlyStart, leader: swapLeader });
          next = swapBack(next);
        } else {
          // Replace semantics (duplicate copy, or drag from the Available list):
          // there is no real source slot, so the occupant is removed. The slot
          // keeps its leader and start time - changing the HIKE does not change
          // who is leading it.
          next = setDayEntry(next, targetDay, targetSlot, {
            trail_id: trailId,
            early_start: targetEntry.early_start || false,
            leader: targetEntry.leader || '',
          });
        }
        return next;
      });
    } else {
      // Cross-month: one write per month key. The swap-back lands in the
      // source's own month, so no hike silently changes months beyond the swap.
      const isSwap = !duplicate && sourceDay !== null && sourceDay !== undefined;
      updateScheduleFn(dstKey, prev => setDayEntry(prev, targetDay, targetSlot, isSwap
        ? { trail_id: trailId, early_start: earlyStart, leader: swapLeader }
        : {
          trail_id: trailId,
          early_start: targetEntry.early_start || false,
          leader: targetEntry.leader || '',
        }));
      if (isSwap) updateScheduleFn(srcKey, prev => swapBack(prev));
    }
    setPendingSwap(null);
  };

  const cancelSwap = () => {
    setPendingSwap(null);
  };

  const performMove = (source, targetDay, targetSlot, duplicate = false, targetMonth = null, targetYear = null) => {
    if (hasApiKey === false) return false;

    const { hikeIndex, sourceDay, sourceSlot, trailId: sourceTrailId, earlyStart: sourceEarlyStart, leader: sourceLeader } = source;
    const trailId = sourceTrailId || trailIndexToId[hikeIndex];

    const src = { month: source.sourceMonth ?? selectedMonth, year: source.sourceYear ?? year };
    const dst = { month: targetMonth ?? selectedMonth, year: targetYear ?? year };
    const srcKey = getMonthKey(src.year, src.month);
    const dstKey = getMonthKey(dst.year, dst.month);

    if (!duplicate && srcKey === dstKey && sourceDay === targetDay && sourceSlot === targetSlot) return false;
    if (!trailId) return false;

    const targetEntries = getDayEntries(scheduleStore[dstKey] || {}, targetDay);
    const targetEntry = targetEntries[targetSlot] || { trail_id: null, early_start: false, leader: '' };
    const hasSource = sourceDay !== null && sourceDay !== undefined;
    const sourceEntries = hasSource ? getDayEntries(scheduleStore[srcKey] || {}, sourceDay) : [];
    const sourceEntry = sourceEntries[sourceSlot] || null;

    // Overwriting an occupied slot always needs confirmation: real swap when a
    // source slot exists, replace (occupant removed) for Available-list drags
    // and duplicate copies.
    if (targetEntry && targetEntry.trail_id) {
      const sourceTrail = findTrailById(trailId);
      const targetTrail = findTrailById(targetEntry.trail_id);
      const sourceTrailName = sourceTrail ? getTrailName(sourceTrail) : trailId;
      const targetTrailName = targetTrail ? getTrailName(targetTrail) : targetEntry.trail_id;
      // Months are spelled out because a Move can cross months.
      const dayLabel = ({ day }, { month, year: y }) =>
        `${DAY_NAMES[createDate(y, month, day).getDay()]} ${day} ${MONTH_ABBR[month]}`;
      const sourceDayLabel = hasSource
        ? dayLabel({ day: sourceDay }, src)
        : 'Available Hikes';
      const targetDayLabel = dayLabel({ day: targetDay }, dst);

      setPendingSwap({
        sourceTrailName,
        targetTrailName,
        sourceDayLabel,
        targetDayLabel,
        sourceDay,
        sourceSlot,
        sourceMonth: src.month,
        sourceYear: src.year,
        targetDay,
        targetSlot,
        targetMonth: dst.month,
        targetYear: dst.year,
        sourceEntry,
        targetEntry,
        trailId,
        hasSource,
        duplicate,
        earlyStart: sourceEarlyStart !== undefined ? sourceEarlyStart : (hasSource ? sourceEntry?.early_start || false : false),
        leader: sourceLeader || (hasSource ? sourceEntry?.leader || '' : ''),
      });
      return true;
    }

    const earlyStart = sourceEarlyStart !== undefined ? sourceEarlyStart : (hasSource ? sourceEntry?.early_start || false : false);
    const leader = sourceLeader || (hasSource ? sourceEntry?.leader || '' : '');

    const place = (data) => setDayEntry(data, targetDay, targetSlot, { trail_id: trailId, early_start: earlyStart, leader });
    if (srcKey === dstKey) {
      updateScheduleFn(srcKey, prev => {
        let next = prev;
        if (hasSource && !duplicate) {
          next = clearDayEntry(next, sourceDay, sourceSlot);
        }
        return place(next);
      });
    } else {
      if (hasSource && !duplicate) updateScheduleFn(srcKey, prev => clearDayEntry(prev, sourceDay, sourceSlot));
      updateScheduleFn(dstKey, place);
    }
    return true;
  };

  const handleDropOnDate = (targetDay, targetSlot) => {
    if (!dragData) return;
    if (performMove(dragData, targetDay, targetSlot)) {
      setDragData(null);
    }
  };

  const moveHike = (source, targetDay, targetSlot, target = null) => {
    performMove(
      source,
      targetDay,
      targetSlot,
      source?.duplicate || false,
      target?.month ?? null,
      target?.year ?? null,
    );
  };

  const handleDropOnAvailable = (sourceDay, sourceSlot) => {
    if (!dragData) return;
    if (hasApiKey === false) return;

    if (sourceDay === null || sourceDay === undefined) {
      setDragData(null);
      return;
    }

    updateScheduleFn(getMonthKey(year, selectedMonth), prev => clearDayEntry(prev, sourceDay, sourceSlot));
    setDragData(null);
  };

  const removeHike = (day, slotIdx) => {
    if (hasApiKey === false) return;
    updateScheduleFn(getMonthKey(year, selectedMonth), prev => clearDayEntry(prev, day, slotIdx));
  };

  return {
    confirmSwap,
    cancelSwap,
    handleDropOnDate,
    handleDropOnAvailable,
    removeHike,
    moveHike,
  };
}
