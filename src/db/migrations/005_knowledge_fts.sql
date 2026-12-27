-- 005 知识库全文检索（S4.3）：notes_fts（FTS5 trigram 分词，支持中文子串）+ 与 notes 同步的触发器 + 存量回填
-- 采用独立 FTS 表（不设 content= 外部内容表），触发器里直接用 DELETE / INSERT 维护，避免 external content 删除语法坑。
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  title,
  body_md,
  tokenize = 'trigram'
);

CREATE TRIGGER IF NOT EXISTS notes_fts_ai AFTER INSERT ON notes BEGIN
  INSERT INTO notes_fts(rowid, title, body_md) VALUES (new.id, COALESCE(new.title, ''), COALESCE(new.body_md, ''));
END;

CREATE TRIGGER IF NOT EXISTS notes_fts_au AFTER UPDATE ON notes BEGIN
  DELETE FROM notes_fts WHERE rowid = old.id;
  INSERT INTO notes_fts(rowid, title, body_md) VALUES (new.id, COALESCE(new.title, ''), COALESCE(new.body_md, ''));
END;

CREATE TRIGGER IF NOT EXISTS notes_fts_ad AFTER DELETE ON notes BEGIN
  DELETE FROM notes_fts WHERE rowid = old.id;
END;

INSERT INTO notes_fts(rowid, title, body_md)
SELECT n.id, COALESCE(n.title, ''), COALESCE(n.body_md, '')
FROM notes n
WHERE n.id NOT IN (SELECT rowid FROM notes_fts);
