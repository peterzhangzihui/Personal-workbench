'use strict';
require('../src/core/env').loadEnv();
const { createBackup, listBackups } = require('../src/core/backup');

function main() {
  const r = createBackup({ keep: Number(process.env.BACKUP_KEEP) > 0 ? Number(process.env.BACKUP_KEEP) : 30 });
  console.log('[backup] 已生成：' + r.name);
  console.log('[backup] 数据库 ' + r.dbBytes + ' 字节 · uploads ' + r.uploadsCount + ' 个文件 · 当前保留 ' + r.kept + ' 份');
  if (r.removed.length) console.log('[backup] 超出保留份数，已删除最旧：' + r.removed.join('、'));
  return r;
}

if (require.main === module) main();

module.exports = { main, listBackups };
