import { useState, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTrails } from '../hooks/useTrails';
import { useFilters } from '../hooks/useFilters';
import { useTooltips } from '../hooks/useTooltips';
import { useApiKey } from '../hooks/useApiKey';

import FilterPanel from '../components/FilterPanel';
import SaveStatusBadge from '../components/shared/SaveStatusBadge';
import { useMonthContext } from '../contexts/MonthContext';
import { useScheduleSettings } from '../contexts/ScheduleSettingsContext';
import { getTrailName } from '../utils/data';
import TrailCard from '../components/TrailCard';
import LoadingSpinner from '../components/LoadingSpinner';
import SwapConfirmationModal from '../components/SwapConfirmationModal';
import MoveHikeModal from '../components/MoveHikeModal';
import { MONTH_NAMES, MONTH_ABBR, DEFAULT_FILTERS } from '../utils/constants';
import LeaderEdit from '../components/LeaderEdit';
import { filterTrails, sortTrails, buildLastHikeMap } from '../utils/filterTrails';
import { getNoaaTideUrl, safeWebLink } from '../utils/url.js';
import { createDate, getMonthKey, getHikeSlotsForMonth } from '../utils/dateUtils';
import { showToast } from '../hooks/useToast';
import { useHikeDays, useMaxHikesPerDay } from '../hooks/useHikeDays';
import { useGpxActions } from '../hooks/useGpxActions';
import { getDayEntries, setDayEntry, clearDayEntry } from '../utils/scheduleFormat';
import { useTrailDetails } from '../hooks/useTrailDetails';
import { useScheduleData } from '../hooks/useScheduleData';
import { useScheduleDragDrop } from '../hooks/useScheduleDragDrop';
import { updateLeader } from '../utils/scheduleActions';
import { getDayName, getHikeDaysLabel, slotLetter } from '../utils/config';
import { START_OFFSET_OPTIONS, normalizeStartOffset } from '../utils/etc';
import { generateReportHtml, esc } from '../utils/report';
import { openHtmlInNewTab } from '../utils/io';
import { useDayContext } from '../contexts/DayContext';
import { DAY_NAMES } from '../utils/constants';

// Distinct color per day-of-week so all 7 days are visually distinguishable.
const DAY_COLORS = {
  0: 'text-red-600',      // Sunday
  1: 'text-blue-600',     // Monday
  2: 'text-green-600',    // Tuesday
  3: 'text-cyan-600',     // Wednesday
  4: 'text-indigo-600',   // Thursday
  5: 'text-purple-600',   // Friday
  6: 'text-amber-600',    // Saturday
};

