'use strict';
/**
 * 对外门户（匿名只读）：/、/courses、/courses/:slug、/cases、/cases/:slug、/reviews、/about、/book。
 * 只查 publish_state = 'public' 的白名单列；留资提交走 POST /api/public/inquiry。
 */
const express = require('express');
const db = require('../../db/connection');
const ui = require('../../core/ui');
const { ICONS } = require('../../core/icons');
const events = require('../../core/events');
const svc = require('./service');

const router = express.Router();

const NAV = [
  { href: '/', label: '首页' },
  { href: '/courses', label: '课程' },
  { href: '/cases', label: '案例' },
  { href: '/reviews', label: '评价' },
  { href: '/about', label: '关于' },
];

function activeNav(pathname) {
  return NAV.map((n) => {
    let active;
    if (n.href === '/') active = pathname === '/';
    else active = pathname === n.href || pathname.startsWith(n.href + '/');
    return Object.assign({}, n, { active });
  });
}

function renderPortal(res, view, data, status) {
  const req = res.req || {};
  const track = [{ name: 'page_view', path: req.path || '/', ref: events.cleanRef(req.query && req.query.ref) }].concat(
    data && Array.isArray(data.trackExtra) ? data.trackExtra : []
  );
  const payload = Object.assign(
    {
      icons: ICONS,
      nav: activeNav(req.path || '/'),
      foot: svc.sectionPublic('footer'),
      contact: svc.sectionPublic('contact'),
      track,
    },
    data
  );
  res.status(status || 200);
  res.render(view, payload, (err, html) => {
    if (err) {
      console.error('[portal] view failed:', view, err);
      return res.status(500).send('门户页面渲染失败');
    }
    res.render('portal-layout', Object.assign({}, payload, { body: html }), (err2, full) => {
      if (err2) {
        console.error('[portal] layout failed:', err2);
        return res.status(500).send('门户页面渲染失败');
      }
      res.send(full);
    });
  });
}

router.get('/', (req, res) => {
  const hero = svc.sectionPublic('hero');
  const about = svc.sectionPublic('about');
  const publicAssets = svc
    .publicAssets()
    .slice(0, 12)
    .map((a) => ({
      id: a.id,
      name: a.name,
      typeLabel: ui.statusText(a.type),
      size: a.type === 'link' ? '' : ui.fmtBytes(a.size_bytes),
      tags: ui.parseJson(a.tags_json, []),
    }));
  renderPortal(res, 'portal/home', {
    title: hero ? hero.title : '企业 AI 实战培训',
    pageTitle: '首页',
    hero: hero ? { title: hero.title, content: hero.content_md || '' } : { title: '企业 AI 实战培训', content: '' },
    stats: svc.splitStats(svc.sectionPublic('stats')),
    about,
    courses: svc.publicCourses().slice(0, 3).map(svc.courseCard),
    cases: svc.publicCases().slice(0, 3).map(svc.caseCard),
    highlights: svc.publicHighlights().slice(0, 3),
    publicAssets,
  });
});

router.get('/courses', (req, res) => {
  const level = svc.LEVELS.some((l) => l.code === req.query.level) ? String(req.query.level) : '';
  const all = svc.publicCourses().map(svc.courseCard);
  const courses = level ? all.filter((c) => c.levels.some((lv) => lv === (ui.LEVEL_LABELS[level] || level))) : all;
  const filters = [{ label: '全部课程', href: '/courses', on: !level }].concat(
    svc.LEVELS.map((l) => ({ label: l.label, href: '/courses?level=' + l.code, on: level === l.code }))
  );
  renderPortal(res, 'portal/courses', {
    title: '课程目录',
    pageTitle: '课程目录',
    filters,
    courses,
  });
});

router.get('/courses/:slug', (req, res) => {
  const row = svc.publicCourses().find((k) => k.slug === req.params.slug);
  if (!row) return renderPortal(res, 'portal/missing', { title: '课程不存在', pageTitle: '课程' }, 404);
  const version = db.get(
    `SELECT version_no, outline_md, highlights FROM course_versions
     WHERE course_id = ? AND publish_state = 'public' ORDER BY is_current DESC, id DESC LIMIT 1`,
    row.id
  );
  const relatedCases = svc
    .publicCases()
    .filter((cs) => ui.parseJson(cs.related_course_ids_json, []).includes(row.id))
    .map(svc.caseCard);
  renderPortal(res, 'portal/course', {
    title: row.title,
    pageTitle: '课程详情',
    course: svc.courseCard(row),
    version: version || null,
    outline: version && version.outline_md ? String(version.outline_md).split('\n') : [],
    relatedCases,
    trackExtra: [{ name: 'portal_course_view', path: '/courses/' + row.slug, meta: { course_slug: row.slug } }],
  });
});

