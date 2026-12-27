'use strict';
const db = require('../../db/connection');
const ui = require('../../core/ui');
const fp = require('../../core/field-policy');
const { audit } = require('../../core/audit');

const PAGE_SIZE = 20;
const CATEGORY_LABELS = { travel: '差旅', material: '物料', assistant: '助教', other: '其他' };
const COST_CATEGORIES = Object.keys(CATEGORY_LABELS);
const CONTRACT_NEXT = { draft: ['signed'], signed: ['settled'], settled: [] };
const PAYMENT_STATUS = ['pending', 'paid'];

function S(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 500);
}
function opt(value, label) {
  return { value, label };
}
function todayStr() {
  return new Date().toISOString().slice(0, 10);
}
function num(v) {
  if (v === null || v === undefined || v === '') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}
function round2(n) {
  return Number(Number(n || 0).toFixed(2));
}
function toIntOrNull(v) {
  const s = String(v == null ? '' : v).trim();
  if (!/^\d+$/.test(s)) return null;
  return Number(s);
}

/* -------------------- 共用计算 -------------------- */

function paymentStatus(p) {
  if (p.status === 'pending' && p.due_date && p.due_date < todayStr()) return 'overdue';
  return p.status;
}

function paymentsOf(contractId) {
  return db.all('SELECT * FROM payments WHERE contract_id = ? ORDER BY id', contractId);
}

function costsOfContract(contractId) {
  return db.all(
    `SELECT co.* FROM costs co WHERE co.deleted_at IS NULL AND (co.contract_id = ?
       OR co.delivery_id IN (SELECT delivery_id FROM contract_deliveries WHERE contract_id = ?)) ORDER BY co.id`,
    contractId,
    contractId
  );
}

function sumAmount(rows) {
  return round2(rows.reduce((a, r) => a + Number(r.amount || 0), 0));
}

/** 场次毛利：合同金额（该场次关联合同合计） − 成本合计（场次直属成本 + 关联合同下的成本） */
function deliveryFinance(deliveryId) {
  const contracts = db.all(
    `SELECT ct.* FROM contracts ct JOIN contract_deliveries cd ON cd.contract_id = ct.id
     WHERE cd.delivery_id = ? AND ct.deleted_at IS NULL ORDER BY ct.id`,
    deliveryId
  );
  const contractAmount = sumAmount(contracts);
  const costs = db.all(
    `SELECT co.* FROM costs co WHERE co.deleted_at IS NULL AND (co.delivery_id = ?
       OR co.contract_id IN (SELECT contract_id FROM contract_deliveries WHERE delivery_id = ?)) ORDER BY co.id`,
    deliveryId,
    deliveryId
  );
  const costTotal = sumAmount(costs);
  return {
    contracts,
    contractAmount,
    costTotal,
    margin: ui.computeMargin(contractAmount, costTotal),
    costCount: costs.length,
  };
}

/* -------------------- 下拉选项 -------------------- */

function clientOptions() {
  return db.all('SELECT id, name FROM clients WHERE deleted_at IS NULL ORDER BY id').map((c) => opt(c.id, c.name));
}
function deliveryOptions() {
  return db
    .all('SELECT id, title, start_at FROM deliveries WHERE deleted_at IS NULL ORDER BY start_at DESC, id DESC')
    .map((d) => opt(d.id, d.title + '（' + ui.fmtDate(d.start_at) + '）'));
}
function contractOptions() {
  return db
    .all('SELECT id, no, title FROM contracts WHERE deleted_at IS NULL ORDER BY id DESC')
    .map((c) => opt(c.id, c.no + ' · ' + c.title));
}

function contractFields(ctx, ct) {
  const settled = ct && ct.status === 'settled';
  return [
    { name: 'title', label: '合同标题', type: 'text', value: ct ? ct.title : '', required: true, placeholder: '如：中层管理 AI 赋能工作坊培训合同' },
    { name: 'client_id', label: '客户', type: 'select', value: ct ? ct.client_id : '', required: true, options: [opt('', '请选择客户')].concat(clientOptions()) },
    { name: 'amount', label: '合同金额（元）', type: 'number', value: ct ? ct.amount : '', required: true, min: 0, step: '0.01', hint: settled ? '合同已结清：修改金额会被拒绝（系统提示不可再改）。' : '' },
    { name: 'tax_rate', label: '税率（%）', type: 'number', value: ct && ct.tax_rate != null ? Math.round(Number(ct.tax_rate) * 10000) / 100 : '', min: 0, step: '0.01', placeholder: '如 6 表示 6%' },
    { name: 'sign_date', label: '签订日期', type: 'date', value: ct && ct.sign_date ? String(ct.sign_date).slice(0, 10) : '' },
    { name: 'note', label: '备注', type: 'textarea', value: ct ? ct.note || '' : '', rows: 2 },
  ];
}

function paymentFields(contractId) {
  return [
    { name: 'amount', label: '回款金额（元）', type: 'number', required: true, min: 0, step: '0.01' },
    { name: 'due_date', label: '约定到期日', type: 'date', value: '' },
    { name: 'status', label: '状态', type: 'select', value: 'pending', options: [opt('pending', '待回款'), opt('paid', '已回款（登记时已收到）')] },
    { name: 'invoice_no', label: '发票号', type: 'text', value: '', placeholder: '可留空' },
    { name: 'note', label: '备注', type: 'text', value: '', placeholder: '如：首付款 50%' },
  ];
}

