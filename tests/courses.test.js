'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { listDemoAccounts } = require('../src/core/demo-accounts');

let server;
let baseUrl;
const createdCourses = [];
const createdAuditIds = [];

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

function decodeFlash(location) {
  const sp = new URL(location, 'http://x');
  return { toast: sp.searchParams.get('toast') || '', err: sp.searchParams.get('err') || '' };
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
    for (const id of createdCourses) {
      db.run('DELETE FROM course_versions WHERE course_id = ?', id);
      db.run("DELETE FROM audit_logs WHERE resource_type IN ('course', 'course_version') AND (resource_id = ? OR resource_id IN (SELECT CAST(id AS TEXT) FROM course_versions WHERE course_id = ?))", String(id), id);
      db.run("DELETE FROM audit_logs WHERE resource_type = 'course' AND resource_id = ?", String(id));
      db.run('DELETE FROM courses WHERE id = ?', id);
    }
    for (const aid of createdAuditIds) db.run('DELETE FROM audit_logs WHERE id = ?', aid);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('owner：新建课程 + 课纲版本；缺 summary 发布被拒并给出中文原因；补全后发布到门户；可下线', async () => {
  const owner = new Client();
  await owner.login(account('owner@example.com').email, account('owner@example.com').password);
  const title = 'AI 办公提效-测试-' + Date.now();

  const r1 = await owner.postForm('/app/courses', {
    title,
    target_levels: ['frontline', 'middle'],
    duration_min: '180',
    deliverables: '模板包、提示词清单',
    tags: '办公提效、测试',
  });
  assert.equal(r1.status, 303);
  const k = db.get('SELECT * FROM courses WHERE title = ?', title);
  assert.ok(k, '数据库应新建课程');
  createdCourses.push(k.id);
  assert.equal(k.publish_state, 'draft', '新建课程默认草稿');
  assert.match(k.slug, /^[a-z0-9-]+$/);

  // 尚无课纲版本且缺简介：发布被拒并给出中文原因
  const p0 = await owner.postForm('/app/courses/' + k.id + '/publish', { state: 'public' });
  assert.equal(p0.status, 303);
  assert.match(decodeFlash(p0.headers.get('location')).err, /发布被拒/);
  assert.equal(db.get('SELECT publish_state FROM courses WHERE id = ?', k.id).publish_state, 'draft');

  // 新建课纲版本（自动设 current、旧版本保留）
  const v1 = await owner.postForm('/app/courses/' + k.id + '/versions', {
    version_no: 'v1.0',
    outline_md: '一、为什么是现在\n二、三个高频场景实操\n三、提示词四步法',
    highlights: '带走 3 个工作模板',
    change_note: '首次建稿',
  });
  assert.equal(v1.status, 303);
  const ver = db.get('SELECT * FROM course_versions WHERE course_id = ? AND version_no = ?', k.id, 'v1.0');
  assert.ok(ver && ver.is_current === 1, '新版本应为当前版本');
  assert.equal(ver.publish_state, 'draft');

  // 缺 summary：发布被拒并给出中文原因
  const p1 = await owner.postForm('/app/courses/' + k.id + '/publish', { state: 'public' });
  assert.equal(p1.status, 303);
  const flash1 = decodeFlash(p1.headers.get('location'));
  assert.ok(flash1.err.includes('发布被拒') && flash1.err.includes('简介'), '应给出缺简介的中文原因，实际：' + flash1.err);
  assert.equal(db.get('SELECT publish_state FROM courses WHERE id = ?', k.id).publish_state, 'draft');

  // 编辑卡片补 summary
  const r2 = await owner.postForm('/app/courses/' + k.id, {
    title,
    subtitle: '一线员工的 AI 助手工作法',
    summary: '面向一线员工：把高频事务用 AI 助手做出稳定产出。',
    target_levels: ['frontline'],
    duration_min: '360',
    deliverables: '模板包',
    tags: '办公提效',
    price_min: '28000',
    price_max: '38000',
    show_price: '1',
  });
  assert.equal(r2.status, 303);
  const afterEdit = db.get('SELECT * FROM courses WHERE id = ?', k.id);
  assert.equal(afterEdit.summary, '面向一线员工：把高频事务用 AI 助手做出稳定产出。');
  assert.equal(afterEdit.price_min, 28000);
  assert.equal(afterEdit.show_price, 1);

  // draft → internal → public
  const p2 = await owner.postForm('/app/courses/' + k.id + '/publish', { state: 'internal' });
  assert.equal(p2.status, 303);
  assert.equal(decodeFlash(p2.headers.get('location')).err, '');
  assert.equal(db.get('SELECT publish_state FROM courses WHERE id = ?', k.id).publish_state, 'internal');

  const p3 = await owner.postForm('/app/courses/' + k.id + '/publish', { state: 'public' });
  assert.equal(p3.status, 303);
  assert.equal(decodeFlash(p3.headers.get('location')).err, '');
  assert.equal(db.get('SELECT publish_state FROM courses WHERE id = ?', k.id).publish_state, 'public');
  assert.equal(db.get('SELECT publish_state FROM course_versions WHERE id = ?', ver.id).publish_state, 'public');

  // 门户可见
  const portal = await fetch(baseUrl + '/courses/' + k.slug, { redirect: 'manual' });
  assert.equal(portal.status, 200);
  const portalHtml = await portal.text();
  assert.ok(portalHtml.includes(title));
  assert.ok(portalHtml.includes('提示词四步法'));

  // 发布态 public → draft 不允许，需先下线
  const pBad = await owner.postForm('/app/courses/' + k.id + '/publish', { state: 'draft' });
  assert.equal(pBad.status, 303);
  assert.ok(decodeFlash(pBad.headers.get('location')).err.includes('下线'));
  assert.equal(db.get('SELECT publish_state FROM courses WHERE id = ?', k.id).publish_state, 'public');

  // 下线 public → internal：门户不可见
  const p4 = await owner.postForm('/app/courses/' + k.id + '/publish', { state: 'internal' });
  assert.equal(p4.status, 303);
  assert.equal(decodeFlash(p4.headers.get('location')).err, '');
  assert.equal(db.get('SELECT publish_state FROM courses WHERE id = ?', k.id).publish_state, 'internal');
  assert.equal((await fetch(baseUrl + '/courses/' + k.slug)).status, 404);
  assert.ok(!(await (await fetch(baseUrl + '/courses')).text()).includes(title));

  // 新建第二版，旧版本保留
  const v2 = await owner.postForm('/app/courses/' + k.id + '/versions', {
    version_no: '',
    outline_md: '一、更新后的第一模块\n二、实操演练',
    change_note: '补案例',
  });
  assert.equal(v2.status, 303);
  const versions = db.all('SELECT * FROM course_versions WHERE course_id = ? ORDER BY id', k.id);
  assert.equal(versions.length, 2);
  assert.equal(versions.filter((v) => v.is_current === 1).length, 1);
  assert.equal(versions.find((v) => v.is_current === 1).version_no, 'v1.1', '留空版本号应自动递增');

  // 写操作审计
  for (const action of ['course.create', 'course.update', 'course.publish']) {
    const n = db.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = ? AND resource_type = 'course' AND resource_id = ?", action, String(k.id)).n;
    assert.ok(n >= 1, 'audit_logs 应有 ' + action);
  }
  const verAudit = db.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'course.version.create' AND resource_type = 'course_version' AND resource_id = ?", String(ver.id)).n;
  assert.ok(verAudit >= 1, 'audit_logs 应有 course.version.create');
});

test('editor：只能改被指派课程、可建版本、不能发布、看不到报价；新建课程自己可见', async () => {
  const editor = new Client();
  await editor.login(account('editor@example.com').email, account('editor@example.com').password);

  const res = await editor.get('/app/courses');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('AI 办公提效实战'));
  assert.ok(!html.includes('高管 AI 战略工作坊'), 'editor 不应看到未被指派的课程');
  assert.ok(!html.includes('28,000'), 'editor 不应看到报价数值');
  assert.ok(!html.includes('发布到门户'), 'editor 无 publish 权限，不应渲染发布按钮');
  assert.ok(html.includes('新建课纲版本'), 'editor 有 version.write，应可建版本');

  const assigned = db.get("SELECT * FROM courses WHERE title = 'AI 办公提效实战'");
  const unassigned = db.get("SELECT * FROM courses WHERE title = '高管 AI 战略工作坊'");

  // editor 发布 → 403
  const pub = await editor.postForm('/app/courses/' + assigned.id + '/publish', { state: 'public' });
  assert.equal(pub.status, 403);

  // editor 改未指派课程 → 403
  const hack = await editor.postForm('/app/courses/' + unassigned.id, { title: '被篡改课程' });
  assert.equal(hack.status, 403);
  assert.notEqual(db.get('SELECT title FROM courses WHERE id = ?', unassigned.id).title, '被篡改课程');

  // editor 改被指派课程（不能改报价）
  const beforePrice = db.get('SELECT price_min, price_max, show_price FROM courses WHERE id = ?', assigned.id);
  const edit = await editor.postForm('/app/courses/' + assigned.id, {
    title: assigned.title,
    summary: assigned.summary,
    target_levels: ['frontline'],
    price_min: '1',
    price_max: '2',
    show_price: '1',
  });
  assert.equal(edit.status, 303);
  const afterPrice = db.get('SELECT price_min, price_max, show_price FROM courses WHERE id = ?', assigned.id);
  assert.deepEqual(afterPrice, beforePrice, '非 owner 提交的报价字段不应覆盖');
  // 还原 editor 改动的其他字段，避免污染演示数据
  db.run(
    'UPDATE courses SET subtitle = ?, duration_min = ?, deliverables = ?, tags_json = ?, target_levels_json = ?, updated_at = ? WHERE id = ?',
    assigned.subtitle,
    assigned.duration_min,
    assigned.deliverables,
    assigned.tags_json,
    assigned.target_levels_json,
    assigned.updated_at,
    assigned.id
  );

  // editor 新建课程：落在自己可见范围（created_by）
  const title = '编辑器新建课-测试-' + Date.now();
  const r = await editor.postForm('/app/courses', { title, target_levels: ['middle'] });
  assert.equal(r.status, 303);
  const k = db.get('SELECT * FROM courses WHERE title = ?', title);
  assert.ok(k);
  createdCourses.push(k.id);
  assert.equal(k.created_by, db.get("SELECT id FROM users WHERE email = 'editor@example.com'").id);
  const listHtml = await (await editor.get('/app/courses?q=' + encodeURIComponent(title))).text();
  assert.ok(listHtml.includes(title), 'editor 新建的课程应出现在自己的列表');
  assert.equal(db.get('SELECT price_min FROM courses WHERE id = ?', k.id).price_min, null, 'editor 新建课程不应写入报价');
});
