'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const ui = require('../../core/ui');

function count(sql, params) {
  const row = db.get(sql, ...(params || []));
  return row ? Number(row.n) : 0;
}

function sum(sql, params) {
  const row = db.get(sql, ...(params || []));
  return row ? Number(row.amt || 0) : 0;
}

function buildCards(ctx) {
  const roles = ctx.roles;
  if (ctx.isOwner) {
    const clientsN = count('SELECT COUNT(*) AS n FROM clients WHERE deleted_at IS NULL');
    const openLeads = db.get(
      "SELECT COUNT(*) AS n, COALESCE(SUM(expected_amount), 0) AS amt FROM leads WHERE deleted_at IS NULL AND stage NOT IN ('won', 'lost')"
    );
    const paid = sum("SELECT COALESCE(SUM(amount), 0) AS amt FROM payments WHERE status = 'paid'");
    const contractTotal = sum('SELECT COALESCE(SUM(amount), 0) AS amt FROM contracts WHERE deleted_at IS NULL');
    const sat = db.get(
      "SELECT avg_score, sample_n FROM survey_scores WHERE dimension = '整体满意度' ORDER BY id DESC LIMIT 1"
    );
    return [
      { label: '在管客户', value: String(clientsN), note: '全部数据范围', tone: '' },
      { label: '有效线索 · 预计金额', value: ui.fmtMoney(openLeads.amt), note: Number(openLeads.n) + ' 条推进中', tone: 'k-cyan' },
      { label: '已回款', value: ui.fmtMoney(paid), note: '合同总额 ' + ui.fmtMoney(contractTotal), tone: 'k-success' },
      {
        label: '整体满意度',
        value: sat ? Number(sat.avg_score).toFixed(1) + ' / 5' : '—',
        note: sat ? '最近一场 · 样本 ' + sat.sample_n + ' 份' : '暂无问卷数据',
        tone: 'k-orange',
      },
    ];
  }
  const scClient = scopeFilter(ctx, 'client', 'c');
  const scDelivery = scopeFilter(ctx, 'delivery', 'd');
  const scCourse = scopeFilter(ctx, 'course', 'k');
  const scAsset = scopeFilter(ctx, 'asset', 'a');

  if (roles.includes('ops')) {
    const clientsN = count(`SELECT COUNT(*) AS n FROM clients c WHERE c.deleted_at IS NULL AND ${scClient.sql}`, scClient.params);
    const deliveriesN = count(`SELECT COUNT(*) AS n FROM deliveries d WHERE d.deleted_at IS NULL AND ${scDelivery.sql}`, scDelivery.params);
    const pending = count(
      `SELECT COUNT(*) AS n FROM delivery_tasks t JOIN deliveries d ON d.id = t.delivery_id WHERE t.status != 'done' AND d.deleted_at IS NULL AND ${scDelivery.sql}`,
      scDelivery.params
    );
    const assetsN = count(`SELECT COUNT(*) AS n FROM assets a WHERE a.deleted_at IS NULL AND ${scAsset.sql}`, scAsset.params);
    return [
      { label: '被指派客户', value: String(clientsN), note: '仅被指派对象', tone: '' },
      { label: '被指派场次', value: String(deliveriesN), note: '含历史场次', tone: 'k-cyan' },
      { label: '未完成清单项', value: String(pending), note: '场次交付清单', tone: 'k-orange' },
      { label: '被指派资产', value: String(assetsN), note: '可查看与下载', tone: 'k-success' },
    ];
  }
  if (roles.includes('editor')) {
    const coursesN = count(`SELECT COUNT(*) AS n FROM courses k WHERE k.deleted_at IS NULL AND ${scCourse.sql}`, scCourse.params);
    const assetsN = count(`SELECT COUNT(*) AS n FROM assets a WHERE a.deleted_at IS NULL AND ${scAsset.sql}`, scAsset.params);
    const draftCourses = count(
      `SELECT COUNT(*) AS n FROM courses k WHERE k.deleted_at IS NULL AND k.publish_state != 'public' AND ${scCourse.sql}`,
      scCourse.params
    );
    return [
      { label: '被指派课程', value: String(coursesN), note: '可编辑课纲与版本', tone: '' },
      { label: '待补发布项', value: String(draftCourses), note: '尚未「对外公开」的课程', tone: 'k-orange' },
      { label: '被指派资产', value: String(assetsN), note: '可查看与下载', tone: 'k-cyan' },
    ];
  }
  if (roles.includes('client')) {
    const deliveriesN = count(`SELECT COUNT(*) AS n FROM deliveries d WHERE d.deleted_at IS NULL AND ${scDelivery.sql}`, scDelivery.params);
    const reportsN = count(
      `SELECT COUNT(*) AS n FROM deliveries d WHERE d.deleted_at IS NULL AND d.publish_report = 1 AND ${scDelivery.sql}`,
      scDelivery.params
    );
    return [
      { label: '本项目场次', value: String(deliveriesN), note: '仅所属项目', tone: '' },
      { label: '已发布反馈摘要', value: String(reportsN), note: '仅主理人已发布的场次', tone: 'k-cyan' },
    ];
  }
  if (roles.includes('student')) {
    const deliveriesN = count(`SELECT COUNT(*) AS n FROM deliveries d WHERE d.deleted_at IS NULL AND ${scDelivery.sql}`, scDelivery.params);
    const publicCourses = count("SELECT COUNT(*) AS n FROM courses WHERE deleted_at IS NULL AND publish_state = 'public'");
    return [
      { label: '我的场次', value: String(deliveriesN), note: '仅本人参加的场次', tone: '' },
      { label: '可看公开课程', value: String(publicCourses), note: '来自门户公开课程', tone: 'k-cyan' },
    ];
  }
  return [];
}

