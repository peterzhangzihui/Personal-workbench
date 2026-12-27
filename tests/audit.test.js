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
let maxClient = 0;
let contactBefore = null;

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  maxAudit = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM audit_logs').n);
  maxClient = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM clients').n);
  contactBefore = db.get('SELECT * FROM contacts WHERE id = 1');
});

after(async () => {
  if (contactBefore) {
    db.run(
      'UPDATE contacts SET name = ?, title = ?, phone = ?, email = ?, wechat = ?, is_primary = ?, updated_at = ? WHERE id = ?',
      contactBefore.name, contactBefore.title, contactBefore.phone, contactBefore.email, contactBefore.wechat, contactBefore.is_primary, contactBefore.updated_at, contactBefore.id
    );
  }
  db.run('DROP TRIGGER IF EXISTS test_block_audit');
  db.run('DELETE FROM clients WHERE id > ?', maxClient);
  db.run('DELETE FROM audit_logs WHERE id > ?', maxAudit);
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

test('S3.3 审计日志页：owner 可筛选、分页 50 条、抽屉含改前/改后；非 owner 403', async () => {
  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const res = await owner.get('/admin/audit');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('系统管理 · 审计日志'));
  assert.ok(html.includes('name="resource_type"'), '应有对象类型筛选');
  assert.ok(html.includes('name="from"') && html.includes('name="to"'), '应有日期范围筛选');
  assert.ok(html.includes('第 1 /'), '记录超过 50 条时应有分页');
  const rowCount = (html.match(/<tr data-detail=/g) || []).length;
  assert.equal(rowCount, 50, '每页应最多 50 条');
  assert.ok(html.includes('主理人'), '列表应含操作人姓名');

  // 动作筛选生效
  const filtered = await (await owner.get('/admin/audit?action=client.update')).text();
  assert.ok(filtered.includes('编辑客户'));
  assert.ok(!filtered.includes('创建分享链接'));

  // 非 owner 403
  const ops = new Client();
  assert.equal((await ops.login('ops@example.com', DEMO_PASSWORD)).status, 302);
  assert.equal((await ops.get('/admin/audit')).status, 403);
});

test('S3.3 修改联系人电话留痕改前/改后；审计表写入失败不影响业务保存', async () => {
  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const crmHtml = await (await owner.get('/app/crm')).text();
  const csrf = csrfOf(crmHtml);
  const before = contactBefore;
  const newPhone = '13812349999';
  const upd = await owner.post('/app/crm/contacts/' + before.id, {
    _csrf: csrf,
    name: before.name,
    title: before.title || '',
    phone: newPhone,
    email: before.email || '',
    wechat: before.wechat || '',
    is_primary: before.is_primary ? '1' : '',
  });
  assert.equal(upd.status, 303);
  const row = db.get(
    "SELECT * FROM audit_logs WHERE action = 'contact.update' AND resource_type = 'contact' AND resource_id = ? AND id > ? ORDER BY id DESC LIMIT 1",
    String(before.id),
    maxAudit
  );
  assert.ok(row, '应写入 contact.update 审计记录');
  const b = JSON.parse(row.before_json);
  const a = JSON.parse(row.after_json);
  assert.equal(b.phone, before.phone);
  assert.equal(a.phone, newPhone);
  assert.ok(row.user_id, '应记录操作人');

  const auditHtml = await (await owner.get('/admin/audit?action=contact.update')).text();
  assert.ok(auditHtml.includes('编辑联系人'));
  assert.ok(auditHtml.includes('改前（before）') && auditHtml.includes('改后（after）'), '抽屉详情应展示改前 / 改后');
  assert.ok(auditHtml.includes(before.phone) && auditHtml.includes(newPhone), '应能看到改前 / 改后电话');

  // 人为制造审计写入异常：业务保存仍成功
  db.exec("CREATE TRIGGER test_block_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit down'); END;");
  try {
    const name = '审计异常测试客户-' + STAMP;
    const createRes = await owner.post('/app/crm/clients', { _csrf: csrf, name, industry: '测试', source: 'direct' });
    assert.equal(createRes.status, 303, '审计写入异常时保存接口仍应成功跳转');
    const created = db.get('SELECT id, name FROM clients WHERE name = ?', name);
    assert.ok(created, '客户应已保存');
  } finally {
    db.exec('DROP TRIGGER IF EXISTS test_block_audit');
  }
});
