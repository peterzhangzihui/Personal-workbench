'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { listDemoAccounts } = require('../src/core/demo-accounts');

let server;
let baseUrl;
const createdDeliveryIds = [];
const createdContractIds = [];
const createdAuditIds = [];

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
  async postForm(path, form) {
    return this.post(path, Object.assign({ _csrf: this.csrf() }, form || {}));
  }
}

function acc(email) {
  return listDemoAccounts().find((x) => x.email === email);
}

function flashOf(res) {
  const sp = new URL(res.headers.get('location'), 'http://x');
  return sp.searchParams.get('toast') || sp.searchParams.get('err') || '';
}

function track(id) {
  if (id && !createdDeliveryIds.includes(id)) createdDeliveryIds.push(id);
  return id;
}

function makeDelivery(c, fields) {
  return c.postForm('/app/delivery', fields);
}

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  try {
    for (const id of createdDeliveryIds) {
      db.run('DELETE FROM delivery_tasks WHERE delivery_id = ?', id);
      db.run('DELETE FROM delivery_students WHERE delivery_id = ?', id);
      db.run('DELETE FROM delivery_staff WHERE delivery_id = ?', id);
      db.run("DELETE FROM assignments WHERE resource_type = 'delivery' AND resource_id = ?", id);
      db.run('DELETE FROM contract_deliveries WHERE delivery_id = ?', id);
      db.run("DELETE FROM audit_logs WHERE resource_type = 'delivery' AND resource_id = ?", String(id));
      db.run("DELETE FROM audit_logs WHERE resource_type = 'delivery_task' AND resource_id IN (SELECT CAST(id AS TEXT) FROM delivery_tasks WHERE delivery_id = ?)", id);
      db.run('DELETE FROM deliveries WHERE id = ?', id);
    }
    for (const cid of createdContractIds) {
      db.run('DELETE FROM payments WHERE contract_id = ?', cid);
      db.run('DELETE FROM contract_deliveries WHERE contract_id = ?', cid);
      db.run('DELETE FROM contracts WHERE id = ?', cid);
    }
    for (const aid of createdAuditIds) db.run('DELETE FROM audit_logs WHERE id = ?', aid);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('S2.1 场次：新建自动带当前版本与 6 条清单，状态机按规则流转，月历可看', async () => {
  const c = new Client();
  await c.login('owner@example.com');
  const owner = db.get('SELECT id FROM users WHERE is_owner = 1');
  const c1 = db.get("SELECT id FROM clients WHERE name = '某头部券商'");
  const k1 = db.get("SELECT id FROM courses WHERE slug = 'ai-office-efficiency'");
  const curVer = db.get('SELECT id FROM course_versions WHERE course_id = ? AND is_current = 1 ORDER BY id DESC LIMIT 1', k1.id);
  const ts = Date.now();
  const title = '测试场次-A-' + ts;

  const r = await makeDelivery(c, {
    title,
    client_id: String(c1.id),
    course_id: String(k1.id),
    start_at: '2027-03-15T09:00',
    end_at: '2027-03-15T16:00',
    city: '深圳',
    venue: '测试场地',
    mode: 'offline',
    audience_level: 'middle',
    headcount: '30',
    fee_amount: '12345',
    notes: '自动化测试场次',
  });
  assert.equal(r.status, 303);
  const toast = flashOf(r);
  assert.ok(toast.includes('已创建') && toast.includes('6 条交付清单'), 'toast: ' + toast);

  const row = db.get('SELECT * FROM deliveries WHERE title = ?', title);
  assert.ok(row, '应已写入 deliveries');
  track(row.id);
  assert.equal(row.status, 'planned');
  assert.match(row.code, /^D-20270315-\d{2}$/);
  assert.equal(row.course_version_id, curVer.id, '应自动带课程当前课纲版本');
  assert.equal(row.lead_trainer_id, owner.id, '主讲师默认 owner');
  assert.equal(row.fee_amount, 12345);

  const tasks = db.all('SELECT * FROM delivery_tasks WHERE delivery_id = ? ORDER BY sort_order', row.id);
  assert.equal(tasks.length, 6);
  assert.deepEqual(tasks.map((t) => t.item), ['课前调研', '课纲确认', '物料打印', '签到表', '设备检查', '反馈问卷']);
  assert.ok(tasks.every((t) => t.status === 'pending' && t.due_at), '每条默认清单要有到期日');

  const listHtml = await (await c.get('/app/delivery?month=2027-03')).text();
  assert.ok(listHtml.includes(title));
  const listHtmlOther = await (await c.get('/app/delivery?month=2027-04')).text();
  assert.ok(!listHtmlOther.includes(title));

  const calHtml = await (await c.get('/app/delivery/calendar?month=2027-03')).text();
  assert.ok(calHtml.includes(title), '月历应显示该场次');
  assert.ok(calHtml.includes('2027年3月'));
  assert.ok(calHtml.includes('data-detail='), '月历场次可点开抽屉');
  const calNext = await (await c.get('/app/delivery/calendar?month=2027-04')).text();
  assert.ok(!calNext.includes(title), '下个月不应显示 3 月场次');
  assert.ok(calNext.includes('2027年4月'));

  // 非法跳转被拒
  let res = await c.postForm('/app/delivery/' + row.id + '/status', { status: 'delivered' });
  assert.equal(res.status, 400);
  assert.ok((await res.text()).includes('不允许从「计划」直接到「已交付」'));
  assert.equal(db.get('SELECT status FROM deliveries WHERE id = ?', row.id).status, 'planned');

  for (const next of ['confirmed', 'prep', 'delivered']) {
    res = await c.postForm('/app/delivery/' + row.id + '/status', { status: next });
    assert.equal(res.status, 303, '应可推进到 ' + next);
    assert.equal(db.get('SELECT status FROM deliveries WHERE id = ?', row.id).status, next);
  }
  res = await c.postForm('/app/delivery/' + row.id + '/status', { status: 'reviewed', review_summary_md: '' });
  assert.equal(res.status, 400);
  assert.ok((await res.text()).includes('复盘摘要'));
  res = await c.postForm('/app/delivery/' + row.id + '/status', { status: 'reviewed', review_summary_md: '测试复盘摘要', review_improve_md: '测试改进项' });
  assert.equal(res.status, 303);
  const reviewed = db.get('SELECT * FROM deliveries WHERE id = ?', row.id);
  assert.equal(reviewed.status, 'reviewed');
  assert.equal(reviewed.review_summary_md, '测试复盘摘要');

  // 取消必须填原因
  const title2 = '测试场次-B-' + ts;
  const r2 = await makeDelivery(c, {
    title: title2,
    client_id: String(c1.id),
    course_id: String(k1.id),
    start_at: '2027-03-20T09:00',
    end_at: '2027-03-20T16:00',
  });
  assert.equal(r2.status, 303);
  const row2 = db.get('SELECT * FROM deliveries WHERE title = ?', title2);
  track(row2.id);
  res = await c.postForm('/app/delivery/' + row2.id + '/status', { status: 'cancelled', cancel_reason: '' });
  assert.equal(res.status, 400);
  assert.ok((await res.text()).includes('取消原因'));
  assert.equal(db.get('SELECT status FROM deliveries WHERE id = ?', row2.id).status, 'planned');
  res = await c.postForm('/app/delivery/' + row2.id + '/status', { status: 'cancelled', cancel_reason: '客户调整排期' });
  assert.equal(res.status, 303);
  const cancelled = db.get('SELECT * FROM deliveries WHERE id = ?', row2.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancel_reason, '客户调整排期');

  // 已有回款的场次取消被拒
  const title3 = '测试场次-C-' + ts;
  const r3 = await makeDelivery(c, {
    title: title3,
    client_id: String(c1.id),
    course_id: String(k1.id),
    start_at: '2027-03-25T09:00',
    end_at: '2027-03-25T16:00',
  });
  assert.equal(r3.status, 303);
  const row3 = db.get('SELECT * FROM deliveries WHERE title = ?', title3);
  track(row3.id);
  const ct = db.run(
    "INSERT INTO contracts(no, client_id, title, amount, status, created_by) VALUES (?,?,?,?, 'signed', ?)",
    'HT-TEST-' + ts,
    c1.id,
    '测试合同',
    1000,
    owner.id
  );
  const ctId = Number(ct.lastInsertRowid);
  createdContractIds.push(ctId);
  db.run("INSERT INTO payments(contract_id, amount, due_date, paid_at, status) VALUES (?,?,?,?, 'paid')", ctId, 1000, '2026-12-01', '2026-12-01T10:00:00.000Z');
  db.run('INSERT INTO contract_deliveries(contract_id, delivery_id) VALUES (?,?)', ctId, row3.id);
  res = await c.postForm('/app/delivery/' + row3.id + '/status', { status: 'cancelled', cancel_reason: '取消测试' });
  assert.equal(res.status, 400);
  assert.ok((await res.text()).includes('先处理财务'));
  assert.equal(db.get('SELECT status FROM deliveries WHERE id = ?', row3.id).status, 'planned');

  // 交付清单增删改与审计
  res = await c.postForm('/app/delivery/' + row.id + '/tasks', { item: '临时清单项-' + ts, due_at: '2027-03-10T18:00' });
  assert.equal(res.status, 303);
  const task = db.get('SELECT * FROM delivery_tasks WHERE delivery_id = ? AND item = ?', row.id, '临时清单项-' + ts);
  assert.ok(task && task.status === 'pending' && task.due_at);
  res = await c.postForm('/app/delivery/' + row.id + '/tasks/update', { task_id: String(task.id), status: 'done', due_at: '' });
  assert.equal(res.status, 303);
  let updated = db.get('SELECT * FROM delivery_tasks WHERE id = ?', task.id);
  assert.equal(updated.status, 'done');
  assert.ok(updated.done_at);
  assert.equal(updated.due_at, task.due_at, '到期日留空不应改动');
  res = await c.postForm('/app/delivery/' + row.id + '/tasks/update', { task_id: String(task.id), status: 'done', due_at: '2027-03-12T12:00' });
  assert.equal(res.status, 303);
  updated = db.get('SELECT * FROM delivery_tasks WHERE id = ?', task.id);
  assert.notEqual(updated.due_at, task.due_at);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM audit_logs WHERE resource_type = 'delivery_task' AND resource_id = ? AND action = 'delivery.task.update'", String(task.id)).n, 2);
  res = await c.postForm('/app/delivery/' + row.id + '/tasks/delete', { task_id: String(task.id) });
  assert.equal(res.status, 303);
  assert.equal(db.get('SELECT id FROM delivery_tasks WHERE id = ?', task.id), undefined);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'delivery.task.delete' AND resource_id = ?", String(task.id)).n, 1);

  // 编辑场次
  res = await c.postForm('/app/delivery/' + row.id, {
    title: title + '（改）',
    client_id: String(c1.id),
    course_id: String(k1.id),
    start_at: '2027-03-16T10:00',
    end_at: '2027-03-16T17:00',
    city: '广州',
    notes: '已改',
  });
  assert.equal(res.status, 303);
  const edited = db.get('SELECT * FROM deliveries WHERE id = ?', row.id);
  assert.equal(edited.title, title + '（改）');
  assert.equal(edited.city, '广州');
  assert.ok(db.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'delivery.update' AND resource_type = 'delivery' AND resource_id = ?", String(row.id)).n >= 1);

  // 删除（owner）
  res = await c.postForm('/app/delivery/' + row.id + '/delete', {});
  assert.equal(res.status, 303);
  assert.ok(db.get('SELECT deleted_at FROM deliveries WHERE id = ?', row.id).deleted_at);
});

test('S2.1 权限：ops 只见被指派场次，可改状态但不能删除，不能写费用', async () => {
  const ownerC = new Client();
  await ownerC.login('owner@example.com');
  const ops = db.get("SELECT id FROM users WHERE email = 'ops@example.com'");
  const c1 = db.get("SELECT id FROM clients WHERE name = '某头部券商'");
  const k1 = db.get("SELECT id FROM courses WHERE slug = 'ai-office-efficiency'");
  const ts = Date.now();

  const tAssigned = '测试场次-指派-' + ts;
  const rA = await makeDelivery(ownerC, {
    title: tAssigned,
    client_id: String(c1.id),
    course_id: String(k1.id),
    start_at: '2027-05-10T09:00',
    end_at: '2027-05-10T16:00',
    assistant_id: String(ops.id),
    fee_amount: '8888',
  });
  assert.equal(rA.status, 303);
  const dA = db.get('SELECT * FROM deliveries WHERE title = ?', tAssigned);
  track(dA.id);

  const tOther = '测试场次-未指派-' + ts;
  const rB = await makeDelivery(ownerC, {
    title: tOther,
    client_id: String(c1.id),
    course_id: String(k1.id),
    start_at: '2027-05-12T09:00',
    end_at: '2027-05-12T16:00',
  });
  assert.equal(rB.status, 303);
  const dB = db.get('SELECT * FROM deliveries WHERE title = ?', tOther);
  track(dB.id);

  const c = new Client();
  await c.login('ops@example.com');
  const html = await (await c.get('/app/delivery?month=2027-05')).text();
  assert.ok(html.includes(tAssigned), 'ops 应看到被指派场次');
  assert.ok(!html.includes(tOther), 'ops 不应看到未指派场次');
  assert.ok(!html.includes('8888'), 'ops 不应看到场次费用');
  const calHtml = await (await c.get('/app/delivery/calendar?month=2027-05')).text();
  assert.ok(calHtml.includes(tAssigned));
  assert.ok(!calHtml.includes(tOther));

  let res = await c.postForm('/app/delivery/' + dB.id + '/status', { status: 'confirmed' });
  assert.equal(res.status, 403, '未指派场次不可改状态');

  res = await c.postForm('/app/delivery/' + dA.id + '/status', { status: 'confirmed' });
  assert.equal(res.status, 303);
  assert.equal(db.get('SELECT status FROM deliveries WHERE id = ?', dA.id).status, 'confirmed');

  res = await c.postForm('/app/delivery/' + dA.id + '/delete', {});
  assert.equal(res.status, 403, 'ops 不能删除场次');
  assert.equal(db.get('SELECT deleted_at FROM deliveries WHERE id = ?', dA.id).deleted_at, null);

  // ops 新建场次：自动指派给自己，费用被忽略
  const tOwn = '测试场次-ops自建-' + ts;
  res = await makeDelivery(c, {
    title: tOwn,
    client_id: String(c1.id),
    course_id: String(k1.id),
    start_at: '2027-05-20T09:00',
    end_at: '2027-05-20T16:00',
    fee_amount: '9999',
  });
  assert.equal(res.status, 303);
  const dOwn = db.get('SELECT * FROM deliveries WHERE title = ?', tOwn);
  track(dOwn.id);
  assert.equal(dOwn.fee_amount, null, '非 owner 提交费用应被忽略');
  assert.ok(db.get("SELECT id FROM assignments WHERE user_id = ? AND resource_type = 'delivery' AND resource_id = ?", ops.id, dOwn.id), 'ops 自建场次应自动指派可见');
  const ownHtml = await (await c.get('/app/delivery?q=' + encodeURIComponent(tOwn))).text();
  assert.ok(ownHtml.includes(tOwn), 'ops 应能看到自己新建的场次');
});
