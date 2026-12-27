'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');

let server;
let baseUrl;
let stubServer;
let stubUrl;
let stubMode = 'ok';
let stubContent = '';
const stubRequests = [];
const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'owner@example.com').toLowerCase();
const OWNER_PASSWORD = process.env.OWNER_INIT_PASSWORD || 'Workbench@2026';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'Demo@1234';
const STAMP = Date.now();
const ENV_KEYS = ['AI_BASE_URL', 'AI_API_KEY', 'AI_MODEL', 'AI_TIMEOUT_MS'];
const savedEnv = {};
let editorId = 0;
let maxRun = 0;
let maxVersion = 0;
let maxAudit = 0;
let delivery1Before = null;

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

before(async () => {
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  stubContent = '## 一、开场\nAI 草稿内容-' + STAMP + '\n## 二、要点\n示例要点';
  stubServer = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch (_e) { body = null; }
      stubRequests.push({ method: req.method, url: req.url, auth: req.headers.authorization || '', body });
      if (stubMode === 'http500') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'boom' }));
        return;
      }
      const content = stubMode === 'empty' ? '' : stubContent;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
    });
  });
  await new Promise((resolve) => stubServer.listen(0, '127.0.0.1', resolve));
  stubUrl = 'http://127.0.0.1:' + stubServer.address().port + '/v1';

  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  maxRun = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM ai_runs').n);
  maxVersion = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM course_versions').n);
  maxAudit = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM audit_logs').n);
  const ed = db.get('SELECT id FROM users WHERE email = ?', 'editor@example.com');
  editorId = ed ? ed.id : 0;
  delivery1Before = db.get('SELECT * FROM deliveries WHERE id = 1');
});

after(async () => {
  db.run('DELETE FROM course_versions WHERE id > ?', maxVersion);
  db.run('DELETE FROM ai_runs WHERE id > ?', maxRun);
  db.run('DELETE FROM audit_logs WHERE id > ?', maxAudit);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => stubServer.close(resolve));
  db.close();
});

test('S4.4 未配置 AI：页签保留并标注「未配置」、AI 页给出功能未完成与配置说明、提交返回 400 且不落库、ops 无权访问', async () => {
  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const listHtml = await (await owner.get('/app/knowledge')).text();
  assert.ok(listHtml.includes('href="/app/knowledge/ai"'), '未配置时知识库仍显示 AI 助手页签');
  assert.ok(listHtml.includes('AI 助手（未配置）'), '未配置时页签应标注未配置');
  assert.ok(listHtml.includes('AI 助手功能尚未完成'), '未配置时列表页应提示功能尚未完成');
  const page = await owner.get('/app/knowledge/ai');
  assert.equal(page.status, 200, '未配置时 AI 页仍应可打开且不报错');
  const pageHtml = await page.text();
  assert.ok(pageHtml.includes('AI 助手（未配置）'), 'AI 页页签应标注未配置');
  assert.ok(pageHtml.includes('功能尚未完成') && pageHtml.includes('未配置 AI 模型'), '应提示功能尚未完成');
  assert.ok(pageHtml.includes('AI_BASE_URL') && pageHtml.includes('AI_API_KEY') && pageHtml.includes('AI_MODEL'), '应给出配置变量');
  assert.ok(pageHtml.includes('重启服务'), '应给出重启服务步骤');
  assert.ok(!pageHtml.includes('action="/app/knowledge/ai/outline"'), '未配置时不应渲染提交表单');

  const csrf = csrfOf(await (await owner.get('/app/knowledge')).text());
  const runsBefore = Number(db.get('SELECT COUNT(*) AS n FROM ai_runs').n);
  const versionsBefore = Number(db.get('SELECT COUNT(*) AS n FROM course_versions').n);
  const r = await owner.post('/app/knowledge/ai/outline', {
    _csrf: csrf, course_id: '1', topic: '复盘与决策', level: 'middle', duration_min: '360',
  });
  assert.equal(r.status, 400, '未配置时提交应返回 400');
  assert.ok((await r.text()).includes('未配置 AI 助手'));
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM ai_runs').n), runsBefore, '不得写入 ai_runs');
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM course_versions').n), versionsBefore, '不得写入 course_versions');

  const ops = new Client();
  assert.equal((await ops.login('ops@example.com', DEMO_PASSWORD)).status, 302);
  assert.equal((await ops.get('/app/knowledge/ai')).status, 403, 'ops 无 knowledge.note.write 不可打开 AI 页');
  assert.equal(stubRequests.length, 0, '未配置时不应发起任何外部请求');
});

