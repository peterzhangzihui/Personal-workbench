'use strict';
const crypto = require('node:crypto');
const db = require('../db/connection');

const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateToken(length = 22) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(8).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return salt + '$' + hash;
}

function verifyPassword(password, stored) {
  if (!stored) return true;
  const parts = String(stored).split('$');
  if (parts.length !== 2) return false;
  const calc = crypto.scryptSync(String(password), parts[0], 32);
  const expected = Buffer.from(parts[1], 'hex');
  return calc.length === expected.length && crypto.timingSafeEqual(calc, expected);
}

function createShare(ctx, data) {
  const token = generateToken(22);
  db.run(
    'INSERT INTO share_links(token, resource_type, resource_id, allow_download, password_hash, expires_at, watermark_text, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    token,
    data.resourceType,
    data.resourceId,
    data.allowDownload ? 1 : 0,
    data.password ? hashPassword(data.password) : null,
    data.expiresAt || null,
    data.watermarkText || '仅限受邀查阅',
    ctx.user.id
  );
  return token;
}

function resolveShare(token) {
  const row = db.get('SELECT * FROM share_links WHERE token = ?', token);
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.revoked_at) return { ok: false, reason: 'revoked' };
  if (row.expires_at && row.expires_at < new Date().toISOString()) return { ok: false, reason: 'expired' };
  return { ok: true, share: row };
}

module.exports = { generateToken, hashPassword, verifyPassword, createShare, resolveShare };
