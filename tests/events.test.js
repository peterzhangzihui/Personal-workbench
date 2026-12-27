'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { listDemoAccounts } = require('../src/core/demo-accounts');
const insightsSvc = require('../src/modules/system/insights-service');

let server;
let baseUrl;
let marks;
let originalMarketingState;
let courseSlug;
let courseTitle;

class Client {
  constructor() {
    this.cookies = new Map();
  }
  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => k + '=' + v).join('; ');
  }
  store(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const c of list) {
      const pair = c.split(';')[0];
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (!v) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
  }
  async get(path) {
    const res = await fetch(baseUrl + path, { redirect: 'manual', headers: { cookie: this.cookieHeader() } });
    this.store(res);
    return res;
  }
  async post(path, form) {
    const res = await fetch(baseUrl + path, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: this.cookieHeader(), 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form || {}).toString(),
    });
    this.store(res);
    return res;
  }
  csrf() {
    return this.cookies.get('csrf') || '';
  }
  async login(email) {
    const a = listDemoAccounts().find((x) => x.email === email);
    assert.ok(a, '演示账号缺少 ' + email);
    await this.get('/login');
    const res = await this.post('/login', { _csrf: this.csrf(), email, password: a.password, next: '/app' });
    assert.equal(res.status, 302, '登录失败：' + email);
  }
}

async function postEvent(body, asText) {
  const payload = JSON.stringify(body);
  return fetch(baseUrl + '/api/public/event', {
    method: 'POST',
    headers: { 'content-type': asText ? 'text/plain;charset=UTF-8' : 'application/json' },
    body: payload,
  });
}

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  marks = {
    events: Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM events').m),
    inquiries: Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM inquiries').m),
    leads: Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM leads').m),
    notifications: Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM notifications').m),
    audit: Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM audit_logs').m),
  };
  const ms = db.get("SELECT state FROM module_states WHERE module_id = 'marketing'");
  originalMarketingState = ms ? ms.state : 'enabled';
  const c = db.get("SELECT slug, title FROM courses WHERE deleted_at IS NULL AND publish_state = 'public' AND status = 'active' ORDER BY sort_order, id LIMIT 1");
  assert.ok(c, '演示库缺少公开课程');
  courseSlug = c.slug;
  courseTitle = c.title;
});

after(async () => {
  // 清回本文件造的数据（只删 id 大于基线标记的行）
  db.run('DELETE FROM events WHERE id > ?', marks.events);
  db.run('DELETE FROM leads WHERE id > ?', marks.leads);
  db.run('DELETE FROM inquiries WHERE id > ?', marks.inquiries);
  db.run('DELETE FROM notifications WHERE id > ?', marks.notifications);
  db.run('DELETE FROM audit_logs WHERE id > ?', marks.audit);
  if (originalMarketingState && originalMarketingState !== 'enabled') {
    db.run("UPDATE module_states SET state = ? WHERE module_id = 'marketing'", originalMarketingState);
  }
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

test('公开埋点：白名单事件写入 events（IP 存哈希），非白名单与伪造服务端事件被拒', async () => {
  const r1 = await postEvent({ name: 'page_view', path: '/', ref: 'wechat', anon_id: 'test-anon-0001', meta: { role: 'guest' } });
  assert.equal(r1.status, 204, 'page_view 应返回 204');

  const r2 = await postEvent(
    { name: 'portal_course_view', path: '/courses/' + courseSlug, ref: 'wechat', anon_id: 'test-anon-0001', meta: { course_slug: courseSlug } },
    true
  );
  assert.equal(r2.status, 204, 'text/plain（sendBeacon）方式上报课程浏览应返回 204');

  const rows = db.all("SELECT * FROM events WHERE id > ? AND anon_id = 'test-anon-0001' ORDER BY id", marks.events);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.name), ['page_view', 'portal_course_view']);
  for (const r of rows) {
    assert.ok(r.ip_hash && /^[0-9a-f]{32}$/.test(r.ip_hash), 'ip_hash 应为 32 位十六进制哈希');
    assert.ok(!JSON.stringify(r).includes('127.0.0.1'), 'events 行内不得出现明文 IP');
  }
  const expectHash = crypto
    .createHash('sha256')
    .update('::ffff:127.0.0.1|' + (process.env.SESSION_SECRET || 'workbench'))
    .digest('hex')
    .slice(0, 32);
  const expectHash2 = crypto
    .createHash('sha256')
    .update('127.0.0.1|' + (process.env.SESSION_SECRET || 'workbench'))
    .digest('hex')
    .slice(0, 32);
  assert.ok([expectHash, expectHash2].includes(rows[0].ip_hash), 'ip_hash 应为 sha256(IP|SESSION_SECRET) 前 32 位');
  assert.equal(rows[0].ref, 'wechat');
  assert.equal(rows[1].meta_json, JSON.stringify({ course_slug: courseSlug }));

  const badService = await postEvent({ name: 'module_toggle', meta: { module_id: 'crm', from: 'enabled', to: 'disabled' } });
  assert.equal(badService.status, 400, '公开接口不得伪造服务端事件 module_toggle');
  const badName = await postEvent({ name: 'not_in_whitelist' });
  assert.equal(badName.status, 400, '非白名单事件名应被拒');
  const badInquiry = await postEvent({ name: 'inquiry_submit', meta: { inquiry_id: 1 } });
  assert.equal(badInquiry.status, 400, 'inquiry_submit 不能由匿名前端上报');
  const noSlug = await postEvent({ name: 'portal_course_view', path: '/courses/x', meta: {} });
  assert.equal(noSlug.status, 400, '课程浏览缺少 course_slug 应被拒');
  const rawBad = await fetch(baseUrl + '/api/public/event', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'not-json' });
  assert.equal(rawBad.status, 400, '非法 JSON 应被拒');
});

