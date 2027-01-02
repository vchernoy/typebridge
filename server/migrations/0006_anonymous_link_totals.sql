-- Daily totals of short links made without an account: one row per UTC day.
-- A total counts links and their bytes only; it names no link, address or person.
CREATE TABLE anonymous_link_totals (
  -- The UTC day as YYYY-MM-DD.
  day TEXT PRIMARY KEY,
  links INTEGER NOT NULL,
  bytes INTEGER NOT NULL
);
