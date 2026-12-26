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
  async login(email, password) {
    await this.get('/login');
    return this.post('/login', { _csrf: this.cookies.get('csrf') || '', email, password, next: '/app' });
  }
}

function navHrefs(html) {
  return [...html.matchAll(/class="nav-item[^"]*" href="([^"]+)"/g)].map((m) => m[1]);
}

async function bodyOf(res) {
  return res.text();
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
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

test('登录页匿名可见演示账号面板：5 个账号、密码、用途与点击填入脚本', async () => {
  const c = new Client();
  const res = await c.get('/login');
  assert.equal(res.status, 200);
  const html = await bodyOf(res);
  for (const email of ['ops@example.com', 'editor@example.com', 'client@example.com', 'student@example.com']) {
    assert.ok(html.includes('data-demo-email="' + email + '"'), '登录页缺少演示账号 ' + email);
  }
  assert.ok(html.includes('演示账号（仅本机开发环境显示'));
  assert.ok(html.includes('data-demo-password='));
  assert.ok(html.includes('权限对比'));
  assert.ok(html.includes('/static/js/login.js'));
  const ownerEmail = (process.env.OWNER_EMAIL || 'owner@example.com').toLowerCase();
  assert.ok(html.includes('data-demo-email="' + ownerEmail + '"'));
});

test('主理人 owner：11 个菜单全开，可进系统管理', async () => {
  const a = account((process.env.OWNER_EMAIL || 'owner@example.com').toLowerCase());
  const c = new Client();
  assert.equal((await c.login(a.email, a.password)).status, 302);
  const home = await bodyOf(await c.get('/app'));
  const nav = navHrefs(home);
  assert.equal(nav.length, 11);
  assert.ok(nav.includes('/app/finance') && nav.includes('/admin/modules'));
  assert.equal((await c.get('/admin/modules')).status, 200);
});

test('运营协作者 ops：只看被指派对象，无财务/系统管理，线索金额隐藏', async () => {
  const a = account('ops@example.com');
  const c = new Client();
  assert.equal((await c.login(a.email, a.password)).status, 302);
  const home = await bodyOf(await c.get('/app'));
  assert.deepEqual(navHrefs(home), [
    '/app', '/app/crm', '/app/courses', '/app/delivery', '/app/feedback', '/app/assets', '/app/knowledge',
  ]);

  const crm = await c.get('/app/crm');
  assert.equal(crm.status, 200);
  const crmHtml = await bodyOf(crm);
  assert.ok(crmHtml.includes('某头部券商'));
  assert.ok(!crmHtml.includes('某制造集团'), 'ops 不应看到未被指派的客户');

  const leads = await c.get('/app/crm/leads');
  assert.equal(leads.status, 200);
  const leadsHtml = await bodyOf(leads);
  assert.ok(leadsHtml.includes('L-2026-0001'));
  assert.ok(!leadsHtml.includes('L-2026-0002'), 'ops 不应看到未被指派客户的线索');
  assert.ok(!leadsHtml.includes('68,000'), '非 owner 线索预计金额应隐藏');

  const assets = await c.get('/app/assets');
  assert.equal(assets.status, 200);
  const assetsHtml = await bodyOf(assets);
  assert.ok(assetsHtml.includes('AI 办公提效实战-课件-v3.pptx'));
  assert.ok(assetsHtml.includes('AI 赋能团队管理-课纲.docx'));
  assert.ok(!assetsHtml.includes('工作坊现场照片-01.jpg'), 'ops 只应看到被指派资产');

  for (const p of ['/app/finance', '/app/marketing', '/app/portal', '/admin/modules']) {
    assert.equal((await c.get(p)).status, 403, 'ops 访问 ' + p + ' 应为 403');
  }
});

test('内容协作者 editor：只看被指派课程与资产，无客户与财务', async () => {
  const a = account('editor@example.com');
  const c = new Client();
  assert.equal((await c.login(a.email, a.password)).status, 302);
  const home = await bodyOf(await c.get('/app'));
  assert.deepEqual(navHrefs(home), ['/app', '/app/courses', '/app/assets', '/app/marketing', '/app/knowledge']);

  const courses = await c.get('/app/courses');
  assert.equal(courses.status, 200);
  const coursesHtml = await bodyOf(courses);
  assert.ok(coursesHtml.includes('AI 办公提效实战'));
  assert.ok(coursesHtml.includes('AI 赋能团队管理'));
  assert.ok(!coursesHtml.includes('高管 AI 战略工作坊'), 'editor 不应看到未被指派的课程');

  const assets = await c.get('/app/assets');
  assert.equal(assets.status, 200);
  const assetsHtml = await bodyOf(assets);
  assert.ok(assetsHtml.includes('AI 办公提效实战-课件-v3.pptx'));
  assert.ok(assetsHtml.includes('AI 赋能团队管理-课纲.docx'));
  assert.ok(!assetsHtml.includes('工作坊现场照片-01.jpg'));

  for (const p of ['/app/crm', '/app/crm/leads', '/app/delivery', '/app/feedback', '/app/finance', '/admin/modules']) {
    assert.equal((await c.get(p)).status, 403, 'editor 访问 ' + p + ' 应为 403');
  }
});

test('客户方对接人 client：只看所属项目场次与已发布反馈、公开内容', async () => {
  const a = account('client@example.com');
  const c = new Client();
  assert.equal((await c.login(a.email, a.password)).status, 302);
  const home = await bodyOf(await c.get('/app'));
  assert.deepEqual(navHrefs(home), ['/app', '/app/courses', '/app/delivery', '/app/feedback', '/app/assets']);

  const delivery = await c.get('/app/delivery');
  assert.equal(delivery.status, 200);
  const deliveryHtml = await bodyOf(delivery);
  assert.ok(deliveryHtml.includes('某头部券商'));
  assert.ok(!deliveryHtml.includes('某制造集团'), 'client 只应看到所属项目场次');

  const feedback = await c.get('/app/feedback');
  assert.equal(feedback.status, 200);
  assert.ok((await bodyOf(feedback)).includes('中层管理 AI 赋能工作坊 · 课后反馈'));

  const assets = await c.get('/app/assets');
  assert.equal(assets.status, 200);
  const assetsHtml = await bodyOf(assets);
  assert.ok(assetsHtml.includes('AI 赋能团队管理-课纲.docx'));
  assert.ok(assetsHtml.includes('工作坊现场照片-01.jpg'));
  assert.ok(!assetsHtml.includes('AI 办公提效实战-课件-v3.pptx'), 'internal 资产不应给客户看');
  assert.ok(!assetsHtml.includes('高管 AI 战略工作坊-介绍链接'), 'draft 资产不应给客户看');

  for (const p of ['/app/crm', '/app/crm/leads', '/app/marketing', '/app/finance', '/app/knowledge', '/admin/modules']) {
    assert.equal((await c.get(p)).status, 403, 'client 访问 ' + p + ' 应为 403');
  }
});

test('学员 student：只看本人参加的场次与公开资料', async () => {
  const a = account('student@example.com');
  const c = new Client();
  assert.equal((await c.login(a.email, a.password)).status, 302);
  const home = await bodyOf(await c.get('/app'));
  assert.deepEqual(navHrefs(home), ['/app', '/app/delivery', '/app/feedback', '/app/assets']);

  const delivery = await c.get('/app/delivery');
  assert.equal(delivery.status, 200);
  const deliveryHtml = await bodyOf(delivery);
  assert.ok(deliveryHtml.includes('某头部券商'));
  assert.ok(!deliveryHtml.includes('某制造集团'), 'student 只应看到本人场次');

  const assets = await c.get('/app/assets');
  assert.equal(assets.status, 200);
  const assetsHtml = await bodyOf(assets);
  assert.ok(assetsHtml.includes('AI 赋能团队管理-课纲.docx'));
  assert.ok(!assetsHtml.includes('AI 办公提效实战-课件-v3.pptx'));

  for (const p of ['/app/crm', '/app/courses', '/app/marketing', '/app/finance', '/app/knowledge', '/admin/modules']) {
    assert.equal((await c.get(p)).status, 403, 'student 访问 ' + p + ' 应为 403');
  }
});
