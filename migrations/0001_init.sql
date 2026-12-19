-- One row per synced record (a habit or a day entry).
-- seq is re-assigned on every accepted write (INSERT OR REPLACE), so it is a
-- monotonic change cursor that clients pull from.
CREATE TABLE IF NOT EXISTS records (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT    NOT NULL,
  id         TEXT    NOT NULL,
  data       TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0,
  UNIQUE (kind, id)
);
