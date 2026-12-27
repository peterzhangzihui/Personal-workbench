'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');

let server;
let baseUrl;
const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'owner@example.com').toLowerCase();
const OWNER_PASSWORD = process.env.OWNER_INIT_PASSWORD || 'Workbench@2026';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'Demo@1234';
const STAMP = Date.now();
const NOW = new Date().toISOString();

const ids = { clients: [], deliveries: [], contracts: [], payments: [], costs: [], leads: [] };
let maxClient = 0;
let maxDelivery = 0;
let maxContract = 0;
let maxPayment = 0;
let maxCost = 0;
let maxLead = 0;
let maxAudit = 0;
let clientA = '';
let clientB = '';

class Client {
  constructor() {
    this.cookies = new Map();
  }
  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => k + '=' + v).join('; ');
  }
  store(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const c of list) {
      const pair = c.split(';')[0];
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (!v) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
  }
  async get(path) {
    const res = await fetch(baseUrl + path, { redirect: 'manual', headers: { cookie: this.cookieHeader() } });
    this.store(res);
    return res;
  }
  async post(path, form) {
    const res = await fetch(baseUrl + path, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: this.cookieHeader(), 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form || {}).toString(),
    });
    this.store(res);
    return res;
  }
  async login(email, password) {
    await this.get('/login');
    return this.post('/login', { _csrf: this.cookies.get('csrf') || '', email, password, next: '/app' });
  }
}

function statValue(html, label) {
  const m = new RegExp(label + '<\\/div>\\s*<div class="stat-value">([^<]+)<\\/div>').exec(html);
  return m ? m[1] : null;
}

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  maxClient = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM clients').n);
  maxDelivery = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM deliveries').n);
  maxContract = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM contracts').n);
  maxPayment = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM payments').n);
  maxCost = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM costs').n);
  maxLead = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM leads').n);
  maxAudit = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM audit_logs').n);

  clientA = '2099客户甲-' + STAMP;
  clientB = '2099客户乙-' + STAMP;
  const ca = db.run("INSERT INTO clients(name, industry, source, created_by, created_at, updated_at) VALUES (?, '测试', 'direct', 1, ?, ?)", clientA, NOW, NOW);
  const cb = db.run("INSERT INTO clients(name, industry, source, created_by, created_at, updated_at) VALUES (?, '测试', 'direct', 1, ?, ?)", clientB, NOW, NOW);
  ids.clients.push(Number(ca.lastInsertRowid), Number(cb.lastInsertRowid));

  const d1 = db.run(
    "INSERT INTO deliveries(title, client_id, course_id, start_at, status, headcount, created_by, created_at, updated_at) VALUES (?, ?, 1, '2099-01-10T01:00:00.000Z', 'planned', 30, 1, ?, ?)",
    '2099场次一-' + STAMP, ids.clients[0], NOW, NOW
  );
  const d2 = db.run(
    "INSERT INTO deliveries(title, client_id, course_id, start_at, status, headcount, created_by, created_at, updated_at) VALUES (?, ?, 1, '2099-01-20T01:00:00.000Z', 'planned', 20, 1, ?, ?)",
    '2099场次二-' + STAMP, ids.clients[1], NOW, NOW
  );
  ids.deliveries.push(Number(d1.lastInsertRowid), Number(d2.lastInsertRowid));

  const ct1 = db.run(
    "INSERT INTO contracts(no, client_id, title, amount, tax_rate, sign_date, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 30000, 0.06, '2099-01-05', 'signed', 1, ?, ?)",
    'HT-2099-001-' + STAMP, ids.clients[0], '2099合同一', NOW, NOW
  );
  const ct2 = db.run(
    "INSERT INTO contracts(no, client_id, title, amount, tax_rate, sign_date, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 20000, 0.06, '2099-01-15', 'signed', 1, ?, ?)",
    'HT-2099-002-' + STAMP, ids.clients[1], '2099合同二', NOW, NOW
  );
  ids.contracts.push(Number(ct1.lastInsertRowid), Number(ct2.lastInsertRowid));

  const p1 = db.run(
    "INSERT INTO payments(contract_id, amount, due_date, paid_at, status, created_at, updated_at) VALUES (?, 15000, '2099-01-18', '2099-01-18T06:00:00.000Z', 'paid', ?, ?)",
    ids.contracts[0], NOW, NOW
  );
  const p2 = db.run(
    "INSERT INTO payments(contract_id, amount, due_date, paid_at, status, created_at, updated_at) VALUES (?, 5000, '2099-01-20', '2099-01-20T06:00:00.000Z', 'paid', ?, ?)",
    ids.contracts[1], NOW, NOW
  );
  ids.payments.push(Number(p1.lastInsertRowid), Number(p2.lastInsertRowid));

  const co1 = db.run(
    "INSERT INTO costs(delivery_id, category, amount, occurred_at, note, created_by, created_at) VALUES (?, 'travel', 3000, '2099-01-12', '差旅', 1, ?)",
    ids.deliveries[0], NOW
  );
  const co2 = db.run(
    "INSERT INTO costs(contract_id, category, amount, occurred_at, note, created_by, created_at) VALUES (?, 'material', 2000, '2099-01-16', '物料', 1, ?)",
    ids.contracts[1], NOW
  );
  ids.costs.push(Number(co1.lastInsertRowid), Number(co2.lastInsertRowid));

  const leadDefs = [
    ['direct', 'won'],
    ['agency', 'won'],
    ['direct', 'lost'],
    ['referral', 'new'],
  ];
  for (const [source, stage] of leadDefs) {
    const r = db.run(
      "INSERT INTO leads(title, source, stage, created_by, created_at, updated_at) VALUES (?, ?, ?, 1, '2099-01-08T02:00:00.000Z', '2099-01-08T02:00:00.000Z')",
      'REPORT-TEST-' + STAMP + '-' + source + '-' + stage, source, stage
    );
    ids.leads.push(Number(r.lastInsertRowid));
  }
});

