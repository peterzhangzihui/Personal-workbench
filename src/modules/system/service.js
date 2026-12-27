'use strict';
const db = require('../../db/connection');
const modules = require('../../core/modules');
const ui = require('../../core/ui');
const { audit } = require('../../core/audit');
const shareCore = require('../../core/share');
const backupCore = require('../../core/backup');

const STATE_LABELS = { enabled: '启用', hidden: '隐藏', disabled: '下线' };

const STATE_NOTES = {
  enabled: '按角色权限全员可见',
  hidden: '仅主理人可见；其他角色导航不显示，直达 URL 返回 403',
  disabled: '全员不可访问（含主理人，直达 URL 返回 404）；数据保留，可随时恢复',
};

function modulesAdminPage(ctx, opts) {
  const list = modules
    .load()
    .slice()
    .sort((a, b) => String(a.code).localeCompare(String(b.code)))
    .map((m) => {
    const state = modules.stateOf(m.id, ctx);
    return {
      id: m.id,
      code: m.code,
      name: m.name,
      version: m.version,
      group: m.nav.group,
      label: m.nav.label,
      href: m.nav.href,
      state,
      stateNote: STATE_NOTES[state] || '',
      permCount: m.permissions.length,
      tableCount: m.tables.length,
      dependsOn: (m.dependsOn || []).join('、') || '无',
    };
  });
  const audits = db
    .all(
      `SELECT a.*, u.name AS user_name FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       WHERE a.action = 'module.state.change' ORDER BY a.id DESC LIMIT 8`
    )
    .map((a) => {
      let from = {};
      let to = {};
      try { from = JSON.parse(a.before_json || '{}'); } catch (_e) { from = {}; }
      try { to = JSON.parse(a.after_json || '{}'); } catch (_e) { to = {}; }
      return {
        id: a.id,
        time: a.created_at,
        userName: a.user_name || '系统',
        resourceId: a.resource_id,
        fromLabel: STATE_LABELS[from.state] || from.state || '—',
        toLabel: STATE_LABELS[to.state] || to.state || '—',
      };
    });
  return {
    title: '系统管理 · 模块开关',
    breadcrumb: [{ label: '系统管理', href: '/admin/modules' }, { label: '模块开关' }],
    moduleCode: 'M11',
    headerIcon: 'settings',
    subtitle: '启用 / 隐藏 / 下线三态开关：立即生效、数据保留、每次切换写入审计日志',
    adminTabs: ADMIN_TABS('/admin/modules'),
    modules: list,
    audits,
    stateLabels: STATE_LABELS,
    toast: opts && opts.toast ? String(opts.toast) : '',
  };
}

/* -------------------- 数据存储（/admin/data，仅 owner 只读查看） -------------------- */

function ADMIN_TABS(activeHref) {
  return [
    { label: '模块开关', href: '/admin/modules', active: activeHref === '/admin/modules' },
    { label: '用户与账号', href: '/admin/users', active: activeHref === '/admin/users' },
    { label: '审计日志', href: '/admin/audit', active: activeHref === '/admin/audit' },
    { label: '备份恢复', href: '/admin/backup', active: activeHref === '/admin/backup' },
    { label: '数据存储', href: '/admin/data', active: activeHref === '/admin/data' },
    { label: '分享链接', href: '/admin/shares', active: activeHref === '/admin/shares' },
    { label: '迭代看板', href: '/admin/insights', active: activeHref === '/admin/insights' },
  ];
}

