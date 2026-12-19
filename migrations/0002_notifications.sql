-- Web Push subscriptions (one per device/browser that enabled notifications).
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint   TEXT    NOT NULL UNIQUE,
  p256dh     TEXT    NOT NULL,
  auth       TEXT    NOT NULL,
  tz         TEXT    NOT NULL DEFAULT 'UTC',
  created_at INTEGER NOT NULL
);

-- Reminders already sent, so the per-minute cron never sends one twice.
CREATE TABLE IF NOT EXISTS reminders_sent (
  key     TEXT    PRIMARY KEY,  -- subscriptionId|habitId|YYYY-MM-DD
  sent_at INTEGER NOT NULL
);
