import * as store from './store.js';
import * as syncer from './sync.js';
import * as notify from './notify.js';
import { computeStats, isDone, level, startOf, isScheduled, isEveryDay, itemsFor } from './stats.js';
import { todayKey, addDays, formatDay, formatShort, weekday } from './dates.js';

const COLORS = ['#5b5bd6', '#0ea5e9', '#10b981', '#84cc16', '#f59e0b', '#f97316', '#ef4444', '#ec4899', '#a855f7', '#64748b'];
const MOODS = ['', '😞', '😕', '😐', '🙂', '😄'];
const TYPE_HINTS = {
  check: 'Mark it done once a day.',
  count: 'Reach a daily number, like 8 glasses of water.',
  checklist: 'Tick off a list of items. Done when every item is ticked.',
  avoid: 'Every day counts as clean unless you log a slip.',
};
const SECTIONS = [['morning', '🌅 Morning'], ['afternoon', '☀️ Afternoon'], ['evening', '🌙 Evening'], ['anytime', 'Anytime']];
const expanded = new Map(); // `${habitId}|${date}` -> bool (checklist panels opened/closed by the user)

// Week shown Monday-first; values are JS weekday numbers (0 = Sunday).
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const dayName = (d, style = 'short') =>
  new Date(2023, 0, 1 + d).toLocaleDateString(undefined, { weekday: style }); // 2023-01-01 was a Sunday

function scheduleText(habit) {
  if (isEveryDay(habit)) return 'Every day';
  const set = [...habit.days].sort((a, b) => a - b).join(',');
  if (set === '1,2,3,4,5') return 'Weekdays';
  if (set === '0,6') return 'Weekends';
  return WEEK.filter((d) => habit.days.includes(d)).map((d) => dayName(d)).join(', ');
}

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
let currentDay = todayKey();

