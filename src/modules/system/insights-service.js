'use strict';
/**
 * 迭代看板（/admin/insights，docs/07 S5.2）：
 * 只读 events 表 + 关联课程 / 分享链接名称；窗口近 30 / 90 天可切换；支持 CSV 导出。
 * 数字口径全部来自 events 表，不读业务表（课程标题、分享 token 仅用于展示名称）。
 */
const db = require('../../db/connection');
const ui = require('../../core/ui');
const { toCsv, stamp } = require('../../core/export');
const events = require('../../core/events');
const { ADMIN_TABS } = require('./service');

const DAY_OPTIONS = [30, 90];

function parseDays(raw) {
  return String(raw === undefined || raw === null ? '' : raw) === '90' ? 90 : 30;
}

function sinceIso(days) {
  return new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
}

function countOf(name, cutoff) {
  return Number(db.get('SELECT COUNT(*) AS n FROM events WHERE name = ? AND created_at >= ?', name, cutoff).n);
}

function withBars(list) {
  const max = list.reduce((m, x) => Math.max(m, x.count), 0);
  return list.map((x) => Object.assign({}, x, { pct: max > 0 ? Math.round((x.count / max) * 100) : 0 }));
}

/** 计算窗口内全部看板数字（纯读，供页面与 CSV 共用） */
function computeInsights(daysRaw) {
  const days = parseDays(daysRaw);
  const cutoff = sinceIso(days);

  const totals = {};
  for (const name of events.EVENT_NAMES) totals[name] = countOf(name, cutoff);

  const visitors = Number(
    db.get(
      `SELECT COUNT(*) AS n FROM (
         SELECT DISTINCT COALESCE(anon_id, CASE WHEN user_id IS NOT NULL THEN 'u' || user_id ELSE ip_hash END) AS k
         FROM events WHERE name = 'page_view' AND created_at >= ?
       )`,
      cutoff
    ).n
  );

  const inquiryRate = totals.page_view > 0 ? ((totals.inquiry_submit / totals.page_view) * 100).toFixed(1) : '0.0';

  const courseTop = withBars(
    db
      .all(
        `SELECT json_extract(e.meta_json, '$.course_slug') AS slug, COUNT(*) AS n
         FROM events e
         WHERE e.name = 'portal_course_view' AND e.created_at >= ?
           AND json_extract(e.meta_json, '$.course_slug') IS NOT NULL
         GROUP BY slug ORDER BY n DESC, slug ASC LIMIT 10`,
        cutoff
      )
      .map((r) => {
        const c = db.get('SELECT title FROM courses WHERE slug = ?', r.slug);
        return { key: String(r.slug), label: c ? c.title : String(r.slug), sub: '课程 slug：' + r.slug, count: Number(r.n) };
      })
  );

  const shareTop = withBars(
    db
      .all(
        `SELECT json_extract(e.meta_json, '$.share_id') AS sid, COUNT(*) AS n
         FROM events e
         WHERE e.name = 'share_view' AND e.created_at >= ?
           AND json_extract(e.meta_json, '$.share_id') IS NOT NULL
         GROUP BY sid ORDER BY n DESC, sid ASC LIMIT 10`,
        cutoff
      )
      .map((r) => {
        const sid = Number(r.sid) || 0;
        const s = db.get('SELECT id, token, revoked_at FROM share_links WHERE id = ?', sid);
        let label;
        if (!s) label = '分享 #' + sid + '（链接已删除）';
        else label = '分享 #' + sid + ' · ' + String(s.token).slice(0, 8) + '…' + (s.revoked_at ? '（已回收）' : '');
        return { key: String(sid), label, sub: 'share_id：' + sid, count: Number(r.n) };
      })
  );

  const refTop = withBars(
    db
      .all(
        `SELECT COALESCE(NULLIF(e.ref, ''), '(直接访问)') AS ref_label, COUNT(*) AS n
         FROM events e WHERE e.name = 'page_view' AND e.created_at >= ?
         GROUP BY COALESCE(NULLIF(e.ref, ''), '(直接访问)')
         ORDER BY n DESC, ref_label ASC LIMIT 10`,
        cutoff
      )
      .map((r) => ({ key: String(r.ref_label), label: String(r.ref_label), sub: '', count: Number(r.n) }))
  );

  const recent = db.all('SELECT * FROM events ORDER BY id DESC LIMIT 12').map((e) => ({
    id: e.id,
    timeText: ui.fmtDateTime(e.created_at),
    name: e.name,
    label: events.eventLabel(e.name),
    path: e.path || '—',
    ref: e.ref || '—',
    anonText: e.anon_id ? e.anon_id.slice(0, 10) + '…' : e.user_id ? '用户 #' + e.user_id : e.ip_hash ? 'ip_hash ' + e.ip_hash.slice(0, 8) + '…' : '—',
    metaText: e.meta_json ? String(e.meta_json).slice(0, 120) : '—',
  }));

  const summary = [
    { key: 'page_view', label: '门户访问（page_view）', value: totals.page_view, note: '窗口内门户页面打开次数' },
    { key: 'visitors', label: '独立访客', value: visitors, note: '按匿名 id / 登录用户 / IP 哈希去重' },
    { key: 'portal_course_view', label: '课程详情浏览', value: totals.portal_course_view, note: '门户课程详情页打开次数' },
    { key: 'inquiry_submit', label: '留资数', value: totals.inquiry_submit, note: '预约沟通提交成功次数' },
    { key: 'inquiry_rate', label: '留资率', value: inquiryRate + '%', note: '留资数 ÷ 门户访问' },
    { key: 'share_view', label: '分享访问', value: totals.share_view, note: '受控分享页打开次数' },
    { key: 'search', label: '工作台搜索', value: totals.search, note: '只记关键词长度与结果数，不存原文' },
    { key: 'module_toggle', label: '模块开关切换', value: totals.module_toggle, note: '三态开关变更次数' },
  ];

  return {
    days,
    cutoff,
    totals,
    visitors,
    inquiryRate,
    summary,
    courseTop,
    shareTop,
    refTop,
    recent,
    hasData: recent.length > 0,
    totalEvents: Number(db.get('SELECT COUNT(*) AS n FROM events WHERE created_at >= ?', cutoff).n),
  };
}