function costFields(prefill) {
  const p = prefill || {};
  return [
    { name: 'delivery_id', label: '关联场次（可空）', type: 'select', value: p.delivery_id || '', options: [opt('', '不关联场次')].concat(deliveryOptions()) },
    { name: 'contract_id', label: '关联合同（可空）', type: 'select', value: p.contract_id || '', options: [opt('', '不关联合同')].concat(contractOptions()) },
    { name: 'category', label: '成本类别', type: 'select', value: p.category || 'travel', options: COST_CATEGORIES.map((c) => opt(c, CATEGORY_LABELS[c])) },
    { name: 'amount', label: '金额（元）', type: 'number', required: true, min: 0, step: '0.01' },
    { name: 'occurred_at', label: '发生日期', type: 'date', value: p.occurred_at || todayStr() },
    { name: 'note', label: '备注', type: 'text', value: '', placeholder: '如：往返高铁' },
  ];
}

/* -------------------- 页面：合同 -------------------- */

function tabsOf(active) {
  return [
    { label: '合同', href: '/app/finance', active: active === 'contracts' },
    { label: '回款', href: '/app/finance/payments', active: active === 'payments' },
    { label: '成本', href: '/app/finance/costs', active: active === 'costs' },
    { label: '经营报表', href: '/app/finance/reports', active: active === 'reports' },
  ];
}

function financePage(ctx, opts) {
  const o = opts || {};
  const q = S(o.q, 80);
  const status = ['draft', 'signed', 'settled'].includes(String(o.status || '')) ? String(o.status) : '';
  const page = Math.max(1, parseInt(o.page || '1', 10) || 1);
  const where = ['ct.deleted_at IS NULL'];
  const params = [];
  if (q) {
    const lp = ui.likeParam(q);
    where.push("(ct.no LIKE ? ESCAPE '\\' OR ct.title LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')");
    params.push(lp, lp, lp);
  }
  if (status) {
    where.push('ct.status = ?');
    params.push(status);
  }
  const wsql = where.join(' AND ');
  const total = db.get(`SELECT COUNT(*) AS n FROM contracts ct LEFT JOIN clients c ON c.id = ct.client_id WHERE ${wsql}`, ...params).n;
  const contracts = db.all(
    `SELECT ct.*, c.name AS client_name FROM contracts ct LEFT JOIN clients c ON c.id = ct.client_id
     WHERE ${wsql} ORDER BY ct.id DESC LIMIT ? OFFSET ?`,
    ...params,
    PAGE_SIZE,
    (page - 1) * PAGE_SIZE
  );
  const rows = contracts.map((rawCt) => {
    const ct = fp.maskFields(ctx, 'contract', rawCt);
    const payments = paymentsOf(ct.id);
    const costs = costsOfContract(ct.id);
    const paid = round2(payments.filter((p) => p.status === 'paid').reduce((a, p) => a + Number(p.amount || 0), 0));
    const costTotal = sumAmount(costs);
    const margin = ui.computeMargin(ct.amount, costTotal);
    const linked = db.all(
      `SELECT d.id, d.title, d.start_at FROM contract_deliveries cd JOIN deliveries d ON d.id = cd.delivery_id
       WHERE cd.contract_id = ? AND d.deleted_at IS NULL ORDER BY d.start_at`,
      ct.id
    );
    const next = CONTRACT_NEXT[ct.status] || [];
    const base = '/app/finance/contracts/' + ct.id;
    const detail = {
      title: `${ct.no} · ${ct.title}`,
      subtitle: `${ct.client_name || '—'} · ${ui.statusText(ct.status)}`,
      fields: [
        ['合同号', ct.no],
        ['客户', ct.client_name || '—'],
        ['合同金额', ct.amount === null ? '—' : ui.fmtMoney(ct.amount)],
        ['税率', ct.tax_rate !== null && ct.tax_rate !== undefined ? Math.round(Number(ct.tax_rate) * 10000) / 100 + '%' : '—'],
        ['已回款', ui.fmtMoney(paid)],
        ['未回款', ui.fmtMoney(Math.max(0, round2(Number(ct.amount || 0) - paid)))],
        ['成本合计', ui.fmtMoney(costTotal)],
        ['毛利', ui.fmtMoney(margin)],
        ['签订日期', ui.fmtDate(ct.sign_date)],
        ['状态', ui.statusText(ct.status)],
        ['备注', ct.note || '—'],
      ],
      sections: [
        {
          title: `关联场次（${linked.length}）`,
          lines: linked.length ? linked.map((d) => `${d.title} · ${ui.fmtDate(d.start_at)}（场次 #${d.id}）`) : ['尚未关联场次'],
        },
        {
          title: `回款记录（${payments.length}）`,
          lines: payments.length
            ? payments.map((p) => `${p.due_date || '未设到期日'} 到期 · ${ui.fmtMoney(p.amount)} · ${ui.statusText(paymentStatus(p))}${p.paid_at ? ' · 回款日 ' + ui.fmtDate(p.paid_at) : ''}${p.invoice_no ? ' · 发票 ' + p.invoice_no : ''}`)
            : ['暂无回款记录'],
        },
        {
          title: `成本记录（${costs.length}）`,
          lines: costs.length
            ? costs.map((c) => `${ui.fmtDate(c.occurred_at)} · ${CATEGORY_LABELS[c.category] || c.category} · ${ui.fmtMoney(c.amount)}${c.note ? ' · ' + c.note : ''}`)
            : ['暂无成本记录'],
        },
      ],
    };
    const actions = [];
    if (next.includes('signed')) {
      actions.push({ label: '标记已签约', action: base + '/status', hidden: { status: 'signed' }, cls: 'btn-primary', confirm: '确认这份合同已签约？状态将变为「已签」。' });
    }
    if (next.includes('settled')) {
      actions.push({ label: '标记已结清', action: base + '/status', hidden: { status: 'settled' }, cls: 'btn-primary', confirm: '确认这份合同已结清？结清后合同金额不可再修改。' });
    }
    if (actions.length) detail.actions = actions;
    const forms = [];
    if (ctx.perms.has('finance.contract.write')) {
      forms.push({ title: '编辑合同', action: base, submit: '保存合同', fields: contractFields(ctx, ct) });
      if (deliveryOptions().length) {
        forms.push({
          title: '关联交付场次',
          action: base + '/deliveries',
          submit: '关联场次',
          fields: [{ name: 'delivery_id', label: '选择场次', type: 'select', required: true, value: '', options: [opt('', '请选择场次')].concat(deliveryOptions()) }],
        });
      }
    }
    if (ctx.perms.has('finance.payment.write')) {
      forms.push({ title: '登记一笔回款', action: base + '/payments', submit: '登记回款', fields: paymentFields(ct.id) });
    }
    if (ctx.perms.has('finance.cost.write')) {
      forms.push({ title: '登记一笔成本', action: '/app/finance/costs', submit: '录入成本', hidden: { contract_id: String(ct.id) }, fields: costFields({ contract_id: ct.id }) });
    }
    if (forms.length) detail.forms = forms;
    return {
      id: 'contract-' + ct.id,
      cells: [
        ct.no,
        ct.client_name || '—',
        ct.title,
        ct.amount === null ? '—' : ui.fmtMoney(ct.amount),
        ui.fmtMoney(paid),
        ui.fmtMoney(costTotal),
        ui.fmtMoney(margin),
        ui.badge(ct.status),
        ui.fmtDate(ct.sign_date),
      ],
      detail,
    };
  });
  const canWrite = ctx.perms.has('finance.contract.write');
  return {
    title: '经营财务',
    moduleCode: 'M08',
    headerIcon: 'wallet',
    subtitle: '合同、回款、成本与毛利（仅主理人可见；毛利 = 合同金额 − 成本合计，金额以元为单位）',
    tabs: tabsOf('contracts'),
    primary: canWrite
      ? {
          label: '新建合同',
          create: {
            title: '新建合同',
            forms: [{ action: '/app/finance/contracts', submit: '创建合同', open: true, fields: contractFields(ctx, null) }],
          },
        }
      : null,
    filters: {
      action: '/app/finance',
      q,
      selects: [
        {
          name: 'status',
          label: '合同状态',
          value: status,
          options: [opt('', '全部状态'), opt('draft', '草稿'), opt('signed', '已签'), opt('settled', '已结清')],
        },
      ],
      resetHref: '/app/finance',
    },
    columns: ['合同号', '客户', '标题', '合同金额', '已回款', '成本合计', '毛利', '状态', '签订日'],
    rows,
    total,
    pager: ui.buildPager('/app/finance', { q, status }, page, total, PAGE_SIZE),
    empty: { title: '还没有合同', hint: '签约后把合同记下来，回款与成本会自动汇总成毛利。', filtered: !!(q || status) },
  };
}

