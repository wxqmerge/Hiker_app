import { useState } from 'react';
import { Modal, Button } from './ui';
import { getDayName, slotLetter } from '../utils/config';
import { MONTH_ABBR } from '../utils/constants';
import { createDate } from '../utils/dateUtils';
import { getTrailName } from '../utils/data';

/**
 * Destination picker for Move/Copy.
 *
 * `slotOptions` covers every hike slot of the QUARTER ({ day, slot, month,
 * year }) — a hike can be re-slotted into any month of the quarter, not just
 * the month on screen. Every label therefore carries the month, and onMove
 * gets { month, year } so the write lands in the right month's schedule.
 * `getSlotEntry(option)` returns the entry occupying a slot (or null) so the
 * option can show what is already there.
 */
function MoveHikeForm({ source, slotOptions, getSlotEntry, findTrailById, year, selectedMonth, onMove, onClose, duplicate = false }) {
  const [target, setTarget] = useState('');

  const sourceTrail = findTrailById(source.trailId);
  const sourceName = sourceTrail ? getTrailName(sourceTrail) : source.trailId;
  const sourceMonth = source.sourceMonth ?? selectedMonth;
  const sourceYear = source.sourceYear ?? year;

  const options = duplicate
    ? slotOptions
    : slotOptions.filter(({ day, slot, month, year: y }) => !(
      day === source.sourceDay && slot === source.sourceSlot && month === sourceMonth && y === sourceYear
    ));

  // Slot letter (A/B/C) only where that day actually has several slots.
  const slotSuffix = (option) => {
    const hasSibling = slotOptions.some((s) => s.day === option.day && s.month === option.month && s.year === option.year && s.slot !== option.slot);
    return hasSibling ? ` ${slotLetter(option.slot)}` : '';
  };

  const dateLabel = (option) => {
    const date = createDate(option.year, option.month, option.day);
    return `${getDayName(date.getDay())} ${option.day} ${MONTH_ABBR[option.month]}${slotSuffix(option)}`;
  };

  const sourceDayLabel = source.sourceDay === null || source.sourceDay === undefined
    ? 'Available Hikes'
    : dateLabel({ day: source.sourceDay, slot: source.sourceSlot, month: sourceMonth, year: sourceYear });

  const actionLabel = duplicate ? 'Duplicate' : 'Move';

  const handleSubmit = (e) => {
    e.preventDefault();
    if (target === '') return;
    const option = options[Number(target)];
    if (!option) return;
    onMove(source, option.day, option.slot, { month: option.month, year: option.year });
    onClose();
  };

  return (
    <Modal open onClose={onClose} title={`${actionLabel} ${sourceName}`}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm text-gray-700">
          {duplicate
            ? <>Currently on <strong>{sourceDayLabel}</strong>. Copy to another date (original stays).</>
            : <>Currently on <strong>{sourceDayLabel}</strong>.</>}
        </p>
        <label className="block text-sm text-gray-700">
          <span className="font-medium">{duplicate ? 'Copy to' : 'Move to'}</span>
          <span className="text-gray-500"> — any date in the quarter</span>
          <select
            required
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
          >
            <option value="" disabled>Choose a date</option>
            {options.map((option, index) => {
              const entry = getSlotEntry ? getSlotEntry(option) : null;
              const targetTrail = entry?.trail_id ? findTrailById(entry.trail_id) : null;
              const label = `${dateLabel(option)} — ${targetTrail ? getTrailName(targetTrail) : 'open'}`;
              return (
                <option key={`${option.year}-${option.month}-${option.day}:${option.slot}`} value={String(index)}>
                  {label}
                </option>
              );
            })}
          </select>
        </label>
        <div className="flex gap-3 justify-end">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={target === ''}>{actionLabel}</Button>
        </div>
      </form>
    </Modal>
  );
}

export default function MoveHikeModal({ open, source, duplicate = false, ...props }) {
  if (!open || !source) return null;
  const sourceKey = `${source.sourceYear ?? ''}-${source.sourceMonth ?? ''}:${source.sourceDay ?? 'available'}:${source.sourceSlot ?? 0}:${duplicate ? 'dup' : 'move'}`;
  return <MoveHikeForm key={sourceKey} source={source} duplicate={duplicate} {...props} />;
}
