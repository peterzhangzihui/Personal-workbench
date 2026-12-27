'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { listDemoAccounts } = require('../src/core/demo-accounts');
const notify = require('../src/core/notify');

let server;
let baseUrl;
const maxBefore = {};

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
  async get(p) {
    const res = await fetch(baseUrl + p, { redirect: 'manual', headers: { cookie: this.cookieHeader() } });
    this.store(res);
    return res;
  }
  async post(p, form) {
    const res = await fetch(baseUrl + p, {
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
  async postForm(p, form) {
    return this.post(p, Object.assign({ _csrf: this.csrf() }, form || {}));
  }
}

function maxId(table) {
  return Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM ' + table).m);
}

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  for (const t of ['interactions', 'leads', 'inquiries', 'clients', 'deliveries', 'notifications', 'audit_logs', 'events']) {
    maxBefore[t] = maxId(t);
  }
});

after(async () => {
  try {
    db.run('DELETE FROM interactions WHERE id > ?', maxBefore.interactions);
    db.run('DELETE FROM leads WHERE id > ?', maxBefore.leads);
    db.run('DELETE FROM inquiries WHERE id > ?', maxBefore.inquiries);
    db.run('DELETE FROM clients WHERE id > ?', maxBefore.clients);
    db.run('DELETE FROM delivery_staff WHERE delivery_id > ?', maxBefore.deliveries);
    db.run('DELETE FROM delivery_tasks WHERE delivery_id > ?', maxBefore.deliveries);
    db.run('DELETE FROM deliveries WHERE id > ?', maxBefore.deliveries);
    db.run('DELETE FROM notifications WHERE id > ?', maxBefore.notifications);
    db.run('DELETE FROM audit_logs WHERE id > ?', maxBefore.audit_logs);
    db.run('DELETE FROM events WHERE id > ?', maxBefore.events);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('S2.6 端到端 R-16：课程详情 → /book 留资 → 铃铛通知 → 线索详情原始留资 → won → 转客户', async () => {
  const stamp = Date.now();
  const visitorName = '王测试';
  const company = '某留资测试企业-' + stamp;
  const phone = '13800001234';
  const message = '希望给 30 位中层做 AI 办公提效工作坊，时间在下月';
  const ownerId = Number(db.get('SELECT id FROM users WHERE is_owner = 1').id);
  const opsId = Number(db.get("SELECT id FROM users WHERE email = 'ops@example.com'").id);

  // 1) 匿名访客：课程详情点「预约这门课」→ /book 自动带入意向课程
  const courseHtml = await (await fetch(baseUrl + '/courses/ai-office-efficiency', { redirect: 'manual' })).text();
  assert.ok(courseHtml.includes('/book?course=ai-office-efficiency') && courseHtml.includes('预约这门课'));
  const bookHtml = await (await fetch(baseUrl + '/book?course=ai-office-efficiency', { redirect: 'manual' })).text();
  assert.ok(bookHtml.includes('<option value="ai-office-efficiency" selected'), '/book 应自动带入意向课程');

  const unreadBefore = notify.unreadCount(ownerId);

  // 2) 提交留资
  const submit = await fetch(baseUrl + '/api/public/inquiry', {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      name: visitorName,
      company,
      title: '培训负责人',
      phone,
      email: '',
      course: 'ai-office-efficiency',
      message,
      privacy_agreed: '1',
      source_page: '/book?course=ai-office-efficiency',
    }).toString(),
  });
  assert.equal(submit.status, 303, '留资提交应 303');
  assert.ok((submit.headers.get('location') || '').startsWith('/book?ok=1'));
  assert.ok((await (await fetch(baseUrl + '/book?ok=1')).text()).includes('已收到您的预约'));

  const inq = db.get('SELECT * FROM inquiries WHERE company = ? ORDER BY id DESC LIMIT 1', company);
  assert.ok(inq, 'inquiries 应新增记录');
  assert.equal(inq.status, 'linked');
  const leadId = Number(inq.lead_id);
  assert.ok(leadId, 'inquiry.lead_id 应回填');
  const lead = db.get('SELECT * FROM leads WHERE id = ?', leadId);
  assert.equal(lead.source, 'portal');
  assert.equal(lead.stage, 'new');
  assert.equal(Number(lead.inquiry_id), Number(inq.id));
  assert.equal(notify.unreadCount(ownerId), unreadBefore + 1, '留资后 owner 未读数应 +1');

  const note = db.get(
    "SELECT * FROM notifications WHERE user_id = ? AND type = 'inquiry' AND title = ? ORDER BY id DESC LIMIT 1",
    ownerId,
    '新留资：' + company + ' · ' + visitorName
  );
  assert.ok(note, '应生成留资通知');
  assert.equal(note.link, '/app/crm/leads?open=lead-' + leadId);
  assert.equal(note.read_at, null);

  // 3) owner 登录：铃铛未读角标 + 下拉含通知 + 「全部已读」入口
  const owner = new Client();
  await owner.login('owner@example.com');
  const appHtml = await (await owner.get('/app')).text();
  assert.ok(appHtml.includes('/app/notifications/' + note.id + '/open'), '顶栏铃铛下拉应包含该通知');
  assert.ok(appHtml.includes('新留资：' + company + ' · ' + visitorName));
  assert.ok(appHtml.includes('class="tb-badge"'), '铃铛应有未读角标');
  assert.ok(appHtml.includes('action="/app/notifications/read-all"'), '应有「全部已读」按钮');
  assert.ok(appHtml.includes('aria-label="通知（' + (unreadBefore + 1) + ' 条未读）"'), '铃铛 aria-label 应体现未读数');

  // 4) 点通知：标已读并跳到线索详情
  const openRes = await owner.postForm('/app/notifications/' + note.id + '/open', { _back: '/app/crm/leads' });
  assert.equal(openRes.status, 303);
  assert.equal(openRes.headers.get('location'), '/app/crm/leads?open=lead-' + leadId);
  assert.ok(db.get('SELECT read_at FROM notifications WHERE id = ?', note.id).read_at, '点通知后应标记已读');
  assert.equal(notify.unreadCount(ownerId), unreadBefore, '点通知后未读回到提交前');

  // 5) 线索页：来源徽标「门户留资」+ ?open= 自动打开详情（含原始留资与时间线）
  const plainLeads = await (await owner.get('/app/crm/leads')).text();
  assert.ok(!plainLeads.includes('window.__openDetail ='), '普通线索列表不应自动打开抽屉');
  const openedHtml = await (await owner.get('/app/crm/leads?open=lead-' + leadId)).text();
  assert.ok(openedHtml.includes('<span class="badge info">门户留资</span>'), '来源列应显示「门户留资」徽标');
  assert.ok(openedHtml.includes('window.__openDetail = '), '?open= 应输出自动打开抽屉的数据');
  assert.ok(openedHtml.includes('原始留资（门户表单）'), '详情应展示原始留资区块');
  assert.ok(openedHtml.includes(visitorName) && openedHtml.includes(company) && openedHtml.includes(phone) && openedHtml.includes(message));
  assert.ok(openedHtml.includes('时间线') && openedHtml.includes('门户留资提交'), '详情应包含时间线与留资时间');

  // 6) 非法跳转被拒：new 不能直接到 won
  const badJump = await owner.postForm('/app/crm/leads/' + leadId + '/stage', { stage: 'won' });
  assert.equal(badJump.status, 400);
  assert.ok((await badJump.text()).includes('不允许从「新建」直接到「赢单」'));
  assert.equal(db.get('SELECT stage FROM leads WHERE id = ?', leadId).stage, 'new');

  // 7) 合法推进到 won
  for (const stage of ['qualified', 'proposal', 'quoted', 'won']) {
    const r = await owner.postForm('/app/crm/leads/' + leadId + '/stage', { stage });
    assert.equal(r.status, 303, '推进到 ' + stage + ' 应成功');
    assert.equal(new URL(r.headers.get('location'), 'http://x').pathname, '/app/crm/leads');
    assert.equal(db.get('SELECT stage FROM leads WHERE id = ?', leadId).stage, stage);
  }

  // 8) 赢单后一键「转客户」：新建客户档案并回填 leads.client_id
  const wonHtml = await (await owner.get('/app/crm/leads?open=lead-' + leadId)).text();
  assert.ok(wonHtml.includes('转客户'), '赢单且未关联客户时应出现「转客户」');
  assert.ok(wonHtml.includes('/app/crm/leads/' + leadId + '/convert'), '应包含转客户表单 action');
  const convert = await owner.postForm('/app/crm/leads/' + leadId + '/convert', { mode: 'new', client_name: company });
  assert.equal(convert.status, 303, '转客户应成功跳转');
  const cvSp = new URL(convert.headers.get('location'), 'http://x');
  assert.equal(cvSp.pathname, '/app/crm/leads');
  assert.ok((cvSp.searchParams.get('toast') || '').includes('已转客户'));

  const afterLead = db.get('SELECT * FROM leads WHERE id = ?', leadId);
  assert.ok(afterLead.client_id, '转客户后 leads.client_id 应有值');
  const client = db.get('SELECT * FROM clients WHERE id = ?', afterLead.client_id);
  assert.ok(client && client.name === company, '应新建同名客户');
  assert.equal(client.source, 'portal', '新客户来源应沿用线索来源 portal');
  assert.equal(Number(client.owner_id), ownerId);
  const convAudit = db.get("SELECT * FROM audit_logs WHERE action = 'lead.convert' AND resource_type = 'lead' AND resource_id = ?", String(leadId));
  assert.ok(convAudit, '转客户应写审计日志');
  const pj = JSON.parse(convAudit.after_json);
  assert.equal(Number(pj.client_id), Number(client.id));
  assert.ok(db.get("SELECT id FROM audit_logs WHERE action = 'client.create' AND resource_type = 'client' AND resource_id = ?", String(client.id)), '新建客户应写审计日志');

  // 详情与客户页可见
  const convertedHtml = await (await owner.get('/app/crm/leads?open=lead-' + leadId)).text();
  assert.ok(convertedHtml.includes(company), '线索详情应显示关联客户');
  const clientsHtml = await (await owner.get('/app/crm')).text();
  assert.ok(clientsHtml.includes(company), '客户列表应出现新客户');

  // 重复转客户被拒
  const dupConvert = await owner.postForm('/app/crm/leads/' + leadId + '/convert', { mode: 'new', client_name: company + '-2' });
  assert.equal(dupConvert.status, 400);
  assert.ok((await dupConvert.text()).includes('已经关联客户'));

  // 9) 转客户的边界：非赢单不可转、关联已有客户、ops 无 crm.lead.convert 被拒
  const insLead = (stage, title) => {
    const r = db.run(
      "INSERT INTO leads(code, title, contact_name, source, stage, owner_id, created_by, updated_at) VALUES (?,?,?,?,?,?,?,?)",
      'L-TEST-' + stamp,
      title,
      '权限测试',
      'portal',
      stage,
      ownerId,
      ownerId,
      new Date().toISOString()
    );
    return Number(r.lastInsertRowid);
  };
  const quotedLeadId = insLead('quoted', '未赢单线索-' + stamp);
  const qc = await owner.postForm('/app/crm/leads/' + quotedLeadId + '/convert', { mode: 'new', client_name: '不该创建-' + stamp });
  assert.equal(qc.status, 400);
  assert.ok((await qc.text()).includes('只有「赢单」的线索才能转客户'));

  const wonLead2Id = insLead('won', '关联已有客户线索-' + stamp);
  const emptyExisting = await owner.postForm('/app/crm/leads/' + wonLead2Id + '/convert', { mode: 'existing', client_id: '' });
  assert.equal(emptyExisting.status, 400);
  assert.ok((await emptyExisting.text()).includes('请选择要关联的已有客户'));

  const ops = new Client();
  await ops.login('ops@example.com');
  const clientsBefore = Number(db.get('SELECT COUNT(*) AS n FROM clients').n);
  const opsConvert = await ops.postForm('/app/crm/leads/' + wonLead2Id + '/convert', { mode: 'new', client_name: '被越权创建-' + stamp });
  assert.equal(opsConvert.status, 403, 'ops 没有 crm.lead.convert，转客户应 403');
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM clients').n), clientsBefore, '被拒的转客户不得创建客户');

  const existing = await owner.postForm('/app/crm/leads/' + wonLead2Id + '/convert', { mode: 'existing', client_id: String(client.id) });
  assert.equal(existing.status, 303);
  assert.equal(Number(db.get('SELECT client_id FROM leads WHERE id = ?', wonLead2Id).client_id), Number(client.id), '关联已有客户应回填 client_id');
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM clients').n), clientsBefore, '关联已有客户不新建客户');
  assert.ok(opsId > 0);

  // 同名客户新建被拒（避免重复客户档案）
  const wonLead3Id = insLead('won', '同名客户线索-' + stamp);
  const dupName = await owner.postForm('/app/crm/leads/' + wonLead3Id + '/convert', { mode: 'new', client_name: company });
  assert.equal(dupName.status, 400);
  assert.ok((await dupName.text()).includes('已有同名客户'));
});

test('S2.6 铃铛：点通知标已读并跳转、他人不能读我的通知、「全部已读」清未读', async () => {
  const ownerId = Number(db.get('SELECT id FROM users WHERE is_owner = 1').id);
  const stamp = Date.now();
  notify.notify(ownerId, 'test', '通知一-' + stamp, '/app/crm/leads', 'body-1');
  notify.notify(ownerId, 'test', '通知二-' + stamp, '/app/crm/leads', 'body-2');
  const n1 = db.get("SELECT * FROM notifications WHERE user_id = ? AND title = ? ORDER BY id DESC LIMIT 1", ownerId, '通知一-' + stamp);
  const n2 = db.get("SELECT * FROM notifications WHERE user_id = ? AND title = ? ORDER BY id DESC LIMIT 1", ownerId, '通知二-' + stamp);
  assert.ok(n1 && n2);

  const owner = new Client();
  await owner.login('owner@example.com');
  const beforeUnread = notify.unreadCount(ownerId);
  assert.ok(beforeUnread >= 2, '刚写入的 2 条通知应为未读');

  // 其他用户不能点开并标记 owner 的通知
  const ops = new Client();
  await ops.login('ops@example.com');
  const cross = await ops.postForm('/app/notifications/' + n1.id + '/open', { _back: '/app' });
  assert.equal(cross.status, 303);
  assert.equal(cross.headers.get('location'), '/app');
  assert.equal(db.get('SELECT read_at FROM notifications WHERE id = ?', n1.id).read_at, null, '他人不能标记我的通知已读');

  // 点开自己的通知：标已读 + 跳 link
  const opened = await owner.postForm('/app/notifications/' + n1.id + '/open', { _back: '/app' });
  assert.equal(opened.status, 303);
  assert.equal(opened.headers.get('location'), '/app/crm/leads');
  assert.ok(db.get('SELECT read_at FROM notifications WHERE id = ?', n1.id).read_at);
  assert.equal(db.get('SELECT read_at FROM notifications WHERE id = ?', n2.id).read_at, null);
  assert.equal(notify.unreadCount(ownerId), beforeUnread - 1);

  // 全部已读
  const readAll = await owner.postForm('/app/notifications/read-all', { _back: '/app/crm/leads' });
  assert.equal(readAll.status, 303);
  const loc = new URL(readAll.headers.get('location'), 'http://x');
  assert.equal(loc.pathname, '/app/crm/leads');
  assert.ok((loc.searchParams.get('toast') || '').includes('已全部标为已读'));
  assert.equal(notify.unreadCount(ownerId), 0, '全部已读后未读数应为 0');
  assert.ok(db.get('SELECT read_at FROM notifications WHERE id = ?', n2.id).read_at);
});

test('S2.6 R-10 定时扫描：清单 3 天内 / 当天各 1 条、重复扫描不重复、场次日提前一天 09:00 通知主讲师 + 助教', () => {
  const nowBase = new Date();
  const y = nowBase.getFullYear();
  const m = nowBase.getMonth();
  const d = nowBase.getDate();
  const at830 = new Date(y, m, d, 8, 30, 0);
  const at905 = new Date(y, m, d, 9, 5, 0);
  const stamp = Date.now();
  const ownerId = Number(db.get('SELECT id FROM users WHERE is_owner = 1').id);
  const opsId = Number(db.get("SELECT id FROM users WHERE email = 'ops@example.com'").id);
  const editorId = Number(db.get("SELECT id FROM users WHERE email = 'editor@example.com'").id);

  // 造临时场次：明天开始，主讲师 = owner，助教 = ops，再在 delivery_staff 里加 editor
  const startTomorrow = new Date(y, m, d + 1, 10, 0, 0);
  const deliveryTitle = '通知扫描测试场次-' + stamp;
  const dRes = db.run(
    "INSERT INTO deliveries(title, start_at, end_at, city, mode, status, lead_trainer_id, assistant_id) VALUES (?,?,?,?, 'offline', 'confirmed', ?, ?)",
    deliveryTitle,
    startTomorrow.toISOString(),
    new Date(y, m, d + 1, 17, 0, 0).toISOString(),
    '深圳',
    ownerId,
    opsId
  );
  const deliveryId = Number(dRes.lastInsertRowid);
  db.run("INSERT INTO delivery_staff(delivery_id, user_id, role_in_delivery) VALUES (?, ?, 'assistant')", deliveryId, editorId);

  // 造 4 条清单项：明天到期 / 今天到期 / 4 天后到期 / 已完成
  const itemTomorrow = '扫描-明天到期-' + stamp;
  const itemToday = '扫描-今天到期-' + stamp;
  const itemFourDays = '扫描-四天后-' + stamp;
  const itemDone = '扫描-已完成-' + stamp;
  const addTask = (item, due, status, assignee) =>
    db.run(
      'INSERT INTO delivery_tasks(delivery_id, item, due_at, status, assignee_id, done_at) VALUES (?,?,?,?,?,?)',
      deliveryId,
      item,
      due ? due.toISOString() : null,
      status,
      assignee,
      status === 'done' ? new Date().toISOString() : null
    );
  addTask(itemTomorrow, new Date(y, m, d + 1, 18, 0, 0), 'pending', opsId);
  addTask(itemToday, new Date(y, m, d, 18, 0, 0), 'pending', opsId);
  addTask(itemFourDays, new Date(y, m, d + 4, 18, 0, 0), 'pending', opsId);
  addTask(itemDone, new Date(y, m, d, 18, 0, 0), 'done', opsId);

  const notesOf = (title) => db.all('SELECT * FROM notifications WHERE title = ?', title);
  const countTitleLike = (like) => Number(db.get('SELECT COUNT(*) AS n FROM notifications WHERE title LIKE ?', like).n);

  // 08:30 扫描：清单提醒发出，场次提醒尚未到 09:00 不发
  notify.scanDueNotifications(at830);
  const dueNotes = notesOf('交付清单还有 1 天到期：' + itemTomorrow + '（' + notify.localDateStr(startTomorrow) + '）');
  // 明天到期的日期 = startTomorrow 的日期
  assert.equal(dueNotes.length, 1, '明天到期清单项应生成 1 条通知');
  assert.equal(Number(dueNotes[0].user_id), opsId, '清单通知应发给负责人');
  assert.equal(dueNotes[0].type, 'delivery_task_due');
  assert.equal(dueNotes[0].link, '/app/delivery');
  assert.ok(dueNotes[0].body.includes(deliveryTitle));

  const todayNotes = notesOf('交付清单今日到期：' + itemToday + '（' + notify.localDateStr(at830) + '）');
  assert.equal(todayNotes.length, 1, '当天到期清单项应生成 1 条通知');
  assert.equal(todayNotes[0].type, 'delivery_task_today');
  assert.equal(countTitleLike('%' + itemFourDays + '%'), 0, '4 天后到期暂不提醒');
  assert.equal(countTitleLike('%' + itemDone + '%'), 0, '已完成清单项不提醒');
  assert.equal(countTitleLike('%明日开课提醒：' + deliveryTitle + '%'), 0, '09:00 前不发次日开课提醒');

  // 09:05 再扫：清单不重复；场次日 09:00 后通知主讲师 + 助教（3 人）
  notify.scanDueNotifications(at905);
  assert.equal(notesOf('交付清单还有 1 天到期：' + itemTomorrow + '（' + notify.localDateStr(startTomorrow) + '）').length, 1, '重复扫描不得重复生成清单通知');
  assert.equal(notesOf('交付清单今日到期：' + itemToday + '（' + notify.localDateStr(at830) + '）').length, 1);
  const soonNotes = db.all("SELECT * FROM notifications WHERE type = 'delivery_soon' AND title LIKE ?", '%' + deliveryTitle + '%');
  assert.equal(soonNotes.length, 3, '次日开课应通知主讲师 + 助教（共 3 个不同账号）');
  const recipients = soonNotes.map((n) => Number(n.user_id)).sort((a, b) => a - b);
  assert.deepEqual(recipients, [ownerId, opsId, editorId].sort((a, b) => a - b));
  assert.ok(soonNotes.every((n) => n.link === '/app/delivery'));
  assert.ok(soonNotes[0].title.includes('明日开课提醒：' + deliveryTitle + '（' + notify.localDateStr(startTomorrow) + '）'));

  // 同一时刻第三次扫描：完全幂等
  const third = notify.scanDueNotifications(at905);
  assert.equal(third.created, 0, '同一时刻重复扫描不应新增任何通知');
  assert.equal(db.all("SELECT id FROM notifications WHERE type = 'delivery_soon' AND title LIKE ?", '%' + deliveryTitle + '%').length, 3);
});
