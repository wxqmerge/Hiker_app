import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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

  it('shows ONE hike per page, starting with the first by fullName', async () => {
    renderPage();
    // fullName sort: "Easy Path Trail" < "Mount Rainier" < "Stevens Ridge"
    expect(await screen.findByText('Easy Path Trail')).toBeInTheDocument();
    // the other hikes are on later pages, not rendered
    expect(screen.queryByText('Mount Rainier')).not.toBeInTheDocument();
    expect(screen.queryByText('Stevens Ridge')).not.toBeInTheDocument();
    // this trail has no description in the mock data
    expect(screen.getByText('No description on record.')).toBeInTheDocument();
  });

  it('shows the snapshot image (and attribution) on the hike that has one', async () => {
    snapshotIds = ['trail-2']; // Stevens Ridge
    renderPage();
    // walk to page 2 (Mount Rainier: no snapshot) then page 3 (Stevens Ridge)
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    const image = await screen.findByRole('img');
    expect(image).toHaveAttribute('alt', 'Map and elevation snapshot for Stevens Ridge');
    expect(screen.getByText(/OpenTopoMap/)).toBeInTheDocument();
  });

  it('marks hikes without a snapshot', async () => {
    snapshotIds = ['trail-2'];
    renderPage();
    expect(screen.getByText('No map snapshot baked yet.')).toBeInTheDocument();
    // first hike (Easy Path) has no GPX in the mock data
    expect(screen.getByText('No GPX file on record for this trail.')).toBeInTheDocument();
  });

  it('reports GPX presence when a snapshot is missing but a GPX exists', async () => {
    snapshotIds = []; // no snapshots at all
    renderPage();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    // Stevens Ridge has a GPX (stevens.gpx) but no baked snapshot
    expect(screen.getByText('No map snapshot baked yet.')).toBeInTheDocument();
    expect(screen.getByText('GPX present (stevens.gpx).')).toBeInTheDocument();
  });

  it('degrades gracefully when the snapshots endpoint fails', async () => {
    globalThis.fetch = vi.fn(async (url: string, opts?: unknown) => {
      if (String(url).includes('/api/trails/snapshots')) {
        return { ok: false, status: 404, json: async () => ({ error: { message: 'not found' } }) };
      }
      return (baseFetch as ReturnType<typeof vi.fn>)(url, opts);
    }) as ReturnType<typeof vi.fn>;
    renderPage();
    await screen.findByText('Easy Path Trail');
    expect(screen.getByText('No map snapshot baked yet.')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('flips pages with <- and -> keys and the nav buttons', async () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    try {
      renderPage();
      await screen.findByText('Easy Path Trail');
      const counter = () => screen.getByText(/^\d+ \/ 3$/);
      expect(counter()).toHaveTextContent('1 / 3');

      // -> flips to Mount Rainier (page resets to top)
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(counter()).toHaveTextContent('2 / 3');
      expect(screen.getByText('Mount Rainier')).toBeInTheDocument();
      expect(screen.queryByText('Easy Path Trail')).not.toBeInTheDocument();
      expect(scrollSpy).toHaveBeenCalled();

      // <- back
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      expect(counter()).toHaveTextContent('1 / 3');

      // clamped at both ends
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      expect(counter()).toHaveTextContent('1 / 3');
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(counter()).toHaveTextContent('3 / 3');
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(counter()).toHaveTextContent('3 / 3');

      // buttons navigate too
      fireEvent.click(screen.getByRole('button', { name: 'Previous hike' }));
      expect(counter()).toHaveTextContent('2 / 3');
      fireEvent.click(screen.getByRole('button', { name: 'Next hike' }));
      expect(counter()).toHaveTextContent('3 / 3');

      // modified chords are not hijacked
      fireEvent.keyDown(window, { key: 'ArrowRight', ctrlKey: true });
      expect(counter()).toHaveTextContent('3 / 3');

      // keys from a form field don't navigate
      fireEvent.keyDown(screen.getByRole('checkbox'), { key: 'ArrowLeft' });
      expect(counter()).toHaveTextContent('3 / 3');
    } finally {
      scrollSpy.mockRestore();
    }
  });

  it('filters to snapshot trails when the checkbox is checked', async () => {
    snapshotIds = ['trail-1', 'trail-3'];
    renderPage();
    await screen.findByText('Easy Path Trail');
    expect(screen.queryByText('No map snapshot baked yet.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox'));
    // Stevens Ridge (no snapshot) drops out: 3 -> 2 pages
    expect(screen.getByText(/^\d+ \/ 2$/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByText('Mount Rainier')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    // clamped: only two pages remain
    expect(screen.getByText(/^\d+ \/ 2$/)).toBeInTheDocument();
  });

  it('opens on the deep-linked ?trail= hike and strips the param', async () => {
    render(
      <MemoryRouter initialEntries={['/review?trail=trail-2']}>
        <TrailReview />
      </MemoryRouter>
    );
    // Stevens Ridge sorts LAST of the three (Easy Path < Mount Rainier < Stevens)
    expect(await screen.findByText('Stevens Ridge')).toBeInTheDocument();
    expect(screen.getByText(/^\d+ \/ 3$/)).toHaveTextContent('3 / 3');
    // stepping works normally after the deep link applied
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByText('Mount Rainier')).toBeInTheDocument();
    expect(screen.getByText(/^\d+ \/ 3$/)).toHaveTextContent('2 / 3');
  });

  it('ignores an unknown ?trail= id', async () => {
    render(
      <MemoryRouter initialEntries={['/review?trail=nope']}>
        <TrailReview />
      </MemoryRouter>
    );
    // falls back to the first page rather than a blank view
    expect(await screen.findByText('Easy Path Trail')).toBeInTheDocument();
    expect(screen.getByText(/^\d+ \/ 3$/)).toHaveTextContent('1 / 3');
  });
});