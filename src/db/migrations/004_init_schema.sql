-- 004 · 基线业务表：按 docs/04 一次建齐其余全部业务表（S1.8）
-- 说明：users/roles/user_roles/sessions 由 002 建立；permissions/role_permissions/assignments/client_bindings/module_states/audit_logs/notifications 由 003 建立。
-- notes_fts 留给 S4.3（005_knowledge_fts.sql）；events 留给 S5.2（006_events.sql）。

-- ---------- M02 客户与商机 ----------
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  short_name TEXT,
  industry TEXT,
  region TEXT,
  size_tag TEXT,
  level_tag TEXT,
  source TEXT,
  owner_id INTEGER REFERENCES users(id),
  tags_json TEXT DEFAULT '[]',
  notes TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  title TEXT,
  phone TEXT,
  email TEXT,
  wechat TEXT,
  is_primary INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'direct',
  commission_rate REAL NOT NULL DEFAULT 0,
  contact_name TEXT,
  contact_phone TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS inquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  company TEXT NOT NULL,
  title TEXT,
  phone TEXT,
  email TEXT,
  need TEXT,
  message TEXT,
  source_page TEXT,
  utm_json TEXT,
  privacy_agreed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new',
  lead_id INTEGER,
  ip_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT,
  title TEXT NOT NULL,
  client_id INTEGER REFERENCES clients(id),
  contact_name TEXT,
  contact_phone TEXT,
  contact_email TEXT,
  source TEXT NOT NULL DEFAULT 'other',
  stage TEXT NOT NULL DEFAULT 'new',
  expected_amount REAL,
  expected_close_at TEXT,
  owner_id INTEGER REFERENCES users(id),
  channel_id INTEGER REFERENCES channels(id),
  channel_commission_rate REAL DEFAULT 0,
  need_note TEXT,
  next_action_at TEXT,
  lost_reason TEXT,
  inquiry_id INTEGER REFERENCES inquiries(id),
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS interactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'other',
  content TEXT NOT NULL,
  occurred_at TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);

-- ---------- M03 课程与案例 ----------
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'doc',
  storage_path TEXT,
  external_url TEXT,
  size_bytes INTEGER,
  mime TEXT,
  tags_json TEXT DEFAULT '[]',
  publish_state TEXT NOT NULL DEFAULT 'draft',
  owner_id INTEGER REFERENCES users(id),
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS courses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  subtitle TEXT,
  summary TEXT,
  target_levels_json TEXT DEFAULT '[]',
  duration_min INTEGER,
  deliverables TEXT,
  price_min REAL,
  price_max REAL,
  show_price INTEGER NOT NULL DEFAULT 0,
  cover_asset_id INTEGER REFERENCES assets(id),
  tags_json TEXT DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  publish_state TEXT NOT NULL DEFAULT 'draft',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS course_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  version_no TEXT NOT NULL,
  outline_md TEXT,
  highlights TEXT,
  change_note TEXT,
  publish_state TEXT NOT NULL DEFAULT 'draft',
  is_current INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  client_display_name TEXT NOT NULL,
  industry TEXT,
  target_levels_json TEXT DEFAULT '[]',
  challenge_md TEXT,
  approach_md TEXT,
  result_metrics_json TEXT DEFAULT '[]',
  related_course_ids_json TEXT DEFAULT '[]',
  publish_state TEXT NOT NULL DEFAULT 'draft',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS asset_links (
  asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  resource_type TEXT NOT NULL,
  resource_id INTEGER NOT NULL,
  PRIMARY KEY (asset_id, resource_type, resource_id)
);

-- ---------- M05 交付与排期 ----------
CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT,
  title TEXT NOT NULL,
  client_id INTEGER REFERENCES clients(id),
  course_id INTEGER REFERENCES courses(id),
  course_version_id INTEGER REFERENCES course_versions(id),
  start_at TEXT,
  end_at TEXT,
  city TEXT,
  venue TEXT,
  mode TEXT NOT NULL DEFAULT 'offline',
  audience_level TEXT,
  headcount INTEGER,
  lead_trainer_id INTEGER REFERENCES users(id),
  assistant_id INTEGER REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'planned',
  fee_amount REAL,
  cancel_reason TEXT,
  notes TEXT,
  review_summary_md TEXT,
  review_improve_md TEXT,
  publish_report INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS delivery_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id INTEGER NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  due_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  assignee_id INTEGER REFERENCES users(id),
  sort_order INTEGER NOT NULL DEFAULT 0,
  done_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS delivery_students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id INTEGER NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id),
  name TEXT NOT NULL,
  company TEXT,
  title TEXT,
  email TEXT NOT NULL,
  UNIQUE (delivery_id, email)
);

CREATE TABLE IF NOT EXISTS delivery_staff (
  delivery_id INTEGER NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_in_delivery TEXT NOT NULL DEFAULT 'assistant',
  PRIMARY KEY (delivery_id, user_id)
);

-- ---------- M06 反馈与效果 ----------
CREATE TABLE IF NOT EXISTS surveys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id INTEGER NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'import',
  external_id TEXT,
  question_count INTEGER,
  submitted_count INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS survey_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  qno INTEGER NOT NULL,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'score',
  max_score REAL DEFAULT 5,
  is_overall INTEGER NOT NULL DEFAULT 0,
  dimension TEXT
);

CREATE TABLE IF NOT EXISTS survey_responses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  external_id TEXT,
  submitted_at TEXT,
  raw_json TEXT
);