test('服务端关键事件：留资、模块开关、搜索直接埋点；搜索不存关键词原文', async () => {
  const owner = new Client();
  await owner.login('owner@example.com');
  const ownerId = Number(db.get("SELECT id FROM users WHERE email = 'owner@example.com'").id);

  // 模块开关：marketing enabled → hidden → enabled
  const t1 = await owner.post('/admin/modules/marketing/state', { _csrf: owner.csrf(), state: 'hidden' });
  assert.equal(t1.status, 302);
  const t2 = await owner.post('/admin/modules/marketing/state', { _csrf: owner.csrf(), state: 'enabled' });
  assert.equal(t2.status, 302);
  const toggles = db.all("SELECT * FROM events WHERE id > ? AND name = 'module_toggle' ORDER BY id", marks.events);
  assert.equal(toggles.length, 2, '两次切换应各记 1 条 module_toggle');
  assert.equal(toggles[0].user_id, ownerId);
  assert.deepEqual(JSON.parse(toggles[0].meta_json), { module_id: 'marketing', from: 'enabled', to: 'hidden' });
  assert.deepEqual(JSON.parse(toggles[1].meta_json), { module_id: 'marketing', from: 'hidden', to: 'enabled' });

  // 留资
  const inqRes = await fetch(baseUrl + '/api/public/inquiry', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      name: '埋点测试',
      company: '埋点测试公司',
      phone: '13800009999',
      privacy_agreed: '1',
      source_page: '/book',
      utm: { ref: 'wechat' },
    }),
  });
  assert.equal(inqRes.status, 201);
  const inqBody = await inqRes.json();
  assert.ok(inqBody.inquiry_id && inqBody.lead_id);
  const inqEvent = db.get("SELECT * FROM events WHERE id > ? AND name = 'inquiry_submit' ORDER BY id DESC LIMIT 1", marks.events);
  assert.ok(inqEvent, '留资成功应写 inquiry_submit');
  assert.equal(Number(JSON.parse(inqEvent.meta_json).inquiry_id), Number(inqBody.inquiry_id));
  assert.equal(inqEvent.ref, 'wechat');
  assert.equal(inqEvent.path, '/book');

  // 搜索（关键词原文不得落库）
  const kw = '测试关键词Z9';
  const sRes = await owner.get('/app/search?q=' + encodeURIComponent(kw));
  assert.equal(sRes.status, 200);
  const sJson = await sRes.json();
  assert.equal(sJson.ok, true);
  const sEvent = db.get("SELECT * FROM events WHERE id > ? AND name = 'search' ORDER BY id DESC LIMIT 1", marks.events);
  assert.ok(sEvent, '搜索应写 search 事件');
  const meta = JSON.parse(sEvent.meta_json);
  assert.equal(meta.keyword_len, kw.length, 'keyword_len 应为关键词长度');
  assert.equal(typeof meta.result_count, 'number', 'result_count 应为数字');
  assert.ok(!('keyword' in meta) && !('q' in meta) && !('query' in meta));
  assert.ok(!JSON.stringify(sEvent).includes(kw), 'events 行内不得出现搜索关键词原文');
  assert.ok(!JSON.stringify(sEvent).includes('测试关键词'), 'events 行内不得出现搜索关键词片段');
});

