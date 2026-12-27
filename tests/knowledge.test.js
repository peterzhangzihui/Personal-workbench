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
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'Demo@1234';
const STAMP = Date.now();
let editorId = 0;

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

let maxNote = 0;
let maxAudit = 0;
let maxAssign = 0;
let note1Before = null;
const createdIds = [];
const AI_ENV_KEYS = ['AI_BASE_URL', 'AI_API_KEY', 'AI_MODEL'];
const savedAiEnv = {};

before(async () => {
  for (const k of AI_ENV_KEYS) {
    savedAiEnv[k] = process.env[k];
    delete process.env[k];
  }
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  maxNote = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM notes').n);
  maxAudit = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM audit_logs').n);
  maxAssign = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM assignments').n);
  note1Before = db.get('SELECT * FROM notes WHERE id = 1');
  const ed = db.get('SELECT id FROM users WHERE email = ?', 'editor@example.com');
  editorId = ed ? ed.id : 0;
});

after(async () => {
  if (note1Before) {
    db.run(
      'UPDATE notes SET title = ?, body_md = ?, category = ?, tags_json = ?, visibility = ?, updated_at = ?, deleted_at = ? WHERE id = ?',
      note1Before.title, note1Before.body_md, note1Before.category, note1Before.tags_json, note1Before.visibility,
      note1Before.updated_at, note1Before.deleted_at, note1Before.id
    );
  }
  if (createdIds.length) {
    for (const id of createdIds) db.run('DELETE FROM notes WHERE id = ?', id);
  }
  db.run("DELETE FROM assignments WHERE resource_type = 'note' AND (id > ? OR resource_id = '1')", maxAssign);
  db.run('DELETE FROM audit_logs WHERE id > ?', maxAudit);
  for (const k of AI_ENV_KEYS) {
    if (savedAiEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedAiEnv[k];
  }
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

test('S4.3 笔记增删改查与 FTS5 检索：新建 3 篇、关键词只命中相关篇、更新即命中新词、删除后不命中', async () => {
  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const listHtml = await (await owner.get('/app/knowledge')).text();
  assert.ok(listHtml.includes('知识库'));
  assert.ok(listHtml.includes('AI 培训需求访谈 8 问'), '演示笔记应出现在列表');
  assert.ok(listHtml.includes('href="/app/knowledge/ai"'), '未配置 AI 时也应出现 AI 助手页签，避免被遗忘');
  assert.ok(listHtml.includes('AI 助手（未配置）'), '未配置时页签应标注未配置');
  assert.ok(listHtml.includes('AI 助手功能尚未完成'), '未配置时列表页应提示功能尚未完成');
  const csrf = csrfOf(listHtml);

  const mk = async (title, body, category, tags) => {
    const r = await owner.post('/app/knowledge/notes', { _csrf: csrf, title, body_md: body, category, tags, visibility: 'internal' });
    assert.equal(r.status, 303, '新建笔记应 303，实际 ' + r.status + ' ' + (r.headers.get('location') || ''));
    const id = Number((/\/app\/knowledge\/notes\/(\d+)/.exec(r.headers.get('location') || '') || [])[1]);
    assert.ok(id > maxNote, '应新建笔记并跳到详情');
    createdIds.push(id);
    return id;
  };
  const idA = await mk('破冰设计复盘-' + STAMP, '本场使用小组破冰设计，效果不错。', '场次复盘', '破冰,互动');
  const idB = await mk('报价谈判记录-' + STAMP, '客户关注报价谈判节奏与折扣底线。', '商务', '报价');
  const idC = await mk('问卷计分说明-' + STAMP, '满意度问卷计分按五级量表折算。', '交付方法', '问卷');
  assert.equal(Number(db.get('SELECT created_by FROM notes WHERE id = ?', idA).created_by), 1, '应记录创建人');

  // 创建后能搜到（中文长词走 FTS5）
  const q1 = await (await owner.get('/app/knowledge?q=' + encodeURIComponent('破冰设计'))).text();
  assert.ok(q1.includes('破冰设计复盘-' + STAMP), '应命中笔记 A');
  assert.ok(!q1.includes('报价谈判记录-' + STAMP) && !q1.includes('问卷计分说明-' + STAMP), '不应命中无关笔记');
  assert.ok(q1.includes('全文索引（相关度排序）'), '应提示走全文索引');
  assert.ok(q1.includes('命中摘要'), '抽屉应包含命中摘要');

  const q2 = await (await owner.get('/app/knowledge?q=' + encodeURIComponent('报价谈判'))).text();
  assert.ok(q2.includes('报价谈判记录-' + STAMP));
  assert.ok(!q2.includes('破冰设计复盘-' + STAMP), '关键词只命中相关篇目');

  // 短词（2 字）回退 LIKE
  const qShort = await (await owner.get('/app/knowledge?q=' + encodeURIComponent('问卷'))).text();
  assert.ok(qShort.includes('问卷计分说明-' + STAMP), '中文短词应能命中');
  assert.ok(qShort.includes('模糊匹配'), '短词应回退模糊匹配');

  // 更新后立即命中新词（FTS 触发器同步）
  const uRes = await owner.post('/app/knowledge/notes/' + idA, {
    _csrf: csrf,
    title: '破冰设计复盘-' + STAMP,
    body_md: '本场使用小组破冰设计，并新增关键词校准仪表盘Z9。',
    category: '场次复盘',
    tags: '破冰,互动',
    visibility: 'internal',
  });
  assert.equal(uRes.status, 303, '更新笔记应 303');
  const qNew = await (await owner.get('/app/knowledge?q=' + encodeURIComponent('校准仪表盘Z9'))).text();
  assert.ok(qNew.includes('破冰设计复盘-' + STAMP), '更新后应立即能搜到新词');

  // 删除（软删）后不再命中
  const dRes = await owner.post('/app/knowledge/notes/' + idA + '/delete', { _csrf: csrf });
  assert.equal(dRes.status, 303);
  assert.ok(db.get('SELECT deleted_at FROM notes WHERE id = ?', idA).deleted_at, '删除应为软删除');
  const qDel = await (await owner.get('/app/knowledge?q=' + encodeURIComponent('校准仪表盘Z9'))).text();
  assert.ok(!qDel.includes('破冰设计复盘-' + STAMP), '删除后不应再命中');
  const qDel2 = await (await owner.get('/app/knowledge?q=' + encodeURIComponent('破冰设计'))).text();
  assert.ok(!qDel2.includes('破冰设计复盘-' + STAMP), '删除后旧词也不应命中');

  // 审计：note.create / note.update / note.delete
  for (const action of ['note.create', 'note.update', 'note.delete']) {
    assert.ok(db.get('SELECT 1 AS x FROM audit_logs WHERE action = ? AND resource_type = ? AND id > ?', action, 'note', maxAudit), '应写审计 ' + action);
  }
});

test('S4.3 权限：ops 只读；editor 只能读写自己或被指派的笔记', async () => {
  // ops：只读
  const ops = new Client();
  assert.equal((await ops.login('ops@example.com', DEMO_PASSWORD)).status, 302);
  const opsList = await (await ops.get('/app/knowledge')).text();
  assert.ok(opsList.includes('AI 培训需求访谈 8 问'), 'ops 应能看到内部笔记');
  assert.ok(!opsList.includes('href="/app/knowledge/ai"'), 'ops 无 knowledge.note.write，不显示 AI 助手页签');
  const opsCsrf = csrfOf(opsList);
  assert.equal((await ops.get('/app/knowledge/notes/new')).status, 403, 'ops 不能打开新建页');
  const notesBefore = Number(db.get('SELECT COUNT(*) AS n FROM notes').n);
  let r = await ops.post('/app/knowledge/notes', { _csrf: opsCsrf, title: 'ops 越权建笔记', body_md: 'x' });
  assert.equal(r.status, 403, 'ops 不能新建笔记');
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM notes').n), notesBefore, 'ops 越权不得入库');
  r = await ops.post('/app/knowledge/notes/1', { _csrf: opsCsrf, title: 'ops 越权改笔记', body_md: 'x' });
  assert.equal(r.status, 403, 'ops 不能编辑笔记');
  const opsNote = await ops.get('/app/knowledge/notes/1');
  assert.equal(opsNote.status, 200);
  const opsNoteHtml = await opsNote.text();
  assert.ok(opsNoteHtml.includes('正文（只读）'), 'ops 打开笔记应为只读');
  assert.ok(!opsNoteHtml.includes('保存修改'), 'ops 不应看到编辑表单');

  // editor：自建可改；未指派看不到也改不了
  const editor = new Client();
  assert.equal((await editor.login('editor@example.com', DEMO_PASSWORD)).status, 302);
  const edList = await (await editor.get('/app/knowledge')).text();
  assert.ok(!edList.includes('AI 培训需求访谈 8 问'), 'editor 默认看不到未指派的他人笔记');
  assert.ok(edList.includes('AI 助手（未配置）'), 'editor（有写权限）未配置 AI 时也能看到 AI 助手页签并标注未配置');
  const edCsrf = csrfOf(edList);
  r = await editor.post('/app/knowledge/notes', {
    _csrf: edCsrf,
    title: '编辑自建笔记-' + STAMP,
    body_md: '编辑器自建内容：结构化复盘模板',
    category: '方法论',
    tags: '模板',
    visibility: 'internal',
  });
  assert.equal(r.status, 303, 'editor 可新建自己的笔记');
  const ownId = Number((/\/app\/knowledge\/notes\/(\d+)/.exec(r.headers.get('location') || '') || [])[1]);
  assert.ok(ownId > maxNote);
  createdIds.push(ownId);
  assert.equal(Number(db.get('SELECT created_by FROM notes WHERE id = ?', ownId).created_by), editorId);

  r = await editor.post('/app/knowledge/notes/' + ownId, {
    _csrf: edCsrf,
    title: '编辑自建笔记-' + STAMP,
    body_md: '编辑器自建内容：结构化复盘模板（已修订）',
    category: '方法论',
    tags: '模板',
    visibility: 'internal',
  });
  assert.equal(r.status, 303, 'editor 可修改自己创建的笔记');
  assert.ok(db.get('SELECT body_md FROM notes WHERE id = ?', ownId).body_md.includes('已修订'));

  // 未指派的他人笔记：看不到、改不了
  assert.equal((await editor.get('/app/knowledge/notes/1')).status, 403, 'editor 看不到未指派的他人笔记');
  r = await editor.post('/app/knowledge/notes/1', { _csrf: edCsrf, title: '越权修改', body_md: '越权内容' });
  assert.equal(r.status, 403, 'editor 不能改未指派的他人笔记');
  assert.ok((await r.text()).includes('只能修改自己创建或被指派的笔记'));
  assert.equal(db.get('SELECT title FROM notes WHERE id = 1').title, 'AI 培训需求访谈 8 问', '原笔记不得被改');

  // owner 把笔记 1 指派给 editor → 变成可读可改
  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const adminHtml = await (await owner.get('/admin/users')).text();
  r = await owner.post('/admin/assign', {
    _csrf: csrfOf(adminHtml),
    user_id: String(editorId),
    resource_type: 'note',
    resource_id: '1',
    return: '/app/knowledge/notes/1',
  });
  assert.equal(r.status, 303, 'owner 应能把笔记指派给 editor');
  const edNote1 = await editor.get('/app/knowledge/notes/1');
  assert.equal(edNote1.status, 200, '被指派后 editor 可查看');
  const edNote1Html = await edNote1.text();
  assert.ok(edNote1Html.includes('保存修改'), '被指派后 editor 可编辑');
  const edList2 = await (await editor.get('/app/knowledge')).text();
  assert.ok(edList2.includes('AI 培训需求访谈 8 问'), '被指派后 editor 列表可见该笔记');
  r = await editor.post('/app/knowledge/notes/1', {
    _csrf: csrfOf(edNote1Html),
    title: note1Before.title,
    body_md: note1Before.body_md + '\n（editor 指派补充）',
    category: note1Before.category,
    tags: '',
    visibility: 'internal',
  });
  assert.equal(r.status, 303, '被指派后 editor 可保存修改');
  assert.ok(db.get('SELECT body_md FROM notes WHERE id = 1').body_md.includes('editor 指派补充'));
});