const TABLE_GROUPS = [
  {
    name: '账号与权限（系统）',
    tables: {
      users: '账号（姓名、邮箱、密码哈希、是否主理人、状态）',
      roles: '角色字典（owner / ops / editor / client / student / guest）',
      permissions: '权限点字典（模块.对象.动作）',
      role_permissions: '角色 × 权限点授权关系',
      user_roles: '用户 × 角色',
      sessions: '登录会话（sid、过期时间）',
      assignments: '资源指派（用户 → 客户 / 课程 / 场次 / 资产）',
      client_bindings: '客户方对接人绑定的客户',
      module_states: '模块三态开关（enabled / hidden / disabled）',
      settings: '全局设置键值对（回收站天数、演示数据标记）',
      schema_migrations: '已执行的数据库迁移记录',
      notifications: '站内通知（铃铛未读来源）',
      audit_logs: '审计日志（每次写操作留痕）',
    },
  },
  {
    name: '客户与商机（M02）',
    tables: {
      clients: '客户',
      contacts: '联系人（手机 / 邮箱 / 微信）',
      channels: '合作渠道与佣金比例',
      leads: '商机线索（阶段、金额、渠道）',
      interactions: '跟进记录（电话 / 会议 / 邮件 / 拜访）',
      inquiries: '门户留资原始记录',
    },
  },
  {
    name: '课程与案例（M03）',
    tables: {
      courses: '课程卡片（标题、简介、层级、报价、发布态）',
      course_versions: '课纲版本（每门课的多个版本，只有一个当前版本）',
      cases: '客户案例（脱敏）',
    },
  },
  {
    name: '资产库（M04）',
    tables: {
      assets: '资产（课件 / 文档 / 图片 / 视频 / 外链）',
      asset_links: '资产与课程 / 场次 / 案例的关联',
    },
  },
  {
    name: '交付与排期（M05）',
    tables: {
      deliveries: '场次与排期',
      delivery_tasks: '交付清单项',
      delivery_students: '场次学员名单',
      delivery_staff: '场次协作人员',
    },
  },
  {
    name: '反馈与效果（M06）',
    tables: {
      surveys: '反馈问卷',
      survey_questions: '问卷题目（含分值上限与是否整体满意度）',
      survey_responses: '单份答卷原始记录',
      survey_scores: '问卷维度得分与 1–5 分布',
      feedback_highlights: '评价摘选（可勾选公开）',
    },
  },
  {
    name: '经营财务（M08）',
    tables: {
      contracts: '合同',
      contract_deliveries: '合同覆盖的场次',
      payments: '回款记录',
      costs: '成本流水',
    },
  },
  {
    name: '内容营销与门户（M07 / M10）',
    tables: {
      content_items: '内容营销日历（文章 / 视频 / 选题）',
      portal_sections: '门户可配置段落（hero / stats / about / contact / footer）',
    },
  },
  {
    name: '分享与知识库',
    tables: {
      share_links: '对外分享链接（密码、有效期、水印）',
      share_views: '分享链接访问记录',
      notes: '知识库笔记',
      ai_runs: 'AI 调用留痕',
    },
  },
  {
    name: '埋点与运营（S5.2）',
    tables: {
      events: '埋点事件（门户访问 / 课程浏览 / 留资 / 分享 / 模块开关 / 搜索；不存关键词原文与明文 IP）',
    },
  },
];

const MASKED_COL = /(password|secret|token|^sid$)/i;
const PAGE_SIZE = 50;

function maskCell(col, value) {
  if (MASKED_COL.test(col)) return '（已隐藏）';
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.length > 240) return value.slice(0, 240) + '…';
  return value;
}

function dataAdminPage(ctx, opts) {
  const o = opts || {};
  const dbPath = db.resolveDbPath();
  let dbSize = 0;
  let walSize = 0;
  try {
    dbSize = require('node:fs').statSync(dbPath).size;
  } catch (_e) {
    dbSize = 0;
  }
  try {
    walSize = require('node:fs').statSync(dbPath + '-wal').size;
  } catch (_e) {
    walSize = 0;
  }

  const existing = new Set(
    db
      .all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts' AND name NOT LIKE '%_fts_%'")
      .map((t) => t.name)
  );
  const counts = {};
  let totalRows = 0;
  for (const name of existing) {
    const n = Number(db.get('SELECT COUNT(*) AS n FROM "' + name + '"').n);
    counts[name] = n;
    totalRows += n;
  }
  const listed = new Set();
  const groups = TABLE_GROUPS.map((g) => {
    const tables = [];
    for (const [name, desc] of Object.entries(g.tables)) {
      if (!existing.has(name)) continue;
      listed.add(name);
      tables.push({ name, desc, rows: counts[name], href: '/admin/data?t=' + encodeURIComponent(name) });
    }
    return { name: g.name, tables };
  }).filter((g) => g.tables.length);
  const others = [...existing].filter((n) => !listed.has(n)).sort();
  if (others.length) {
    groups.push({
      name: '其他',
      tables: others.map((name) => ({ name, desc: '未登记说明的数据表', rows: counts[name], href: '/admin/data?t=' + encodeURIComponent(name) })),
    });
  }

  const migrations = db.all('SELECT version, name, applied_at FROM schema_migrations ORDER BY version');

  let selected = null;
  const tableName = o.t ? String(o.t) : '';
  if (tableName && existing.has(tableName)) {
    const page = Math.max(1, parseInt(o.page || '1', 10) || 1);
    const total = counts[tableName];
    const cols = db.all('PRAGMA table_info("' + tableName + '")').map((c) => c.name);
    const rows = db.all('SELECT * FROM "' + tableName + '" LIMIT ? OFFSET ?', PAGE_SIZE, (page - 1) * PAGE_SIZE).map((row) =>
      cols.map((c) => maskCell(c, row[c]))
    );
    selected = {
      name: tableName,
      desc: findTableDesc(tableName),
      columns: cols,
      rows,
      total,
      pager: require('../../core/ui').buildPager('/admin/data', { t: tableName }, page, total, PAGE_SIZE),
    };
  }

  return {
    title: '系统管理 · 数据存储',
    breadcrumb: [{ label: '系统管理', href: '/admin/modules' }, { label: '数据存储' }],
    moduleCode: 'M11',
    headerIcon: 'settings',
    subtitle: '后台数据就存在这一个 SQLite 文件里：点任意一张表可以逐行看真实记录（敏感列已隐藏）',
    adminTabs: ADMIN_TABS('/admin/data'),
    storage: {
      path: dbPath,
      sizeText: (dbSize / 1024).toFixed(1) + ' KB',
      walText: walSize ? (walSize / 1024).toFixed(1) + ' KB' : '无（已合并进主库）',
      tableCount: existing.size,
      totalRows,
      migrations,
    },
    groups,
    selected,
    tableError: tableName && !selected ? '数据表「' + tableName + '」不存在' : '',
  };
}

