'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const { audit } = require('../../core/audit');
const ui = require('../../core/ui');
const fp = require('../../core/field-policy');
const { assignForm } = require('../../core/assign');
const financeSvc = require('../finance/service');

const PAGE_SIZE = 20;
const STATUSES = ['planned', 'confirmed', 'prep', 'delivered', 'reviewed', 'cancelled'];
const MODES = ['offline', 'online'];
const LEVEL_CODES = ['frontline', 'middle', 'exec'];

const STATUS_NEXT = {
  planned: ['confirmed', 'cancelled'],
  confirmed: ['prep', 'cancelled'],
  prep: ['delivered', 'cancelled'],
  delivered: ['reviewed', 'cancelled'],
  reviewed: [],
  cancelled: [],
};

const DEFAULT_TASKS = [
  { item: '课前调研', offset: -7 },
  { item: '课纲确认', offset: -5 },
  { item: '物料打印', offset: -2 },
  { item: '签到表', offset: -1 },
  { item: '设备检查', offset: -1 },
  { item: '反馈问卷', offset: 1 },
];

function S(v, max) {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  return max ? s.slice(0, max) : s;
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function parseDateTime(v) {
  const s = S(v);
  if (!s) return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function ymdLocal(dateOrIso) {
  const d = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function addDaysAt(startIso, offsetDays, hour) {
  const d = new Date(startIso);
  d.setDate(d.getDate() + offsetDays);
  d.setHours(hour === undefined ? 18 : hour, 0, 0, 0);
  return d.toISOString();
}

function monthRange(year, month) {
  return {
    startIso: new Date(year, month - 1, 1, 0, 0, 0, 0).toISOString(),
    endIso: new Date(year, month, 1, 0, 0, 0, 0).toISOString(),
  };
}

function numOrNull(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function intOrNull(v) {
  const n = numOrNull(v);
  return n === null ? null : Math.trunc(n);
}

function opt(value, label) {
  return { value: String(value), label };
}

function ownerId() {
  const row = db.get('SELECT id FROM users WHERE is_owner = 1 AND deleted_at IS NULL ORDER BY id LIMIT 1');
  return row ? row.id : null;
}

function clientOptions(ctx, withEmpty) {
  const sc = scopeFilter(ctx, 'client', 'c');
  const list = db.all(`SELECT c.id, c.name FROM clients c WHERE c.deleted_at IS NULL AND ${sc.sql} ORDER BY c.id`, ...sc.params);
  const opts = list.map((c) => opt(c.id, c.name));
  return withEmpty ? [opt('', '全部客户')].concat(opts) : [opt('', '请选择客户')].concat(opts);
}

function courseOptions(ctx) {
  const sc = scopeFilter(ctx, 'course', 'k');
  const list = db.all(`SELECT k.id, k.title, k.code FROM courses k WHERE k.deleted_at IS NULL AND ${sc.sql} ORDER BY k.sort_order, k.id`, ...sc.params);
  return [opt('', '请选择课程')].concat(list.map((k) => opt(k.id, k.title + (k.code ? '（' + k.code + '）' : ''))));
}

function userOptions() {
  const list = db.all("SELECT id, name, email FROM users WHERE status = 'active' AND deleted_at IS NULL ORDER BY id");
  return [opt('', '不指定')].concat(list.map((u) => opt(u.id, u.name + '（' + u.email + '）')));
}

function findDelivery(ctx, id) {
  const sc = scopeFilter(ctx, 'delivery', 'd');
  return db.get(`SELECT d.* FROM deliveries d WHERE d.id = ? AND d.deleted_at IS NULL AND ${sc.sql}`, id, ...sc.params) || null;
}

function currentVersionId(courseId) {
  const v = db.get('SELECT id FROM course_versions WHERE course_id = ? ORDER BY is_current DESC, id DESC LIMIT 1', courseId);
  return v ? v.id : null;
}

function nextCode(startIso) {
  const dateKey = ymdLocal(startIso).replace(/-/g, '');
  const prefix = 'D-' + dateKey + '-';
  const rows = db.all('SELECT code FROM deliveries WHERE code LIKE ?', prefix + '%');
  const used = new Set(rows.map((r) => r.code));
  let n = rows.length + 1;
  let code = prefix + pad(n);
  while (used.has(code)) {
    n += 1;
    code = prefix + pad(n);
  }
  return code;
}

function pickDelivery(d) {
  return {
    code: d.code,
    title: d.title,
    client_id: d.client_id,
    course_id: d.course_id,
    course_version_id: d.course_version_id,
    start_at: d.start_at,
    end_at: d.end_at,
    city: d.city,
    venue: d.venue,
    mode: d.mode,
    audience_level: d.audience_level,
    headcount: d.headcount,
    lead_trainer_id: d.lead_trainer_id,
    assistant_id: d.assistant_id,
    status: d.status,
    fee_amount: d.fee_amount,
    cancel_reason: d.cancel_reason,
    review_summary_md: d.review_summary_md,
    review_improve_md: d.review_improve_md,
    notes: d.notes,
  };
}

function deliveryFields(ctx, d) {
  const x = d || {};
  const fields = [
    { name: 'title', label: '场次名称', type: 'text', value: x.title || '', required: true, placeholder: '如：某客户 · 中层管理 AI 工作坊' },
    { name: 'client_id', label: '客户', type: 'select', value: x.client_id || '', options: clientOptions(ctx, false), required: true },
    { name: 'course_id', label: '课程', type: 'select', value: x.course_id || '', options: courseOptions(ctx), required: true, hint: '选课程后自动带入当前课纲版本；主讲师默认主理人' },
    { name: 'start_at', label: '开始时间', type: 'datetime-local', value: toLocalInput(x.start_at), required: true },
    { name: 'end_at', label: '结束时间', type: 'datetime-local', value: toLocalInput(x.end_at) },
    { name: 'city', label: '城市', type: 'text', value: x.city || '' },
    { name: 'venue', label: '场地 / 地址', type: 'text', value: x.venue || '' },
    { name: 'mode', label: '形式', type: 'select', value: x.mode || 'offline', options: MODES.map((m) => opt(m, ui.statusText(m))) },
    {
      name: 'audience_level',
      label: '学员层级',
      type: 'select',
      value: x.audience_level || '',
      options: [opt('', '未指定')].concat(LEVEL_CODES.map((c) => opt(c, ui.levelLabel(c)))),
    },
    { name: 'headcount', label: '人数', type: 'number', value: x.headcount === null || x.headcount === undefined ? '' : String(x.headcount), min: 0 },
    { name: 'assistant_id', label: '助教 / 协作人', type: 'select', value: x.assistant_id || '', options: userOptions() },
  ];
  if (ctx.isOwner) {
    fields.push({ name: 'fee_amount', label: '费用（元）', type: 'number', value: x.fee_amount === null || x.fee_amount === undefined ? '' : String(x.fee_amount), min: 0, step: '0.01' });
  }
  fields.push({ name: 'notes', label: '备注', type: 'textarea', value: x.notes || '' });
  return fields;
}

function hhmm(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function timelineLines(deliveryId) {
  const rows = db.all(
    `SELECT a.*, u.name AS user_name FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
     WHERE a.resource_type = 'delivery' AND a.resource_id = ? AND a.action IN ('delivery.create','delivery.update','delivery.status.change')
     ORDER BY a.id ASC`,
    String(deliveryId)
  );
  return rows.map((a) => {
    const time = ui.fmtDateTime(a.created_at);
    const user = a.user_name || '系统';
    if (a.action === 'delivery.create') return `${time} · ${user} · 创建场次`;
    if (a.action === 'delivery.update') return `${time} · ${user} · 修改场次信息`;
    const before = ui.parseJson(a.before_json, {});
    const after = ui.parseJson(a.after_json, {});
    return `${time} · ${user} · 状态：${ui.statusText(before.status)} → ${ui.statusText(after.status)}` +
      (after.cancel_reason ? `（原因：${after.cancel_reason}）` : '');
  });
}

function deliveryDetail(ctx, d) {
  const dv = fp.maskFields(ctx, 'delivery', d);
  const tasks = db.all('SELECT * FROM delivery_tasks WHERE delivery_id = ? ORDER BY sort_order, id', d.id);
  const students = db.all('SELECT * FROM delivery_students WHERE delivery_id = ? ORDER BY id', d.id);
  const version = d.course_version_id ? db.get('SELECT version_no FROM course_versions WHERE id = ?', d.course_version_id) : null;
  const trainer = d.lead_trainer_id ? db.get('SELECT name FROM users WHERE id = ?', d.lead_trainer_id) : null;
  const assistant = d.assistant_id ? db.get('SELECT name FROM users WHERE id = ?', d.assistant_id) : null;
  const fields = [
    ['场次编号', d.code || '—'],
    ['客户', d.client_name || '—'],
    ['课程', d.course_title ? d.course_title + (version ? '（' + version.version_no + '）' : '') : '—'],
    ['开始时间', ui.fmtDateTime(d.start_at)],
    ['结束时间', ui.fmtDateTime(d.end_at)],
    ['城市', d.city || '—'],
    ['场地', d.venue || '—'],
    ['形式', ui.statusText(d.mode)],
    ['学员层级', ui.levelLabel(d.audience_level)],
    ['人数', d.headcount ? String(d.headcount) : '—'],
    ['主讲师', trainer ? trainer.name : '—'],
    ['助教', assistant ? assistant.name : '—'],
    ['费用', ctx.isOwner ? ui.fmtMoney(dv.fee_amount) : '—'],
    ['取消原因', dv.cancel_reason || '—'],
    ['复盘摘要', dv.review_summary_md || '—'],
    ['改进项', dv.review_improve_md || '—'],
    ['备注', dv.notes || '—'],
  ];
  const doneN = tasks.filter((t) => t.status === 'done').length;
  const timeline = timelineLines(d.id);
  const detail = {
    title: d.title,
    subtitle: `${d.code || '场次'} · ${ui.statusText(d.status)}`,
    fields,
    sections: [
      {
        title: `交付清单（${doneN} / ${tasks.length}）`,
        lines: tasks.length
          ? tasks.map((t) => `${t.status === 'done' ? '☑ 已完成' : '☐ 待处理'} · ${t.item} · 截止 ${ui.fmtDate(t.due_at)}${t.due_at ? ' ' + hhmm(t.due_at) : ''}`)
          : ['暂无清单项'],
      },
      {
        title: `学员名单（${students.length} 人）`,
        lines: students.length ? students.map((s) => `${s.name} · ${s.company || '—'} · ${s.title || '—'}`) : ['暂无学员名单'],
      },
      { title: '时间线', lines: timeline.length ? timeline : ['暂无记录'] },
    ],
  };

  // 财务页签（仅主理人可见）：合同金额、成本合计、毛利
  if (ctx.isOwner) {
    const fin = financeSvc.deliveryFinance(d.id);
    detail.sections.unshift({
      title: '财务（仅主理人可见）',
      lines: [
        '关联合同：' + (fin.contracts.length ? fin.contracts.map((c) => c.no + ' · ' + ui.fmtMoney(c.amount)).join('；') : '未关联合同'),
        '合同金额合计：' + ui.fmtMoney(fin.contractAmount),
        '成本合计：' + ui.fmtMoney(fin.costTotal),
        '毛利：' + ui.fmtMoney(fin.margin),
      ],
    });
  }

  const canStatus = ctx.perms.has('delivery.session.status');
  const canWrite = ctx.perms.has('delivery.session.write');
  const canTask = ctx.perms.has('delivery.task.write');
  const next = STATUS_NEXT[d.status] || [];
  const base = '/app/delivery/' + d.id;
  const actions = [];
  if (next.includes('confirmed') && canStatus) {
    actions.push({ label: '确认排期', action: base + '/status', hidden: { status: 'confirmed' }, cls: 'btn-primary', confirm: '确认这场排期？确认后状态变为「已确认」。' });
  }
  if (next.includes('prep') && canStatus) {
    actions.push({ label: '开始备课', action: base + '/status', hidden: { status: 'prep' }, cls: 'btn-primary', confirm: '进入备课阶段？' });
  }
  if (next.includes('delivered') && canStatus) {
    actions.push({ label: '标记已交付', action: base + '/status', hidden: { status: 'delivered' }, cls: 'btn-primary', confirm: '确认该场次已经交付？' });
  }

  const forms = [];
  if (next.includes('reviewed') && canWrite) {
    forms.push({
      title: '填写复盘并标记已复盘',
      action: base + '/status',
      submit: '保存复盘并完成',
      hidden: { status: 'reviewed' },
      fields: [
        { name: 'review_summary_md', label: '复盘摘要（必填）', type: 'textarea', value: d.review_summary_md || '', required: true, rows: 4 },
        { name: 'review_improve_md', label: '改进项', type: 'textarea', value: d.review_improve_md || '', rows: 3 },
      ],
    });
  }
  if (next.includes('cancelled') && canStatus) {
    forms.push({
      title: '取消场次',
      action: base + '/status',
      submit: '确认取消',
      confirm: '取消后状态变为「已取消」，确认取消这场排期？',
      hidden: { status: 'cancelled' },
      fields: [{ name: 'cancel_reason', label: '取消原因（必填）', type: 'textarea', value: '', required: true, rows: 2 }],
    });
  }
  if (canWrite) {
    forms.push({ title: '编辑场次信息', action: base, submit: '保存场次', open: !forms.length && !actions.length, fields: deliveryFields(ctx, d) });
  }
  const af = assignForm(ctx, 'delivery', d.id, '/app/delivery');
  if (af) forms.push(af);
  if (canTask) {
    forms.push({
      title: '新增交付清单项',
      action: base + '/tasks',
      submit: '添加清单项',
      fields: [
        { name: 'item', label: '事项名称', type: 'text', value: '', required: true, placeholder: '如：学员分组名单' },
        { name: 'due_at', label: '到期时间', type: 'datetime-local', value: '' },
      ],
    });
    if (tasks.length) {
      forms.push({
        title: '更新 / 勾选交付清单项',
        action: base + '/tasks/update',
        submit: '更新清单项',
        fields: [
          { name: 'task_id', label: '选择清单项', type: 'select', value: '', options: tasks.map((t) => opt(t.id, (t.status === 'done' ? '☑ ' : '☐ ') + t.item)) },
          { name: 'status', label: '状态', type: 'select', value: '', options: [opt('', '保持当前状态'), opt('pending', '待处理'), opt('done', '已完成')] },
          { name: 'due_at', label: '改到期日（留空不修改）', type: 'datetime-local', value: '' },
        ],
      });
      forms.push({
        title: '删除交付清单项',
        action: base + '/tasks/delete',
        submit: '删除选中清单项',
        confirm: '删除后不可恢复，确认删除所选清单项？',
        fields: [{ name: 'task_id', label: '选择要删除的清单项', type: 'select', value: '', options: tasks.map((t) => opt(t.id, t.item)) }],
      });
    }
  }
  if (ctx.perms.has('delivery.session.delete')) {
    forms.push({
      title: '删除场次',
      action: base + '/delete',
      submit: '删除这场次（进入回收站）',
      confirm: '删除后该场次进入回收站，确认删除「' + d.title + '」？',
      fields: [],
    });
  }
  if (actions.length) detail.actions = actions;
  if (forms.length) detail.forms = forms;
  return detail;
}

function deliveryPage(ctx, opts) {
  const o = opts || {};
  const q = S(o.q, 80);
  const status = STATUSES.includes(S(o.status)) ? S(o.status) : '';
  const month = /^\d{4}-\d{2}$/.test(S(o.month)) ? S(o.month) : '';
  const clientId = /^\d+$/.test(S(o.client_id)) ? Number(S(o.client_id)) : null;
  const page = Math.max(1, parseInt(o.page || '1', 10) || 1);
  const sc = scopeFilter(ctx, 'delivery', 'd');
  const where = ['d.deleted_at IS NULL', sc.sql];
  const params = [...sc.params];
  if (q) {
    const lp = ui.likeParam(q);
    where.push("(d.title LIKE ? ESCAPE '\\' OR d.code LIKE ? ESCAPE '\\' OR d.city LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')");
    params.push(lp, lp, lp, lp);
  }
  if (status) {
    where.push('d.status = ?');
    params.push(status);
  }
  if (clientId) {
    where.push('d.client_id = ?');
    params.push(clientId);
  }
  if (month) {
    const mr = monthRange(Number(month.slice(0, 4)), Number(month.slice(5, 7)));
    where.push('d.start_at >= ? AND d.start_at < ?');
    params.push(mr.startIso, mr.endIso);
  }
  const wsql = where.join(' AND ');
  const total = Number(
    db.get(`SELECT COUNT(*) AS n FROM deliveries d LEFT JOIN clients c ON c.id = d.client_id WHERE ${wsql}`, ...params).n
  );
  const offset = (page - 1) * PAGE_SIZE;
  const list = db.all(
    `SELECT d.*, c.name AS client_name, k.title AS course_title, u.name AS trainer_name
     FROM deliveries d LEFT JOIN clients c ON c.id = d.client_id
     LEFT JOIN courses k ON k.id = d.course_id LEFT JOIN users u ON u.id = d.lead_trainer_id
     WHERE ${wsql} ORDER BY d.start_at DESC, d.id DESC LIMIT ? OFFSET ?`,
    ...params,
    PAGE_SIZE,
    offset
  );

  const rows = list.map((d) => {
    const tasks = db.all('SELECT status FROM delivery_tasks WHERE delivery_id = ?', d.id);
    const done = tasks.filter((t) => t.status === 'done').length;
    return {
      id: 'delivery-' + d.id,
      cells: [
        d.title,
        d.client_name || '—',
        d.course_title || '—',
        ui.fmtDateTime(d.start_at),
        d.city || '—',
        ui.badge(d.status),
        d.trainer_name || '—',
        `${done} / ${tasks.length}`,
      ],
      detail: deliveryDetail(ctx, d),
    };
  });

  const monthSet = new Set();
  for (const m of db.all(
    `SELECT d.start_at FROM deliveries d WHERE d.deleted_at IS NULL AND d.start_at IS NOT NULL AND ${sc.sql}`,
    ...sc.params
  )) {
    if (m.start_at) monthSet.add(ymdLocal(m.start_at).slice(0, 7));
  }
  const monthOpts = [opt('', '全部月份')].concat(
    [...monthSet]
      .filter(Boolean)
      .sort()
      .reverse()
      .map((mk) => opt(mk, Number(mk.slice(0, 4)) + '年' + Number(mk.slice(5, 7)) + '月'))
  );

  const canWrite = ctx.perms.has('delivery.session.write');
  const createData = canWrite
    ? { title: '新建场次', forms: [{ title: '场次信息', action: '/app/delivery', submit: '创建场次', open: true, fields: deliveryFields(ctx, null) }] }
    : null;

  const query = { q, status, month, client_id: clientId ? String(clientId) : '' };
  return {
    title: '交付与排期',
    moduleCode: 'M05',
    headerIcon: 'calendar',
    subtitle: '场次排期、状态流转、交付清单与月历；新建场次自动生成 6 条交付清单',
    tabs: [
      { label: '场次列表', href: '/app/delivery', active: true },
      { label: '月历视图', href: '/app/delivery/calendar', active: false },
    ],
    primary: canWrite ? { label: '新建场次', create: createData } : null,
    filters: {
      action: '/app/delivery',
      q,
      selects: [
        { name: 'status', label: '状态', value: status, options: [opt('', '全部状态')].concat(STATUSES.map((s) => opt(s, ui.statusText(s)))) },
        { name: 'month', label: '月份', value: month, options: monthOpts },
        { name: 'client_id', label: '客户', value: clientId ? String(clientId) : '', options: clientOptions(ctx, true) },
      ],
      resetHref: '/app/delivery',
    },
    columns: ['场次', '客户', '课程', '开始时间', '城市', '状态', '主讲师', '清单进度'],
    rows,
    total,
    pager: ui.buildPager('/app/delivery', query, page, total, PAGE_SIZE),
    empty: { title: '还没有场次', hint: '确定排期后新建场次，交付清单会自动生成 6 项。', filtered: !!(q || status || month || clientId) },
  };
}

function calendarPage(ctx, opts) {
  const o = opts || {};
  let year = 0;
  let month = 0;
  const mk = S(o.month);
  if (/^\d{4}-\d{2}$/.test(mk)) {
    year = Number(mk.slice(0, 4));
    month = Number(mk.slice(5, 7));
  }
  if (!year || month < 1 || month > 12) {
    const now = new Date();
    year = now.getFullYear();
    month = now.getMonth() + 1;
  }
  const mr = monthRange(year, month);
  const sc = scopeFilter(ctx, 'delivery', 'd');
  const list = db.all(
    `SELECT d.*, c.name AS client_name, k.title AS course_title, u.name AS trainer_name
     FROM deliveries d LEFT JOIN clients c ON c.id = d.client_id
     LEFT JOIN courses k ON k.id = d.course_id LEFT JOIN users u ON u.id = d.lead_trainer_id
     WHERE d.deleted_at IS NULL AND d.start_at >= ? AND d.start_at < ? AND ${sc.sql}
     ORDER BY d.start_at ASC, d.id ASC`,
    mr.startIso,
    mr.endIso,
    ...sc.params
  );
  const byDate = new Map();
  for (const d of list) {
    const key = ymdLocal(d.start_at);
    if (!byDate.has(key)) byDate.set(key, []);
    byDate.get(key).push({
      id: d.id,
      title: d.title,
      time: hhmm(d.start_at),
      statusText: ui.statusText(d.status),
      kind: ui.kindOf(d.status),
      detail: deliveryDetail(ctx, d),
    });
  }

  const firstWeekday = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const todayKey = ymdLocal(new Date());
  const weeks = [];
  const cur = new Date(year, month - 1, 1 - firstWeekday);
  for (let w = 0; w < 6; w++) {
    const days = [];
    for (let i = 0; i < 7; i++) {
      const key = ymdLocal(cur);
      days.push({
        date: key,
        day: cur.getDate(),
        inMonth: cur.getMonth() === month - 1,
        isToday: key === todayKey,
        deliveries: byDate.get(key) || [],
      });
      cur.setDate(cur.getDate() + 1);
    }
    weeks.push(days);
  }

  const prev = new Date(year, month - 2, 1);
  const next = new Date(year, month, 1);
  const now = new Date();
  const canWrite = ctx.perms.has('delivery.session.write');
  const createData = canWrite
    ? { title: '新建场次', forms: [{ title: '场次信息', action: '/app/delivery', submit: '创建场次', open: true, fields: deliveryFields(ctx, null) }] }
    : null;
  return {
    title: '交付与排期 · 月历',
    moduleCode: 'M05',
    headerIcon: 'calendar',
    subtitle: `按月查看场次排期 · ${year}年${month}月共 ${list.length} 场；点任意场次打开详情抽屉`,
    tabs: [
      { label: '场次列表', href: '/app/delivery', active: false },
      { label: '月历视图', href: '/app/delivery/calendar', active: true },
    ],
    primary: canWrite ? { label: '新建场次', create: createData } : null,
    monthLabel: `${year}年${month}月`,
    prevHref: '/app/delivery/calendar?month=' + prev.getFullYear() + '-' + pad(prev.getMonth() + 1),
    nextHref: '/app/delivery/calendar?month=' + next.getFullYear() + '-' + pad(next.getMonth() + 1),
    todayHref: '/app/delivery/calendar?month=' + now.getFullYear() + '-' + pad(now.getMonth() + 1),
    weekDays: ['一', '二', '三', '四', '五', '六', '日'],
    weeks,
  };
}

/* -------------------- 写操作 -------------------- */

function normalizeDeliveryInput(ctx, body, existing) {
  const b = body || {};
  const title = S(b.title, 160);
  const clientRaw = S(b.client_id);
  const courseRaw = S(b.course_id);
  const startAt = parseDateTime(b.start_at);
  const endAt = parseDateTime(b.end_at);
  if (!title) return { ok: false, msg: '请填写场次名称' };
  if (!clientRaw) return { ok: false, msg: '请选择客户' };
  if (!courseRaw) return { ok: false, msg: '请选择课程' };
  if (!startAt) return { ok: false, msg: '请填写正确的开始时间' };
  if (S(b.end_at) && !endAt) return { ok: false, msg: '结束时间格式不正确' };
  if (endAt && endAt < startAt) return { ok: false, msg: '结束时间不能早于开始时间' };

  const clientId = Number(clientRaw);
  const csc = scopeFilter(ctx, 'client', 'c');
  const client = db.get(`SELECT c.id FROM clients c WHERE c.id = ? AND c.deleted_at IS NULL AND ${csc.sql}`, clientId, ...csc.params);
  if (!client) return { ok: false, msg: '所选客户不存在或无权使用' };

  const courseId = Number(courseRaw);
  const ksc = scopeFilter(ctx, 'course', 'k');
  const course = db.get(`SELECT k.id FROM courses k WHERE k.id = ? AND k.deleted_at IS NULL AND ${ksc.sql}`, courseId, ...ksc.params);
  if (!course) return { ok: false, msg: '所选课程不存在或无权使用' };

  const assistantId = intOrNull(b.assistant_id);
  if (assistantId) {
    const u = db.get("SELECT id FROM users WHERE id = ? AND status = 'active' AND deleted_at IS NULL", assistantId);
    if (!u) return { ok: false, msg: '所选助教账号不存在' };
  }

  const mode = MODES.includes(S(b.mode)) ? S(b.mode) : 'offline';
  const audience = LEVEL_CODES.includes(S(b.audience_level)) ? S(b.audience_level) : null;
  const fee = ctx.isOwner ? numOrNull(b.fee_amount) : existing ? existing.fee_amount : null;

  return {
    ok: true,
    data: {
      title,
      client_id: clientId,
      course_id: courseId,
      course_changed: !existing || Number(existing.course_id) !== courseId,
      start_at: startAt,
      end_at: endAt,
      city: S(b.city, 80) || null,
      venue: S(b.venue, 200) || null,
      mode,
      audience_level: audience,
      headcount: intOrNull(b.headcount),
      assistant_id: assistantId,
      fee_amount: fee,
      notes: S(b.notes, 2000) || null,
    },
  };
}

function createDelivery(ctx, body, ip) {
  const norm = normalizeDeliveryInput(ctx, body, null);
  if (!norm.ok) return norm;
  const d = norm.data;
  const trainerId = ownerId();
  const code = nextCode(d.start_at);
  const now = new Date().toISOString();
  let id;
  let taskCount = 0;
  db.tx(() => {
    const res = db.run(
      `INSERT INTO deliveries(code, title, client_id, course_id, course_version_id, start_at, end_at, city, venue, mode, audience_level, headcount, lead_trainer_id, assistant_id, status, fee_amount, notes, created_by, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      code,
      d.title,
      d.client_id,
      d.course_id,
      currentVersionId(d.course_id),
      d.start_at,
      d.end_at,
      d.city,
      d.venue,
      d.mode,
      d.audience_level,
      d.headcount,
      trainerId,
      d.assistant_id,
      'planned',
      d.fee_amount,
      d.notes,
      ctx.user.id,
      now
    );
    id = Number(res.lastInsertRowid);
    const assignee = d.assistant_id || ctx.user.id;
    DEFAULT_TASKS.forEach((t, idx) => {
      db.run(
        'INSERT INTO delivery_tasks(delivery_id, item, due_at, status, assignee_id, sort_order) VALUES (?,?,?,?,?,?)',
        id,
        t.item,
        addDaysAt(d.start_at, t.offset, 18),
        'pending',
        assignee,
        idx + 1
      );
      taskCount += 1;
    });
    if (!ctx.isOwner) {
      db.run('INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id, created_by) VALUES (?,?,?,?)', ctx.user.id, 'delivery', id, ctx.user.id);
    }
    if (d.assistant_id && d.assistant_id !== ctx.user.id) {
      db.run('INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id, created_by) VALUES (?,?,?,?)', d.assistant_id, 'delivery', id, ctx.user.id);
      db.run('INSERT OR IGNORE INTO delivery_staff(delivery_id, user_id, role_in_delivery) VALUES (?,?,?)', id, d.assistant_id, 'assistant');
    }
  });
  const row = db.get('SELECT * FROM deliveries WHERE id = ?', id);
  audit(ctx, 'delivery.create', 'delivery', id, null, pickDelivery(row), ip);
  return { ok: true, id, msg: '场次「' + d.title + '」已创建（编号 ' + code + '，已生成 ' + taskCount + ' 条交付清单）' };
}

function updateDelivery(ctx, id, body, ip) {
  const before = findDelivery(ctx, id);
  if (!before) return { ok: false, code: 403, msg: '场次不存在或无权修改' };
  if (before.status === 'cancelled') return { ok: false, msg: '已取消的场次不能再修改' };
  const norm = normalizeDeliveryInput(ctx, body, before);
  if (!norm.ok) return norm;
  const d = norm.data;
  const versionId = d.course_changed ? currentVersionId(d.course_id) : before.course_version_id;
  db.run(
    `UPDATE deliveries SET title=?, client_id=?, course_id=?, course_version_id=?, start_at=?, end_at=?, city=?, venue=?, mode=?, audience_level=?, headcount=?, assistant_id=?, fee_amount=?, notes=?, updated_at=? WHERE id=?`,
    d.title,
    d.client_id,
    d.course_id,
    versionId,
    d.start_at,
    d.end_at,
    d.city,
    d.venue,
    d.mode,
    d.audience_level,
    d.headcount,
    d.assistant_id,
    d.fee_amount,
    d.notes,
    new Date().toISOString(),
    id
  );
  if (d.assistant_id && d.assistant_id !== ctx.user.id) {
    db.run('INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id, created_by) VALUES (?,?,?,?)', d.assistant_id, 'delivery', id, ctx.user.id);
  }
  const after = db.get('SELECT * FROM deliveries WHERE id = ?', id);
  audit(ctx, 'delivery.update', 'delivery', id, pickDelivery(before), pickDelivery(after), ip);
  return { ok: true, id, msg: '场次「' + d.title + '」已保存' };
}

function transitionDelivery(ctx, id, body, ip) {
  const d = findDelivery(ctx, id);
  if (!d) return { ok: false, code: 403, msg: '场次不存在或无权操作' };
  const target = S(body && body.status);
  if (!STATUSES.includes(target)) return { ok: false, code: 400, msg: '目标状态不正确' };
  const next = STATUS_NEXT[d.status] || [];
  if (!next.includes(target)) {
    return { ok: false, code: 400, msg: '不允许从「' + ui.statusText(d.status) + '」直接到「' + ui.statusText(target) + '」' };
  }
  if (target === 'reviewed') {
    if (!ctx.perms.has('delivery.session.write')) return { ok: false, code: 403, msg: '当前账号没有填写复盘并标记已复盘的权限' };
  } else if (!ctx.perms.has('delivery.session.status')) {
    return { ok: false, code: 403, msg: '当前账号没有推进场次状态的权限' };
  }
  const now = new Date().toISOString();
  let reason = null;
  let summary = null;
  if (target === 'cancelled') {
    reason = S(body.cancel_reason, 300);
    if (!reason) return { ok: false, code: 400, msg: '取消场次必须填写取消原因' };
    const paid = Number(
      db.get(
        `SELECT COUNT(*) AS n FROM payments p JOIN contract_deliveries cd ON cd.contract_id = p.contract_id WHERE cd.delivery_id = ? AND p.status = 'paid'`,
        id
      ).n
    );
    if (paid > 0) return { ok: false, code: 400, msg: '该场次关联合同已有回款，请先处理财务再取消' };
  }
  if (target === 'reviewed') {
    summary = S(body.review_summary_md, 4000);
    if (!summary) return { ok: false, code: 400, msg: '标记已复盘前必须填写复盘摘要（review_summary_md）' };
  }
  const improve = target === 'reviewed' ? S(body.review_improve_md, 4000) || null : d.review_improve_md;
  db.run(
    'UPDATE deliveries SET status = ?, cancel_reason = ?, review_summary_md = ?, review_improve_md = ?, updated_at = ? WHERE id = ?',
    target,
    target === 'cancelled' ? reason : d.cancel_reason,
    target === 'reviewed' ? summary : d.review_summary_md,
    improve,
    now,
    id
  );
  const afterObj = { status: target };
  if (reason) afterObj.cancel_reason = reason;
  if (summary) afterObj.review_summary_md = summary;
  audit(ctx, 'delivery.status.change', 'delivery', id, { status: d.status }, afterObj, ip);
  return { ok: true, id, msg: '场次状态已从「' + ui.statusText(d.status) + '」变为「' + ui.statusText(target) + '」' };
}

function deleteDelivery(ctx, id, ip) {
  const d = findDelivery(ctx, id);
  if (!d) return { ok: false, code: 403, msg: '场次不存在或无权删除' };
  const now = new Date().toISOString();
  db.run('UPDATE deliveries SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, id);
  audit(ctx, 'delivery.delete', 'delivery', id, { title: d.title, status: d.status }, { deleted: true }, ip);
  return { ok: true, id, msg: '场次「' + d.title + '」已删除（进入回收站）' };
}

function createTask(ctx, deliveryId, body, ip) {
  const d = findDelivery(ctx, deliveryId);
  if (!d) return { ok: false, code: 403, msg: '场次不存在或无权操作' };
  const b = body || {};
  const item = S(b.item, 60);
  if (!item) return { ok: false, msg: '请填写清单项名称' };
  let dueAt = null;
  if (S(b.due_at)) {
    dueAt = parseDateTime(b.due_at);
    if (!dueAt) return { ok: false, msg: '到期时间格式不正确' };
  }
  const maxSort = db.get('SELECT COALESCE(MAX(sort_order), 0) AS n FROM delivery_tasks WHERE delivery_id = ?', deliveryId).n;
  const res = db.run(
    'INSERT INTO delivery_tasks(delivery_id, item, due_at, status, assignee_id, sort_order) VALUES (?,?,?,?,?,?)',
    deliveryId,
    item,
    dueAt,
    'pending',
    ctx.user.id,
    Number(maxSort) + 1
  );
  const taskId = Number(res.lastInsertRowid);
  audit(ctx, 'delivery.task.create', 'delivery_task', taskId, null, { delivery_id: deliveryId, item, due_at: dueAt }, ip);
  return { ok: true, id: taskId, msg: '已添加清单项「' + item + '」' };
}

function updateTask(ctx, deliveryId, body, ip) {
  const d = findDelivery(ctx, deliveryId);
  if (!d) return { ok: false, code: 403, msg: '场次不存在或无权操作' };
  const b = body || {};
  const taskId = intOrNull(b.task_id);
  const task = taskId ? db.get('SELECT * FROM delivery_tasks WHERE id = ? AND delivery_id = ?', taskId, deliveryId) : null;
  if (!task) return { ok: false, msg: '请选择要更新的清单项' };
  const nextStatus = S(b.status) ? S(b.status) : task.status;
  if (!['pending', 'done'].includes(nextStatus)) return { ok: false, msg: '清单项状态不正确' };
  let dueAt = task.due_at;
  if (S(b.due_at)) {
    dueAt = parseDateTime(b.due_at);
    if (!dueAt) return { ok: false, msg: '到期时间格式不正确' };
  }
  const doneAt = nextStatus === 'done' ? (task.status === 'done' ? task.done_at : new Date().toISOString()) : null;
  db.run('UPDATE delivery_tasks SET status = ?, due_at = ?, done_at = ? WHERE id = ?', nextStatus, dueAt, doneAt, taskId);
  audit(
    ctx,
    'delivery.task.update',
    'delivery_task',
    taskId,
    { delivery_id: deliveryId, item: task.item, status: task.status, due_at: task.due_at },
    { status: nextStatus, due_at: dueAt },
    ip
  );
  return { ok: true, id: taskId, msg: '清单项「' + task.item + '」已更新为「' + ui.statusText(nextStatus) + '」' };
}

function deleteTask(ctx, deliveryId, body, ip) {
  const d = findDelivery(ctx, deliveryId);
  if (!d) return { ok: false, code: 403, msg: '场次不存在或无权操作' };
  const taskId = intOrNull(body && body.task_id);
  const task = taskId ? db.get('SELECT * FROM delivery_tasks WHERE id = ? AND delivery_id = ?', taskId, deliveryId) : null;
  if (!task) return { ok: false, msg: '请选择要删除的清单项' };
  db.run('DELETE FROM delivery_tasks WHERE id = ?', taskId);
  audit(ctx, 'delivery.task.delete', 'delivery_task', taskId, { delivery_id: deliveryId, item: task.item, status: task.status }, { deleted: true }, ip);
  return { ok: true, id: taskId, msg: '清单项「' + task.item + '」已删除' };
}

module.exports = {
  PAGE_SIZE,
  STATUSES,
  STATUS_NEXT,
  DEFAULT_TASKS,
  deliveryPage,
  calendarPage,
  createDelivery,
  updateDelivery,
  transitionDelivery,
  deleteDelivery,
  createTask,
  updateTask,
  deleteTask,
  findDelivery,
};
