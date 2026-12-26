'use strict';
const crypto = require('node:crypto');
const db = require('../db/connection');
const { notify } = require('./notify');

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

function hashIp(ip) {
  return crypto
    .createHash('sha256')
    .update(String(ip || '') + '|' + (process.env.SESSION_SECRET || 'workbench'))
    .digest('hex')
    .slice(0, 32);
}

/**
 * 每次成功访问：写 share_views（不存明文 IP）、view_count+1；
 * 第一次被访问时给主理人写 1 条站内通知（type = share_view）。
 */
function recordView(share, req) {
  const ip = (req && req.ip) || '';
  const ua = String((req && req.headers && req.headers['user-agent']) || '').slice(0, 255) || null;
  const referer = String((req && req.headers && req.headers.referer) || '').slice(0, 255) || null;
  const firstView = Number(share.view_count || 0) === 0;
  db.run('INSERT INTO share_views(share_id, ip_hash, ua, referer) VALUES (?, ?, ?, ?)', share.id, hashIp(ip), ua, referer);
  db.run('UPDATE share_links SET view_count = view_count + 1 WHERE id = ?', share.id);
  const viewCount = Number(share.view_count || 0) + 1;
  if (firstView) {
    const owner = db.get('SELECT id FROM users WHERE is_owner = 1 AND deleted_at IS NULL ORDER BY id LIMIT 1');
    if (owner) {
      notify(
        owner.id,
        'share_view',
        '分享链接首次被访问',
        '/admin/shares',
        '链接 #' + share.id + '（' + share.resource_type + ' #' + share.resource_id + '）刚被第一位访客打开；可在「系统管理 · 分享链接」查看访问统计。'
      );
    }
  }
  return { firstView, viewCount };
}

function findShareById(id) {
  return db.get('SELECT * FROM share_links WHERE id = ?', id) || null;
}

function revokeShare(id, at) {
  const now = at || new Date().toISOString();
  const res = db.run('UPDATE share_links SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', now, id);
  return Number(res.changes) > 0;
}

/** 详情抽屉里的「分享」表单定义（与门户配置端 / 抽屉渲染共用字段格式） */
function shareForm(resource) {
  return {
    title: '生成分享链接（只读 · 可设密码 / 有效期 / 水印）',
    action: '/admin/shares',
    submit: '生成只读分享链接',
    hidden: { resource },
    fields: [
      {
        name: 'expires',
        label: '有效期',
        type: 'select',
        value: '7',
        options: [
          { value: '1', label: '1 天' },
          { value: '7', label: '7 天' },
          { value: '30', label: '30 天' },
          { value: '0', label: '永久' },
        ],
      },
      { name: 'password', label: '访问密码（选填）', type: 'text', value: '', placeholder: '留空 = 不设密码；至少 4 位' },
      { name: 'watermark_text', label: '水印文字', type: 'text', value: '仅限受邀查阅' },
      { name: 'allow_download', label: '允许下载附件（资产类有效）', type: 'checkbox', value: false, single: true },
    ],
  };
}

module.exports = {
  generateToken,
  hashPassword,
  verifyPassword,
  createShare,
  resolveShare,
  recordView,
  findShareById,
  revokeShare,
  shareForm,
};
