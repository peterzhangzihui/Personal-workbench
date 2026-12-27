'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const fp = require('../../core/field-policy');
const { assignForm } = require('../../core/assign');
const { audit } = require('../../core/audit');
const ui = require('../../core/ui');

const PAGE_SIZE = 20;
const CLIENT_SOURCES = ['direct', 'agency', 'partner', 'referral', 'portal', 'event', 'social', 'other'];
const LEAD_SOURCES = ['referral', 'portal', 'agency', 'event', 'social', 'direct', 'other'];
const INTERACTION_TYPES = ['call', 'meeting', 'wechat', 'email', 'visit', 'other'];

const STAGE_NEXT = {
  new: ['qualified', 'lost'],
  qualified: ['proposal', 'lost'],
  proposal: ['quoted', 'lost'],
  quoted: ['won', 'lost'],
  won: [],
  lost: ['qualified'],
};

const STAGE_ACTION_LABELS = {
  qualified: '标记已沟通',
  proposal: '进入方案阶段',
  quoted: '提交报价',
  won: '赢单',
  lost: '标记输单',
};

const LEAD_AUDIT_LABELS = {
  'lead.create': '创建线索',
  'lead.update': '编辑线索',
  'lead.stage.change': '阶段变更',
  'lead.convert': '转客户',
};

function S(v, max) {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  return max ? s.slice(0, max) : s;
}

