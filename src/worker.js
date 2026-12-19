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

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