// Tiny DOM builder. Text is always set via textContent (no HTML injection).
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const fmtNum = (n) => (Math.round(n * 100) / 100).toLocaleString();
const pct = (r) => `${Math.round(r * 100)}%`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---------- Routing ----------
function route() {
  const [, name = 'today', arg] = location.hash.split('/');
  document.querySelectorAll('.tabbar a').forEach((a) => {
    const active = a.dataset.tab === name || (name === 'habit' && a.dataset.tab === 'stats');
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  view.replaceChildren();
  if (name === 'stats') renderStats();
  else if (name === 'settings') renderSettings();
  else if (name === 'habit' && arg) renderHabit(decodeURIComponent(arg));
  else renderToday();
}

const BASE_TITLE = document.title; // SEO title from index.html, kept on the home screen

function setTitle(t, { home = false } = {}) {
  $('#title').textContent = t;
  document.title = home ? BASE_TITLE : `${t} · Habits`;
}

// ---------- Today ----------
function renderToday() {
  const today = todayKey();
  if (currentDay > today) currentDay = today;
  setTitle(formatDay(currentDay), { home: currentDay === today });

  const nav = h('div', { class: 'daynav' },
    h('button', { class: 'icon-btn', 'aria-label': 'Previous day', onclick: () => { currentDay = addDays(currentDay, -1); route(); } }, '‹'),
    h('button', {
      class: 'day-label', onclick: () => { currentDay = today; route(); },
      title: 'Jump to today',
    }, currentDay === today ? new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) : formatShort(currentDay)),
    h('button', {
      class: 'icon-btn', 'aria-label': 'Next day', disabled: currentDay >= today,
      onclick: () => { currentDay = addDays(currentDay, 1); route(); },
    }, '›'),
  );
  view.append(nav);

  const all = store.activeHabits();
  const started = (hb) => !hb.startDate || hb.startDate <= today;
  const list = all.filter((hb) => started(hb) && isScheduled(hb, currentDay));
  const off = all.filter((hb) => !list.includes(hb));
  if (!all.length) {
    view.append(h('div', { class: 'empty' },
      h('div', { class: 'empty-art' }, '🌱'),
      h('h2', {}, 'Start a habit'),
      h('p', { class: 'muted' }, 'Small things, done daily. Add something to build or something to avoid.'),
      h('button', { class: 'btn primary', onclick: () => openHabitDialog() }, 'Add your first habit'),
    ));
    return;
  }

  if (list.length) {
    const doneCount = list.filter((hb) => isDone(hb, store.getEntry(hb.id, currentDay))).length;
    view.append(h('div', { class: 'progress-summary' },
      h('div', { class: 'bar' }, h('div', { style: `width:${(doneCount / list.length) * 100}%` })),
      h('span', { class: 'muted' }, `${doneCount} of ${list.length} on track`),
    ));
    const byTime = (a, b) => (a.reminder || '99:99').localeCompare(b.reminder || '99:99');
    const groups = SECTIONS
      .map(([key, label]) => [key, label, list.filter((hb) => (hb.timeOfDay || 'anytime') === key).sort(byTime)])
      .filter(([, , items]) => items.length);
    const showHeaders = groups.length > 1 || groups[0][0] !== 'anytime';
    for (const [, label, items] of groups) {
      if (showHeaders) view.append(h('h3', { class: 'section-title' }, label));
      view.append(h('ul', { class: 'habit-list' }, items.map(habitRow)));
    }
  } else {
    view.append(h('div', { class: 'empty' },
      h('div', { class: 'empty-art' }, '😌'),
      h('h2', {}, 'Rest day'),
      h('p', { class: 'muted' }, 'Nothing is scheduled for this day.'),
    ));
  }

  if (off.length) {
    view.append(h('details', { class: 'day-off' },
      h('summary', {}, `Not scheduled ${currentDay === today ? 'today' : 'this day'} · ${off.length}`),
      h('ul', { class: 'habit-list' }, off.map((habit) => h('li', { class: 'habit', style: `--c:${habit.color}` },
        h('a', { class: 'habit-main', href: `#/habit/${encodeURIComponent(habit.id)}` },
          h('span', { class: 'habit-icon' }, habit.emoji || habit.name.slice(0, 1).toUpperCase()),
          h('span', { class: 'habit-text' },
            h('span', { class: 'habit-name', dir: 'auto' }, habit.name),
            h('span', { class: 'habit-sub' }, started(habit) ? scheduleText(habit) : `Starts ${formatShort(habit.startDate)} · ${scheduleText(habit)}`),
          ),
        ),
      ))),
    ));
  }
  view.append(h('div', { class: 'fab-space' }));
  view.append(h('button', { class: 'fab', 'aria-label': 'Add habit', onclick: () => openHabitDialog() }, '+'));
}

function habitRow(habit) {
  const entry = store.getEntry(habit.id, currentDay);
  const done = isDone(habit, entry);
  const s = computeStats(habit);
  const beforeStart = currentDay < habit.startDate && habit.type === 'avoid';

  let sub;
  const items = habit.type === 'checklist' ? itemsFor(habit, currentDay) : [];
  const ticked = entry?.items || {};
  const tickedCount = items.filter((i) => ticked[i.id]).length;

  if (habit.type === 'count') {
    sub = `${fmtNum(entry?.value || 0)} / ${fmtNum(habit.target)} ${habit.unit || ''}`.trim();
  } else if (habit.type === 'checklist' && items.length) {
    sub = `${tickedCount} / ${items.length} done${s.current ? ` · 🔥 ${s.current}` : ''}`;
  } else if (habit.type === 'avoid') {
    sub = s.current ? `${plural(s.current, 'day')} clean` : 'Fresh start';
  } else {
    sub = s.current ? `🔥 ${plural(s.current, 'day')} streak` : 'No streak yet';
  }
  if (habit.type === 'count' && s.current) sub += ` · 🔥 ${s.current}`;

  const hasNote = entry && (entry.note || entry.mood);
  const row = h('li', { class: `habit ${done ? 'done' : ''} ${habit.type}`, style: `--c:${habit.color}` },
    h('a', { class: 'habit-main', href: `#/habit/${encodeURIComponent(habit.id)}` },
      h('span', { class: 'habit-icon' }, habit.emoji || habit.name.slice(0, 1).toUpperCase()),
      h('span', { class: 'habit-text' },
        h('span', { class: 'habit-name', dir: 'auto' }, habit.name),
        h('span', { class: 'habit-sub' }, habit.reminder ? `⏰ ${habit.reminder} · ${sub}` : sub),
      ),
    ),
    h('button', {
      class: `note-btn ${hasNote ? 'has-note' : ''}`, 'aria-label': hasNote ? 'Edit note' : 'Add note',
      title: hasNote ? (entry.note || 'Mood logged') : 'Add note',
      onclick: () => openNoteDialog(habit, currentDay),
    }, entry?.mood ? MOODS[entry.mood] : '✎'),
    control(habit, entry, done, beforeStart, items, tickedCount),
  );

  if (habit.type === 'checklist' && items.length) {
    const key = `${habit.id}|${currentDay}`;
    const open = expanded.has(key) ? expanded.get(key) : !done;
    if (open) {
      row.classList.add('expanded');
      row.append(h('ul', { class: 'item-list' }, items.map((item) => {
        const lines = descLines(item.desc);
        return h('li', { class: ticked[item.id] ? 'ticked' : '', dir: 'auto' },
          h('label', {},
            h('input', {
              type: 'checkbox', checked: !!ticked[item.id],
              onchange: () => toggleItem(habit, currentDay, item.id),
            }),
            h('span', { class: 'item-text' },
              h('span', { class: 'item-title' }, item.text),
              lines.length === 1 ? h('span', { class: 'item-desc' }, lines[0]) : null,
            ),
          ),
          lines.length > 1 ? itemSteps(`${habit.id}|${item.id}`, lines) : null,
        );
      })));
    }
    row.append(h('div', { class: 'row-progress', style: `width:${(tickedCount / items.length) * 100}%` }));
  }

  if (habit.type === 'count') {
    const ratio = Math.min(1, (entry?.value || 0) / (habit.target || 1));
    row.append(h('div', { class: 'row-progress', style: `width:${ratio * 100}%` }));
  }
  return row;
}

// An item's description: one line = plain text; several lines = a collapsible list (one checkbox for all).
const descLines = (desc) => String(desc || '').split('\n').map((s) => s.trim()).filter(Boolean);
const openSteps = new Set(); // `${habitId}|${itemId}` lists the user has opened

function itemSteps(key, lines) {
  return h('details', {
    class: 'item-steps', open: openSteps.has(key),
    ontoggle: (e) => { if (e.target.open) openSteps.add(key); else openSteps.delete(key); },
  },
  h('summary', {}, h('span', { dir: 'ltr' }, `${lines.length} steps`)),
  h('ul', {}, lines.map((l) => h('li', {}, l))));
}

async function toggleItem(habit, date, itemId) {
  const items = itemsFor(habit, date);
  const prev = store.getEntry(habit.id, date)?.items || {};
  const next = {};
  for (const i of items) if (i.id === itemId ? !prev[i.id] : prev[i.id]) next[i.id] = true;
  const value = Object.keys(next).length;
  // Collapse automatically when the list is completed.
  if (value === items.length) expanded.delete(`${habit.id}|${date}`);
  await store.setEntry(habit.id, date, { items: next, value, total: items.length });
}

function control(habit, entry, done, beforeStart, items = [], tickedCount = 0) {
  if (habit.type === 'checklist' && items.length) {
    const key = `${habit.id}|${currentDay}`;
    const open = expanded.has(key) ? expanded.get(key) : !done;
    return h('button', {
      class: `progress-btn ${done ? 'checked' : ''}`, 'aria-expanded': String(open),
      'aria-label': `${habit.name}: ${tickedCount} of ${items.length} done. ${open ? 'Hide' : 'Show'} items`,
      onclick: () => { expanded.set(key, !open); route(); },
      style: `--p:${(tickedCount / items.length) * 100}%`,
    }, done ? h('span', { class: 'tick', 'aria-hidden': 'true' }) : h('span', {}, `${tickedCount}/${items.length}`));
  }
  if (habit.type === 'count') {
    const value = entry?.value || 0;
    const step = habit.step || 1;
    const set = (v) => store.setEntry(habit.id, currentDay, { value: Math.max(0, Math.round(v * 1000) / 1000) });
    return h('div', { class: 'stepper' },
      h('button', { 'aria-label': `Decrease ${habit.name}`, disabled: value <= 0, onclick: () => set(value - step) }, '−'),
      h('button', {
        class: 'stepper-value', 'aria-label': `Set ${habit.name} amount`,
        onclick: () => {
          const v = prompt(`${habit.name}: amount for ${formatDay(currentDay).toLowerCase()}`, String(value));
          if (v != null && v.trim() !== '' && Number.isFinite(Number(v))) set(Number(v));
        },
      }, fmtNum(value)),
      h('button', { 'aria-label': `Increase ${habit.name}`, onclick: () => set(value + step) }, '+'),
    );
  }
  if (habit.type === 'avoid') {
    const slipped = entry?.value > 0;
    return h('button', {
      class: `slip-btn ${slipped ? 'slipped' : ''}`, disabled: beforeStart,
      'aria-pressed': String(slipped),
      onclick: () => store.setEntry(habit.id, currentDay, { value: slipped ? 0 : 1 }),
    }, slipped ? 'Slipped' : 'Clean');
  }
  return h('button', {
    class: `check-btn ${done ? 'checked' : ''}`, 'aria-pressed': String(done),
    'aria-label': done ? `Mark ${habit.name} not done` : `Mark ${habit.name} done`,
    onclick: () => store.setEntry(habit.id, currentDay, { value: done ? 0 : 1 }),
  }, h('span', { class: 'tick', 'aria-hidden': 'true' }));
}

// ---------- Stats ----------
// Status of one habit on one day, for the week strip and the overview.
// 'done' | 'partial' | 'missed' | 'pending' (today, not done yet) | 'slip' | 'off' (not scheduled) | 'none' (before start / future)
function dayStatus(habit, k, today = todayKey()) {
  if (k > today || k < startOf(habit)) return 'none';
  if (!isScheduled(habit, k)) return 'off';
  const e = store.getEntry(habit.id, k);
  if (habit.type === 'avoid') return e?.value > 0 ? 'slip' : (k === today ? 'pending' : 'done');
  if (isDone(habit, e)) return 'done';
  if (level(habit, e) > 0) return 'partial';
  return k === today ? 'pending' : 'missed';
}

function renderStats() {
  setTitle('Stats');
  const today = todayKey();
  const all = store.activeHabits();
  if (!all.length) {
    view.append(h('div', { class: 'empty' }, h('div', { class: 'empty-art' }, '📊'), h('p', { class: 'muted' }, 'Add a habit to see stats here.')));
    return;
  }
  const started = all.filter((hb) => !hb.startDate || hb.startDate <= today);
  const upcoming = all.filter((hb) => hb.startDate && hb.startDate > today);
  const stats = new Map(started.map((hb) => [hb.id, computeStats(hb)]));

  view.append(statsOverview(started, stats, today));
  view.append(h('h2', { class: 'section-title' }, 'Habits'));
  view.append(h('div', { class: 'stat-cards' }, started.map((hb) => habitStatCard(hb, stats.get(hb.id), today))));
  if (upcoming.length) {
    view.append(h('h2', { class: 'section-title' }, 'Starting soon'));
    view.append(h('div', { class: 'stat-cards' }, upcoming.map((hb) => h('a', {
      class: 'stat-card upcoming', href: `#/habit/${encodeURIComponent(hb.id)}`, style: `--c:${hb.color}`,
    }, statCardHead(hb, `Starts ${formatShort(hb.startDate)} · ${scheduleText(hb)}`)))));
  }
}

// Top card: today's progress, the last 7 days across all habits, and the best running streak.
function statsOverview(habits, stats, today) {
  // An avoid habit with no slip yet counts as on track today, like on the Today page.
  const onTrack = (hb, k) => { const st = dayStatus(hb, k, today); return st === 'done' || (hb.type === 'avoid' && st === 'pending'); };
  const scheduledToday = habits.filter((hb) => !['off', 'none'].includes(dayStatus(hb, today, today)));
  const doneToday = scheduledToday.filter((hb) => onTrack(hb, today)).length;

  const days = [];
  for (let i = 6; i >= 0; i--) {
    const k = addDays(today, -i);
    let due = 0, done = 0;
    for (const hb of habits) {
      if (['off', 'none'].includes(dayStatus(hb, k, today))) continue;
      due++;
      if (onTrack(hb, k)) done++;
    }
    days.push({ k, due, done, rate: due ? done / due : null });
  }
  // Today only counts what's already done (the day isn't over).
  const weekDue = days.slice(0, 6).reduce((a, d) => a + d.due, 0) + days[6].done;
  const weekDone = days.reduce((a, d) => a + d.done, 0);
  const weekRate = weekDue ? weekDone / weekDue : 0;

  let top = null;
  for (const hb of habits) { const s = stats.get(hb.id); if (s.current > 0 && (!top || s.current > top.s.current)) top = { hb, s }; }

  const ringP = scheduledToday.length ? doneToday / scheduledToday.length : 0;
  return h('section', { class: 'card overview', 'aria-label': 'Overview' },
    h('div', { class: 'overview-top' },
      h('div', { class: 'overview-ring', style: `--p:${ringP}`, role: 'img', 'aria-label': `${doneToday} of ${scheduledToday.length} done today` },
        h('strong', {}, `${doneToday}/${scheduledToday.length}`)),
      h('div', { class: 'overview-facts' },
        h('div', {}, h('span', { class: 'fact-label' }, 'Today'),
          h('span', { class: 'fact-value' }, !scheduledToday.length ? 'Nothing due' : doneToday === scheduledToday.length ? 'All done 🎉' : `${scheduledToday.length - doneToday} to go`)),
        h('div', {}, h('span', { class: 'fact-label' }, 'Last 7 days'), h('span', { class: 'fact-value' }, weekDue ? pct(weekRate) : '–')),
        h('div', {}, h('span', { class: 'fact-label' }, 'Top streak'),
          top ? h('span', { class: 'fact-value' }, `🔥 ${top.s.current} `, h('span', { class: 'fact-sub', dir: 'auto' }, top.hb.name)) : h('span', { class: 'fact-value' }, '–')),
      ),
    ),
    h('div', { class: 'week-bars', role: 'img', 'aria-label': 'Daily completion, last 7 days' }, days.map((d) => h('div', {
      class: `bar-col${d.k === today ? ' today' : ''}`, title: `${formatShort(d.k)} · ${d.due ? `${d.done}/${d.due}` : 'nothing due'}`,
    },
    h('span', { class: 'bar-val' }, d.rate == null ? '' : pct(d.rate)),
    h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: `height:${d.rate == null ? 0 : Math.max(4, d.rate * 100)}%` })),
    h('span', { class: 'bar-day' }, dayName(weekday(d.k), 'narrow'))))),
  );
}

