'use strict';
const crypto = require('node:crypto');
const db = require('../../db/connection');
const ui = require('../../core/ui');
const { audit } = require('../../core/audit');
const { notify } = require('../../core/notify');
const events = require('../../core/events');
const coursesSvc = require('../courses/service');

const LEVELS = [
  { code: 'frontline', label: '一线员工' },
  { code: 'middle', label: '中层管理者' },
  { code: 'exec', label: '高层管理者' },
];

const SECTION_HINTS = {
  hero: '第一行是首页大标题，第二行是定位说明（可多行，按行分段展示）。',
  stats: '每行一条「数字|说明」，例如：40+|服务企业客户。',
  about: '关于讲师：对外简介、主打方向、服务过的行业（不代写个人履历）。',
  contact: '联系方式与预约提示（对外公开的邮箱 / 说明文字，不写私人手机号）。',
  footer: '页脚版权与备案文字。',
};

function S(v, max) {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  return max ? s.slice(0, max) : s;
}

function opt(value, label) {
  return { value: String(value), label };
}

/* ==================== 门户公开查询（只读 public） ==================== */

function sectionPublic(key) {
  return db.get("SELECT key, title, content_md FROM portal_sections WHERE key = ? AND publish_state = 'public'", key) || null;
}

function publicCourses() {
  return db.all(
    `SELECT id, slug, title, subtitle, summary, target_levels_json, duration_min, deliverables, tags_json, sort_order
     FROM courses WHERE deleted_at IS NULL AND publish_state = 'public' AND status = 'active' ORDER BY sort_order, id`
  );
}

function publicCases() {
  return db.all(
    `SELECT id, slug, title, client_display_name, industry, target_levels_json, challenge_md, approach_md, result_metrics_json, related_course_ids_json, sort_order
     FROM cases WHERE deleted_at IS NULL AND publish_state = 'public' ORDER BY sort_order, id`
  );
}

function publicHighlights() {
  return require('../feedback/service').listPublicHighlights();
}

function publicAssets() {
  return require('../assets/service').listPublicAssets();
}

function courseCard(k) {
  return {
    id: k.id,
    slug: k.slug,
    title: k.title,
    subtitle: k.subtitle || '',
    summary: k.summary || '',
    levels: ui.parseJson(k.target_levels_json, []).map((c) => ui.LEVEL_LABELS[c] || c),
    tags: ui.parseJson(k.tags_json, []),
    duration: k.duration_min ? k.duration_min + ' 分钟' : '—',
    deliverables: k.deliverables || '',
  };
}

function caseCard(cs) {
  const metrics = ui.parseJson(cs.result_metrics_json, []);
  return {
    id: cs.id,
    slug: cs.slug,
    title: cs.title,
    client: cs.client_display_name || '某企业',
    industry: cs.industry || '—',
    levels: ui.parseJson(cs.target_levels_json, []).map((c) => ui.LEVEL_LABELS[c] || c),
    metrics: metrics.slice(0, 3),
  };
}

function splitStats(sec) {
  if (!sec || !sec.content_md) return [];
  return String(sec.content_md)
    .split('\n')
    .map((line) => line.split('|'))
    .filter((p) => p.length >= 2)
    .map((p) => ({ value: p[0].trim(), label: p[1].trim() }));
}

/* ==================== 留资提交（POST /api/public/inquiry） ==================== */

function hashIp(ip) {
  return crypto
    .createHash('sha256')
    .update(String(ip || '') + '|' + (process.env.SESSION_SECRET || 'workbench'))
    .digest('hex')
    .slice(0, 32);
}

