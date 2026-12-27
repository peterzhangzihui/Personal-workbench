'use strict';
const db = require('../../db/connection');
const ui = require('../../core/ui');
const fp = require('../../core/field-policy');

const CATEGORY_LABELS = { travel: '差旅', material: '物料', assistant: '助教', other: '其他' };

function paymentStatus(p) {
  if (p.status === 'pending' && p.due_date && p.due_date < new Date().toISOString().slice(0, 10)) return 'overdue';
  return p.status;
}

function financePage(ctx) {
  const contracts = db.all(
    `SELECT ct.*, c.name AS client_name FROM contracts ct LEFT JOIN clients c ON c.id = ct.client_id
     WHERE ct.deleted_at IS NULL ORDER BY ct.id DESC`
  );
  const rows = contracts.map((rawCt) => {
    const ct = fp.maskFields(ctx, 'contract', rawCt);
    const payments = db.all('SELECT * FROM payments WHERE contract_id = ? ORDER BY id', ct.id);
    const costs = db.all(
      `SELECT co.* FROM costs co WHERE co.deleted_at IS NULL AND (co.contract_id = ? OR co.delivery_id IN (SELECT delivery_id FROM contract_deliveries WHERE contract_id = ?)) ORDER BY co.id`,
      ct.id,
      ct.id
    );
    const paid = payments.filter((p) => p.status === 'paid').reduce((a, p) => a + Number(p.amount || 0), 0);
    const costTotal = costs.reduce((a, c) => a + Number(c.amount || 0), 0);
    const margin = ui.computeMargin(ct.amount, costTotal);
    return {
      id: 'contract-' + ct.id,
      cells: [
        ct.no,
        ct.client_name || '—',
        ct.title,
        ct.amount === null ? '—' : ui.fmtMoney(ct.amount),
        ctx.isOwner ? ui.fmtMoney(paid) : '—',
        ui.badge(ct.status),
        ui.fmtDate(ct.sign_date),
      ],
      detail: {
        title: `${ct.no} · ${ct.title}`,
        subtitle: `${ct.client_name || '—'} · ${ui.statusText(ct.status)}`,
        fields: [
          ['合同号', ct.no],
          ['客户', ct.client_name || '—'],
          ['合同金额', ui.fmtMoney(ct.amount)],
          ['税率', ct.tax_rate !== null && ct.tax_rate !== undefined ? Math.round(Number(ct.tax_rate) * 100) + '%' : '—'],
          ['已回款', ui.fmtMoney(paid)],
          ['成本合计', ui.fmtMoney(costTotal)],
          ['毛利（不含税）', ui.fmtMoney(margin)],
          ['签订日期', ui.fmtDate(ct.sign_date)],
          ['备注', ct.note || '—'],
        ],
        sections: [
          {
            title: '回款记录',
            lines: payments.length
              ? payments.map((p) => `${p.due_date || '—'} 到期 · ${ui.fmtMoney(p.amount)} · ${ui.statusText(paymentStatus(p))}${p.invoice_no ? ' · 发票 ' + p.invoice_no : ''}`)
              : ['暂无回款记录'],
          },
          {
            title: '成本记录',
            lines: costs.length
              ? costs.map((c) => `${ui.fmtDate(c.occurred_at)} · ${CATEGORY_LABELS[c.category] || c.category} · ${ui.fmtMoney(c.amount)}${c.note ? ' · ' + c.note : ''}`)
              : ['暂无成本记录'],
          },
        ],
      },
    };
  });
  return {
    title: '经营财务',
    moduleCode: 'M08',
    headerIcon: 'wallet',
    subtitle: '合同、回款、成本与毛利（仅主理人可见；演示数据：1 份合同 / 2 笔回款 / 2 笔成本）',
    primary: { label: '新建合同' },
    columns: ['合同号', '客户', '标题', '合同金额', '已回款', '状态', '签订日'],
    rows,
    empty: { title: '还没有合同', hint: '签约后把合同记下来，回款与成本会自动汇总成毛利。' },
  };
}

module.exports = { financePage };