function statCardHead(habit, meta, aside = null) {
  return h('div', { class: 'stat-card-head' },
    h('span', { class: 'habit-icon small' }, habit.emoji || habit.name.slice(0, 1).toUpperCase()),
    h('div', { class: 'stat-card-title' },
      h('span', { class: 'habit-name', dir: 'auto' }, habit.name),
      h('span', { class: 'stat-card-meta' }, meta)),
    aside);
}

const STATUS_LABEL = { done: 'done', partial: 'partly done', missed: 'missed', pending: 'not yet', slip: 'slipped', off: 'rest day', none: '' };

function habitStatCard(habit, s, today) {
  const avoid = habit.type === 'avoid';
  const strip = [];
  for (let i = 6; i >= 0; i--) {
    const k = addDays(today, -i);
    const st = dayStatus(habit, k, today);
    const e = st === 'partial' ? store.getEntry(habit.id, k) : null;
    strip.push(h('div', { class: `day ${st}${k === today ? ' is-today' : ''}`, title: `${formatShort(k)}${STATUS_LABEL[st] ? ` · ${STATUS_LABEL[st]}` : ''}` },
      h('span', { class: 'dot', style: e ? `--p:${level(habit, e)}` : null }, st === 'done' ? '✓' : st === 'slip' ? '✕' : ''),
      h('span', { class: 'day-letter' }, dayName(weekday(k), 'narrow'))));
  }
  return h('a', { class: 'stat-card', href: `#/habit/${encodeURIComponent(habit.id)}`, style: `--c:${habit.color}` },
    statCardHead(habit, scheduleText(habit),
      h('div', { class: `streak${s.current ? ' on' : ''}` },
        h('strong', {}, s.current ? `${avoid ? '🛡️' : '🔥'} ${s.current}` : '0'),
        h('span', {}, avoid ? (s.current === 1 ? 'day clean' : 'days clean') : 'streak'))),
    h('div', { class: 'week-strip', role: 'img', 'aria-label': 'Last 7 days' }, strip),
    h('div', { class: 'stat-foot' },
      h('div', { class: 'rate-bar', role: 'img', 'aria-label': `Last 30 days ${pct(s.rate30)}` }, h('div', { style: `width:${Math.round(s.rate30 * 100)}%` })),
      h('span', { class: 'rate-text' }, h('strong', {}, pct(s.rate30)), ' · 30 days'),
      h('span', { class: 'best-text' }, `Best ${s.best}`)),
  );
}

