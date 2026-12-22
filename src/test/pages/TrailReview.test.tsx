import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TrailReview from '../../pages/TrailReview';
import { resetTrailStore } from '../../hooks/useTrailStore';

const baseFetch = globalThis.fetch;

// Snapshot ids the mocked /api/trails/snapshots endpoint should report.
let snapshotIds: string[] = [];

function renderPage() {
  return render(
    <MemoryRouter>
      <TrailReview />
    </MemoryRouter>
  );
}

describe('TrailReview (GPS Review) page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    snapshotIds = [];
    globalThis.fetch = vi.fn(async (url: string, opts?: unknown) => {
      if (String(url).includes('/api/trails/snapshots')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ ids: snapshotIds }),
        };
      }
      return (baseFetch as ReturnType<typeof vi.fn>)(url, opts);
    }) as ReturnType<typeof vi.fn>;
    resetTrailStore();
  });

  it('lists every trail sorted by fullName, with descriptions', async () => {
    renderPage();
    // fullName sort: "Easy Path Trail" < "Mount Rainier" < "Stevens Ridge"
    const links = await screen.findAllByRole('link');
    const names = links
      .map((l) => l.textContent)
      .filter((t): t is string => t !== null && ['Easy Path Trail', 'Mount Rainier', 'Stevens Ridge'].includes(t));
    expect(names).toEqual(['Easy Path Trail', 'Mount Rainier', 'Stevens Ridge']);
    expect(screen.getByText('This is a beautiful trail with great views.')).toBeInTheDocument();
    // only trail-1 has a fullDescription in the mock data
    expect(screen.getAllByText('No description on record.')).toHaveLength(2);
  });

  it('shows snapshot images only for trails on the discovery list', async () => {
    snapshotIds = ['trail-2'];
    renderPage();
    await screen.findByText('Stevens Ridge');
    const images = screen.getAllByRole('img');
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAttribute('alt', 'Map and elevation snapshot for Stevens Ridge');
    // attribution caption under the image
    expect(screen.getByText(/OpenTopoMap/)).toBeInTheDocument();
    // trails without a snapshot say so
    expect(screen.getAllByText('No map snapshot baked yet.')).toHaveLength(2);
  });

  it('degrades gracefully when the snapshots endpoint fails', async () => {
    globalThis.fetch = vi.fn(async (url: string, opts?: unknown) => {
      if (String(url).includes('/api/trails/snapshots')) {
        return { ok: false, status: 404, json: async () => ({ error: { message: 'not found' } }) };
      }
      return (baseFetch as ReturnType<typeof vi.fn>)(url, opts);
    }) as ReturnType<typeof vi.fn>;
    renderPage();
    await screen.findByText('Mount Rainier');
    expect(screen.getAllByText('No map snapshot baked yet.')).toHaveLength(3);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('navigates hike cards with <- and -> keys', async () => {
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    try {
      renderPage();
      await screen.findByText('Mount Rainier');
      // anchored regexes: the counter span's text starts "N / 3" - an unanchored
      // /3 \/ 3/ would also match trail metadata like "12.3 / 3500".
      const counter = () => screen.getByText(/^\d+ \/ 3/);
      // starts on the first card (Easy Path Trail), counter visible
      expect(counter()).toHaveTextContent(/^1 \/ 3/);

      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(counter()).toHaveTextContent(/^2 \/ 3/);
      expect(scrollSpy).toHaveBeenCalledTimes(1);

      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(counter()).toHaveTextContent(/^3 \/ 3/);

      // clamped at both ends
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(counter()).toHaveTextContent(/^3 \/ 3/);
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      expect(counter()).toHaveTextContent(/^1 \/ 3/);
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      expect(counter()).toHaveTextContent(/^1 \/ 3/);

      // modified chords are not hijacked
      fireEvent.keyDown(window, { key: 'ArrowRight', ctrlKey: true });
      expect(counter()).toHaveTextContent(/^1 \/ 3/);

      // keys from a form field don't navigate
      fireEvent.keyDown(screen.getByRole('checkbox'), { key: 'ArrowRight' });
      expect(counter()).toHaveTextContent(/^1 \/ 3/);
    } finally {
      delete Element.prototype.scrollIntoView;
    }
  });

  it('filters to snapshot trails when the checkbox is checked', async () => {
    snapshotIds = ['trail-1', 'trail-3'];
    renderPage();
    await screen.findByText('Mount Rainier');
    expect(screen.getAllByRole('img')).toHaveLength(2);

    fireEvent.click(screen.getByRole('checkbox'));
    // Stevens Ridge (no snapshot) drops out; the others stay
    expect(screen.queryByText('Stevens Ridge')).not.toBeInTheDocument();
    expect(screen.getByText('Mount Rainier')).toBeInTheDocument();
    const card = screen.getByText('Mount Rainier').closest('div.border');
    expect(within(card as HTMLElement).getByText(/OpenTopoMap/)).toBeInTheDocument();
  });
});