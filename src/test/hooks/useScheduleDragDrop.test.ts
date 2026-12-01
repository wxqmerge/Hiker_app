import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useScheduleDragDrop } from '../../hooks/useScheduleDragDrop';
import { getMonthKey } from '../../utils/dateUtils';

describe('useScheduleDragDrop', () => {
  const monthKey = getMonthKey(2024, 0);
  const otherMonthKey = getMonthKey(2024, 1);
  const scheduleStore = {
    [monthKey]: { 1: [{ trail_id: 'trail-1' }] },
  };

  const findTrailById = vi.fn((id) => {
    if (id === 'trail-1') return { id: 'trail-1', name: 'Trail One', fullName: 'Trail One Full' };
    if (id === 'trail-2') return { id: 'trail-2', name: 'Trail Two', fullName: 'Trail Two Full' };
    return null;
  });

  const updateScheduleFn = vi.fn((targetMonthKey, updater) => {
    if (typeof updater === 'function') {
      const current = scheduleStore[targetMonthKey] || {};
      const updated = updater(current);
      scheduleStore[targetMonthKey] = updated;
    }
  });

  const setDragData = vi.fn();
  const setPendingSwap = vi.fn();

  const trailIndexToId = { 0: 'trail-1', 1: 'trail-2' };

  const baseDeps = {
    scheduleStore,
    selectedMonth: 0,
    year: 2024,
    dragData: null,
    setDragData,
    pendingSwap: null,
    setPendingSwap,
    findTrailById,
    trailIndexToId,
    updateScheduleFn,
    hasApiKey: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    scheduleStore[monthKey] = { 1: [{ trail_id: 'trail-1' }] };
    delete scheduleStore[otherMonthKey];
  });

  it('returns expected functions', () => {
    const result = useScheduleDragDrop(baseDeps);
    expect(result).toHaveProperty('confirmSwap');
    expect(result).toHaveProperty('cancelSwap');
    expect(result).toHaveProperty('handleDropOnDate');
    expect(result).toHaveProperty('handleDropOnAvailable');
    expect(result).toHaveProperty('removeHike');
    expect(result).toHaveProperty('moveHike');
  });

  it('moveHike moves a scheduled hike to an empty slot', () => {
    const result = useScheduleDragDrop(baseDeps);
    result.moveHike({ hikeIndex: null, sourceDay: 1, sourceSlot: 0, trailId: 'trail-1', earlyStart: 0, leader: '' }, 5, 0);
    expect(updateScheduleFn).toHaveBeenCalled();
  });

  it('moveHike offers a swap when the target slot is occupied', () => {
    scheduleStore[monthKey] = { 1: [{ trail_id: 'trail-1' }], 8: [{ trail_id: 'trail-2' }] };
    const result = useScheduleDragDrop(baseDeps);
    result.moveHike({ hikeIndex: null, sourceDay: 1, sourceSlot: 0, trailId: 'trail-1', earlyStart: 0, leader: '' }, 8, 0);
    expect(setPendingSwap).toHaveBeenCalledTimes(1);
  });

  it('moveHike does nothing without API key', () => {
    const deps = { ...baseDeps, hasApiKey: false };
    const result = useScheduleDragDrop(deps);
    result.moveHike({ hikeIndex: null, sourceDay: 1, sourceSlot: 0, trailId: 'trail-1', earlyStart: 0, leader: '' }, 5, 0);
    expect(updateScheduleFn).not.toHaveBeenCalled();
  });

  it('cancelSwap clears pending swap', () => {
    const deps = { ...baseDeps, pendingSwap: { sourceDay: 1 } };
    const result = useScheduleDragDrop(deps);
    result.cancelSwap();
    expect(setPendingSwap).toHaveBeenCalledWith(null);
  });

  it('handleDropOnDate does nothing without dragData', () => {
    const result = useScheduleDragDrop(baseDeps);
    result.handleDropOnDate(5, 0);
    expect(updateScheduleFn).not.toHaveBeenCalled();
  });

  it('handleDropOnDate does nothing without API key', () => {
    const deps = { ...baseDeps, dragData: { hikeIndex: 0 }, hasApiKey: false };
    const result = useScheduleDragDrop(deps);
    result.handleDropOnDate(5, 0);
    expect(updateScheduleFn).not.toHaveBeenCalled();
  });

  it('handleDropOnDate drops on empty slot', () => {
    const deps = { ...baseDeps, dragData: { hikeIndex: 0, sourceDay: null, sourceSlot: null } };
    const result = useScheduleDragDrop(deps);
    result.handleDropOnDate(5, 0);
    expect(updateScheduleFn).toHaveBeenCalled();
  });

  it('handleDropOnDate offers swap when target has hike', () => {
    scheduleStore[monthKey] = { 1: [{ trail_id: 'trail-1' }], 8: [{ trail_id: 'trail-2' }] };
    const deps = { ...baseDeps, dragData: { hikeIndex: 0, sourceDay: 1, sourceSlot: 0 } };
    const result = useScheduleDragDrop(deps);
    result.handleDropOnDate(8, 0);
    expect(setPendingSwap).toHaveBeenCalledTimes(1);
    expect(setPendingSwap.mock.calls[0][0]).toHaveProperty('sourceTrailName');
    expect(setPendingSwap.mock.calls[0][0]).toHaveProperty('targetTrailName');
  });

  it('confirmSwap executes the swap', () => {
    scheduleStore[monthKey] = { 1: [{ trail_id: 'trail-1' }], 8: [{ trail_id: 'trail-2' }] };
    const pendingSwap = {
      sourceDay: 1,
      sourceSlot: 0,
      targetDay: 8,
      targetSlot: 0,
      targetEntry: { trail_id: 'trail-2' },
      trailId: 'trail-1',
      earlyStart: 0,
      leader: '',
    };
    const deps = { ...baseDeps, pendingSwap };
    const result = useScheduleDragDrop(deps);
    result.confirmSwap();
    expect(updateScheduleFn).toHaveBeenCalled();
    expect(setPendingSwap).toHaveBeenCalledWith(null);
  });

  it('removeHike removes a hike', () => {
    const result = useScheduleDragDrop(baseDeps);
    result.removeHike(1, 0);
    expect(updateScheduleFn).toHaveBeenCalled();
  });

  it('removeHike does nothing without API key', () => {
    const deps = { ...baseDeps, hasApiKey: false };
    const result = useScheduleDragDrop(deps);
    result.removeHike(1, 0);
    expect(updateScheduleFn).not.toHaveBeenCalled();
  });

  it('handleDropOnAvailable removes hike from slot', () => {
    const deps = { ...baseDeps, dragData: { hikeIndex: 0 } };
    const result = useScheduleDragDrop(deps);
    result.handleDropOnAvailable(1, 0);
    expect(updateScheduleFn).toHaveBeenCalled();
  });

  it('handleDropOnAvailable does nothing without dragData', () => {
    const result = useScheduleDragDrop(baseDeps);
    result.handleDropOnAvailable(1, 0);
    expect(updateScheduleFn).not.toHaveBeenCalled();
  });

  it('handleDropOnAvailable does nothing without API key', () => {
    const deps = { ...baseDeps, dragData: { hikeIndex: 0 }, hasApiKey: false };
    const result = useScheduleDragDrop(deps);
    result.handleDropOnAvailable(1, 0);
    expect(updateScheduleFn).not.toHaveBeenCalled();
  });

  it('normalizes object-shaped day entries when dropping on an empty slot', () => {
    scheduleStore[monthKey] = { 1: { trail_id: 'trail-1' } };
    const deps = { ...baseDeps, dragData: { hikeIndex: 1, sourceDay: null, sourceSlot: null } };
    const result = useScheduleDragDrop(deps);
    result.handleDropOnDate(8, 0);
    expect(scheduleStore[monthKey]['8']).toEqual([{ trail_id: 'trail-2', early_start: 0, leader: '' }]);
  });

  it('offers swap when target is object-shaped', () => {
    scheduleStore[monthKey] = { 1: { trail_id: 'trail-1' }, 8: { trail_id: 'trail-2' } };
    const deps = { ...baseDeps, dragData: { hikeIndex: 0, sourceDay: 1, sourceSlot: 0 } };
    const result = useScheduleDragDrop(deps);
    result.handleDropOnDate(8, 0);
    expect(setPendingSwap).toHaveBeenCalledTimes(1);
    expect(setPendingSwap.mock.calls[0][0].targetEntry).toEqual({ trail_id: 'trail-2', early_start: 0, leader: '' });
  });

  it('confirmSwap normalizes source and target to arrays', () => {
    scheduleStore[monthKey] = { 1: { trail_id: 'trail-1' }, 8: { trail_id: 'trail-2' } };
    const pendingSwap = {
      sourceDay: 1,
      sourceSlot: 0,
      targetDay: 8,
      targetSlot: 0,
      targetEntry: { trail_id: 'trail-2', early_start: 0, leader: '' },
      trailId: 'trail-1',
      earlyStart: 0,
      leader: '',
    };
    const deps = { ...baseDeps, pendingSwap };
    const result = useScheduleDragDrop(deps);
    result.confirmSwap();
    expect(scheduleStore[monthKey]['1']).toEqual([{ trail_id: 'trail-2', early_start: 0, leader: '' }]);
    expect(scheduleStore[monthKey]['8']).toEqual([{ trail_id: 'trail-1', early_start: 0, leader: '' }]);
  });

  it('confirmSwap without a real source slot replaces the target (nothing written back)', () => {
    scheduleStore[monthKey] = { 8: [{ trail_id: 'trail-2' }] };
    const pendingSwap = {
      duplicate: false,
      sourceDay: null,
      sourceSlot: null,
      targetDay: 8,
      targetSlot: 0,
      targetEntry: { trail_id: 'trail-2', early_start: 0, leader: '' },
      trailId: 'trail-1',
      earlyStart: 0,
      leader: '',
    };
    const deps = { ...baseDeps, pendingSwap };
    const result = useScheduleDragDrop(deps);
    result.confirmSwap();
    expect(scheduleStore[monthKey]['8']).toEqual([{ trail_id: 'trail-1', early_start: 0, leader: '' }]);
    expect(scheduleStore[monthKey]['1']).toBeUndefined();
  });

  it('duplicate copy onto an occupied slot asks for replace confirmation', () => {
    scheduleStore[monthKey] = { 1: [{ trail_id: 'trail-1' }], 8: [{ trail_id: 'trail-2' }] };
    const result = useScheduleDragDrop(baseDeps);
    result.moveHike({ hikeIndex: null, sourceDay: 1, sourceSlot: 0, trailId: 'trail-1', earlyStart: 0, leader: '', duplicate: true }, 8, 0);
    expect(setPendingSwap).toHaveBeenCalledTimes(1);
    expect(setPendingSwap.mock.calls[0][0].duplicate).toBe(true);
  });

  it('confirmSwap on a duplicate keeps the source and overwrites the target', () => {
    scheduleStore[monthKey] = { 1: [{ trail_id: 'trail-1' }], 8: [{ trail_id: 'trail-2' }] };
    const pendingSwap = {
      duplicate: true,
      sourceDay: 1,
      sourceSlot: 0,
      targetDay: 8,
      targetSlot: 0,
      targetEntry: { trail_id: 'trail-2', early_start: 0, leader: '' },
      trailId: 'trail-1',
      earlyStart: 0,
      leader: '',
    };
    const deps = { ...baseDeps, pendingSwap };
    const result = useScheduleDragDrop(deps);
    result.confirmSwap();
    // Source slot keeps its original (untouched) entry object.
    expect(scheduleStore[monthKey]['1']).toEqual([{ trail_id: 'trail-1' }]);
    expect(scheduleStore[monthKey]['8']).toEqual([{ trail_id: 'trail-1', early_start: 0, leader: '' }]);
  });

  it('REPLACE keeps the target slot\'s leader and start time (hike changes, leader stays)', () => {
    scheduleStore[monthKey] = { 8: [{ trail_id: 'trail-2', early_start: -30, leader: 'Marilyn Snook' }] };
    const pendingSwap = {
      duplicate: false,
      sourceDay: null, // drag from Available list -> replace
      sourceSlot: null,
      targetDay: 8,
      targetSlot: 0,
      targetEntry: { trail_id: 'trail-2', early_start: -30, leader: 'Marilyn Snook' },
      trailId: 'trail-1',
      earlyStart: false, // source-side values that must NOT win
      leader: '',
    };
    const deps = { ...baseDeps, pendingSwap };
    const result = useScheduleDragDrop(deps);
    result.confirmSwap();
    expect(scheduleStore[monthKey]['8']).toEqual([
      { trail_id: 'trail-1', early_start: -30, leader: 'Marilyn Snook' },
    ]);
  });

  it('real SWAP still moves leaders with their entries both ways', () => {
    scheduleStore[monthKey] = {
      1: [{ trail_id: 'trail-1', early_start: false, leader: 'Alice' }],
      8: [{ trail_id: 'trail-2', early_start: false, leader: 'Bob' }],
    };
    const pendingSwap = {
      duplicate: false,
      sourceDay: 1,
      sourceSlot: 0,
      targetDay: 8,
      targetSlot: 0,
      targetEntry: { trail_id: 'trail-2', early_start: false, leader: 'Bob' },
      trailId: 'trail-1',
      earlyStart: false,
      leader: 'Alice',
    };
    const deps = { ...baseDeps, pendingSwap };
    const result = useScheduleDragDrop(deps);
    result.confirmSwap();
    expect(scheduleStore[monthKey]['1'][0]).toMatchObject({ trail_id: 'trail-2', leader: 'Bob' });
    expect(scheduleStore[monthKey]['8'][0]).toMatchObject({ trail_id: 'trail-1', leader: 'Alice' });
  });

  it('removeHike normalizes object-shaped entries to empty arrays', () => {
    scheduleStore[monthKey] = { 1: { trail_id: 'trail-1' } };
    const result = useScheduleDragDrop(baseDeps);
    result.removeHike(1, 0);
    expect(scheduleStore[monthKey]['1']).toEqual([{ trail_id: null, early_start: 0, leader: '' }]);
  });

  it('moveHike writes to both months when the target is in another month of the quarter', () => {
    scheduleStore[otherMonthKey] = {};
    const result = useScheduleDragDrop(baseDeps);
    result.moveHike(
      { hikeIndex: null, sourceDay: 1, sourceSlot: 0, sourceMonth: 0, sourceYear: 2024, trailId: 'trail-1', earlyStart: 0, leader: 'Alice' },
      7, 0, { month: 1, year: 2024 },
    );
    expect(setPendingSwap).not.toHaveBeenCalled();
    expect(scheduleStore[monthKey]['1']).toEqual([{ trail_id: null, early_start: 0, leader: '' }]);
    expect(scheduleStore[otherMonthKey]['7']).toEqual([{ trail_id: 'trail-1', early_start: 0, leader: 'Alice' }]);
  });

  it('cross-month move onto an occupied slot confirms, and the swap-back stays in the source month', () => {
    scheduleStore[monthKey] = { 1: [{ trail_id: 'trail-1', early_start: false, leader: 'Alice' }] };
    scheduleStore[otherMonthKey] = { 7: [{ trail_id: 'trail-2', early_start: false, leader: 'Bob' }] };
    const result = useScheduleDragDrop(baseDeps);
    result.moveHike(
      { hikeIndex: null, sourceDay: 1, sourceSlot: 0, sourceMonth: 0, sourceYear: 2024, trailId: 'trail-1', earlyStart: false, leader: 'Alice' },
      7, 0, { month: 1, year: 2024 },
    );
    expect(setPendingSwap).toHaveBeenCalledTimes(1);
    const pending = setPendingSwap.mock.calls[0][0];
    // Labels must name the month, or a cross-month swap reads as a same-month one.
    expect(pending.sourceDayLabel).toMatch(/Jan/);
    expect(pending.targetDayLabel).toMatch(/Feb/);

    useScheduleDragDrop({ ...baseDeps, pendingSwap: pending }).confirmSwap();
    expect(scheduleStore[monthKey]['1'][0]).toMatchObject({ trail_id: 'trail-2', leader: 'Bob' });
    expect(scheduleStore[otherMonthKey]['7'][0]).toMatchObject({ trail_id: 'trail-1', leader: 'Alice' });
  });

  it('move from the Available list into another month only writes to that month', () => {
    const result = useScheduleDragDrop(baseDeps);
    result.moveHike(
      { hikeIndex: 1, sourceDay: null, sourceSlot: null, trailId: 'trail-2', earlyStart: false, leader: '' },
      7, 0, { month: 1, year: 2024 },
    );
    expect(scheduleStore[otherMonthKey]['7']).toEqual([{ trail_id: 'trail-2', early_start: 0, leader: '' }]);
    expect(scheduleStore[monthKey]['1']).toEqual([{ trail_id: 'trail-1' }]);
  });
});
