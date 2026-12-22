import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TrailCard from '../../components/TrailCard';
import { openHtmlInNewTab } from '../../utils/io';

vi.mock('../../utils/io', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, openHtmlInNewTab: vi.fn() };
});

describe('TrailCard', () => {
  const baseTrail = { ...globalThis.__TEST_MOCK_DATA__.trails[0], distanceExtended: 6.0, elevationMax: 4000, range: 45 };

  beforeEach(() => {
    vi.resetAllMocks();
    delete window.__EMBEDDED_DATA__;
  });

  const renderWithRouter = (trail = baseTrail, isActive = false) => {
    return render(
      <MemoryRouter initialEntries={['/trail/trail-1']}>
        <TrailCard trail={trail} isActive={isActive} />
      </MemoryRouter>
    );
  };

  it('renders trail name', () => {
    renderWithRouter();
    expect(screen.getByText('Mount Rainier')).toBeInTheDocument();
  });

  it('renders difficulty badge', () => {
    renderWithRouter();
    expect(screen.getByText('Moderate')).toBeInTheDocument();
  });

  it('renders distance', () => {
    renderWithRouter();
    expect(screen.getByText('5.5 mi / 6.0 mi')).toBeInTheDocument();
  });

  it('renders elevation', () => {
    renderWithRouter();
    expect(screen.getByText('2000 ft - 4000 ft')).toBeInTheDocument();
  });

  it('renders parking', () => {
    renderWithRouter();
    expect(screen.getByText('Lot')).toBeInTheDocument();
  });

  it('renders ride cost in the right column, not the stats grid', () => {
    const { container } = renderWithRouter();
    const cost = screen.getByText('ride-$5');
    expect(cost).toBeInTheDocument();
    // the left stats column (first child of the two-col grid) must not
    // contain it anymore...
    const leftColumn = container.querySelector('.grid.grid-cols-2')?.firstElementChild;
    expect(leftColumn ? leftColumn.contains(cost) : false).toBe(false);
    // ...it sits in the right-hand flex-col column (with weather/ETC)
    const rightColumn = cost.closest('.flex-col');
    expect(rightColumn).not.toBeNull();
  });

  it('does not render seasonal section when no seasonal data', () => {
    render(
      <MemoryRouter initialEntries={['/trail/trail-1']}>
        <TrailCard trail={{ id: 't1', name: 'Test', fullName: 'Test Trail', distance: 1, difficulty: 'Easy', parking: '', seasonal: {} }} />
      </MemoryRouter>
    );
    expect(screen.queryByText('Year-round')).not.toBeInTheDocument();
    expect(screen.queryByText('Jan, Feb, Mar')).not.toBeInTheDocument();
  });

  it('links to trail detail page', () => {
    renderWithRouter();
    // anchored: the GPS-review link's aria-label also contains the trail name
    const link = screen.getByRole('link', { name: /^Mount Rainier$/ });
    expect(link).toHaveAttribute('href', '/trail/trail-1');
  });

  it('marks its links drag-inert so card drags are never hijacked into link drags', () => {
    renderWithRouter();
    const link = screen.getByRole('link', { name: /^Mount Rainier$/ });
    expect(link).toHaveAttribute('draggable', 'false');
  });

  it('includes the hike date in the trail detail link when hikeDate is provided', () => {
    render(
      <MemoryRouter initialEntries={['/trail/trail-1']}>
        <TrailCard trail={baseTrail} hikeDate={new Date(2026, 7, 20)} />
      </MemoryRouter>
    );
    const link = screen.getByRole('link', { name: /^Mount Rainier$/ });
    expect(link).toHaveAttribute('href', '/trail/trail-1?date=2026-08-20');
  });

  it('does not render nested anchors when weather links are present', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/trail/trail-1']}>
        <TrailCard trail={baseTrail} weather={{ temp: 70, rain: 10 }} />
      </MemoryRouter>
    );
    expect(container.querySelector('a a')).toBeNull();
  });

  it('renders Report button', () => {
    renderWithRouter();
    expect(screen.getByText('Report')).toBeInTheDocument();
  });

  it('Report opens a report dated with the card hike date, not the selected day', () => {
    // Dec 18, 2026 is a Friday. With no DayContext provider the old
    // selectedDay fallback dates the report the 1st of the current month,
    // so this string can only come from the hikeDate prop.
    render(
      <MemoryRouter initialEntries={['/trail/trail-1']}>
        <TrailCard trail={baseTrail} hikeDate={new Date(2026, 11, 18)} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByText('Report'));
    expect(openHtmlInNewTab).toHaveBeenCalledTimes(1);
    expect(openHtmlInNewTab.mock.calls[0][0]).toContain('Fri, Dec 18');
  });

  it('uses fullName when available', () => {
    renderWithRouter();
    expect(screen.getByText('Mount Rainier')).toBeInTheDocument();
  });

  it('uses name when fullName is missing', () => {
    const trailNoFullName = { ...baseTrail, fullName: undefined };
    renderWithRouter(trailNoFullName);
    expect(screen.getByText('Rainier')).toBeInTheDocument();
  });

  it('shows N/A for missing distance', () => {
    const trailNoDistance = { ...baseTrail, distance: null, distanceExtended: null };
    renderWithRouter(trailNoDistance);
    expect(screen.getByText('N/A')).toBeInTheDocument();
  });

  it('renders elevation with null values', () => {
    const trailNoElevation = { ...baseTrail, elevationStart: null, elevationMax: null };
    renderWithRouter(trailNoElevation);
    // When both elevation values are null, only 'N/A' is rendered (no dash)
    expect(screen.getByText('N/A')).toBeInTheDocument();
  });

  it('handles active state styling', () => {
    const { container } = renderWithRouter(baseTrail, true);
    expect(container.firstChild).toHaveClass('border-green-500');
  });

  it('handles missing parking', () => {
    const trailNoParking = { ...baseTrail, parking: '' };
    renderWithRouter(trailNoParking);
    expect(screen.queryByText('Lot')).not.toBeInTheDocument();
  });

  it('handles missing range', () => {
    const trailNoRange = { ...baseTrail, range: null };
    renderWithRouter(trailNoRange);
    expect(screen.queryByText('ride-$5')).not.toBeInTheDocument();
  });

  it('links to the GPS review page for this trail', () => {
    renderWithRouter();
    const link = screen.getByRole('link', { name: /GPS review for Mount Rainier/i });
    expect(link).toHaveAttribute('href', expect.stringContaining('review?trail=trail-1'));
    expect(link).toHaveAttribute('target', '_blank');
  });
});
