'use strict';
const crypto = require('node:crypto');
const express = require('express');
const db = require('../db/connection');
const csrf = require('./csrf');
const { listDemoAccounts } = require('./demo-accounts');

const SESSION_COOKIE = 'sid';
const SESSION_MS = 7 * 24 * 3600 * 1000;
const MAX_FAILS = 5;
const WINDOW_MS = 60 * 1000;
const attempts = new Map();

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored) return false;
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const calc = crypto.scryptSync(String(password), parts[1], 64);
  const expected = Buffer.from(parts[2], 'hex');
  if (calc.length !== expected.length) return false;
  return crypto.timingSafeEqual(calc, expected);
}

function createSession(res, userId) {
  const sid = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_MS).toISOString();
  db.run('INSERT INTO sessions(sid, user_id, data_json, expires_at) VALUES (?, ?, ?, ?)', sid, userId, '{}', expires);
  res.cookie(SESSION_COOKIE, sid, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_MS,
    secure: process.env.COOKIE_SECURE === '1',
  });
  return sid;
}

function destroySession(req, res) {
  if (req.sessionId) db.run('DELETE FROM sessions WHERE sid = ?', req.sessionId);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

function attachUser(req, _res, next) {
  req.user = null;
  req.sessionId = null;
  const sid = req.cookies && req.cookies[SESSION_COOKIE];
  if (sid) {
    const row = db.get(
      'SELECT s.sid, s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.sid = ?',
      sid
    );
    if (row && row.status === 'active' && !row.deleted_at && row.expires_at > new Date().toISOString()) {
      req.sessionId = row.sid;
      const user = { ...row };
      delete user.password_hash;
      delete user.expires_at;
      req.user = user;
    } else if (row) {
      db.run('DELETE FROM sessions WHERE sid = ?', sid);
    }
  }
  next();
}

function requireLogin(req, res, next) {
  if (req.user) return next();
  if (req.method === 'GET') {
    return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  }
  return res.status(401).json({ ok: false, error: '未登录' });
}

function nowKey() {
  return Date.now();
}
function isBlocked(key) {
  const rec = attempts.get(key);
  if (!rec) return false;
  if (rec.reset <= nowKey()) {
    attempts.delete(key);
    return false;
  }
  return rec.count >= MAX_FAILS;
}
function fail(key) {
  const now = nowKey();
  let rec = attempts.get(key);
  if (!rec || rec.reset <= now) rec = { count: 0, reset: now + WINDOW_MS };
  rec.count += 1;
  attempts.set(key, rec);
}
function clearFails(key) {
  attempts.delete(key);
}

function safeNext(value) {
  if (typeof value !== 'string') return '/app';
  if (/^\/(app|admin)(\/|$)/.test(value) || value === '/app' || value === '/admin') return value;
  return '/app';
}

const authRouter = express.Router();

authRouter.get('/login', (req, res) => {
  if (req.user) return res.redirect('/app');
  res.render('login', {
    title: '登录 · 个人工作台',
    next: safeNext(req.query.next),
    error: null,
    email: '',
    csrf: res.locals.csrf,
    demoAccounts: listDemoAccounts(),
  });
});

authRouter.post('/login', csrf.verifyCsrf, (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  const password = String((req.body && req.body.password) || '');
  const nextUrl = safeNext(req.body && req.body.next);
  const acctKey = 'acct:' + email;
  const ipKey = 'ip:' + (req.ip || '');
  const renderFail = (msg, status) =>
    res.status(status || 200).render('login', {
      title: '登录 · 个人工作台',
      next: nextUrl,
      error: msg,
      email,
      csrf: res.locals.csrf,
      demoAccounts: listDemoAccounts(),
    });

  if (!email || !password) return renderFail('请填写邮箱和密码');
  if (isBlocked(acctKey) || isBlocked(ipKey)) {
    return renderFail('尝试次数过多，请 1 分钟后再试', 429);
  }
  const user = db.get('SELECT * FROM users WHERE lower(email) = ? AND deleted_at IS NULL', email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    fail(acctKey);
    fail(ipKey);
    return renderFail('邮箱或密码不正确');
  }
  if (user.status === 'invited') {
    return renderFail('账号尚未激活，请使用邀请里的激活链接完成激活');
  }
  if (user.status !== 'active') {
    return renderFail('账号已停用，请联系主理人');
  }
  clearFails(acctKey);
  clearFails(ipKey);
  createSession(res, user.id);
  const accounts = require('./accounts');
  if (accounts.mustChange(user.id)) return res.redirect('/app/me?must_change=1');
  res.redirect(nextUrl);
});

authRouter.post('/logout', csrf.verifyCsrf, (req, res) => {
  destroySession(req, res);
  res.redirect('/login');
});

module.exports = {
  authRouter,
  attachUser,
  requireLogin,
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  SESSION_COOKIE,
};
