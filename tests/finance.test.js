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
const PAST = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10);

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

function csrfOf(html) {
  const m = /name="_csrf" value="([^"]+)"/.exec(html);
  return m ? m[1] : '';
}

let maxAudit = 0;
let maxContract = 0;
let maxPayment = 0;
let maxCost = 0;
let maxDelivery = 0;
let tempDeliveryId = 0;
let opsAssigned = false;

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  maxAudit = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM audit_logs').n);
  maxContract = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM contracts').n);
  maxPayment = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM payments').n);
  maxCost = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM costs').n);
  maxDelivery = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM deliveries').n);
});

after(async () => {
  db.run('DELETE FROM payments WHERE id > ?', maxPayment);
  db.run('DELETE FROM costs WHERE id > ?', maxCost);
  if (tempDeliveryId) {
    db.run('DELETE FROM contract_deliveries WHERE delivery_id = ?', tempDeliveryId);
    db.run('DELETE FROM assignments WHERE resource_type = ? AND resource_id = ?', 'delivery', String(tempDeliveryId));
    db.run('DELETE FROM deliveries WHERE id = ?', tempDeliveryId);
  }
  db.run('DELETE FROM contract_deliveries WHERE contract_id > ?', maxContract);
  db.run('DELETE FROM contracts WHERE id > ?', maxContract);
  db.run('DELETE FROM audit_logs WHERE id > ?', maxAudit);
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

test('S4.1 合同 → 回款 → 成本 → 场次毛利；逾期；结清后改金额被拒；ops 无入口且 403', async () => {
  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const finHtml = await (await owner.get('/app/finance')).text();
  assert.ok(finHtml.includes('经营财务'));
  assert.ok(finHtml.includes('HT-2026-001'), '合同列表应显示演示合同');
  assert.ok(finHtml.includes('/app/finance/payments') && finHtml.includes('/app/finance/costs') && finHtml.includes('/app/finance/reports'), '应有 合同/回款/成本/报表 页签');
  const csrf = csrfOf(finHtml);

  // 新建合同（草稿）
  const cRes = await owner.post('/app/finance/contracts', {
    _csrf: csrf,
    title: '毛利校验合同-' + STAMP,
    client_id: '1',
    amount: '10000',
    tax_rate: '6',
    sign_date: '2026-12-20',
    note: '自动化测试合同',
  });
  assert.equal(cRes.status, 303, '新建合同应 303，实际 ' + cRes.status);
  const ct = db.get('SELECT * FROM contracts WHERE title = ?', '毛利校验合同-' + STAMP);
  assert.ok(ct, '应新增合同');
  assert.equal(ct.status, 'draft');
  assert.match(ct.no, /^HT-\d{4}-\d{3}$/, '合同号格式 HT-YYYY-###');
  assert.equal(Number(ct.amount), 10000);
  assert.ok(Math.abs(Number(ct.tax_rate) - 0.06) < 1e-9, '税率 6% 应落库为 0.06');

  // 状态机：草稿不能直接结清
  let r = await owner.post('/app/finance/contracts/' + ct.id + '/status', { _csrf: csrf, status: 'settled' });
  assert.equal(r.status, 400);
  assert.ok((await r.text()).includes('只能按「草稿 → 已签 → 已结清」顺序推进'));
  assert.equal(db.get('SELECT status FROM contracts WHERE id = ?', ct.id).status, 'draft');

  // 草稿 → 已签
  r = await owner.post('/app/finance/contracts/' + ct.id + '/status', { _csrf: csrf, status: 'signed' });
  assert.equal(r.status, 303);
  assert.equal(db.get('SELECT status FROM contracts WHERE id = ?', ct.id).status, 'signed');

  // 造一个临时场次并关联到合同
  const ins = db.run("INSERT INTO deliveries(title, client_id, status, created_by) VALUES (?, 1, 'planned', 1)", '毛利校验场次-' + STAMP);
  tempDeliveryId = Number(ins.lastInsertRowid);
  r = await owner.post('/app/finance/contracts/' + ct.id + '/deliveries', { _csrf: csrf, delivery_id: String(tempDeliveryId) });
  assert.equal(r.status, 303, '关联场次应 303');
  assert.ok(db.get('SELECT 1 AS x FROM contract_deliveries WHERE contract_id = ? AND delivery_id = ?', ct.id, tempDeliveryId));
  // 重复关联被拒
  r = await owner.post('/app/finance/contracts/' + ct.id + '/deliveries', { _csrf: csrf, delivery_id: String(tempDeliveryId) });
  assert.equal(r.status, 400);
  assert.ok((await r.text()).includes('已关联'));

  // 登记回款：先登记一笔已过期未回款 → 自动显示「逾期」
  r = await owner.post('/app/finance/contracts/' + ct.id + '/payments', {
    _csrf: csrf,
    amount: '10000',
    due_date: PAST,
    status: 'pending',
    invoice_no: 'INV-FIN-' + STAMP,
    note: '尾款',
  });
  assert.equal(r.status, 303, '登记回款应 303');
  const pay = db.get('SELECT * FROM payments WHERE contract_id = ? ORDER BY id DESC LIMIT 1', ct.id);
  assert.ok(pay && pay.status === 'pending' && pay.paid_at === null);
  let payHtml = await (await owner.get('/app/finance/payments')).text();
  assert.ok(payHtml.includes('INV-FIN-' + STAMP), '回款列表应显示刚登记的回款');
  assert.ok(payHtml.includes('逾期'), '过到期日未回款应显示「逾期」');

  // 标记已回款
  r = await owner.post('/app/finance/payments/' + pay.id + '/paid', { _csrf: csrf });
  assert.equal(r.status, 303);
  const paidRow = db.get('SELECT * FROM payments WHERE id = ?', pay.id);
  assert.equal(paidRow.status, 'paid');
  assert.ok(paidRow.paid_at, '标记已回款应写 paid_at');
  assert.ok(db.get("SELECT 1 AS x FROM audit_logs WHERE action = 'payment.paid' AND resource_id = ? AND id > ?", String(pay.id), maxAudit), '应写 payment.paid 审计');
  // 重复标记被拒
  r = await owner.post('/app/finance/payments/' + pay.id + '/paid', { _csrf: csrf });
  assert.equal(r.status, 400);

  // 录入 2 笔有效成本 + 1 笔随后删除
  r = await owner.post('/app/finance/costs', { _csrf: csrf, delivery_id: String(tempDeliveryId), category: 'travel', amount: '1200', occurred_at: '2026-12-21', note: '高铁' });
  assert.equal(r.status, 303);
  r = await owner.post('/app/finance/costs', { _csrf: csrf, contract_id: String(ct.id), category: 'material', amount: '800', occurred_at: '2026-12-22', note: '物料' });
  assert.equal(r.status, 303);
  // 不关联场次/合同被拒
  r = await owner.post('/app/finance/costs', { _csrf: csrf, category: 'other', amount: '100' });
  assert.equal(r.status, 400);
  assert.ok((await r.text()).includes('需关联一个场次或一份合同'));
  // 第三笔成本录入后软删除
  r = await owner.post('/app/finance/costs', { _csrf: csrf, delivery_id: String(tempDeliveryId), category: 'other', amount: '100', occurred_at: '2026-12-22', note: '待删' });
  assert.equal(r.status, 303);
  const costDel = db.get('SELECT * FROM costs WHERE delivery_id = ? AND note = ? ORDER BY id DESC LIMIT 1', tempDeliveryId, '待删');
  r = await owner.post('/app/finance/costs/' + costDel.id + '/delete', { _csrf: csrf });
  assert.equal(r.status, 303);
  assert.ok(db.get('SELECT deleted_at FROM costs WHERE id = ?', costDel.id).deleted_at, '删除应为软删除');

  // 合同毛利 = 10000 - (1200 + 800)
  const afterHtml = await (await owner.get('/app/finance')).text();
  assert.ok(afterHtml.includes('¥2,000'), '合同行应显示成本合计 ¥2,000');
  assert.ok(afterHtml.includes('¥8,000'), '合同行应显示毛利 ¥8,000');
  const costsHtml = await (await owner.get('/app/finance/costs')).text();
  assert.ok(costsHtml.includes('高铁') && costsHtml.includes('物料'), '成本页应列出新录入成本');

  // 场次详情（owner）：财务区块含 合同金额 / 成本合计 / 毛利
  const delOwner = await (await owner.get('/app/delivery')).text();
  assert.ok(delOwner.includes('财务（仅主理人可见）'), '场次详情应有财务区块');
  assert.ok(delOwner.includes('合同金额合计：¥10,000'), '场次财务应显示合同金额合计');
  assert.ok(delOwner.includes('成本合计：¥2,000'), '场次财务应显示成本合计');
  assert.ok(delOwner.includes('毛利：¥8,000'), '场次财务应显示毛利');

  // 给 ops 指派该临时场次后，ops 能看到场次但看不到财务区块
  db.run("INSERT INTO assignments(user_id, resource_type, resource_id) VALUES (2, 'delivery', ?)", String(tempDeliveryId));
  opsAssigned = true;
  const ops = new Client();
  assert.equal((await ops.login('ops@example.com', DEMO_PASSWORD)).status, 302);
  const delOps = await (await ops.get('/app/delivery')).text();
  assert.ok(delOps.includes('毛利校验场次-' + STAMP), 'ops 应看到被指派场次');
  assert.ok(!delOps.includes('财务（仅主理人可见）'), 'ops 不应看到财务区块');

  // ops 无 M08 入口且直达 403；写接口 403 数据不变
  const opsHome = await (await ops.get('/app')).text();
  assert.ok(!opsHome.includes('href="/app/finance"'), 'ops 导航不应出现经营财务');
  for (const p of ['/app/finance', '/app/finance/payments', '/app/finance/costs', '/app/finance/reports']) {
    assert.equal((await ops.get(p)).status, 403, 'ops 直达 ' + p + ' 应 403');
  }
  const opsCsrf = csrfOf(opsHome);
  const beforeContracts = Number(db.get('SELECT COUNT(*) AS n FROM contracts').n);
  r = await ops.post('/app/finance/contracts', { _csrf: opsCsrf, title: '越权合同', client_id: '1', amount: '1' });
  assert.equal(r.status, 403);
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM contracts').n), beforeContracts, 'ops 越权新建不得入库');

  // 结清：signed → settled；结清后改金额被拒并提示
  r = await owner.post('/app/finance/contracts/' + ct.id + '/status', { _csrf: csrf, status: 'settled' });
  assert.equal(r.status, 303);
  assert.equal(db.get('SELECT status FROM contracts WHERE id = ?', ct.id).status, 'settled');
  r = await owner.post('/app/finance/contracts/' + ct.id, {
    _csrf: csrf,
    title: '毛利校验合同-' + STAMP,
    client_id: '1',
    amount: '20000',
    tax_rate: '6',
    sign_date: '2026-12-20',
    note: '尝试改金额',
  });
  assert.equal(r.status, 400, '结清后改金额应被拒');
  assert.ok((await r.text()).includes('合同已结清，金额不可再修改'));
  assert.equal(Number(db.get('SELECT amount FROM contracts WHERE id = ?', ct.id).amount), 10000, '金额不得被改');
  // 结清后不改金额、只改标题允许
  r = await owner.post('/app/finance/contracts/' + ct.id, {
    _csrf: csrf,
    title: '毛利校验合同-已改-' + STAMP,
    client_id: '1',
    amount: '10000',
    tax_rate: '6',
    sign_date: '2026-12-20',
    note: '仅改标题',
  });
  assert.equal(r.status, 303, '结清后仅改标题应允许');
  assert.equal(db.get('SELECT title FROM contracts WHERE id = ?', ct.id).title, '毛利校验合同-已改-' + STAMP);
});