function intOrNull(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function numOrNull(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function dateOrNull(v) {
  const s = S(v);
  if (!s) return null;
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

function dateInput(v) {
  return v ? String(v).slice(0, 10) : '';
}

function boolNum(v) {
  return v === '1' || v === 'on' || v === true || v === 1 ? 1 : 0;
}

function tagsFromInput(v) {
  const list = S(v)
    .split(/[,，、;；]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return JSON.stringify([...new Set(list)].slice(0, 12));
}

function opt(value, label) {
  return { value: String(value), label };
}

function selectOpts(codes) {
  return codes.map((c) => opt(c, ui.statusText(c)));
}

function findClient(ctx, id) {
  const sc = scopeFilter(ctx, 'client', 'c');
  return (
    db.get(`SELECT c.* FROM clients c WHERE c.id = ? AND c.deleted_at IS NULL AND ${sc.sql}`, id, ...sc.params) ||
    null
  );
}

function findLead(ctx, id) {
  const sc = scopeFilter(ctx, 'lead', 'l');
  return db.get(`SELECT l.* FROM leads l WHERE l.id = ? AND l.deleted_at IS NULL AND ${sc.sql}`, id, ...sc.params) || null;
}

function clientOwnerOptions(ctx) {
  if (!ctx.isOwner) return [];
  return db
    .all("SELECT id, name FROM users WHERE deleted_at IS NULL AND status = 'active' ORDER BY id")
    .map((u) => opt(u.id, u.name));
}

function clientOptionList(ctx, includeEmpty) {
  const sc = scopeFilter(ctx, 'client', 'c');
  const rows = db.all(`SELECT c.id, c.name FROM clients c WHERE c.deleted_at IS NULL AND ${sc.sql} ORDER BY c.id DESC`, ...sc.params);
  const list = rows.map((c) => opt(c.id, c.name));
  if (includeEmpty && ctx.isOwner) list.unshift(opt('', '（暂不关联客户）'));
  return list;
}

function clientFormFields(ctx, c) {
  const x = c || {};
  const fields = [
    { name: 'name', label: '客户名称', type: 'text', value: x.name || '', required: true, placeholder: '对客户用脱敏称呼，如「某头部券商」' },
    { name: 'short_name', label: '简称', type: 'text', value: x.short_name || '' },
    { name: 'industry', label: '行业', type: 'text', value: x.industry || '', placeholder: '如 金融 / 先进制造' },
    { name: 'region', label: '地区', type: 'text', value: x.region || '' },
    { name: 'size_tag', label: '规模', type: 'text', value: x.size_tag || '', placeholder: '如 5000 人+' },
    { name: 'level_tag', label: '客户等级', type: 'text', value: x.level_tag || '', placeholder: '如 重点客户' },
    { name: 'source', label: '来源', type: 'select', value: x.source || 'direct', options: selectOpts(CLIENT_SOURCES) },
  ];
  if (ctx.isOwner) {
    fields.push({ name: 'owner_id', label: '负责人', type: 'select', value: x.owner_id ? String(x.owner_id) : '', options: [opt('', '（未指定）')].concat(clientOwnerOptions(ctx)) });
  }
  fields.push({
    name: 'tags',
    label: '标签',
    type: 'text',
    value: ui.parseJson(x.tags_json, []).join('、'),
    placeholder: '多个标签用顿号或逗号分隔',
  });
  fields.push({ name: 'notes', label: '内部备注', type: 'textarea', value: x.notes || '' });
  return fields;
}

function contactForm(ctx, clientId, ct) {
  const x = ct || {};
  const reveal = ctx.isOwner;
  const keepHint = (display) => (x.id ? '当前：' + (display || '—') + '；留空表示不修改' : '');
  const fields = [
    { name: 'name', label: '姓名', type: 'text', value: x.name || '', required: true },
    { name: 'title', label: '职务', type: 'text', value: x.title || '' },
    { name: 'phone', label: '手机', type: 'text', value: reveal ? x.phone || '' : '', hint: reveal ? '' : keepHint(x.phone) },
    { name: 'email', label: '邮箱', type: 'text', value: reveal ? x.email || '' : '', hint: reveal ? '' : keepHint(x.email) },
    { name: 'wechat', label: '微信', type: 'text', value: reveal ? x.wechat || '' : '', hint: reveal ? '' : keepHint(x.wechat) },
    { name: 'is_primary', label: '设为主要联系人', type: 'checkbox', value: x.is_primary === 1, single: true },
  ];
  return {
    title: ct ? '编辑联系人 · ' + ct.name : '新增联系人',
    action: ct ? '/app/crm/contacts/' + ct.id : '/app/crm/contacts',
    submit: ct ? '保存联系人' : '添加联系人',
    open: false,
    hidden: ct ? {} : { client_id: String(clientId) },
    fields,
  };
}

function interactionForm(targetType, targetId, ret) {
  return {
    title: '新增跟进记录',
    action: '/app/crm/interactions',
    submit: '添加跟进',
    open: false,
    hidden: { target_type: targetType, target_id: String(targetId), return: ret },
    fields: [
      { name: 'type', label: '方式', type: 'select', value: 'meeting', options: selectOpts(INTERACTION_TYPES) },
      { name: 'occurred_at', label: '日期', type: 'date', value: new Date().toISOString().slice(0, 10) },
      { name: 'content', label: '跟进内容', type: 'textarea', value: '', required: true, placeholder: '沟通要点、下一步约定…' },
    ],
  };
}

function clientDetail(ctx, c, ownerName, canWrite) {
  const contacts = db
    .all('SELECT * FROM contacts WHERE client_id = ? AND deleted_at IS NULL ORDER BY is_primary DESC, id', c.id)
    .map((x) => fp.maskFields(ctx, 'contact', x));
  const inter = db.all(
    "SELECT * FROM interactions WHERE target_type = 'client' AND target_id = ? AND deleted_at IS NULL ORDER BY occurred_at DESC, id DESC LIMIT 8",
    c.id
  );
  const leadCount = db.get('SELECT COUNT(*) AS n FROM leads WHERE client_id = ? AND deleted_at IS NULL', c.id).n;
  const tags = ui.parseJson(c.tags_json, []);
  const detail = {
    title: c.name,
    subtitle: [c.industry, c.region, c.level_tag].filter(Boolean).join(' · ') || '客户档案',
    fields: [
      ['简称', c.short_name || '—'],
      ['行业', c.industry || '—'],
      ['地区', c.region || '—'],
      ['规模', c.size_tag || '—'],
      ['客户等级', c.level_tag || '—'],
      ['来源', ui.statusText(c.source)],
      ['负责人', ownerName || '—'],
      ['标签', tags.join('、') || '—'],
      ['关联线索', String(leadCount)],
      ['备注', c.notes || '—'],
    ],
    sections: [
      {
        title: '联系人',
        lines: contacts.length
          ? contacts.map((x) => `${x.name}${x.is_primary ? '（主）' : ''}${x.title ? ' · ' + x.title : ''} · ${x.phone || '—'} · ${x.email || '—'}`)
          : ['暂无联系人'],
      },
      {
        title: '最近跟进',
        lines: inter.length
          ? inter.map((x) => `${ui.fmtDate(x.occurred_at || x.created_at)} · ${ui.statusText(x.type)} · ${x.content}`)
          : ['暂无跟进记录'],
      },
    ],
  };
  if (canWrite) {
    detail.forms = [
      { title: '编辑客户', action: '/app/crm/clients/' + c.id, submit: '保存客户', open: true, fields: clientFormFields(ctx, c) },
    ].concat(
      [contactForm(ctx, c.id, null)],
      contacts.map((ct) => contactForm(ctx, c.id, ct)),
      [interactionForm('client', c.id, 'clients')]
    );
    const af = assignForm(ctx, 'client', c.id, '/app/crm');
    if (af) detail.forms.push(af);
  }
  return detail;
}

function leadsPage(ctx, opts) {
  const q = S(opts && opts.q, 80);
  const stage = S(opts && opts.stage);
  const page = Math.max(1, parseInt((opts && opts.page) || '1', 10) || 1);
  const sc = scopeFilter(ctx, 'lead', 'l');
  const where = ['l.deleted_at IS NULL', sc.sql];
  const params = [...sc.params];
  if (q) {
    const lp = ui.likeParam(q);
    where.push("(l.title LIKE ? ESCAPE '\\' OR l.code LIKE ? ESCAPE '\\' OR l.contact_name LIKE ? ESCAPE '\\' OR l.need_note LIKE ? ESCAPE '\\')");
    params.push(lp, lp, lp, lp);
  }
  if (stage && STAGE_NEXT[stage]) {
    where.push('l.stage = ?');
    params.push(stage);
  }
  const wsql = where.join(' AND ');
  const total = db.get(`SELECT COUNT(*) AS n FROM leads l WHERE ${wsql}`, ...params).n;
  const offset = (page - 1) * PAGE_SIZE;
  const leads = db.all(
    `SELECT l.*, c.name AS client_name, u.name AS owner_name,
            i.name AS inq_name, i.company AS inq_company, i.title AS inq_title, i.phone AS inq_phone,
            i.email AS inq_email, i.need AS inq_need, i.message AS inq_message,
            i.source_page AS inq_source_page, i.privacy_agreed AS inq_privacy, i.created_at AS inq_created_at
     FROM leads l
     LEFT JOIN clients c ON c.id = l.client_id
     LEFT JOIN users u ON u.id = l.owner_id
     LEFT JOIN inquiries i ON i.id = l.inquiry_id
     WHERE ${wsql} ORDER BY l.id DESC LIMIT ? OFFSET ?`,
    ...params,
    PAGE_SIZE,
    offset
  );
  const canWrite = ctx.perms.has('crm.lead.write');
  const canConvert = ctx.perms.has('crm.lead.convert');
  const isOwner = ctx.isOwner;
  const rows = leads.map((raw) => {
    const l = fp.maskLead(ctx, raw);
    const inter = db.all(
      "SELECT * FROM interactions WHERE target_type = 'lead' AND target_id = ? AND deleted_at IS NULL ORDER BY occurred_at DESC, id DESC LIMIT 8",
      l.id
    );
    const leadAudits = db.all(
      `SELECT a.action, a.before_json, a.after_json, a.created_at, u.name AS user_name
       FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       WHERE a.resource_type = 'lead' AND a.resource_id = ? ORDER BY a.id DESC LIMIT 12`,
      String(l.id)
    );
    const nextStages = canWrite ? STAGE_NEXT[l.stage] || [] : [];
    const detail = {
      title: l.title,
      subtitle: `${l.code || '线索'} · ${ui.statusText(l.stage)}`,
      fields: [
        ['编号', l.code || '—'],
        ['客户', l.client_name || '（未关联客户）'],
        ['来源', l.source === 'portal' ? '门户留资' : ui.statusText(l.source)],
        ['阶段', ui.statusText(l.stage)],
        ['联系人', l.contact_name || '—'],
        ['联系电话', l.contact_phone || '—'],
        ['联系邮箱', l.contact_email || '—'],
        ['预计金额', l.expected_amount === null ? '—' : ui.fmtMoney(l.expected_amount)],
        ['渠道分成比例', l.channel_commission_rate === null ? '—' : Math.round(Number(l.channel_commission_rate) * 100) + '%'],
        ['下一步时间', ui.fmtDate(l.next_action_at)],
        ['需求说明', l.need_note || '—'],
        ['输单原因', l.lost_reason || '—'],
      ],
      sections: [],
    };
    if (raw.inquiry_id && raw.inq_name) {
      detail.sections.push({
        title: '原始留资（门户表单）',
        lines: [
          '提交时间：' + ui.fmtDateTime(raw.inq_created_at),
          '姓名：' + (raw.inq_name || '—') + ' · 公司：' + (raw.inq_company || '—') + (raw.inq_title ? ' · 职务：' + raw.inq_title : ''),
          '手机：' + (isOwner ? (raw.inq_phone || '—') : fp.maskPhone(raw.inq_phone)) + ' · 邮箱：' + (isOwner ? (raw.inq_email || '—') : fp.maskEmail(raw.inq_email)),
          '意向课程：' + (raw.inq_need || '—'),
          '需求描述：' + (raw.inq_message || '—'),
          '来源页面：' + (raw.inq_source_page || '/book') + ' · 隐私保护说明：' + (Number(raw.inq_privacy) === 1 ? '已勾选同意' : '未勾选'),
        ],
      });
    }
    detail.sections.push({
      title: '跟进记录',
      lines: inter.length
        ? inter.map((x) => `${ui.fmtDate(x.occurred_at || x.created_at)} · ${ui.statusText(x.type)} · ${x.content}`)
        : ['暂无跟进记录'],
    });
    const timeline = [];
    if (raw.inq_created_at) timeline.push({ at: raw.inq_created_at, text: '门户留资提交（来源页面 ' + (raw.inq_source_page || '/book') + '）' });
    timeline.push({ at: l.created_at, text: '线索创建（' + (l.code || '线索') + '，来源：' + (l.source === 'portal' ? '门户留资' : ui.statusText(l.source)) + '）' });
    for (const a of leadAudits) {
      let label = LEAD_AUDIT_LABELS[a.action] || a.action;
      try {
        const before = JSON.parse(a.before_json || '{}');
        const after = JSON.parse(a.after_json || '{}');
        if (a.action === 'lead.stage.change') {
          label = '阶段从「' + (ui.statusText(before.stage) || before.stage || '—') + '」变更为「' + (ui.statusText(after.stage) || after.stage || '—') + '」';
        } else if (a.action === 'lead.convert') {
          label = '转客户（' + (after.mode === 'existing' ? '关联已有客户' : '新建客户') + (after.client_name ? '「' + after.client_name + '」' : '') + '）';
        }
      } catch (_e) {
        /* 忽略脏 JSON */
      }
      timeline.push({ at: a.created_at, text: (a.user_name || '系统') + ' · ' + label });
    }
    for (const x of inter) timeline.push({ at: x.occurred_at || x.created_at, text: '跟进（' + ui.statusText(x.type) + '）：' + x.content });
    timeline.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    detail.sections.push({
      title: '时间线',
      lines: timeline.map((t) => ui.fmtDateTime(t.at) + ' · ' + t.text),
    });
    if (canWrite) {
      const actions = [];
      for (const target of nextStages) {
        if (target === 'lost') continue;
        actions.push({
          label: STAGE_ACTION_LABELS[target] || target,
          action: '/app/crm/leads/' + l.id + '/stage',
          hidden: { stage: target },
          cls: actions.length === 0 ? 'btn-primary' : 'btn-ghost',
          confirm: target === 'won' ? '确认把这条线索标记为「赢单」？' : '',
        });
      }
      detail.actions = actions;
      const forms = [Object.assign({ open: true }, leadEditForm(ctx, l))];
      if (nextStages.includes('lost')) {
        forms.push({
          title: '标记输单',
          action: '/app/crm/leads/' + l.id + '/stage',
          submit: '确认输单',
          open: false,
          confirm: '确认把这条线索标记为输单？',
          hidden: { stage: 'lost' },
          fields: [{ name: 'lost_reason', label: '输单原因', type: 'textarea', required: true, placeholder: '如：预算不足 / 被竞品替代 / 项目延期' }],
        });
      }
      forms.push(interactionForm('lead', l.id, 'leads'));
      detail.forms = forms;
      if (l.stage === 'lost' && isOwner) {
        detail.sections.push({
          title: '终态回退（仅主理人）',
          lines: ['如需继续跟进，可点下方「回退为已沟通」，回退会写入审计日志。'],
        });
        detail.actions = (detail.actions || []).concat([
          { label: '回退为已沟通', action: '/app/crm/leads/' + l.id + '/stage', hidden: { stage: 'qualified' }, cls: 'btn-ghost', confirm: '确认把已输单线索回退为「已沟通」？' },
        ]);
      }
    }
    if (canConvert && l.stage === 'won' && !l.client_id) {
      const defaultClientName = S(raw.inq_company || l.client_name || l.contact_name || l.title, 100);
      detail.actions = (detail.actions || []).concat([
        {
          label: '转客户',
          action: '/app/crm/leads/' + l.id + '/convert',
          hidden: { mode: 'new', client_name: defaultClientName, industry: '' },
          cls: 'btn-primary',
          confirm: '将新建客户「' + defaultClientName + '」并回填到这条线索的关联客户，确认转客户？',
        },
      ]);
      if (!detail.forms) detail.forms = [];
      detail.forms.push({
        title: '转客户（新建客户档案 / 关联已有客户）',
        action: '/app/crm/leads/' + l.id + '/convert',
        submit: '确认转客户',
        open: false,
        fields: [
          { name: 'mode', label: '转客户方式', type: 'select', value: 'new', options: [opt('new', '新建客户档案'), opt('existing', '关联已有客户')] },
          { name: 'client_name', label: '新客户名称（新建时必填）', type: 'text', value: defaultClientName, placeholder: '客户全称或脱敏称呼' },
          { name: 'industry', label: '行业（新建时选填）', type: 'text', value: '' },
          { name: 'client_id', label: '已有客户（关联已有时必选）', type: 'select', value: '', options: clientOptionList(ctx, true) },
        ],
      });
    }
    return {
      id: 'lead-' + l.id,
      cells: [
        l.title,
        l.client_name || '—',
        l.source === 'portal' ? { text: '门户留资', kind: 'info' } : ui.statusText(l.source),
        ui.badge(l.stage),
        l.expected_amount === null ? '—' : ui.fmtMoney(l.expected_amount),
        ui.fmtDate(l.next_action_at),
        l.owner_name || '—',
      ],
      detail,
    };
  });
  const openParam = S(opts && opts.open);
  const openHit = /^lead-\d+$/.test(openParam) ? rows.find((r) => r.id === openParam) || null : null;

  const query = { q, stage };
  return {
    title: '客户与商机',
    moduleCode: 'M02',
    headerIcon: 'users',
    subtitle: '线索阶段：新建 → 已沟通 → 方案 → 已报价 → 赢单 / 输单（只允许合法推进）',
    breadcrumb: [{ label: '客户与商机', href: '/app/crm' }, { label: '线索' }],
    openDetail: openHit ? openHit.detail : null,
    tabs: [
      { label: '客户', href: '/app/crm', active: false },
      { label: '线索', href: '/app/crm/leads', active: true },
    ],
    primary: canWrite
      ? {
          label: '新建线索',
          create: {
            title: '新建线索',
            forms: [leadCreateForm(ctx)],
          },
        }
      : null,
    filters: {
      action: '/app/crm/leads',
      q,
      selects: [
        {
          name: 'stage',
          label: '阶段',
          value: stage,
          options: [opt('', '全部阶段')].concat(Object.keys(STAGE_NEXT).map((c) => opt(c, ui.statusText(c)))),
        },
      ],
      resetHref: '/app/crm/leads',
    },
    columns: ['线索', '客户', '来源', '阶段', '预计金额', '下一步', '负责人'],
    rows,
    total,
    pager: ui.buildPager('/app/crm/leads', query, page, total, PAGE_SIZE),
    empty: { title: '还没有线索', hint: '门户留资或渠道推荐来的机会，都会先落到这里。', filtered: !!(q || stage) },
  };
}

function leadCreateForm(ctx) {
  return {
    action: '/app/crm/leads',
    submit: '创建线索',
    open: true,
    fields: leadFields(ctx, {}),
  };
}

function leadEditForm(ctx, l) {
  return {
    title: '编辑线索',
    action: '/app/crm/leads/' + l.id,
    submit: '保存线索',
    fields: leadFields(ctx, l),
  };
}

function leadFields(ctx, l) {
  const x = l || {};
  const reveal = ctx.isOwner;
  const keepHint = (display) => (x.id ? '当前：' + (display || '—') + '；留空表示不修改' : '');
  const fields = [
    { name: 'title', label: '线索标题', type: 'text', value: x.title || '', required: true, placeholder: '如：某头部券商 · 中层管理 AI 赋能工作坊' },
    {
      name: 'client_id',
      label: ctx.isOwner ? '关联客户' : '关联客户（仅被指派客户）',
      type: 'select',
      value: x.client_id ? String(x.client_id) : '',
      required: !ctx.isOwner,
      options: clientOptionList(ctx, true),
    },
    { name: 'contact_name', label: '联系人', type: 'text', value: x.contact_name || '' },
    { name: 'contact_phone', label: '联系电话', type: 'text', value: reveal ? x.contact_phone || '' : '', hint: reveal ? '' : keepHint(x.contact_phone) },
    { name: 'contact_email', label: '联系邮箱', type: 'text', value: reveal ? x.contact_email || '' : '', hint: reveal ? '' : keepHint(x.contact_email) },
    { name: 'source', label: '来源', type: 'select', value: x.source || 'referral', options: selectOpts(LEAD_SOURCES) },
  ];
  if (reveal) {
    fields.push({ name: 'expected_amount', label: '预计金额（元）', type: 'number', value: x.expected_amount === null || x.expected_amount === undefined ? '' : String(x.expected_amount), min: 0, step: '0.01' });
  }
  fields.push({ name: 'next_action_at', label: '下一步时间', type: 'date', value: dateInput(x.next_action_at) });
  fields.push({ name: 'need_note', label: '需求说明', type: 'textarea', value: x.need_note || '' });
  return fields;
}

function clientsPage(ctx, opts) {
  const q = S(opts && opts.q, 80);
  const industry = S(opts && opts.industry);
  const ownerId = intOrNull(opts && opts.owner);
  const page = Math.max(1, parseInt((opts && opts.page) || '1', 10) || 1);
  const sc = scopeFilter(ctx, 'client', 'c');
  const where = ['c.deleted_at IS NULL', sc.sql];
  const params = [...sc.params];
  if (q) {
    const lp = ui.likeParam(q);
    where.push("(c.name LIKE ? ESCAPE '\\' OR c.short_name LIKE ? ESCAPE '\\' OR c.industry LIKE ? ESCAPE '\\' OR c.region LIKE ? ESCAPE '\\' OR c.notes LIKE ? ESCAPE '\\')");
    params.push(lp, lp, lp, lp, lp);
  }
  if (industry) {
    where.push('c.industry = ?');
    params.push(industry);
  }
  if (ownerId) {
    where.push('c.owner_id = ?');
    params.push(ownerId);
  }
  const wsql = where.join(' AND ');
  const total = db.get(`SELECT COUNT(*) AS n FROM clients c WHERE ${wsql}`, ...params).n;
  const offset = (page - 1) * PAGE_SIZE;
  const clients = db.all(
    `SELECT c.*, u.name AS owner_name FROM clients c LEFT JOIN users u ON u.id = c.owner_id
     WHERE ${wsql} ORDER BY c.id DESC LIMIT ? OFFSET ?`,
    ...params,
    PAGE_SIZE,
    offset
  );
  const faceted = db
    .all(
      `SELECT DISTINCT c.industry FROM clients c WHERE c.deleted_at IS NULL AND c.industry IS NOT NULL AND c.industry != '' AND ${sc.sql} ORDER BY c.industry`,
      ...sc.params
    )
    .map((r) => r.industry);
  let owners = db.all(
    `SELECT DISTINCT u.id, u.name FROM clients c JOIN users u ON u.id = c.owner_id WHERE c.deleted_at IS NULL AND ${sc.sql} ORDER BY u.name`,
    ...sc.params
  );
  if (ctx.isOwner) owners = db.all("SELECT id, name FROM users WHERE deleted_at IS NULL AND status = 'active' ORDER BY id");
  const canWrite = ctx.perms.has('crm.client.write');
  const canContactWrite = ctx.perms.has('crm.contact.write');
  const rows = clients.map((c) => ({
    id: 'client-' + c.id,
    cells: [
      c.name,
      c.industry || '—',
      ui.statusText(c.source),
      c.owner_name || '—',
      ui.parseJson(c.tags_json, []).join('、') || '—',
      ui.fmtDate(c.created_at),
    ],
    detail: clientDetail(ctx, c, c.owner_name, canWrite || canContactWrite),
  }));
  const query = { q, industry, owner: ownerId ? String(ownerId) : '' };
  return {
    title: '客户与商机',
    moduleCode: 'M02',
    headerIcon: 'users',
    subtitle: '客户档案、联系人与跟进记录（按角色裁剪可见范围，联系方式对非主理人打码）',
    breadcrumb: [{ label: '客户与商机', href: '/app/crm' }, { label: '客户' }],
    tabs: [
      { label: '客户', href: '/app/crm', active: true },
      { label: '线索', href: '/app/crm/leads', active: false },
    ],
    primary: canWrite
      ? {
          label: '新建客户',
          create: {
            title: '新建客户',
            forms: [Object.assign({ action: '/app/crm/clients', submit: '创建客户', open: true }, { fields: clientFormFields(ctx, null) })],
          },
        }
      : null,
    filters: {
      action: '/app/crm',
      q,
      selects: [
        { name: 'industry', label: '行业', value: industry, options: [opt('', '全部行业')].concat(faceted.map((f) => opt(f, f))) },
        { name: 'owner', label: '负责人', value: ownerId ? String(ownerId) : '', options: [opt('', '全部负责人')].concat(owners.map((u) => opt(u.id, u.name))) },
      ],
      resetHref: '/app/crm',
    },
    columns: ['客户', '行业', '来源', '负责人', '标签', '创建时间'],
    rows,
    total,
    pager: ui.buildPager('/app/crm', query, page, total, PAGE_SIZE),
    empty: { title: '还没有客户', hint: '把第一个合作客户建进来，后续线索、场次、合同都会挂到客户下面。', filtered: !!(q || industry || ownerId) },
  };
}

/* -------------------- 写操作 -------------------- */

function pickClient(row) {
  return {
    name: row.name,
    short_name: row.short_name,
    industry: row.industry,
    region: row.region,
    size_tag: row.size_tag,
    level_tag: row.level_tag,
    source: row.source,
    owner_id: row.owner_id,
    tags_json: row.tags_json,
    notes: row.notes,
  };
}

function pickContact(row) {
  return { client_id: row.client_id, name: row.name, title: row.title, phone: row.phone, email: row.email, wechat: row.wechat, is_primary: row.is_primary };
}

function pickLead(row) {
  return {
    code: row.code,
    title: row.title,
    client_id: row.client_id,
    contact_name: row.contact_name,
    contact_phone: row.contact_phone,
    contact_email: row.contact_email,
    source: row.source,
    stage: row.stage,
    expected_amount: row.expected_amount,
    next_action_at: row.next_action_at,
    need_note: row.need_note,
    lost_reason: row.lost_reason,
  };
}

function createClient(ctx, body, ip) {
  const name = S(body.name, 100);
  if (!name) return { ok: false, msg: '请填写客户名称' };
  const source = CLIENT_SOURCES.includes(S(body.source)) ? S(body.source) : 'direct';
  const ownerId = ctx.isOwner && intOrNull(body.owner_id) ? intOrNull(body.owner_id) : ctx.user.id;
  const now = new Date().toISOString();
  const res = db.run(
    `INSERT INTO clients(name, short_name, industry, region, size_tag, level_tag, source, owner_id, tags_json, notes, created_by, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    name,
    S(body.short_name, 60) || null,
    S(body.industry, 60) || null,
    S(body.region, 60) || null,
    S(body.size_tag, 60) || null,
    S(body.level_tag, 60) || null,
    source,
    ownerId,
    tagsFromInput(body.tags),
    S(body.notes, 1000) || null,
    ctx.user.id,
    now
  );
  const id = Number(res.lastInsertRowid);
  if (!ctx.isOwner) {
    db.run("INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id, created_by) VALUES (?, 'client', ?, ?)", ctx.user.id, id, ctx.user.id);
  }
  const row = db.get('SELECT * FROM clients WHERE id = ?', id);
  audit(ctx, 'client.create', 'client', id, null, pickClient(row), ip);
  return { ok: true, id, msg: '客户「' + name + '」已创建' };
}

function updateClient(ctx, id, body, ip) {
  const before = findClient(ctx, id);
  if (!before) return { ok: false, code: 403, msg: '客户不存在或无权修改' };
  const name = S(body.name, 100);
  if (!name) return { ok: false, msg: '请填写客户名称' };
  const source = CLIENT_SOURCES.includes(S(body.source)) ? S(body.source) : before.source;
  let ownerId = before.owner_id;
  if (ctx.isOwner) {
    const candidate = intOrNull(body.owner_id);
    ownerId = candidate && db.get('SELECT id FROM users WHERE id = ? AND deleted_at IS NULL', candidate) ? candidate : before.owner_id;
  }
  const next = {
    name,
    short_name: S(body.short_name, 60) || null,
    industry: S(body.industry, 60) || null,
    region: S(body.region, 60) || null,
    size_tag: S(body.size_tag, 60) || null,
    level_tag: S(body.level_tag, 60) || null,
    source,
    owner_id: ownerId,
    tags_json: tagsFromInput(body.tags),
    notes: S(body.notes, 1000) || null,
  };
  db.run(
    `UPDATE clients SET name=?, short_name=?, industry=?, region=?, size_tag=?, level_tag=?, source=?, owner_id=?, tags_json=?, notes=?, updated_at=? WHERE id=?`,
    next.name,
    next.short_name,
    next.industry,
    next.region,
    next.size_tag,
    next.level_tag,
    next.source,
    next.owner_id,
    next.tags_json,
    next.notes,
    new Date().toISOString(),
    id
  );
  audit(ctx, 'client.update', 'client', id, pickClient(before), next, ip);
  return { ok: true, id, msg: '客户「' + name + '」已保存' };
}

function createContact(ctx, body, ip) {
  const clientId = intOrNull(body.client_id);
  const client = clientId ? findClient(ctx, clientId) : null;
  if (!client) return { ok: false, code: 403, msg: '客户不存在或无权操作' };
  const name = S(body.name, 60);
  if (!name) return { ok: false, msg: '请填写联系人姓名' };
  const isPrimary = boolNum(body.is_primary);
  const now = new Date().toISOString();
  let id;
  db.tx(() => {
    if (isPrimary) db.run('UPDATE contacts SET is_primary = 0 WHERE client_id = ?', clientId);
    const res = db.run(
      `INSERT INTO contacts(client_id, name, title, phone, email, wechat, is_primary, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
      clientId,
      name,
      S(body.title, 60) || null,
      S(body.phone, 40) || null,
      S(body.email, 100) || null,
      S(body.wechat, 60) || null,
      isPrimary,
      now
    );
    id = Number(res.lastInsertRowid);
  });
  const row = db.get('SELECT * FROM contacts WHERE id = ?', id);
  audit(ctx, 'contact.create', 'contact', id, null, pickContact(row), ip);
  return { ok: true, id, msg: '联系人「' + name + '」已添加' };
}

function updateContact(ctx, id, body, ip) {
  const before = db.get('SELECT * FROM contacts WHERE id = ? AND deleted_at IS NULL', id);
  if (!before) return { ok: false, code: 403, msg: '联系人不存在或无权修改' };
  if (!findClient(ctx, before.client_id)) return { ok: false, code: 403, msg: '联系人不存在或无权修改' };
  const name = S(body.name, 60);
  if (!name) return { ok: false, msg: '请填写联系人姓名' };
  const next = { ...before, name, title: S(body.title, 60) || null, is_primary: boolNum(body.is_primary) };
  if (ctx.isOwner) {
    next.phone = S(body.phone, 40) || null;
    next.email = S(body.email, 100) || null;
    next.wechat = S(body.wechat, 60) || null;
  } else {
    const pick = (input, old) => {
      const v = S(input, 100);
      if (!v || v.includes('*')) return old;
      return v;
    };
    next.phone = pick(body.phone, before.phone);
    next.email = pick(body.email, before.email);
    next.wechat = pick(body.wechat, before.wechat);
  }
  db.tx(() => {
    if (next.is_primary) db.run('UPDATE contacts SET is_primary = 0 WHERE client_id = ? AND id != ?', before.client_id, id);
    db.run(
      'UPDATE contacts SET name=?, title=?, phone=?, email=?, wechat=?, is_primary=?, updated_at=? WHERE id=?',
      next.name,
      next.title,
      next.phone,
      next.email,
      next.wechat,
      next.is_primary,
      new Date().toISOString(),
      id
    );
  });
  audit(ctx, 'contact.update', 'contact', id, pickContact(before), pickContact(next), ip);
  return { ok: true, id, msg: '联系人「' + name + '」已保存' };
}

function createInteraction(ctx, body, ip) {
  const targetType = S(body.target_type);
  const targetId = intOrNull(body.target_id);
  if (!['client', 'lead'].includes(targetType) || !targetId) return { ok: false, code: 400, msg: '跟进对象不正确' };
  const visible = targetType === 'client' ? findClient(ctx, targetId) : findLead(ctx, targetId);
  if (!visible) return { ok: false, code: 403, msg: '对象不存在或无权操作' };
  const content = S(body.content, 1000);
  if (!content) return { ok: false, msg: '请填写跟进内容' };
  const type = INTERACTION_TYPES.includes(S(body.type)) ? S(body.type) : 'other';
  const occurred = dateOrNull(body.occurred_at) || new Date().toISOString();
  const res = db.run(
    'INSERT INTO interactions(target_type, target_id, type, content, occurred_at, created_by) VALUES (?,?,?,?,?,?)',
    targetType,
    targetId,
    type,
    content,
    occurred,
    ctx.user.id
  );
  const id = Number(res.lastInsertRowid);
  audit(ctx, 'interaction.create', 'interaction', id, null, { target_type: targetType, target_id: targetId, type, content, occurred_at: occurred }, ip);
  return { ok: true, id, msg: '跟进记录已添加' };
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

function collectLeadFields(ctx, body, existing) {
  const x = existing || {};
  const reveal = ctx.isOwner;
  const next = { ...x };
  next.title = S(body.title, 160);
  next.contact_name = S(body.contact_name, 60) || null;
  next.source = LEAD_SOURCES.includes(S(body.source)) ? S(body.source) : x.source || 'referral';
  next.next_action_at = dateOrNull(body.next_action_at);
  next.need_note = S(body.need_note, 1000) || null;

  // 关联客户：必须是当前用户可见的客户
  if (body.client_id !== undefined) {
    const rawCid = S(body.client_id);
    if (!rawCid) {
      if (ctx.isOwner) next.client_id = null;
      else if (!existing) next.client_id = null;
      // 非主理人编辑时留空：保持原关联客户不变
    } else {
      const cid = intOrNull(rawCid);
      const client = cid ? findClient(ctx, cid) : null;
      if (!client) return { ok: false, code: 403, msg: '关联客户不存在或未被指派给你' };
      next.client_id = cid;
    }
  }

  if (reveal) {
    next.contact_phone = S(body.contact_phone, 40) || null;
    next.contact_email = S(body.contact_email, 100) || null;
    if (body.expected_amount !== undefined) next.expected_amount = numOrNull(body.expected_amount);
  } else {
    const pick = (input, old) => {
      const v = S(input, 100);
      if (!v || v.includes('*')) return old === undefined ? null : old;
      return v;
    };
    next.contact_phone = pick(body.contact_phone, x.contact_phone);
    next.contact_email = pick(body.contact_email, x.contact_email);
    if (existing) {
      next.expected_amount = existing.expected_amount;
    } else {
      next.expected_amount = null;
    }
  }
  return { ok: true, next };
}

function createLead(ctx, body, ip) {
  const collected = collectLeadFields(ctx, body, null);
  if (!collected.ok) return collected;
  const next = collected.next;
  if (!next.title) return { ok: false, msg: '请填写线索标题' };
  if (!ctx.isOwner && !next.client_id) return { ok: false, msg: '请选择关联客户（仅可关联被指派客户）' };
  const now = new Date().toISOString();
  const code = nextLeadCode();
  const res = db.run(
    `INSERT INTO leads(code, title, client_id, contact_name, contact_phone, contact_email, source, stage, expected_amount, owner_id, need_note, next_action_at, created_by, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    code,
    next.title,
    next.client_id || null,
    next.contact_name,
    next.contact_phone,
    next.contact_email,
    next.source,
    'new',
    next.expected_amount,
    ctx.user.id,
    next.need_note,
    next.next_action_at,
    ctx.user.id,
    now
  );
  const id = Number(res.lastInsertRowid);
  const row = db.get('SELECT * FROM leads WHERE id = ?', id);
  audit(ctx, 'lead.create', 'lead', id, null, pickLead(row), ip);
  return { ok: true, id, msg: '线索「' + next.title + '」已创建（编号 ' + code + '）' };
}

function updateLead(ctx, id, body, ip) {
  const before = findLead(ctx, id);
  if (!before) return { ok: false, code: 403, msg: '线索不存在或无权修改' };
  const collected = collectLeadFields(ctx, body, before);
  if (!collected.ok) return collected;
  const next = collected.next;
  if (!next.title) return { ok: false, msg: '请填写线索标题' };
  if (!ctx.isOwner && !next.client_id) return { ok: false, msg: '请选择关联客户（仅可关联被指派客户）' };
  db.run(
    `UPDATE leads SET title=?, client_id=?, contact_name=?, contact_phone=?, contact_email=?, source=?, expected_amount=?, need_note=?, next_action_at=?, updated_at=? WHERE id=?`,
    next.title,
    next.client_id || null,
    next.contact_name,
    next.contact_phone,
    next.contact_email,
    next.source,
    next.expected_amount,
    next.need_note,
    next.next_action_at,
    new Date().toISOString(),
    id
  );
  const after = db.get('SELECT * FROM leads WHERE id = ?', id);
  audit(ctx, 'lead.update', 'lead', id, pickLead(before), pickLead(after), ip);
  return { ok: true, id, msg: '线索「' + next.title + '」已保存' };
}

function advanceLead(ctx, id, body, ip) {
  const lead = findLead(ctx, id);
  if (!lead) return { ok: false, code: 403, msg: '线索不存在或无权操作' };
  const target = S(body.stage);
  const allowed = STAGE_NEXT[lead.stage] || [];
  if (!target || !allowed.includes(target)) {
    return {
      ok: false,
      code: 400,
      msg: '不允许从「' + ui.statusText(lead.stage) + '」直接到「' + (ui.statusText(target) || target || '空') + '」',
    };
  }
  if (lead.stage === 'lost' && target === 'qualified' && !ctx.isOwner) {
    return { ok: false, code: 403, msg: '只有主理人可以把输单线索回退' };
  }
  let reason = null;
  if (target === 'lost') {
    reason = S(body.lost_reason, 300);
    if (!reason) return { ok: false, code: 400, msg: '标记输单必须填写输单原因' };
  }
  db.run(
    'UPDATE leads SET stage = ?, lost_reason = ?, updated_at = ? WHERE id = ?',
    target,
    target === 'lost' ? reason : null,
    new Date().toISOString(),
    id
  );
  audit(ctx, 'lead.stage.change', 'lead', id, { stage: lead.stage }, { stage: target, lost_reason: reason }, ip);
  return { ok: true, id, msg: '线索已从「' + ui.statusText(lead.stage) + '」推进到「' + ui.statusText(target) + '」' };
}

/** 赢单后转客户：新建客户档案或关联已有客户，回填 leads.client_id（需 crm.lead.convert） */
function convertLead(ctx, id, body, ip) {
  if (!ctx.perms.has('crm.lead.convert')) {
    return { ok: false, code: 403, msg: '当前账号没有把线索转为客户的权限' };
  }
  const lead = findLead(ctx, id);
  if (!lead) return { ok: false, code: 403, msg: '线索不存在或无权操作' };
  if (lead.stage !== 'won') {
    return { ok: false, code: 400, msg: '只有「赢单」的线索才能转客户，当前阶段：' + ui.statusText(lead.stage) };
  }
  if (lead.client_id) {
    return { ok: false, code: 400, msg: '该线索已经关联客户，无需重复转客户' };
  }
  const b = body || {};
  const mode = S(b.mode) === 'existing' ? 'existing' : 'new';
  const now = new Date().toISOString();

  if (mode === 'existing') {
    const cid = intOrNull(b.client_id);
    const client = cid ? findClient(ctx, cid) : null;
    if (!client) return { ok: false, code: 400, msg: '请选择要关联的已有客户' };
    db.run('UPDATE leads SET client_id = ?, updated_at = ? WHERE id = ?', client.id, now, lead.id);
    audit(ctx, 'lead.convert', 'lead', lead.id, { client_id: null, stage: lead.stage }, { mode: 'existing', client_id: client.id, client_name: client.name }, ip);
    return { ok: true, id: lead.id, clientId: client.id, msg: '已转客户：关联到已有客户「' + client.name + '」，并回填线索的关联客户' };
  }

  const name = S(b.client_name, 100);
  if (!name) return { ok: false, code: 400, msg: '请填写新客户名称' };
  const dup = db.get('SELECT id, name FROM clients WHERE deleted_at IS NULL AND name = ? LIMIT 1', name);
  if (dup) {
    return { ok: false, code: 400, msg: '已有同名客户「' + dup.name + '」，请改用「关联已有客户」' };
  }
  const industry = S(b.industry, 60) || null;
  const ownerId = lead.owner_id || ctx.user.id;
  const source = CLIENT_SOURCES.includes(lead.source) ? lead.source : 'direct';
  let clientId = null;
  db.tx(() => {
    const res = db.run(
      `INSERT INTO clients(name, industry, source, owner_id, tags_json, notes, created_by, updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      name,
      industry,
      source,
      ownerId,
      tagsFromInput(b.tags),
      S(b.notes, 1000) || null,
      ctx.user.id,
      now
    );
    clientId = Number(res.lastInsertRowid);
    db.run('UPDATE leads SET client_id = ?, updated_at = ? WHERE id = ?', clientId, now, lead.id);
    audit(ctx, 'client.create', 'client', clientId, null, { name, industry, source, owner_id: ownerId, from_lead_id: lead.id }, ip);
    audit(ctx, 'lead.convert', 'lead', lead.id, { client_id: null, stage: lead.stage }, { mode: 'new', client_id: clientId, client_name: name }, ip);
  });
  return { ok: true, id: lead.id, clientId, msg: '已转客户：新建客户「' + name + '」，并回填线索的关联客户' };
}

module.exports = {
  PAGE_SIZE,
  STAGE_NEXT,
  clientsPage,
  leadsPage,
  createClient,
  updateClient,
  createContact,
  updateContact,
  createInteraction,
  createLead,
  updateLead,
  advanceLead,
  convertLead,
  findClient,
  findLead,
};