const statTile = (value, label) => h('div', { class: 'stat' }, h('strong', {}, String(value)), h('span', {}, label));

function heatmap(habit, weeks) {
  const today = todayKey();
  const start = startOf(habit);
  // Begin on the Sunday `weeks-1` weeks before this week's Sunday.
  let k = addDays(today, -weekday(today) - (weeks - 1) * 7);
  const grid = h('div', { class: 'heatmap', style: `--weeks:${weeks}`, role: 'img', 'aria-label': `${habit.name}: last ${weeks} weeks` });
  for (let i = 0; i < weeks * 7; i++, k = addDays(k, 1)) {
    let cls = 'cell';
    let title = formatShort(k);
    if (k > today) cls += ' future';
    else if (k < start) cls += ' before';
    else if (!isScheduled(habit, k)) { cls += ' off'; title += ' · not scheduled'; }
    else {
      const e = store.getEntry(habit.id, k);
      if (habit.type === 'avoid') {
        const slipped = e?.value > 0;
        cls += slipped ? ' slip' : ' l4';
        title += slipped ? ' · slipped' : ' · clean';
      } else {
        const l = level(habit, e);
        cls += ` l${l >= 1 ? 4 : Math.ceil(l * 3)}`;
        if (habit.type === 'count') title += ` · ${fmtNum(e?.value || 0)} ${habit.unit || ''}`;
        else if (habit.type === 'checklist') title += ` · ${e?.value || 0}/${e?.total ?? itemsFor(habit, k).length} items`;
        else title += l ? ' · done' : '';
      }
      if (e?.note) title += ` · “${e.note.slice(0, 60)}”`;
    }
    grid.append(h('span', { class: cls, title }));
  }
  return grid;
}