/* -------------------- 页面：回款 -------------------- */

function paymentsPage(ctx, opts) {
  const o = opts || {};
  const q = S(o.q, 80);
  const status = ['pending', 'paid', 'overdue'].includes(String(o.status || '')) ? String(o.status) : '';
  const all = db
    .all(
      `SELECT p.*, ct.no AS contract_no, ct.title AS contract_title, ct.client_id, c.name AS client_name
       FROM payments p JOIN contracts ct ON ct.id = p.contract_id LEFT JOIN clients c ON c.id = ct.client_id
       WHERE ct.deleted_at IS NULL ORDER BY p.id DESC`
    )
    .map((p) => {
      const pv = fp.maskFields(ctx, 'payment', p);
      pv.effStatus = paymentStatus(p);
      return pv;
    });
  const filtered = all.filter((p) => {
    if (status && p.effStatus !== status) return false;
    if (q) {
      const hay = [p.contract_no, p.contract_title, p.client_name, p.invoice_no, p.note].join(' ').toLowerCase();
      if (!hay.includes(q.toLowerCase())) return false;
    }
    return true;
  });
  const rows = filtered.map((p) => {
    const st = p.effStatus;
    const badge = st === 'overdue' ? { text: '逾期', kind: 'warn' } : ui.badge(st);
    const detail = {
      title: `${p.contract_no} · 回款 ${ui.fmtMoney(p.amount)}`,
      subtitle: `${p.client_name || '—'} · ${badge.text}`,
      fields: [
        ['所属合同', p.contract_no + ' · ' + p.contract_title],
        ['客户', p.client_name || '—'],
        ['回款金额', ui.fmtMoney(p.amount)],
        ['约定到期日', ui.fmtDate(p.due_date)],
        ['状态', badge.text],
        ['实际回款日', p.paid_at ? ui.fmtDate(p.paid_at) : '—'],
        ['发票号', p.invoice_no || '—'],
        ['备注', p.note || '—'],
      ],
    };
    if (st !== 'paid') {
      detail.actions = [
        { label: '标记已回款', action: '/app/finance/payments/' + p.id + '/paid', cls: 'btn-primary', confirm: '确认已收到这笔回款？' },
      ];
    }
    return {
      id: 'payment-' + p.id,
      cells: [
        ui.fmtDate(p.due_date),
        p.contract_no + ' · ' + (p.client_name || '—'),
        ui.fmtMoney(p.amount),
        badge,
        p.paid_at ? ui.fmtDate(p.paid_at) : '—',
        p.invoice_no || '—',
      ],
      detail,
    };
  });
  const overdueN = all.filter((p) => p.effStatus === 'overdue').length;
  return {
    title: '经营财务 · 回款',
    moduleCode: 'M08',
    headerIcon: 'wallet',
    subtitle: '回款记录：过了约定到期日仍未回款的自动显示「逾期」（共 ' + all.length + ' 笔，逾期 ' + overdueN + ' 笔）',
    tabs: tabsOf('payments'),
    filters: {
      action: '/app/finance/payments',
      q,
      selects: [
        {
          name: 'status',
          label: '回款状态',
          value: status,
          options: [opt('', '全部状态'), opt('pending', '待回款'), opt('overdue', '逾期'), opt('paid', '已回款')],
        },
      ],
      resetHref: '/app/finance/payments',
    },
    columns: ['约定到期日', '合同 · 客户', '金额', '状态', '实际回款日', '发票号'],
    rows,
    total: rows.length,
    empty: { title: '还没有回款记录', hint: '在合同抽屉里「登记一笔回款」，到期未回的会自动标为逾期。', filtered: !!(q || status) },
  };
}

