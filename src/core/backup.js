'use strict';
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db/connection');
const { ROOT } = require('./env');

const RECYCLE_TABLES = ['clients', 'contacts', 'leads', 'interactions', 'courses', 'cases', 'assets', 'deliveries', 'content_items', 'notes', 'contracts'];

function backupsDir(root) {
  return path.join(root || ROOT, 'backups');
}

function storageUploadsDir(root) {
  return path.join(root || ROOT, 'storage', 'uploads');
}

function timestampName(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function uniqueName(dir, base) {
  let name = base;
  let n = 2;
  while (fs.existsSync(path.join(dir, name))) {
    name = base + '-' + n;
    n += 1;
  }
  return name;
}

function listBackups(root) {
  const dir = backupsDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith('backup-'))
    .map((e) => {
      const full = path.join(dir, e.name);
      const dbFile = path.join(full, 'workbench.db');
      const metaFile = path.join(full, 'meta.json');
      let meta = {};
      try {
        if (fs.existsSync(metaFile)) meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      } catch (_e) {
        meta = {};
      }
      const exists = fs.existsSync(dbFile);
      return {
        name: e.name,
        createdAt: meta.created_at || (exists ? fs.statSync(dbFile).mtime.toISOString() : ''),
        dbBytes: exists ? fs.statSync(dbFile).size : 0,
        hasUploads: fs.existsSync(path.join(full, 'uploads')),
        hasDb: exists,
      };
    })
    .filter((b) => b.hasDb)
    .sort((a, b) => String(b.name).localeCompare(String(a.name)));
}

/** 创建备份：数据库（先 checkpoint） + uploads 目录；保留最近 keep 份（默认 30），超出删最旧 */
function createBackup(opts) {
  const o = opts || {};
  const root = o.root || ROOT;
  const keep = Number(o.keep) > 0 ? Number(o.keep) : 30;
  const dir = backupsDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const name = uniqueName(dir, timestampName(o.now || new Date()));
  const target = path.join(dir, name);
  fs.mkdirSync(target, { recursive: true });
  let dbBytes = 0;
  const dbPath = o.dbPath || db.resolveDbPath();
  if (o.skipDb !== true && fs.existsSync(dbPath)) {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch (_e) {
      /* 未打开或只读时忽略 */
    }
    fs.copyFileSync(dbPath, path.join(target, 'workbench.db'));
    dbBytes = fs.statSync(path.join(target, 'workbench.db')).size;
  }
  const uploads = o.uploadsDir || storageUploadsDir(root);
  let uploadsCount = 0;
  if (fs.existsSync(uploads)) {
    fs.cpSync(uploads, path.join(target, 'uploads'), { recursive: true });
    const walk = (d) =>
      fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? walk(path.join(d, e.name)) : 1), 0);
    uploadsCount = walk(path.join(target, 'uploads'));
  }
  fs.writeFileSync(
    path.join(target, 'meta.json'),
    JSON.stringify({ name, created_at: (o.now || new Date()).toISOString(), db_bytes: dbBytes, uploads_files: uploadsCount }, null, 2)
  );
  const removed = [];
  const all = listBackups(root);
  if (all.length > keep) {
    for (const old of all.slice(keep)) {
      fs.rmSync(path.join(dir, old.name), { recursive: true, force: true });
      removed.push(old.name);
    }
  }
  return { ok: true, name, dir: target, dbBytes, uploadsCount, removed, kept: Math.min(all.length, keep) };
}

function restoreBackup(name, opts) {
  const o = opts || {};
  const root = o.root || ROOT;
  const safe = String(name || '').trim();
  if (!/^backup-\d{8}-\d{6}(-\d+)?$/.test(safe)) return { ok: false, msg: '备份名称格式不正确，应为 backup-YYYYMMDD-HHmmss' };
  const src = path.join(backupsDir(root), safe);
  const srcDb = path.join(src, 'workbench.db');
  if (!fs.existsSync(srcDb)) return { ok: false, msg: '找不到备份文件：' + safe + '/workbench.db' };
  const dbPath = o.dbPath || db.resolveDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  if (fs.existsSync(dbPath) && o.preview !== true) {
    fs.copyFileSync(dbPath, dbPath + '.pre-restore-' + Date.now());
  }
  if (o.preview === true) {
    return { ok: true, preview: true, name: safe, dbBytes: fs.statSync(srcDb).size, srcDb };
  }
  // 尝试先 checkpoint；运行中的服务请先停掉，否则覆盖后需重启
  try {
    db.close();
  } catch (_e) {
    /* ignore */
  }
  for (const suffix of ['-wal', '-shm']) {
    const p = dbPath + suffix;
    if (fs.existsSync(p)) fs.rmSync(p, { force: true });
  }
  fs.copyFileSync(srcDb, dbPath);
  const srcUploads = path.join(src, 'uploads');
  if (fs.existsSync(srcUploads)) {
    const dstUploads = o.uploadsDir || storageUploadsDir(root);
    fs.mkdirSync(dstUploads, { recursive: true });
    fs.cpSync(srcUploads, dstUploads, { recursive: true });
  }
  return { ok: true, name: safe, dbPath, msg: '已从备份 ' + safe + ' 恢复数据库' + (fs.existsSync(srcUploads) ? ' 与 uploads' : '') + '，请重启服务（npm start）后使用。' };
}

/** 只清理回收站中 deleted_at 超过 N 天的记录；正常业务行不受影响 */
function cleanupRecycle(opts) {
  const o = opts || {};
  let days = o.days;
  if (!(Number(days) > 0)) {
    let setting = null;
    try {
      const row = db.get("SELECT value FROM settings WHERE key = 'recycle_days'");
      setting = row ? Number(row.value) : null;
    } catch (_e) {
      setting = null;
    }
    days = setting > 0 ? setting : 30;
  }
  const now = o.now ? new Date(o.now) : new Date();
  const cutoff = new Date(now.getTime() - days * 24 * 3600 * 1000).toISOString();
  const deleted = {};
  let total = 0;
  for (const table of RECYCLE_TABLES) {
    try {
      const res = db.run(`DELETE FROM ${table} WHERE deleted_at IS NOT NULL AND deleted_at < ?`, cutoff);
      const n = Number(res.changes || 0);
      if (n > 0) deleted[table] = n;
      total += n;
    } catch (_e) {
      /* 表不存在时跳过 */
    }
  }
  return { ok: true, days, cutoff, deleted, total };
}

module.exports = { listBackups, createBackup, restoreBackup, cleanupRecycle, RECYCLE_TABLES };
