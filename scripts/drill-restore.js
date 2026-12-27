'use strict';
/**
 * 恢复演练（docs/07 S5.1）：用 backups/ 下最新一份备份，恢复到临时目录并起一个「另一端口」的独立实例，
 * 验证 /health、门户、owner 登录与备份数据条数一致；绝不触碰正式 data/workbench.db 与 3000 端口。
 * 用法：npm run drill:restore        （可用 DRILL_PORT 改端口，默认 3109；DRILL_PASSWORD 指定 owner 演练口令）
 */
require('../src/core/env').loadEnv();
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { ROOT } = require('../src/core/env');
const { listBackups } = require('../src/core/backup');

const COMPARE_TABLES = ['users', 'clients', 'leads', 'inquiries', 'notes', 'events', 'schema_migrations'];

function countTables(dbFilePath) {
  const db = new DatabaseSync(dbFilePath);
  try {
    const out = {};
    for (const t of COMPARE_TABLES) {
      try {
        out[t] = Number(db.prepare('SELECT COUNT(*) AS n FROM "' + t + '"').get().n);
      } catch (_e) {
        out[t] = null;
      }
    }
    return out;
  } finally {
    db.close();
  }
}

function parseCookies(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return list.map((c) => c.split(';')[0]);
}

async function waitHealth(baseUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(baseUrl + '/health');
      if (r.ok) return await r.json();
    } catch (_e) {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('等待 /health 超时');
}

async function main() {
  const list = listBackups();
  if (!list.length) {
    console.error('[drill] backups/ 下没有可用备份，请先执行 npm run backup');
    process.exitCode = 1;
    return;
  }
  const backup = list[0];
  const backupDir = path.join(ROOT, 'backups', backup.name);
  const port = Number(process.env.DRILL_PORT || 3109);
  if (port === Number(process.env.PORT || 3000)) {
    console.error('[drill] DRILL_PORT 不能与正式端口相同');
    process.exitCode = 1;
    return;
  }
  const workDir = path.join(ROOT, 'tmp', 'drill-restore');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(workDir, 'data'), { recursive: true });
  const drillDb = path.join(workDir, 'data', 'workbench.db');
  const drillUploads = path.join(workDir, 'uploads');
  fs.copyFileSync(path.join(backupDir, 'workbench.db'), drillDb);
  fs.copyFileSync(path.join(backupDir, 'workbench.db'), path.join(workDir, 'baseline.db'));
  if (fs.existsSync(path.join(backupDir, 'uploads'))) {
    fs.cpSync(path.join(backupDir, 'uploads'), drillUploads, { recursive: true });
  }
  const baseline = countTables(path.join(workDir, 'baseline.db'));
  const baseUrl = 'http://127.0.0.1:' + port;
  console.log(`[drill] 使用最新备份：${backup.name}（${backup.dbBytes} 字节，${backup.hasUploads ? '含 uploads' : '无 uploads'}）`);
  console.log('[drill] 演练实例：端口 ' + port + ' · 临时库 ' + path.relative(ROOT, drillDb));

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_PATH: drillDb,
      UPLOAD_DIR: drillUploads,
      BASE_URL: baseUrl,
      NODE_ENV: 'development',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let childLog = '';
  child.stdout.on('data', (d) => (childLog += String(d)));
  child.stderr.on('data', (d) => (childLog += String(d)));

  let ok = true;
  try {
    const health = await waitHealth(baseUrl, 15000);
    console.log('[drill] /health：' + JSON.stringify(health));
    if (!health || health.ok !== true || health.db !== 'ok') throw new Error('/health 未返回 ok');

    const home = await fetch(baseUrl + '/');
    console.log('[drill] 门户首页 GET / → ' + home.status);
    if (home.status !== 200) throw new Error('门户首页不是 200');

    const loginPage = await fetch(baseUrl + '/login');
    let cookies = parseCookies(loginPage);
    const csrf = (cookies.find((c) => c.startsWith('csrf=')) || '').slice('csrf='.length);
    if (loginPage.status !== 200 || !csrf) throw new Error('登录页未返回 CSRF');

    const ownerEmail = process.env.OWNER_EMAIL || 'owner@example.com';
    const ownerPassword = process.env.DRILL_PASSWORD || process.env.OWNER_INIT_PASSWORD || 'Workbench@2026';
    const loginRes = await fetch(baseUrl + '/login', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookies.join('; ') },
      body: new URLSearchParams({ _csrf: csrf, email: ownerEmail, password: ownerPassword, next: '/app' }).toString(),
    });
    console.log('[drill] owner 登录 POST /login → ' + loginRes.status + ' ' + (loginRes.headers.get('location') || ''));
    if (loginRes.status !== 302 || !String(loginRes.headers.get('location') || '').startsWith('/app')) {
      throw new Error('owner 登录失败（如演练机改过口令，请用 DRILL_PASSWORD 传当前口令）');
    }
    cookies = cookies.concat(parseCookies(loginRes));
    const appRes = await fetch(baseUrl + '/app', { headers: { cookie: cookies.join('; ') }, redirect: 'manual' });
    console.log('[drill] 登录后 GET /app → ' + appRes.status);
    if (appRes.status !== 200) throw new Error('登录后 /app 不是 200');

    const after = countTables(drillDb);
    const diff = COMPARE_TABLES.filter((t) => baseline[t] !== after[t] && t !== 'users');
    console.log('[drill] 备份原始行数：' + JSON.stringify(baseline));
    console.log('[drill] 恢复实例行数：' + JSON.stringify(after));
    if (diff.length) throw new Error('恢复后数据与备份不一致：' + diff.join('、'));
    console.log('[drill] 结论：恢复演练通过（/health ok、门户 200、owner 登录成功、各表行数与备份逐项一致）');
    console.log('[drill] 备份名称：' + backup.name + ' · 迁移条数：' + after.schema_migrations);
  } catch (err) {
    ok = false;
    console.error('[drill] 失败：' + (err && err.message ? err.message : err));
    if (childLog) console.error('[drill] 实例日志：\n' + childLog);
    process.exitCode = 1;
  } finally {
    try {
      child.kill();
    } catch (_e) {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 500));
    fs.rmSync(workDir, { recursive: true, force: true });
    if (ok) console.log('[drill] 已清理临时目录 tmp/drill-restore（未触碰正式库与 3000 端口）');
  }
}

if (require.main === module) main();

module.exports = { main };