/* -------------------- 页面：成本 -------------------- */

function costsPage(ctx, opts) {
  const o = opts || {};
  const q = S(o.q, 80);
  const category = COST_CATEGORIES.includes(String(o.category || '')) ? String(o.category) : '';
  const all = db
    .all(
      `SELECT co.*, d.title AS delivery_title, d.start_at AS delivery_start, ct.no AS contract_no
       FROM costs co LEFT JOIN deliveries d ON d.id = co.delivery_id LEFT JOIN contracts ct ON ct.id = co.contract_id
       WHERE co.deleted_at IS NULL ORDER BY COALESCE(co.occurred_at, substr(co.created_at, 1, 10)) DESC, co.id DESC`
    )
    .map((c) => fp.maskFields(ctx, 'cost', c));
  const filtered = all.filter((c) => {
    if (category && c.category !== category) return false;
    if (q) {
      const hay = [CATEGORY_LABELS[c.category] || c.category, c.delivery_title, c.contract_no, c.note].join(' ').toLowerCase();
      if (!hay.includes(q.toLowerCase())) return false;
    }
    return true;
  });
  const rows = filtered.map((c) => {
    const detail = {
      title: `${CATEGORY_LABELS[c.category] || c.category} · ${ui.fmtMoney(c.amount)}`,
      subtitle: ui.fmtDate(c.occurred_at),
      fields: [
        ['发生日期', ui.fmtDate(c.occurred_at)],
        ['类别', CATEGORY_LABELS[c.category] || c.category],
        ['金额', ui.fmtMoney(c.amount)],
        ['关联场次', c.delivery_title ? c.delivery_title + '（' + ui.fmtDate(c.delivery_start) + '）' : '—'],
        ['关联合同', c.contract_no || '—'],
        ['备注', c.note || '—'],
      ],
    };
    if (ctx.perms.has('finance.cost.write')) {
      detail.actions = [
        { label: '删除这笔成本', action: '/app/finance/costs/' + c.id + '/delete', cls: 'btn-ghost', confirm: '删除后该成本不再计入毛利（软删除），确认删除？' },
      ];
    }
    return {
      id: 'cost-' + c.id,
      cells: [
        ui.fmtDate(c.occurred_at),
        CATEGORY_LABELS[c.category] || c.category,
        ui.fmtMoney(c.amount),
        c.delivery_title || '—',
        c.contract_no || '—',
        c.note || '—',
      ],
      detail,
    };
  });
  const canWrite = ctx.perms.has('finance.cost.write');
  return {
    title: '经营财务 · 成本',
    moduleCode: 'M08',
    headerIcon: 'wallet',
    subtitle: '成本流水（差旅 / 物料 / 助教 / 其他）：可挂到场次或合同，删除为软删除并留痕',
    tabs: tabsOf('costs'),
    primary: canWrite
      ? {
          label: '录入成本',
          create: {
            title: '录入成本',
            forms: [{ action: '/app/finance/costs', submit: '保存成本', open: true, fields: costFields() }],
          },
        }
      : null,
    filters: {
      action: '/app/finance/costs',
      q,
      selects: [
        {
          name: 'category',
          label: '类别',
          value: category,
          options: [opt('', '全部类别')].concat(COST_CATEGORIES.map((c) => opt(c, CATEGORY_LABELS[c]))),
        },
      ],
      resetHref: '/app/finance/costs',
    },
    columns: ['发生日期', '类别', '金额', '关联场次', '关联合同', '备注'],
    rows,
    total: rows.length,
    empty: { title: '还没有成本记录', hint: '把差旅、物料、助教等成本记下来，场次和合同的毛利才算得准。', filtered: !!(q || category) },
  };
}

/* -------------------- 写操作：合同 -------------------- */

