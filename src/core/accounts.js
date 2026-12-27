'use strict';
const crypto = require('node:crypto');
const db = require('../db/connection');
const { hashPassword } = require('./auth');

const INVITE_DAYS = 7;

function nowIso() {
  return new Date().toISOString();
}

function genTempPassword(len = 12) {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const pool = letters + digits;
  const bytes = crypto.randomBytes(len);
  let out = letters[bytes[0] % letters.length] + digits[bytes[1] % digits.length];
  for (let i = 2; i < len; i++) out += pool[bytes[i] % pool.length];
  return out;
}

function setSetting(key, value) {
  db.run(
    "INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    key,
    value,
    nowIso()
  );
}

function getSetting(key) {
  const row = db.get('SELECT value FROM settings WHERE key = ?', key);
  return row ? row.value : null;
}

function deleteSetting(key) {
  db.run('DELETE FROM settings WHERE key = ?', key);
}

/** 生成一次性激活链接（7 天有效），同一用户重复邀请会覆盖旧链接 */
function createInvite(userId, email) {
  const token = crypto.randomBytes(24).toString('hex');
  const expires = new Date(Date.now() + INVITE_DAYS * 24 * 3600 * 1000).toISOString();
  setSetting('invite:' + token, JSON.stringify({ user_id: userId, email, expires_at: expires, created_at: nowIso() }));
  setSetting('invite_user:' + userId, token);
  return { token, expires_at: expires, url: '/activate/' + token };
}

function findInvite(token) {
  const raw = getSetting('invite:' + token);
  if (!raw) return null;
  let data;
  try {
    data = JSON.parse(raw);
  } catch (_e) {
    return null;
  }
  return {
    token,
    user_id: data.user_id,
    email: data.email,
    expires_at: data.expires_at,
    created_at: data.created_at,
    expired: String(data.expires_at || '') < nowIso(),
  };
}

function pendingInviteForUser(userId) {
  const token = getSetting('invite_user:' + userId);
  if (!token) return null;
  const inv = findInvite(token);
  if (!inv || inv.expired) return null;
  return inv;
}

function consumeInvite(token, userId) {
  deleteSetting('invite:' + token);
  if (userId) deleteSetting('invite_user:' + userId);
}

function markMustChange(userId) {
  setSetting('must_change:' + userId, '1');
}

function mustChange(userId) {
  return getSetting('must_change:' + userId) === '1';
}

function clearMustChange(userId) {
  deleteSetting('must_change:' + userId);
}

/** 临时密码账号：生成密码并写入哈希，返回明文（仅本次显示一次） */
function setTempPassword(userId) {
  const password = genTempPassword(12);
  db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashPassword(password), nowIso(), userId);
  markMustChange(userId);
  return password;
}

module.exports = {
  INVITE_DAYS,
  createInvite,
  findInvite,
  pendingInviteForUser,
  consumeInvite,
  markMustChange,
  mustChange,
  clearMustChange,
  setTempPassword,
  genTempPassword,
};
