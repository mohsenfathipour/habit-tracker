import { dirtyRecords, markClean, applyRemote, getMeta, setMeta, onChange } from './store.js';

const TOKEN_KEY = 'habit-sync-token';
const PUSH_CHUNK = 400;

let running = null;
let rerun = false;
let timer = null;
const statusListeners = new Set();
export let status = { state: 'idle', lastSync: null, error: null };

export const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export const onStatus = (fn) => statusListeners.add(fn);
function setStatus(patch) {
  status = { ...status, ...patch };
  statusListeners.forEach((fn) => fn(status));
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
      ...(options.headers || {}),
    },
    cache: 'no-store',
  });
  if (res.status === 401) throw Object.assign(new Error('Invalid sync token'), { code: 'unauthorized' });
  if (res.status === 503) throw Object.assign(new Error('Sync is not configured on the server'), { code: 'not_configured' });
  if (!res.ok) throw new Error(`Server error (${res.status})`);
  return res.json();
}

export async function testToken(token) {
  const res = await fetch('/api/ping', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  return res.ok;
}

const strip = ({ dirty, ...rest }) => rest;

async function runSync() {
  // Push local changes in chunks.
  for (let i = 0; i < 50; i++) {
    const dirty = dirtyRecords().slice(0, PUSH_CHUNK);
    if (!dirty.length) break;
    const changes = dirty.map(({ kind, rec }) => ({
      kind, id: rec.id, updatedAt: rec.updatedAt, deleted: !!rec.deleted, data: strip(rec),
    }));
    await api('/api/push', { method: 'POST', body: JSON.stringify({ changes }) });
    await markClean(changes);
  }
  // Pull remote changes.
  let cursor = (await getMeta('cursor')) || 0;
  for (let i = 0; i < 100; i++) {
    const res = await api(`/api/pull?since=${cursor}`);
    await applyRemote(res.records);
    cursor = res.cursor;
    await setMeta('cursor', cursor);
    if (!res.more) break;
  }
}

export async function sync() {
  if (!getToken()) {
    setStatus({ state: 'off', error: null });
    return;
  }
  if (!navigator.onLine) {
    setStatus({ state: 'offline' });
    return;
  }
  if (running) {
    rerun = true;
    return running;
  }
  setStatus({ state: 'syncing', error: null });
  running = (async () => {
    try {
      do {
        rerun = false;
        await runSync();
      } while (rerun);
      setStatus({ state: 'ok', lastSync: Date.now(), error: null });
    } catch (err) {
      setStatus({ state: err.code === 'unauthorized' ? 'unauthorized' : 'error', error: err.message });
    } finally {
      running = null;
    }
  })();
  return running;
}

export async function resetCursor() {
  await setMeta('cursor', 0);
}

export function startAutoSync() {
  // Debounced push after local edits.
  onChange((local) => {
    if (!local) return;
    clearTimeout(timer);
    timer = setTimeout(sync, 1500);
  });
  window.addEventListener('online', sync);
  window.addEventListener('offline', () => setStatus({ state: 'offline' }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync();
  });
  setInterval(() => document.visibilityState === 'visible' && sync(), 5 * 60 * 1000);
  sync();
}