function nextContractNo() {
  const year = new Date().getFullYear();
  const prefix = 'HT-' + year + '-';
  const rows = db.all('SELECT no FROM contracts WHERE no LIKE ?', prefix + '%');
  let max = 0;
  for (const r of rows) {
    const m = /-(\d+)$/.exec(String(r.no || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return prefix + String(max + 1).padStart(3, '0');
}

function validDateStr(v) {
  const s = S(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function normalizeContractInput(body) {
  const title = S(body.title, 120);
  if (!title) return { ok: false, msg: '合同标题不能为空' };
  const clientId = toIntOrNull(body.client_id);
  const client = clientId ? db.get('SELECT id, name FROM clients WHERE id = ? AND deleted_at IS NULL', clientId) : null;
  if (!client) return { ok: false, msg: '请选择已有客户' };
  const amount = num(body.amount);
  if (!Number.isFinite(amount) || amount < 0) return { ok: false, msg: '合同金额需为不小于 0 的数字' };
  const taxPct = body.tax_rate === '' || body.tax_rate === null || body.tax_rate === undefined ? 0 : num(body.tax_rate);
  if (!Number.isFinite(taxPct) || taxPct < 0) return { ok: false, msg: '税率需为不小于 0 的数字（如 6 表示 6%）' };
  return {
    ok: true,
    title,
    clientId: client.id,
    amount: round2(amount),
    taxRate: Number((taxPct / 100).toFixed(4)),
    signDate: validDateStr(body.sign_date),
    note: S(body.note, 500) || null,
  };
}

function createContract(ctx, body, ip) {
  if (!ctx.perms.has('finance.contract.write')) return { ok: false, code: 403, msg: '当前账号没有维护合同的权限' };
  const v = normalizeContractInput(body);
  if (!v.ok) return { ok: false, code: 400, msg: v.msg };
  const no = nextContractNo();
  const now = new Date().toISOString();
  const res = db.run(
    `INSERT INTO contracts(no, client_id, title, amount, tax_rate, sign_date, status, note, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,'draft',?,?,?,?)`,
    no, v.clientId, v.title, v.amount, v.taxRate, v.signDate, v.note, ctx.user.id, now, now
  );
  const id = Number(res.lastInsertRowid);
  audit(ctx, 'contract.create', 'contract', id, null, { no, client_id: v.clientId, title: v.title, amount: v.amount, status: 'draft' }, ip);
  return { ok: true, id, msg: '已新建合同 ' + no };
}

function findContract(id) {
  return db.get('SELECT * FROM contracts WHERE id = ? AND deleted_at IS NULL', id);
}

function updateContract(ctx, id, body, ip) {
  if (!ctx.perms.has('finance.contract.write')) return { ok: false, code: 403, msg: '当前账号没有维护合同的权限' };
  const ct = findContract(id);
  if (!ct) return { ok: false, code: 404, msg: '合同不存在' };
  const v = normalizeContractInput(body);
  if (!v.ok) return { ok: false, code: 400, msg: v.msg };
  if (ct.status === 'settled' && Number(v.amount) !== Number(ct.amount)) {
    return { ok: false, code: 400, msg: '合同已结清，金额不可再修改' };
  }
  db.run(
    `UPDATE contracts SET client_id = ?, title = ?, amount = ?, tax_rate = ?, sign_date = ?, note = ?, updated_at = ? WHERE id = ?`,
    v.clientId, v.title, v.amount, v.taxRate, v.signDate, v.note, new Date().toISOString(), id
  );
  audit(
    ctx, 'contract.update', 'contract', id,
    { client_id: ct.client_id, title: ct.title, amount: ct.amount, tax_rate: ct.tax_rate, sign_date: ct.sign_date, note: ct.note },
    { client_id: v.clientId, title: v.title, amount: v.amount, tax_rate: v.taxRate, sign_date: v.signDate, note: v.note },
    ip
  );
  return { ok: true, msg: '合同「' + v.title + '」已保存' };
}

function setContractStatus(ctx, id, body, ip) {
  if (!ctx.perms.has('finance.contract.write')) return { ok: false, code: 403, msg: '当前账号没有维护合同的权限' };
  const ct = findContract(id);
  if (!ct) return { ok: false, code: 404, msg: '合同不存在' };
  const target = S(body.status, 20);
  const next = CONTRACT_NEXT[ct.status] || [];
  if (!next.includes(target)) {
    return { ok: false, code: 400, msg: '合同状态只能按「草稿 → 已签 → 已结清」顺序推进' };
  }
  db.run('UPDATE contracts SET status = ?, updated_at = ? WHERE id = ?', target, new Date().toISOString(), id);
  audit(ctx, 'contract.status.change', 'contract', id, { status: ct.status }, { status: target }, ip);
  return { ok: true, msg: '合同 ' + ct.no + ' 状态已变更为「' + ui.statusText(target) + '」' };
}

function linkDelivery(ctx, contractId, body, ip) {
  if (!ctx.perms.has('finance.contract.write')) return { ok: false, code: 403, msg: '当前账号没有维护合同的权限' };
  const ct = findContract(contractId);
  if (!ct) return { ok: false, code: 404, msg: '合同不存在' };
  const deliveryId = toIntOrNull(body.delivery_id);
  const d = deliveryId ? db.get('SELECT id, title FROM deliveries WHERE id = ? AND deleted_at IS NULL', deliveryId) : null;
  if (!d) return { ok: false, code: 400, msg: '请选择要关联的交付场次' };
  const exists = db.get('SELECT 1 AS x FROM contract_deliveries WHERE contract_id = ? AND delivery_id = ?', contractId, deliveryId);
  if (exists) return { ok: false, code: 400, msg: '该场次已关联到这份合同' };
  db.run('INSERT INTO contract_deliveries(contract_id, delivery_id) VALUES (?, ?)', contractId, deliveryId);
  audit(ctx, 'contract.delivery.link', 'contract', contractId, null, { delivery_id: deliveryId, delivery_title: d.title }, ip);
  return { ok: true, msg: '已关联场次「' + d.title + '」' };
}

/* -------------------- 写操作：回款 -------------------- */

function createPayment(ctx, contractId, body, ip) {
  if (!ctx.perms.has('finance.payment.write')) return { ok: false, code: 403, msg: '当前账号没有登记回款的权限' };
  const ct = findContract(contractId);
  if (!ct) return { ok: false, code: 404, msg: '合同不存在' };
  const amount = num(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, code: 400, msg: '回款金额需为大于 0 的数字' };
  const dueDate = validDateStr(body.due_date);
  if (body.due_date && !dueDate) return { ok: false, code: 400, msg: '到期日格式应为 YYYY-MM-DD' };
  const status = PAYMENT_STATUS.includes(S(body.status, 20)) ? S(body.status, 20) : 'pending';
  const now = new Date().toISOString();
  const paidAt = status === 'paid' ? now : null;
  const res = db.run(
    'INSERT INTO payments(contract_id, amount, due_date, paid_at, invoice_no, status, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    contractId, round2(amount), dueDate, paidAt, S(body.invoice_no, 60) || null, status, S(body.note, 300) || null, now, now
  );
  const id = Number(res.lastInsertRowid);
  audit(ctx, 'payment.create', 'payment', id, null, { contract_id: contractId, amount: round2(amount), due_date: dueDate, status }, ip);
  return { ok: true, id, msg: '已为合同 ' + ct.no + ' 登记回款 ' + ui.fmtMoney(round2(amount)) };
}

function markPaymentPaid(ctx, paymentId, ip) {
  if (!ctx.perms.has('finance.payment.write')) return { ok: false, code: 403, msg: '当前账号没有登记回款的权限' };
  const p = db.get('SELECT * FROM payments WHERE id = ?', paymentId);
  if (!p) return { ok: false, code: 404, msg: '回款记录不存在' };
  if (p.status === 'paid') return { ok: false, code: 400, msg: '这笔回款已经标记为已回款' };
  const now = new Date().toISOString();
  db.run("UPDATE payments SET status = 'paid', paid_at = ?, updated_at = ? WHERE id = ?", now, now, paymentId);
  audit(ctx, 'payment.paid', 'payment', paymentId, { status: p.status, paid_at: p.paid_at || null }, { status: 'paid', paid_at: now }, ip);
  return { ok: true, msg: '已标记为已回款 ' + ui.fmtMoney(p.amount) };
}

/* -------------------- 写操作：成本 -------------------- */

function createCost(ctx, body, ip) {
  if (!ctx.perms.has('finance.cost.write')) return { ok: false, code: 403, msg: '当前账号没有录入成本的权限' };
  const category = COST_CATEGORIES.includes(S(body.category, 20)) ? S(body.category, 20) : 'other';
  const amount = num(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, code: 400, msg: '成本金额需为大于 0 的数字' };
  const deliveryId = toIntOrNull(body.delivery_id);
  const contractId = toIntOrNull(body.contract_id);
  if (deliveryId && !db.get('SELECT id FROM deliveries WHERE id = ? AND deleted_at IS NULL', deliveryId)) {
    return { ok: false, code: 400, msg: '关联的场次不存在' };
  }
  if (contractId && !db.get('SELECT id FROM contracts WHERE id = ? AND deleted_at IS NULL', contractId)) {
    return { ok: false, code: 400, msg: '关联的合同不存在' };
  }
  if (!deliveryId && !contractId) return { ok: false, code: 400, msg: '成本需关联一个场次或一份合同' };
  const occurredAt = validDateStr(body.occurred_at) || todayStr();
  const now = new Date().toISOString();
  const res = db.run(
    'INSERT INTO costs(delivery_id, contract_id, category, amount, occurred_at, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    deliveryId, contractId, category, round2(amount), occurredAt, S(body.note, 300) || null, ctx.user.id, now
  );
  const id = Number(res.lastInsertRowid);
  audit(
    ctx, 'cost.create', 'cost', id, null,
    { delivery_id: deliveryId, contract_id: contractId, category, amount: round2(amount), occurred_at: occurredAt, note: S(body.note, 300) || null },
    ip
  );
  return { ok: true, id, msg: '已录入成本 ' + ui.fmtMoney(round2(amount)) + '（' + (CATEGORY_LABELS[category] || category) + '）' };
}

function deleteCost(ctx, costId, ip) {
  if (!ctx.perms.has('finance.cost.write')) return { ok: false, code: 403, msg: '当前账号没有录入成本的权限' };
  const c = db.get('SELECT * FROM costs WHERE id = ? AND deleted_at IS NULL', costId);
  if (!c) return { ok: false, code: 404, msg: '成本记录不存在或已删除' };
  const now = new Date().toISOString();
  db.run('UPDATE costs SET deleted_at = ? WHERE id = ?', now, costId);
  audit(ctx, 'cost.delete', 'cost', costId, { amount: c.amount, category: c.category, delivery_id: c.delivery_id, contract_id: c.contract_id }, { deleted_at: now }, ip);
  return { ok: true, msg: '已删除该笔成本（软删除，可在审计日志中追溯）' };
}

/* -------------------- 经营报表（S4.2） -------------------- */

function ymd(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function parseRange(opts) {
  const o = opts || {};
  const range = ['month', 'quarter', 'year', 'custom'].includes(String(o.range || '')) ? String(o.range) : 'month';
  const today = new Date();
  const y = today.getFullYear();
  const m = today.getMonth() + 1;
  let from;
  let to;
  let label;
  if (range === 'month') {
    from = ymd(new Date(y, m - 1, 1));
    to = ymd(new Date(y, m, 0));
    label = y + ' 年 ' + m + ' 月';
  } else if (range === 'quarter') {
    const q = Math.floor((m - 1) / 3);
    const sm = q * 3 + 1;
    from = ymd(new Date(y, sm - 1, 1));
    to = ymd(new Date(y, sm + 2, 0));
    label = y + ' 年第 ' + (q + 1) + ' 季度';
  } else if (range === 'year') {
    from = y + '-01-01';
    to = y + '-12-31';
    label = y + ' 年全年';
  } else {
    let f = validDateStr(o.from);
    let t = validDateStr(o.to);
    if (!f || !t) {
      f = ymd(new Date(y, m - 1, 1));
      t = ymd(new Date(y, m, 0));
    }
    if (f > t) {
      const tmp = f;
      f = t;
      t = tmp;
    }
    from = f;
    to = t;
    label = from + ' ~ ' + to;
  }
  return { range, from, to, label };
}

function moneyNum(n) {
  return round2(n);
}
function pctText(rate) {
  return rate === null || rate === undefined ? '—' : Number(rate).toFixed(1) + '%';
}
function winRateOf(wins, losses) {
  if (!wins && !losses) return null;
  return Math.round((wins / (wins + losses)) * 1000) / 10;
}

function reportData(opts) {
  const r = parseRange(opts);
  const { from, to } = r;
  const deliveries = db.all(
    `SELECT d.id, d.client_id, d.course_id, d.headcount, d.start_at, c.name AS client_name, co.title AS course_title
     FROM deliveries d LEFT JOIN clients c ON c.id = d.client_id LEFT JOIN courses co ON co.id = d.course_id
     WHERE d.deleted_at IS NULL AND substr(d.start_at, 1, 10) BETWEEN ? AND ?`,
    from,
    to
  );
  const contracts = db.all(
    `SELECT ct.id, ct.client_id, ct.amount, c.name AS client_name
     FROM contracts ct LEFT JOIN clients c ON c.id = ct.client_id
     WHERE ct.deleted_at IS NULL AND COALESCE(ct.sign_date, substr(ct.created_at, 1, 10)) BETWEEN ? AND ?`,
    from,
    to
  );
  const payments = db.all(
    `SELECT p.id, p.amount, p.paid_at, ct.client_id
     FROM payments p JOIN contracts ct ON ct.id = p.contract_id
     WHERE p.status = 'paid' AND p.paid_at IS NOT NULL AND substr(p.paid_at, 1, 10) BETWEEN ? AND ? AND ct.deleted_at IS NULL`,
    from,
    to
  );
  const costs = db.all(
    `SELECT co.id, co.amount, co.delivery_id, co.contract_id,
            COALESCE((SELECT client_id FROM deliveries WHERE id = co.delivery_id), (SELECT client_id FROM contracts WHERE id = co.contract_id)) AS client_id
     FROM costs co WHERE co.deleted_at IS NULL AND COALESCE(co.occurred_at, substr(co.created_at, 1, 10)) BETWEEN ? AND ?`,
    from,
    to
  );
  const leads = db.all(
    `SELECT id, source, stage FROM leads WHERE deleted_at IS NULL AND substr(created_at, 1, 10) BETWEEN ? AND ?`,
    from,
    to
  );

  const deliveryCount = deliveries.length;
  const contractCount = contracts.length;
  const contractAmount = moneyNum(contracts.reduce((a, c) => a + Number(c.amount || 0), 0));
  const paymentReceived = moneyNum(payments.reduce((a, p) => a + Number(p.amount || 0), 0));
  const costTotal = moneyNum(costs.reduce((a, c) => a + Number(c.amount || 0), 0));
  const margin = ui.computeMargin(contractAmount, costTotal);
  const leadCount = leads.length;
  const wins = leads.filter((l) => l.stage === 'won').length;
  const losses = leads.filter((l) => l.stage === 'lost').length;
  const winRate = winRateOf(wins, losses);
  const isEmpty = !deliveryCount && !contractCount && !paymentReceived && !costTotal && !leadCount;

  // 按客户
  const cmap = new Map();
  const cget = (id, name) => {
    const key = id ? String(id) : '0';
    if (!cmap.has(key)) cmap.set(key, { name: name || '未关联客户', deliveries: 0, contracts: 0, contractAmount: 0, received: 0, cost: 0 });
    const row = cmap.get(key);
    if (name && row.name === '未关联客户') row.name = name;
    return row;
  };
  for (const d of deliveries) cget(d.client_id, d.client_name).deliveries += 1;
  for (const ct of contracts) {
    const row = cget(ct.client_id, ct.client_name);
    row.contracts += 1;
    row.contractAmount += Number(ct.amount || 0);
  }
  for (const p of payments) cget(p.client_id, '').received += Number(p.amount || 0);
  for (const c of costs) cget(c.client_id, '').cost += Number(c.amount || 0);
  const byClientRaw = [...cmap.values()]
    .map((x) => ({
      name: x.name,
      deliveries: x.deliveries,
      contractAmount: moneyNum(x.contractAmount),
      received: moneyNum(x.received),
      cost: moneyNum(x.cost),
      margin: ui.computeMargin(x.contractAmount, x.cost),
    }))
    .filter((x) => x.deliveries || x.contractAmount || x.received || x.cost);
  const maxClientAmount = Math.max(0, ...byClientRaw.map((x) => Math.max(x.contractAmount, x.received, x.cost)));

  // 按课程
  const kmap = new Map();
  const deliveryCourse = new Map();
  for (const d of deliveries) {
    deliveryCourse.set(d.id, d.course_id);
    const key = d.course_id ? String(d.course_id) : '0';
    if (!kmap.has(key)) kmap.set(key, { name: d.course_title || '未关联课程', deliveries: 0, headcount: 0, cost: 0 });
    const row = kmap.get(key);
    row.deliveries += 1;
    row.headcount += Number(d.headcount || 0);
  }
  for (const c of costs) {
    if (!c.delivery_id || !deliveryCourse.has(c.delivery_id)) continue;
    const cid = deliveryCourse.get(c.delivery_id);
    const key = cid ? String(cid) : '0';
    if (!kmap.has(key)) kmap.set(key, { name: '未关联课程', deliveries: 0, headcount: 0, cost: 0 });
    kmap.get(key).cost += Number(c.amount || 0);
  }
  const byCourseRaw = [...kmap.values()]
    .map((x) => ({ name: x.name, deliveries: x.deliveries, headcount: x.headcount, cost: moneyNum(x.cost) }))
    .filter((x) => x.deliveries || x.cost);
  const maxCourseDel = Math.max(0, ...byCourseRaw.map((x) => x.deliveries));

  // 按渠道（线索来源）
  const lmap = new Map();
  for (const l of leads) {
    const key = l.source || 'other';
    if (!lmap.has(key)) lmap.set(key, { name: ui.statusText(key), total: 0, wins: 0, losses: 0 });
    const row = lmap.get(key);
    row.total += 1;
    if (l.stage === 'won') row.wins += 1;
    if (l.stage === 'lost') row.losses += 1;
  }
  const byChannelRaw = [...lmap.values()].map((x) => ({
    name: x.name,
    total: x.total,
    wins: x.wins,
    losses: x.losses,
    winRateText: pctText(winRateOf(x.wins, x.losses)),
  }));
  const maxChannelTotal = Math.max(0, ...byChannelRaw.map((x) => x.total));

  const barPct = (v, max) => (max > 0 && v > 0 ? Math.max(4, Math.round((v / max) * 100)) : 0);

  const kpis = [
    { label: '交付场次', value: String(deliveryCount), note: '开始时间在范围内' },
    { label: '合同数', value: String(contractCount), note: '签约日在范围内（未填取创建日）' },
    { label: '合同额', value: ui.fmtMoney(contractAmount), note: '合同金额合计' },
    { label: '回款', value: ui.fmtMoney(paymentReceived), note: '实际回款日已收金额' },
    { label: '成本', value: ui.fmtMoney(costTotal), note: '发生日期在范围内' },
    { label: '毛利', value: ui.fmtMoney(margin), note: '合同额 − 成本' },
    { label: '线索数', value: String(leadCount), note: '创建时间在范围内' },
    { label: '赢单率', value: pctText(winRate), note: '赢单 ' + wins + ' / 输单 ' + losses },
  ];

  return {
    range: r,
    kpis,
    raw: { deliveryCount, contractCount, contractAmount, paymentReceived, costTotal, margin, leadCount, wins, losses, winRate },
    isEmpty,
    byClient: byClientRaw.map((x) => ({
      name: x.name,
      cells: [x.name, String(x.deliveries), ui.fmtMoney(x.contractAmount), ui.fmtMoney(x.received), ui.fmtMoney(x.cost), ui.fmtMoney(x.margin)],
      bar: { label: x.name, value: barPct(Math.max(x.contractAmount, x.received, x.cost), maxClientAmount), text: ui.fmtMoney(Math.max(x.contractAmount, x.received, x.cost)) },
    })),
    byCourse: byCourseRaw.map((x) => ({
      name: x.name,
      cells: [x.name, String(x.deliveries), String(x.headcount), ui.fmtMoney(x.cost)],
      bar: { label: x.name, value: barPct(x.deliveries, maxCourseDel), text: x.deliveries + ' 场' },
    })),
    byChannel: byChannelRaw.map((x) => ({
      name: x.name,
      cells: [x.name, String(x.total), String(x.wins), String(x.losses), x.winRateText],
      bar: { label: x.name, value: barPct(x.total, maxChannelTotal), text: x.total + ' 条' },
    })),
  };
}

function reportsPage(ctx, opts) {
  const d = reportData(opts);
  const r = d.range;
  const qs = (range) => '/app/finance/reports?range=' + range;
  return {
    title: '经营财务 · 经营报表',
    moduleCode: 'M08',
    headerIcon: 'wallet',
    subtitle: '按月 / 季 / 年或自定义区间统计：场次、合同额、回款、成本、毛利、线索与赢单率（仅主理人可见）',
    tabs: tabsOf('reports'),
    range: Object.assign({}, r, {
      quickLinks: [
        { label: '本月', href: qs('month'), active: r.range === 'month' },
        { label: '本季度', href: qs('quarter'), active: r.range === 'quarter' },
        { label: '本年', href: qs('year'), active: r.range === 'year' },
        { label: '自定义', href: qs('custom') + '&from=' + encodeURIComponent(r.from) + '&to=' + encodeURIComponent(r.to), active: r.range === 'custom' },
      ],
    }),
    kpis: d.kpis,
    isEmpty: d.isEmpty,
    byClient: d.byClient,
    byCourse: d.byCourse,
    byChannel: d.byChannel,
    csvHref: '/app/finance/reports/export.csv?range=' + r.range + '&from=' + encodeURIComponent(r.from) + '&to=' + encodeURIComponent(r.to),
  };
}

function exportReportCsv(ctx, opts) {
  const d = reportData(opts);
  const r = d.range;
  const cell = (v) => {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [];
  const push = (arr) => lines.push(arr.map(cell).join(','));
  push(['经营报表', r.label, r.from + ' ~ ' + r.to]);
  push([]);
  push(['指标', '数值']);
  push(['统计开始', r.from]);
  push(['统计结束', r.to]);
  push(['交付场次', d.raw.deliveryCount]);
  push(['合同数', d.raw.contractCount]);
  push(['合同额', d.raw.contractAmount]);
  push(['回款', d.raw.paymentReceived]);
  push(['成本', d.raw.costTotal]);
  push(['毛利', d.raw.margin]);
  push(['线索数', d.raw.leadCount]);
  push(['赢单率', d.raw.winRate === null ? '—' : d.raw.winRate.toFixed(1) + '%']);
  if (!d.isEmpty) {
    push([]);
    push(['按客户', '场次数', '合同额', '回款', '成本', '毛利']);
    for (const row of d.byClient) push(row.cells);
    push([]);
    push(['按课程', '场次数', '学员人数', '成本合计']);
    for (const row of d.byCourse) push(row.cells);
    push([]);
    push(['按渠道（线索来源）', '线索数', '赢单数', '输单数', '赢单率']);
    for (const row of d.byChannel) push(row.cells);
  }
  const csv = '\ufeff' + lines.join('\r\n') + '\r\n';
  return { filename: '经营报表-' + r.from + '_' + r.to + '.csv', csv };
}

module.exports = {
  financePage,
  paymentsPage,
  costsPage,
  reportsPage,
  exportReportCsv,
  reportData,
  parseRange,
  deliveryFinance,
  createContract,
  updateContract,
  setContractStatus,
  linkDelivery,
  createPayment,
  markPaymentPaid,
  createCost,
  deleteCost,
  paymentStatus,
  CATEGORY_LABELS,
};
