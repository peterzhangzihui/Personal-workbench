'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { maskFields } = require('../src/core/field-policy');
const shareCore = require('../src/core/share');

let server;
let baseUrl;
const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'owner@example.com').toLowerCase();
const OWNER_PASSWORD = process.env.OWNER_INIT_PASSWORD || 'Workbench@2026';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'Demo@1234';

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

function ctxOf(email) {
  const user = db.get('SELECT * FROM users WHERE lower(email) = ?', email);
  const roles = db.all('SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?', user.id).map((r) => r.code);
  const perms = new Set(
    db
      .all('SELECT DISTINCT p.code FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id WHERE ur.user_id = ?', user.id)
      .map((r) => r.code)
  );
  return { user: { id: user.id, name: user.name, email: user.email }, roles, perms, isOwner: roles.includes('owner'), moduleStates: {} };
}

let maxShare = 0;
let maxView = 0;
let maxAudit = 0;
let maxNotif = 0;
let maxEvents = 0;

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  maxShare = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM share_links').n);
  maxView = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM share_views').n);
  maxAudit = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM audit_logs').n);
  maxNotif = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM notifications').n);
  maxEvents = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM events').n);
});

after(async () => {
  db.run('DELETE FROM share_views WHERE id > ?', maxView);
  db.run('DELETE FROM share_links WHERE id > ?', maxShare);
  db.run('DELETE FROM audit_logs WHERE id > ?', maxAudit);
  db.run('DELETE FROM notifications WHERE id > ?', maxNotif);
  db.run('DELETE FROM events WHERE id > ?', maxEvents);
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

test('字段策略按角色生效：ops/editor 敏感字段打码或置空，owner 全量可见', () => {
  const owner = ctxOf(OWNER_EMAIL);
  const ops = ctxOf('ops@example.com');
  const editor = ctxOf('editor@example.com');

  const contact = { phone: '13800001234', email: 'chen@example.com', wechat: 'chen-demo' };
  const opsContact = maskFields(ops, 'contact', contact);
  assert.equal(opsContact.phone, '138****1234');
  assert.equal(opsContact.email, 'c***@example.com');
  assert.equal(opsContact.wechat, '****');

  const lead = { expected_amount: 68000, channel_commission_rate: 0.2, contact_phone: '13800001234', contact_email: 'chen@example.com' };
  const opsLead = maskFields(ops, 'lead', lead);
  assert.equal(opsLead.expected_amount, null);
  assert.equal(opsLead.channel_commission_rate, null);
  assert.equal(opsLead.contact_phone, '138****1234');
  assert.equal(opsLead.contact_email, 'c***@example.com');

  const course = { price_min: 28000, price_max: 38000 };
  assert.equal(maskFields(editor, 'course', course).price_min, null);
  assert.equal(maskFields(editor, 'course', course).price_max, null);
  assert.equal(maskFields(owner, 'course', course).price_min, 28000);

  const delivery = { fee_amount: 68000, notes: '内部备注', review_summary_md: '复盘' };
  const opsDelivery = maskFields(ops, 'delivery', delivery);
  assert.equal(opsDelivery.fee_amount, null);
  assert.equal(opsDelivery.notes, null);
  assert.equal(opsDelivery.review_summary_md, null);

  const contract = { amount: 68000 };
  assert.equal(maskFields(ops, 'contract', contract).amount, null);
  assert.equal(maskFields(owner, 'contract', contract).amount, 68000);

  const inquiry = { phone: '13800001234', email: 'chen@example.com' };
  assert.equal(maskFields(ops, 'inquiry', inquiry).phone, '138****1234');

  // owner 全字段可见
  assert.equal(maskFields(owner, 'contact', contact).phone, '13800001234');
  assert.equal(maskFields(owner, 'lead', lead).expected_amount, 68000);
  assert.equal(maskFields(owner, 'delivery', delivery).fee_amount, 68000);
  assert.equal(maskFields(owner, 'inquiry', inquiry).email, 'chen@example.com');
});

test('页面与公开响应：非 owner 搜不到完整手机号与金额；门户与分享页无敏感 key', async () => {
  const ops = new Client();
  assert.equal((await ops.login('ops@example.com', DEMO_PASSWORD)).status, 302);
  const opsClients = await (await ops.get('/app/crm')).text();
  assert.ok(opsClients.includes('138****1234'), 'ops 看客户：手机应打码为 138****1234');
  assert.ok(!opsClients.includes('13800001234'), 'ops 页面不能出现完整手机号');
  assert.ok(!opsClients.includes('13900005678'), 'ops 页面不能出现其他完整手机号');
  const opsLeads = await (await ops.get('/app/crm/leads')).text();
  assert.ok(!opsLeads.includes('68,000'), 'ops 页面不能出现预计金额');
  assert.ok(!opsLeads.includes('68000'));

  const editor = new Client();
  assert.equal((await editor.login('editor@example.com', DEMO_PASSWORD)).status, 302);
  const editorCourses = await (await editor.get('/app/courses')).text();
  assert.ok(!editorCourses.includes('28,000'), 'editor 看不到报价下限');
  assert.ok(!editorCourses.includes('38,000'), 'editor 看不到报价上限');
  assert.ok(!editorCourses.includes('28000'));
  assert.ok(!editorCourses.includes('38000'));

  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const ownerCourses = await (await owner.get('/app/courses')).text();
  assert.ok(ownerCourses.includes('28,000'), 'owner 应可见报价区间');
  const ownerClients = await (await owner.get('/app/crm')).text();
  assert.ok(ownerClients.includes('13800001234'), 'owner 应可见完整手机号');

  // 门户公开页面白名单字段
  const pubBody = (await (await fetch(baseUrl + '/')).text()) + (await (await fetch(baseUrl + '/courses')).text()) + (await (await fetch(baseUrl + '/cases')).text());
  for (const bad of ['13800001234', '13900005678', 'chen@example.com', '28000', '38000', 'fee_amount', 'channel_commission_rate', 'expected_amount', 'notes']) {
    assert.ok(!pubBody.includes(bad), '门户公开页面不应出现：' + bad);
  }
  // 公开接口 JSON 仅返回必要字段
  const inquiryClient = new Client();
  await inquiryClient.get('/book');
  const apiRes = await fetch(baseUrl + '/api/public/inquiry', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '公开测试', company: '测试公司', phone: '13800001234', privacy_agreed: '1', website: '', message: '需要报价' }),
  });
  const apiJson = await apiRes.json();
  assert.ok(apiRes.status === 201 || apiRes.status === 200, '公开留资接口应成功');
  const apiKeys = Object.keys(apiJson).join(',');
  for (const bad of ['phone', 'email', 'fee_amount', 'commission', 'notes']) {
    assert.ok(!apiKeys.includes(bad), '公开接口响应 JSON 不应包含 key：' + bad);
  }
  // 清理此次留资与线索
  if (apiJson.inquiry_id) {
    const lead = db.get('SELECT id FROM leads WHERE inquiry_id = ?', apiJson.inquiry_id);
    db.run('DELETE FROM leads WHERE inquiry_id = ?', apiJson.inquiry_id);
    db.run('DELETE FROM inquiries WHERE id = ?', apiJson.inquiry_id);
    if (lead) db.run('DELETE FROM audit_logs WHERE resource_type = ? AND resource_id = ?', 'lead', String(lead.id));
  }
  db.run("DELETE FROM notifications WHERE type = 'inquiry' AND title LIKE '%公开测试%'");

  // 分享页只显示该对象白名单字段
  const shareToken = shareCore.createShare(ctxOf(OWNER_EMAIL), {
    resourceType: 'course',
    resourceId: 1,
    watermarkText: '脱敏测试水印',
  });
  const shareHtml = await (await fetch(baseUrl + '/s/' + shareToken)).text();
  for (const bad of ['13800001234', 'fee_amount', 'channel_commission_rate', 'expected_amount', 'notes', '28000', '38000']) {
    assert.ok(!shareHtml.includes(bad), '分享页响应不应出现：' + bad);
  }
  assert.ok(shareHtml.includes('AI 办公提效实战'));
});