// ---------- Habit detail ----------
function renderHabit(id) {
  const habit = store.habits.get(id);
  if (!habit || habit.deleted) {
    location.hash = '#/stats';
    return;
  }
  setTitle(habit.name);
  const s = computeStats(habit);
  const typeLabel = { check: isEveryDay(habit) ? 'Daily habit' : 'Habit', count: `Goal: ${fmtNum(habit.target)} ${habit.unit || ''} a day`, checklist: 'Checklist', avoid: 'Habit to avoid' }[habit.type] || 'Habit';
  const timeLabel = habit.reminder ? ` · ⏰ ${habit.reminder}` : '';

  view.append(h('section', { class: 'detail', style: `--c:${habit.color}` },
    h('div', { class: 'detail-head' },
      h('a', { class: 'icon-btn', href: '#/stats', 'aria-label': 'Back' }, '‹'),
      h('span', { class: 'habit-icon' }, habit.emoji || habit.name.slice(0, 1).toUpperCase()),
      h('div', { class: 'grow' },
        h('div', { class: 'habit-name big', dir: 'auto' }, habit.name),
        h('div', { class: 'muted' }, `${typeLabel.trim()} · ${scheduleText(habit)}${timeLabel} · since ${formatShort(s.start)}${habit.archived ? ' · archived' : ''}`),
      ),
      h('button', { class: 'btn ghost', onclick: () => openHabitDialog(habit) }, 'Edit'),
    ),
    h('div', { class: 'stat-row big' },
      statTile(s.current, habit.type === 'avoid' ? 'days clean' : 'current streak'),
      statTile(s.best, 'best streak'),
      statTile(pct(s.rate30), 'last 30 days'),
      statTile(pct(s.rateAll), 'all time'),
    ),
    habit.type === 'checklist' ? routine(habit) : null,
    h('h3', {}, 'Last 6 months'),
    h('div', { class: 'heatmap-wrap' }, heatmap(habit, 26)),
    legend(habit),
    h('h3', {}, 'Notes'),
    notesList(habit),
  ));
}

function routine(habit) {
  const c = habit.checklist || {};
  const blocks = c.mode === 'perDay'
    ? WEEK.filter((d) => isEveryDay(habit) || habit.days.includes(d)).map((d) => [dayName(d, 'long'), c.lists?.[String(d)] || []])
    : [['Every session', c.lists?.all || []]];
  return h('div', {},
    h('h3', {}, 'Routine'),
    h('div', { class: 'routine' }, blocks.map(([label, items]) => h('div', { class: 'routine-day' },
      h('strong', {}, label),
      items.length ? h('ol', { dir: 'auto' }, items.map((i) => {
        const lines = descLines(i.desc);
        return h('li', {}, i.text,
          lines.length === 1 ? h('span', { class: 'item-desc' }, lines[0]) : null,
          lines.length > 1 ? h('ul', { class: 'item-desc' }, lines.map((l) => h('li', {}, l))) : null);
      })) : h('p', { class: 'muted' }, 'No items'),
    ))),
  );
}

function legend(habit) {
  if (habit.type === 'avoid') {
    return h('div', { class: 'legend' }, h('span', { class: 'cell l4' }), 'clean', h('span', { class: 'cell slip' }), 'slipped');
  }
  return h('div', { class: 'legend' }, 'less', ...[0, 1, 2, 3, 4].map((l) => h('span', { class: `cell l${l}` })), 'more');
}

function notesList(habit) {
  const notes = store.entriesFor(habit.id).filter((e) => e.note || e.mood).reverse();
  if (!notes.length) return h('p', { class: 'muted' }, 'No notes yet. Tap ✎ next to a habit on the Today screen to add one.');
  return h('ul', { class: 'notes' }, notes.slice(0, 100).map((e) =>
    h('li', {},
      h('button', { class: 'note-item', onclick: () => openNoteDialog(habit, e.date) },
        h('span', { class: 'note-date' }, formatShort(e.date), e.mood ? ` ${MOODS[e.mood]}` : ''),
        e.note ? h('span', { class: 'note-text', dir: 'auto' }, e.note) : null,
      ),
    ),
  ));
}

// ---------- Settings ----------
function renderSettings() {
  setTitle('Settings');
  const token = syncer.getToken();
  const input = h('input', { id: 'sync-token', type: 'password', value: token, placeholder: 'Paste your sync token', autocomplete: 'off', spellcheck: 'false' });
  const msg = h('p', { class: 'hint', id: 'sync-msg', 'aria-live': 'polite' });
  const syncBtn = h('button', { class: 'btn', disabled: !token, onclick: () => syncer.sync() }, 'Sync now');

  const save = async () => {
    const t = input.value.trim();
    if (!t) {
      syncer.setToken('');
      syncBtn.disabled = true;
      msg.textContent = 'Sync turned off. Data stays on this device.';
      syncer.sync();
      return;
    }
    msg.textContent = 'Checking…';
    try {
      if (await syncer.testToken(t)) {
        syncer.setToken(t);
        syncBtn.disabled = false;
        msg.textContent = 'Connected. Syncing…';
        await syncer.resetCursor();
        await syncer.sync();
        msg.textContent = syncer.status.state === 'ok' ? 'Connected and synced.' : (syncer.status.error || 'Connected.');
      } else {
        msg.textContent = 'That token was rejected by the server.';
      }
    } catch {
      msg.textContent = 'Could not reach the server. Are you online?';
    }
  };

  const archived = store.activeHabits({ includeArchived: true }).filter((x) => x.archived);

  view.append(...[
    appearanceCard(),
    h('section', { class: 'card' },
      h('h2', {}, 'Cloud sync'),
      h('p', { class: 'muted' }, 'Your data is always saved on this device. Add the sync token to back it up and share it with your other devices.'),
      h('label', { class: 'field' }, h('span', {}, 'Sync token'), input),
      h('div', { class: 'dialog-actions' },
        h('button', { class: 'btn ghost', onclick: () => { input.type = input.type === 'password' ? 'text' : 'password'; } }, 'Show'),
        h('span', { class: 'spacer' }),
        syncBtn,
        h('button', { class: 'btn primary', id: 'sync-save', onclick: save }, 'Save'),
      ),
      msg,
      h('p', { class: 'hint', id: 'sync-detail' }, syncDetail()),
    ),
    notificationsCard(),
    archived.length ? h('section', { class: 'card' },
      h('h2', {}, 'Archived habits'),
      h('ul', { class: 'plain-list', id: 'archived-list' }, archived.map((x) => h('li', {},
        h('span', { dir: 'auto' }, `${x.emoji || ''} ${x.name}`.trim()),
        h('button', { class: 'btn ghost', onclick: () => store.saveHabit({ id: x.id, archived: false }) }, 'Restore'),
      ))),
    ) : null,
    h('section', { class: 'card' },
      h('h2', {}, 'Install'),
      h('p', { class: 'muted' }, 'Add this app to your home screen to use it like a native app, even offline. On iPhone: Share → Add to Home Screen. On Android/desktop Chrome: the install icon in the address bar or menu.'),
    ),
  ].filter(Boolean));
}

