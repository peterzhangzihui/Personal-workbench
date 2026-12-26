'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ROOT } = require('../core/env');

function resolveDbPath() {
  const p = process.env.DB_PATH || './data/workbench.db';
  return path.isAbsolute(p) ? p : path.join(ROOT, p);
}

let raw = null;

function open() {
  if (raw) return raw;
  const dbPath = resolveDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 8000;');
  return raw;
}

function all(sql, ...params) {
  return open().prepare(sql).all(...params);
}

function get(sql, ...params) {
  return open().prepare(sql).get(...params);
}

function run(sql, ...params) {
  return open().prepare(sql).run(...params);
}

function exec(sql) {
  open().exec(sql);
}

function tx(fn) {
  const db = open();
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function close() {
  if (!raw) return;
  try {
    raw.close();
  } catch (_e) {
    /* ignore */
  }
  raw = null;
}

module.exports = { all, get, run, exec, tx, close, open, resolveDbPath };