function buildTodos(ctx) {
  const todos = [];
  const scDelivery = scopeFilter(ctx, 'delivery', 'd');
  const tasks = db.all(
    `SELECT t.item, t.due_at, t.status, d.id AS delivery_id, d.title AS delivery_title
     FROM delivery_tasks t JOIN deliveries d ON d.id = t.delivery_id
     WHERE t.status != 'done' AND d.deleted_at IS NULL AND ${scDelivery.sql}
     ORDER BY t.due_at LIMIT 8`,
    ...scDelivery.params
  );
  for (const t of tasks) {
    todos.push({
      type: '清单',
      title: t.item + ' · ' + t.delivery_title,
      sub: '场次交付清单未完成',
      due_at: t.due_at,
    });
  }
  if (ctx.isOwner || ctx.roles.includes('ops')) {
    const scLead = scopeFilter(ctx, 'lead', 'l');
    const leads = db.all(
      `SELECT l.title, l.next_action_at, l.stage, l.code FROM leads l
       WHERE l.deleted_at IS NULL AND l.stage NOT IN ('won', 'lost') AND l.next_action_at IS NOT NULL AND ${scLead.sql}
       ORDER BY l.next_action_at LIMIT 6`,
      ...scLead.params
    );
    for (const l of leads) {
      todos.push({
        type: '跟进',
        title: l.title,
        sub: (l.code ? l.code + ' · ' : '') + ui.statusText(l.stage),
        due_at: l.next_action_at,
      });
    }
  }
  todos.sort((a, b) => String(a.due_at || '').localeCompare(String(b.due_at || '')));
  return todos.slice(0, 8).map((t) => ({
    type: t.type,
    title: t.title,
    sub: t.sub,
    due: ui.fmtDate(t.due_at),
    overdue: t.due_at && t.due_at < new Date().toISOString(),
  }));
}

function buildDeliveries(ctx) {
  const now = new Date().toISOString();
  const scDelivery = scopeFilter(ctx, 'delivery', 'd');
  const list = db.all(
    `SELECT d.*, c.name AS client_name, k.title AS course_title, u.name AS lead_name
     FROM deliveries d
     LEFT JOIN clients c ON c.id = d.client_id
     LEFT JOIN courses k ON k.id = d.course_id
     LEFT JOIN users u ON u.id = d.lead_trainer_id
     WHERE d.deleted_at IS NULL AND ${scDelivery.sql}
     ORDER BY d.start_at`,
    ...scDelivery.params
  );
  const upcoming = list.filter((d) => d.start_at >= now);
  const past = list.filter((d) => d.start_at < now).reverse();
  const picked = upcoming.concat(past).slice(0, 5);
  return pinned(picked, now);
}

