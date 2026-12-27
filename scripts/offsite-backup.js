'use strict';
/**
 * 每周异地拷贝（docs/07 S5.1）：把 backups/ 下最新的一份备份整目录复制到 OFFSITE_BACKUP_DIR（另一块盘或网盘同步目录）。
 * 不配置 OFFSITE_BACKUP_DIR 时直接跳过并返回非 0，不猜默认路径。
 */
require('../src/core/env').loadEnv();
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('../src/core/env');
const { listBackups } = require('../src/core/backup');

function main() {
  const destRaw = String(process.env.OFFSITE_BACKUP_DIR || '').trim();
  if (!destRaw) {
    console.error('[offsite] 未配置 OFFSITE_BACKUP_DIR（异地备份目录，例如另一块盘或网盘同步目录），本次跳过。');
    process.exitCode = 1;
    return { ok: false, msg: '未配置 OFFSITE_BACKUP_DIR' };
  }
  const list = listBackups();
  if (!list.length) {
    console.error('[offsite] backups/ 下还没有备份，请先执行 npm run backup');
    process.exitCode = 1;
    return { ok: false, msg: '暂无备份' };
  }
  const latest = list[0];
  const srcDir = path.join(ROOT, 'backups', latest.name);
  const destRoot = path.resolve(ROOT, destRaw);
  if (destRoot === path.join(ROOT, 'backups')) {
    console.error('[offsite] OFFSITE_BACKUP_DIR 不能指向 backups/ 目录本身');
    process.exitCode = 1;
    return { ok: false, msg: '目标目录不能与 backups/ 相同' };
  }
  const target = path.join(destRoot, latest.name);
  if (fs.existsSync(path.join(target, 'workbench.db'))) {
    console.log('[offsite] 异地已有最新备份 ' + latest.name + '，无需重复复制：' + target);
    return { ok: true, name: latest.name, dest: target, skipped: true };
  }
  fs.mkdirSync(destRoot, { recursive: true });
  fs.cpSync(srcDir, target, { recursive: true });
  console.log('[offsite] 已复制最新备份 ' + latest.name + ' → ' + target);
  return { ok: true, name: latest.name, dest: target, skipped: false };
}

if (require.main === module) main();

module.exports = { main };