test('迭代看板：数字与 events 表手查一致，支持 7 / 30 / 90 天切换、每日趋势、来源留资漏斗与 CSV 导出', async () => {
  const owner = new Client();
  await owner.login('owner@example.com');

  for (const days of [7, 30, 90]) {
    const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
    const sql = (name) => Number(db.get('SELECT COUNT(*) AS n FROM events WHERE name = ? AND created_at >= ?', name, cutoff).n);
    const data = insightsSvc.insightsPage(null, { days: String(days) });
    assert.equal(data.days, days);
    const byKey = Object.fromEntries(data.summary.map((s) => [s.key, s.value]));
    assert.equal(byKey.page_view, sql('page_view'), 'page_view 与表一致（' + days + '天）');
    assert.equal(byKey.portal_course_view, sql('portal_course_view'), 'portal_course_view 与表一致');
    assert.equal(byKey.inquiry_submit, sql('inquiry_submit'), 'inquiry_submit 与表一致');
    assert.equal(byKey.share_view, sql('share_view'), 'share_view 与表一致');
    assert.equal(byKey.search, sql('search'), 'search 与表一致');
    assert.equal(byKey.module_toggle, sql('module_toggle'), 'module_toggle 与表一致');
    const pv = sql('page_view');
    const rate = pv > 0 ? ((sql('inquiry_submit') / pv) * 100).toFixed(1) : '0.0';
    assert.equal(byKey.inquiry_rate, rate + '%', '留资率 = 留资数 ÷ 门户访问');
    assert.equal(data.courseTop.length, 1);
    assert.equal(data.courseTop[0].key, courseSlug);
    assert.equal(data.courseTop[0].label, courseTitle);
    assert.equal(data.courseTop[0].count, sql('portal_course_view'));
    const wechatPv = Number(
      db.get("SELECT COUNT(*) AS n FROM events WHERE name = 'page_view' AND created_at >= ? AND COALESCE(NULLIF(ref, ''), '(直接访问)') = 'wechat'", cutoff).n
    );
    assert.ok(data.refTop.some((r) => r.key === 'wechat' && r.count === wechatPv), '来源 ref 应含 wechat');

    // 每日趋势：列数 = 天数；按自然日（含今天）；合计与自然日窗口 SQL 一致
    assert.equal(data.dailyRows.length, days, '每日趋势应有 ' + days + ' 列');
    const startIso = insightsSvc.trendStart(days).toISOString();
    const sumPv = data.dailyRows.reduce((m, x) => m + x.pageView, 0);
    const sumIq = data.dailyRows.reduce((m, x) => m + x.inquiry, 0);
    assert.equal(sumPv, Number(db.get("SELECT COUNT(*) AS n FROM events WHERE name = 'page_view' AND created_at >= ?", startIso).n), '每日趋势门户访问合计应与自然日窗口 SQL 一致（' + days + '天）');
    assert.equal(sumIq, Number(db.get("SELECT COUNT(*) AS n FROM events WHERE name = 'inquiry_submit' AND created_at >= ?", startIso).n), '每日趋势留资合计应与自然日窗口 SQL 一致');
    const now = new Date();
    const todayStr = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    assert.equal(data.dailyRows[days - 1].date, todayStr, '最后一列应为今天');
    assert.equal(data.dailyRows[0].date, insightsSvc.localDate(insightsSvc.trendStart(days)), '第一列应为自然日窗口起点');

    // 来源 → 留资漏斗：views / inquiries / 转化率与库一致
    const funnelSql = (name) =>
      Number(
        db.get(
          "SELECT COUNT(*) AS n FROM events WHERE name = ? AND created_at >= ? AND COALESCE(NULLIF(ref, ''), '(直接访问)') = 'wechat'",
          name,
          cutoff
        ).n
      );
    const fx = data.refFunnel.find((x) => x.key === 'wechat');
    assert.ok(fx, '漏斗应含 wechat');
    assert.equal(fx.views, funnelSql('page_view'), '漏斗 views 应与表一致');
    assert.equal(fx.inquiries, funnelSql('inquiry_submit'), '漏斗 inquiries 应与表一致');
    assert.equal(fx.rateText, fx.views > 0 ? ((fx.inquiries / fx.views) * 100).toFixed(1) + '%' : '—', '漏斗转化率应正确');

    const page = await owner.get('/admin/insights?days=' + days);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('迭代看板'), '页面应含标题 迭代看板');
    assert.ok(html.includes('data-metric="page_view" data-value="' + byKey.page_view + '"'), '页面 page_view 数字应一致');
    assert.ok(html.includes('data-metric="inquiry_rate" data-value="' + rate + '%"'), '页面留资率应一致');
    assert.ok(html.includes('data-metric="inquiry_submit" data-value="' + byKey.inquiry_submit + '"'));
    assert.ok(html.includes(courseTitle), '页面应显示课程标题');
    assert.ok(html.includes('/admin/insights?days=7') && html.includes('/admin/insights?days=30') && html.includes('/admin/insights?days=90'), '应有 7 / 30 / 90 天切换');
    assert.ok(html.includes('每日趋势'), '页面应含每日趋势面板');
    assert.ok((html.match(/class="ins-col"/g) || []).length === days * 2, '每日趋势应渲染 天数 × 2 列柱子（门户访问 + 留资）');
    assert.ok(html.includes('来源 → 留资漏斗'), '页面应含来源到留资漏斗面板');
    assert.ok(html.includes('转化 ' + fx.rateText), '漏斗面板应显示转化率');
    assert.ok(html.includes('/admin/insights/export.csv?days=' + days), '应有当前窗口的 CSV 导出链接');
    assert.ok(html.includes('<a class="tab active" href="/admin/insights">迭代看板</a>') || html.includes('迭代看板</a>'), '系统管理页签应有 迭代看板');

    const csvRes = await owner.get('/admin/insights/export.csv?days=' + days);
    assert.equal(csvRes.status, 200);
    assert.ok(String(csvRes.headers.get('content-type')).includes('text/csv'));
    assert.ok(String(csvRes.headers.get('content-disposition')).includes(encodeURIComponent('运营迭代看板-近' + days + '天-')));
    const csvBuf = Buffer.from(await csvRes.arrayBuffer());
    assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 应带 UTF-8 BOM');
    const csv = csvBuf.toString('utf8');
    assert.ok(csv.slice(1).includes('门户访问（page_view）,' + byKey.page_view), 'CSV 汇总数字应一致');
    assert.ok(csv.includes('课程详情浏览'), 'CSV 应含课程详情板块');
    assert.ok(csv.includes(courseTitle), 'CSV 应含课程标题');
    assert.ok(csv.includes('每日趋势 · 门户访问（按自然日）'), 'CSV 应含每日趋势板块');
    assert.ok(csv.includes(todayStr), 'CSV 每日趋势应含今天的日期行');
    assert.ok(csv.includes('来源 → 留资漏斗'), 'CSV 应含来源留资漏斗板块');
    assert.ok(csv.includes('wechat · 留资转化率'), 'CSV 漏斗应含 wechat 转化率行');
  }
});

