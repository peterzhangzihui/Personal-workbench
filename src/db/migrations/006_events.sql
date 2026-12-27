-- 006_events.sql · S5.2 埋点事件（只新增 events 表，不改业务表）
-- 白名单事件：page_view / portal_course_view / inquiry_submit / share_view / module_toggle / search（docs/05 §十二）
-- 不存搜索关键词原文（search 只记 keyword_len、result_count）；不存明文 IP（ip_hash = sha256(ip|SESSION_SECRET) 前 32 位）
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  path TEXT,
  user_id INTEGER,
  anon_id TEXT,
  ref TEXT,
  meta_json TEXT,
  ip_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_events_name_created ON events(name, created_at);
CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);
