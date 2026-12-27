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

async function logged(email, password) {
  const c = new Client();
  assert.equal((await c.login(email, password)).status, 302);
  return c;
}

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

test('越权专项 A-01/A-02/A-03/A-04/A-05/A-06：直达 URL 一律 403/404，不泄漏内容', async () => {
  // A-01 client 直达 /app/crm
  const client = await logged('client@example.com', DEMO_PASSWORD);
  const clientHome = await (await client.get('/app')).text();
  assert.ok(!clientHome.includes('href="/app/crm"'), 'client 导航不应出现客户与商机');
  const a1 = await client.get('/app/crm');
  assert.equal(a1.status, 403, 'A-01 client 直达 /app/crm 应 403');

  // A-02 student 直达别的场次报告
  const student = await logged('student@example.com', DEMO_PASSWORD);
  const otherDelivery = db.get("SELECT d.id, d.title FROM deliveries d WHERE d.deleted_at IS NULL AND d.id NOT IN (SELECT delivery_id FROM delivery_students WHERE user_id = (SELECT id FROM users WHERE email = 'student@example.com')) LIMIT 1");
  assert.ok(otherDelivery, '应存在学员未参加的场次');
  const a2 = await student.get('/app/deliveries/' + otherDelivery.id + '/report');
  assert.ok([403, 404].includes(a2.status), 'A-02 学员直达其他场次报告应 403');
  assert.ok(!(await a2.text()).includes(otherDelivery.title), 'A-02 响应不应泄漏其他场次标题');

  // A-03 ops 直达财务
  const ops = await logged('ops@example.com', DEMO_PASSWORD);
  for (const p of ['/app/finance', '/app/finance/reports']) {
    const r = await ops.get(p);
    assert.ok([403, 404].includes(r.status), 'A-03 ops 访问 ' + p + ' 应 403/404');
    const h = await r.text();
    assert.ok(!h.includes('HT-2026-001') && !h.includes('68,000'), 'A-03 不得出现合同或金额');
  }

  // A-04 editor 直达管理页
  const editor = await logged('editor@example.com', DEMO_PASSWORD);
  for (const p of ['/admin/modules', '/admin/users', '/admin/audit', '/admin/backup']) {
    assert.equal((await editor.get(p)).status, 403, 'A-04 editor 访问 ' + p + ' 应 403');
  }

  // A-05 未授权账号直达资产下载 URL（未指派、非公开的草稿/内部资产）
  const unassignedAsset = db.get("SELECT a.id FROM assets a WHERE a.deleted_at IS NULL AND a.publish_state != 'public' AND a.id NOT IN (SELECT resource_id FROM assignments WHERE user_id = (SELECT id FROM users WHERE email = 'editor@example.com') AND resource_type = 'asset') LIMIT 1");
  assert.ok(unassignedAsset, '应存在未指派且在内部/草稿态的资产');
  const a5 = await editor.get('/app/assets/' + unassignedAsset.id + '/download');
  assert.equal(a5.status, 403, 'A-05 未授权资产下载应 403');

  // A-06 匿名用 internal 课程 slug 访问门户详情
  const internalCourse = db.get("SELECT slug FROM courses WHERE publish_state = 'internal' AND deleted_at IS NULL LIMIT 1");
  assert.ok(internalCourse, '应存在 internal 课程');
  const a6 = await fetch(baseUrl + '/courses/' + internalCourse.slug);
  assert.equal(a6.status, 404, 'A-06 匿名访问 internal 课程 slug 应 404');
  const draftCase = db.get("SELECT slug FROM cases WHERE publish_state = 'draft' AND deleted_at IS NULL LIMIT 1");
  if (draftCase) assert.equal((await fetch(baseUrl + '/cases/' + draftCase.slug)).status, 404);
});

test('越权专项 A-08/A-09/A-10：管理接口 POST、替换对象 id、缺少 CSRF 均被拒且数据不变', async () => {
  // A-08 ops/editor/client 直接 POST 管理接口
  const moduleStateBefore = db.all('SELECT module_id, state FROM module_states ORDER BY module_id').map((r) => r.module_id + ':' + r.state).join(',');
  const usersBefore = Number(db.get('SELECT COUNT(*) AS n FROM users').n);
  for (const [email, role] of [['ops@example.com', 'ops'], ['editor@example.com', 'editor'], ['client@example.com', 'client']]) {
    const c = await logged(email, DEMO_PASSWORD);
    const home = await (await c.get('/app')).text();
    const csrf = csrfOf(home);
    const r1 = await c.post('/admin/modules/crm/state', { _csrf: csrf, state: 'disabled' });
    assert.equal(r1.status, 403, 'A-08 ' + role + ' POST /admin/modules 应 403');
    const r2 = await c.post('/admin/users/invite', { _csrf: csrf, name: '越权', email: 'hack-' + role + '@example.com', role: 'ops', mode: 'link' });
    assert.equal(r2.status, 403, 'A-08 ' + role + ' POST /admin/users 应 403');
  }
  assert.equal(db.all('SELECT module_id, state FROM module_states ORDER BY module_id').map((r) => r.module_id + ':' + r.state).join(','), moduleStateBefore, '模块状态不得被改');
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM users').n), usersBefore, '不得新增账号');

  // A-09 ops 把对象 id 换成未指派客户 id 提交编辑
  const ops = await logged('ops@example.com', DEMO_PASSWORD);
  const opsCrm = await (await ops.get('/app/crm')).text();
  const opsCsrf = csrfOf(opsCrm);
  const other = db.get(
    "SELECT c.id, c.name, c.notes FROM clients c WHERE c.deleted_at IS NULL AND c.id NOT IN (SELECT resource_id FROM assignments WHERE user_id = (SELECT id FROM users WHERE email = 'ops@example.com') AND resource_type = 'client') LIMIT 1"
  );
  assert.ok(other, '应存在 ops 未被指派的客户');
  const before = db.get('SELECT name, notes FROM clients WHERE id = ?', other.id);
  const a9 = await ops.post('/app/crm/clients/' + other.id, { _csrf: opsCsrf, name: '被篡改', notes: 'hack' });
  assert.equal(a9.status, 403, 'A-09 未指派客户编辑应 403');
  const after = db.get('SELECT name, notes FROM clients WHERE id = ?', other.id);
  assert.equal(after.name, before.name);
  assert.equal(after.notes, before.notes);

  // A-10 任意登录用户无 CSRF 或错误 token 的 POST → 403 数据不变
  const owner = await logged(OWNER_EMAIL, OWNER_PASSWORD);
  const clientsBefore = Number(db.get('SELECT COUNT(*) AS n FROM clients').n);
  const ownerCrm = await (await owner.get('/app/crm')).text();
  const good = csrfOf(ownerCrm);
  const noCsrf = await owner.post('/app/crm/clients', { name: '无CSRF-' + Date.now() });
  assert.equal(noCsrf.status, 403, 'A-10 无 _csrf 应 403');
  const badCsrf = await owner.post('/app/crm/clients', { _csrf: 'deadbeef'.repeat(4), name: '错CSRF-' + Date.now() });
  assert.equal(badCsrf.status, 403, 'A-10 错误 _csrf 应 403');
  assert.ok(!good.startsWith('deadbeef'));
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM clients').n), clientsBefore, 'A-10 数据不得变化');
});
