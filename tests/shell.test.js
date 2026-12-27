'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');

let server;
let baseUrl;
let eventsMaxBefore = 0;

const OWNER_EMAIL = process.env.OWNER_EMAIL || 'owner@example.com';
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
  async csrf() {
    await this.get('/login');
    return this.cookies.get('csrf') || '';
  }
  async login(email, password) {
    const token = await this.csrf();
    return this.post('/login', { _csrf: token, email, password, next: '/app' });
  }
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
  db.run('DELETE FROM events WHERE id > ?', eventsMaxBefore);
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

const WORKBENCH_PAGES = [
  ['/app', ['驾驶舱', '今日待办与跟进', '近期场次', '某制造集团']],
  ['/app/crm', ['客户与商机', '某头部券商', '某制造集团']],
  ['/app/crm/leads', ['线索', 'L-2026-0001', '某快消企业 · 高管 AI 战略工作坊']],
  ['/app/courses', ['课程产品库', 'AI 办公提效实战', 'AI 赋能团队管理']],
  ['/app/assets', ['资产库', 'AI 办公提效实战-课件-v3.pptx']],
  ['/app/delivery', ['交付与排期', '某制造集团 · 一线班组长 AI 提效课']],
  ['/app/feedback', ['反馈与效果', '中层管理 AI 赋能工作坊 · 课后反馈']],
  ['/app/marketing', ['内容营销', '为什么一线员工用 AI，先学这 3 件事']],
  ['/app/finance', ['经营财务', 'HT-2026-001']],
  ['/app/knowledge', ['知识库', 'AI 培训需求访谈 8 问']],
  ['/app/portal', ['对外门户（配置）', '让 AI 在企业里真正落地']],
  ['/admin/modules', ['系统管理 · 模块开关', 'M01', 'M11']],
];

test('健康检查返回 ok', async () => {
  const res = await fetch(baseUrl + '/health');
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.db, 'ok');
});

test('未登录访问 /app 跳登录页，匿名访问模块被拒', async () => {
  const c = new Client();
  const r1 = await c.get('/app');
  assert.equal(r1.status, 302);
  assert.match(r1.headers.get('location'), /^\/login\?next=/);
  const r2 = await c.get('/app/courses');
  assert.equal(r2.status, 302);
  const r3 = await c.get('/admin/modules');
  assert.equal(r3.status, 302);
});

