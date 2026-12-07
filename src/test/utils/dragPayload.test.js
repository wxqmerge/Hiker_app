import { describe, it, expect, vi } from 'vitest';
import { setDragPayload } from '../../utils/dragPayload';

describe('setDragPayload', () => {
  it('declares a text/plain payload and a move effect on the drag', () => {
    const dataTransfer = { setData: vi.fn(), effectAllowed: 'uninitialized' };
    setDragPayload({ dataTransfer }, 'oat---mile');
    expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', 'oat---mile');
    expect(dataTransfer.effectAllowed).toBe('move');
  });

  it('falls back to nativeEvent.dataTransfer when the synthetic event lacks it', () => {
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
    setDragPayload({ nativeEvent: { dataTransfer } }, 'slab');
    expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', 'slab');
    expect(dataTransfer.effectAllowed).toBe('move');
  });

  it('never throws when no dataTransfer is present', () => {
    expect(() => setDragPayload({}, 'x')).not.toThrow();
    expect(() => setDragPayload(null, 'x')).not.toThrow();
    expect(() => setDragPayload(undefined, undefined)).not.toThrow();
  });

  it('falls back to an empty payload when the trail id is missing', () => {
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
    setDragPayload({ dataTransfer }, null);
    expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', '');
  });
});