function findTableDesc(name) {
  for (const g of TABLE_GROUPS) {
    if (g.tables[name]) return g.tables[name];
  }
  return '未登记说明的数据表';
}

/* -------------------- 分享链接（/admin/shares，仅 owner） -------------------- */

const SHARE_TYPE_LABELS = { course: '课程', case: '案例', report: '场次报告', asset: '资产' };
const SHARE_STATE_LABELS = { active: '有效', expired: '已过期', revoked: '已回收' };
const SHARE_STATE_BADGES = { active: 'ok', expired: 'warn', revoked: 'danger' };

function S(v, max) {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  return max ? s.slice(0, max) : s;
}

function parseShareResource(raw) {
  const m = /^(course|case|report|asset|delivery):(\d+)$/.exec(S(raw));
  if (!m) return null;
  return { type: m[1] === 'delivery' ? 'report' : m[1], id: Number(m[2]) };
}

/** 校验分享对象：存在、未删除、非草稿；场次报告还需已有问卷 */
function validateShareTarget(type, id) {
  if (type === 'course') {
    const row = db.get('SELECT id, title, publish_state FROM courses WHERE id = ? AND deleted_at IS NULL', id);
    if (!row) return { ok: false, msg: '分享对象不存在（课程不存在或已删除）' };
    if (row.publish_state === 'draft') return { ok: false, msg: '草稿状态的课程不能分享，请先设为内部或对外' };
    return { ok: true, title: row.title };
  }
  if (type === 'case') {
    const row = db.get('SELECT id, title, publish_state FROM cases WHERE id = ? AND deleted_at IS NULL', id);
    if (!row) return { ok: false, msg: '分享对象不存在（案例不存在或已删除）' };
    if (row.publish_state === 'draft') return { ok: false, msg: '草稿状态的案例不能分享，请先设为内部或对外' };
    return { ok: true, title: row.title };
  }
  if (type === 'report') {
    const row = db.get('SELECT id, title FROM deliveries WHERE id = ? AND deleted_at IS NULL', id);
    if (!row) return { ok: false, msg: '分享对象不存在（场次不存在或已删除）' };
    const survey = db.get('SELECT id FROM surveys WHERE delivery_id = ? LIMIT 1', id);
    if (!survey) return { ok: false, msg: '该场次还没有反馈问卷，无法生成场次报告分享' };
    return { ok: true, title: row.title };
  }
  if (type === 'asset') {
    const row = db.get('SELECT id, name, publish_state FROM assets WHERE id = ? AND deleted_at IS NULL', id);
    if (!row) return { ok: false, msg: '分享对象不存在（资产不存在或已删除）' };
    if (row.publish_state === 'draft') return { ok: false, msg: '草稿状态的资产不能分享，请先设为内部或对外' };
    return { ok: true, title: row.name };
  }
  return { ok: false, msg: '不支持的分享对象类型' };
}