after(async () => {
  db.run('DELETE FROM payments WHERE id > ?', maxPayment);
  db.run('DELETE FROM costs WHERE id > ?', maxCost);
  db.run('DELETE FROM leads WHERE id > ?', maxLead);
  db.run('DELETE FROM contracts WHERE id > ?', maxContract);
  db.run('DELETE FROM deliveries WHERE id > ?', maxDelivery);
  db.run('DELETE FROM clients WHERE id > ?', maxClient);
  db.run('DELETE FROM audit_logs WHERE id > ?', maxAudit);
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

test('S4.2 经营报表：8 指标与手算一致、三维度表、时间范围切换、空态、CSV 一致、仅 owner', async () => {
  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const q = '?range=custom&from=2099-01-01&to=2099-01-31';
  const res = await owner.get('/app/finance/reports' + q);
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.equal(statValue(html, '交付场次'), '2', '场次 = 2');
  assert.equal(statValue(html, '合同数'), '2', '合同数 = 2');
  assert.equal(statValue(html, '合同额'), '¥50,000', '合同额 = 30000 + 20000');
  assert.equal(statValue(html, '回款'), '¥20,000', '回款 = 15000 + 5000');
  assert.equal(statValue(html, '成本'), '¥5,000', '成本 = 3000 + 2000');
  assert.equal(statValue(html, '毛利'), '¥45,000', '毛利 = 50000 - 5000');
  assert.equal(statValue(html, '线索数'), '4', '线索数 = 4');
  assert.equal(statValue(html, '赢单率'), '66.7%', '赢单率 = 2 / (2+1)');

  // 维度表
  assert.ok(html.includes(clientA) && html.includes(clientB), '按客户应出现两个测试客户');
  assert.ok(html.includes('¥27,000'), '客户甲毛利 = 30000 - 3000');
  assert.ok(html.includes('¥18,000'), '客户乙毛利 = 20000 - 2000');
  assert.ok(html.includes('AI 办公提效实战'), '按课程应出现课程 1 标题');
  assert.ok(html.includes('直客') && html.includes('渠道机构') && html.includes('转介绍'), '按渠道应出现线索来源');
  assert.ok(html.includes('50.0%') && html.includes('100.0%'), '渠道赢单率应分别为 50.0% 与 100.0%');

  // CSV 与页面一致
  const csvRes = await owner.get('/app/finance/reports/export.csv' + q);
  assert.equal(csvRes.status, 200);
  assert.ok((csvRes.headers.get('content-type') || '').includes('text/csv'));
  const rawBuf = Buffer.from(await csvRes.arrayBuffer());
  assert.deepEqual([...rawBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 应带 UTF-8 BOM');
  const csv = rawBuf.toString('utf8');
  for (const s of ['交付场次,2', '合同数,2', '合同额,50000', '回款,20000', '成本,5000', '毛利,45000', '线索数,4', '赢单率,66.7%']) {
    assert.ok(csv.includes(s), 'CSV 应包含 ' + s);
  }
  assert.ok(csv.includes(clientA) && csv.includes(clientB), 'CSV 应包含按客户明细');
  assert.ok(csv.includes('按课程') && csv.includes('按渠道（线索来源）'), 'CSV 应包含按课程 / 按渠道块');

  // 切换时间范围（本年 → 不含 2099 数据）；本季 / 本月 都 200
  const yearHtml = await (await owner.get('/app/finance/reports?range=year')).text();
  assert.ok(!yearHtml.includes(clientA), '本年范围不应包含 2099 数据');
  assert.notEqual(statValue(yearHtml, '合同额'), '¥50,000', '切换范围后数字应变化');
  assert.equal((await owner.get('/app/finance/reports?range=quarter')).status, 200);
  assert.equal((await owner.get('/app/finance/reports?range=month')).status, 200);

  // 空数据范围：空态，不显示 0 指标
  const emptyHtml = await (await owner.get('/app/finance/reports?range=custom&from=2098-01-01&to=2098-01-31')).text();
  assert.ok(emptyHtml.includes('该时间范围内暂无经营数据'), '无数据应显示空态');
  assert.ok(!emptyHtml.includes('stat-value'), '空态不应渲染 0 指标卡');
  const csvEmpty = await (await owner.get('/app/finance/reports/export.csv?range=custom&from=2098-01-01&to=2098-01-31')).text();
  assert.ok(csvEmpty.includes('交付场次,0') && !csvEmpty.includes('按客户'), '空数据导出只有指标块为 0');

  // 仅 owner：ops 不可访问
  const ops = new Client();
  assert.equal((await ops.login('ops@example.com', DEMO_PASSWORD)).status, 302);
  assert.equal((await ops.get('/app/finance/reports')).status, 403);
  assert.equal((await ops.get('/app/finance/reports/export.csv')).status, 403);
});