test('owner 登录后 11 个模块与系统管理均 200 且有演示数据、导航 11 项、抽屉与禁用写按钮齐全', async () => {
  const c = new Client();
  const login = await c.login(OWNER_EMAIL, OWNER_PASSWORD);
  assert.equal(login.status, 302);
  assert.equal(login.headers.get('location'), '/app');

  for (const [path, expects] of WORKBENCH_PAGES) {
    const res = await c.get(path);
    assert.equal(res.status, 200, path + ' 应返回 200');
    const html = await res.text();
    for (const kw of expects) assert.ok(html.includes(kw), `${path} 应包含「${kw}」`);
    assert.ok(html.includes('id="theme-fab"'), path + ' 应有主题切换按钮');
    assert.ok(html.includes('drawer-root'), path + ' 应有详情抽屉容器');
    if (path !== '/admin/modules') {
      if (['/app/crm', '/app/crm/leads', '/app/courses', '/app/assets', '/app/delivery', '/app/feedback', '/app/finance', '/app/knowledge', '/app/portal'].includes(path)) {
        assert.ok(html.includes('filter-bar'), path + ' 应有筛选条（B1/B2/B3/B5 已接入读写）');
        assert.ok(html.includes('data-detail="'), path + ' 应有可点击的新建/详情触发器');
      } else {
        assert.ok(html.includes('title="下一批接入"'), path + ' 应有禁用态写按钮（尚未接入的模块）');
      }
      const navCount = (html.match(/class="nav-item/g) || []).length;
      assert.equal(navCount, 11, path + ' 左导航应有 11 项');
    }
    if (path !== '/app' && path !== '/admin/modules') {
      assert.ok(html.includes('data-detail="'), path + ' 应有可点开的详情行');
    }
  }
  const admin = await c.get('/admin/modules');
  const adminHtml = await admin.text();
  for (const code of ['M01', 'M02', 'M03', 'M04', 'M05', 'M06', 'M07', 'M08', 'M09', 'M10', 'M11']) {
    assert.ok(adminHtml.includes(code), '/admin/modules 应包含 ' + code);
  }
});

test('门户匿名页面 200 且只出现 public 数据', async () => {
  const c = new Client();
  const home = await c.get('/');
  assert.equal(home.status, 200);
  const homeHtml = await home.text();
  assert.ok(homeHtml.includes('让 AI 在企业里真正落地'));
  assert.ok(homeHtml.includes('张闻川'));

  const courses = await c.get('/courses');
  assert.equal(courses.status, 200);
  const coursesHtml = await courses.text();
  assert.ok(coursesHtml.includes('AI 办公提效实战'));
  assert.ok(coursesHtml.includes('AI 赋能团队管理'));
  assert.ok(!coursesHtml.includes('高管 AI 战略工作坊'), 'internal 课程不应出现在门户');
  assert.ok(!coursesHtml.includes('id="theme-fab"'), '门户外壳不强制主题按钮');

  const detail = await c.get('/courses/ai-office-efficiency');
  assert.equal(detail.status, 200);
  const detailHtml = await detail.text();
  assert.ok(detailHtml.includes('提示词四步法'));
  assert.ok(!detailHtml.includes('price_min'));

  const internalDetail = await c.get('/courses/ai-strategy-exec');
  assert.equal(internalDetail.status, 404, 'internal 课程详情应 404');

  const cases = await c.get('/cases');
  assert.equal(cases.status, 200);
  const casesHtml = await cases.text();
  assert.ok(casesHtml.includes('头部券商：中层管理者 AI 赋能工作坊'));
  assert.ok(casesHtml.includes('制造集团：一线班组长的 AI 办公提效训练营'));

  const caseDetail = await c.get('/cases/broker-ai-workshop');
  assert.equal(caseDetail.status, 200);
  assert.ok((await caseDetail.text()).includes('面临的挑战'));

  const reviews = await c.get('/reviews');
  assert.equal(reviews.status, 200);
  const reviewsHtml = await reviews.text();
  assert.ok(reviewsHtml.includes('AI 实操演示最开脑洞'));
  assert.ok(!reviewsHtml.includes('希望课前多收集'), '未勾选公开 / 待改进的摘选不应出现');

  for (const p of ['/about', '/book']) {
    const res = await c.get(p);
    assert.equal(res.status, 200, p + ' 应返回 200');
  }
});

test('已登录访问 /login 跳 /app；退出后旧会话失效', async () => {
  const c = new Client();
  assert.equal((await c.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const oldSid = c.cookies.get('sid');
  const again = await c.get('/login');
  assert.equal(again.status, 302);
  assert.equal(again.headers.get('location'), '/app');

  const token = c.cookies.get('csrf');
  const lo = await c.post('/logout', { _csrf: token });
  assert.equal(lo.status, 302);
  assert.equal(lo.headers.get('location'), '/login');

  const res = await fetch(baseUrl + '/app', { redirect: 'manual', headers: { cookie: 'sid=' + oldSid } });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location'), /^\/login\?next=/);
});

test('ops 直达经营财务被拒 403，且导航不出现经营财务与系统管理', async () => {
  const ops = new Client();
  assert.equal((await ops.login('ops@example.com', DEMO_PASSWORD)).status, 302);
  const fin = await ops.get('/app/finance');
  assert.equal(fin.status, 403);
  const sys = await ops.get('/admin/modules');
  assert.equal(sys.status, 403);
  const home = await (await ops.get('/app')).text();
  assert.ok(!home.includes('href="/app/finance"'));
  assert.ok(!home.includes('href="/admin/modules"'));
});

test('模块三态开关生效并写审计日志，恢复后数据仍在', async () => {
  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const ops = new Client();
  assert.equal((await ops.login('ops@example.com', DEMO_PASSWORD)).status, 302);

  const before = db.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'module.state.change' AND resource_id = 'knowledge'").n;
  const csrf = owner.cookies.get('csrf');

  try {
    // 无 CSRF 应 403
    const bad = await owner.post('/admin/modules/knowledge/state', { state: 'hidden' });
    assert.equal(bad.status, 403);

    // 隐藏：owner 仍可见，ops 403 且导航不含知识库
    const r1 = await owner.post('/admin/modules/knowledge/state', { _csrf: csrf, state: 'hidden' });
    assert.equal(r1.status, 302);
    assert.equal((await owner.get('/app/knowledge')).status, 200);
    const opsHidden = await ops.get('/app/knowledge');
    assert.equal(opsHidden.status, 403);
    const opsHome = await ops.get('/app');
    const opsHomeHtml = await opsHome.text();
    assert.ok(!opsHomeHtml.includes('href="/app/knowledge"'), 'ops 导航不应出现已隐藏模块');
    assert.ok(!opsHomeHtml.includes('href="/app/finance"'), 'ops 不应看到经营财务');

    // 隐藏经营财务（M08）：owner 仍见且 200，ops 403
    await owner.post('/admin/modules/finance/state', { _csrf: csrf, state: 'hidden' });
    assert.equal((await owner.get('/app/finance')).status, 200);
    assert.ok((await (await owner.get('/app')).text()).includes('href="/app/finance"'), 'owner 导航仍应见隐藏模块');
    assert.equal((await ops.get('/app/finance')).status, 403);

    // 下线：全员 404（含 owner），owner 导航也不见
    const r2 = await owner.post('/admin/modules/knowledge/state', { _csrf: csrf, state: 'disabled' });
    assert.equal(r2.status, 302);
    assert.equal((await owner.get('/app/knowledge')).status, 404);
    assert.ok(!(await (await owner.get('/app')).text()).includes('href="/app/knowledge"'), 'owner 导航不应出现已下线模块');
    assert.equal((await ops.get('/app/knowledge')).status, 404);

    // 系统管理不允许下线
    const rSelf = await owner.post('/admin/modules/system/state', { _csrf: csrf, state: 'disabled' });
    assert.equal(rSelf.status, 302);
    assert.equal((await owner.get('/admin/modules')).status, 200);
    const sysState = db.get("SELECT state FROM module_states WHERE module_id = 'system'").state;
    assert.equal(sysState, 'enabled');

    // 恢复启用：数据仍在
    const r3 = await owner.post('/admin/modules/knowledge/state', { _csrf: csrf, state: 'enabled' });
    assert.equal(r3.status, 302);
    const back = await owner.get('/app/knowledge');
    assert.equal(back.status, 200);
    assert.ok((await back.text()).includes('AI 培训需求访谈 8 问'));
  } finally {
    db.run("UPDATE module_states SET state = 'enabled' WHERE module_id IN ('knowledge', 'finance', 'system')");
  }

  const after = db.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'module.state.change' AND resource_id = 'knowledge'").n;
  assert.ok(Number(after) - Number(before) >= 3, '每次状态切换都应写审计日志');
});

test('未知路径返回 404，未登录渲染错误页', async () => {
  const c = new Client();
  const res = await c.get('/no-such-page');
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.ok(html.includes('404'));
  assert.ok(!html.includes('Error:'), '错误页不应泄露堆栈');
});

test('连续输错密码触发限速（放在最后，避免影响其他用例登录）', async () => {
  const c = new Client();
  const token = await c.csrf();
  let last;
  for (let i = 0; i < 6; i++) {
    last = await c.post('/login', { _csrf: token, email: 'nobody-rate@example.com', password: 'wrong-' + i, next: '/app' });
  }
  assert.equal(last.status, 429);
  assert.ok((await last.text()).includes('尝试次数过多'));
});
