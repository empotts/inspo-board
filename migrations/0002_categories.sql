-- Categories: "video" splits into long-form and short-form, social posts get
-- their own type, and any item can be flagged as a trend. SQLite cannot change
-- a CHECK constraint in place, so the table is rebuilt.
PRAGMA defer_foreign_keys = true;

CREATE TABLE items_new (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  image TEXT,
  thumb TEXT,
  site TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  embed TEXT,
  type TEXT NOT NULL CHECK (type IN ('long-form', 'short-form', 'photo', 'graphic', 'post', 'other')),
  trend INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  width INTEGER,
  height INTEGER,
  added_by TEXT NOT NULL REFERENCES users (id),
  added_via_key TEXT REFERENCES api_keys (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO items_new (id, board_id, url, title, description, image, thumb, site, author, embed, type, trend, note, tags,
  width, height, added_by, added_via_key, created_at, updated_at)
SELECT id, board_id, url, title, description, image, thumb, site, author, embed,
  CASE
    WHEN type = 'video' AND (url LIKE '%tiktok.com%' OR url LIKE '%/shorts/%' OR url LIKE '%instagram.com/reel%'
      OR (height IS NOT NULL AND width IS NOT NULL AND height > width)) THEN 'short-form'
    WHEN type = 'video' THEN 'long-form'
    WHEN url LIKE '%instagram.com/p/%' OR url LIKE '%twitter.com/%/status/%' OR url LIKE '%x.com/%/status/%'
      OR url LIKE '%threads.net/%' OR url LIKE '%linkedin.com/posts/%' THEN 'post'
    ELSE type
  END,
  0, note, tags, width, height, added_by, added_via_key, created_at, updated_at
FROM items;

DROP TABLE items;
ALTER TABLE items_new RENAME TO items;
CREATE INDEX items_board_created ON items (board_id, created_at DESC);