function pinned(list, now) {
  return list.map((d) => ({
    id: d.id,
    title: d.title,
    client_name: d.client_name || '—',
    course_title: d.course_title || '—',
    city: d.city || '—',
    headcount: d.headcount || 0,
    start_at: d.start_at,
    start_text: ui.fmtDateTime(d.start_at),
    status_text: ui.statusText(d.status),
    status_kind: ui.kindOf(d.status),
    upcoming: d.start_at >= now,
  }));
}


function buildFocus(ctx, role) {
  if (role === 'editor') {
    const scCourse = scopeFilter(ctx, 'course', 'k');
    const scAsset = scopeFilter(ctx, 'asset', 'a');
    const courses = db.all(
      `SELECT k.title, k.publish_state FROM courses k WHERE k.deleted_at IS NULL AND ${scCourse.sql} ORDER BY k.sort_order, k.id LIMIT 8`,
      ...scCourse.params
    );
    const assets = db.all(
      `SELECT a.name, a.type, a.publish_state FROM assets a WHERE a.deleted_at IS NULL AND ${scAsset.sql} ORDER BY a.id DESC LIMIT 8`,
      ...scAsset.params
    );
    const lines = [];
    for (const k of courses) lines.push('课程 · ' + k.title + '（' + ui.statusText(k.publish_state) + '）');
    for (const a of assets) lines.push('资产 · ' + a.name + '（' + ui.statusText(a.type) + ' · ' + ui.statusText(a.publish_state) + '）');
    return { title: '我被指派的课程与资产', lines };
  }
  if (role === 'client') {
    const sc = scopeFilter(ctx, 'delivery', 'd');
    const list = db.all(
      `SELECT d.title, d.status, d.start_at FROM deliveries d WHERE d.deleted_at IS NULL AND ${sc.sql} ORDER BY d.start_at LIMIT 8`,
      ...sc.params
    );
    return {
      title: '本项目场次进度',
      lines: list.map((d) => d.title + ' · ' + ui.statusText(d.status) + ' · ' + ui.fmtDate(d.start_at)),
    };
  }
  if (role === 'student') {
    const sc = scopeFilter(ctx, 'delivery', 'd');
    const list = db.all(
      `SELECT d.title, d.city, d.venue, d.start_at, d.status FROM deliveries d WHERE d.deleted_at IS NULL AND ${sc.sql} ORDER BY d.start_at LIMIT 8`,
      ...sc.params
    );
    return {
      title: '我的场次时间地点',
      lines: list.map((d) => d.title + ' · ' + ui.fmtDateTime(d.start_at) + ' · ' + (d.city || '—') + (d.venue ? ' · ' + d.venue : '') + ' · ' + ui.statusText(d.status)),
    };
  }
  return null;
}

function dashboardPage(ctx) {
  const role = ctx.roles[0] || 'guest';
  const subMap = {
    owner: '主理人视角 · 全部数据：核心指标、今日待办与近期场次',
    ops: '运营协作者 · 被指派客户的跟进提醒与被指派场次清单',
    editor: '我的任务 · 被指派的课程与资产、待补的发布项',
    client: '项目概览 · 本项目场次进度与已发布的反馈摘要',
    student: '我的场次 · 本人参加场次的时间地点、可下载资料与评价入口',
  };
  const todoTitleMap = {
    owner: '今日待办与跟进',
    ops: '待跟进与交付清单',
    editor: '我的任务',
    client: '本项目交付进度',
    student: '我的场次提醒',
  };
  const deliveryTitleMap = {
    owner: '近期场次',
    ops: '被指派场次',
    editor: '近期场次',
    client: '本项目场次',
    student: '我的场次',
  };
  return {
    title: '驾驶舱',
    moduleCode: 'M01',
    headerIcon: 'dashboard',
    subtitle: subMap[role] || '工作台总览',
    userName: ctx.user.name,
    isOwner: ctx.isOwner,
    cards: buildCards(ctx),
    todos: buildTodos(ctx),
    deliveries: buildDeliveries(ctx),
    todoTitle: todoTitleMap[role] || '今日待办与跟进',
    deliveryTitle: deliveryTitleMap[role] || '近期场次',
    focus: buildFocus(ctx, role),
  };
}

module.exports = { dashboardPage };