test('迭代看板权限：非 owner 403，未登录跳登录', async () => {
  for (const email of ['ops@example.com', 'editor@example.com']) {
    const c = new Client();
    await c.login(email);
    const r1 = await c.get('/admin/insights');
    assert.equal(r1.status, 403, email + ' 不应能看迭代看板');
    const r2 = await c.get('/admin/insights/export.csv?days=30');
    assert.equal(r2.status, 403, email + ' 不应能导出迭代看板');
  }
  const anon = new Client();
  const r = await anon.get('/admin/insights');
  assert.equal(r.status, 302);
  assert.ok(String(r.headers.get('location')).startsWith('/login'));
});

test('公开埋点限速：同 IP 每分钟超过上限返回 429 且不落库', async () => {
  let first429 = -1;
  let status = 0;
  for (let i = 0; i < 90; i++) {
    const res = await postEvent({ name: 'page_view', path: '/rate-limit-test', anon_id: 'test-anon-limit' + (i % 3) });
    status = res.status;
    if (status === 429) {
      first429 = i;
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.ok(typeof body.error === 'string' && body.error.includes('频繁'));
      break;
    }
    assert.equal(status, 204, '限速前应返回 204');
  }
  assert.ok(first429 >= 0 && first429 < 90, '应触发 429 限速');
  const countBefore = Number(db.get("SELECT COUNT(*) AS n FROM events WHERE path = '/rate-limit-test'").n);
  const again = await postEvent({ name: 'page_view', path: '/rate-limit-test', anon_id: 'test-anon-limit0' });
  assert.equal(again.status, 429, '限速窗口内继续上报仍应 429');
  const countAfter = Number(db.get("SELECT COUNT(*) AS n FROM events WHERE path = '/rate-limit-test'").n);
  assert.equal(countAfter, countBefore, '被限速的上报不得落库');
});