function shareTargetTitle(type, id) {
  if (type === 'course') {
    const r = db.get('SELECT title FROM courses WHERE id = ?', id);
    return r ? r.title : '（课程已删除）';
  }
  if (type === 'case') {
    const r = db.get('SELECT title FROM cases WHERE id = ?', id);
    return r ? r.title : '（案例已删除）';
  }
  if (type === 'report') {
    const r = db.get('SELECT title FROM deliveries WHERE id = ?', id);
    return r ? r.title : '（场次已删除）';
  }
  if (type === 'asset') {
    const r = db.get('SELECT name FROM assets WHERE id = ?', id);
    return r ? r.name : '（资产已删除）';
  }
  return '（未知对象）';
}

function shareResourceGroups() {
  const courses = db.all("SELECT id, title FROM courses WHERE deleted_at IS NULL AND publish_state IN ('internal','public') ORDER BY id");
  const cases = db.all("SELECT id, title FROM cases WHERE deleted_at IS NULL AND publish_state IN ('internal','public') ORDER BY id");
  const reports = db.all(
    'SELECT d.id, d.title FROM deliveries d WHERE d.deleted_at IS NULL AND EXISTS (SELECT 1 FROM surveys s WHERE s.delivery_id = d.id) ORDER BY d.id'
  );
  const assets = db.all("SELECT id, name FROM assets WHERE deleted_at IS NULL AND publish_state IN ('internal','public') ORDER BY id");
  return [
    { type: 'course', label: '课程', items: courses.map((c) => ({ value: 'course:' + c.id, label: '课程 · ' + c.title })) },
    { type: 'case', label: '案例', items: cases.map((c) => ({ value: 'case:' + c.id, label: '案例 · ' + c.title })) },
    { type: 'report', label: '场次报告', items: reports.map((d) => ({ value: 'report:' + d.id, label: '场次报告 · ' + d.title })) },
    { type: 'asset', label: '资产', items: assets.map((a) => ({ value: 'asset:' + a.id, label: '资产 · ' + a.name })) },
  ];
}

function shareStateOf(s, nowIso) {
  if (s.revoked_at) return 'revoked';
  if (s.expires_at && s.expires_at < nowIso) return 'expired';
  return 'active';
}

function sharesAdminPage(ctx, opts) {
  const o = opts || {};
  const nowIso = new Date().toISOString();
  const rows = db.all(
    `SELECT s.*, u.name AS creator_name,
       (SELECT MAX(v.viewed_at) FROM share_views v WHERE v.share_id = s.id) AS last_viewed_at
     FROM share_links s LEFT JOIN users u ON u.id = s.created_by
     ORDER BY s.id DESC`
  );
  const shares = rows.map((s) => {
    const state = shareStateOf(s, nowIso);
    return {
      id: s.id,
      token: s.token,
      url: '/s/' + s.token,
      resourceType: s.resource_type,
      resourceId: s.resource_id,
      typeLabel: SHARE_TYPE_LABELS[s.resource_type] || s.resource_type,
      title: shareTargetTitle(s.resource_type, s.resource_id),
      state,
      stateLabel: SHARE_STATE_LABELS[state],
      badge: SHARE_STATE_BADGES[state],
      viewCount: Number(s.view_count || 0),
      lastViewedAt: s.last_viewed_at || null,
      lastViewedText: s.last_viewed_at ? ui.fmtDateTime(s.last_viewed_at) : '尚未访问',
      hasPassword: !!s.password_hash,
      allowDownload: !!s.allow_download,
      watermark: s.watermark_text || '仅限受邀查阅',
      expiresAt: s.expires_at || null,
      expiresText: s.expires_at ? ui.fmtDateTime(s.expires_at) : '永久有效',
      revokedAt: s.revoked_at || null,
      createdAt: s.created_at,
      createdText: ui.fmtDateTime(s.created_at),
      creatorName: s.creator_name || '—',
    };
  });
  const newToken = o['new'] ? String(o['new']) : '';
  const newShare = newToken ? shares.find((s) => s.token === newToken) || null : null;
  return {
    title: '系统管理 · 分享链接',
    breadcrumb: [{ label: '系统管理', href: '/admin/modules' }, { label: '分享链接' }],
    moduleCode: 'M11',
    headerIcon: 'settings',
    subtitle: '课程 / 案例 / 场次报告 / 资产的只读链接：可设密码、有效期、水印；访问写统计；回收后立即失效',
    adminTabs: ADMIN_TABS('/admin/shares'),
    shares,
    newShare,
    resourceGroups: shareResourceGroups(),
    toast: o.toast ? String(o.toast) : '',
  };
}