function insightsPage(ctx, opts) {
  const o = opts || {};
  const r = computeInsights(o.days);
  const days = r.days;
  return {
    title: '系统管理 · 迭代看板',
    breadcrumb: [{ label: '系统管理', href: '/admin/modules' }, { label: '迭代看板' }],
    moduleCode: 'M11',
    headerIcon: 'settings',
    subtitle: '近 30 / 90 天的门户访问、课程热度、留资转化、分享浏览与来源：数字全部来自 events 表（不存搜索关键词原文与明文 IP）',
    adminTabs: ADMIN_TABS('/admin/insights'),
    days,
    sinceText: ui.fmtDateTime(r.cutoff),
    nowText: ui.fmtDateTime(new Date().toISOString()),
    dayTabs: DAY_OPTIONS.map((d) => ({
      label: '近 ' + d + ' 天',
      href: '/admin/insights?days=' + d,
      active: d === days,
    })),
    exportHref: '/admin/insights/export.csv?days=' + days,
    summary: r.summary,
    courseTop: r.courseTop,
    shareTop: r.shareTop,
    refTop: r.refTop,
    recent: r.recent,
    totalEvents: r.totalEvents,
    hasData: r.hasData,
  };
}

function insightsCsv(daysRaw) {
  const r = computeInsights(daysRaw);
  const headers = ['板块', '项目', '数值'];
  const rows = [];
  for (const s of r.summary) rows.push(['汇总（近 ' + r.days + ' 天）', s.label, s.value]);
  for (const x of r.courseTop) rows.push(['课程详情浏览', x.label + '（' + x.key + '）', x.count]);
  if (!r.courseTop.length) rows.push(['课程详情浏览', '（暂无数据）', 0]);
  for (const x of r.shareTop) rows.push(['分享访问 Top', x.label, x.count]);
  if (!r.shareTop.length) rows.push(['分享访问 Top', '（暂无数据）', 0]);
  for (const x of r.refTop) rows.push(['来源 ref 分布（page_view）', x.label, x.count]);
  if (!r.refTop.length) rows.push(['来源 ref 分布（page_view）', '（暂无数据）', 0]);
  return {
    filename: '运营迭代看板-近' + r.days + '天-' + stamp() + '.csv',
    csv: toCsv(headers, rows),
    count: rows.length,
    days: r.days,
  };
}

module.exports = { DAY_OPTIONS, parseDays, computeInsights, insightsPage, insightsCsv };
