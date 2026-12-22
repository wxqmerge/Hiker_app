import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useDayWeather } from '../../hooks/useDayWeather';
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

describe('useDayWeather', () => {
  const now = new Date();
  const month = now.getMonth();
  const day = now.getDate();
  const abbr = MONTH_ABBR[month];

  // Canonical YYYY-MM schedule key + explicit year for offset-date tests:
  // legacy month-name keys resolve against the CURRENT year, so a date that
  // crosses a year boundary (e.g. Dec 22 + 10 days) would silently resolve
  // into the past and skip the fetch.
  const monthKeyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

  const scheduleWithHike = {
    [abbr]: { [day]: [{ trail_id: 'trail-1' }] },
  };

  const trailsWithCoords = [{ id: 'trail-1', trailHeadLat: 47.6, trailHeadLon: -122.3 }];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns empty map when no day selected', () => {
    const { result } = renderHook(() => useDayWeather({ schedule: scheduleWithHike, selectedMonth: month, selectedDay: '' }));
    expect(result.current).toEqual({});
  });

  it('does not fetch when no day selected', () => {
    renderHook(() => useDayWeather({ schedule: scheduleWithHike, selectedMonth: month, selectedDay: '' }));
    expect(fetchWeatherAndTide).not.toHaveBeenCalled();
  });

  it('fetches weather for scheduled trail on a date within 7 days', async () => {
    const { result } = renderHook(() => useDayWeather({ schedule: scheduleWithHike, selectedMonth: month, selectedDay: String(day), trails: trailsWithCoords }));
    await waitFor(() => {
      expect(result.current['trail-1']).toEqual({ temp: 70, rain: 10 });
    });
    expect(fetchWeatherAndTide).toHaveBeenCalledWith(47.6, -122.3, expect.any(Date), null);
  });

  it('does not fetch weather when no trails are provided', () => {
    const future = new Date(now);
    future.setDate(future.getDate() + 10);
    renderHook(() => useDayWeather({
      schedule: { [monthKeyOf(future)]: { [future.getDate()]: [{ trail_id: 'trail-1' }] } },
      selectedMonth: future.getMonth(),
      selectedDay: String(future.getDate()),
      year: future.getFullYear(),
    }));
    expect(fetchWeatherAndTide).not.toHaveBeenCalled();
  });

  it('fetches weather for dates beyond 7 days out', async () => {
    const future = new Date(now);
    future.setDate(future.getDate() + 10);
    const { result } = renderHook(() => useDayWeather({
      schedule: { [monthKeyOf(future)]: { [future.getDate()]: [{ trail_id: 'trail-1' }] } },
      selectedMonth: future.getMonth(),
      selectedDay: String(future.getDate()),
      year: future.getFullYear(),
      trails: trailsWithCoords,
    }));
    await waitFor(() => {
      expect(result.current['trail-1']).toEqual({ temp: 70, rain: 10 });
    });
    expect(fetchWeatherAndTide).toHaveBeenCalledWith(47.6, -122.3, expect.any(Date), null);
  });

  it('does not fetch weather for past dates', () => {
    const past = new Date(now);
    past.setDate(past.getDate() - 10);
    renderHook(() => useDayWeather({
      schedule: { [monthKeyOf(past)]: { [past.getDate()]: [{ trail_id: 'trail-1' }] } },
      selectedMonth: past.getMonth(),
      selectedDay: String(past.getDate()),
      year: past.getFullYear(),
    }));
    expect(fetchWeatherAndTide).not.toHaveBeenCalled();
  });

  it('fetches tide only for past dates', async () => {
    const past = new Date(now);
    past.setDate(past.getDate() - 10);
    const { result } = renderHook(() => useDayWeather({
      schedule: { [monthKeyOf(past)]: { [past.getDate()]: [{ trail_id: 'trail-1' }] } },
      selectedMonth: past.getMonth(),
      selectedDay: String(past.getDate()),
      year: past.getFullYear(),
      trails: [{ id: 'trail-1', tideStationId: '9447130' }],
    }));
    await waitFor(() => {
      expect(result.current['trail-1']).toEqual({ tide: 2.5, tideTime: '9:30a' });
    });
    expect(fetchWeatherAndTide).not.toHaveBeenCalled();
    expect(fetchTideForCoords).toHaveBeenCalledWith({ 'trail-1': { lat: null, lon: null, stationId: '9447130', tideInfo: { startMinutes: 510, hikeMinutes: 0 } } }, expect.any(Date));
  });

  it('returns empty map when nothing scheduled on the day', () => {
    const { result } = renderHook(() => useDayWeather({ schedule: {}, selectedMonth: month, selectedDay: String(day) }));
    expect(result.current).toEqual({});
    expect(fetchWeatherAndTide).not.toHaveBeenCalled();
  });

  it('dedupes trail ids across multiple slots', async () => {
    const schedule = {
      [abbr]: { [day]: [{ trail_id: 'trail-1' }, { trail_id: 'trail-1' }] },
    };
    const { result } = renderHook(() => useDayWeather({ schedule, selectedMonth: month, selectedDay: String(day), trails: trailsWithCoords }));
    await waitFor(() => {
      expect(result.current['trail-1']).toEqual({ temp: 70, rain: 10 });
    });
    expect(fetchWeatherAndTide).toHaveBeenCalledTimes(1);
  });

  it('skips entries without a trail id', async () => {
    const schedule = {
      [abbr]: { [day]: [{ trail_id: null }, { trail_id: 'trail-1' }] },
    };
    const { result } = renderHook(() => useDayWeather({ schedule, selectedMonth: month, selectedDay: String(day), trails: trailsWithCoords }));
    await waitFor(() => {
      expect(Object.keys(result.current)).toEqual(['trail-1']);
    });
  });

  it('passes stationId to fetchWeatherAndTide when trail has tideStationId', async () => {
    fetchWeatherAndTide.mockImplementation(async () => ({ temp: 70, rain: 10, tide: 3.2 }));
    const { result, unmount } = renderHook(() => useDayWeather({
      schedule: scheduleWithHike,
      selectedMonth: month,
      selectedDay: String(day),
      trails: [{ id: 'trail-1', trailHeadLat: 47.6, trailHeadLon: -122.3, tideStationId: '9447130' }],
    }));
    await waitFor(() => {
      expect(result.current['trail-1']).toEqual({ temp: 70, rain: 10, tide: 3.2 });
    });
    expect(fetchWeatherAndTide).toHaveBeenCalledWith(47.6, -122.3, expect.any(Date), '9447130');
    unmount();
    fetchWeatherAndTide.mockImplementation(async () => ({ temp: 70, rain: 10 }));
  });

  it('skips trails without trailHead coordinates', async () => {
    const { result } = renderHook(() => useDayWeather({
      schedule: scheduleWithHike,
      selectedMonth: month,
      selectedDay: String(day),
      trails: [{ id: 'trail-1' }],
    }));
    await waitFor(() => {
      expect(result.current['trail-1']).toBeUndefined();
    });
    expect(fetchWeatherAndTide).not.toHaveBeenCalled();
  });
});
