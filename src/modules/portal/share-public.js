'use strict';
/**
 * 受控分享页（匿名，独立于工作台与门户）：GET /s/:token、POST /s/:token、GET /s/:token/download。
 * 校验顺序：存在 → 未回收 → 未过期 → 密码 → 对象仍可分享；成功渲染写 share_views 且 view_count+1。
 */
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const db = require('../../db/connection');
const ui = require('../../core/ui');
const shareCore = require('../../core/share');
const { verifyCsrf } = require('../../core/csrf');
const events = require('../../core/events');
const { UPLOAD_ROOT } = require('../assets/service');

const router = express.Router();

const ERROR_PAGES = {
  not_found: { status: 404, title: '链接不存在', message: '这个分享链接不存在，请确认链接是否完整。' },
  revoked: { status: 410, title: '链接已失效', message: '该分享链接已被回收，无法继续查看。' },
  expired: { status: 410, title: '链接已过期', message: '该分享链接已超过有效期，请联系主理人重新生成。' },
  unavailable: { status: 404, title: '内容已不可用', message: '该分享链接对应的内容已下线或被删除。' },
  no_download: { status: 403, title: '未开启附件下载', message: '该分享链接没有允许下载附件。' },
  no_file: { status: 404, title: '文件不可用', message: '附件文件不存在，无法下载。' },
};

const TYPE_LABELS = { course: '课程', case: '案例', report: '场次报告', asset: '资产' };

function unlockValue(share) {
  return crypto
    .createHmac('sha256', process.env.SESSION_SECRET || 'workbench')
    .update('share-unlock|' + share.id + '|' + share.token + '|' + share.password_hash)
    .digest('hex')
    .slice(0, 32);
}

function unlockCookieName(share) {
  return 'sh_' + share.id;
}

function isUnlocked(req, share) {
  if (!share.password_hash) return true;
  const got = (req.cookies && req.cookies[unlockCookieName(share)]) || '';
  const expect = unlockValue(share);
  if (got.length !== expect.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expect));
}

function renderShare(res, data, status) {
  res.status(status || 200);
  res.render('share', Object.assign({ csrf: res.locals.csrf || '', title: '受控分享' }, data));
}

function renderError(res, reason) {
  const info = ERROR_PAGES[reason] || ERROR_PAGES.unavailable;
  return renderShare(
    res,
    { mode: 'error', title: info.title, errTitle: info.title, errMessage: info.message },
    info.status
  );
}

function renderPassword(res, share, error, status) {
  return renderShare(
    res,
    {
      mode: 'password',
      title: '请输入访问密码',
      share: { token: share.token },
      typeLabel: TYPE_LABELS[share.resource_type] || '',
      error: error || '',
    },
    status || 200
  );
}

/* -------------------- 只读内容（按对象白名单字段） -------------------- */

function loadCourse(id) {
  const k = db.get(
    "SELECT id, title, subtitle, summary, target_levels_json, duration_min, deliverables, tags_json FROM courses WHERE id = ? AND deleted_at IS NULL AND publish_state IN ('internal','public')",
    id
  );
  if (!k) return null;
  const version = db.get(
    `SELECT version_no, outline_md, highlights FROM course_versions
     WHERE course_id = ? ORDER BY is_current DESC, id DESC LIMIT 1`,
    k.id
  );
  return {
    type: 'course',
    title: k.title,
    item: {
      title: k.title,
      subtitle: k.subtitle || '',
      summary: k.summary || '',
      levels: ui.parseJson(k.target_levels_json, []).map((c) => ui.LEVEL_LABELS[c] || c),
      tags: ui.parseJson(k.tags_json, []),
      duration: k.duration_min ? k.duration_min + ' 分钟' : '—',
      deliverables: k.deliverables || '',
      version: version ? { version_no: version.version_no || '当前版' } : null,
      outline: version && version.outline_md ? String(version.outline_md).split('\n').filter((l) => l.trim() !== '') : [],
      highlights: version && version.highlights ? version.highlights : '',
    },
  };
}

