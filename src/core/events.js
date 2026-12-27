'use strict';
/**
 * 埋点事件（docs/05 §十二 / docs/07 S5.2）：
 * - 白名单 EVENT_NAMES；公开接口只接受 PUBLIC_EVENT_NAMES（匿名前端 sendBeacon 上报）
 * - 服务端关键事件（inquiry_submit / share_view / module_toggle / search）直接调 track()
 * - 写入失败只记日志，绝不影响业务流程；不存明文 IP（只存 ip_hash），不存搜索关键词原文
 */
const crypto = require('node:crypto');
const db = require('../db/connection');

const EVENT_NAMES = new Set([
  'page_view',
  'portal_course_view',
  'inquiry_submit',
  'share_view',
  'module_toggle',
  'search',
]);

/** 匿名前端（POST /api/public/event）可上报的事件；服务端事件不允许由外部伪造 */
const PUBLIC_EVENT_NAMES = new Set(['page_view', 'portal_course_view']);

const EVENT_LABELS = {
  page_view: '门户页面访问',
  portal_course_view: '课程详情浏览',
  inquiry_submit: '留资提交成功',
  share_view: '分享链接访问',
  module_toggle: '模块开关切换',
  search: '工作台搜索',
};

const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_PER_IP = 60;
const RATE_MAX_PER_ANON = 30;
const buckets = new Map();

function ipHash(ip) {
  return crypto
    .createHash('sha256')
    .update(String(ip || '') + '|' + (process.env.SESSION_SECRET || 'workbench'))
    .digest('hex')
    .slice(0, 32);
}

function cleanText(v, max) {
  if (v === null || v === undefined) return null;
  const s = String(v)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max || 120);
  return s || null;
}

/** 来源 ref：只留常见字符（字母数字 . _ : / -），最长 80 */
function cleanRef(v) {
  const raw = Array.isArray(v) ? v[0] : v;
  const s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!s) return '';
  return /^[A-Za-z0-9._:\/-]{1,80}$/.test(s) ? s : cleanText(s.replace(/[^A-Za-z0-9._:\/-]+/g, '-'), 80) || '';
}

/** meta 只收标量/短数组；禁存关键词原文、联系方式、口令等敏感键 */
const META_KEY_RE = /^[a-z][a-z0-9_]{0,30}$/;
const META_DENY = new Set([
  'keyword',
  'keywords',
  'keyword_raw',
  'kw',
  'q',
  'query',
  'text',
  'phone',
  'mobile',
  'email',
  'password',
  'secret',
  'token',
  'name',
  'body',
  'message',
  'ip',
]);

function cleanMeta(meta) {
  const out = {};
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return out;
  for (const [k, v] of Object.entries(meta)) {
    if (!META_KEY_RE.test(k) || META_DENY.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = cleanText(v, 80);
    else if (Array.isArray(v)) {
      out[k] = v
        .filter((x) => typeof x === 'string' || (typeof x === 'number' && Number.isFinite(x)))
        .slice(0, 10)
        .map((x) => cleanText(String(x), 80));
    }
  }
  return out;
}

function allow(key, max) {
  const now = Date.now();
  if (buckets.size > 5000) {
    for (const [k, b] of buckets) if (now - b.start > RATE_WINDOW_MS) buckets.delete(k);
  }
  const b = buckets.get(key);
  if (!b || now - b.start > RATE_WINDOW_MS) {
    buckets.set(key, { start: now, count: 1 });
    return true;
  }
  b.count += 1;
  return b.count <= max;
}

/** 写入一条事件（任意白名单事件；同步写库、失败不抛错） */
function track(input) {
  try {
    const e = input || {};
    const name = String(e.name || '');
    if (!EVENT_NAMES.has(name)) return { ok: false, code: 400, error: '事件名不在白名单内' };
    const meta = cleanMeta(e.meta);
    const r = db.run(
      'INSERT INTO events(name, path, user_id, anon_id, ref, meta_json, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      name,
      cleanText(e.path, 200),
      e.userId ? Number(e.userId) || null : null,
      cleanText(e.anonId, 64),
      cleanRef(e.ref) || null,
      Object.keys(meta).length ? JSON.stringify(meta) : null,
      e.ip ? ipHash(e.ip) : null,
      new Date().toISOString()
    );
    return { ok: true, id: Number(r.lastInsertRowid) };
  } catch (err) {
    console.error('[events] track failed:', err && err.message);
    return { ok: false, code: 500, error: '事件写入失败' };
  }
}

/** 匿名前端上报入口：白名单 + 同 IP / 同匿名 id 限速 */
function trackPublic(body, ip) {
  const b = body && typeof body === 'object' ? body : {};
  const name = String(b.name || '');
  if (!PUBLIC_EVENT_NAMES.has(name)) return { ok: false, code: 400, error: '事件名不在白名单内' };
  const iph = ipHash(ip);
  if (!allow('ip|' + iph, RATE_MAX_PER_IP)) return { ok: false, code: 429, error: '上报过于频繁' };
  const anonRaw = String(b.anon_id || '').trim();
  const anonId = /^[A-Za-z0-9_-]{8,64}$/.test(anonRaw) ? anonRaw : null;
  if (anonId && !allow('a|' + anonId, RATE_MAX_PER_ANON)) return { ok: false, code: 429, error: '上报过于频繁' };
  const meta = b.meta && typeof b.meta === 'object' ? Object.assign({}, b.meta) : {};
  if (name === 'portal_course_view') {
    const slug = String(meta.course_slug || '');
    if (!/^[a-z0-9-]{1,120}$/i.test(slug)) return { ok: false, code: 400, error: '缺少课程 slug' };
    if (!meta.course_slug) meta.course_slug = slug;
  }
  return track({
    name,
    path: b.path || (name === 'page_view' ? '/' : ''),
    anonId,
    ref: b.ref,
    meta,
    ip,
  });
}

/** 测试用：清空内存限速桶 */
function resetRateLimit() {
  buckets.clear();
}

function eventLabel(name) {
  return EVENT_LABELS[name] || name;
}

module.exports = {
  EVENT_NAMES,
  PUBLIC_EVENT_NAMES,
  EVENT_LABELS,
  ipHash,
  cleanRef,
  cleanMeta,
  track,
  trackPublic,
  resetRateLimit,
  eventLabel,
};
