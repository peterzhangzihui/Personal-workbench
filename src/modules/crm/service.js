'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const fp = require('../../core/field-policy');
const ui = require('../../core/ui');

function clientsPage(ctx) {
  const sc = scopeFilter(ctx, 'client', 'c');
  const clients = db.all(
    `SELECT c.*, u.name AS owner_name FROM clients c LEFT JOIN users u ON u.id = c.owner_id
     WHERE c.deleted_at IS NULL AND ${sc.sql} ORDER BY c.id DESC`,
    ...sc.params
  );
  const rows = clients.map((c) => {
    const tags = ui.parseJson(c.tags_json, []);
    const contacts = db
      .all('SELECT * FROM contacts WHERE client_id = ? AND deleted_at IS NULL ORDER BY is_primary DESC, id', c.id)
      .map((x) => fp.maskContact(ctx, x));
    const inter = db.all(
      "SELECT * FROM interactions WHERE target_type = 'client' AND target_id = ? AND deleted_at IS NULL ORDER BY occurred_at DESC, id DESC LIMIT 5",
      c.id
    );
    const leadCount = db.get('SELECT COUNT(*) AS n FROM leads WHERE client_id = ? AND deleted_at IS NULL', c.id).n;
    return {
      id: 'client-' + c.id,
      cells: [c.name, c.industry || '—', ui.statusText(c.source), c.owner_name || '—', tags.join('、') || '—', ui.fmtDate(c.created_at)],
      detail: {
        title: c.name,
        subtitle: [c.industry, c.region, c.level_tag].filter(Boolean).join(' · ') || '客户档案',
        fields: [
          ['简称', c.short_name || '—'],
          ['行业', c.industry || '—'],
          ['地区', c.region || '—'],
          ['规模', c.size_tag || '—'],
          ['客户等级', c.level_tag || '—'],
          ['来源', ui.statusText(c.source)],
          ['负责人', c.owner_name || '—'],
          ['标签', tags.join('、') || '—'],
          ['关联线索', String(leadCount)],
          ['备注', c.notes || '—'],
        ],
        sections: [
          {
            title: '联系人',
            lines: contacts.length
              ? contacts.map((x) => `${x.name}${x.title ? '（' + x.title + '）' : ''} · ${x.phone || '—'} · ${x.email || '—'}`)
              : ['暂无联系人'],
          },
          {
            title: '最近跟进',
            lines: inter.length
              ? inter.map((x) => `${ui.fmtDate(x.occurred_at || x.created_at)} · ${x.content}`)
              : ['暂无跟进记录'],
          },
        ],
      },
    };
  });
  return {
    title: '客户与商机',
    moduleCode: 'M02',
    headerIcon: 'users',
    subtitle: '客户档案、联系人与跟进记录（按角色裁剪可见范围）',
    tabs: [
      { label: '客户', href: '/app/crm', active: true },
      { label: '线索', href: '/app/crm/leads', active: false },
    ],
    primary: { label: '新建客户' },
    columns: ['客户', '行业', '来源', '负责人', '标签', '创建时间'],
    rows,
    empty: { title: '还没有客户', hint: '把第一个合作客户建进来，后续线索、场次、合同都会挂到客户下面。' },
  };
}

function leadsPage(ctx) {
  const sc = scopeFilter(ctx, 'lead', 'l');
  const leads = db.all(
    `SELECT l.*, c.name AS client_name, u.name AS owner_name FROM leads l
     LEFT JOIN clients c ON c.id = l.client_id LEFT JOIN users u ON u.id = l.owner_id
     WHERE l.deleted_at IS NULL AND ${sc.sql} ORDER BY l.id DESC`,
    ...sc.params
  );
  const rows = leads.map((raw) => {
    const l = fp.maskLead(ctx, raw);
    const inter = db.all(
      "SELECT * FROM interactions WHERE target_type = 'lead' AND target_id = ? AND deleted_at IS NULL ORDER BY occurred_at DESC, id DESC LIMIT 5",
      l.id
    );
    return {
      id: 'lead-' + l.id,
      cells: [
        l.title,
        l.client_name || '—',
        ui.statusText(l.source),
        ui.statusText(l.stage),
        l.expected_amount === null ? '—' : ui.fmtMoney(l.expected_amount),
        ui.fmtDate(l.next_action_at),
        l.owner_name || '—',
      ],
      detail: {
        title: l.title,
        subtitle: `${l.code || '线索'} · ${ui.statusText(l.stage)}`,
        fields: [
          ['编号', l.code || '—'],
          ['客户', l.client_name || '（未关联客户）'],
          ['来源', ui.statusText(l.source)],
          ['阶段', ui.statusText(l.stage)],
          ['联系人', l.contact_name || '—'],
          ['联系电话', l.contact_phone || '—'],
          ['联系邮箱', l.contact_email || '—'],
          ['预计金额', l.expected_amount === null ? '—' : ui.fmtMoney(l.expected_amount)],
          ['渠道分成比例', l.channel_commission_rate === null ? '—' : Math.round(Number(l.channel_commission_rate) * 100) + '%'],
          ['下一步时间', ui.fmtDate(l.next_action_at)],
          ['需求说明', l.need_note || '—'],
        ],
        sections: [
          {
            title: '跟进记录',
            lines: inter.length
              ? inter.map((x) => `${ui.fmtDate(x.occurred_at || x.created_at)} · ${x.content}`)
              : ['暂无跟进记录'],
          },
        ],
      },
    };
  });
  return {
    title: '客户与商机',
    moduleCode: 'M02',
    headerIcon: 'users',
    subtitle: '线索阶段：新建 → 已沟通 → 方案 → 已报价 → 赢单 / 输单',
    tabs: [
      { label: '客户', href: '/app/crm', active: false },
      { label: '线索', href: '/app/crm/leads', active: true },
    ],
    primary: { label: '新建线索' },
    columns: ['线索', '客户', '来源', '阶段', '预计金额', '下一步', '负责人'],
    rows,
    empty: { title: '还没有线索', hint: '门户留资或渠道推荐来的机会，都会先落到这里。' },
  };
}

module.exports = { clientsPage, leadsPage };
