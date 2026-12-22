import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useScheduleWeather } from '../../hooks/useScheduleWeather';
import { fetchWeatherAndTide, fetchTideForCoords } from '../../utils/io';
import { MONTH_ABBR } from '../../utils/constants';

vi.mock('../../utils/io', async (importOriginal) => {
  const actual = await importOriginal();
  const fetchWeatherAndTide = vi.fn(async () => ({ temp: 70, rain: 10 }));
  const fetchWeatherForCoords = vi.fn(async (trailCoords, date) => {
    const results = {};
    await Promise.all(Object.entries(trailCoords).map(async ([id, info]) => {
      const res = await fetchWeatherAndTide(info.lat, info.lon, date, info.stationId);
      if (res) results[id] = res;
    }));
    return results;
  });
  const fetchTideForCoords = vi.fn(async (trailCoords) => {
    const results = {};
    await Promise.all(Object.entries(trailCoords).map(async ([id, info]) => {
      if (!info.stationId) return;
      results[id] = { tide: 2.5, tideTime: '9:30a' };
    }));
    return results;
  });
  return { ...actual, fetchWeatherAndTide, fetchWeatherForCoords, fetchTideForCoords };
});

describe('useScheduleWeather', () => {
  const now = new Date();
  const month = now.getMonth();
  const day = now.getDate();
  const abbr = MONTH_ABBR[month];

  // Canonical YYYY-MM schedule key + explicit year for offset-date tests:
  // legacy month-name keys resolve against the CURRENT year, so a date that
  // crosses a year boundary (e.g. Dec 22 + 10 days) would silently resolve
  // into the past and skip the fetch.
  const monthKeyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns empty map when nothing scheduled', () => {
    const { result } = renderHook(() => useScheduleWeather({ schedule: {}, selectedMonth: month, trails: [] }));
    expect(result.current).toEqual({});
  });

  it('fetches weather for scheduled trails on days within 7 days', async () => {
    const schedule = {
      [abbr]: { [day]: [{ trail_id: 'trail-1' }, { trail_id: 'trail-2' }] },
    };
    const trails = [
      { id: 'trail-1', trailHeadLat: 47.6, trailHeadLon: -122.3 },
      { id: 'trail-2', trailHeadLat: 47.8, trailHeadLon: -122.1 },
    ];
    const { result } = renderHook(() => useScheduleWeather({ schedule, selectedMonth: month, trails }));
    await waitFor(() => {
      expect(result.current[String(day)]).toEqual({
        'trail-1': { temp: 70, rain: 10 },
        'trail-2': { temp: 70, rain: 10 },
      });
    });
    expect(fetchWeatherAndTide).toHaveBeenCalledWith(47.6, -122.3, expect.any(Date), null);
    expect(fetchWeatherAndTide).toHaveBeenCalledWith(47.8, -122.1, expect.any(Date), null);
  });

  it('passes stationId when trail has tideStationId', async () => {
    const schedule = {
      [abbr]: { [day]: [{ trail_id: 'trail-1' }] },
    };
    const trails = [{ id: 'trail-1', trailHeadLat: 47.6, trailHeadLon: -122.3, tideStationId: '9447130' }];
    fetchWeatherAndTide.mockImplementation(async () => ({ temp: 70, rain: 10, tide: 3.2 }));
    const { result, unmount } = renderHook(() => useScheduleWeather({ schedule, selectedMonth: month, trails }));
    await waitFor(() => {
      expect(result.current[String(day)]).toEqual({ 'trail-1': { temp: 70, rain: 10, tide: 3.2 } });
    });
    expect(fetchWeatherAndTide).toHaveBeenCalledWith(47.6, -122.3, expect.any(Date), '9447130');
    unmount();
    fetchWeatherAndTide.mockImplementation(async () => ({ temp: 70, rain: 10 }));
  });

  it('does not fetch weather when the trail has no coordinates', () => {
    const future = new Date(now);
    future.setDate(future.getDate() + 10);
    renderHook(() => useScheduleWeather({
      schedule: { [monthKeyOf(future)]: { [future.getDate()]: [{ trail_id: 'trail-1' }] } },
      selectedMonth: future.getMonth(),
      year: future.getFullYear(),
      trails: [{ id: 'trail-1' }],
    }));
    expect(fetchWeatherAndTide).not.toHaveBeenCalled();
  });

  it('fetches weather for days beyond 7 days out', async () => {
    const future = new Date(now);
    future.setDate(future.getDate() + 10);
    const { result } = renderHook(() => useScheduleWeather({
      schedule: { [monthKeyOf(future)]: { [future.getDate()]: [{ trail_id: 'trail-1' }] } },
      selectedMonth: future.getMonth(),
      year: future.getFullYear(),
      trails: [{ id: 'trail-1', trailHeadLat: 47.6, trailHeadLon: -122.3 }],
    }));
    await waitFor(() => {
      expect(result.current[String(future.getDate())]).toEqual({ 'trail-1': { temp: 70, rain: 10 } });
    });
    expect(fetchWeatherAndTide).toHaveBeenCalledWith(47.6, -122.3, expect.any(Date), null);
  });

  it('does not fetch weather for past days', () => {
    const past = new Date(now);
    past.setDate(past.getDate() - 10);
    renderHook(() => useScheduleWeather({
      schedule: { [monthKeyOf(past)]: { [past.getDate()]: [{ trail_id: 'trail-1' }] } },
      selectedMonth: past.getMonth(),
      year: past.getFullYear(),
      trails: [{ id: 'trail-1' }],
    }));
    expect(fetchWeatherAndTide).not.toHaveBeenCalled();
  });

  it('fetches tide only for past days', async () => {
    const past = new Date(now);
    past.setDate(past.getDate() - 10);
    const { result } = renderHook(() => useScheduleWeather({
      schedule: { [monthKeyOf(past)]: { [past.getDate()]: [{ trail_id: 'trail-1' }] } },
      selectedMonth: past.getMonth(),
      year: past.getFullYear(),
      trails: [{ id: 'trail-1', tideStationId: '9447130' }],
    }));
    await waitFor(() => {
      expect(result.current[String(past.getDate())]).toEqual({ 'trail-1': { tide: 2.5, tideTime: '9:30a' } });
    });
    expect(fetchWeatherAndTide).not.toHaveBeenCalled();
    expect(fetchTideForCoords).toHaveBeenCalledWith({ 'trail-1': { lat: null, lon: null, stationId: '9447130', tideInfo: { startMinutes: 510, hikeMinutes: 0 } } }, expect.any(Date));
  });

  it('builds tideInfo from the entry start offset and trail distance', async () => {
    const past = new Date(now);
    past.setDate(past.getDate() - 10);
    renderHook(() => useScheduleWeather({
      schedule: { [monthKeyOf(past)]: { [past.getDate()]: [{ trail_id: 'trail-1', early_start: -30 }] } },
      selectedMonth: past.getMonth(),
      year: past.getFullYear(),
      trails: [{ id: 'trail-1', tideStationId: '9447130', distance: 5 }],
    }));
    await waitFor(() => expect(fetchTideForCoords).toHaveBeenCalled());
    const info = fetchTideForCoords.mock.calls.at(-1)[0]['trail-1'].tideInfo;
    expect(info.startMinutes).toBe(480); // 8:30 start, 30m early
    expect(info.hikeMinutes).toBeCloseTo(5 / 2.2 * 60, 2); // same clamp as ETC
  });

  it('skips entries without a trail id', async () => {
    const schedule = {
      [abbr]: { [day]: [{ trail_id: null }, { trail_id: 'trail-1' }] },
    };
    const trails = [{ id: 'trail-1', trailHeadLat: 47.6, trailHeadLon: -122.3 }];
    const { result } = renderHook(() => useScheduleWeather({ schedule, selectedMonth: month, trails }));
    await waitFor(() => {
      expect(Object.keys(result.current[String(day)])).toEqual(['trail-1']);
    });
  });
});