function loadCase(id) {
  const cs = db.get(
    "SELECT id, title, client_display_name, industry, target_levels_json, result_metrics_json, challenge_md, approach_md FROM cases WHERE id = ? AND deleted_at IS NULL AND publish_state IN ('internal','public')",
    id
  );
  if (!cs) return null;
  return {
    type: 'case',
    title: cs.title,
    item: {
      title: cs.title,
      client: cs.client_display_name || '某企业',
      industry: cs.industry || '—',
      levels: ui.parseJson(cs.target_levels_json, []).map((c) => ui.LEVEL_LABELS[c] || c),
      metrics: ui.parseJson(cs.result_metrics_json, []),
      challenge: cs.challenge_md || '—',
      approach: cs.approach_md || '—',
    },
  };
}

function loadReport(id) {
  const d = db.get(
    'SELECT id, title, start_at FROM deliveries WHERE id = ? AND deleted_at IS NULL',
    id
  );
  if (!d) return null;
  const survey = db.get('SELECT * FROM surveys WHERE delivery_id = ? ORDER BY id DESC LIMIT 1', d.id);
  if (!survey) return null;
  const scores = db.all(
    'SELECT dimension, avg_score, sample_n, distribution_json FROM survey_scores WHERE survey_id = ? ORDER BY id',
    survey.id
  );
  const overallQ = db.get(
    'SELECT dimension FROM survey_questions WHERE survey_id = ? AND is_overall = 1 ORDER BY qno, id LIMIT 1',
    survey.id
  );
  const overallDim = overallQ ? overallQ.dimension : scores.length ? scores[0].dimension : '';
  const overallScore = scores.find((s) => s.dimension === overallDim) || scores[0] || null;
  const distObj = overallScore ? ui.parseJson(overallScore.distribution_json, {}) : {};
  const distribution = Object.entries(distObj)
    .map(([key, count]) => ({ key, count: Number(count) }))
    .sort((a, b) => Number(b.key) - Number(a.key));
  const maxCount = distribution.reduce((m, x) => Math.max(m, x.count), 0) || 1;
  const dims = scores.map((s) => ({
    dimension: s.dimension,
    avg: s.avg_score === null || s.avg_score === undefined ? null : Number(s.avg_score),
    avgText: s.avg_score === null || s.avg_score === undefined ? '—' : Number(s.avg_score).toFixed(2),
    sample_n: s.sample_n,
    pct: s.avg_score === null || s.avg_score === undefined ? 0 : Math.max(0, Math.min(100, (Number(s.avg_score) / 5) * 100)),
  }));
  const highlights = db.all(
    "SELECT text FROM feedback_highlights WHERE delivery_id = ? AND is_public = 1 AND direction = 'pos' ORDER BY sort_order, id",
    d.id
  );
  return {
    type: 'report',
    title: d.title + ' · 场次报告',
    item: {
      title: d.title,
      startText: ui.fmtDate(d.start_at),
      surveyTitle: survey.title || '课后反馈',
      sampleCount: Number(survey.submitted_count || 0),
      overallAvg: overallScore && overallScore.avg_score !== null && overallScore.avg_score !== undefined
        ? Number(overallScore.avg_score).toFixed(2)
        : '—',
      dims,
      distribution: distribution.map((x) => ({ key: x.key, count: x.count, pct: Math.round((x.count / maxCount) * 100) })),
      highlights: highlights.map((h) => h.text),
    },
  };
}

function loadAsset(id) {
  const a = db.get(
    "SELECT id, name, type, size_bytes, tags_json, created_at, external_url, storage_path FROM assets WHERE id = ? AND deleted_at IS NULL AND publish_state IN ('internal','public')",
    id
  );
  if (!a) return null;
  return {
    type: 'asset',
    title: a.name,
    item: {
      name: a.name,
      typeLabel: ui.statusText(a.type),
      sizeText: a.type === 'link' ? '外链' : ui.fmtBytes(a.size_bytes),
      tags: ui.parseJson(a.tags_json, []),
      createdText: ui.fmtDate(a.created_at),
      externalUrl: a.type === 'link' ? a.external_url || '' : '',
      hasFile: !!a.storage_path,
    },
  };
}

