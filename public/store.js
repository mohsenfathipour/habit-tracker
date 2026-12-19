// Local-first data store: in-memory maps backed by IndexedDB.
// Every local change bumps updatedAt and sets dirty=true so sync can push it.

const DB_NAME = 'habit-tracker';
const DB_VERSION = 1;
let dbPromise;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('habits', { keyPath: 'id' });
        db.createObjectStore('entries', { keyPath: 'id' });
        db.createObjectStore('meta');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

const wrap = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function getAll(store) {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).getAll());
}

async function putMany(store, items) {
  if (!items.length) return;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const item of items) os.put(item);
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

export async function getMeta(key) {
  const db = await openDb();
  return wrap(db.transaction('meta').objectStore('meta').get(key));
}

export async function setMeta(key, value) {
  const db = await openDb();
  return wrap(db.transaction('meta', 'readwrite').objectStore('meta').put(value, key));
}

// ---- In-memory state ----
export const habits = new Map();  // id -> habit
export const entries = new Map(); // `${habitId}|${date}` -> entry

const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);
const emit = (local) => listeners.forEach((fn) => fn(local));

export async function load() {
  const [hs, es] = await Promise.all([getAll('habits'), getAll('entries')]);
  hs.forEach((h) => habits.set(h.id, h));
  es.forEach((e) => entries.set(e.id, e));
}

export const uid = () =>
  (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

export const entryId = (habitId, date) => `${habitId}|${date}`;
export const getEntry = (habitId, date) => {
  const e = entries.get(entryId(habitId, date));
  return e && !e.deleted ? e : undefined;
};

export function activeHabits({ includeArchived = false } = {}) {
  return [...habits.values()]
    .filter((h) => !h.deleted && (includeArchived || !h.archived))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt - b.createdAt);
}

export function entriesFor(habitId) {
  const out = [];
  for (const e of entries.values()) if (e.habitId === habitId && !e.deleted) out.push(e);
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

export async function saveHabit(habit) {
  const prev = habits.get(habit.id);
  const next = { ...prev, ...habit, updatedAt: Date.now(), dirty: true };
  habits.set(next.id, next);
  await putMany('habits', [next]);
  emit(true);
  return next;
}

export const deleteHabit = (id) => saveHabit({ id, deleted: true });

export async function setEntry(habitId, date, patch) {
  const id = entryId(habitId, date);
  const prev = entries.get(id);
  const base = prev && !prev.deleted ? prev : { id, habitId, date, value: 0, note: '', mood: null };
  const next = { ...base, ...patch, deleted: false, updatedAt: Date.now(), dirty: true };
  entries.set(id, next);
  await putMany('entries', [next]);
  emit(true);
  return next;
}

// ---- Sync helpers ----
export function dirtyRecords() {
  const out = [];
  for (const h of habits.values()) if (h.dirty) out.push({ kind: 'habit', rec: h });
  for (const e of entries.values()) if (e.dirty) out.push({ kind: 'entry', rec: e });
  return out;
}

export async function markClean(sent) {
  const hs = [], es = [];
  for (const { kind, id, updatedAt } of sent) {
    const map = kind === 'habit' ? habits : entries;
    const cur = map.get(id);
    if (cur && cur.dirty && cur.updatedAt === updatedAt) {
      const clean = { ...cur, dirty: false };
      map.set(id, clean);
      (kind === 'habit' ? hs : es).push(clean);
    }
  }
  await Promise.all([putMany('habits', hs), putMany('entries', es)]);
}

// Apply records from the server (last-write-wins). Returns true if anything changed.
export async function applyRemote(records) {
  const hs = [], es = [];
  for (const r of records) {
    const map = r.kind === 'habit' ? habits : r.kind === 'entry' ? entries : null;
    if (!map) continue;
    const cur = map.get(r.id);
    if (!cur || r.updatedAt > cur.updatedAt) {
      const next = { ...r.data, id: r.id, updatedAt: r.updatedAt, dirty: false };
      map.set(r.id, next);
      (r.kind === 'habit' ? hs : es).push(next);
    }
  }
  await Promise.all([putMany('habits', hs), putMany('entries', es)]);
  if (hs.length || es.length) emit(false);
  return hs.length + es.length > 0;
}