function createShareAdmin(ctx, body, ip) {
  if (!ctx.perms.has('system.share.manage')) return { ok: false, code: 403, msg: '当前账号没有生成分享链接的权限' };
  const b = body || {};
  const res = parseShareResource(b.resource);
  if (!res) return { ok: false, code: 400, msg: '请选择要分享的课程 / 案例 / 场次报告 / 资产' };
  const target = validateShareTarget(res.type, res.id);
  if (!target.ok) return { ok: false, code: 400, msg: target.msg };

  const expiresRaw = String(b.expires === undefined || b.expires === null || b.expires === '' ? '7' : b.expires).trim();
  let expiresAt = null;
  if (expiresRaw !== '0') {
    const days = Number(expiresRaw);
    if (![1, 7, 30].includes(days)) return { ok: false, code: 400, msg: '有效期只能选 1 天、7 天、30 天或永久' };
    expiresAt = new Date(Date.now() + days * 86400000).toISOString();
  }
  const password = S(b.password, 64);
  if (password && password.length < 4) return { ok: false, code: 400, msg: '访问密码至少 4 位' };
  const watermarkText = S(b.watermark_text, 60) || '仅限受邀查阅';
  const allowDownload = b.allow_download === '1' || b.allow_download === 'on' || b.allow_download === true;

  let token;
  try {
    token = shareCore.createShare(ctx, {
      resourceType: res.type,
      resourceId: res.id,
      allowDownload,
      password: password || null,
      expiresAt,
      watermarkText,
    });
  } catch (err) {
    console.error('[share] create failed:', err);
    return { ok: false, code: 500, msg: '生成分享链接失败，请稍后重试' };
  }
  const share = db.get('SELECT * FROM share_links WHERE token = ?', token);
  audit(
    ctx,
    'share.create',
    'share_link',
    share.id,
    null,
    {
      resource_type: res.type,
      resource_id: res.id,
      title: target.title,
      has_password: !!password,
      expires_at: expiresAt,
      allow_download: allowDownload,
      watermark_text: watermarkText,
    },
    ip
  );
  return {
    ok: true,
    id: share.id,
    token,
    url: '/s/' + token,
    msg:
      '已生成分享链接（' + (SHARE_TYPE_LABELS[res.type] || res.type) + '「' + target.title + '」' +
      (password ? '，需访问密码' : '，无密码') + '，' + (expiresAt ? '有效期至 ' + ui.fmtDateTime(expiresAt) : '永久有效') + '）',
  };
}

function revokeShareAdmin(ctx, id, ip) {
  if (!ctx.perms.has('system.share.manage')) return { ok: false, code: 403, msg: '当前账号没有回收分享链接的权限' };
  const share = shareCore.findShareById(id);
  if (!share) return { ok: false, code: 404, msg: '分享链接不存在' };
  if (share.revoked_at) return { ok: false, code: 400, msg: '该链接已经回收过' };
  const now = new Date().toISOString();
  shareCore.revokeShare(id, now);
  audit(ctx, 'share.revoke', 'share_link', id, { revoked_at: null, view_count: share.view_count }, { revoked_at: now }, ip);
  return { ok: true, id, msg: '链接已回收，访问将提示「链接已失效」，不可恢复' };
}


/* -------------------- 审计日志（/admin/audit，仅 owner） -------------------- */