router.get('/cases', (req, res) => {
  const level = svc.LEVELS.some((l) => l.code === req.query.level) ? String(req.query.level) : '';
  const all = svc.publicCases().map(svc.caseCard);
  const cases = level ? all.filter((c) => c.levels.some((lv) => lv === (ui.LEVEL_LABELS[level] || level))) : all;
  const filters = [{ label: '全部案例', href: '/cases', on: !level }].concat(
    svc.LEVELS.map((l) => ({ label: l.label, href: '/cases?level=' + l.code, on: level === l.code }))
  );
  renderPortal(res, 'portal/cases', {
    title: '客户案例',
    pageTitle: '客户案例',
    filters,
    cases,
  });
});

router.get('/cases/:slug', (req, res) => {
  const cs = svc.publicCases().find((c) => c.slug === req.params.slug);
  if (!cs) return renderPortal(res, 'portal/missing', { title: '案例不存在', pageTitle: '案例' }, 404);
  const relatedIds = ui.parseJson(cs.related_course_ids_json, []);
  const relatedCourses = svc.publicCourses().filter((k) => relatedIds.includes(k.id)).map(svc.courseCard);
  renderPortal(res, 'portal/case', {
    title: cs.title,
    pageTitle: '案例详情',
    item: Object.assign({}, svc.caseCard(cs), {
      challenge: cs.challenge_md || '',
      approach: cs.approach_md || '',
      metrics: ui.parseJson(cs.result_metrics_json, []),
    }),
    relatedCourses,
  });
});

router.get('/reviews', (req, res) => {
  renderPortal(res, 'portal/reviews', {
    title: '学员评价',
    pageTitle: '学员评价',
    highlights: svc.publicHighlights().map((h) => ({
      id: h.id,
      text: h.text,
      source: (h.delivery_title || '培训场次') + (h.start_at ? ' · ' + ui.fmtDate(h.start_at) : ''),
    })),
  });
});

router.get('/about', (req, res) => {
  const about = svc.sectionPublic('about');
  renderPortal(res, 'portal/about', {
    title: '关于讲师',
    pageTitle: '关于讲师',
    about,
    items: svc.splitStats(svc.sectionPublic('stats')),
  });
});

router.get('/book', (req, res) => {
  const preselect = svc.publicCourses().find((k) => k.slug === req.query.course) || null;
  renderPortal(res, 'portal/book', {
    title: '预约沟通',
    pageTitle: '预约沟通',
    preselect: preselect ? svc.courseCard(preselect) : null,
    courses: svc.publicCourses().map(svc.courseCard),
    sent: req.query.ok === '1',
    err: req.query.err ? String(req.query.err) : '',
  });
});

/* -------------------- 留资 API（匿名） -------------------- */

router.post('/api/public/inquiry', (req, res) => {
  const body = req.body || {};
  const wantsJson = req.is('application/json') || req.xhr || /application\/json/.test(String(req.headers.accept || ''));
  const courseSlug = /^[a-z0-9-]{1,120}$/i.test(String(body.course || '')) ? String(body.course) : '';
  const backWith = (params) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) sp.set(k, String(v));
    return '/book' + (sp.toString() ? '?' + sp.toString() : '');
  };
  let r;
  try {
    r = svc.submitInquiry(body, { ip: req.ip, sourcePage: body.source_page || '/book' });
  } catch (err) {
    console.error('[inquiry] submit failed:', err && err.message);
    r = { ok: false, code: 500, msg: '提交失败，请稍后再试' };
  }
  if (wantsJson) {
    if (r.ok) return res.status(r.silent ? 200 : 201).json({ ok: true, inquiry_id: r.inquiryId || null, lead_id: r.leadId || null });
    return res.status(r.code || 400).json({ ok: false, error: r.msg });
  }
  if (r.ok) return res.redirect(303, backWith({ ok: '1', course: courseSlug }));
  return res.redirect(303, backWith({ err: r.msg, course: courseSlug }));
});

/* -------------------- 埋点上报（匿名，docs/05 §十二） -------------------- */

const eventBody = express.text({ type: ['text/plain', 'application/json'], limit: '10kb' });

router.post('/api/public/event', eventBody, (req, res) => {
  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (_e) {
      body = null;
    }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: '上报内容格式不正确' });
  }
  const r = events.trackPublic(body, req.ip);
  if (!r.ok) return res.status(r.code || 400).json({ ok: false, error: r.error });
  return res.status(204).end();
});

module.exports = router;
