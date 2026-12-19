import * as store from './store.js';
import * as syncer from './sync.js';
import { computeStats, isDone, level, startOf, isScheduled, isEveryDay } from './stats.js';
import { todayKey, addDays, formatDay, formatShort, weekday } from './dates.js';

const COLORS = ['#5b5bd6', '#0ea5e9', '#10b981', '#84cc16', '#f59e0b', '#f97316', '#ef4444', '#ec4899', '#a855f7', '#64748b'];
const MOODS = ['', '😞', '😕', '😐', '🙂', '😄'];
const TYPE_HINTS = {
  check: 'Mark it done once a day.',
  count: 'Reach a daily number, like 8 glasses of water.',
  avoid: 'Every day counts as clean unless you log a slip.',
};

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
  const list = all.filter((hb) => isScheduled(hb, currentDay));
  const off = all.filter((hb) => !isScheduled(hb, currentDay));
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
    const ul = h('ul', { class: 'habit-list' });
    for (const habit of list) ul.append(habitRow(habit));
    view.append(ul);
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
            h('span', { class: 'habit-name' }, habit.name),
            h('span', { class: 'habit-sub' }, scheduleText(habit)),
          ),
        ),
      ))),
    ));
  }
  view.append(h('button', { class: 'fab', 'aria-label': 'Add habit', onclick: () => openHabitDialog() }, '+'));
}

function habitRow(habit) {
  const entry = store.getEntry(habit.id, currentDay);
  const done = isDone(habit, entry);
  const s = computeStats(habit);
  const beforeStart = currentDay < habit.startDate && habit.type === 'avoid';

  let sub;
  if (habit.type === 'count') {
    sub = `${fmtNum(entry?.value || 0)} / ${fmtNum(habit.target)} ${habit.unit || ''}`.trim();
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
        h('span', { class: 'habit-name' }, habit.name),
        h('span', { class: 'habit-sub' }, sub),
      ),
    ),
    h('button', {
      class: `note-btn ${hasNote ? 'has-note' : ''}`, 'aria-label': hasNote ? 'Edit note' : 'Add note',
      title: hasNote ? (entry.note || 'Mood logged') : 'Add note',
      onclick: () => openNoteDialog(habit, currentDay),
    }, entry?.mood ? MOODS[entry.mood] : '✎'),
    control(habit, entry, done, beforeStart),
  );

  if (habit.type === 'count') {
    const ratio = Math.min(1, (entry?.value || 0) / (habit.target || 1));
    row.append(h('div', { class: 'row-progress', style: `width:${ratio * 100}%` }));
  }
  return row;
}

function control(habit, entry, done, beforeStart) {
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
function renderStats() {
  setTitle('Stats');
  const list = store.activeHabits();
  if (!list.length) {
    view.append(h('div', { class: 'empty' }, h('div', { class: 'empty-art' }, '📊'), h('p', { class: 'muted' }, 'Add a habit to see stats here.')));
    return;
  }
  const grid = h('div', { class: 'stat-cards' });
  for (const habit of list) {
    const s = computeStats(habit);
    grid.append(h('a', { class: 'stat-card', href: `#/habit/${encodeURIComponent(habit.id)}`, style: `--c:${habit.color}` },
      h('div', { class: 'stat-card-head' },
        h('span', { class: 'habit-icon small' }, habit.emoji || habit.name.slice(0, 1).toUpperCase()),
        h('span', { class: 'habit-name' }, habit.name),
      ),
      h('div', { class: 'stat-row' },
        statTile(s.current, habit.type === 'avoid' ? 'clean streak' : 'streak'),
        statTile(s.best, 'best'),
        statTile(pct(s.rate30), '30 days'),
      ),
      heatmap(habit, 20),
    ));
  }
  view.append(grid);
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
  const typeLabel = { check: isEveryDay(habit) ? 'Daily habit' : 'Habit', count: `Goal: ${fmtNum(habit.target)} ${habit.unit || ''} a day`, avoid: 'Habit to avoid' }[habit.type];

  view.append(h('section', { class: 'detail', style: `--c:${habit.color}` },
    h('div', { class: 'detail-head' },
      h('a', { class: 'icon-btn', href: '#/stats', 'aria-label': 'Back' }, '‹'),
      h('span', { class: 'habit-icon' }, habit.emoji || habit.name.slice(0, 1).toUpperCase()),
      h('div', { class: 'grow' },
        h('div', { class: 'habit-name big' }, habit.name),
        h('div', { class: 'muted' }, `${typeLabel.trim()} · ${scheduleText(habit)} · since ${formatShort(s.start)}${habit.archived ? ' · archived' : ''}`),
      ),
      h('button', { class: 'btn ghost', onclick: () => openHabitDialog(habit) }, 'Edit'),
    ),
    h('div', { class: 'stat-row big' },
      statTile(s.current, habit.type === 'avoid' ? 'days clean' : 'current streak'),
      statTile(s.best, 'best streak'),
      statTile(pct(s.rate30), 'last 30 days'),
      statTile(pct(s.rateAll), 'all time'),
    ),
    h('h3', {}, 'Last 6 months'),
    h('div', { class: 'heatmap-wrap' }, heatmap(habit, 26)),
    legend(habit),
    h('h3', {}, 'Notes'),
    notesList(habit),
  ));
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
        e.note ? h('span', { class: 'note-text' }, e.note) : null,
      ),
    ),
  ));
}

