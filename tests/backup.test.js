'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { createBackup, listBackups, restoreBackup, cleanupRecycle } = require('../src/core/backup');
const { exportClients } = require('../src/core/export');

let server;
let baseUrl;
const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'owner@example.com').toLowerCase();
const OWNER_PASSWORD = process.env.OWNER_INIT_PASSWORD || 'Workbench@2026';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'Demo@1234';
const STAMP = Date.now();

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

function ctxOf(email) {
  const user = db.get('SELECT * FROM users WHERE lower(email) = ?', email);
  const roles = db.all('SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?', user.id).map((r) => r.code);
  const perms = new Set(
    db
      .all('SELECT DISTINCT p.code FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id WHERE ur.user_id = ?', user.id)
      .map((r) => r.code)
  );
  return { user: { id: user.id, name: user.name, email: user.email }, roles, perms, isOwner: roles.includes('owner'), moduleStates: {} };
}

let maxAudit = 0;
let maxLead = 0;
let maxClient = 0;
const tmpDirs = [];

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  maxAudit = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM audit_logs').n);
  maxLead = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM leads').n);
  maxClient = Number(db.get('SELECT COALESCE(MAX(id), 0) AS n FROM clients').n);
});

after(async () => {
  db.run('DELETE FROM leads WHERE id > ?', maxLead);
  db.run('DELETE FROM clients WHERE id > ?', maxClient);
  db.run('DELETE FROM audit_logs WHERE id > ?', maxAudit);
  for (const d of tmpDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch (_e) {
      /* ignore */
    }
  }
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

test('S3.4 导出 CSV：UTF-8 BOM、按范围与权限脱敏；无导出权限 403', async () => {
  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const res = await owner.get('/app/crm/export/clients.csv');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/csv/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 应带 UTF-8 BOM');
  const text = buf.toString('utf8');
  assert.ok(text.includes('客户,简称,行业'), '应有表头');
  assert.ok(text.includes('某头部券商'));
  assert.ok(text.includes('13800001234'), 'owner 导出应保留完整手机号');

  const ownerCourses = await owner.get('/app/courses/export.csv');
  assert.equal(ownerCourses.status, 200);
  assert.ok((await ownerCourses.text()).includes('28000'), 'owner 导出课程含报价');

  const editor = new Client();
  assert.equal((await editor.login('editor@example.com', DEMO_PASSWORD)).status, 302);
  const editorCourses = await editor.get('/app/courses/export.csv');
  assert.equal(editorCourses.status, 200);
  const editorText = await editorCourses.text();
  assert.ok(editorText.includes('AI 办公提效实战'));
  assert.ok(!editorText.includes('28000'), 'editor 导出课程时报价应为空');
  assert.equal((await editor.get('/app/crm/export/clients.csv')).status, 403, 'editor 无客户导出权限');
  assert.equal((await editor.get('/app/delivery/export.csv')).status, 403, 'editor 无交付模块权限');

  const ops = new Client();
  assert.equal((await ops.login('ops@example.com', DEMO_PASSWORD)).status, 302);
  assert.equal((await ops.get('/app/crm/export/clients.csv')).status, 403, 'ops 无导出权限');
  assert.equal((await ops.get('/app/crm/export/leads.csv')).status, 403, 'ops 无线索导出权限');
  const directOps = exportClients(ctxOf('ops@example.com')).csv;
  assert.ok(directOps.includes('138****1234'), '导出复用 maskFields：非 owner 手机号打码');
  assert.ok(!directOps.includes('13800001234'));
});

test('S3.4 导入线索 CSV：10 行（含 2 行错误）→ 8 行入库 + 2 行原因报告', async () => {
  const owner = new Client();
  assert.equal((await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).status, 302);
  const page = await owner.get('/app/crm/leads/import');
  assert.equal(page.status, 200);
  const pageHtml = await page.text();
  assert.ok(pageHtml.includes('下载 CSV 模板'));
  const tpl = await owner.get('/app/crm/leads/import/template.csv');
  assert.equal(tpl.status, 200);
  assert.ok((await tpl.text()).includes('title,contact_name'));

  const csrf = csrfOf(pageHtml);
  const lines = ['title,contact_name,contact_phone,contact_email,client_name,source,stage,expected_amount,need_note'];
  for (let i = 1; i <= 8; i++) {
    lines.push(`导入线索 ${STAMP}-${i},联系人${i},1380000${String(1000 + i)},lead${i}@example.com,,event,new,${10000 + i * 1000},批量导入`);
  }
  lines.push(`坏阶段线索-${STAMP},张三,13800001111,,,event,不存在的阶段,1000,`);
  lines.push(`坏电话线索-${STAMP},李四,abc,,,event,new,2000,`);
  const csv = lines.join('\n');
  const res = await owner.post('/app/crm/leads/import', { _csrf: csrf, csv_text: csv });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('成功导入'), '页面应显示导入结果');
  assert.ok(html.includes('8'), '应显示成功 8 条');
  assert.ok(html.includes('失败'), '应显示失败行数');
  assert.ok(html.includes('第 9 行') && html.includes('阶段 stage 非法'), '第 9 行应指出阶段非法');
  assert.ok(html.includes('第 10 行') && html.includes('联系电话格式不正确'), '第 10 行应指出电话格式错误');
  const created = db.all('SELECT id, title FROM leads WHERE title LIKE ?', '导入线索 ' + STAMP + '-%');
  assert.equal(created.length, 8, '应只入库 8 条合法线索');
  assert.equal(db.all('SELECT id FROM leads WHERE title LIKE ?', '坏%线索-' + STAMP + '%').length, 0, '错误行不得入库');
  assert.ok(db.get("SELECT 1 AS x FROM audit_logs WHERE action = 'lead.import' AND id > ?", maxAudit), '应写导入审计');
});

test('S3.4 备份保留最近 30 份、按备份恢复到临时目录、回收站只清过期项', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-backup-test-'));
  tmpDirs.push(tmp);
  const uploads = path.join(tmp, 'uploads');
  fs.mkdirSync(uploads, { recursive: true });
  fs.writeFileSync(path.join(uploads, 'a.txt'), 'hello-uploads');
  const fakeDb = path.join(tmp, 'source.db');
  fs.writeFileSync(fakeDb, 'fake-sqlite-bytes');

  const base = Date.now();
  let last = null;
  const removedAll = [];
  for (let i = 0; i < 32; i++) {
    last = createBackup({ root: tmp, dbPath: fakeDb, uploadsDir: uploads, keep: 30, now: new Date(base + i * 1000) });
    removedAll.push(...last.removed);
  }
  const list = listBackups(tmp);
  assert.equal(list.length, 30, '应只保留最近 30 份');
  assert.equal(removedAll.length, 2, '第 31、32 份时应各删最旧 1 份');
  const newest = last.name;
  assert.ok(fs.existsSync(path.join(tmp, 'backups', newest, 'workbench.db')));
  assert.ok(fs.existsSync(path.join(tmp, 'backups', newest, 'uploads', 'a.txt')));
  const oldestKept = list[list.length - 1].name;
  assert.ok(!fs.existsSync(path.join(tmp, 'backups', last.removed[0])), '最旧备份应已删除');

  // 按备份恢复到临时目录
  const restoreDb = path.join(tmp, 'restored', 'workbench.db');
  const restoreUploads = path.join(tmp, 'restored', 'uploads');
  const rr = restoreBackup(newest, { root: tmp, dbPath: restoreDb, uploadsDir: restoreUploads });
  assert.equal(rr.ok, true);
  assert.equal(fs.readFileSync(restoreDb, 'utf8'), 'fake-sqlite-bytes');
  assert.equal(fs.readFileSync(path.join(restoreUploads, 'a.txt'), 'utf8'), 'hello-uploads');
  assert.ok(restoreBackup('../etc', { root: tmp }).ok === false, '应拒绝非法备份名');
  assert.ok(restoreBackup('backup-19990101-000000', { root: tmp }).ok === false, '不存在的备份应报错');

  // 回收站清理：只删超过 30 天的已删记录
  const normalClients = Number(db.get('SELECT COUNT(*) AS n FROM clients WHERE deleted_at IS NULL').n);
  const oldDel = new Date(Date.now() - 45 * 24 * 3600 * 1000).toISOString();
  const recentDel = new Date(Date.now() - 5 * 24 * 3600 * 1000).toISOString();
  const ins = (name, deletedAt) =>
    Number(db.run("INSERT INTO clients(name, source, deleted_at, updated_at) VALUES (?, 'direct', ?, ?)", name, deletedAt, deletedAt).lastInsertRowid);
  const oldId = ins('回收站过期-' + STAMP, oldDel);
  const recentId = ins('回收站未过期-' + STAMP, recentDel);
  const result = cleanupRecycle({ days: 30 });
  assert.equal(db.get('SELECT id FROM clients WHERE id = ?', oldId), undefined, '超过 30 天的回收站记录应被物理删除');
  assert.ok(db.get('SELECT id FROM clients WHERE id = ?', recentId), '未过期回收站记录应保留');
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM clients WHERE deleted_at IS NULL').n), normalClients, '正常业务表条数不变');
  assert.ok(result.deleted.clients >= 1);
  db.run('DELETE FROM clients WHERE id = ?', recentId);
});
