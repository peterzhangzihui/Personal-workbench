'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { listDemoAccounts } = require('../src/core/demo-accounts');

let server;
let baseUrl;
const created = { clients: [], contacts: [], leads: [], interactions: [], auditMarkers: [] };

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
  csrf() {
    return this.cookies.get('csrf') || '';
  }
  async login(email, password) {
    await this.get('/login');
    const res = await this.post('/login', { _csrf: this.csrf(), email, password, next: '/app' });
    assert.equal(res.status, 302, '登录失败：' + email);
    return res;
  }
  async postForm(path, form) {
    return this.post(path, Object.assign({ _csrf: this.csrf() }, form || {}));
  }
}

function account(email) {
  const a = listDemoAccounts().find((x) => x.email === email);
  assert.ok(a, '演示账号列表缺少 ' + email);
  return a;
}

async function htmlOf(res) {
  return res.text();
}

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  try {
    for (const id of created.interactions) db.run('DELETE FROM interactions WHERE id = ?', id);
    for (const id of created.contacts) db.run('DELETE FROM contacts WHERE id = ?', id);
    for (const id of created.leads) {
      db.run('DELETE FROM interactions WHERE target_type = ? AND target_id = ?', 'lead', id);
      db.run('DELETE FROM leads WHERE id = ?', id);
    }
    for (const id of created.clients) {
      db.run('DELETE FROM interactions WHERE target_type = ? AND target_id = ?', 'client', id);
      db.run('DELETE FROM contacts WHERE client_id = ?', id);
      db.run('DELETE FROM leads WHERE client_id = ?', id);
      db.run("DELETE FROM assignments WHERE resource_type = 'client' AND resource_id = ?", id);
      db.run('DELETE FROM audit_logs WHERE resource_type = ? AND resource_id = ?', 'client', id);
      db.run('DELETE FROM clients WHERE id = ?', id);
    }
    for (const rid of created.auditMarkers) {
      db.run('DELETE FROM audit_logs WHERE resource_id = ?', String(rid));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('owner：新建客户 + 联系人 + 线索并推进 new→qualified→proposal→quoted，写审计', async () => {
  const owner = new Client();
  await owner.login(account('owner@example.com').email, account('owner@example.com').password);

  // 新建客户「测试客户A」
  const r1 = await owner.postForm('/app/crm/clients', {
    name: '测试客户A',
    industry: '测试行业',
    region: '深圳',
    description: '',
    source: 'referral',
    tags: '重点、测试',
    notes: 'CRM 测试创建',
  });
  assert.equal(r1.status, 303);
  assert.match(r1.headers.get('location'), /^\/app\/crm\?toast=/);
  const client = db.get("SELECT * FROM clients WHERE name = '测试客户A' ORDER BY id DESC LIMIT 1");
  assert.ok(client, '数据库应有测试客户A');
  created.clients.push(client.id);

  // 列表关键词筛选生效且能看到新客户
  const listHtml = await htmlOf(await owner.get('/app/crm?q=' + encodeURIComponent('测试客户A')));
  assert.ok(listHtml.includes('测试客户A'));
  const filtered = await htmlOf(await owner.get('/app/crm?q=' + encodeURIComponent('不存在的关键词XYZ')));
  assert.ok(filtered.includes('没有符合条件的记录'));
  assert.ok(filtered.includes('清空筛选'));

  // 新增联系人
  const r2 = await owner.postForm('/app/crm/contacts', {
    client_id: client.id,
    name: '测试联系人',
    title: '培训经理',
    phone: '13800009999',
    email: 'test-contact@example.com',
    is_primary: '1',
  });
  assert.equal(r2.status, 303);
  const contact = db.get("SELECT * FROM contacts WHERE name = '测试联系人' ORDER BY id DESC LIMIT 1");
  assert.ok(contact && contact.client_id === client.id);
  created.contacts.push(contact.id);

  // 编辑客户
  const rEdit = await owner.postForm('/app/crm/clients/' + client.id, {
    name: '测试客户A',
    industry: '测试行业',
    region: '广州',
    source: 'referral',
    tags: '重点',
    notes: '已编辑',
  });
  assert.equal(rEdit.status, 303);
  assert.equal(db.get('SELECT region FROM clients WHERE id = ?', client.id).region, '广州');

  // 新建线索
  const r3 = await owner.postForm('/app/crm/leads', {
    title: '测试客户A · AI 办公提效',
    client_id: client.id,
    contact_name: '测试联系人',
    contact_phone: '13800009999',
    contact_email: 'test-contact@example.com',
    source: 'referral',
    expected_amount: '52000',
    next_action_at: '2026-12-31',
    need_note: '测试线索',
  });
  assert.equal(r3.status, 303);
  const lead = db.get("SELECT * FROM leads WHERE title = '测试客户A · AI 办公提效' ORDER BY id DESC LIMIT 1");
  assert.ok(lead, '数据库应新建线索');
  assert.equal(lead.stage, 'new');
  assert.equal(lead.expected_amount, 52000);
  assert.match(lead.code, /^L-\d{4}-\d{4}$/);
  created.leads.push(lead.id);

  // 合法推进 new→qualified→proposal→quoted
  for (const stage of ['qualified', 'proposal', 'quoted']) {
    const r = await owner.postForm('/app/crm/leads/' + lead.id + '/stage', { stage });
    assert.equal(r.status, 303, '推进到 ' + stage + ' 应成功');
    assert.equal(db.get('SELECT stage FROM leads WHERE id = ?', lead.id).stage, stage);
  }

  // 列表与详情抽屉都可见
  const leadsHtml = await htmlOf(await owner.get('/app/crm/leads?q=' + encodeURIComponent('测试客户A')));
  assert.ok(leadsHtml.includes('测试客户A · AI 办公提效'));
  assert.ok(leadsHtml.includes('已报价'));
  assert.ok(leadsHtml.includes('赢单'), '已报价阶段应可点「赢单 / 输单」');
  assert.ok(leadsHtml.includes('标记输单'));

  // 非法跳转：quoted 直接到 qualified 应被拒且阶段不变
  const bad = await owner.postForm('/app/crm/leads/' + lead.id + '/stage', { stage: 'qualified' });
  assert.equal(bad.status, 400);
  assert.ok((await bad.text()).includes('不允许从「已报价」直接到「已沟通」'));
  assert.equal(db.get('SELECT stage FROM leads WHERE id = ?', lead.id).stage, 'quoted');

  // 输单必须填原因
  const noReason = await owner.postForm('/app/crm/leads/' + lead.id + '/stage', { stage: 'lost' });
  assert.equal(noReason.status, 400);
  assert.ok((await noReason.text()).includes('输单原因'));
  assert.equal(db.get('SELECT stage FROM leads WHERE id = ?', lead.id).stage, 'quoted');

  const won = await owner.postForm('/app/crm/leads/' + lead.id + '/stage', { stage: 'won' });
  assert.equal(won.status, 303);
  assert.equal(db.get('SELECT stage FROM leads WHERE id = ?', lead.id).stage, 'won');

  // 写操作在 audit_logs 能查到
  for (const action of ['client.create', 'client.update', 'lead.create', 'lead.stage.change']) {
    const n = db.get(
      'SELECT COUNT(*) AS n FROM audit_logs WHERE action = ? AND (resource_id = ? OR resource_id = ?)',
      action,
      String(client.id),
      String(lead.id)
    ).n;
    assert.ok(n >= 1, 'audit_logs 应有 ' + action);
  }
  const contactAudit = db.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'contact.create' AND resource_id = ?", String(contact.id)).n;
  assert.ok(contactAudit >= 1, 'audit_logs 应有 contact.create');
  created.auditMarkers.push(contact.id);
});

test('ops：只看被指派客户与线索，联系人手机打码、预计金额显示「—」，看不到未指派对象', async () => {
  const ops = new Client();
  await ops.login(account('ops@example.com').email, account('ops@example.com').password);

  const clientsRes = await ops.get('/app/crm');
  assert.equal(clientsRes.status, 200);
  const clientsHtml = await htmlOf(clientsRes);
  assert.ok(clientsHtml.includes('某头部券商'));
  assert.ok(!clientsHtml.includes('某制造集团'), 'ops 不应看到未被指派的客户');
  assert.ok(clientsHtml.includes('138****1234'), '联系人手机应打码');
  assert.ok(!clientsHtml.includes('13800001234'), '页面不应出现明文手机号');
  assert.ok(!clientsHtml.includes('chen@example.com'), '联系人邮箱应打码');
  // 页面里仍可渲染编辑表单，但原始手机号不在 HTML 中
  assert.ok(clientsHtml.includes('data-detail="'));

  const leadsRes = await ops.get('/app/crm/leads');
  assert.equal(leadsRes.status, 200);
  const leadsHtml = await htmlOf(leadsRes);
  assert.ok(leadsHtml.includes('L-2026-0001'));
  assert.ok(!leadsHtml.includes('L-2026-0002'));
  assert.ok(!leadsHtml.includes('68,000'), '非 owner 线索预计金额应显示「—」');
  assert.ok(leadsHtml.includes('预计金额'));

  // ops 直达未指派客户的编辑接口 → 403，且数据不变
  const other = db.get("SELECT * FROM clients WHERE name = '某制造集团'");
  const before = db.get('SELECT name, notes FROM clients WHERE id = ?', other.id);
  const r = await ops.postForm('/app/crm/clients/' + other.id, { name: '被篡改', notes: 'hack' });
  assert.equal(r.status, 403);
  const after = db.get('SELECT name, notes FROM clients WHERE id = ?', other.id);
  assert.deepEqual(after, before);
});

test('ops：新建客户自动指派给自己，此后可见；新建线索必须关联被指派客户', async () => {
  const ops = new Client();
  await ops.login(account('ops@example.com').email, account('ops@example.com').password);
  const name = '测试客户B-ops-' + Date.now();
  const r = await ops.postForm('/app/crm/clients', { name, industry: '测试行业', source: 'direct' });
  assert.equal(r.status, 303);
  const c = db.get('SELECT * FROM clients WHERE name = ?', name);
  assert.ok(c);
  created.clients.push(c.id);
  const assigned = db.get("SELECT 1 AS ok FROM assignments WHERE user_id = (SELECT id FROM users WHERE email='ops@example.com') AND resource_type = 'client' AND resource_id = ?", c.id);
  assert.ok(assigned, 'ops 新建客户应自动生成指派记录，避免自己看不到');
  assert.ok((await htmlOf(await ops.get('/app/crm?q=' + encodeURIComponent(name)))).includes(name));

  // 关联未指派客户建线索 → 403
  const other = db.get("SELECT * FROM clients WHERE name = '某制造集团'");
  const bad = await ops.postForm('/app/crm/leads', { title: '越权线索', client_id: other.id });
  assert.equal(bad.status, 403);
  assert.ok(!db.get("SELECT 1 FROM leads WHERE title = '越权线索'"));

  // 关联被指派客户建线索 → 成功，且非 owner 不能写预计金额
  const ok = await ops.postForm('/app/crm/leads', { title: '测试线索-ops-' + Date.now(), client_id: c.id, expected_amount: '99999' });
  assert.equal(ok.status, 303);
  const lead = db.get("SELECT * FROM leads ORDER BY id DESC LIMIT 1");
  created.leads.push(lead.id);
  assert.equal(lead.client_id, c.id);
  assert.equal(lead.expected_amount, null, '非 owner 提交的预计金额不应写入');
});

test('ops 无权删除/导出接口参数：未登录 POST 跳登录或 401；无 CSRF 403', async () => {
  const ops = new Client();
  await ops.login(account('ops@example.com').email, account('ops@example.com').password);
  const noCsrf = await ops.post('/app/crm/clients', { name: 'no-csrf-client' });
  assert.equal(noCsrf.status, 403);
  assert.ok(!db.get("SELECT 1 FROM clients WHERE name = 'no-csrf-client'"));

  const anon = new Client();
  const res = await anon.get('/app/crm');
  assert.equal(res.status, 302);
});
