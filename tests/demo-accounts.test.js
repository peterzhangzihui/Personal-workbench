'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const db = require('../src/db/connection');
const { listDemoAccounts } = require('../src/core/demo-accounts');

after(() => db.close());

test('非生产环境：演示账号列表含 owner + 4 个演示账号，邮箱/初始密码/角色/作用齐全', () => {
  const list = listDemoAccounts();
  const ownerEmail = (process.env.OWNER_EMAIL || 'owner@example.com').toLowerCase();
  assert.deepEqual(
    list.map((a) => a.email),
    [ownerEmail, 'ops@example.com', 'editor@example.com', 'client@example.com', 'student@example.com']
  );
  for (const a of list) {
    assert.ok(a.password, a.email + ' 缺密码');
    assert.ok(a.roleLabel, a.email + ' 缺角色说明');
    assert.ok(a.purpose && a.purpose.length >= 20, a.email + ' 缺用途说明');
  }
  const byEmail = Object.fromEntries(list.map((a) => [a.email, a]));
  assert.ok(byEmail[ownerEmail].purpose.includes('系统管理'));
  assert.ok(byEmail['ops@example.com'].purpose.includes('经营财务'));
  assert.ok(byEmail['editor@example.com'].purpose.includes('课程产品库'));
  assert.ok(byEmail['client@example.com'].purpose.includes('某头部券商'));
  assert.ok(byEmail['student@example.com'].purpose.includes('本人'));
});

test('生产环境或 SHOW_DEMO_ACCOUNTS=0 时不返回任何演示账号', () => {
  assert.deepEqual(listDemoAccounts({ NODE_ENV: 'production' }), []);
  assert.deepEqual(listDemoAccounts({ NODE_ENV: 'development', SHOW_DEMO_ACCOUNTS: '0' }), []);
});
