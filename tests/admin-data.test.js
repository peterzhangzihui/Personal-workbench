'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { listDemoAccounts } = require('../src/core/demo-accounts');

let server;
let baseUrl;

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
  async login(email) {
    const a = listDemoAccounts().find((x) => x.email === email);
    assert.ok(a, '演示账号缺少 ' + email);
    await this.get('/login');
    const res = await this.post('/login', { _csrf: this.csrf(), email, password: a.password, next: '/app' });
    assert.equal(res.status, 302, '登录失败：' + email);
  }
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

test('数据存储页：owner 可看文件路径、表清单与真实记录，敏感列隐藏', async () => {
  const c = new Client();
  await c.login('owner@example.com');

  const modulesHtml = await (await c.get('/admin/modules')).text();
  assert.ok(modulesHtml.includes('href="/admin/data"'), '模块开关页应有「数据存储」标签');
  assert.ok(modulesHtml.includes('<a href="/admin/modules">系统管理</a>'), '模块开关页面包屑应有 系统管理');
  assert.ok(modulesHtml.includes('<span class="crumb-cur" aria-current="page">模块开关</span>'), '模块开关页当前面包屑应为 模块开关');

  const res = await c.get('/admin/data');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('workbench.db'), '应显示数据库文件名');
  assert.ok(html.includes('data\\workbench.db') || html.includes('data/workbench.db'), '应显示数据库完整路径');
  assert.ok(html.includes('clients'), '应列出 clients 表');
  assert.ok(html.includes('交付与排期（M05）'), '应分组展示数据表');
  assert.ok(html.includes('43 张'), '应显示数据表数量');
  assert.ok(html.includes('<a href="/admin/modules">系统管理</a>'), '数据存储页面包屑应显示 系统管理（不再回退为总览）');
  assert.ok(html.includes('<span class="crumb-cur" aria-current="page">数据存储</span>'), '数据存储页面包屑当前页应为 数据存储');
  assert.ok(html.includes('class="nav-item active" href="/admin/modules"'), '数据存储页左侧导航应高亮 系统管理');

  const clientsPage = await c.get('/admin/data?t=clients');
  assert.equal(clientsPage.status, 200);
  const clientsHtml = await clientsPage.text();
  assert.ok(clientsHtml.includes('某头部券商'), '应展示 clients 表真实记录');
  assert.ok(clientsHtml.includes('每页 50 行'));

  const usersHtml = await (await c.get('/admin/data?t=users')).text();
  const hash = db.get('SELECT password_hash FROM users WHERE email = ?', 'owner@example.com').password_hash;
  assert.ok(!usersHtml.includes(hash), '密码哈希不得出现在页面中');
  assert.ok(usersHtml.includes('（已隐藏）'));

  const bad = await c.get('/admin/data?t=no_such_table');
  assert.equal(bad.status, 400);
  assert.ok((await bad.text()).includes('不存在'));
});

test('数据存储页：非 owner 返回 403，未登录跳登录', async () => {
  const ops = new Client();
  await ops.login('ops@example.com');
  const r1 = await ops.get('/admin/data');
  assert.equal(r1.status, 403);

  const anon = new Client();
  const r2 = await anon.get('/admin/data');
  assert.equal(r2.status, 302);
  assert.ok(String(r2.headers.get('location')).startsWith('/login'));
});
