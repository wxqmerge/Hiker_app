import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MoveHikeModal from '../../components/MoveHikeModal';

describe('MoveHikeModal', () => {
  const findTrailById = vi.fn((id) => {
    if (id === 'trail-1') return { id: 'trail-1', name: 'Trail One', fullName: 'Trail One Full' };
    if (id === 'trail-2') return { id: 'trail-2', name: 'Trail Two', fullName: 'Trail Two Full' };
    return null;
  });

  const source = {
    hikeIndex: null,
    sourceDay: 1,
    sourceSlot: 0,
    sourceMonth: 0,
    sourceYear: 2024,
    trailId: 'trail-1',
    earlyStart: false,
    leader: '',
  };

  // The dialog is fed the whole quarter: Jan (Mondays 1, 8) + Feb (Monday 5).
  const slotOptions = [
    { day: 1, slot: 0, month: 0, year: 2024 },
    { day: 8, slot: 0, month: 0, year: 2024 },
    { day: 5, slot: 0, month: 1, year: 2024 },
  ];

  const monthEntries = {
    '2024-01': {
      1: [{ trail_id: 'trail-1', early_start: false, leader: '' }],
      8: [{ trail_id: 'trail-2', early_start: false, leader: '' }],
    },
    '2024-02': {},
  };

  const getSlotEntry = ({ day, slot, month, year }) => (
    monthEntries[`${year}-${String(month + 1).padStart(2, '0')}`]?.[day]?.[slot] ?? null
  );

  const props = {
    open: true,
    source,
    slotOptions,
    getSlotEntry,
    findTrailById,
    year: 2024,
    selectedMonth: 0,
    onMove: vi.fn(),
    onClose: vi.fn(),
  };

  const selectTarget = (name: RegExp) => {
    const option = screen.getByRole('option', { name });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: option.getAttribute('value') as string } });
  };

  it('offers every month of the quarter, labelled with its month', () => {
    render(<MoveHikeModal {...props} />);
    expect(screen.getByText('Move Trail One Full')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Monday 8 Jan/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Monday 5 Feb — open/ })).toBeInTheDocument();
  });

  it('excludes the source slot itself', () => {
    render(<MoveHikeModal {...props} />);
    expect(screen.queryByRole('option', { name: /Monday 1 Jan/ })).not.toBeInTheDocument();
  });

  it('calls onMove with the target day, slot and month', () => {
    render(<MoveHikeModal {...props} />);
    selectTarget(/Monday 5 Feb/);
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(props.onMove).toHaveBeenCalledWith(source, 5, 0, { month: 1, year: 2024 });
    expect(props.onClose).toHaveBeenCalled();
  });

  it('keeps the source slot offered when copying', () => {
    render(<MoveHikeModal {...props} duplicate />);
    expect(screen.getByRole('option', { name: /Monday 1 Jan/ })).toBeInTheDocument();
    expect(screen.getByText('Duplicate Trail One Full')).toBeInTheDocument();
  });

  it('shows slot letters B/C for a day with 3 slots (month still shown)', () => {
    // Jan 1 and Jan 8, 2024 are both Mondays. Day 1 has 3 slots (A/B/C); the
    // source is day 1 slot 0 (A), so it is excluded.
    const threeSlotProps = {
      ...props,
      slotOptions: [
        { day: 1, slot: 0, month: 0, year: 2024 },
        { day: 1, slot: 1, month: 0, year: 2024 },
        { day: 1, slot: 2, month: 0, year: 2024 },
        { day: 8, slot: 0, month: 0, year: 2024 },
        { day: 5, slot: 0, month: 1, year: 2024 },
      ],
    };
    render(<MoveHikeModal {...threeSlotProps} />);
    expect(screen.getByRole('option', { name: /Monday 1 Jan B/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Monday 1 Jan C/ })).toBeInTheDocument();
    // Day 8 has a single slot, so no letter suffix.
    expect(screen.getByRole('option', { name: /Monday 8 Jan —/ })).toBeInTheDocument();
  });
});
