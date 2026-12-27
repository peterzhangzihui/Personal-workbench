'use strict';
require('../src/core/env').loadEnv();
const db = require('../src/db/connection');
const { cleanupRecycle } = require('../src/core/backup');

function main() {
  const r = cleanupRecycle();
  const detail = Object.entries(r.deleted).map(([k, v]) => k + ' ' + v + ' 条').join('、');
  console.log('[cleanup-recycle] 阈值：' + r.days + ' 天前（' + r.cutoff + '）');
  console.log('[cleanup-recycle] 清理回收站过期记录 ' + r.total + ' 条' + (detail ? '：' + detail : '') + '；正常业务数据未动。');
  db.close();
  return r;
}
main();
