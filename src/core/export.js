'use strict';
const db = require('../db/connection');
const { scopeFilter } = require('./scope');
const fp = require('./field-policy');

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function toCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const r of rows) lines.push(r.map(csvCell).join(','));
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

function sendCsv(res, filename, csv) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(filename));
  return res.send(csv);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

function exportClients(ctx) {
  const sc = scopeFilter(ctx, 'client', 'c');
  const list = db.all(
    `SELECT c.*, u.name AS owner_name FROM clients c LEFT JOIN users u ON u.id = c.owner_id
     WHERE c.deleted_at IS NULL AND ${sc.sql} ORDER BY c.id`,
    ...sc.params
  );
  const headers = ['客户', '简称', '行业', '地区', '规模', '客户等级', '来源', '负责人', '标签', '主联系人', '联系电话', '联系邮箱', '创建时间'];
  const rows = list.map((c) => {
    const ct = db.get('SELECT * FROM contacts WHERE client_id = ? AND deleted_at IS NULL ORDER BY is_primary DESC, id LIMIT 1', c.id);
    const masked = ct ? fp.maskFields(ctx, 'contact', ct) : null;
    return [
      c.name, c.short_name, c.industry, c.region, c.size_tag, c.level_tag, c.source, c.owner_name,
      (() => { try { return JSON.parse(c.tags_json || '[]').join('、'); } catch (_e) { return ''; } })(),
      masked ? masked.name : '', masked ? masked.phone : '', masked ? masked.email : '', c.created_at,
    ];
  });
  return { filename: '客户清单-' + stamp() + '.csv', csv: toCsv(headers, rows), count: rows.length };
}

function exportLeads(ctx) {
  const sc = scopeFilter(ctx, 'lead', 'l');
  const list = db.all(
    `SELECT l.*, c.name AS client_name, u.name AS owner_name FROM leads l
     LEFT JOIN clients c ON c.id = l.client_id LEFT JOIN users u ON u.id = l.owner_id
     WHERE l.deleted_at IS NULL AND ${sc.sql} ORDER BY l.id`,
    ...sc.params
  );
  const headers = ['编号', '标题', '客户', '联系人', '联系电话', '联系邮箱', '来源', '阶段', '预计金额', '渠道分成比例', '下一步时间', '负责人', '创建时间'];
  const rows = list.map((raw) => {
    const l = fp.maskFields(ctx, 'lead', raw);
    return [
      l.code, l.title, l.client_name, l.contact_name, l.contact_phone, l.contact_email, l.source, l.stage,
      l.expected_amount === null || l.expected_amount === undefined ? '' : l.expected_amount,
      l.channel_commission_rate === null || l.channel_commission_rate === undefined ? '' : l.channel_commission_rate,
      l.next_action_at, l.owner_name, l.created_at,
    ];
  });
  return { filename: '线索清单-' + stamp() + '.csv', csv: toCsv(headers, rows), count: rows.length };
}

function exportCourses(ctx) {
  const sc = scopeFilter(ctx, 'course', 'k');
  const list = db.all(
    `SELECT k.* FROM courses k WHERE k.deleted_at IS NULL AND ${sc.sql} ORDER BY k.sort_order, k.id`,
    ...sc.params
  );
  const headers = ['课程编号', '标题', '副标题', '适用层级', '时长(分钟)', '发布态', '报价下限', '报价上限', '是否公开报价', '更新时间'];
  const rows = list.map((raw) => {
    const k = fp.maskFields(ctx, 'course', raw);
    return [
      k.code, k.title, k.subtitle, k.target_levels_json, k.duration_min, k.publish_state,
      k.price_min === null || k.price_min === undefined ? '' : k.price_min,
      k.price_max === null || k.price_max === undefined ? '' : k.price_max,
      k.show_price === 1 ? '是' : '否', k.updated_at || k.created_at,
    ];
  });
  return { filename: '课程清单-' + stamp() + '.csv', csv: toCsv(headers, rows), count: rows.length };
}

function exportDeliveries(ctx) {
  const sc = scopeFilter(ctx, 'delivery', 'd');
  const list = db.all(
    `SELECT d.*, c.name AS client_name, k.title AS course_title FROM deliveries d
     LEFT JOIN clients c ON c.id = d.client_id LEFT JOIN courses k ON k.id = d.course_id
     WHERE d.deleted_at IS NULL AND ${sc.sql} ORDER BY d.start_at`,
    ...sc.params
  );
  const headers = ['场次编号', '场次名称', '客户', '课程', '开始时间', '结束时间', '城市', '形式', '人数', '状态', '费用', '备注'];
  const rows = list.map((raw) => {
    const d = fp.maskFields(ctx, 'delivery', raw);
    return [
      d.code, d.title, d.client_name, d.course_title, d.start_at, d.end_at, d.city, d.mode, d.headcount, d.status,
      d.fee_amount === null || d.fee_amount === undefined ? '' : d.fee_amount, d.notes || '',
    ];
  });
  return { filename: '场次清单-' + stamp() + '.csv', csv: toCsv(headers, rows), count: rows.length };
}

function exportAssets(ctx) {
  const sc = scopeFilter(ctx, 'asset', 'a');
  const list = db.all(`SELECT a.* FROM assets a WHERE a.deleted_at IS NULL AND ${sc.sql} ORDER BY a.id`, ...sc.params);
  const headers = ['资产名称', '类型', '发布态', '大小(字节)', '标签', '创建时间'];
  const rows = list.map((a) => [
    a.name, a.type, a.publish_state, a.size_bytes || 0,
    (() => { try { return JSON.parse(a.tags_json || '[]').join('、'); } catch (_e) { return ''; } })(),
    a.created_at,
  ]);
  return { filename: '资产清单-' + stamp() + '.csv', csv: toCsv(headers, rows), count: rows.length };
}

function parseCsv(text) {
  const s = String(text || '').replace(/^\ufeff/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      cell = '';
      if (row.some((c) => String(c).trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => String(c).trim() !== '')) rows.push(row);
  return rows;
}

module.exports = { toCsv, sendCsv, stamp, parseCsv, exportClients, exportLeads, exportCourses, exportDeliveries, exportAssets };
