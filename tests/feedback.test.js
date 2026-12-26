'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { listDemoAccounts } = require('../src/core/demo-accounts');
const feedbackSvc = require('../src/modules/feedback/service');

let server;
let baseUrl;
const createdDeliveryIds = [];
let auditMaxBefore = 0;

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
  async postMultipart(path, form) {
    const res = await fetch(baseUrl + path, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: this.cookieHeader() },
      body: form,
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

function tempDelivery(title) {
  const owner = db.get('SELECT id FROM users WHERE is_owner = 1');
  const res = db.run(
    "INSERT INTO deliveries(title, status, publish_report, created_by) VALUES (?, 'reviewed', 0, ?)",
    title,
    owner.id
  );
  const id = Number(res.lastInsertRowid);
  createdDeliveryIds.push(id);
  return id;
}

function decodeFlash(res) {
  const sp = new URL(res.headers.get('location'), 'http://x');
  return sp.searchParams.get('toast') || sp.searchParams.get('err') || '';
}

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  auditMaxBefore = Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM audit_logs').m);
});

after(async () => {
  try {
    for (const id of createdDeliveryIds) {
      const surveys = db.all('SELECT id FROM surveys WHERE delivery_id = ?', id);
      for (const s of surveys) {
        db.run('DELETE FROM survey_scores WHERE survey_id = ?', s.id);
        db.run('DELETE FROM survey_responses WHERE survey_id = ?', s.id);
        db.run('DELETE FROM survey_questions WHERE survey_id = ?', s.id);
      }
      db.run('DELETE FROM feedback_highlights WHERE delivery_id = ?', id);
      db.run('DELETE FROM surveys WHERE delivery_id = ?', id);
      db.run('DELETE FROM deliveries WHERE id = ?', id);
    }
    db.run('DELETE FROM audit_logs WHERE id > ?', auditMaxBefore);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('S2.2 问卷导入：10 份 5 分制样本计分、重复导入去重、10 分制折算并标注', async () => {
  const c = new Client();
  await c.login('owner@example.com');
  const d1 = tempDelivery('测试场次-问卷-' + Date.now());
  const d2 = tempDelivery('测试场次-问卷10分-' + Date.now());

  // 导入页可访问
  const importPage = await c.get('/app/feedback/import');
  assert.equal(importPage.status, 200);
  const importHtml = await importPage.text();
  assert.ok(importHtml.includes('导入反馈问卷'));
  assert.ok(importHtml.includes('整体满意度[5]'));

  const overall = [5, 5, 4, 4, 5, 4, 5, 3, 5, 4];
  const teacher = [5, 4, 4, 5, 5, 4, 5, 4, 4, 5];
  const lines = ['external_id,提交时间,整体满意度[5],讲师授课[5],评价'];
  for (let i = 0; i < 10; i++) {
    lines.push(`t-${i + 1},2026-12-20 10:${String(i).padStart(2, '0')},${overall[i]},${teacher[i]},${i === 0 ? '测试留言：实操演练很有帮助' : ''}`);
  }
  const csv = lines.join('\n');

  // 方式一：上传 CSV 文件（multipart）
  const fd = new FormData();
  fd.append('_csrf', c.csrf());
  fd.append('delivery_id', String(d1));
  fd.append('title', '测试问卷A');
  fd.append('csv_file', new Blob([csv], { type: 'text/csv' }), 'survey.csv');
  let res = await c.postMultipart('/app/feedback/import', fd);
  assert.equal(res.status, 303, '上传导入应 303 跳转');
  const loc = res.headers.get('location');
  assert.ok(loc.includes('/app/deliveries/' + d1 + '/report'), '应跳到效果页：' + loc);
  assert.ok(decodeFlash(res).includes('新增 10 份'));

  const survey = db.get('SELECT * FROM surveys WHERE delivery_id = ? AND title = ?', d1, '测试问卷A');
  assert.ok(survey);
  assert.equal(survey.submitted_count, 10);
  assert.equal(survey.question_count, 2);
  const qs = db.all('SELECT * FROM survey_questions WHERE survey_id = ? ORDER BY qno', survey.id);
  assert.equal(qs.length, 2);
  assert.equal(qs.find((q) => q.dimension === '整体满意度').is_overall, 1);
  const sOverall = db.get('SELECT * FROM survey_scores WHERE survey_id = ? AND dimension = ?', survey.id, '整体满意度');
  const sTeacher = db.get('SELECT * FROM survey_scores WHERE survey_id = ? AND dimension = ?', survey.id, '讲师授课');
  assert.ok(Math.abs(Number(sOverall.avg_score) - 4.4) <= 0.01, '整体满意度均分应 4.4，实际 ' + sOverall.avg_score);
  assert.ok(Math.abs(Number(sTeacher.avg_score) - 4.5) <= 0.01, '讲师授课均分应 4.5，实际 ' + sTeacher.avg_score);
  assert.equal(sOverall.sample_n, 10);
  const dist = JSON.parse(sOverall.distribution_json);
  assert.equal(Object.values(dist).reduce((a, b) => a + b, 0), 10, '1–5 分布合计应为 10');

  // 效果页
  const reportHtml = await (await c.get('/app/deliveries/' + d1 + '/report?survey=' + survey.id)).text();
  assert.ok(reportHtml.includes('4.40'));
  assert.ok(reportHtml.includes('4.50'));
  assert.ok(reportHtml.includes('整体满意度分布'));
  assert.ok(reportHtml.includes('<a href="/app/feedback">反馈与效果</a>'), '效果页面包屑应显示 反馈与效果（不再回退为总览）');
  assert.ok(reportHtml.includes('<span class="crumb-cur" aria-current="page">场次效果报告</span>'), '效果页面包屑当前页应为 场次效果报告');
  assert.ok(reportHtml.includes('class="nav-item active" href="/app/feedback"'), '效果页左侧导航应高亮 反馈与效果');
  assert.ok(reportHtml.includes('测试留言：实操演练很有帮助'));
  assert.ok(!reportHtml.includes('折算说明'), '5 分制不应出现折算说明');

  // 同一批再导一次（粘贴路径）：样本数仍为 10
  res = await c.postForm('/app/feedback/import', { delivery_id: String(d1), title: '测试问卷A', csv_text: csv });
  assert.equal(res.status, 303);
  assert.ok(decodeFlash(res).includes('新增 0 份'));
  assert.equal(db.get("SELECT COUNT(*) AS n FROM surveys WHERE delivery_id = ? AND title = '测试问卷A'", d1).n, 1);
  assert.equal(db.get('SELECT submitted_count FROM surveys WHERE id = ?', survey.id).submitted_count, 10);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM survey_responses WHERE survey_id = ?', survey.id).n, 10);
  const dist2 = JSON.parse(db.get('SELECT distribution_json FROM survey_scores WHERE survey_id = ? AND dimension = ?', survey.id, '整体满意度').distribution_json);
  assert.equal(Object.values(dist2).reduce((a, b) => a + b, 0), 10);

  // 10 分制样例：÷2 折算 + 页面标注「折算」
  const csv10 = [
    'external_id,整体满意度[10],课程内容[10]',
    'a1,9,8',
    'a2,10,9',
    'a3,7,10',
  ].join('\n');
  res = await c.postForm('/app/feedback/import', { delivery_id: String(d2), title: '测试问卷10分', csv_text: csv10 });
  assert.equal(res.status, 303);
  assert.ok(decodeFlash(res).includes('折算'));
  const survey10 = db.get('SELECT * FROM surveys WHERE delivery_id = ? AND title = ?', d2, '测试问卷10分');
  const q10 = db.all('SELECT * FROM survey_questions WHERE survey_id = ?', survey10.id);
  assert.ok(q10.every((q) => Number(q.max_score) === 10));
  const o10 = db.get('SELECT * FROM survey_scores WHERE survey_id = ? AND dimension = ?', survey10.id, '整体满意度');
  const c10 = db.get('SELECT * FROM survey_scores WHERE survey_id = ? AND dimension = ?', survey10.id, '课程内容');
  assert.ok(Math.abs(Number(o10.avg_score) - 4.33) <= 0.01, '10 分制整体应折算为 4.33，实际 ' + o10.avg_score);
  assert.ok(Math.abs(Number(c10.avg_score) - 4.5) <= 0.01, '10 分制内容应折算为 4.5，实际 ' + c10.avg_score);
  const report10 = await (await c.get('/app/deliveries/' + d2 + '/report?survey=' + survey10.id)).text();
  assert.ok(report10.includes('折算'), '报告页应标注折算');
  assert.ok(report10.includes('4.33'));

  // 大屏页：浅底、正文 ≥ 28px、无免责元说明
  const screenRes = await c.get('/app/deliveries/' + d1 + '/report?survey=' + survey.id + '&screen=1');
  assert.equal(screenRes.status, 200);
  const screenHtml = await screenRes.text();
  assert.ok(screenHtml.includes('font-size: 28px'), '大屏正文应为 28px');
  assert.ok(screenHtml.includes('4.40'));
  assert.ok(screenHtml.includes('#F5F9FF'), '大屏为浅底');
  assert.ok(!screenHtml.includes('NPS'));
  assert.ok(!screenHtml.includes('样本'), '大屏不应出现样本量等元说明');
  assert.ok(!screenHtml.includes('id="theme-fab"'), '大屏不套工作台外壳');

  // 评价摘选：未公开 / 场次未发布报告时不进公开查询
  res = await c.postForm('/app/deliveries/' + d1 + '/report/highlights', { text: '私密评价-X' + d1, direction: 'pos' });
  assert.equal(res.status, 303);
  res = await c.postForm('/app/deliveries/' + d1 + '/report/highlights', { text: '公开评价-Y' + d1, direction: 'pos', is_public: '1' });
  assert.equal(res.status, 303);
  const priv = db.get('SELECT * FROM feedback_highlights WHERE delivery_id = ? AND text = ?', d1, '私密评价-X' + d1);
  const pub = db.get('SELECT * FROM feedback_highlights WHERE delivery_id = ? AND text = ?', d1, '公开评价-Y' + d1);
  assert.equal(priv.is_public, 0);
  assert.equal(pub.is_public, 1);
  assert.ok(!feedbackSvc.listPublicHighlights().some((h) => h.text === pub.text), 'publish_report=0 时不得出现在公开查询');
  res = await c.postForm('/app/deliveries/' + d1 + '/report/publish', { publish: '1' });
  assert.equal(res.status, 303);
  let pubList = feedbackSvc.listPublicHighlights();
  assert.ok(pubList.some((h) => h.text === pub.text), '公开的正面评价应在公开查询中出现');
  assert.ok(!pubList.some((h) => h.text === priv.text), 'is_public=0 的评价绝不出现在公开查询');
  // 取消公开 / 重新公开
  res = await c.postForm('/app/deliveries/' + d1 + '/report/highlights/' + pub.id + '/publish', { is_public: '0' });
  assert.equal(res.status, 303);
  assert.ok(!feedbackSvc.listPublicHighlights().some((h) => h.text === pub.text));
  res = await c.postForm('/app/deliveries/' + d1 + '/report/highlights/' + priv.id + '/publish', { is_public: '1' });
  assert.equal(res.status, 303);
  pubList = feedbackSvc.listPublicHighlights();
  assert.ok(pubList.some((h) => h.text === priv.text));
  res = await c.postForm('/app/deliveries/' + d1 + '/report/publish', { publish: '0' });
  assert.equal(res.status, 303);
  assert.ok(!feedbackSvc.listPublicHighlights().some((h) => h.text === priv.text), '取消发布报告后不应再出现');
});

test('S2.2 权限：无导入权限或越权场次被拒，CSV 格式错误给出中文原因', async () => {
  const ownerC = new Client();
  await ownerC.login('owner@example.com');
  const d = tempDelivery('测试场次-问卷权限-' + Date.now());

  // CSV 缺少分值列
  let res = await ownerC.postForm('/app/feedback/import', { delivery_id: String(d), title: '错误格式', csv_text: 'a,b\n1,2' });
  assert.equal(res.status, 400);
  assert.ok((await res.text()).includes('未识别到带分值的评分列'));

  // 只有表头没有数据
  res = await ownerC.postForm('/app/feedback/import', { delivery_id: String(d), title: '空数据', csv_text: '整体满意度[5],讲师[5]' });
  assert.equal(res.status, 400);

  // 无权限角色（editor 没有 feedback.survey.import）
  const editor = new Client();
  await editor.login('editor@example.com');
  res = await editor.get('/app/feedback/import');
  assert.equal(res.status, 403);

  // ops 有导入权限，但只能导入被指派场次
  const ops = new Client();
  await ops.login('ops@example.com');
  res = await ops.postForm('/app/feedback/import', { delivery_id: String(d), title: '越权导入', csv_text: '整体满意度[5]\n5' });
  assert.equal(res.status, 403, 'ops 不应能向未指派场次导入问卷');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM surveys WHERE delivery_id = ?', d).n, 0);
});
