-- 001 · 基础：全局设置
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT
);

INSERT OR IGNORE INTO settings(key, value, updated_at)
VALUES ('recycle_days', '30', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
