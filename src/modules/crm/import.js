'use strict';
const db = require('../../db/connection');
const { audit } = require('../../core/audit');
const { parseCsv } = require('../../core/export');

const HEADERS = ['title', 'contact_name', 'contact_phone', 'contact_email', 'client_name', 'source', 'stage', 'expected_amount', 'need_note'];
const STAGES = ['new', 'qualified', 'proposal', 'quoted', 'won', 'lost'];
const SOURCES = ['referral', 'portal', 'agency', 'event', 'social', 'direct', 'other'];
const TEMPLATE =
  HEADERS.join(',') + '\n' +
  '某快消企业 · 高管 AI 战略工作坊,李经理,13800001234,li@example.com,某快消企业,referral,new,80000,9 月管理层工作坊需求\n' +
  '某科技公司 · 研发团队 AI 提效内训,王总监,13900005678,,,event,qualified,,已初步沟通\n';

function nextLeadCode() {
  const d = new Date();
  const prefix = 'L-' + d.getFullYear() + '-';
  const rows = db.all('SELECT code FROM leads WHERE code LIKE ?', prefix + '%');
  let max = 0;
  for (const r of rows) {
    const m = /-(\d+)$/.exec(String(r.code || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return prefix + String(max + 1).padStart(4, '0');
}

function importLeadsCsv(ctx, body, ip) {
  const rawText = String((body && (body.csv_text || '')) || '').trim();
  if (!rawText) return { ok: false, code: 400, msg: '请粘贴 CSV 内容或上传 CSV 文件' };
  const table = parseCsv(rawText);
  if (!table.length) return { ok: false, code: 400, msg: 'CSV 内容为空' };
  const head = table[0].map((h) => String(h || '').trim().toLowerCase().replace(/^\ufeff/, ''));
  if (head[0] !== 'title') {
    return { ok: false, code: 400, msg: 'CSV 表头不正确，第一列必须为 title（请下载模板对照）' };
  }
  const col = {};
  head.forEach((h, i) => {
    col[h] = i;
  });
  const dataRows = table.slice(1);
  if (!dataRows.length) return { ok: false, code: 400, msg: 'CSV 只有表头，没有数据行' };
  if (dataRows.length > 200) return { ok: false, code: 400, msg: '单次最多导入 200 行，请拆分后再试' };

  const now = new Date().toISOString();
  const createdIds = [];
  const errors = [];
  dataRows.forEach((cells, idx) => {
    const rowNo = idx + 1;
    const get = (k) => (col[k] === undefined ? '' : String(cells[col[k]] === undefined ? '' : cells[col[k]]).trim());
    const title = get('title');
    if (!title) {
      errors.push({ row: rowNo, reason: '缺少标题 title' });
      return;
    }
    const stageRaw = get('stage') || 'new';
    if (!STAGES.includes(stageRaw)) {
      errors.push({ row: rowNo, reason: '阶段 stage 非法：' + stageRaw + '（允许 new / qualified / proposal / quoted / won / lost）' });
      return;
    }
    const sourceRaw = get('source') || 'direct';
    if (!SOURCES.includes(sourceRaw)) {
      errors.push({ row: rowNo, reason: '来源 source 非法：' + sourceRaw + '（允许 ' + SOURCES.join(' / ') + '）' });
      return;
    }
    const phone = get('contact_phone');
    if (phone && !/^[0-9+\-\s]{6,20}$/.test(phone)) {
      errors.push({ row: rowNo, reason: '联系电话格式不正确：' + phone });
      return;
    }
    const email = get('contact_email');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.push({ row: rowNo, reason: '联系邮箱格式不正确：' + email });
      return;
    }
    const amountRaw = get('expected_amount');
    let amount = null;
    if (amountRaw) {
      const n = Number(amountRaw.replace(/[,¥\s]/g, ''));
      if (!Number.isFinite(n) || n < 0) {
        errors.push({ row: rowNo, reason: '预计金额不是有效数字：' + amountRaw });
        return;
      }
      amount = n;
    }
    const clientName = get('client_name');
    let clientId = null;
    if (clientName) {
      const c = db.get('SELECT id FROM clients WHERE name = ? AND deleted_at IS NULL', clientName);
      if (!c) {
        errors.push({ row: rowNo, reason: '客户不存在：' + clientName });
        return;
      }
      clientId = c.id;
    }
    const res = db.run(
      `INSERT INTO leads(code, title, client_id, contact_name, contact_phone, contact_email, source, stage, expected_amount, owner_id, need_note, created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      nextLeadCode(),
      title.slice(0, 200),
      clientId,
      get('contact_name').slice(0, 60) || null,
      phone || null,
      email || null,
      sourceRaw,
      stageRaw,
      amount,
      ctx.user.id,
      get('need_note').slice(0, 1000) || null,
      ctx.user.id,
      now
    );
    const id = Number(res.lastInsertRowid);
    createdIds.push(id);
    if (!ctx.isOwner) {
      db.run("INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id, created_by) VALUES (?, 'lead', ?, ?)", ctx.user.id, id, ctx.user.id);
    }
    audit(ctx, 'lead.create', 'lead', id, null, { title: title.slice(0, 200), source: sourceRaw, stage: stageRaw, via: 'import' }, ip);
  });

  audit(ctx, 'lead.import', 'lead', null, null, { total: dataRows.length, success: createdIds.length, failed: errors.length }, ip);
  return {
    ok: true,
    total: dataRows.length,
    created: createdIds.length,
    failed: errors.length,
    errors,
    msg: `共 ${dataRows.length} 行：成功导入 ${createdIds.length} 条，失败 ${errors.length} 行`,
  };
}

module.exports = { importLeadsCsv, TEMPLATE, HEADERS };
