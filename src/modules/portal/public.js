'use strict';
/**
 * 对外门户（匿名只读）：/、/courses、/courses/:slug、/cases、/cases/:slug、/reviews、/about、/book。
 * B0 只渲染 publish_state = public 的演示数据；白名单列查询，不读内部字段。
 */
const express = require('express');
const db = require('../../db/connection');
const ui = require('../../core/ui');
const { ICONS } = require('../../core/icons');

const router = express.Router();

const NAV = [
  { href: '/', label: '首页' },
  { href: '/courses', label: '课程' },
  { href: '/cases', label: '案例' },
  { href: '/reviews', label: '评价' },
  { href: '/about', label: '关于' },
];

const LEVELS = [
  { code: 'frontline', label: '一线员工' },
  { code: 'middle', label: '中层管理者' },
  { code: 'exec', label: '高层管理者' },
];

function section(key) {
  const row = db.get("SELECT key, title, content_md FROM portal_sections WHERE key = ? AND publish_state = 'public'", key);
  return row || null;
}

function publicCourses() {
  return db.all(
    `SELECT id, slug, title, subtitle, summary, target_levels_json, duration_min, deliverables, tags_json, sort_order
     FROM courses WHERE deleted_at IS NULL AND publish_state = 'public' AND status = 'active' ORDER BY sort_order, id`
  );
}

function publicCases() {
  return db.all(
    `SELECT id, slug, title, client_display_name, industry, target_levels_json, challenge_md, approach_md, result_metrics_json, related_course_ids_json, sort_order
     FROM cases WHERE deleted_at IS NULL AND publish_state = 'public' ORDER BY sort_order, id`
  );
}

function publicHighlights() {
  return db.all(
    `SELECT h.id, h.text, h.direction, d.title AS delivery_title, d.start_at, s.title AS survey_title
     FROM feedback_highlights h
     JOIN surveys s ON s.id = h.survey_id
     JOIN deliveries d ON d.id = h.delivery_id
     WHERE h.is_public = 1 AND h.direction = 'pos' AND d.publish_report = 1 AND d.deleted_at IS NULL
     ORDER BY h.sort_order, h.id`
  );
}

function courseCard(k) {
  return {
    slug: k.slug,
    title: k.title,
    subtitle: k.subtitle || '',
    summary: k.summary || '',
    levels: ui.parseJson(k.target_levels_json, []).map((c) => ui.LEVEL_LABELS[c] || c),
    tags: ui.parseJson(k.tags_json, []),
    duration: k.duration_min ? k.duration_min + ' 分钟' : '—',
    deliverables: k.deliverables || '',
  };
}

function caseCard(cs) {
  const metrics = ui.parseJson(cs.result_metrics_json, []);
  return {
    slug: cs.slug,
    title: cs.title,
    client: cs.client_display_name || '某企业',
    industry: cs.industry || '—',
    levels: ui.parseJson(cs.target_levels_json, []).map((c) => ui.LEVEL_LABELS[c] || c),
    metrics: metrics.slice(0, 3),
  };
}

function activeNav(pathname) {
  return NAV.map((n) => {
    let active;
    if (n.href === '/') active = pathname === '/';
    else active = pathname === n.href || pathname.startsWith(n.href + '/');
    return Object.assign({}, n, { active });
  });
}