function notificationsCard() {
  const status = h('p', { class: 'hint', 'aria-live': 'polite' });
  const actions = h('div', { class: 'dialog-actions' });
  const withReminders = store.activeHabits().filter((x) => x.reminder).sort((a, b) => a.reminder.localeCompare(b.reminder));
  const card = h('section', { class: 'card' },
    h('h2', {}, 'Reminders'),
    h('p', { class: 'muted' }, 'Get a notification at a habit\'s reminder time on the days it\'s scheduled, unless it\'s already done. Set the time when editing a habit.'),
    withReminders.length
      ? h('ul', { class: 'plain-list' }, withReminders.map((x) => h('li', {},
        h('span', { dir: 'auto' }, `${x.emoji || ''} ${x.name}`.trim()), h('span', { class: 'muted' }, `${x.reminder} · ${scheduleText(x)}`))))
      : h('p', { class: 'hint' }, 'No habits have a reminder time yet.'),
    actions, status);

  const run = (fn, okMsg) => async () => {
    status.textContent = 'Working…';
    try { await fn(); status.textContent = okMsg; } catch (err) { status.textContent = err.message; }
    refresh(false);
  };

  async function refresh(clear = true) {
    if (clear) status.textContent = '';
    if (!notify.supported()) {
      actions.replaceChildren();
      status.textContent = /iPhone|iPad/.test(navigator.userAgent)
        ? 'On iPhone/iPad, add this app to your Home Screen (Share → Add to Home Screen) and open it from there to enable notifications.'
        : 'This browser does not support notifications.';
      return;
    }
    if (!syncer.getToken()) {
      actions.replaceChildren();
      status.textContent = 'Turn on Cloud sync above first: reminders are sent by the server.';
      return;
    }
    if (Notification.permission === 'denied') {
      actions.replaceChildren();
      status.textContent = 'Notifications are blocked for this site. Allow them in your browser or system settings.';
      return;
    }
    const sub = await notify.currentSubscription().catch(() => null);
    actions.replaceChildren(...(sub ? [
      h('span', { class: 'muted' }, '✅ On for this device'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: run(notify.test, 'Test sent. It should arrive in a few seconds.') }, 'Send test'),
      h('button', { class: 'btn ghost', onclick: run(notify.disable, 'Notifications turned off on this device.') }, 'Turn off'),
    ] : [
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn primary', onclick: run(notify.enable, 'Notifications are on for this device.') }, 'Turn on notifications'),
    ]));
  }
  refresh();
  return card;
}

// ---------- Theme ----------
const THEME_KEY = 'habit-theme';
const THEME_COLORS = { light: '#f6f6f9', dark: '#111118' };

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;
  // Browser/status bar colour: forced theme overrides the light/dark media pair.
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    const media = m.getAttribute('media') || '';
    const own = media.includes('dark') ? 'dark' : 'light';
    m.setAttribute('content', THEME_COLORS[theme === 'light' || theme === 'dark' ? theme : own]);
  });
}

function setTheme(theme) {
  if (theme === 'light' || theme === 'dark') localStorage.setItem(THEME_KEY, theme);
  else localStorage.removeItem(THEME_KEY);
  applyTheme(theme);
}

function appearanceCard() {
  const current = localStorage.getItem(THEME_KEY) || 'system';
  const options = [['system', 'System'], ['light', '☀️ Light'], ['dark', '🌙 Dark']];
  return h('section', { class: 'card' },
    h('h2', {}, 'Appearance'),
    h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Theme' }, options.map(([value, label]) =>
      h('label', {},
        h('input', { type: 'radio', name: 'theme', value, checked: value === current, onchange: () => setTheme(value) }),
        h('span', {}, label)))),
    h('p', { class: 'hint' }, 'System follows your device\'s light/dark setting.'),
  );
}

function syncDetail() {
  const s = syncer.status;
  const last = s.lastSync ? `Last synced ${new Date(s.lastSync).toLocaleTimeString()}.` : '';
  return { off: 'Sync is off.', offline: `Offline. Changes will sync when you reconnect. ${last}`, syncing: 'Syncing…', ok: last, error: `Sync failed: ${s.error}`, unauthorized: 'Sync token rejected. Update it above.', idle: '' }[s.state] || '';
}

function updateSyncIndicator(s) {
  const btn = $('#sync-indicator');
  btn.dataset.state = s.state;
  const labels = { off: 'Local', offline: 'Offline', syncing: 'Syncing', ok: 'Synced', error: 'Sync error', unauthorized: 'Token?', idle: '' };
  $('.sync-label', btn).textContent = labels[s.state] || '';
  btn.title = syncDetail() || 'Sync status';
  const detail = $('#sync-detail');
  if (detail) detail.textContent = syncDetail();
}

// ---------- Habit dialog ----------
const habitDialog = $('#habit-dialog');
const habitForm = $('#habit-form');
let editingId = null;

function buildSwatches() {
  const wrap = $('#swatches');
  wrap.replaceChildren(...COLORS.map((c) => h('label', { class: 'swatch', style: `--c:${c}` },
    h('input', { type: 'radio', name: 'color', value: c, 'aria-label': c }), h('span'))));
}

function buildDaypicker() {
  $('#daypicker').replaceChildren(...WEEK.map((d) => h('label', { title: dayName(d, 'long') },
    h('input', { type: 'checkbox', name: 'days', value: String(d), 'aria-label': dayName(d, 'long') }),
    h('span', {}, dayName(d)))));
}

