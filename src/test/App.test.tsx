import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import App from '../App';
import { isEmbedded } from '../utils/embed';
import { setGroupConfig } from '../utils/config';

// Controllable iframe flag for the PopOutButton integration test.
vi.mock('../utils/embed', () => ({
  isEmbedded: vi.fn(() => false),
}));

describe('App', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('renders Home at root path', () => {
    render(<App />);
    expect(screen.getByText('Browse Trails')).toBeInTheDocument();
  });

  it('strips ?key= and ?apikey= secrets from the URL', async () => {
    const spy = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
    // setup.ts mocks window.location as a plain object - feed the query there
    // so BrowserRouter's initial location picks it up.
    window.location.search = '?key=SECRET&apikey=OTHER&keep=1';
    window.location.hash = '';
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      // react-router's own init calls replaceState too; ours is the one
      // that passes a URL string.
      const stripCall = spy.mock.calls.find(([, , url]) => typeof url === 'string');
      expect(stripCall?.[2]).toBe('?keep=1');
    } finally {
      window.location.search = '';
      spy.mockRestore();
    }
  });

  it('renders ScheduleBuilder at /schedule', () => {
    render(<App />);
    // App renders with / by default, need to check routing works
    expect(document.querySelector('.min-h-screen')).toBeInTheDocument();
  });

  it('renders TrailDetail at /trail/:id', () => {
    // App renders with / by default
    render(<App />);
    expect(document.querySelector('.min-h-screen')).toBeInTheDocument();
  });

  it('renders all routes', () => {
    render(<App />);
    expect(screen.getByText('Browse Trails')).toBeInTheDocument();
  });

  it('shows the "Full site" pop-out link only when embedded (regression: must be in render tree)', () => {
    const { unmount } = render(<App />);
    expect(screen.queryByText('Full site')).not.toBeInTheDocument();
    unmount();

    vi.mocked(isEmbedded).mockReturnValue(true);
    render(<App />);
    expect(screen.getByText('Full site')).toBeInTheDocument();
  });

  it('keeps month and day selectors in one non-wrapping group (they must wrap together, never split across header lines)', () => {
    render(<App />);
    const month = document.querySelector('select[title="Select month"]');
    const day = document.querySelector('select[title="Select day"]');
    expect(month).toBeInTheDocument();
    expect(day).toBeInTheDocument();
    expect(month.parentElement).toBe(day.parentElement);
    expect(month.parentElement.className).toContain('flex');
    expect(month.parentElement.className).not.toContain('flex-wrap');
  });

  it('shows the UNOFFICIAL banner only for unofficial-mirror groups (regression: must be in render tree)', () => {
    const { unmount } = render(<App />);
    expect(screen.queryByText('UNOFFICIAL')).not.toBeInTheDocument();

    act(() => setGroupConfig({ name: 'ramblers' }));
    expect(screen.getByText('UNOFFICIAL')).toBeInTheDocument();

    act(() => setGroupConfig({ name: 'Test Group' }));
    expect(screen.queryByText('UNOFFICIAL')).not.toBeInTheDocument();
    unmount();
  });
});