CREATE TABLE IF NOT EXISTS survey_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  dimension TEXT NOT NULL,
  avg_score REAL,
  sample_n INTEGER,
  distribution_json TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS feedback_highlights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id INTEGER REFERENCES deliveries(id) ON DELETE CASCADE,
  survey_id INTEGER REFERENCES surveys(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'pos',
  is_public INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------- M08 经营财务 ----------
CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no TEXT NOT NULL UNIQUE,
  client_id INTEGER REFERENCES clients(id),
  title TEXT NOT NULL,
  amount REAL NOT NULL DEFAULT 0,
  tax_rate REAL DEFAULT 0,
  sign_date TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS contract_deliveries (
  contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  delivery_id INTEGER NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  PRIMARY KEY (contract_id, delivery_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  amount REAL NOT NULL DEFAULT 0,
  due_date TEXT,
  paid_at TEXT,
  invoice_no TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS costs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id INTEGER REFERENCES deliveries(id),
  contract_id INTEGER REFERENCES contracts(id),
  category TEXT NOT NULL DEFAULT 'other',
  amount REAL NOT NULL DEFAULT 0,
  occurred_at TEXT,
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);

-- ---------- M07 内容营销与 M10 门户 ----------
CREATE TABLE IF NOT EXISTS content_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'article',
  platform TEXT,
  status TEXT NOT NULL DEFAULT 'idea',
  publish_at TEXT,
  url TEXT,
  tags_json TEXT DEFAULT '[]',
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS portal_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  title TEXT,
  content_md TEXT,
  publish_state TEXT NOT NULL DEFAULT 'draft',
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);

-- ---------- 分享 ----------
CREATE TABLE IF NOT EXISTS share_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,
  resource_type TEXT NOT NULL,
  resource_id INTEGER NOT NULL,
  allow_download INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT,
  expires_at TEXT,
  watermark_text TEXT,
  view_count INTEGER NOT NULL DEFAULT 0,
  revoked_at TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS share_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  share_id INTEGER NOT NULL REFERENCES share_links(id) ON DELETE CASCADE,
  ip_hash TEXT,
  ua TEXT,
  referer TEXT,
  viewed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------- M09 知识库与 AI ----------
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body_md TEXT,
  category TEXT,
  tags_json TEXT DEFAULT '[]',
  visibility TEXT NOT NULL DEFAULT 'internal',
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS ai_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  input_text TEXT,
  output_text TEXT,
  model TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------- 索引 ----------
CREATE INDEX IF NOT EXISTS idx_clients_deleted ON clients(deleted_at);
CREATE INDEX IF NOT EXISTS idx_contacts_client ON contacts(client_id);
CREATE INDEX IF NOT EXISTS idx_leads_client ON leads(client_id);
CREATE INDEX IF NOT EXISTS idx_leads_stage ON leads(stage);
CREATE INDEX IF NOT EXISTS idx_leads_deleted ON leads(deleted_at);
CREATE INDEX IF NOT EXISTS idx_interactions_target ON interactions(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_courses_publish ON courses(publish_state);
CREATE INDEX IF NOT EXISTS idx_courses_deleted ON courses(deleted_at);
CREATE INDEX IF NOT EXISTS idx_course_versions_course ON course_versions(course_id);
CREATE INDEX IF NOT EXISTS idx_cases_publish ON cases(publish_state);
CREATE INDEX IF NOT EXISTS idx_assets_publish ON assets(publish_state);
CREATE INDEX IF NOT EXISTS idx_assets_deleted ON assets(deleted_at);
CREATE INDEX IF NOT EXISTS idx_asset_links_res ON asset_links(resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_deliveries_client ON deliveries(client_id);
CREATE INDEX IF NOT EXISTS idx_deliveries_course ON deliveries(course_id);
CREATE INDEX IF NOT EXISTS idx_deliveries_start ON deliveries(start_at);
CREATE INDEX IF NOT EXISTS idx_deliveries_deleted ON deliveries(deleted_at);
CREATE INDEX IF NOT EXISTS idx_delivery_tasks_delivery ON delivery_tasks(delivery_id);
CREATE INDEX IF NOT EXISTS idx_delivery_students_delivery ON delivery_students(delivery_id);
CREATE INDEX IF NOT EXISTS idx_delivery_students_user ON delivery_students(user_id);
CREATE INDEX IF NOT EXISTS idx_surveys_delivery ON surveys(delivery_id);
CREATE INDEX IF NOT EXISTS idx_survey_questions_survey ON survey_questions(survey_id);
CREATE INDEX IF NOT EXISTS idx_survey_responses_survey ON survey_responses(survey_id);
CREATE INDEX IF NOT EXISTS idx_survey_scores_survey ON survey_scores(survey_id);
CREATE INDEX IF NOT EXISTS idx_highlights_delivery ON feedback_highlights(delivery_id);
CREATE INDEX IF NOT EXISTS idx_highlights_public ON feedback_highlights(is_public);
CREATE INDEX IF NOT EXISTS idx_contracts_client ON contracts(client_id);
CREATE INDEX IF NOT EXISTS idx_contracts_deleted ON contracts(deleted_at);
CREATE INDEX IF NOT EXISTS idx_payments_contract ON payments(contract_id);
CREATE INDEX IF NOT EXISTS idx_costs_delivery ON costs(delivery_id);
CREATE INDEX IF NOT EXISTS idx_content_status ON content_items(status);
CREATE INDEX IF NOT EXISTS idx_content_deleted ON content_items(deleted_at);
CREATE INDEX IF NOT EXISTS idx_inquiries_created ON inquiries(created_at);
CREATE INDEX IF NOT EXISTS idx_notes_deleted ON notes(deleted_at);
CREATE INDEX IF NOT EXISTS idx_share_links_res ON share_links(resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_share_views_share ON share_views(share_id);
