'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');

let server;
let baseUrl;

const OWNER_EMAIL = process.env.OWNER_EMAIL || 'owner@example.com';
const OWNER_PASSWORD = process.env.OWNER_INIT_PASSWORD || 'Workbench@2026';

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
    const token = this.cookies.get('csrf') || '';
    return this.post('/login', { _csrf: token, email, password, next: '/app' });
  }
}

function kickerOf(html) {
  const m = html.match(/<div class="page-kicker">[\s\S]*?<\/div>/);
  return m ? m[0].replace(/\s+/g, ' ').trim() : '';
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

test('页面头部徽标统一为「模块编号 + 模块名」，同模块子页面与页签切换保持一致', async () => {
  const c = new Client();
  const login = await c.login(OWNER_EMAIL, OWNER_PASSWORD);
  assert.equal(login.status, 302);

  const expects = [
    ['/app', 'M01', '驾驶舱'],
    ['/app/crm', 'M02', '客户与商机'],
    ['/app/crm/leads', 'M02', '客户与商机'],
    ['/app/courses', 'M03', '课程产品库'],
    ['/app/assets', 'M04', '资产库'],
    ['/app/assets/upload', 'M04', '资产库'],
    ['/app/assets/recycle', 'M04', '资产库'],
    ['/app/delivery', 'M05', '交付与排期'],
    ['/app/delivery/calendar', 'M05', '交付与排期'],
    ['/app/feedback', 'M06', '反馈与效果'],
    ['/app/feedback/import', 'M06', '反馈与效果'],
    ['/app/deliveries/1/report', 'M06', '反馈与效果'],
    ['/app/marketing', 'M07', '内容营销'],
    ['/app/finance', 'M08', '经营财务'],
    ['/app/knowledge', 'M09', '知识库'],
    ['/app/portal', 'M10', '对外门户'],
    ['/app/portal/inquiries', 'M10', '对外门户'],
    ['/admin/modules', 'M11', '系统管理'],
    ['/admin/data', 'M11', '系统管理'],
    ['/admin/shares', 'M11', '系统管理'],
  ];

  const systemKickers = new Set();
  for (const [path, code, name] of expects) {
    const res = await c.get(path);
    assert.equal(res.status, 200, path + ' 应返回 200');
    const html = await res.text();
    const k = kickerOf(html);
    assert.ok(k.includes(code), `${path} 徽标应含 ${code}，实际：${k}`);
    assert.ok(k.includes('>' + name + '<'), `${path} 徽标应含模块名「${name}」，实际：${k}`);
    assert.ok(!k.includes('>模块<'), `${path} 徽标不应再出现占位字「模块」`);
    assert.ok(!k.includes('>总览<'), `${path} 徽标不应再出现「总览」`);
    if (path.startsWith('/admin/')) {
      systemKickers.add(k.replace(/<svg[\s\S]*?<\/svg>/, ''));
    }
  }
  assert.equal(systemKickers.size, 1, '系统管理三个页签的徽标应完全一致');
});
