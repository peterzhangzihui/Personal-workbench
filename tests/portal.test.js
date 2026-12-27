'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { listDemoAccounts } = require('../src/core/demo-accounts');

let server;
let baseUrl;
const createdInquiryIds = [];
const createdLeadIds = [];
const createdNotificationIds = [];
const createdCourseIds = [];
const createdCaseIds = [];
const auditMaxBefore = { v: 0 };
let eventsMaxBefore = 0;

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
  async postForm(path, form) {
    return this.post(path, Object.assign({ _csrf: this.csrf() }, form || {}));
  }
}

function flashOf(res) {
  const sp = new URL(res.headers.get('location'), 'http://x');
  return { path: sp.pathname, ok: sp.searchParams.get('ok') || '', toast: sp.searchParams.get('toast') || '', err: sp.searchParams.get('err') || '' };
}

async function publicPost(form) {
  return fetch(baseUrl + '/api/public/inquiry', {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
}

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  auditMaxBefore.v = Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM audit_logs').m);
  eventsMaxBefore = Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM events').m);
});

after(async () => {
  try {
    for (const id of createdNotificationIds) db.run('DELETE FROM notifications WHERE id = ?', id);
    for (const id of createdLeadIds) {
      db.run('DELETE FROM interactions WHERE target_type = ? AND target_id = ?', 'lead', id);
      db.run("DELETE FROM audit_logs WHERE resource_type = 'lead' AND resource_id = ?", String(id));
      db.run('DELETE FROM leads WHERE id = ?', id);
    }
    for (const id of createdInquiryIds) {
      db.run("DELETE FROM audit_logs WHERE resource_type = 'inquiry' AND resource_id = ?", String(id));
      db.run('DELETE FROM inquiries WHERE id = ?', id);
    }
    for (const id of createdCourseIds) {
      db.run('DELETE FROM course_versions WHERE course_id = ?', id);
      db.run("DELETE FROM audit_logs WHERE resource_type = 'course' AND resource_id = ?", String(id));
      db.run('DELETE FROM courses WHERE id = ?', id);
    }
    for (const id of createdCaseIds) {
      db.run("DELETE FROM audit_logs WHERE resource_type = 'case' AND resource_id = ?", String(id));
      db.run('DELETE FROM cases WHERE id = ?', id);
    }
    db.run('DELETE FROM audit_logs WHERE id > ?', auditMaxBefore.v);
    db.run('DELETE FROM events WHERE id > ?', eventsMaxBefore);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('S2.4 门户：7 个页面匿名可访问、只展示 public、课程详情带意向课程跳 /book、公开响应不含内部字段', async () => {
  // 造一条 draft 课程与 draft 案例，确认不会泄漏到门户
  const stamp = Date.now();
  const draftCourseTitle = '草稿课程-不公开-' + stamp;
  const draftCaseTitle = '草稿案例-不公开-' + stamp;
  const cr = db.run(
    "INSERT INTO courses(slug, title, summary, publish_state, status) VALUES (?, ?, '草稿简介', 'draft', 'active')",
    'draft-course-' + stamp,
    draftCourseTitle
  );
  createdCourseIds.push(Number(cr.lastInsertRowid));
  const casr = db.run(
    "INSERT INTO cases(slug, title, client_display_name, publish_state) VALUES (?, ?, '某脱敏客户', 'draft')",
    'draft-case-' + stamp,
    draftCaseTitle
  );
  createdCaseIds.push(Number(casr.lastInsertRowid));

  for (const p of ['/', '/courses', '/courses/ai-office-efficiency', '/cases', '/cases/broker-ai-workshop', '/reviews', '/about', '/book']) {
    const res = await fetch(baseUrl + p, { redirect: 'manual' });
    assert.equal(res.status, 200, p + ' 应匿名可访问');
    const html = await res.text();
    assert.ok(!html.includes(draftCourseTitle), p + ' 不应出现 draft 课程');
    assert.ok(!html.includes(draftCaseTitle), p + ' 不应出现 draft 案例');
    if (p !== '/book') {
      for (const key of ['price_min', 'fee_amount', 'owner_id', 'password_hash']) {
        assert.ok(!html.includes(key), p + ' 不应包含内部字段 ' + key);
      }
    }
  }

  const coursesHtml = await (await fetch(baseUrl + '/courses')).text();
  assert.ok(coursesHtml.includes('AI 办公提效实战'), 'public 课程应出现在课程目录');
  assert.ok(!coursesHtml.includes('高管 AI 战略工作坊'), 'internal 课程不应出现');
  assert.equal((await fetch(baseUrl + '/courses/ai-strategy-exec')).status, 404, 'internal 课程详情应 404');
  assert.equal((await fetch(baseUrl + '/courses/draft-course-' + stamp)).status, 404, 'draft 课程详情应 404');

  const detailHtml = await (await fetch(baseUrl + '/courses/ai-office-efficiency')).text();
  assert.ok(detailHtml.includes('/book?course=ai-office-efficiency'), '课程详情应有带意向课程的预约链接');
  assert.ok(detailHtml.includes('预约这门课'));

  const bookHtml = await (await fetch(baseUrl + '/book?course=ai-office-efficiency')).text();
  assert.ok(bookHtml.includes('action="/api/public/inquiry"'), '预约页应提交到留资 API');
  assert.ok(/option value="ai-office-efficiency" selected/.test(bookHtml), '预约页应自动带入意向课程');
  assert.ok(bookHtml.includes('name="website"'), '预约表单应有蜜罐字段');
  assert.ok(bookHtml.includes('name="privacy_agreed"'), '预约表单应有隐私同意勾选');
});

test('S2.4 留资：校验、蜜罐静默、落库 inquiries+leads+通知、同 IP 每小时 5 次限速；owner 在 /app/portal 与 /app/portal/inquiries 可见', async () => {
  const owner = db.get('SELECT id FROM users WHERE is_owner = 1');
  const unreadBefore = Number(db.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', owner.id).n);
  const stamp = Date.now();
  const company = '测试留资公司-' + stamp;

  // 缺字段：给中文原因，不入库
  let r = await publicPost({ name: '', company: '', privacy_agreed: '1' });
  assert.equal(r.status, 303);
  let loc = flashOf(r);
  assert.equal(loc.path, '/book');
  assert.ok(loc.err.includes('姓名'), '缺姓名应提示');
  r = await publicPost({ name: '张三', company: company });
  assert.ok(flashOf(r).err.includes('手机或邮箱'), '缺联系方式应提示');
  r = await publicPost({ name: '张三', company: company, phone: '13800001111' });
  assert.ok(flashOf(r).err.includes('隐私'), '未勾选隐私同意应提示');
  r = await publicPost({ name: '张三', company: company, email: 'bad-email', privacy_agreed: '1' });
  assert.ok(flashOf(r).err.includes('邮箱格式'), '邮箱格式错误应提示');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM inquiries WHERE company = ?', company).n, 0, '校验失败不应入库');

  // 蜜罐字段：静默丢弃
  const honeypotCompany = company + '-hp';
  r = await publicPost({ name: '机器人', company: honeypotCompany, phone: '13800000000', privacy_agreed: '1', website: 'http://spam.example' });
  assert.equal(r.status, 303);
  assert.equal(flashOf(r).ok, '1', '蜜罐提交应伪装成功');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM inquiries WHERE company = ?', honeypotCompany).n, 0, '蜜罐提交不应入库');

  // 正常提交（带意向课程 ai-office-efficiency）
  r = await publicPost({
    name: '李四',
    company,
    title: '培训经理',
    phone: '13800002222',
    email: 'lisi@example.com',
    course: 'ai-office-efficiency',
    message: '30 人一线员工，下月内训',
    privacy_agreed: '1',
    source_page: '/book',
  });
  assert.equal(r.status, 303);
  loc = flashOf(r);
  assert.equal(loc.path, '/book');
  assert.equal(loc.ok, '1', '成功提交应跳回 /book?ok=1');
  assert.equal(loc.err, '');

  const inq = db.get('SELECT * FROM inquiries WHERE company = ? ORDER BY id DESC LIMIT 1', company);
  assert.ok(inq, '应写入 inquiries');
  createdInquiryIds.push(inq.id);
  assert.equal(inq.name, '李四');
  assert.equal(inq.need, 'AI 办公提效实战', '意向课程应记录课程标题');
  assert.equal(inq.phone, '13800002222');
  assert.equal(inq.email, 'lisi@example.com');
  assert.equal(inq.privacy_agreed, 1);
  assert.equal(inq.status, 'linked');
  assert.ok(inq.lead_id, 'inquiries.lead_id 应回填');
  assert.ok(inq.ip_hash && inq.ip_hash.length <= 64, '应记录 IP 哈希而非明文');

  const lead = db.get('SELECT * FROM leads WHERE id = ?', inq.lead_id);
  assert.ok(lead, '应同事务写入 leads');
  createdLeadIds.push(lead.id);
  assert.equal(lead.source, 'portal');
  assert.equal(lead.stage, 'new');
  assert.equal(lead.inquiry_id, inq.id, 'leads.inquiry_id 应回填');
  assert.ok(lead.title.includes(company) && lead.title.includes('李四') && lead.title.includes('AI 办公提效实战'), '线索标题应含公司·姓名·意向课程');
  assert.equal(lead.contact_name, '李四');
  assert.equal(lead.contact_phone, '13800002222');
  assert.equal(lead.contact_email, 'lisi@example.com');
  assert.ok(lead.need_note.includes('需求描述：30 人一线员工'), '线索应带原始需求说明');

  // 通知 owner（≤5 秒内写库）
  const notif = db.get("SELECT * FROM notifications WHERE user_id = ? AND type = 'inquiry' ORDER BY id DESC LIMIT 1", owner.id);
  assert.ok(notif, '应给 owner 写入站内通知');
  createdNotificationIds.push(notif.id);
  assert.ok(notif.title.includes(company) && notif.title.includes('李四'));
  assert.equal(notif.link, '/app/crm/leads?open=lead-' + lead.id, '通知应直达该线索详情');
  const unreadAfter = Number(db.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', owner.id).n);
  assert.equal(unreadAfter, unreadBefore + 1, 'owner 未读数应 +1');

  // 成功页提示
  const okHtml = await (await fetch(baseUrl + '/book?ok=1')).text();
  assert.ok(okHtml.includes('已收到您的预约'), '成功页应有感谢与回复时效');
  assert.ok(okHtml.includes('1 个工作日内'));

  // JSON 提交（接口形态）+ 再补 3 条把同一 IP 推满 5 条/小时
  const jsonRes = await fetch(baseUrl + '/api/public/inquiry', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ name: '王五', company, email: 'wangwu@example.com', privacy_agreed: '1' }),
  });
  assert.equal(jsonRes.status, 201);
  const jbody = await jsonRes.json();
  assert.equal(jbody.ok, true);
  assert.ok(jbody.inquiry_id && jbody.lead_id);
  createdInquiryIds.push(jbody.inquiry_id);
  createdLeadIds.push(jbody.lead_id);
  const n2 = db.get("SELECT id FROM notifications WHERE user_id = ? AND type = 'inquiry' ORDER BY id DESC LIMIT 1", owner.id);
  if (n2) createdNotificationIds.push(n2.id);

  for (let i = 0; i < 3; i++) {
    const rr = await publicPost({ name: '补量' + i, company, phone: '1380000' + (3300 + i), privacy_agreed: '1' });
    assert.equal(flashOf(rr).ok, '1', '前 5 次应成功');
    const q = db.get('SELECT id, lead_id FROM inquiries WHERE company = ? ORDER BY id DESC LIMIT 1', company);
    createdInquiryIds.push(q.id);
    if (q.lead_id) createdLeadIds.push(q.lead_id);
    const nn = db.get("SELECT id FROM notifications WHERE user_id = ? AND type = 'inquiry' ORDER BY id DESC LIMIT 1", owner.id);
    if (nn) createdNotificationIds.push(nn.id);
  }
  const countBefore6 = Number(db.get("SELECT COUNT(*) AS n FROM inquiries WHERE ip_hash = ?", inq.ip_hash).n);
  assert.ok(countBefore6 >= 5, '同一 IP 至少已累计 5 条，实际 ' + countBefore6);
  // 第 6 次（超过 5 条/小时）被限速
  r = await publicPost({ name: '第六次', company: company + '-6', phone: '13800004444', privacy_agreed: '1' });
  assert.equal(r.status, 303);
  assert.ok(flashOf(r).err.includes('5 次') && flashOf(r).err.includes('稍后再试'), '第 6 次应被限速并提示稍后再试：' + flashOf(r).err);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM inquiries WHERE company = ?', company + '-6').n, 0, '限速提交不应入库');

  // owner 在配置端看留资
  const c = new Client();
  await c.login('owner@example.com');
  const inqHtml = await (await c.get('/app/portal/inquiries')).text();
  assert.ok(inqHtml.includes(company), '留资记录页应列出刚提交的记录');
  assert.ok(inqHtml.includes('李四'));
  const portalHtml = await (await c.get('/app/portal')).text();
  assert.ok(portalHtml.includes('门户内容') && portalHtml.includes('留资记录'));
  assert.ok(portalHtml.includes('让 AI 在企业里真正落地'), '配置端应列出门户段落');
  assert.ok(portalHtml.includes('data-detail="'), '配置端行可点开抽屉');
});

test('S2.4 配置端：段落编辑落草稿→发布上首页；课程/案例公开开关与排序生效；非 owner 无权限', async () => {
  const owner = new Client();
  await owner.login('owner@example.com');

  // 段落：用临时新建的 portal_sections 行避免污染演示段落？key 唯一且门户只读 5 个 key；改为改 about 段并在结束时恢复
  const aboutBefore = db.get("SELECT * FROM portal_sections WHERE key = 'about'");
  assert.ok(aboutBefore, '演示数据应有 about 段落');
  const marker = '测试段落文案-' + Date.now();
  try {
    // 编辑保存 → 回到草稿
    let r = await owner.postForm('/app/portal/sections/' + aboutBefore.id, {
      title: aboutBefore.title,
      content_md: marker,
    });
    assert.equal(r.status, 303);
    assert.ok(flashOf(r).toast.includes('草稿'), '保存应提示草稿：' + flashOf(r).toast + flashOf(r).err);
    let row = db.get('SELECT * FROM portal_sections WHERE id = ?', aboutBefore.id);
    assert.equal(row.content_md, marker);
    assert.equal(row.publish_state, 'draft', '保存后应为草稿');
    assert.ok(!(await (await fetch(baseUrl + '/')).text()).includes(marker), '草稿段落不应出现在门户首页');

    // 发布 → 门户首页出现
    r = await owner.postForm('/app/portal/sections/' + aboutBefore.id + '/publish', { state: 'public' });
    assert.equal(r.status, 303);
    row = db.get('SELECT * FROM portal_sections WHERE id = ?', aboutBefore.id);
    assert.equal(row.publish_state, 'public');
    assert.ok((await (await fetch(baseUrl + '/')).text()).includes(marker), '发布后应出现在门户首页');
    // 再撤回
    r = await owner.postForm('/app/portal/sections/' + aboutBefore.id + '/publish', { state: 'draft' });
    assert.equal(r.status, 303);
    assert.equal(db.get('SELECT publish_state FROM portal_sections WHERE id = ?', aboutBefore.id).publish_state, 'draft');
  } finally {
    db.run(
      'UPDATE portal_sections SET title = ?, content_md = ?, publish_state = ?, updated_at = ? WHERE id = ?',
      aboutBefore.title,
      aboutBefore.content_md,
      aboutBefore.publish_state,
      aboutBefore.updated_at,
      aboutBefore.id
    );
  }

  // 课程：发布到门户 → 门户可见；再下线 → 404
  const stamp = Date.now();
  const ctitle = '门户开关课程-' + stamp;
  const cr = db.run(
    "INSERT INTO courses(slug, title, summary, publish_state, target_levels_json, sort_order, status) VALUES (?, ?, '测试简介', 'draft', '[\"frontline\"]', 0, 'active')",
    'portal-toggle-course-' + stamp,
    ctitle
  );
  const courseId = Number(cr.lastInsertRowid);
  createdCourseIds.push(courseId);
  db.run(
    "INSERT INTO course_versions(course_id, version_no, outline_md, publish_state, is_current) VALUES (?, 'v1.0', '一、测试大纲', 'draft', 1)",
    courseId
  );
  try {
    let r = await owner.postForm('/app/portal/courses/' + courseId + '/publish', { state: 'public' });
    assert.equal(r.status, 303);
    assert.equal(flashOf(r).err, '', '发布课程到门户不应报错：' + flashOf(r).err + flashOf(r).toast);
    assert.equal(db.get('SELECT publish_state FROM courses WHERE id = ?', courseId).publish_state, 'public');
    assert.ok((await (await fetch(baseUrl + '/courses')).text()).includes(ctitle), '发布后应出现在门户课程目录');
    assert.ok((await (await fetch(baseUrl + '/courses/portal-toggle-course-' + stamp)).text()).includes('测试简介'));

    // 排序：设为 -5 后应排在课程目录第一个卡片
    r = await owner.postForm('/app/portal/courses/' + courseId + '/sort', { sort_order: '-5' });
    assert.equal(r.status, 303);
    assert.equal(flashOf(r).err, '');
    assert.equal(db.get('SELECT sort_order FROM courses WHERE id = ?', courseId).sort_order, -5);
    const listHtml = await (await fetch(baseUrl + '/courses')).text();
    assert.ok(listHtml.indexOf(ctitle) < listHtml.indexOf('AI 办公提效实战'), '排序值小的课程应更靠前');

    // 下线
    r = await owner.postForm('/app/portal/courses/' + courseId + '/publish', { state: 'internal' });
    assert.equal(r.status, 303);
    assert.equal(db.get('SELECT publish_state FROM courses WHERE id = ?', courseId).publish_state, 'internal');
    assert.equal((await fetch(baseUrl + '/courses/portal-toggle-course-' + stamp)).status, 404, '下线后课程详情应 404');
    assert.ok(!(await (await fetch(baseUrl + '/courses')).text()).includes(ctitle));
  } finally {
    db.run('DELETE FROM course_versions WHERE course_id = ?', courseId);
    db.run("DELETE FROM audit_logs WHERE resource_type = 'course' AND resource_id = ?", String(courseId));
    db.run('DELETE FROM courses WHERE id = ?', courseId);
    const idx = createdCourseIds.indexOf(courseId);
    if (idx >= 0) createdCourseIds.splice(idx, 1);
  }

  // 案例：发布 → 门户可见；下线 → 不可见；排序
  const csTitle = '门户开关案例-' + stamp;
  const casr = db.run(
    "INSERT INTO cases(slug, title, client_display_name, publish_state, challenge_md, approach_md) VALUES (?, ?, '某测试客户', 'internal', '挑战说明', '做法说明')",
    'portal-toggle-case-' + stamp,
    csTitle
  );
  const caseId = Number(casr.lastInsertRowid);
  createdCaseIds.push(caseId);
  try {
    let r = await owner.postForm('/app/portal/cases/' + caseId + '/publish', { state: 'public' });
    assert.equal(r.status, 303);
    assert.equal(db.get('SELECT publish_state FROM cases WHERE id = ?', caseId).publish_state, 'public');
    assert.ok((await (await fetch(baseUrl + '/cases')).text()).includes(csTitle));
    r = await owner.postForm('/app/portal/cases/' + caseId + '/sort', { sort_order: '2' });
    assert.equal(r.status, 303);
    assert.equal(db.get('SELECT sort_order FROM cases WHERE id = ?', caseId).sort_order, 2);
    r = await owner.postForm('/app/portal/cases/' + caseId + '/publish', { state: 'internal' });
    assert.equal(r.status, 303);
    assert.ok(!(await (await fetch(baseUrl + '/cases')).text()).includes(csTitle));
  } finally {
    db.run("DELETE FROM audit_logs WHERE resource_type = 'case' AND resource_id = ?", String(caseId));
    db.run('DELETE FROM cases WHERE id = ?', caseId);
    const idx = createdCaseIds.indexOf(caseId);
    if (idx >= 0) createdCaseIds.splice(idx, 1);
  }

  // 权限：ops / editor 没有 portal 权限，访问配置端 403；未登录跳登录
  for (const [email, expect] of [
    ['ops@example.com', 403],
    ['editor@example.com', 403],
    ['client@example.com', 403],
  ]) {
    const u = new Client();
    await u.login(email);
    const res = await u.get('/app/portal');
    assert.equal(res.status, expect, email + ' 访问 /app/portal 应为 ' + expect);
    const res2 = await u.get('/app/portal/inquiries');
    assert.equal(res2.status, expect, email + ' 访问留资记录应为 ' + expect);
  }
  const anon = await fetch(baseUrl + '/app/portal', { redirect: 'manual' });
  assert.equal(anon.status, 302);
  assert.ok((anon.headers.get('location') || '').startsWith('/login'));
});
