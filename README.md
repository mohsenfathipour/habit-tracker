# Habits: offline-first habit tracker PWA

**Live:** https://habit-tracker.mohsenfathipour.com

![Habits: build good habits, break bad ones](public/og-image.png)

A plain HTML, CSS and JS habit tracker with no framework and no build step. A Cloudflare Worker serves it, and it can sync to D1.

- **Habit types:** daily yes/no, count toward a daily goal (water, pages…), checklists (e.g. a gym routine, with a different list per weekday), and habits to avoid (each day counts as clean unless you log a slip).
- **Schedules:** each habit can repeat on chosen weekdays and belong to a time of day (morning, afternoon, evening). The Today screen groups habits by time of day.
- **Reminders:** an optional time per habit. A Cloudflare scheduled job sends a Web Push notification on scheduled days if the habit isn't done yet.
- **Stats:** current and best streak, 30-day and all-time completion rate, and a 6-month heatmap.
- **Notes:** a note and a mood (1–5) for any habit on any day.
- **Offline-first:** data is stored in IndexedDB, and a service worker caches the app shell. It can be installed to the home screen.
- **Sync:** changes are pushed and pulled through `/api/*` and protected by one secret token. When the same record was edited on two devices, the most recent edit wins.

## Project layout

```
public/            static app (served by Workers Static Assets)
  index.html       shell + dialogs
  app.js           UI, routing, rendering
  store.js         IndexedDB + in-memory state, dirty tracking
  sync.js          push/pull sync with the Worker
  stats.js         streak / rate calculations
  dates.js         local-date helpers (YYYY-MM-DD keys)
  sw.js            service worker (bump VERSION on deploy)
  manifest.webmanifest, icons/
public/notify.js   Web Push subscribe / unsubscribe
src/worker.js      API (/api/ping, /api/push, /api/pull, /api/notify/*) + per-minute reminder cron
src/webpush.js     Web Push encryption (RFC 8291) + VAPID (RFC 8292) using WebCrypto
migrations/        D1 schema
scripts/make-icons.mjs  regenerates PNG icons (npm run icons)
```

## Deploy (first time)

```bash
npm install
npx wrangler login

# 1. Create the database and paste the printed database_id into wrangler.jsonc
npx wrangler d1 create habit-tracker

# 2. Create the table
npm run db:migrate:remote

# 3. Set your sync secret (generate a long random one)
openssl rand -base64 32
npx wrangler secret put SYNC_TOKEN

# 3b. Reminders: create a VAPID key pair and store it as a secret
node scripts/make-vapid.mjs | npx wrangler secret put VAPID_PRIVATE_JWK

# 4. Deploy
npm run deploy
```

Open the `*.workers.dev` URL. Go to **Settings**, paste the same token and press **Save**. Do the same on each of your devices.

To update later, change the files, bump `VERSION` in `public/sw.js`, and run `npm run deploy`.

Then turn on reminders in **Settings → Reminders** on each device that should get them. On iPhone and iPad, add the app to the Home Screen first and open it from there.

Don't change `VAPID_PRIVATE_JWK` once it's set: every device would need to turn notifications off and on again.

## Local development

```bash
npm run db:migrate:local
npm run dev          # http://localhost:8787, token from .dev.vars (dev-token)
```

## SEO and link previews

- `index.html` has a title, meta description, Open Graph and Twitter tags, and JSON-LD (`WebApplication`).
- The Worker fills in the site URL (canonical, `og:url`, `og:image`) and serves `/robots.txt` and `/sitemap.xml`.
- After you add a custom domain, set it as the single canonical address:
  add `"vars": { "SITE_URL": "https://habits.example.com" }` to `wrangler.jsonc` and redeploy.
- Unknown paths return a real 404 (`public/404.html`).

## Notes

- Your token is stored in the browser's `localStorage` on each device. Anyone who has the token can read and write your habit data, so keep it private. To rotate it, run `wrangler secret put SYNC_TOKEN` again and re-enter the new token on each device.
- Deleting a habit is a soft delete, so the deletion syncs to your other devices. The habit's past entries stay in D1 but are hidden.
- Dates use each device's local timezone.