test('S4.4 配置 AI 后：课纲草稿只落草稿版本、复盘摘要与问答写 ai_runs 并留下审计、失败不脏写', async () => {
  process.env.AI_BASE_URL = stubUrl;
  process.env.AI_API_KEY = 'sk-test-key';
  process.env.AI_MODEL = 'mock-model-1';

  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const listHtml = await (await owner.get('/app/knowledge')).text();
  assert.ok(listHtml.includes('href="/app/knowledge/ai"'), '配置后列表应出现 AI 助手入口');
  assert.ok(listHtml.includes('>AI 助手</a>'), '配置后页签文案应为「AI 助手」');
  assert.ok(!listHtml.includes('AI 助手（未配置）'), '配置后不应再标注未配置');
  assert.ok(!listHtml.includes('AI 助手功能尚未完成'), '配置后列表页不再提示功能尚未完成');

  const page = await owner.get('/app/knowledge/ai');
  assert.equal(page.status, 200);
  const pageHtml = await page.text();
  for (const s of ['课纲初稿', '复盘摘要', '问答', '最近生成', 'AI 办公提效实战', '某头部券商 · 中层管理 AI 赋能工作坊']) {
    assert.ok(pageHtml.includes(s), 'AI 页应包含：' + s);
  }
  assert.ok(!pageHtml.includes('功能尚未完成'), '配置后不应再显示未完成提示');
  assert.ok(pageHtml.includes('action="/app/knowledge/ai/outline"') && pageHtml.includes('action="/app/knowledge/ai/summary"') && pageHtml.includes('action="/app/knowledge/ai/qa"'));
  const csrf = csrfOf(pageHtml);

  /* ---- 1) 课纲初稿 ---- */
  stubRequests.length = 0;
  const topic = '复盘与决策-' + STAMP;
  const oRes = await owner.post('/app/knowledge/ai/outline', {
    _csrf: csrf, course_id: '1', topic, level: 'middle', duration_min: '360',
  });
  assert.equal(oRes.status, 303, '课纲初稿成功应 303，实际 ' + oRes.status + ' ' + (await oRes.text()).slice(0, 300));
  const oLoc = decodeURIComponent(oRes.headers.get('location') || '');
  assert.ok(oLoc.includes('/app/knowledge/ai?toast=') && oLoc.includes('已生成课纲初稿'), '应带成功提示');

  assert.equal(stubRequests.length, 1, '应实际调用 AI 1 次');
  const req1 = stubRequests[0];
  assert.equal(req1.method, 'POST');
  assert.ok(req1.url.endsWith('/v1/chat/completions'), '应调用 OpenAI 兼容 /chat/completions');
  assert.equal(req1.auth, 'Bearer sk-test-key');
  assert.equal(req1.body.model, 'mock-model-1');
  assert.ok(Array.isArray(req1.body.messages) && req1.body.messages.length === 2);
  const sysMsg = req1.body.messages[0].content;
  const userMsg = req1.body.messages[1].content;
  assert.ok(sysMsg.includes('只能基于'), '系统提示应要求只基于素材片段');
  assert.ok(userMsg.includes('【素材片段】') && userMsg.includes(topic) && userMsg.includes('AI 办公提效实战'));
  for (const secret of [
    '13800001234', '13900005678', 'chen@example.com', 'wang@example.com', 'Demo@1234',
    'Workbench@2026', 'ops@example.com', 'owner@example.com', 'editor@example.com', '陈女士', '王先生',
  ]) {
    assert.ok(!userMsg.includes(secret), '发送给 AI 的素材不得包含用户/客户/线索信息：' + secret);
  }

  const ver = db.get('SELECT * FROM course_versions WHERE id > ? ORDER BY id DESC LIMIT 1', maxVersion);
  assert.ok(ver, '应新增课程版本');
  assert.equal(ver.course_id, 1);
  assert.ok(/^AI-\d{8}-\d{6}/.test(ver.version_no), '版本号应以 AI- 开头，实际 ' + ver.version_no);
  assert.equal(ver.publish_state, 'draft', 'AI 草稿只能落 draft');
  assert.equal(ver.is_current, 0, 'AI 草稿不得自动设为当前版本');
  assert.equal(ver.created_by, 1);
  assert.ok(ver.outline_md.includes('AI 草稿内容-' + STAMP), 'AI 返回内容应保存为课纲草稿');
  assert.equal(Number(db.get('SELECT is_current FROM course_versions WHERE id = 1').is_current), 1, '原当前版本保持不变');

  const run1 = db.get("SELECT * FROM ai_runs WHERE kind = 'outline_draft' AND id > ? ORDER BY id DESC LIMIT 1", maxRun);
  assert.ok(run1, '应写入 outline_draft 运行记录');
  assert.equal(run1.model, 'mock-model-1');
  assert.equal(run1.created_by, 1);
  assert.ok(run1.input_text.includes('AI 办公提效实战') && run1.input_text.includes(topic));
  assert.ok(run1.output_text.includes('AI 草稿内容-' + STAMP));
  assert.ok(db.get("SELECT 1 AS x FROM audit_logs WHERE action = 'ai.outline_draft' AND resource_type = 'ai_run' AND resource_id = ? AND id > ?", String(run1.id), maxAudit), '应写审计 ai.outline_draft');

  /* ---- 2) 复盘摘要 ---- */
  stubRequests.length = 0;
  const sRes = await owner.post('/app/knowledge/ai/summary', {
    _csrf: csrf, delivery_id: '1', notes: '学员反馈互动环节效果最好-' + STAMP,
  });
  assert.equal(sRes.status, 303, '复盘摘要成功应 303');
  assert.equal(stubRequests.length, 1);
  const sumMsg = stubRequests[0].body.messages[1].content;
  assert.ok(sumMsg.includes('复盘摘要草稿') && sumMsg.includes('某头部券商 · 中层管理 AI 赋能工作坊'));
  assert.ok(sumMsg.includes('学员反馈互动环节效果最好-' + STAMP), '补充要点应进入提示');
  const run2 = db.get("SELECT * FROM ai_runs WHERE kind = 'report_summary' AND id > ? ORDER BY id DESC LIMIT 1", maxRun);
  assert.ok(run2, '应写入 report_summary 运行记录');
  assert.equal(run2.model, 'mock-model-1');
  assert.ok(run2.input_text.includes('某头部券商 · 中层管理 AI 赋能工作坊'));
  assert.ok(db.get("SELECT 1 AS x FROM audit_logs WHERE action = 'ai.report_summary' AND resource_id = ? AND id > ?", String(run2.id), maxAudit), '应写审计 ai.report_summary');
  const delivery1After = db.get('SELECT * FROM deliveries WHERE id = 1');
  assert.deepEqual(delivery1After, delivery1Before, '复盘摘要不得自动写回场次字段');

  /* ---- 3) 问答 ---- */
  stubRequests.length = 0;
  const question = 'AI 办公提效实战 有哪些互动设计？' + STAMP;
  const qRes = await owner.post('/app/knowledge/ai/qa', { _csrf: csrf, question });
  assert.equal(qRes.status, 303, '问答成功应 303');
  assert.equal(stubRequests.length, 1);
  assert.ok(stubRequests[0].body.messages[1].content.includes('【问题】') && stubRequests[0].body.messages[1].content.includes(question));
  const run3 = db.get("SELECT * FROM ai_runs WHERE kind = 'qa' AND id > ? ORDER BY id DESC LIMIT 1", maxRun);
  assert.ok(run3, '应写入 qa 运行记录');
  assert.equal(run3.input_text, question);
  assert.ok(run3.output_text.includes('AI 草稿内容-' + STAMP));
  assert.ok(run3.output_text.includes('—— 参考来源 ——'), '回答末尾应附参考来源');
  assert.ok(run3.output_text.includes('课程《AI 办公提效实战》'), '应引用命中的课程素材');
  assert.ok(db.get("SELECT 1 AS x FROM audit_logs WHERE action = 'ai.qa' AND resource_id = ? AND id > ?", String(run3.id), maxAudit), '应写审计 ai.qa');

  /* ---- 页面最近生成 ---- */
  const page2 = await (await owner.get('/app/knowledge/ai')).text();
  for (const s of ['模型：mock-model-1', '操作人：主理人', 'AI 草稿内容-' + STAMP, 'AI 草稿，需人工确认', '课纲初稿', '复盘摘要', '问答']) {
    assert.ok(page2.includes(s), '最近生成应展示：' + s);
  }
  assert.ok(page2.includes('—— 参考来源 ——') || page2.includes('参考来源'), '最近生成应能看到问答引用');

  /* ---- 4) 失败场景：上游 500 / 空内容，均 400 且不产生脏数据 ---- */
  const runsAtFail = Number(db.get('SELECT COUNT(*) AS n FROM ai_runs').n);
  const versionsAtFail = Number(db.get('SELECT COUNT(*) AS n FROM course_versions').n);

  stubMode = 'http500';
  let fRes = await owner.post('/app/knowledge/ai/outline', {
    _csrf: csrf, course_id: '1', topic: '失败场景-' + STAMP, level: 'exec', duration_min: '180',
  });
  assert.equal(fRes.status, 400, '上游 HTTP 500 应转 400');
  assert.ok((await fRes.text()).includes('AI 服务调用失败（HTTP 500）'));
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM ai_runs').n), runsAtFail, '失败不得写 ai_runs');
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM course_versions').n), versionsAtFail, '失败不得写 course_versions');

  stubMode = 'empty';
  fRes = await owner.post('/app/knowledge/ai/qa', { _csrf: csrf, question: '空内容测试-' + STAMP });
  assert.equal(fRes.status, 400, '空内容应转 400');
  assert.ok((await fRes.text()).includes('AI 服务没有返回内容'));
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM ai_runs').n), runsAtFail, '空内容不得写 ai_runs');

  stubMode = 'ok';
  const reqBeforeBad = stubRequests.length;
  fRes = await owner.post('/app/knowledge/ai/outline', {
    _csrf: csrf, course_id: '1', topic: '课时非法-' + STAMP, level: 'middle', duration_min: '10',
  });
  assert.equal(fRes.status, 400, '课时越界应 400');
  assert.ok((await fRes.text()).includes('课时需为 30–10000 分钟'));
  assert.equal(stubRequests.length, reqBeforeBad, '参数不合法时不应调用 AI');
});