const checkedDays = () => [...habitForm.querySelectorAll('input[name=days]:checked')].map((i) => Number(i.value));

function setDays(days) {
  habitForm.querySelectorAll('input[name=days]').forEach((i) => { i.checked = days.includes(Number(i.value)); });
  syncDaysHint();
  if (habitForm.elements.type.value === 'checklist') renderChecklistEditor();
}

// ----- Checklist editor (state lives here while the dialog is open)
let draft = { mode: 'same', lists: { all: [] } };
let activeList = 'all';
const shortId = () => Math.random().toString(36).slice(2, 9);
const cloneItems = (items) => (items || []).map((i) => ({ ...i }));

function renderChecklistEditor() {
  const perDay = $('#checklist-perday').checked;
  const days = WEEK.filter((d) => checkedDays().includes(d));
  draft.mode = perDay ? 'perDay' : 'same';
  if (!perDay) activeList = 'all';
  else if (!days.map(String).includes(activeList)) activeList = String(days[0] ?? 1);
  const list = (draft.lists[activeList] ||= []);

  $('#checklist-tabs').replaceChildren(...(perDay ? days.map((d) => h('button', {
    type: 'button', role: 'tab', class: `chip ${String(d) === activeList ? 'active' : ''}`,
    'aria-selected': String(String(d) === activeList),
    onclick: () => { activeList = String(d); renderChecklistEditor(); },
  }, `${dayName(d)} · ${(draft.lists[String(d)] || []).length}`)) : []));

  $('#checklist-items').replaceChildren(...list.map((item, idx) => h('li', {},
    h('span', { class: 'item-num' }, `${idx + 1}.`),
    h('div', { class: 'item-fields' },
      h('input', { value: item.text, maxlength: '120', dir: 'auto', 'aria-label': `Item ${idx + 1} title`, oninput: (e) => { item.text = e.target.value; } }),
      h('textarea', { class: 'desc', rows: String(Math.max(1, String(item.desc || '').split('\n').length)), maxlength: '1000', dir: 'auto',
        placeholder: 'Description (optional). Several lines = a collapsible list',
        'aria-label': `Item ${idx + 1} description`,
        oninput: (e) => { item.desc = e.target.value; e.target.rows = Math.max(1, e.target.value.split('\n').length); } }, item.desc || ''),
    ),
    h('button', { type: 'button', class: 'icon-btn small', 'aria-label': 'Move up', disabled: idx === 0,
      onclick: () => { list.splice(idx - 1, 0, list.splice(idx, 1)[0]); renderChecklistEditor(); } }, '↑'),
    h('button', { type: 'button', class: 'icon-btn small', 'aria-label': `Remove ${item.text}`,
      onclick: () => { list.splice(idx, 1); renderChecklistEditor(); } }, '✕'),
  )));

  const sources = perDay ? days.filter((d) => String(d) !== activeList && (draft.lists[String(d)] || []).length) : [];
  $('#checklist-copy').replaceChildren(...sources.map((d) => h('button', {
    type: 'button', class: 'chip',
    onclick: () => { draft.lists[activeList] = cloneItems(draft.lists[String(d)]).map((i) => ({ ...i, id: shortId() })); renderChecklistEditor(); },
  }, `Copy ${dayName(d)}`)));

  $('#checklist-hint').textContent = perDay
    ? `${dayName(Number(activeList), 'long')}: ${plural(list.length, 'item')}. Pick a day above to edit its list.`
    : `${plural(list.length, 'item')} on every scheduled day.`;
}

function addChecklistItem() {
  const input = $('#checklist-new');
  const descInput = $('#checklist-new-desc');
  const text = input.value.trim();
  if (!text) { input.focus(); return; }
  const desc = descLines(descInput.value).join('\n');
  (draft.lists[activeList] ||= []).push(desc ? { id: shortId(), text, desc } : { id: shortId(), text });
  input.value = '';
  descInput.value = '';
  descInput.rows = 1;
  renderChecklistEditor();
  input.focus();
}

$('#checklist-add').addEventListener('click', addChecklistItem);
// Enter in the title adds the item; in the description it starts a new line (a list step).
$('#checklist-new').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); addChecklistItem(); }
});
$('#checklist-new-desc').addEventListener('input', (e) => { e.target.rows = Math.max(1, e.target.value.split('\n').length); });
$('#checklist-perday').addEventListener('change', (e) => {
  if (e.target.checked) {
    // Start each day from the shared list so nothing is lost.
    for (const d of checkedDays()) if (!(draft.lists[String(d)] || []).length) draft.lists[String(d)] = cloneItems(draft.lists.all);
  } else if (!(draft.lists.all || []).length) {
    const first = checkedDays().map(String).find((d) => (draft.lists[d] || []).length);
    if (first) draft.lists.all = cloneItems(draft.lists[first]);
  }
  renderChecklistEditor();
});
$('#clear-reminder').addEventListener('click', () => { habitForm.elements.reminder.value = ''; });

function syncDaysHint() {
  const days = checkedDays();
  $('#days-hint').textContent = days.length ? scheduleText({ days }) : 'Pick at least one day.';
}

function syncTypeFields() {
  const type = habitForm.elements.type.value;
  habitForm.classList.toggle('is-count', type === 'count');
  habitForm.classList.toggle('is-checklist', type === 'checklist');
  if (type === 'checklist') renderChecklistEditor();
  $('#type-hint').textContent = TYPE_HINTS[type];
  habitForm.elements.target.required = type === 'count';
}

