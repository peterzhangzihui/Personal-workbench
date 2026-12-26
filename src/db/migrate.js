'use strict';
const fs = require('node:fs');
const path = require('node:path');
require('../core/env').loadEnv();
const db = require('./connection');

function migrate() {
  const dir = path.join(__dirname, 'migrations');
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (' +
      'version TEXT PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)'
  );
  const done = new Set(db.all('SELECT version FROM schema_migrations').map((r) => r.version));
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  let applied = 0;
  for (const file of files) {
    const version = file.slice(0, 3);
    if (done.has(version)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    db.tx(() => {
      db.exec(sql);
      db.run(
        'INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)',
        version,
        file,
        new Date().toISOString()
      );
    });
    console.log('[migrate] applied', file);
    applied += 1;
  }
  console.log('[migrate] done, applied ' + applied + ' file(s)');
}

if (require.main === module) {
  try {
    migrate();
  } finally {
    db.close();
  }
}

module.exports = { migrate };
