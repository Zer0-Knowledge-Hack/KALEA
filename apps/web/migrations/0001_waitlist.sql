-- People who asked to be told when Kalea launches. Only what is needed to write to them.
CREATE TABLE waitlist (
  email TEXT PRIMARY KEY,
  country TEXT NOT NULL,
  locale TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