function loadShareContent(share) {
  let loaded = null;
  if (share.resource_type === 'course') loaded = loadCourse(share.resource_id);
  else if (share.resource_type === 'case') loaded = loadCase(share.resource_id);
  else if (share.resource_type === 'report') loaded = loadReport(share.resource_id);
  else if (share.resource_type === 'asset') loaded = loadAsset(share.resource_id);
  if (!loaded) return null;
  return {
    resourceType: loaded.type,
    typeLabel: TYPE_LABELS[loaded.type] || loaded.type,
    title: loaded.title,
    item: loaded.item,
  };
}

/* -------------------- 路由 -------------------- */

router.get('/s/:token', (req, res) => {
  const r = shareCore.resolveShare(req.params.token);
  if (!r.ok) return renderError(res, r.reason);
  const share = r.share;
  if (!isUnlocked(req, share)) return renderPassword(res, share, '');
  const content = loadShareContent(share);
  if (!content) return renderError(res, 'unavailable');
  shareCore.recordView(share, req);
  events.track({
    name: 'share_view',
    path: '/s/[token]',
    ref: events.cleanRef(req.query && req.query.ref),
    ip: req.ip,
    meta: { share_id: share.id, resource_type: share.resource_type },
  });
  const view = {
    mode: 'content',
    title: content.title,
    share: { token: share.token },
    resourceType: content.resourceType,
    typeLabel: content.typeLabel,
    item: content.item,
    watermark: share.watermark_text || '仅限受邀查阅',
    allowDownload: Number(share.allow_download) === 1,
  };
  return renderShare(res, view, 200);
});

router.post('/s/:token', verifyCsrf, (req, res) => {
  const r = shareCore.resolveShare(req.params.token);
  if (!r.ok) return renderError(res, r.reason);
  const share = r.share;
  if (!share.password_hash) return res.redirect(303, '/s/' + encodeURIComponent(share.token));
  const password = (req.body && req.body.password) || '';
  if (!shareCore.verifyPassword(password, share.password_hash)) {
    return renderPassword(res, share, '访问密码错误，请重新输入。', 401);
  }
  res.cookie(unlockCookieName(share), unlockValue(share), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/s/' + share.token,
    maxAge: 2 * 60 * 60 * 1000,
  });
  return res.redirect(303, '/s/' + encodeURIComponent(share.token));
});

router.get('/s/:token/download', (req, res) => {
  const r = shareCore.resolveShare(req.params.token);
  if (!r.ok) return renderError(res, r.reason);
  const share = r.share;
  if (!isUnlocked(req, share)) return renderPassword(res, share, '');
  if (share.resource_type !== 'asset' || Number(share.allow_download) !== 1) {
    return renderError(res, 'no_download');
  }
  const a = db.get(
    "SELECT id, name, type, size_bytes, tags_json, created_at, external_url, storage_path FROM assets WHERE id = ? AND deleted_at IS NULL AND publish_state IN ('internal','public')",
    share.resource_id
  );
  if (!a) return renderError(res, 'unavailable');
  if (a.type === 'link') {
    if (!a.external_url || !/^https?:\/\//i.test(a.external_url)) return renderError(res, 'no_file');
    return res.redirect(302, a.external_url);
  }
  if (!a.storage_path) return renderError(res, 'no_file');
  const abs = path.join(UPLOAD_ROOT, String(a.storage_path));
  if (!abs.startsWith(UPLOAD_ROOT + path.sep)) return renderError(res, 'no_file');
  if (!fs.existsSync(abs)) return renderError(res, 'no_file');
  const ext = path.extname(abs);
  const downloadName = ext && !a.name.toLowerCase().endsWith(ext.toLowerCase()) ? a.name + ext : a.name;
  return res.download(abs, downloadName);
});

module.exports = router;