function nextLeadCode() {
  const year = new Date().getFullYear();
  const prefix = 'L-' + year + '-';
  const rows = db.all('SELECT code FROM leads WHERE code LIKE ?', prefix + '%');
  let max = 0;
  for (const r of rows) {
    const n = parseInt(String(r.code).slice(prefix.length), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return prefix + String(max + 1).padStart(4, '0');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RATE_LIMIT_PER_HOUR = 5;

/**
 * 门户留资：校验 → 蜜罐 → 同 IP 每小时 5 次限速 → 事务写 inquiries + leads → 通知 owner。
 * 返回 { ok:true, inquiryId, leadId, silent? } 或 { ok:false, code, msg }。
 */
function submitInquiry(body, meta) {
  const b = body || {};
  const m = meta || {};
  if (S(b.website)) return { ok: true, silent: true, inquiryId: null, leadId: null };

  const ipHash = hashIp(m.ip);
  const cutoff = new Date(Date.now() - 3600 * 1000).toISOString();
  const recent = Number(db.get('SELECT COUNT(*) AS n FROM inquiries WHERE ip_hash = ? AND created_at >= ?', ipHash, cutoff).n);
  if (recent >= RATE_LIMIT_PER_HOUR) {
    return { ok: false, code: 429, msg: '同一网络每小时最多提交 5 次，请稍后再试。' };
  }

  const name = S(b.name, 50);
  const company = S(b.company, 100);
  const title = S(b.title, 60);
  const phone = S(b.phone, 40);
  const email = S(b.email, 120);
  const message = S(b.message || b.need, 1000);
  const courseSlug = S(b.course, 120);
  const course = courseSlug ? publicCourses().find((k) => k.slug === courseSlug) || null : null;
  const need = course ? course.title : '';
  const sourcePage = S(b.source_page || m.sourcePage, 200) || '/book';
  const agreed = b.privacy_agreed === '1' || b.privacy_agreed === 'on' || b.privacy_agreed === true || b.privacy_agreed === 1;

  if (!name) return { ok: false, code: 400, msg: '请填写姓名' };
  if (!company) return { ok: false, code: 400, msg: '请填写公司名称' };
  if (!phone && !email) return { ok: false, code: 400, msg: '手机或邮箱至少填写一项，方便我们联系您' };
  if (email && !EMAIL_RE.test(email)) return { ok: false, code: 400, msg: '邮箱格式不正确' };
  if (!agreed) return { ok: false, code: 400, msg: '请勾选同意隐私保护说明后再提交' };

  let utm = null;
  if (b.utm && typeof b.utm === 'object') {
    const clean = {};
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'ref']) {
      const v = S(b.utm[k], 80);
      if (v) clean[k] = v;
    }
    if (Object.keys(clean).length) utm = JSON.stringify(clean);
  }

  const owner = db.get('SELECT id FROM users WHERE is_owner = 1');
  if (!owner) return { ok: false, code: 500, msg: '系统尚未初始化主理人账号' };

  let inquiryId = 0;
  let leadId = 0;
  db.tx(() => {
    const ir = db.run(
      `INSERT INTO inquiries(name, company, title, phone, email, need, message, source_page, utm_json, privacy_agreed, status, ip_hash)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      name,
      company,
      title || null,
      phone || null,
      email || null,
      need || null,
      message || null,
      sourcePage,
      utm,
      1,
      'new',
      ipHash
    );
    inquiryId = Number(ir.lastInsertRowid);
    const leadTitle = [company, name, need].filter(Boolean).join('·').slice(0, 160);
    const needNote = [
      need ? '意向课程：' + need : '意向课程：未选择',
      message ? '需求描述：' + message : '',
      '来源页面：' + sourcePage,
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 1000);
    const lr = db.run(
      `INSERT INTO leads(code, title, contact_name, contact_phone, contact_email, source, stage, owner_id, need_note, inquiry_id, created_by, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      nextLeadCode(),
      leadTitle,
      name,
      phone || null,
      email || null,
      'portal',
      'new',
      owner.id,
      needNote,
      inquiryId,
      owner.id,
      new Date().toISOString()
    );
    leadId = Number(lr.lastInsertRowid);
    db.run("UPDATE inquiries SET lead_id = ?, status = 'linked' WHERE id = ?", leadId, inquiryId);
  });

  audit(
    { user: null },
    'inquiry.submit',
    'inquiry',
    inquiryId,
    null,
    { company, name, need, source_page: sourcePage, lead_id: leadId },
    m.ip
  );
  let refVal = '';
  if (utm) {
    try {
      refVal = JSON.parse(utm).ref || '';
    } catch (_e) {
      refVal = '';
    }
  }
  events.track({
    name: 'inquiry_submit',
    path: sourcePage,
    ref: refVal,
    meta: { inquiry_id: inquiryId, lead_id: leadId },
  });
  try {
    notify(
      owner.id,
      'inquiry',
      '新留资：' + company + ' · ' + name,
      '/app/crm/leads?open=lead-' + leadId,
      [need ? '意向课程：' + need : '意向课程：未选择', phone ? '手机：' + phone : '邮箱：' + email].join('；')
    );
  } catch (_e) {
    /* 通知失败不回滚留资 */
  }
  return { ok: true, inquiryId, leadId };
}

/* ==================== 配置端：/app/portal ==================== */

function portalTabs(active) {
  return [
    { label: '门户内容', href: '/app/portal', active: active === 'content' },
    { label: '留资记录', href: '/app/portal/inquiries', active: active === 'inquiries' },
    { label: '打开对外门户 ↗', href: '/', active: false, external: true },
  ];
}

function portalConfigPage(ctx, opts) {
  const o = opts || {};
  const q = S(o.q, 80);
  const type = ['section', 'course', 'case'].includes(S(o.type)) ? S(o.type) : '';
  const canWrite = ctx.perms.has('portal.page.write');
  const canPublish = ctx.perms.has('portal.page.publish');
  const canShare = ctx.perms.has('system.share.manage');

  const rows = [];

  // 门户段落
  for (const s of db.all('SELECT * FROM portal_sections ORDER BY sort_order, id')) {
    const titleText = s.title || s.key;
    const detail = {
      title: titleText,
      subtitle: '门户段落 · key = ' + s.key,
      fields: [
        ['key', s.key],
        ['状态', s.publish_state === 'public' ? '已发布（对外可见）' : '草稿（对外不可见）'],
        ['排序', String(s.sort_order)],
        ['更新时间', ui.fmtDateTime(s.updated_at)],
      ],
      sections: [{ title: '当前内容', lines: String(s.content_md || '（空）').split('\n') }],
    };
    const actions = [];
    if (canPublish) {
      if (s.publish_state === 'public') {
        actions.push({ label: '撤回为草稿', action: '/app/portal/sections/' + s.id + '/publish', hidden: { state: 'draft' }, cls: 'btn-ghost', confirm: '撤回后门户将不再展示这一段，确认撤回？' });
      } else {
        actions.push({ label: '发布到门户', action: '/app/portal/sections/' + s.id + '/publish', hidden: { state: 'public' }, cls: 'btn-primary', confirm: '发布后门户前台立即展示这一段，确认发布？' });
      }
    }
    if (actions.length) detail.actions = actions;
    if (canWrite) {
      detail.forms = [
        {
          title: '编辑段落内容',
          action: '/app/portal/sections/' + s.id,
          submit: '保存为草稿',
          open: true,
          fields: [
            { name: 'title', label: '标题', type: 'text', value: s.title || '', required: true },
            { name: 'content_md', label: '内容', type: 'textarea', value: s.content_md || '', rows: 6, required: true, hint: SECTION_HINTS[s.key] || '' },
          ],
        },
      ];
    }
    rows.push({
      _type: 'section',
      _kw: (titleText + ' ' + (s.content_md || '') + ' ' + s.key).toLowerCase(),
      id: 'section-' + s.id,
      cells: [titleText, '门户段落', s.publish_state === 'public' ? { text: '已发布', kind: 'ok' } : ui.badge('draft'), 'key = ' + s.key, ui.fmtDate(s.updated_at)],
      detail,
    });
  }

  // 课程：public 开关 + 首页排序
  for (const k of db.all('SELECT * FROM courses WHERE deleted_at IS NULL ORDER BY sort_order, id')) {
    const detail = {
      title: k.title,
      subtitle: '对外课程 · /courses/' + k.slug,
      fields: [
        ['发布态', ui.statusText(k.publish_state)],
        ['首页排序', String(k.sort_order || 0)],
        ['适用学员', ui.levelsText(k.target_levels_json)],
        ['时长', k.duration_min ? k.duration_min + ' 分钟' : '—'],
        ['更新时间', ui.fmtDateTime(k.updated_at || k.created_at)],
      ],
      sections: [{ title: '课程简介', lines: [k.summary || '（未填写简介，发布到门户前必填）'] }],
    };
    const actions = [];
    if (canPublish) {
      if (k.publish_state === 'public') {
        actions.push({ label: '从门户下线', action: '/app/portal/courses/' + k.id + '/publish', hidden: { state: 'internal' }, cls: 'btn-ghost', confirm: '下线后门户立即不可见（内部态仍可被分享链接访问），确认下线？' });
      } else {
        actions.push({ label: '发布到门户', action: '/app/portal/courses/' + k.id + '/publish', hidden: { state: 'public' }, cls: 'btn-primary', confirm: '发布后课程会出现在门户课程目录，确认发布？' });
      }
    }
    if (actions.length) detail.actions = actions;
    const forms = [];
    if (canWrite) {
      forms.push({
        title: '首页排序（公开课程前 3 门上首页精选）',
        action: '/app/portal/courses/' + k.id + '/sort',
        submit: '保存排序',
        fields: [{ name: 'sort_order', label: '排序值（数字越小越靠前）', type: 'number', value: String(k.sort_order || 0), min: 0 }],
      });
    }
    if (canShare) {
      forms.push({
        title: '生成分享链接',
        action: '/admin/shares',
        submit: '生成只读分享链接',
        hidden: { resource: 'course:' + k.id },
        fields: [
          { name: 'expires', label: '有效期', type: 'select', value: '7', options: [opt('1', '1 天'), opt('7', '7 天'), opt('30', '30 天'), opt('0', '永久')] },
          { name: 'watermark_text', label: '水印文字', type: 'text', value: '仅限受邀查阅' },
          { name: 'allow_download', label: '允许下载附件', type: 'checkbox', value: false, single: true },
        ],
      });
    }
    if (forms.length) detail.forms = forms;
    rows.push({
      _type: 'course',
      _kw: (k.title + ' ' + (k.slug || '')).toLowerCase(),
      id: 'portal-course-' + k.id,
      cells: [k.title, '课程', ui.badge(k.publish_state), '排序 ' + (k.sort_order || 0), ui.fmtDate(k.updated_at || k.created_at)],
      detail,
    });
  }

  // 案例：public 开关 + 排序
  for (const cs of db.all('SELECT * FROM cases WHERE deleted_at IS NULL ORDER BY sort_order, id')) {
    const detail = {
      title: cs.title,
      subtitle: '对外案例 · /cases/' + cs.slug,
      fields: [
        ['发布态', ui.statusText(cs.publish_state)],
        ['首页排序', String(cs.sort_order || 0)],
        ['客户称呼（脱敏）', cs.client_display_name || '—'],
        ['行业', cs.industry || '—'],
        ['适用学员', ui.levelsText(cs.target_levels_json)],
      ],
      sections: [
        { title: '挑战', lines: [cs.challenge_md || '—'] },
        { title: '做法', lines: [cs.approach_md || '—'] },
      ],
    };
    const actions = [];
    if (canPublish) {
      if (cs.publish_state === 'public') {
        actions.push({ label: '从门户下线', action: '/app/portal/cases/' + cs.id + '/publish', hidden: { state: 'internal' }, cls: 'btn-ghost', confirm: '下线后门户立即不可见，确认下线？' });
      } else {
        actions.push({ label: '发布到门户', action: '/app/portal/cases/' + cs.id + '/publish', hidden: { state: 'public' }, cls: 'btn-primary', confirm: '发布后案例会出现在门户案例列表，确认发布？' });
      }
    }
    if (actions.length) detail.actions = actions;
    const forms = [];
    if (canWrite) {
      forms.push({
        title: '排序',
        action: '/app/portal/cases/' + cs.id + '/sort',
        submit: '保存排序',
        fields: [{ name: 'sort_order', label: '排序值（数字越小越靠前）', type: 'number', value: String(cs.sort_order || 0), min: 0 }],
      });
    }
    if (canShare) {
      forms.push({
        title: '生成分享链接',
        action: '/admin/shares',
        submit: '生成只读分享链接',
        hidden: { resource: 'case:' + cs.id },
        fields: [
          { name: 'expires', label: '有效期', type: 'select', value: '7', options: [opt('1', '1 天'), opt('7', '7 天'), opt('30', '30 天'), opt('0', '永久')] },
          { name: 'watermark_text', label: '水印文字', type: 'text', value: '仅限受邀查阅' },
        ],
      });
    }
    if (forms.length) detail.forms = forms;
    rows.push({
      _type: 'case',
      _kw: (cs.title + ' ' + (cs.slug || '')).toLowerCase(),
      id: 'portal-case-' + cs.id,
      cells: [cs.title, '案例', ui.badge(cs.publish_state), '排序 ' + (cs.sort_order || 0), ui.fmtDate(cs.updated_at || cs.created_at)],
      detail,
    });
  }

  const keyword = q.toLowerCase();
  const filtered = rows.filter((r) => {
    if (type && r._type !== type) return false;
    if (keyword && !r._kw.includes(keyword)) return false;
    return true;
  });
  const outRows = filtered.map((r) => ({ id: r.id, cells: r.cells, detail: r.detail }));

  return {
    title: '对外门户（配置）',
    moduleCode: 'M10',
    headerIcon: 'globe',
    subtitle: '门户段落（草稿 → 发布）、课程与案例的公开开关与排序；留资记录在另一页签。官网前台见 /',
    tabs: portalTabs('content'),
    filters: {
      action: '/app/portal',
      q,
      selects: [
        {
          name: 'type',
          label: '内容类型',
          value: type,
          options: [opt('', '全部类型'), opt('section', '门户段落'), opt('course', '课程'), opt('case', '案例')],
        },
      ],
      resetHref: '/app/portal',
    },
    columns: ['内容', '类型', '状态', '标识 / 排序', '更新时间'],
    rows: outRows,
    total: outRows.length,
    pager: null,
    empty: { title: '还没有门户内容', hint: '先写一段首页文案，再把要公开的课程和案例设为对外公开。', filtered: !!(q || type) },
  };
}

function saveSection(ctx, id, body, ip) {
  if (!ctx.perms.has('portal.page.write')) return { ok: false, code: 403, msg: '当前账号没有修改门户内容的权限' };
  const row = db.get('SELECT * FROM portal_sections WHERE id = ?', id);
  if (!row) return { ok: false, code: 404, msg: '门户段落不存在' };
  const b = body || {};
  const title = S(b.title, 150);
  const content = S(b.content_md, 5000);
  if (!title) return { ok: false, code: 400, msg: '请填写段落标题' };
  if (!content) return { ok: false, code: 400, msg: '请填写段落内容' };
  const now = new Date().toISOString();
  db.run(
    "UPDATE portal_sections SET title = ?, content_md = ?, publish_state = 'draft', updated_at = ? WHERE id = ?",
    title,
    content,
    now,
    id
  );
  audit(ctx, 'portal.section.update', 'portal_section', id, { title: row.title, content_md: row.content_md, publish_state: row.publish_state }, { title, content_md: content, publish_state: 'draft' }, ip);
  return { ok: true, id, msg: '片段「' + title + '」已保存为草稿，点「发布到门户」后对外生效' };
}

function setSectionPublish(ctx, id, body, ip) {
  if (!ctx.perms.has('portal.page.publish')) return { ok: false, code: 403, msg: '只有主理人可以发布 / 撤回门户段落' };
  const row = db.get('SELECT * FROM portal_sections WHERE id = ?', id);
  if (!row) return { ok: false, code: 404, msg: '门户段落不存在' };
  const target = S(body && body.state);
  if (!['draft', 'public'].includes(target)) return { ok: false, code: 400, msg: '目标发布态不正确' };
  if (row.publish_state === target) return { ok: false, code: 400, msg: '段落已经是该状态' };
  db.run('UPDATE portal_sections SET publish_state = ?, updated_at = ? WHERE id = ?', target, new Date().toISOString(), id);
  audit(ctx, 'portal.section.publish', 'portal_section', id, { publish_state: row.publish_state }, { publish_state: target }, ip);
  return { ok: true, id, msg: '段落「' + (row.title || row.key) + '」已' + (target === 'public' ? '发布到门户' : '撤回为草稿') };
}

function setCoursePortal(ctx, id, body, ip) {
  if (!ctx.perms.has('portal.page.publish')) return { ok: false, code: 403, msg: '只有主理人可以发布 / 下线课程' };
  const r = coursesSvc.setPublish(ctx, id, { state: S(body && body.state) }, ip);
  if (!r.ok) return Object.assign({ code: r.code || 400 }, r);
  return r;
}

function setCasePortal(ctx, id, body, ip) {
  if (!ctx.perms.has('portal.page.publish')) return { ok: false, code: 403, msg: '只有主理人可以发布 / 下线案例' };
  const row = db.get('SELECT * FROM cases WHERE id = ? AND deleted_at IS NULL', id);
  if (!row) return { ok: false, code: 404, msg: '案例不存在' };
  const target = S(body && body.state);
  if (!['draft', 'internal', 'public'].includes(target)) return { ok: false, code: 400, msg: '目标发布态不正确' };
  if (row.publish_state === target) return { ok: false, code: 400, msg: '案例已经是该状态' };
  db.run('UPDATE cases SET publish_state = ?, updated_at = ? WHERE id = ?', target, new Date().toISOString(), id);
  audit(ctx, 'portal.case.publish', 'case', id, { publish_state: row.publish_state }, { publish_state: target }, ip);
  return { ok: true, id, msg: '案例「' + row.title + '」已' + (target === 'public' ? '发布到门户' : '从门户下线') };
}

function setSort(ctx, kind, id, body, ip) {
  if (!ctx.perms.has('portal.page.write')) return { ok: false, code: 403, msg: '当前账号没有修改排序的权限' };
  const table = kind === 'course' ? 'courses' : 'cases';
  const row = db.get('SELECT id, title, sort_order FROM ' + table + ' WHERE id = ? AND deleted_at IS NULL', id);
  if (!row) return { ok: false, code: 404, msg: (kind === 'course' ? '课程' : '案例') + '不存在' };
  const raw = S(body && body.sort_order);
  if (!/^-?\d+$/.test(raw)) return { ok: false, code: 400, msg: '排序值必须是整数' };
  const n = parseInt(raw, 10);
  db.run('UPDATE ' + table + ' SET sort_order = ?, updated_at = ? WHERE id = ?', n, new Date().toISOString(), id);
  audit(ctx, 'portal.' + kind + '.sort', kind, id, { sort_order: row.sort_order }, { sort_order: n }, ip);
  return { ok: true, id, msg: '「' + row.title + '」排序已改为 ' + n };
}

function portalInquiriesPage(ctx, opts) {
  const o = opts || {};
  const q = S(o.q, 80);
  const status = ['new', 'linked'].includes(S(o.status)) ? S(o.status) : '';
  const where = ['1 = 1'];
  const params = [];
  if (q) {
    const lp = ui.likeParam(q);
    where.push("(i.name LIKE ? ESCAPE '\\' OR i.company LIKE ? ESCAPE '\\' OR i.phone LIKE ? ESCAPE '\\' OR i.email LIKE ? ESCAPE '\\' OR i.need LIKE ? ESCAPE '\\')");
    params.push(lp, lp, lp, lp, lp);
  }
  if (status) {
    where.push('i.status = ?');
    params.push(status);
  }
  const list = db.all(
    `SELECT i.*, l.code AS lead_code, l.stage AS lead_stage FROM inquiries i
     LEFT JOIN leads l ON l.id = i.lead_id
     WHERE ${where.join(' AND ')} ORDER BY i.id DESC LIMIT 100`,
    ...params
  );
  const contact = (i) => [i.phone, i.email].filter(Boolean).join(' / ') || '—';
  const rows = list.map((i) => ({
    id: 'inquiry-' + i.id,
    cells: [
      ui.fmtDateTime(i.created_at),
      i.name,
      i.company,
      contact(i),
      i.need || '未选择',
      i.status === 'linked' ? { text: '已转线索', kind: 'ok' } : ui.badge('new'),
      i.lead_code || '—',
    ],
    detail: {
      title: i.company + ' · ' + i.name,
      subtitle: '门户留资 #' + i.id + ' · ' + ui.fmtDateTime(i.created_at),
      fields: [
        ['姓名', i.name],
        ['公司', i.company],
        ['职务', i.title || '—'],
        ['手机', i.phone || '—'],
        ['邮箱', i.email || '—'],
        ['意向课程', i.need || '未选择'],
        ['需求描述', i.message || '—'],
        ['来源页面', i.source_page || '/book'],
        ['隐私同意', i.privacy_agreed ? '已勾选' : '未勾选'],
        ['状态', i.status === 'linked' ? '已自动转 CRM 线索' : '待处理'],
        ['关联线索', i.lead_id ? (i.lead_code || '#' + i.lead_id) + '（' + ui.statusText(i.lead_stage) + '）' : '—'],
      ],
    },
  }));
  return {
    title: '对外门户 · 留资记录',
    moduleCode: 'M10',
    headerIcon: 'globe',
    subtitle: '访客从 /book 提交的原始留资；每条提交会同时自动建 CRM 线索并通知主理人',
    tabs: portalTabs('inquiries'),
    filters: {
      action: '/app/portal/inquiries',
      q,
      selects: [
        {
          name: 'status',
          label: '状态',
          value: status,
          options: [opt('', '全部状态'), opt('new', '新建'), opt('linked', '已转线索')],
        },
      ],
      resetHref: '/app/portal/inquiries',
    },
    columns: ['提交时间', '姓名', '公司', '联系方式', '意向课程', '状态', '线索编号'],
    rows,
    total: rows.length,
    pager: null,
    empty: { title: '还没有留资', hint: '访客在门户 /book 提交后，会在这里看到原始记录。', filtered: !!(q || status) },
  };
}

module.exports = {
  LEVELS,
  sectionPublic,
  publicCourses,
  publicCases,
  publicHighlights,
  publicAssets,
  courseCard,
  caseCard,
  splitStats,
  submitInquiry,
  portalConfigPage,
  saveSection,
  setSectionPublish,
  setCoursePortal,
  setCasePortal,
  setSort,
  portalInquiriesPage,
  portalTabs,
};
