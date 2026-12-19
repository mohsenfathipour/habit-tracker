// Web Push subscription management for habit reminders.
import { getToken } from './sync.js';

export const supported = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

function b64uToBytes(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const messages = {
      unauthorized: 'Sync token rejected. Check Cloud sync above.',
      notifications_not_configured: 'Notifications are not set up on the server yet (missing VAPID key).',
      not_subscribed: 'This device is not subscribed. Turn notifications on again.',
    };
    throw new Error(messages[data.error] || `Server error (${res.status})`);
  }
  return data;
}

export async function currentSubscription() {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

const sameKey = (sub, key) => {
  const k = sub?.options?.applicationServerKey;
  if (!k) return true; // can't tell; assume fine
  const a = new Uint8Array(k), b = b64uToBytes(key);
  return a.length === b.length && a.every((x, i) => x === b[i]);
};

export async function enable() {
  if (!supported()) throw new Error('Notifications are not supported here.');
  if (!getToken()) throw new Error('Turn on Cloud sync first.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notification permission was not granted.');
  const { key } = await api('/api/notify/key');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) });
  await api('/api/notify/subscribe', { subscription: sub.toJSON(), tz: tz() });
  return sub;
}

export async function disable() {
  const sub = await currentSubscription();
  if (!sub) return;
  await api('/api/notify/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}

export async function test() {
  const sub = await currentSubscription();
  if (!sub) throw new Error('Notifications are off on this device.');
  const res = await api('/api/notify/test', { endpoint: sub.endpoint });
  if (!res.ok) throw new Error(`Push service answered ${res.status}.`);
}

// Keep the server's copy (and timezone) fresh; called on app start.
export async function refresh() {
  try {
    if (!supported() || !getToken() || Notification.permission !== 'granted') return;
    const sub = await currentSubscription();
    if (sub) await api('/api/notify/subscribe', { subscription: sub.toJSON(), tz: tz() });
  } catch { /* offline or not configured: ignore */ }
}
