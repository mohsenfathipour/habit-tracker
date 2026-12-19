import { sendPush, parseVapidJwk, vapidPublicKey } from './webpush.js';

const KINDS = new Set(['habit', 'entry']);
const MAX_PUSH = 500;
const PULL_PAGE = 1000;
const MAX_RECORD_BYTES = 16 * 1024;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        console.error(err);
        return json({ error: 'server_error' }, 500);
      }
    }
    if (url.pathname === '/robots.txt') return robots(siteOrigin(env, url));
    if (url.pathname === '/sitemap.xml') return sitemap(siteOrigin(env, url));
    if (url.pathname === '/') return homePage(request, env, url);
    return env.ASSETS.fetch(request);
  },

  // Cron trigger (every minute): send due habit reminders.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sendReminders(env, new Date(event.scheduledTime)).catch((err) => console.error('reminders', err)));
  },
};

// Public origin used in canonical / Open Graph URLs. Set SITE_URL (e.g. https://habits.example.com)
// once you have a custom domain so every host points search engines at one canonical address.
function siteOrigin(env, url) {
  return (env.SITE_URL || url.origin).replace(/\/+$/, '');
}

async function homePage(request, env, url) {
  const res = await env.ASSETS.fetch(request);
  const type = res.headers.get('Content-Type') || '';
  if (!res.ok || !type.includes('text/html')) return res;
  const html = (await res.text()).replaceAll('__ORIGIN__', siteOrigin(env, url));
  const headers = new Headers(res.headers);
  headers.delete('ETag');
  headers.delete('Content-Length');
  headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
  return new Response(html, { status: res.status, headers });
}

function robots(origin) {
  return new Response(`User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${origin}/sitemap.xml\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' },
  });
}

function sitemap(origin) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${origin}/</loc><changefreq>monthly</changefreq><priority>1.0</priority></url>
</urlset>
`;
  return new Response(xml, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' },
  });
}

async function handleApi(request, env, url) {
  if (!env.SYNC_TOKEN) return json({ error: 'sync_not_configured' }, 503);
  if (!(await authorized(request, env))) return json({ error: 'unauthorized' }, 401);

  const route = `${request.method} ${url.pathname}`;
  switch (route) {
    case 'GET /api/ping':
      return json({ ok: true });
    case 'POST /api/push':
      return push(request, env);
    case 'GET /api/pull':
      return pull(env, url);
    case 'GET /api/notify/key':
      return notifyKey(env);
    case 'POST /api/notify/subscribe':
      return notifySubscribe(request, env);
    case 'POST /api/notify/unsubscribe':
      return notifyUnsubscribe(request, env);
    case 'POST /api/notify/test':
      return notifyTest(request, env, url);
    default:
      return json({ error: 'not_found' }, 404);
  }
}

async function authorized(request, env) {
  const header = request.headers.get('Authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(token)),
    crypto.subtle.digest('SHA-256', enc.encode(env.SYNC_TOKEN)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

async function push(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'bad_json' }, 400);
  }
  const changes = Array.isArray(body?.changes) ? body.changes : null;
  if (!changes || changes.length > MAX_PUSH) return json({ error: 'bad_changes' }, 400);

  const statements = [];
  for (const c of changes) {
    if (!c || !KINDS.has(c.kind) || typeof c.id !== 'string' || c.id.length === 0 || c.id.length > 128
      || !Number.isFinite(c.updatedAt) || typeof c.data !== 'object' || c.data === null) {
      return json({ error: 'bad_record' }, 400);
    }
    const data = JSON.stringify(c.data);
    if (data.length > MAX_RECORD_BYTES) return json({ error: 'record_too_large' }, 413);
    // Last-write-wins: only replace when the incoming edit is newer.
    statements.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO records (kind, id, data, updated_at, deleted)
         SELECT ?1, ?2, ?3, ?4, ?5
         WHERE NOT EXISTS (
           SELECT 1 FROM records WHERE kind = ?1 AND id = ?2 AND updated_at >= ?4
         )`
      ).bind(c.kind, c.id, data, Math.trunc(c.updatedAt), c.deleted ? 1 : 0)
    );
  }
  if (statements.length) await env.DB.batch(statements);
  return json({ ok: true, received: statements.length });
}

async function pull(env, url) {
  const since = Number.parseInt(url.searchParams.get('since') || '0', 10) || 0;
  const { results } = await env.DB.prepare(
    'SELECT seq, kind, id, data, updated_at FROM records WHERE seq > ? ORDER BY seq LIMIT ?'
  ).bind(since, PULL_PAGE + 1).all();

  const more = results.length > PULL_PAGE;
  const page = more ? results.slice(0, PULL_PAGE) : results;
  const records = page.map((r) => ({
    kind: r.kind,
    id: r.id,
    updatedAt: r.updated_at,
    data: JSON.parse(r.data),
  }));
  const cursor = page.length ? page[page.length - 1].seq : since;
  return json({ records, cursor, more });
}

// ---------- Notifications ----------

function vapid(env, url) {
  if (!env.VAPID_PRIVATE_JWK) return null;
  return { jwk: parseVapidJwk(env.VAPID_PRIVATE_JWK), subject: siteOrigin(env, url || new URL('https://localhost')) };
}

function notifyKey(env) {
  const v = vapid(env);
  if (!v) return json({ error: 'notifications_not_configured' }, 503);
  return json({ key: vapidPublicKey(v.jwk) });
}

const validTz = (tz) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
};

async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}

async function notifySubscribe(request, env) {
  const body = await readJson(request);
  const sub = body?.subscription;
  const endpoint = sub?.endpoint;
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (typeof endpoint !== 'string' || !endpoint.startsWith('https://') || endpoint.length > 2048
    || typeof p256dh !== 'string' || p256dh.length > 200 || typeof auth !== 'string' || auth.length > 100) {
    return json({ error: 'bad_subscription' }, 400);
  }
  const tz = typeof body.tz === 'string' && validTz(body.tz) ? body.tz : 'UTC';
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, tz, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = ?2, auth = ?3, tz = ?4`
  ).bind(endpoint, p256dh, auth, tz, Date.now()).run();
  return json({ ok: true });
}

