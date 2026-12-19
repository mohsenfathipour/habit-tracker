import { getEntry, entriesFor } from './store.js';
import { todayKey, addDays, weekday } from './dates.js';

// habit.days: array of weekday numbers (0 = Sunday). Missing/empty/all 7 = every day.
export const isEveryDay = (habit) => !Array.isArray(habit.days) || habit.days.length === 0 || habit.days.length === 7;
export const isScheduled = (habit, k) => isEveryDay(habit) || habit.days.includes(weekday(k));

// Checklist items for a given day: habit.checklist = { mode: 'same' | 'perDay', lists: { all: [...], '1': [...] } }
export function itemsFor(habit, dateKey) {
  const c = habit.checklist;
  if (!c || !c.lists) return [];
  return (c.mode === 'perDay' ? c.lists[String(weekday(dateKey))] : c.lists.all) || [];
}

// A day "counts" when: check -> done; count -> value >= target; avoid -> no slip logged;
// checklist -> every item ticked (entry.total is the list size snapshotted that day).
export function isDone(habit, entry) {
  if (habit.type === 'avoid') return !(entry && entry.value > 0);
  if (habit.type === 'count') return !!entry && entry.value >= (habit.target || 1);
  if (habit.type === 'checklist') return !!entry && (entry.total ? entry.value >= entry.total : entry.value > 0);
  return !!entry && entry.value > 0;
}

// 0..1 intensity for heatmaps.
export function level(habit, entry) {
  if (habit.type === 'count') {
    const v = entry ? entry.value : 0;
    return Math.max(0, Math.min(1, v / (habit.target || 1)));
  }
  if (habit.type === 'checklist' && entry?.total) return Math.max(0, Math.min(1, entry.value / entry.total));
  return isDone(habit, entry) ? 1 : 0;
}

// First day stats are measured from.
export function startOf(habit) {
  let start = habit.startDate || todayKey();
  if (habit.type !== 'avoid') {
    for (const e of entriesFor(habit.id)) {
      if (e.value > 0 && e.date < start) start = e.date;
    }
  }
  return start;
}

export function computeStats(habit) {
  const today = todayKey();
  const start = startOf(habit);
  const windowStart = addDays(today, -29);

  let run = 0, best = 0, runBeforeToday = 0;
  let total = 0, done = 0, win = 0, winDone = 0;
  let todayScheduled = false, todayOk = false;

  for (let k = start; k <= today; k = addDays(k, 1)) {
    // Days off the schedule are skipped: they neither extend nor break a streak.
    if (!isScheduled(habit, k)) continue;
    const ok = isDone(habit, getEntry(habit.id, k));
    if (k === today) { runBeforeToday = run; todayScheduled = true; todayOk = ok; }
    if (ok) { run++; if (run > best) best = run; } else { run = 0; }

    // Today only counts toward rates once it's done (it's still in progress).
    const countDay = k !== today || ok || habit.type === 'avoid';
    if (countDay) {
      total++; if (ok) done++;
      if (k >= windowStart) { win++; if (ok) winDone++; }
    }
  }

  // For build habits an unfinished today doesn't break the streak yet.
  let current = run;
  if (todayScheduled && !todayOk) current = habit.type === 'avoid' ? 0 : runBeforeToday;

  return {
    current,
    best,
    rate30: win ? winDone / win : 0,
    rateAll: total ? done / total : 0,
    totalDone: done,
    start,
  };
}