function openHabitDialog(habit = null) {
  editingId = habit?.id || null;
  habitForm.reset();
  const f = habitForm.elements;
  $('#habit-dialog-title').textContent = habit ? 'Edit habit' : 'New habit';
  habitForm.classList.toggle('is-edit', !!habit);
  f.name.value = habit?.name || '';
  f.emoji.value = habit?.emoji || '';
  f.type.value = habit?.type || 'check';
  f.target.value = habit?.target ?? 8;
  f.unit.value = habit?.unit || '';
  f.step.value = habit?.step ?? 1;
  f.startDate.value = habit?.startDate || todayKey();
  f.startDate.removeAttribute('max'); // a future start date is allowed (habit appears from that day)
  f.archived.checked = !!habit?.archived;
  const color = habit?.color || COLORS[store.activeHabits({ includeArchived: true }).length % COLORS.length];
  f.color.value = color;
  f.timeOfDay.value = habit?.timeOfDay || 'anytime';
  f.reminder.value = habit?.reminder || '';
  draft = habit?.checklist ? JSON.parse(JSON.stringify(habit.checklist)) : { mode: 'same', lists: { all: [] } };
  draft.lists ||= {};
  $('#checklist-perday').checked = draft.mode === 'perDay';
  activeList = 'all';
  $('#checklist-new').value = '';
  $('#checklist-new-desc').value = '';
  setDays(isEveryDay(habit || {}) ? WEEK : habit.days);
  syncTypeFields();
  habitDialog.showModal();
  if (!habit) f.name.focus();
}

habitForm.addEventListener('change', (e) => {
  if (e.target.name === 'type') syncTypeFields();
  if (e.target.name === 'days') syncDaysHint();
});
habitForm.querySelectorAll('[data-days]').forEach((btn) => {
  btn.addEventListener('click', () => setDays(btn.dataset.days.split(',').map(Number)));
});

habitForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = habitForm.elements;
  const name = f.name.value.trim();
  if (!name) return;
  const type = f.type.value;
  const days = checkedDays().sort((a, b) => a - b);
  if (!days.length) {
    syncDaysHint();
    habitForm.querySelector('input[name=days]').focus();
    return;
  }
  let checklist = null;
  if (type === 'checklist') {
    const clean = (items) => (items || [])
      .map((i) => {
        const desc = descLines(i.desc).join('\n');
        return desc ? { id: i.id, text: i.text.trim(), desc } : { id: i.id, text: i.text.trim() };
      })
      .filter((i) => i.text);
    checklist = draft.mode === 'perDay'
      ? { mode: 'perDay', lists: Object.fromEntries(days.map((d) => [String(d), clean(draft.lists[String(d)])])) }
      : { mode: 'same', lists: { all: clean(draft.lists.all) } };
    if (!Object.values(checklist.lists).some((l) => l.length)) {
      $('#checklist-hint').textContent = 'Add at least one item.';
      $('#checklist-new').focus();
      return;
    }
  }
  const data = {
    id: editingId || store.uid(),
    name,
    emoji: f.emoji.value.trim(),
    type,
    target: type === 'count' ? Math.max(0.01, Number(f.target.value) || 1) : null,
    unit: type === 'count' ? f.unit.value.trim() : '',
    step: type === 'count' ? Math.max(0.01, Number(f.step.value) || 1) : null,
    days: days.length === 7 ? null : days,
    checklist,
    timeOfDay: f.timeOfDay.value || 'anytime',
    reminder: f.reminder.value || null,
    color: f.color.value || COLORS[0],
    startDate: f.startDate.value || todayKey(),
    archived: editingId ? f.archived.checked : false,
  };
  if (!editingId) {
    data.createdAt = Date.now();
    data.order = Date.now();
  }
  habitDialog.close();
  await store.saveHabit(data);
});

$('#delete-habit').addEventListener('click', async () => {
  const habit = store.habits.get(editingId);
  if (!habit) return;
  if (!confirm(`Delete “${habit.name}” and its history? This can't be undone. (Tip: archive it instead to keep the history.)`)) return;
  habitDialog.close();
  await store.deleteHabit(habit.id);
  if (location.hash.startsWith('#/habit/')) location.hash = '#/stats';
});

// ---------- Note dialog ----------
const noteDialog = $('#note-dialog');
const noteForm = $('#note-form');
let noteTarget = null;

function openNoteDialog(habit, date) {
  noteTarget = { habitId: habit.id, date };
  const e = store.getEntry(habit.id, date);
  noteForm.reset();
  $('#note-title').textContent = `${habit.emoji ? `${habit.emoji} ` : ''}${habit.name}`;
  $('#note-subtitle').textContent = formatDay(date);
  noteForm.elements.note.value = e?.note || '';
  if (e?.mood) noteForm.elements.mood.value = String(e.mood);
  noteDialog.showModal();
}

noteForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!noteTarget) return;
  const mood = Number(noteForm.elements.mood.value) || null;
  noteDialog.close();
  await store.setEntry(noteTarget.habitId, noteTarget.date, { note: noteForm.elements.note.value.trim(), mood });
});

$('#clear-mood').addEventListener('click', () => {
  noteForm.querySelectorAll('input[name=mood]').forEach((r) => { r.checked = false; });
});

document.querySelectorAll('dialog').forEach((d) => {
  d.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) return d.close();
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
  });
});

// ---------- Boot ----------
async function boot() {
  applyTheme(localStorage.getItem(THEME_KEY));
  buildSwatches();
  buildDaypicker();
  await store.load();
  route();
  window.addEventListener('hashchange', () => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); view.focus({ preventScroll: true }); window.scrollTo(0, 0); route(); });

  // Re-render on data change, but don't clobber the settings form while typing.
  store.onChange(() => {
    if (!location.hash.startsWith('#/settings')) route();
    else if (store.activeHabits({ includeArchived: true }).some((x) => x.archived) !== !!$('#archived-list')) route();
  });

  syncer.onStatus(updateSyncIndicator);
  updateSyncIndicator(syncer.status);
  $('#sync-indicator').addEventListener('click', () => { location.hash = '#/settings'; });
  syncer.startAutoSync();
  notify.refresh();

  // Roll over to a new day if the app stays open past midnight.
  let lastToday = todayKey();
  setInterval(() => {
    const t = todayKey();
    if (t !== lastToday) {
      if (currentDay === lastToday) currentDay = t;
      lastToday = t;
      route();
    }
  }, 60 * 1000);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('SW registration failed', err));
  }
}

boot();