async function notifyUnsubscribe(request, env) {
  const body = await readJson(request);
  if (typeof body?.endpoint !== 'string') return json({ error: 'bad_request' }, 400);
  await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(body.endpoint).run();
  return json({ ok: true });
}

async function notifyTest(request, env, url) {
  const v = vapid(env, url);
  if (!v) return json({ error: 'notifications_not_configured' }, 503);
  const body = await readJson(request);
  const sub = await env.DB.prepare('SELECT * FROM push_subscriptions WHERE endpoint = ?').bind(body?.endpoint || '').first();
  if (!sub) return json({ error: 'not_subscribed' }, 404);
  const res = await sendPush(sub, { title: 'Habits', body: 'Notifications are working 🎉', tag: 'test', url: '/#/today' }, v);
  if (res.status === 404 || res.status === 410) {
    await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(sub.id).run();
  }
  return json({ ok: res.ok, status: res.status });
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function localParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: WEEKDAYS.indexOf(p.weekday), minutes: Number(p.hour) * 60 + Number(p.minute) };
}

const scheduledOn = (habit, weekday) =>
  !Array.isArray(habit.days) || habit.days.length === 0 || habit.days.length === 7 || habit.days.includes(weekday);

// Mirrors public/stats.js isDone().
function entryDone(habit, e) {
  if (!e || e.deleted) return false;
  if (habit.type === 'count') return e.value >= (habit.target || 1);
  if (habit.type === 'checklist') return e.total ? e.value >= e.total : e.value > 0;
  return e.value > 0;
}

const REMINDER_WINDOW_MIN = 30; // catch up if a cron run was missed

export async function sendReminders(env, now = new Date()) {
  const v = vapid(env);
  if (!v) return { sent: 0 };
  const { results: subs } = await env.DB.prepare('SELECT * FROM push_subscriptions').all();
  if (!subs.length) return { sent: 0 };
  const { results: rows } = await env.DB.prepare("SELECT data FROM records WHERE kind = 'habit' AND deleted = 0").all();
  const habits = rows.map((r) => JSON.parse(r.data)).filter((h) => h.reminder && !h.archived && !h.deleted);
  if (!habits.length) return { sent: 0 };

  let sent = 0;
  for (const sub of subs) {
    const local = localParts(now, sub.tz || 'UTC');
    const due = habits.filter((h) => {
      const [hh, mm] = String(h.reminder).split(':').map(Number);
      const at = hh * 60 + mm;
      return Number.isFinite(at) && local.minutes >= at && local.minutes - at < REMINDER_WINDOW_MIN
        && scheduledOn(h, local.weekday) && (!h.startDate || h.startDate <= local.date);
    });
    if (!due.length) continue;

    const pending = [];
    for (const h of due) {
      if (h.type !== 'avoid') {
        const e = await env.DB.prepare("SELECT data FROM records WHERE kind = 'entry' AND id = ?").bind(`${h.id}|${local.date}`).first();
        if (e && entryDone(h, JSON.parse(e.data))) continue;
      }
      const claim = await env.DB.prepare('INSERT OR IGNORE INTO reminders_sent (key, sent_at) VALUES (?, ?)')
        .bind(`${sub.id}|${h.id}|${local.date}`, Date.now()).run();
      if (claim.meta.changes) pending.push(h);
    }
    if (!pending.length) continue;

    const title = pending.length === 1 ? `${pending[0].emoji ? `${pending[0].emoji} ` : ''}${pending[0].name}` : 'Habit reminders';
    const body = pending.length === 1
      ? (pending[0].type === 'avoid' ? 'Stay on track today 💪' : 'Time for this habit.')
      : pending.map((h) => `${h.emoji || '•'} ${h.name}`).join('\n');
    const res = await sendPush(sub, { title, body, tag: `reminder-${local.date}-${pending.map((h) => h.id).join(',')}`, url: '/#/today' }, v);
    if (res.status === 404 || res.status === 410) {
      await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(sub.id).run();
    } else if (res.ok) {
      sent++;
    } else {
      console.warn('push failed', res.status, await res.text());
    }
  }
  await env.DB.prepare('DELETE FROM reminders_sent WHERE sent_at < ?').bind(Date.now() - 3 * 86400000).run();
  return { sent };
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