test('S4.4 权限：editor 可用 AI 且只见自己的生成记录；ops 调用 403', async () => {
  process.env.AI_BASE_URL = stubUrl;
  process.env.AI_API_KEY = 'sk-test-key';
  process.env.AI_MODEL = 'mock-model-1';

  const editor = new Client();
  assert.equal((await editor.login('editor@example.com', DEMO_PASSWORD)).status, 302);
  const edPage = await editor.get('/app/knowledge/ai');
  assert.equal(edPage.status, 200, 'editor（有 knowledge.note.write）可打开 AI 页');
  const edHtml = await edPage.text();
  assert.ok(edHtml.includes('问答'), 'editor 可用问答');
  assert.ok(!edHtml.includes('复盘与决策-' + STAMP), 'editor 不应看到主理人的生成记录');
  assert.ok(!edHtml.includes('中层管理 AI 赋能工作坊'), 'editor 不应看到主理人的复盘生成记录');
  const edCsrf = csrfOf(edHtml);

  stubRequests.length = 0;
  const question = '编辑提问：工作坊节奏模板-' + STAMP;
  const qRes = await editor.post('/app/knowledge/ai/qa', { _csrf: edCsrf, question });
  assert.equal(qRes.status, 303, 'editor 可调用问答');
  const run = db.get("SELECT * FROM ai_runs WHERE kind = 'qa' AND id > ? ORDER BY id DESC LIMIT 1", maxRun);
  assert.ok(run && run.input_text === question);
  assert.equal(run.created_by, editorId, '应记录 editor 为操作人');

  const ops = new Client();
  assert.equal((await ops.login('ops@example.com', DEMO_PASSWORD)).status, 302);
  const opsCsrf = csrfOf(await (await ops.get('/app/knowledge')).text());
  const runsBefore = Number(db.get('SELECT COUNT(*) AS n FROM ai_runs').n);
  const reqBefore = stubRequests.length;
  const r = await ops.post('/app/knowledge/ai/qa', { _csrf: opsCsrf, question: 'ops 越权提问-' + STAMP });
  assert.equal(r.status, 403, 'ops 无权限不可调用 AI');
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM ai_runs').n), runsBefore, 'ops 越权不得写 ai_runs');
  assert.equal(stubRequests.length, reqBefore, 'ops 越权不得触发 AI 请求');
});
