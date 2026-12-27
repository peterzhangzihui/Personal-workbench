'use strict';
require('../src/core/env').loadEnv();
const { restoreBackup, listBackups } = require('../src/core/backup');

function main() {
  const name = process.argv[2];
  if (!name) {
    console.log('[restore] 用法：node scripts/restore.js <备份目录名>，例如 node scripts/restore.js backup-20261227-103000');
    const list = listBackups();
    console.log('[restore] 可用备份：' + (list.length ? list.map((b) => b.name).join('、') : '（暂无）'));
    process.exitCode = 1;
    return;
  }
  const r = restoreBackup(name);
  if (!r.ok) {
    console.error('[restore] ' + r.msg);
    process.exitCode = 1;
    return;
  }
  console.log('[restore] ' + r.msg);
}
main();
