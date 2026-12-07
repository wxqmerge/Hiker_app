import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import ScheduleBuilder from '../../pages/ScheduleBuilder';
import { MonthContextProvider } from '../../contexts/MonthContext';
import { ScheduleSettingsProvider } from '../../contexts/ScheduleSettingsContext';
import { storeApiKey } from '../../utils/apiKey';
import { setSchedule } from '../../hooks/useTrailStore';

// The date grid shows the CURRENT month (MonthContext default); seed two
// hikes on Wednesdays of this month (test config hikeDays = '3,5').
function firstDatesOfMonth(dayOfWeek: number, count: number) {
  const now = new Date();
  const days: number[] = [];
  for (let d = 1; d <= 31 && days.length < count; d++) {
    const date = new Date(now.getFullYear(), now.getMonth(), d);
    if (date.getMonth() === now.getMonth() && date.getDay() === dayOfWeek) days.push(d);
  }
  return days;
}

describe('leader editing on the schedule grid', () => {
  let serverSchedule: Record<string, Array<Record<string, unknown>>>;

  beforeEach(async () => {
    storeApiKey('test-admin-key', { verified: true });

    const now = new Date();
    const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const [wed1, wed2] = firstDatesOfMonth(3, 2);
    serverSchedule = {
      [monthKey]: [
        { day: wed1, slot: 0, trail_id: 'trail-1', leader: 'Bev' },
        { day: wed2, slot: 0, trail_id: 'trail-2', leader: 'Bev' },
      ],
    };

    // Fake /api/schedule endpoint (GET serves the seed, PUT stores it) so any
    // later refetch/poll keeps showing this data.
    const base = globalThis.fetch;
    globalThis.fetch = ((url: RequestInfo | URL, opts: RequestInit = {}) => {
      const path = String(url).split('?')[0];
      if (path === '/api/schedule') {
        if (opts.method === 'PUT') {
          serverSchedule = JSON.parse(String(opts.body));
          return Promise.resolve({
            ok: true, status: 200, headers: { get: () => null },
            json: async () => ({ success: true }),
          } as Response);
        }
        return Promise.resolve({
          ok: true, status: 200, headers: { get: () => null },
          json: async () => JSON.parse(JSON.stringify(serverSchedule)),
        } as Response);
      }
      return (base as typeof fetch)(url, opts);
    }) as typeof fetch;

    // setup.ts's resetTrailStore() re-fires the store's init fetch; let its
    // (static Jun/Jul mock) response land FIRST, then seed - last write wins.
    await new Promise((resolve) => setTimeout(resolve, 0));
    setSchedule(JSON.parse(JSON.stringify(serverSchedule)));
  });

  const monthEntries = () => {
    const now = new Date();
    return serverSchedule[`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`];
  };

  const renderWithRoutes = () => render(
    <MemoryRouter initialEntries={['/schedule']}>
      <Routes>
        <Route
          path="/schedule"
          element={(
            <MonthContextProvider>
              <ScheduleSettingsProvider>
                <ScheduleBuilder />
              </ScheduleSettingsProvider>
            </MonthContextProvider>
          )}
        />
        <Route path="/trail/:trailId" element={<div>TRAIL-EDIT-PAGE</div>} />
      </Routes>
    </MemoryRouter>
  );

  const submitButton = () => document.querySelector('form button[type="submit"]');

  it('double-clicking a leader button must NOT navigate to the trail edit page', async () => {
    renderWithRoutes();
    const leaderButtons = await screen.findAllByRole('button', { name: 'Bev' });
    expect(leaderButtons.length).toBe(2);

    // Click 1 of the user's double-click opens the leader box...
    fireEvent.click(leaderButtons[0]);
    expect(screen.getByLabelText('Leader name')).toBeInTheDocument();

    // ...click 2 must not reach the card's onDoubleClick (trail edit).
    fireEvent.doubleClick(leaderButtons[0]);
    expect(screen.queryByText('TRAIL-EDIT-PAGE')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Leader name')).toBeInTheDocument();
  });

  it('consecutive leader edits both save', async () => {
    renderWithRoutes();
    const names = ['Kris', 'Sharon'];
    for (const name of names) {
      const buttons = await screen.findAllByRole('button', { name: 'Bev' });
      fireEvent.click(buttons[0]);
      fireEvent.change(screen.getByLabelText('Leader name'), { target: { value: name } });
      fireEvent.click(submitButton() as Element);
      // updateLeader saves straight through; the grid re-renders with it.
      // (Role-scoped: the leader-filter dropdown also gains the new name.)
      // eslint-disable-next-line no-await-in-loop
      await waitFor(() => expect(screen.getAllByRole('button', { name })).toHaveLength(1));
    }
    expect(screen.getAllByRole('button', { name: 'Kris' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Sharon' })).toHaveLength(1);
    await waitFor(() =>
      expect(monthEntries().map((e) => e.leader)).toEqual(['Kris', 'Sharon'])
    );
  });

  it('double-clicking the trail name still opens the trail edit page (guard not too broad)', async () => {
    renderWithRoutes();
    // Scope to the date-grid card (assigned cells carry border-green-300;
    // the trail name also appears in the available-hikes list).
    const card = await waitFor(() => {
      const el = document.querySelector('[class*="border-green-300"]');
      if (!el) throw new Error('assigned hike card not rendered yet');
      return el;
    });
    fireEvent.doubleClick(within(card as HTMLElement).getByText('Mount Rainier'));
    expect(screen.getByText('TRAIL-EDIT-PAGE')).toBeInTheDocument();
  });

  it('the leader input opts back into text selection inside the drag-inert cell', async () => {
    renderWithRoutes();
    const buttons = await screen.findAllByRole('button', { name: 'Bev' });
    fireEvent.click(buttons[0]);
    // The date cell is select-none while draggable (drags win over text
    // selection); the input must re-enable selection for quick edits.
    expect(screen.getByLabelText('Leader name')).toHaveClass('select-text');
  });
});