// ---------- Settings ----------
function renderSettings() {
  setTitle('Settings');
  const token = syncer.getToken();
  const input = h('input', { type: 'password', value: token, placeholder: 'Paste your sync token', autocomplete: 'off', spellcheck: 'false' });
  const msg = h('p', { class: 'hint', 'aria-live': 'polite' });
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
    h('section', { class: 'card' },
      h('h2', {}, 'Cloud sync'),
      h('p', { class: 'muted' }, 'Your data is always saved on this device. Add the sync token to back it up and share it with your other devices.'),
      h('label', { class: 'field' }, h('span', {}, 'Sync token'), input),
      h('div', { class: 'dialog-actions' },
        h('button', { class: 'btn ghost', onclick: () => { input.type = input.type === 'password' ? 'text' : 'password'; } }, 'Show'),
        h('span', { class: 'spacer' }),
        syncBtn,
        h('button', { class: 'btn primary', onclick: save }, 'Save'),
      ),
      msg,
      h('p', { class: 'hint', id: 'sync-detail' }, syncDetail()),
    ),
    archived.length ? h('section', { class: 'card' },
      h('h2', {}, 'Archived habits'),
      h('ul', { class: 'plain-list' }, archived.map((x) => h('li', {},
        h('span', {}, `${x.emoji || ''} ${x.name}`.trim()),
        h('button', { class: 'btn ghost', onclick: () => store.saveHabit({ id: x.id, archived: false }) }, 'Restore'),
      ))),
    ) : null,
    h('section', { class: 'card' },
      h('h2', {}, 'Install'),
      h('p', { class: 'muted' }, 'Add this app to your home screen to use it like a native app, even offline. On iPhone: Share → Add to Home Screen. On Android/desktop Chrome: the install icon in the address bar or menu.'),
    ),
  ].filter(Boolean));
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
}

function syncDaysHint() {
  const days = checkedDays();
  $('#days-hint').textContent = days.length ? scheduleText({ days }) : 'Pick at least one day.';
}

function syncTypeFields() {
  const type = habitForm.elements.type.value;
  habitForm.classList.toggle('is-count', type === 'count');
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
  f.startDate.max = todayKey();
  f.archived.checked = !!habit?.archived;
  const color = habit?.color || COLORS[store.activeHabits({ includeArchived: true }).length % COLORS.length];
  f.color.value = color;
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
  const data = {
    id: editingId || store.uid(),
    name,
    emoji: f.emoji.value.trim(),
    type,
    target: type === 'count' ? Math.max(0.01, Number(f.target.value) || 1) : null,
    unit: type === 'count' ? f.unit.value.trim() : '',
    step: type === 'count' ? Math.max(0.01, Number(f.step.value) || 1) : null,
    days: days.length === 7 ? null : days,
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
    if (e.target === d || e.target.closest('[data-close]')) d.close();
  });
});

// ---------- Boot ----------
async function boot() {
  buildSwatches();
  buildDaypicker();
  await store.load();
  route();
  window.addEventListener('hashchange', () => { view.focus({ preventScroll: true }); window.scrollTo(0, 0); route(); });

  // Re-render on data change, but don't clobber the settings form while typing.
  store.onChange(() => {
    if (!location.hash.startsWith('#/settings')) route();
    else if (store.activeHabits({ includeArchived: true }).some((x) => x.archived) !== !!$('.plain-list')) route();
  });

  syncer.onStatus(updateSyncIndicator);
  updateSyncIndicator(syncer.status);
  $('#sync-indicator').addEventListener('click', () => { location.hash = '#/settings'; });
  syncer.startAutoSync();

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