const AUDIT_ACTION_LABELS = {
  'client.create': '新建客户', 'client.update': '编辑客户', 'client.delete': '删除客户',
  'contact.create': '新建联系人', 'contact.update': '编辑联系人', 'contact.delete': '删除联系人',
  'lead.create': '新建线索', 'lead.update': '编辑线索', 'lead.stage.change': '线索阶段变更', 'lead.convert': '线索转客户', 'lead.import': '批量导入线索',
  'interaction.create': '新增跟进',
  'course.create': '新建课程', 'course.update': '编辑课程', 'course.publish': '课程发布态变更', 'course.version.create': '新增课纲版本', 'course.version.publish': '课纲发布态变更',
  'asset.upload': '上传资产', 'asset.update': '编辑资产', 'asset.publish': '资产发布态变更', 'asset.delete': '移入回收站', 'asset.restore': '恢复资产', 'asset.purge': '彻底删除资产', 'asset.link.add': '关联资产', 'asset.link.remove': '取消关联',
  'delivery.create': '新建场次', 'delivery.update': '编辑场次', 'delivery.delete': '删除场次', 'delivery.status.change': '场次状态变更', 'delivery.report.publish': '场次报告发布态变更',
  'delivery.task.create': '新增交付清单项', 'delivery.task.update': '编辑交付清单项', 'delivery.task.delete': '删除交付清单项', 'delivery.task.toggle': '勾选交付清单', 'delivery.student.add': '添加学员',
  'feedback.survey.import': '导入反馈问卷', 'feedback.highlight.create': '添加评价摘选', 'feedback.highlight.publish': '评价公开状态变更',
  'portal.section.update': '编辑门户段落', 'portal.section.publish': '门户段落发布态变更', 'portal.case.publish': '案例发布态变更', 'portal.course.sort': '课程排序调整', 'portal.case.sort': '案例排序调整',
  'share.create': '创建分享链接', 'share.revoke': '回收分享链接',
  'module.state.change': '模块开关变更',
  'user.invite': '邀请账号', 'user.activate': '激活账号', 'user.disable': '停用账号', 'user.enable': '启用账号',
  'user.password.reset': '重置密码', 'user.password.change': '修改密码', 'user.role.change': '变更角色',
  'user.assign.add': '添加指派', 'user.assign.remove': '收回指派', 'user.bind.add': '绑定客户', 'user.bind.remove': '解绑客户',
  'setting.backup': '执行备份', 'recycle.cleanup': '清理回收站',
  'inquiry.submit': '门户留资提交',
  'contract.create': '新建合同', 'contract.update': '编辑合同', 'contract.status.change': '合同状态变更', 'contract.delivery.link': '合同关联场次',
  'payment.create': '登记回款', 'payment.paid': '回款标记已收',
  'cost.create': '录入成本', 'cost.delete': '删除成本',
  'note.create': '新建笔记', 'note.update': '编辑笔记', 'note.delete': '删除笔记',
  'ai.outline_draft': 'AI 课纲初稿', 'ai.report_summary': 'AI 复盘摘要', 'ai.qa': 'AI 问答',
};

function auditActionLabel(action) {
  return AUDIT_ACTION_LABELS[action] || action;
}

function prettyJson(raw) {
  if (!raw) return '';
  try {
    const v = JSON.parse(raw);
    if (v === null) return 'null';
    return JSON.stringify(v, null, 2);
  } catch (_e) {
    return String(raw);
  }
}

