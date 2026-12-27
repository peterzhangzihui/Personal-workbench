'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { hashPassword } = require('../src/core/auth');
const { listDemoAccounts } = require('../src/core/demo-accounts');

let server;
let baseUrl;
let eventsMaxBefore = 0;
const tempUserIds = [];
const tempNotifIds = [];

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
    return this.post('/login', { _csrf: this.csrf(), email, password, next: '/app' });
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

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  eventsMaxBefore = Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM events').m);
});

after(async () => {
  try {
    for (const id of tempNotifIds) db.run('DELETE FROM notifications WHERE id = ?', id);
    for (const id of tempUserIds) {
      db.run('DELETE FROM sessions WHERE user_id = ?', id);
      db.run('DELETE FROM notifications WHERE user_id = ?', id);
      db.run('DELETE FROM user_roles WHERE user_id = ?', id);
      db.run("DELETE FROM audit_logs WHERE resource_type = 'user' AND resource_id = ?", String(id));
      db.run('DELETE FROM users WHERE id = ?', id);
    }
    db.run('DELETE FROM events WHERE id > ?', eventsMaxBefore);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('改密：错误当前密码 / 弱密码 / 不一致均被拒；成功后旧密码不可登录、新密码可登录、旧会话失效', async () => {
  const email = 'pw-test-' + Date.now() + '@example.com';
  const oldPw = 'OldPass@123';
  const newPw = 'NewPass@456';
  const ins = db.run("INSERT INTO users(name, email, password_hash, is_owner, status) VALUES (?, ?, ?, 0, 'active')", '改密测试员', email, hashPassword(oldPw));
  const uid = Number(ins.lastInsertRowid);
  tempUserIds.push(uid);

  const c1 = new Client();
  assert.equal((await c1.login(email, oldPw)).status, 302);
  const c2 = new Client();
  assert.equal((await c2.login(email, oldPw)).status, 302);
  const c2Sid = c2.cookies.get('sid');

  const page = await c1.get('/app/me');
  assert.equal(page.status, 200);
  const pageHtml = await page.text();
  assert.ok(pageHtml.includes('个人设置'));
  assert.ok(pageHtml.includes('修改密码'));

  const wrongCur = await c1.postForm('/app/me/password', { current_password: 'Wrong@123', new_password: newPw, confirm_password: newPw });
  assert.equal(wrongCur.status, 400);
  assert.ok((await wrongCur.text()).includes('当前密码不正确'));

  const weak = await c1.postForm('/app/me/password', { current_password: oldPw, new_password: 'abcdefgh', confirm_password: 'abcdefgh' });
  assert.equal(weak.status, 400);
  assert.ok((await weak.text()).includes('同时包含字母和数字'));

  const mismatch = await c1.postForm('/app/me/password', { current_password: oldPw, new_password: newPw, confirm_password: 'Other@789' });
  assert.equal(mismatch.status, 400);
  assert.ok((await mismatch.text()).includes('不一致'));

  // 无 CSRF 被拒
  const noCsrf = await c1.post('/app/me/password', { current_password: oldPw, new_password: newPw, confirm_password: newPw });
  assert.equal(noCsrf.status, 403);
  assert.ok(db.get('SELECT password_hash FROM users WHERE id = ?', uid).password_hash !== '');

  const ok = await c1.postForm('/app/me/password', { current_password: oldPw, new_password: newPw, confirm_password: newPw });
  assert.equal(ok.status, 303);
  assert.match(ok.headers.get('location'), /^\/app\/me\?toast=/);

  // 当前会话仍有效
  assert.equal((await c1.get('/app/me')).status, 200);
  // 另一台设备（旧会话）失效
  assert.equal((await c2.get('/app/me')).status, 302);
  const oldSidCheck = await fetch(baseUrl + '/app', { redirect: 'manual', headers: { cookie: 'sid=' + c2Sid } });
  assert.equal(oldSidCheck.status, 302);
  // 旧密码不可登录，新密码可登录
  const oldLogin = new Client();
  const failRes = await oldLogin.login(email, oldPw);
  assert.notEqual(failRes.status, 302, '旧密码应不可登录');
  const newLogin = new Client();
  const okRes = await newLogin.login(email, newPw);
  assert.equal(okRes.status, 302);
  // 审计
  const auditN = db.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'user.password.change' AND resource_id = ?", String(uid)).n;
  assert.equal(auditN, 1);
});

test('顶部全局条：面包屑、搜索、铃铛、身份徽标与头像菜单；通知可标记已读', async () => {
  const email = 'topbar-test-' + Date.now() + '@example.com';
  const pw = 'Topbar@123';
  const ins = db.run("INSERT INTO users(name, email, password_hash, is_owner, status) VALUES (?, ?, ?, 0, 'active')", '顶栏测试员', email, hashPassword(pw));
  const uid = Number(ins.lastInsertRowid);
  tempUserIds.push(uid);
  const role = db.get("SELECT id FROM roles WHERE code = 'ops'");
  db.run('INSERT OR IGNORE INTO user_roles(user_id, role_id) VALUES (?, ?)', uid, role.id);

  const n1 = db.run("INSERT INTO notifications(user_id, type, title, body, link) VALUES (?, 'info', '测试通知一', '正文一', '/app/crm')", uid).lastInsertRowid;
  const n2 = db.run("INSERT INTO notifications(user_id, type, title, body, link) VALUES (?, 'info', '测试通知二', '正文二', '/app/crm/leads')", uid).lastInsertRowid;
  tempNotifIds.push(n1, n2);

  const c = new Client();
  assert.equal((await c.login(email, pw)).status, 302);
  const home = await c.get('/app');
  const html = await home.text();
  assert.ok(html.includes('class="topbar"'), '应有吸顶顶部全局条');
  assert.ok(html.includes('class="crumbs"'), '应有面包屑');
  assert.ok(html.includes('data-cmdk-open'), '应有全局搜索入口');
  assert.ok(html.includes('Ctrl K'));
  assert.ok(html.includes('data-pop-toggle="notif-menu"'), '应有通知铃铛');
  assert.ok(html.includes('测试通知一'), '铃铛下拉应列出通知');
  assert.ok(html.includes('运营协作者 · 仅被指派对象'), '应有身份徽标（角色 + 数据范围）');
  assert.ok(html.includes('data-pop-toggle="user-menu"'), '应有头像菜单');
  assert.ok(html.includes('href="/app/me"'), '头像菜单应有个人设置入口');
  assert.ok(html.includes('id="cmdk"'), '应有搜索命令面板');

  // 列表页显示面包屑当前页
  const crm = await c.get('/app/crm');
  assert.ok((await crm.text()).includes('crumb-cur'));

  // 点击通知：标已读并跳转对应链接
  const open1 = await c.postForm('/app/notifications/' + n1 + '/open', { _back: '/app' });
  assert.equal(open1.status, 303);
  assert.equal(open1.headers.get('location'), '/app/crm');
  assert.ok(db.get('SELECT read_at FROM notifications WHERE id = ?', n1).read_at);

  // 全部已读
  const all = await c.postForm('/app/notifications/read-all', { _back: '/app' });
  assert.equal(all.status, 303);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', uid).n, 0);

  // 他人通知不可操作（不会标记）
  const other = db.run("INSERT INTO notifications(user_id, type, title) VALUES (?, 'info', 'owner-notif-guard')", db.get('SELECT id FROM users WHERE is_owner = 1').id).lastInsertRowid;
  tempNotifIds.push(other);
  const hijack = await c.postForm('/app/notifications/' + other + '/open', { _back: '/app' });
  assert.equal(hijack.status, 303);
  assert.equal(db.get('SELECT read_at FROM notifications WHERE id = ?', other).read_at, null);
});

test('全局搜索 /app/search：按权限点、模块与数据范围裁剪，最多 5 条/组', async () => {
  const owner = new Client();
  await owner.login(account('owner@example.com').email, account('owner@example.com').password);
  const res = await owner.get('/app/search?q=' + encodeURIComponent('券商'));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  const types = data.groups.map((g) => g.key);
  assert.ok(types.includes('clients'), 'owner 应搜到客户');
  assert.ok(types.includes('leads'), 'owner 应搜到线索');
  const clients = data.groups.find((g) => g.key === 'clients');
  assert.ok(clients.items.some((it) => it.title === '某头部券商'));
  assert.ok(clients.items.length <= 5);

  // 联系人按姓名 / 职务 / 手机 / 邮箱搜索（仅 owner 可搜手机号）
  const contactData = await (await owner.get('/app/search?q=' + encodeURIComponent('陈女士'))).json();
  const contactGroup = contactData.groups.find((g) => g.key === 'contacts');
  assert.ok(contactGroup && contactGroup.items.some((it) => it.title.includes('陈女士')), 'owner 应搜到联系人');

  // ops：搜不到未指派客户；无 finance 组
  const ops = new Client();
  await ops.login(account('ops@example.com').email, account('ops@example.com').password);
  const opsData = await (await ops.get('/app/search?q=' + encodeURIComponent('制造'))).json();
  const opsClients = opsData.groups.find((g) => g.key === 'clients');
  assert.ok(!opsClients || !opsClients.items.some((it) => it.title === '某制造集团'), 'ops 不应搜到未指派客户');
  // ops 搜索联系人手机号不应命中
  const opsPhone = await (await ops.get('/app/search?q=' + encodeURIComponent('13800001234'))).json();
  const opsContacts = opsPhone.groups.find((g) => g.key === 'contacts');
  assert.ok(!opsContacts || opsContacts.items.length === 0, 'ops 不能通过搜索手机号侧信道探测联系人');

  // editor：无 crm 组，搜"高管"不应出现未指派课程
  const editor = new Client();
  await editor.login(account('editor@example.com').email, account('editor@example.com').password);
  const edData = await (await editor.get('/app/search?q=' + encodeURIComponent('高管'))).json();
  assert.ok(!edData.groups.some((g) => g.key === 'clients' || g.key === 'leads' || g.key === 'contacts'), 'editor 不应搜到 CRM 对象');
  const edCourses = edData.groups.find((g) => g.key === 'courses');
  assert.ok(!edCourses || !edCourses.items.some((it) => it.title.includes('高管 AI 战略工作坊')), 'editor 不应搜到未指派课程');

  // 空关键词返回空组
  const empty = await (await owner.get('/app/search?q=')).json();
  assert.deepEqual(empty.groups, []);
});
