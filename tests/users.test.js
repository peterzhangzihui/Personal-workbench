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
let maxUser = 0;
let settingsBefore = [];

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  maxAudit = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM audit_logs').n);
  maxUser = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM users').n);
  settingsBefore = db.all('SELECT key FROM settings').map((r) => r.key);
});

after(async () => {
  const newUsers = db.all('SELECT id FROM users WHERE id > ?', maxUser).map((r) => r.id);
  for (const id of newUsers) {
    db.run('DELETE FROM sessions WHERE user_id = ?', id);
    db.run('DELETE FROM user_roles WHERE user_id = ?', id);
    db.run('DELETE FROM assignments WHERE user_id = ?', id);
    db.run('DELETE FROM client_bindings WHERE user_id = ?', id);
    db.run('DELETE FROM delivery_students WHERE user_id = ?', id);
    db.run('DELETE FROM users WHERE id = ?', id);
  }
  db.run('DELETE FROM delivery_students WHERE email LIKE ?', 'inv-' + STAMP + '%');
  const keep = new Set(settingsBefore);
  for (const r of db.all('SELECT key FROM settings')) {
    if (!keep.has(r.key)) db.run('DELETE FROM settings WHERE key = ?', r.key);
  }
  db.run('DELETE FROM audit_logs WHERE id > ?', maxAudit);
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

async function ownerClient() {
  const c = new Client();
  assert.equal((await c.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  return c;
}

async function invite(owner, fields) {
  const page = await owner.get('/admin/users');
  const csrf = csrfOf(await page.text());
  const res = await owner.post('/admin/users/invite', Object.assign({ _csrf: csrf, mode: 'link' }, fields));
  const html = await res.text();
  return { res, html };
}

function tokenFrom(html) {
  const m = /id="invite-result-url"[^>]*value="\/activate\/([a-f0-9]+)"/.exec(html);
  assert.ok(m, '应返回激活链接');
  return m[1];
}

function tempPwdFrom(html) {
  const m = /id="invite-result-pwd"[^>]*value="([^"]+)"/.exec(html);
  assert.ok(m, '应返回临时密码');
  return m[1];
}

test('S3.1 邀请 ops/editor/client/student 四类账号并激活，落地页与菜单符合角色', async () => {
  const owner = await ownerClient();

  // ops
  const opsEmail = `inv-${STAMP}-ops@example.com`;
  let r = await invite(owner, { name: '邀请运营', email: opsEmail, role: 'ops', client_id: '1', delivery_id: '1' });
  assert.equal(r.res.status, 200);
  assert.ok(r.html.includes('激活链接'), '邀请响应应显示激活链接');
  let token = tokenFrom(r.html);
  const actClient = new Client();
  const actGet = await actClient.get('/activate/' + token);
  assert.equal(actGet.status, 200);
  const actHtml = await actGet.text();
  const actCsrf = csrfOf(actHtml);
  const actPost = await actClient.post('/activate/' + token, { _csrf: actCsrf, password: 'Activate@123', confirm_password: 'Activate@123' });
  assert.equal(actPost.status, 200);
  assert.ok((await actPost.text()).includes('账号已激活'));
  const ops = new Client();
  const opsLogin = await ops.login(opsEmail, 'Activate@123');
  assert.equal(opsLogin.status, 302);
  assert.equal(opsLogin.headers.get('location'), '/app');
  const opsHome = await (await ops.get('/app')).text();
  assert.ok(opsHome.includes('运营协作者 · 被指派客户的跟进提醒与被指派场次清单'));
  assert.ok(opsHome.includes('某头部券商'));
  assert.ok(!opsHome.includes('经营财务'));
  const opsCrm = await ops.get('/app/crm');
  assert.equal(opsCrm.status, 200);

  // editor（临时密码方式，首次登录强制改密）
  const editorEmail = `inv-${STAMP}-editor@example.com`;
  r = await invite(owner, { name: '邀请内容', email: editorEmail, role: 'editor', course_id: '1', mode: 'temp' });
  const editorTemp = tempPwdFrom(r.html);
  const editor = new Client();
  const editorLogin = await editor.login(editorEmail, editorTemp);
  assert.equal(editorLogin.status, 302);
  assert.equal(editorLogin.headers.get('location'), '/app/me?must_change=1', '临时密码首次登录应跳强制改密页');
  const blocked = await editor.get('/app/crm');
  assert.equal(blocked.status, 302);
  assert.equal(blocked.headers.get('location'), '/app/me?must_change=1', '未改密前访问工作台应被拦回改密页');
  const meHtml = await (await editor.get('/app/me?must_change=1')).text();
  assert.ok(meHtml.includes('临时密码'), '改密页应有强制改密提示');
  const meCsrf = csrfOf(meHtml);
  const pwRes = await editor.post('/app/me/password', {
    _csrf: meCsrf,
    current_password: editorTemp,
    new_password: 'NewPass@2026',
    confirm_password: 'NewPass@2026',
  });
  assert.equal(pwRes.status, 303);
  const editorHome = await (await editor.get('/app')).text();
  assert.ok(editorHome.includes('我的任务 · 被指派的课程与资产'));
  assert.ok(editorHome.includes('AI 办公提效实战'));

  // client 绑定客户 1
  const clientEmail = `inv-${STAMP}-client@example.com`;
  r = await invite(owner, { name: '邀请客户', email: clientEmail, role: 'client', client_id: '1' });
  token = tokenFrom(r.html);
  const cAct = new Client();
  const cActHtml = await (await cAct.get('/activate/' + token)).text();
  assert.equal((await cAct.post('/activate/' + token, { _csrf: csrfOf(cActHtml), password: 'Activate@123', confirm_password: 'Activate@123' })).status, 200);
  const client = new Client();
  assert.equal((await client.login(clientEmail, 'Activate@123')).status, 302);
  const clientHome = await (await client.get('/app')).text();
  assert.ok(clientHome.includes('项目概览 · 本项目场次进度与已发布的反馈摘要'));
  let clientDelivery = await (await client.get('/app/delivery')).text();
  assert.ok(clientDelivery.includes('某头部券商'), 'client 应看到绑定的客户 1 场次');
  assert.ok(!clientDelivery.includes('某制造集团'), 'client 不应看到未绑定的客户 2 场次');

  // 改绑客户 2：立即只看到客户 2
  const usersHtml = await (await owner.get('/admin/users')).text();
  assert.ok(usersHtml.includes(clientEmail));
  const clientUserId = Number(db.get('SELECT id FROM users WHERE email = ?', clientEmail).id);
  const assignRes = await owner.post('/admin/users/' + clientUserId + '/assign', { _csrf: csrfOf(usersHtml), resource: 'client:2' });
  assert.equal(assignRes.status, 303);
  clientDelivery = await (await client.get('/app/delivery')).text();
  assert.ok(clientDelivery.includes('某制造集团'), '改绑后应只看到客户 2 场次');
  assert.ok(!clientDelivery.includes('某头部券商'), '改绑后不再看到客户 1 场次');
  assert.equal(db.all('SELECT client_id FROM client_bindings WHERE user_id = ?', clientUserId).length, 1, '客户方对接人只保留一个绑定');

  // student 关联场次 1
  const stuEmail = `inv-${STAMP}-student@example.com`;
  r = await invite(owner, { name: '邀请学员', email: stuEmail, role: 'student', delivery_id: '1' });
  token = tokenFrom(r.html);
  const sAct = new Client();
  const sActHtml = await (await sAct.get('/activate/' + token)).text();
  assert.equal((await sAct.post('/activate/' + token, { _csrf: csrfOf(sActHtml), password: 'Activate@123', confirm_password: 'Activate@123' })).status, 200);
  const stu = new Client();
  assert.equal((await stu.login(stuEmail, 'Activate@123')).status, 302);
  const stuHome = await (await stu.get('/app')).text();
  assert.ok(stuHome.includes('我的场次 · 本人参加场次的时间地点'));
  const stuDelivery = await (await stu.get('/app/delivery')).text();
  assert.ok(stuDelivery.includes('某头部券商'), '学员应看到本人场次');
  assert.ok(!stuDelivery.includes('某制造集团'), '学员不应看到其他场次');
  const stuRow = db.get('SELECT user_id FROM delivery_students WHERE delivery_id = 1 AND lower(email) = ?', stuEmail);
  assert.ok(stuRow && stuRow.user_id === Number(db.get('SELECT id FROM users WHERE email = ?', stuEmail).id), '激活后应回填 delivery_students.user_id');

  // 停用：下一次请求跳登录
  const opsUserId = Number(db.get('SELECT id FROM users WHERE email = ?', opsEmail).id);
  const adminHtml = await (await owner.get('/admin/users')).text();
  const dis = await owner.post('/admin/users/' + opsUserId + '/status', { _csrf: csrfOf(adminHtml), status: 'disabled' });
  assert.equal(dis.status, 303);
  const afterDisable = await ops.get('/app');
  assert.equal(afterDisable.status, 302);
  assert.match(afterDisable.headers.get('location'), /^\/login/);
  assert.equal(db.all('SELECT sid FROM sessions WHERE user_id = ?', opsUserId).length, 0, '停用应清空会话');
  const loginDisabled = await ops.login(opsEmail, 'Activate@123');
  assert.equal(loginDisabled.status, 200);
  assert.ok((await loginDisabled.text()).includes('账号已停用'));

  // 重置密码：旧密码失效，新临时密码可登录并强制改密
  const adminHtml2 = await (await owner.get('/admin/users')).text();
  const reset = await owner.post('/admin/users/' + clientUserId + '/reset-password', { _csrf: csrfOf(adminHtml2) });
  assert.equal(reset.status, 200);
  const newTemp = tempPwdFrom(await reset.text());
  assert.notEqual(newTemp, 'Activate@123');
  const oldLogin = await new Client().login(clientEmail, 'Activate@123');
  assert.equal(oldLogin.status, 200);
  assert.ok((await oldLogin.text()).includes('邮箱或密码不正确'));
  const newLogin = await new Client().login(clientEmail, newTemp);
  assert.equal(newLogin.status, 302);
  assert.equal(newLogin.headers.get('location'), '/app/me?must_change=1');

  // 审计留痕
  const actions = db.all('SELECT DISTINCT action FROM audit_logs WHERE id > ?', maxAudit).map((x) => x.action);
  for (const a of ['user.invite', 'user.activate', 'user.disable', 'user.password.reset', 'user.bind.add']) {
    assert.ok(actions.includes(a), '审计应包含 ' + a);
  }
});