function renderPortal(res, view, data, status) {
  const payload = Object.assign(
    {
      icons: ICONS,
      nav: activeNav(res.req.path || '/'),
      foot: section('footer'),
      contact: section('contact'),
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

function splitStats(sec) {
  if (!sec || !sec.content_md) return [];
  return String(sec.content_md)
    .split('\n')
    .map((line) => line.split('|'))
    .filter((p) => p.length >= 2)
    .map((p) => ({ value: p[0].trim(), label: p[1].trim() }));
}

router.get('/', (req, res) => {
  const hero = section('hero');
  const about = section('about');
  const publicAssets = require('../assets/service')
    .listPublicAssets()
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
    stats: splitStats(section('stats')),
    about,
    courses: publicCourses().slice(0, 3).map(courseCard),
    cases: publicCases().slice(0, 3).map(caseCard),
    highlights: publicHighlights().slice(0, 3),
    publicAssets,
  });
});

router.get('/courses', (req, res) => {
  const level = LEVELS.some((l) => l.code === req.query.level) ? String(req.query.level) : '';
  const all = publicCourses().map(courseCard);
  const courses = level ? all.filter((c) => c.levels.some((lv) => lv === (ui.LEVEL_LABELS[level] || level))) : all;
  const filters = [{ label: '全部课程', href: '/courses', on: !level }].concat(
    LEVELS.map((l) => ({ label: l.label, href: '/courses?level=' + l.code, on: level === l.code }))
  );
  renderPortal(res, 'portal/courses', {
    title: '课程目录',
    pageTitle: '课程目录',
    filters,
    courses,
  });
});

router.get('/courses/:slug', (req, res) => {
  const row = publicCourses().find((k) => k.slug === req.params.slug);
  if (!row) return renderPortal(res, 'portal/missing', { title: '课程不存在', pageTitle: '课程' }, 404);
  const version = db.get(
    `SELECT version_no, outline_md, highlights FROM course_versions
     WHERE course_id = ? AND publish_state = 'public' ORDER BY is_current DESC, id DESC LIMIT 1`,
    row.id
  );
  const relatedCases = publicCases()
    .filter((cs) => ui.parseJson(cs.related_course_ids_json, []).includes(row.id))
    .map(caseCard);
  renderPortal(res, 'portal/course', {
    title: row.title,
    pageTitle: '课程详情',
    course: courseCard(row),
    version: version || null,
    outline: version && version.outline_md ? String(version.outline_md).split('\n') : [],
    relatedCases,
  });
});

router.get('/cases', (req, res) => {
  const level = LEVELS.some((l) => l.code === req.query.level) ? String(req.query.level) : '';
  const all = publicCases().map(caseCard);
  const cases = level ? all.filter((c) => c.levels.some((lv) => lv === (ui.LEVEL_LABELS[level] || level))) : all;
  const filters = [{ label: '全部案例', href: '/cases', on: !level }].concat(
    LEVELS.map((l) => ({ label: l.label, href: '/cases?level=' + l.code, on: level === l.code }))
  );
  renderPortal(res, 'portal/cases', {
    title: '客户案例',
    pageTitle: '客户案例',
    filters,
    cases,
  });
});

router.get('/cases/:slug', (req, res) => {
  const cs = publicCases().find((c) => c.slug === req.params.slug);
  if (!cs) return renderPortal(res, 'portal/missing', { title: '案例不存在', pageTitle: '案例' }, 404);
  const relatedIds = ui.parseJson(cs.related_course_ids_json, []);
  const relatedCourses = publicCourses().filter((k) => relatedIds.includes(k.id)).map(courseCard);
  renderPortal(res, 'portal/case', {
    title: cs.title,
    pageTitle: '案例详情',
    item: Object.assign({}, caseCard(cs), {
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
    highlights: publicHighlights().map((h) => ({
      id: h.id,
      text: h.text,
      source: (h.delivery_title || '培训场次') + (h.start_at ? ' · ' + ui.fmtDate(h.start_at) : ''),
    })),
  });
});

router.get('/about', (req, res) => {
  const about = section('about');
  renderPortal(res, 'portal/about', {
    title: '关于讲师',
    pageTitle: '关于讲师',
    about,
    items: splitStats(section('stats')),
  });
});

router.get('/book', (req, res) => {
  const preselect = publicCourses().find((k) => k.slug === req.query.course) || null;
  renderPortal(res, 'portal/book', {
    title: '预约沟通',
    pageTitle: '预约沟通',
    preselect: preselect ? courseCard(preselect) : null,
    courses: publicCourses().map(courseCard),
  });
});

module.exports = router;