export default function ScheduleBuilder() {
  const { trails, loading, lookup, schedule: scheduleData } = useTrails();
  const trailDetails = useTrailDetails();
  const navigate = useNavigate();
  const { filters, setFilters } = useFilters(trails, trailDetails);
  const { title: tt } = useTooltips();
  const { selectedMonth, selectedYear, setSelectedMonthKey } = useMonthContext();
  const { selectedDay, setSelectedDay } = useDayContext();
  const hasApiKey = useApiKey();
  const [pendingSwap, setPendingSwap] = useState(null);
  const year = selectedYear;

  const {
    scheduleStore, setScheduleStore,
    saveStatus, weatherMap, debugMode,
    hikeTrailMap, fetchWeatherForAll,
  } = useScheduleSettings();

  const {
    assignedHikes,
    hikeDates,
    findTrailById,
    trailIndexToId,
    dragData,
    setDragData,
    handleDragStart,
    handleDragEnd,
  } = useScheduleData({ trails, scheduleStore, selectedMonth, year });

  // Months in the current quarter (based on selectedMonth).
  const quarterMonths = useMemo(() => {
    const qStart = Math.floor(selectedMonth / 3) * 3;
    return [qStart, qStart + 1, qStart + 2];
  }, [selectedMonth]);

  // Quarter output months: the 3 quarter months + next quarter's first month (boundary, days 1-2 only).
  const quarterOutputMonths = useMemo(() => {
    const months = quarterMonths.map(m => ({ month: m, year, boundary: false }));
    const nextMonth = (quarterMonths[2] + 1) % 12;
    const nextYear = quarterMonths[2] === 11 ? year + 1 : year;
    months.push({ month: nextMonth, year: nextYear, boundary: true });
    return months;
  }, [quarterMonths, year]);

  // Collect leaders from the current quarter + boundary (for the leader-view filter).
  const allLeaders = useMemo(() => {
    const leaders = new Set();
    for (const { month, year: mYear, boundary } of quarterOutputMonths) {
      const monthKey = getMonthKey(mYear, month);
      const monthData = scheduleStore[monthKey] || {};
      Object.entries(monthData).forEach(([dayStr, dayEntries]) => {
        const day = Number(dayStr);
        if (boundary && day > 2) return;
        const entries = Array.isArray(dayEntries) ? dayEntries : [dayEntries];
        entries.forEach((entry) => {
          if (entry?.leader) leaders.add(entry.leader);
        });
      });
    }
    return Array.from(leaders).sort();
  }, [scheduleStore, quarterOutputMonths]);

  // Collect leaders from current + past quarter (for the edit datalist).
  const editLeaders = useMemo(() => {
    const leaders = new Set();
    const collect = (months, yr) => {
      for (const m of months) {
        const monthKey = getMonthKey(yr, m);
        const monthData = scheduleStore[monthKey] || {};
        Object.values(monthData).forEach((dayEntries) => {
          const entries = Array.isArray(dayEntries) ? dayEntries : [dayEntries];
          entries.forEach((entry) => {
            if (entry?.leader) leaders.add(entry.leader);
          });
        });
      }
    };
    collect(quarterMonths, year);
    const qStart = Math.floor(selectedMonth / 3) * 3;
    const pastQStart = (qStart - 3 + 12) % 12;
    const pastYear = qStart === 0 ? year - 1 : year;
    collect([pastQStart, pastQStart + 1, pastQStart + 2], pastYear);
    return Array.from(leaders).sort();
  }, [scheduleStore, quarterMonths, year, selectedMonth]);

  const [leaderEdit, setLeaderEdit] = useState(null);
  const [moveSource, setMoveSource] = useState(null);
  const [leaderFilter, setLeaderFilter] = useState(null);
  const hikeDays = useHikeDays();
  const maxHikesPerDay = useMaxHikesPerDay();
  const { isDownloading, downloadGpx, openTrailhead } = useGpxActions();

  const scheduledMap = useMemo(() => {
    const map = {};
    Object.entries(assignedHikes).forEach(([day, entries]) => {
      (Array.isArray(entries) ? entries : [entries]).forEach((entry) => {
        if (entry?.trail_id) {
          if (!map[entry.trail_id]) map[entry.trail_id] = [];
          map[entry.trail_id].push(Number(day));
        }
      });
    });
    return map;
  }, [assignedHikes]);

  const updateMonthSchedule = useCallback((monthKey, updater) => {
    setScheduleStore(prev => {
      const current = prev[monthKey] || {};
      const next = updater(current);
      return { ...prev, [monthKey]: next };
    });
  }, [setScheduleStore]);

  // Hike dates across the full quarter + boundary (used when leaderFilter is active).
  const quarterDates = useMemo(() => {
    if (leaderFilter === null) return [];
    const dates = [];
    for (const { month, year: mYear, boundary } of quarterOutputMonths) {
      const monthDates = getHikeSlotsForMonth(mYear, month, hikeDays, maxHikesPerDay);
      const filtered = boundary ? monthDates.filter(d => d.day === 1 || d.day === 2) : monthDates;
      filtered.forEach(d => dates.push({ ...d, month, year: mYear }));
    }
    return dates;
  }, [leaderFilter, quarterOutputMonths, hikeDays, maxHikesPerDay]);

  // Move/Copy destinations: every hike slot of the quarter (the month is part of
  // each option, so a hike can be re-slotted into any month of the quarter).
  const quarterSlots = useMemo(() => {
    const slots = [];
    for (const month of quarterMonths) {
      for (const slot of getHikeSlotsForMonth(year, month, hikeDays, maxHikesPerDay)) {
        slots.push({ ...slot, month, year });
      }
    }
    return slots;
  }, [quarterMonths, year, hikeDays, maxHikesPerDay]);

  const getSlotEntry = useCallback((slot) => {
    const monthKey = getMonthKey(slot.year ?? year, slot.month ?? selectedMonth);
    return getDayEntries(scheduleStore[monthKey] || {}, slot.day)[slot.slot] || null;
  }, [scheduleStore, year, selectedMonth]);

  // Follow a move to its destination (same calls the header nav makes), so a
  // hike moved to another month is on screen instead of off-page.
  const revealSlot = useCallback(({ day, month, year: slotYear }) => {
    const monthKey = getMonthKey(slotYear, month);
    if (monthKey !== getMonthKey(year, selectedMonth)) setSelectedMonthKey(monthKey);
    if (day) setSelectedDay(String(day));
  }, [year, selectedMonth, setSelectedMonthKey, setSelectedDay]);

  const matchesLeaderFilter = useCallback((entry) => {
    if (leaderFilter === null) return true;
    if (leaderFilter === '') return !entry?.leader;
    return entry?.leader?.toLowerCase() === leaderFilter.toLowerCase();
  }, [leaderFilter]);

  const activeDates = leaderFilter !== null ? quarterDates : hikeDates;

  const getEntryForSlot = useCallback((slot) => {
    const month = leaderFilter !== null ? slot.month : selectedMonth;
    const slotYear = leaderFilter !== null ? (slot.year || year) : year;
    const monthKey = getMonthKey(slotYear, month);
    const monthData = scheduleStore[monthKey] || {};
    return getDayEntries(monthData, slot.day)[slot.slot] || { trail_id: null, early_start: 0, leader: '' };
  }, [leaderFilter, selectedMonth, year, scheduleStore]);

  const setStartOffsetForMonth = useCallback((day, slotIdx, offset, month) => {
    if (!hasApiKey) return;
    const monthKey = getMonthKey(year, month);
    const monthData = scheduleStore[monthKey] || {};
    const entry = getDayEntries(monthData, day)[slotIdx];
    if (!entry?.trail_id) return;
    updateMonthSchedule(monthKey, prev => setDayEntry(prev, day, slotIdx, { ...entry, early_start: offset }));
  }, [year, scheduleStore, updateMonthSchedule, hasApiKey]);

  const removeHikeForMonth = useCallback((day, slotIdx, month) => {
    if (!hasApiKey) return;
    updateMonthSchedule(getMonthKey(year, month), prev => clearDayEntry(prev, day, slotIdx));
  }, [year, updateMonthSchedule, hasApiKey]);

  const filteredHikes = useMemo(() => {
    const filtered = filterTrails(hikeTrailMap, filters, trailDetails);
    const sorted = sortTrails(filtered, filters, trailDetails, weatherMap, buildLastHikeMap(scheduleData));
    return sorted;
  }, [hikeTrailMap, filters, trailDetails, weatherMap, scheduleData]);

  const {
    confirmSwap,
    cancelSwap,
    handleDropOnDate,
    handleDropOnAvailable,
    moveHike,
  } = useScheduleDragDrop({
    scheduleStore,
    selectedMonth,
    year,
    dragData,
    setDragData,
    pendingSwap,
    setPendingSwap,
    findTrailById,
    trailIndexToId,
    updateScheduleFn: updateMonthSchedule,
    hasApiKey,
  });

  // A move to another month leaves nothing visible behind on the month that is
  // on screen, so jump to the destination and say where it went. Occupied
  // targets open the swap dialog first (it names both months); that path jumps
  // from handleConfirmSwap once the write actually happens.
  const handleMove = useCallback((source, day, slot, target) => {
    const targetMonth = target?.month ?? selectedMonth;
    const targetYear = target?.year ?? year;
    const occupied = !!getSlotEntry({ day, slot, month: targetMonth, year: targetYear })?.trail_id;
    moveHike(source, day, slot, target);
    if (occupied) return;
    revealSlot({ day, month: targetMonth, year: targetYear });
    if (targetMonth !== selectedMonth || targetYear !== year) {
      showToast(`${source.duplicate ? 'Copied' : 'Moved'} to ${MONTH_ABBR[targetMonth]} ${day}`, 'success');
    }
  }, [moveHike, getSlotEntry, revealSlot, selectedMonth, year]);

  const handleConfirmSwap = useCallback(() => {
    if (pendingSwap) {
      revealSlot({
        day: pendingSwap.targetDay,
        month: pendingSwap.targetMonth ?? selectedMonth,
        year: pendingSwap.targetYear ?? year,
      });
    }
    confirmSwap();
  }, [pendingSwap, revealSlot, selectedMonth, year, confirmSwap]);



    const hikeCards = useMemo(() => {
       return filteredHikes.reduce((cards, item) => {
         const trail = item.trail;
         if (!trail) return cards;
         const scheduledDays = scheduledMap[trail.id];
         cards.push(
          <div
             key={`${trail.id}-${item.hikeIndex}`}
              draggable={hasApiKey}
               onDragStart={hasApiKey ? (e) => handleDragStart(e, item.hikeIndex, null, null, trail.id, false, '') : undefined}
              onDragEnd={handleDragEnd}
              className={`mb-3 break-inside-avoid ${hasApiKey ? 'cursor-grab active:cursor-grabbing select-none' : ''}`}
              title={hasApiKey ? tt('Drag to schedule on a date') : 'API key required to schedule hikes'}
              aria-label={`Drag ${getTrailName(trail)} to schedule on a date`}
           >
             <div className="relative">
                <TrailCard
                   trail={trail}
                   isActive={false}
                   selectedMonths={filters.months}
                   weather={weatherMap[trail.id]}
                   hikeDate={scheduledDays && scheduledDays.length
                     ? createDate(year, selectedMonth, Math.min(...scheduledDays))
                     : undefined}
                 />
             {debugMode && (
               <div className="absolute top-2 left-2 bg-gray-700 text-white text-xs font-bold w-6 h-6 rounded-full flex items-center justify-center">
                 {item.hikeIndex}
               </div>
             )}
             {scheduledDays && scheduledDays.length > 0 && (
               <div className="absolute top-2 right-2 bg-blue-600 text-white text-xs font-bold px-2 py-0.5 rounded-full" title={`Scheduled: ${scheduledDays.join(', ')}`}>
                 {scheduledDays.length === 1 ? `Day ${scheduledDays[0]}` : `${scheduledDays.length} dates`}
               </div>
             )}
              <button
                type="button"
                onClick={() => setMoveSource({ hikeIndex: item.hikeIndex, sourceDay: null, sourceSlot: null, trailId: trail.id, earlyStart: false, leader: '' })}
                disabled={!hasApiKey}
                className={`absolute bottom-2 right-2 text-xs font-bold px-2 py-1 rounded ${hasApiKey ? 'bg-green-600 hover:bg-green-700 text-white' : 'bg-gray-100 text-gray-300 cursor-not-allowed'}`}
                title={!hasApiKey ? 'API key required' : tt('Move to another date')}
                aria-label={`Move ${getTrailName(trail)} to another date`}
              >
                Move
              </button>
           </div>
         </div>
       );
       return cards;
     }, []);
  }, [filteredHikes, handleDragStart, handleDragEnd, debugMode, filters.months, tt, weatherMap, hasApiKey, scheduledMap, year, selectedMonth]);

  if (loading) {
    return <LoadingSpinner message="Loading trails..." />;
  }

  if (!scheduleData) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <p className="text-gray-600">Schedule data not loaded. Run `python match_schedule.py` first.</p>
        </div>
      </div>
    );
  }

  return (
    <>


        <div className="flex gap-6">
          {/* Left Panel - Available Hikes */}
          <div className="flex-[4]">
            <FilterPanel
              filters={filters}
              setFilters={setFilters}
              lookup={lookup}
              resetFilters={() => setFilters({ ...DEFAULT_FILTERS })}
              totalCount={trails.length}
              filteredCount={filteredHikes.length}
              onRainSort={fetchWeatherForAll}
            />
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
              <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-gray-800">
                  Available Hikes ({filteredHikes.length})
                </h3>
                {filteredHikes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const day = parseInt(selectedDay) || 1;
                      const date = createDate(year, selectedMonth, day);
                      const dateStr = `${DAY_NAMES[date.getDay()]}, ${MONTH_NAMES[selectedMonth]} ${day}`;
                      const entries = filteredHikes.map(item => ({
                        dateStr,
                        trail: item.trail,
                        trailDetails: trailDetails,
                        earlyStart: false,
                      }));
                      const title = `${dateStr} — Filtered Hikes`;
                      openHtmlInNewTab(generateReportHtml(entries, title));
                    }}
                    className="text-xs font-medium text-blue-600 hover:text-blue-800"
                    title={tt('Generate report of filtered hikes')}
                  >
                    Report
                  </button>
                )}
              </div>
               <div
                 className="p-4"
                 onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'; }}
                 onDrop={(e) => {
                   e.preventDefault();
                   handleDropOnAvailable(dragData?.sourceDay, dragData?.sourceSlot);
                 }}
                 title={tt('Drag hikes here to schedule')}
               >
                {filteredHikes.length === 0 ? (
                  <div className="text-center py-12">
                    <svg className="mx-auto h-12 w-12 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <h3 className="mt-2 text-sm font-medium text-gray-900">No hikes found</h3>
                    <p className="mt-1 text-sm text-gray-500">Try adjusting your filters or search terms.</p>
                  </div>
                ) : (
                  <div className="columns-1 md:columns-2 lg:columns-3 gap-3 pr-1">
                    {hikeCards}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right Panel - Dates */}
          <div className="flex-[1]">
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
              <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-gray-800">
                   {leaderFilter !== null
                     ? `${leaderFilter === '' ? 'No Leader' : leaderFilter} — ${MONTH_ABBR[quarterMonths[0]]}–${MONTH_ABBR[quarterMonths[2]]} ${year}`
                     : `${MONTH_NAMES[selectedMonth]} ${year} — ${getHikeDaysLabel()}`}
                 </h3>
                <div className="flex items-center gap-2">
                  <SaveStatusBadge saveStatus={saveStatus} />
                  <select
                    className="text-xs border border-gray-300 rounded px-1.5 py-0.5 bg-white"
                    value={leaderFilter === null ? '' : (leaderFilter === '' ? '__none__' : leaderFilter)}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '') setLeaderFilter(null);
                      else if (val === '__none__') setLeaderFilter('');
                      else setLeaderFilter(val);
                    }}
                    title={tt('Filter by leader (shows quarter view)')}
                  >
                    <option value="">Leader View</option>
                    <option value="__none__">No Leader</option>
                    {allLeaders.map(leader => (
                      <option key={leader} value={leader}>{leader}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="text-xs font-medium text-blue-600 hover:text-blue-800"
                    title={leaderFilter !== null ? tt('Report for this leader') : tt('Open a combined report for all leaders')}
                    onClick={() => {
                      const leadersToReport = leaderFilter !== null
                        ? [leaderFilter]
                        : allLeaders;
                      const sections = [];
                      for (const leader of leadersToReport) {
                        const entries = [];
                        for (const { month: m, year: mYear, boundary } of quarterOutputMonths) {
                          const monthKey = getMonthKey(mYear, m);
                          const monthData = scheduleStore[monthKey] || {};
                          for (const [dayStr, dayEntries] of Object.entries(monthData)) {
                            const day = Number(dayStr);
                            if (boundary && day > 2) continue;
                            const list = Array.isArray(dayEntries) ? dayEntries : [dayEntries];
                            for (const entry of list) {
                              const match = leader === ''
                                ? !entry?.leader
                                : entry?.leader?.toLowerCase() === leader.toLowerCase();
                              if (match && entry?.trail_id) {
                                const trail = trails.find(t => t.id === entry.trail_id);
                                if (trail) {
                                  const monthAbbr = MONTH_ABBR[m] || '';
                                  const date = createDate(mYear, m, day);
                                  entries.push({
                                    dateStr: `${DAY_NAMES[date.getDay()]}, ${monthAbbr} ${day}`,
                                    date,
                                    trail,
                                    trailDetails,
                                    earlyStart: entry.early_start || false,
                                  });
                                }
                              }
                            }
                          }
                        }
                        if (entries.length > 0) {
                          // Chronological: dateStr starts with the weekday name, so
                          // localeCompare would order by weekday, not by date.
                          entries.sort((a, b) => a.date - b.date);
                          const reportHtml = generateReportHtml(entries, `${leader === '' ? 'No Leader' : leader} — All Hikes`);
                          const body = reportHtml.split('<body>')[1]?.split('</body>')[0] || '';
                          sections.push(`<h2>${esc(leader === '' ? 'No Leader' : leader)}</h2>${body.replace(/<h1>.*?<\/h1>/s, '')}`);
                        }
                      }
                      const title = leaderFilter !== null
                        ? esc(`${leaderFilter === '' ? 'No Leader' : leaderFilter} — ${MONTH_ABBR[quarterMonths[0]]}–${MONTH_ABBR[quarterMonths[2]]} ${year}`)
                        : esc(`All Leaders — ${MONTH_ABBR[quarterMonths[0]]}–${MONTH_ABBR[quarterMonths[2]]} ${year}`);
                      const combined = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title}</title>
<style>
  body { font-family: Arial, sans-serif; font-size: 18px; line-height: 1.5; margin: 40px; color: #222; }
  h1 { font-size: 24pt; font-weight: bold; margin-bottom: 30px; }
  h2 { font-size: 20pt; font-weight: bold; margin-top: 40px; border-bottom: 2px solid #ccc; padding-bottom: 8px; }
  .entry { margin-bottom: 28px; }
  .entry-header { font-size: 18pt; font-weight: bold; white-space: pre-wrap; }
  .early-start { color: red; }
  .entry-desc { font-size: 18pt; margin-top: 4px; white-space: pre-line; }
  .entry-link { font-size: 18pt; margin-top: 6px; }
  .entry-link a { color: blue; }
</style>
</head>
<body>
<h1>${title}</h1>
${sections.join('\n')}
</body>
</html>`;
                      openHtmlInNewTab(combined);
                    }}
                  >
                    All
                  </button>
                </div>
              </div>
              <div className="p-4 max-h-[calc(100vh-14rem)] overflow-y-auto">
                <div className="space-y-3">
                    {activeDates.map((slot) => {
                      const day = slot.day;
                      const slotIdx = slot.slot;
                      const month = leaderFilter !== null ? slot.month : selectedMonth;
                      const slotYear = leaderFilter !== null ? (slot.year || year) : year;
                      const dayOfWeek = createDate(slotYear, month, day).getDay();

                        const entry = getEntryForSlot(slot);
                        if (leaderFilter !== null && !matchesLeaderFilter(entry)) return null;

                        const trailId = entry.trail_id;
                        const earlyStart = normalizeStartOffset(entry.early_start);
                        const leader = entry.leader;
                         const trail = findTrailById(trailId);
                         const displayHikeName = trail ? getTrailName(trail) : trailId;
                        const sameDaySlots = activeDates.filter(s => (leaderFilter !== null ? s.month === month : true) && s.day === day);
                        const hasMultipleSlots = sameDaySlots.length > 1;

                       return (
                         <div
                           key={`${month}-${day}-${slotIdx}`}
                            draggable={!!trailId && leaderFilter === null && hasApiKey}
                            onDragStart={trailId && leaderFilter === null && hasApiKey ? (e) => handleDragStart(e, null, day, slotIdx, trailId, earlyStart, leader) : undefined}
                            onDragEnd={leaderFilter === null && hasApiKey ? handleDragEnd : undefined}
                            onDragOver={leaderFilter === null && hasApiKey ? (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'; e.currentTarget.classList.add('bg-green-50'); } : undefined}
                            onDragLeave={leaderFilter === null && hasApiKey ? (e) => { e.currentTarget.classList.remove('bg-green-50'); } : undefined}
                            onDrop={leaderFilter === null && hasApiKey ? (e) => {
                             e.preventDefault();
                             e.currentTarget.classList.remove('bg-green-50');
                             handleDropOnDate(day, slotIdx);
                           } : undefined}
                           onDoubleClick={() => trailId && hasApiKey && navigate(`/trail/${trailId}?edit=true`)}
                             className={`border-2 rounded-lg p-3 transition-all ${!!trailId && leaderFilter === null && hasApiKey ? 'select-none ' : ''}${
                               trailId && trail
                                 ? 'border-green-300 bg-green-50 cursor-pointer'
                                 : trailId
                                   ? 'border-amber-300 bg-amber-50 cursor-pointer'
                                   : 'border-dashed border-gray-300 hover:border-green-300 hover:bg-green-50'
                             }`}
                            style={{ opacity: dragData?.sourceDay === day ? 0.4 : 1 }}
                           title={trailId ? tt('Double-click to edit trail (requires API key)') : tt('Drop a hike here to schedule')}
                           aria-label={trailId ? `${MONTH_ABBR[month]} ${day}, ${getDayName(dayOfWeek)}: ${displayHikeName}` : `Empty slot on ${MONTH_ABBR[month]} ${day}`}
                        >
                           <div className="flex items-start gap-3">
                              <div className="text-center flex-shrink-0">
                                  <div className={`text-2xl font-bold ${DAY_COLORS[dayOfWeek] || 'text-gray-600'}`}>
                                    {day}
                                  </div>
                                   <div className="text-xs text-gray-500">{getDayName(dayOfWeek)}</div>
                                   {leaderFilter !== null && (
                                     <div className="text-[10px] text-gray-400">{MONTH_ABBR[month]}</div>
                                   )}
                                </div>
                               <div className="flex-1 min-w-0">
                                 {trailId && trail ? (
                                   <>
                                     <div className="flex items-center gap-1.5 flex-wrap">
                                       {hasMultipleSlots && (
                                         <span className="text-[10px] font-bold bg-gray-200 px-1.5 py-0.5 rounded text-gray-600 uppercase">
                                           {slotLetter(slotIdx)}
                                         </span>
                                       )}
                                       <span className="text-base font-semibold text-gray-900 truncate">
                                         {getTrailName(trail)}
                                       </span>
                                        {earlyStart !== 0 && <span className={`text-sm font-bold ${earlyStart > 0 ? 'text-green-700' : 'text-orange-500'}`} title={`Start offset: ${earlyStart > 0 ? '+' : ''}${earlyStart}m`}>{earlyStart > 0 ? `+${earlyStart}m` : `${earlyStart}m`}</span>}
                                      </div>
                                        <button
                                           type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              if (!hasApiKey) return;
                                              setLeaderEdit({ day, slotIdx, month });
                                            }}
                                            // A double-click on the leader must NOT reach the card's
                                            // onDoubleClick (navigates to trail edit); stopPropagation
                                            // on onClick does not cover dblclick events.
                                            onDoubleClick={(e) => e.stopPropagation()}
                                           disabled={!hasApiKey}
                                           className={`mt-1 w-full text-xs border rounded px-1.5 py-0.5 text-left truncate transition-colors ${
                                             !hasApiKey
                                               ? 'border-gray-200 bg-gray-50 text-gray-300 cursor-not-allowed'
                                               : leader
                                               ? 'border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100 cursor-pointer'
                                               : 'border-gray-300 text-gray-400 hover:bg-gray-50 cursor-pointer'
                                           }`}
                                           title={!hasApiKey ? 'API key required to set leader' : 'Click to set leader'}
                                         >
                                          {leader || 'Set Leader'}
                                        </button>
                                         {leaderEdit && leaderEdit.day === day && leaderEdit.slotIdx === slotIdx && leaderEdit.month === month && (
                                             <LeaderEdit
                                               initialLeader={leader}
                                                leaders={editLeaders}
                                               tt={tt}
                                               onSave={async (newLeader) => {
                                                 const monthKey = getMonthKey(year, month);
                                                 const current = scheduleStore[monthKey] || {};
                                                 const existingEntry = getDayEntries(current, day)[slotIdx] || { trail_id: null, early_start: false, leader: '' };
                                                 const updated = setDayEntry(current, day, slotIdx, { ...existingEntry, leader: newLeader });
                                                 const newStore = { ...scheduleStore, [monthKey]: updated };
                                                 setScheduleStore(newStore);
                                                 await updateLeader(newStore, month, day, slotIdx, newLeader, year);
                                                 setLeaderEdit(null);
                                               }}
                                              onCancel={() => setLeaderEdit(null)}
                                            />
                                        )}
                                  </>
                                ) : trailId ? (
                                 <div className="text-sm text-amber-600 italic">
                                   Trail not found (ID: {trailId})
                                 </div>
                                ) : (
                                 <div className="text-sm text-gray-400 italic">
                                   Drop hike here
                                 </div>
                                )}
                              </div>
                          </div>
                            {trailId && (
                              <div className="flex items-center gap-1 ml-3">
                                 <select
                                   value={normalizeStartOffset(earlyStart)}
                                    onChange={(e) => setStartOffsetForMonth(day, slotIdx, Number(e.target.value), month)}
                                   disabled={!hasApiKey}
                                   className={`text-xs border border-gray-300 rounded px-1 py-0.5 bg-white ${!hasApiKey ? 'opacity-50 cursor-not-allowed' : ''}`}
                                   title={!hasApiKey ? 'API key required to change start time offset' : tt('Start time offset')}
                                  aria-label="Start time offset"
                                >
                                  {START_OFFSET_OPTIONS.map(opt => (
                                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                                  ))}
                                </select>
                               {trail?.hasGpx && (
                                 <>
                                     <button
                                        onClick={() => downloadGpx(trailId, getTrailName(trail))}
                                       disabled={isDownloading(trailId)}
                                       className="text-green-600 hover:text-green-800 transition-colors disabled:opacity-50"
                                       title={tt('Download GPX file')}
                                       aria-label={`Download GPX for ${getTrailName(trail)}`}
                                     >
                                       <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4-4V4" />
                                      </svg>
                                    </button>
                                     <button
                                       onClick={() => openTrailhead(trail)}
                                       className="text-blue-600 hover:text-blue-800 transition-colors"
                                       title={tt('Open trailhead in Google Maps')}
                                       aria-label={`Open trailhead for ${getTrailName(trail)} in Google Maps`}
                                     >
                                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                       <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                                       <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                                     </svg>
                                   </button>
                                  </>
                                )}
                                {trail?.tideStationId && (
                                  <a
                                      draggable={false} href={getNoaaTideUrl(trail.tideStationId, createDate(year, month, day))}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                     className="text-blue-600 hover:text-blue-800 transition-colors"
                                     title={`NOAA Tide Station ${trail.tideStationId}`}
                                     aria-label={`View NOAA tide predictions for ${getTrailName(trail)}`}
                                   >
                                     <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 15c2-1 4-1 6 0s4 1 6 0 4-1 6 0" />
                                    </svg>
                                  </a>
                                )}
                                {trail?.webLink && safeWebLink(trail.webLink) && (
                                  <a
                                    draggable={false} href={safeWebLink(trail.webLink)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                     className="text-blue-600 hover:text-blue-800 transition-colors"
                                     title={trail.webLink}
                                     aria-label={`Open web link for ${getTrailName(trail)}`}
                                   >
                                     <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                                    </svg>
                                  </a>
                                )}
                                 {leaderFilter === null && (
                                   <>
                                  <button
                                    onClick={() => setMoveSource({ hikeIndex: null, sourceDay: day, sourceSlot: slotIdx, sourceMonth: month, sourceYear: slotYear, trailId, earlyStart, leader, duplicate: false })}
                                    disabled={!hasApiKey}
                                    className={`transition-colors text-xs font-medium ${hasApiKey ? 'text-blue-600 hover:text-blue-800' : 'text-gray-300 cursor-not-allowed'}`}
                                    title={!hasApiKey ? 'API key required' : tt('Move to another date')}
                                    aria-label={`Move ${displayHikeName || 'hike'} to another date`}
                                  >
                                    Move
                                  </button>
                                  <button
                                    onClick={() => setMoveSource({ hikeIndex: null, sourceDay: day, sourceSlot: slotIdx, sourceMonth: month, sourceYear: slotYear, trailId, earlyStart, leader, duplicate: true })}
                                    disabled={!hasApiKey}
                                    className={`transition-colors text-xs font-medium ${hasApiKey ? 'text-green-600 hover:text-green-800' : 'text-gray-300 cursor-not-allowed'}`}
                                    title={!hasApiKey ? 'API key required' : tt('Duplicate to another date')}
                                    aria-label={`Duplicate ${displayHikeName || 'hike'} to another date`}
                                  >
                                    Copy
                                  </button>
                                   </>
                                 )}
                                  <button
                                    onClick={() => removeHikeForMonth(day, slotIdx, month)}
                                     disabled={!hasApiKey}
                                     className={`transition-colors ${hasApiKey ? 'text-red-400 hover:text-red-600' : 'text-gray-300 cursor-not-allowed'}`}
                                     title={!hasApiKey ? 'API key required' : tt('Remove hike from this date')}
                                     aria-label={`Remove ${displayHikeName || 'hike'} from ${MONTH_ABBR[month]} ${day}`}
                                  >
                                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                   <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                 </svg>
                               </button>
                                </div>
                           )}
                        </div>
                      );
                    })}
                </div>
              </div>
            </div>
          </div>
        </div>
        <MoveHikeModal
          open={!!moveSource}
          source={moveSource}
          duplicate={moveSource?.duplicate || false}
          slotOptions={quarterSlots}
          getSlotEntry={getSlotEntry}
          findTrailById={findTrailById}
          year={year}
          selectedMonth={selectedMonth}
          onMove={handleMove}
          onClose={() => setMoveSource(null)}
        />
        <SwapConfirmationModal
            pendingSwap={pendingSwap}
            onConfirm={handleConfirmSwap}
            onCancel={cancelSwap}
          />
      </>
  );
}