function auditAdminPage(ctx, opts) {
  const o = opts || {};
  const userId = String(o.user || '').trim();
  const action = String(o.action || '').trim();
  const resourceType = String(o.resource_type || '').trim();
  const from = String(o.from || '').trim();
  const to = String(o.to || '').trim();
  const page = Math.max(1, parseInt(o.page || '1', 10) || 1);
  const SIZE = 50;
  const where = ['1 = 1'];
  const params = [];
  if (/^\d+$/.test(userId)) {
    where.push('a.user_id = ?');
    params.push(Number(userId));
  }
  if (action) {
    where.push('a.action = ?');
    params.push(action);
  }
  if (resourceType) {
    where.push('a.resource_type = ?');
    params.push(resourceType);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
    where.push('a.created_at >= ?');
    params.push(from + 'T00:00:00.000Z');
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    where.push('a.created_at <= ?');
    params.push(to + 'T23:59:59.999Z');
  }
  const wsql = where.join(' AND ');
  const total = db.get(`SELECT COUNT(*) AS n FROM audit_logs a WHERE ${wsql}`, ...params).n;
  const rows = db
    .all(
      `SELECT a.*, u.name AS user_name, u.email AS user_email FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       WHERE ${wsql} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
      ...params,
      SIZE,
      (page - 1) * SIZE
    )
    .map((a) => {
      const before = prettyJson(a.before_json);
      const after = prettyJson(a.after_json);
      const label = auditActionLabel(a.action);
      const sections = [];
      if (before) sections.push({ title: '改前（before）', lines: before.split('\n') });
      if (after) sections.push({ title: '改后（after）', lines: after.split('\n') });
      if (!sections.length) sections.push({ title: '变更内容', lines: ['本次操作未记录改前 / 改后字段'] });
      return {
        id: 'audit-' + a.id,
        cells: [
          ui.fmtDateTime(a.created_at),
          a.user_name || '系统',
          label,
          `${a.resource_type || '—'}${a.resource_id ? ' #' + a.resource_id : ''}`,
          a.ip || '—',
          after || before ? '有' : '—',
        ],
        detail: {
          title: `审计 #${a.id} · ${label}`,
          subtitle: `${ui.fmtDateTime(a.created_at)} · ${a.user_name || '系统'}${a.user_email ? '（' + a.user_email + '）' : ''}`,
          fields: [
            ['动作标识', a.action],
            ['对象类型', a.resource_type || '—'],
            ['对象 ID', a.resource_id || '—'],
            ['来源 IP', a.ip || '—'],
          ],
          sections,
        },
      };
    });
  const users = db
    .all('SELECT id, name, email FROM users WHERE deleted_at IS NULL ORDER BY id')
    .map((u) => ({ value: String(u.id), label: u.name + '（' + u.email + '）' }));
  const actions = db
    .all('SELECT DISTINCT action FROM audit_logs ORDER BY action')
    .map((r) => ({ value: r.action, label: auditActionLabel(r.action) + '（' + r.action + '）' }));
  const types = db
    .all("SELECT DISTINCT resource_type FROM audit_logs WHERE resource_type IS NOT NULL AND resource_type != '' ORDER BY resource_type")
    .map((r) => ({ value: r.resource_type, label: r.resource_type }));
  return {
    title: '系统管理 · 审计日志',
    breadcrumb: [{ label: '系统管理', href: '/admin/modules' }, { label: '审计日志' }],
    moduleCode: 'M11',
    headerIcon: 'settings',
    subtitle: '关键写操作留痕：可按人、动作、对象类型、日期筛选；点任意一行查看改前 / 改后 JSON（每页 50 条）',
    adminTabs: ADMIN_TABS('/admin/audit'),
    rows,
    total,
    columns: ['时间', '操作人', '动作', '对象', '来源 IP', '改前/改后'],
    filters: {
      action: '/admin/audit',
      user: userId,
      actionCode: action,
      resourceType,
      from,
      to,
      users,
      actions,
      types,
    },
    pager: ui.buildPager('/admin/audit', { user: userId, action, resource_type: resourceType, from, to }, page, total, SIZE),
  };
}


/* -------------------- 备份恢复（/admin/backup，仅 owner） -------------------- */

function backupAdminPage(ctx, opts) {
  const o = opts || {};
  const list = backupCore.listBackups().map((b) => ({
    name: b.name,
    createdAtText: ui.fmtDateTime(b.createdAt),
    dbSizeText: ui.fmtBytes(b.dbBytes),
    hasUploads: b.hasUploads,
    restoreCmd: 'npm run restore -- ' + b.name,
  }));
  return {
    title: '系统管理 · 备份恢复',
    breadcrumb: [{ label: '系统管理', href: '/admin/modules' }, { label: '备份恢复' }],
    moduleCode: 'M11',
    headerIcon: 'settings',
    subtitle: '一键备份数据库与 uploads（保留最近 30 份）；恢复脚本按备份覆盖并提示重启；回收站清理只删超过 30 天的已删记录',
    adminTabs: ADMIN_TABS('/admin/backup'),
    backups: list,
    recycleDays: (() => {
      try {
        const row = db.get("SELECT value FROM settings WHERE key = 'recycle_days'");
        return row && Number(row.value) > 0 ? Number(row.value) : 30;
      } catch (_e) {
        return 30;
      }
    })(),
    toast: o.toast || '',
    err: o.err || '',
  };
}

module.exports = {
  backupAdminPage,
  auditAdminPage,
  auditActionLabel,
  adminTabs: ADMIN_TABS,
  modulesAdminPage,
  dataAdminPage,
  findTableDesc,
  ADMIN_TABS,
  STATE_LABELS,
  TABLE_GROUPS,
  SHARE_TYPE_LABELS,
  SHARE_STATE_LABELS,
  sharesAdminPage,
  createShareAdmin,
  revokeShareAdmin,
  validateShareTarget,
  shareResourceGroups,
  parseShareResource,
};
