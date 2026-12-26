'use strict';
/**
 * 查看本地数据库概况：文件位置、已应用迁移、各表行数、settings、模块状态、账号、角色权限点数。
 * 运行：npm run db:stats
 */
require('../src/core/env').loadEnv();
const fs = require('node:fs');
const db = require('../src/db/connection');

function main() {
  const dbPath = db.resolveDbPath();
  db.get('SELECT 1');
  const stat = fs.statSync(dbPath);
  console.log('数据库文件：' + dbPath + '（' + (stat.size / 1024).toFixed(1) + ' KB）');

  const mig = db.all('SELECT version, name, applied_at FROM schema_migrations ORDER BY version');
  console.log('\n已应用迁移（' + mig.length + '）：');
  for (const m of mig) console.log('  ' + m.version + '  ' + m.name + '  ' + m.applied_at);

  const tables = db.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  console.log('\n数据表（' + tables.length + ' 张）：');
  let total = 0;
  for (const t of tables) {
    const n = Number(db.get('SELECT COUNT(*) AS n FROM "' + t.name + '"').n);
    total += n;
    console.log('  ' + String(t.name).padEnd(24) + String(n).padStart(5));
  }
  console.log('  —— 合计行数：' + total);

  console.log('\nsettings：');
  for (const s of db.all('SELECT key, value FROM settings ORDER BY key')) {
    console.log('  ' + s.key + ' = ' + s.value + (s.key === 'demo_seeded' ? '（演示数据已写入标记，再跑 seed:demo 会跳过）' : ''));
  }

  const states = db.all('SELECT module_id, state FROM module_states ORDER BY module_id');
  console.log('\n模块状态：' + states.map((s) => s.module_id + '=' + s.state).join(' '));

  const users = db.all('SELECT email, name, is_owner, status FROM users ORDER BY id');
  console.log('\n账号（' + users.length + '）：' + users.map((u) => u.email + (u.is_owner ? '（owner）' : '')).join(' '));

  console.log('\n角色 × 权限点数：');
  const roles = db.all(
    'SELECT r.code, r.name, COUNT(rp.permission_id) AS n FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id GROUP BY r.id ORDER BY r.id'
  );
  for (const r of roles) console.log('  ' + String(r.code).padEnd(8) + String(r.n).padStart(3) + '  ' + r.name);
}

try {
  main();
} finally {
  db.close();
}
