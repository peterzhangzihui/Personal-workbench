'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/env').loadEnv();
const db = require('../src/db/connection');
const { maskFields, maskPhone, maskMoneyText } = require('../src/core/field-policy');
const { scopeFilter } = require('../src/core/scope');
const { audit } = require('../src/core/audit');

after(() => db.close());

function ctxOf(email) {
  const user = db.get('SELECT * FROM users WHERE lower(email) = ?', String(email).toLowerCase());
  if (!user) throw new Error('测试账号不存在：' + email);
  const roles = db
    .all('SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?', user.id)
    .map((r) => r.code);
  const perms = new Set(
    db
      .all(
        'SELECT DISTINCT p.code FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id WHERE ur.user_id = ?',
        user.id
      )
      .map((r) => r.code)
  );
  return { user: { id: user.id, name: user.name, email: user.email }, roles, perms, isOwner: roles.includes('owner'), moduleStates: {} };
}

test('权限点：共 52 个且与 docs/03 §四 清单一致，全部归属到模块', () => {
  const rows = db.all('SELECT code, module_id FROM permissions');
  assert.equal(rows.length, 52);
  assert.equal(new Set(rows.map((r) => r.code)).size, 52);
  const modIds = new Set(require('../src/core/modules').load().map((m) => m.id));
  for (const r of rows) {
    assert.ok(r.module_id && modIds.has(r.module_id), r.code + ' 的 module_id 不在 11 个模块内');
  }
});

test('角色默认授权：ops 无 finance.* / system.*，editor 无 crm.*，owner 拥有全部', () => {
  const ops = ctxOf('ops@example.com');
  const editor = ctxOf('editor@example.com');
  const owner = ctxOf(process.env.OWNER_EMAIL || 'owner@example.com');
  assert.deepEqual([...ops.perms].filter((c) => c.startsWith('finance.') || c.startsWith('system.')), []);
  assert.deepEqual([...editor.perms].filter((c) => c.startsWith('crm.')), []);
  const allCodes = db.all('SELECT code FROM permissions').map((r) => r.code);
  for (const code of allCodes) assert.ok(owner.perms.has(code), 'owner 应有权限点 ' + code);
});

test('字段脱敏：phone → 138****5678，非 owner 金额 → —，无 contact.read 时邮箱/微信打码', () => {
  assert.equal(maskPhone('13800005678'), '138****5678');
  const noContact = ctxOf('ops@example.com');
  noContact.perms.delete('crm.contact.read');
  const masked = maskFields(noContact, 'contact', { phone: '13800005678', email: 'chen@example.com', wechat: 'chen-demo' });
  assert.equal(masked.phone, '138****5678');
  assert.equal(masked.email, 'c***@example.com');
  assert.equal(masked.wechat, '****');
  assert.equal(maskMoneyText(noContact, '¥68,000'), '—');

  const owner = ctxOf(process.env.OWNER_EMAIL || 'owner@example.com');
  const lead = maskFields(noContact, 'lead', { expected_amount: 68000, channel_commission_rate: 0.2, contact_phone: '13800005678', contact_email: 'chen@example.com' });
  assert.equal(lead.expected_amount, null);
  assert.equal(lead.channel_commission_rate, null);
  assert.equal(lead.contact_phone, '138****5678');
  const ownerLead = maskFields(owner, 'lead', { expected_amount: 68000, channel_commission_rate: 0.2, contact_phone: '13800005678', contact_email: 'chen@example.com' });
  assert.equal(ownerLead.expected_amount, 68000);
  assert.equal(ownerLead.channel_commission_rate, 0.2);
  assert.equal(maskMoneyText(owner, '¥68,000'), '¥68,000');
});

test('数据范围六种：all / assigned / project / session / public / 默认拒绝', () => {
  const owner = ctxOf(process.env.OWNER_EMAIL || 'owner@example.com');
  assert.equal(scopeFilter(owner, 'client', 'c').sql, '1 = 1');

  const ops = ctxOf('ops@example.com');
  const opsClient = scopeFilter(ops, 'client', 'c');
  assert.ok(opsClient.sql.includes('assignments'));
  assert.ok(opsClient.params.includes(ops.user.id));
  const opsDelivery = scopeFilter(ops, 'delivery', 'd');
  assert.ok(opsDelivery.sql.includes('assignments'));

  const client = ctxOf('client@example.com');
  const clientClient = scopeFilter(client, 'client', 'c');
  assert.ok(clientClient.sql.includes('client_bindings'));
  assert.ok(clientClient.params.includes(client.user.id));

  const student = ctxOf('student@example.com');
  const studentDelivery = scopeFilter(student, 'delivery', 'd');
  assert.ok(studentDelivery.sql.includes('delivery_students'));
  assert.ok(studentDelivery.params.includes(student.user.id));

  const guest = { user: { id: 999999 }, roles: ['guest'], perms: new Set(), isOwner: false, moduleStates: {} };
  assert.equal(scopeFilter(guest, 'client', 'c').sql, '1 = 0');
  assert.equal(scopeFilter(guest, 'delivery', 'd').sql, '1 = 0');
  const highlight = scopeFilter(guest, 'highlight', 'h');
  assert.equal(highlight.sql, 'h.is_public = 1');
  // ops 看不到合同、留资、分享等敏感类型
  for (const type of ['contract', 'payment', 'cost', 'inquiry', 'share']) {
    assert.equal(scopeFilter(ops, type, 't').sql, '1 = 0', type);
  }
});

test('审计函数写入 audit_logs 可查回改前改后', () => {
  const owner = ctxOf(process.env.OWNER_EMAIL || 'owner@example.com');
  const marker = 'unit-test-' + Date.now();
  audit(owner, 'test.audit', 'unit', marker, { state: 'enabled' }, { state: 'hidden' }, '127.0.0.1');
  const row = db.get("SELECT * FROM audit_logs WHERE action = 'test.audit' AND resource_id = ? ORDER BY id DESC LIMIT 1", marker);
  assert.ok(row, 'audit_logs 应能查到刚写入的记录');
  assert.equal(JSON.parse(row.before_json).state, 'enabled');
  assert.equal(JSON.parse(row.after_json).state, 'hidden');
  assert.equal(row.user_id, owner.user.id);
  db.run("DELETE FROM audit_logs WHERE action = 'test.audit' AND resource_id = ?", marker);
});
