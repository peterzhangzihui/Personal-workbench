'use strict';
require('../core/env').loadEnv();
const db = require('./connection');
const modules = require('../core/modules');
const { hashPassword } = require('../core/auth');

const ROLE_DEFS = [
  ['owner', '主理人', '全部数据、全模块全权；唯一可改权限、模块开关、财务'],
  ['ops', '运营协作者', '仅被指派客户 / 场次：客户、交付、反馈、资产可读写；看不到财务'],
  ['editor', '内容协作者', '仅被指派或本人创建：课程、资产、内容营销、知识库；看不到客户与财务'],
  ['client', '客户方对接人', '仅所属项目：场次进度与已发布的反馈摘要，只读'],
  ['student', '学员', '仅本人参加的场次：场次信息、公开资料、本人评价入口'],
  ['guest', '访客', '门户只读；唯一可写动作是提交留资'],
];

const ROLE_PERMS = {
  owner: '*',
  ops: [
    'dashboard.view',
    'crm.client.read', 'crm.client.write', 'crm.contact.read', 'crm.contact.write', 'crm.lead.read', 'crm.lead.write',
    'courses.course.read',
    'assets.asset.read', 'assets.asset.write', 'assets.asset.download',
    'delivery.session.read', 'delivery.session.write', 'delivery.session.status', 'delivery.task.write',
    'feedback.survey.read', 'feedback.survey.import', 'feedback.report.read',
    'knowledge.note.read',
  ],
  editor: [
    'dashboard.view',
    'courses.course.read', 'courses.course.write', 'courses.version.write',
    'assets.asset.read', 'assets.asset.write', 'assets.asset.download',
    'marketing.content.read', 'marketing.content.write',
    'knowledge.note.read', 'knowledge.note.write',
  ],
  client: [
    'dashboard.view', 'courses.course.read', 'assets.asset.read', 'assets.asset.download',
    'delivery.session.read', 'feedback.survey.read', 'feedback.report.read',
  ],
  student: ['dashboard.view', 'assets.asset.read', 'assets.asset.download', 'delivery.session.read', 'feedback.survey.read'],
  guest: [],
};

const DEMO_ACCOUNTS = [
  ['ops@example.com', '运营协作者', 'ops'],
  ['editor@example.com', '内容协作者', 'editor'],
  ['client@example.com', '客户方对接人', 'client'],
  ['student@example.com', '学员', 'student'],
];

function seed() {
  const now = new Date().toISOString();
  const ownerEmail = (process.env.OWNER_EMAIL || 'owner@example.com').toLowerCase();
  const ownerPassword = process.env.OWNER_INIT_PASSWORD || 'Workbench@2026';

  for (const [code, name, description] of ROLE_DEFS) {
    db.run('INSERT OR IGNORE INTO roles(code, name, description) VALUES (?, ?, ?)', code, name, description);
  }
  const roleId = {};
  for (const r of db.all('SELECT id, code FROM roles')) roleId[r.code] = r.id;

  let owner = db.get('SELECT * FROM users WHERE is_owner = 1');
  if (!owner) {
    const res = db.run(
      'INSERT INTO users(name, email, password_hash, is_owner, status) VALUES (?, ?, ?, 1, ?)',
      '主理人',
      ownerEmail,
      hashPassword(ownerPassword),
      'active'
    );
    owner = db.get('SELECT * FROM users WHERE id = ?', res.lastInsertRowid);
    console.log('[seed] owner created:', ownerEmail);
  }
  db.run('INSERT OR IGNORE INTO user_roles(user_id, role_id) VALUES (?, ?)', owner.id, roleId.owner);

  if (process.env.NODE_ENV !== 'production' && process.env.SKIP_DEMO_ACCOUNTS !== '1') {
    const demoPassword = process.env.DEMO_PASSWORD || 'Demo@1234';
    for (const [email, name, roleCode] of DEMO_ACCOUNTS) {
      let user = db.get('SELECT * FROM users WHERE lower(email) = ?', email);
      if (!user) {
        const res = db.run(
          'INSERT INTO users(name, email, password_hash, is_owner, status) VALUES (?, ?, ?, 0, ?)',
          name,
          email,
          hashPassword(demoPassword),
          'active'
        );
        user = db.get('SELECT * FROM users WHERE id = ?', res.lastInsertRowid);
      }
      db.run('INSERT OR IGNORE INTO user_roles(user_id, role_id) VALUES (?, ?)', user.id, roleId[roleCode]);
    }
  }

  // 权限点：以 11 个模块 manifest 声明为准（与 docs/03 §四 一致）
  const perms = [];
  for (const m of modules.load()) {
    for (const code of m.permissions) {
      db.run('INSERT OR IGNORE INTO permissions(code, module_id, name) VALUES (?, ?, ?)', code, m.id, code);
      perms.push(code);
    }
  }
  const permId = {};
  for (const p of db.all('SELECT id, code FROM permissions')) permId[p.code] = p.id;

  for (const [roleCode, wanted] of Object.entries(ROLE_PERMS)) {
    const list = wanted === '*' ? perms : wanted;
    for (const code of list) {
      if (!permId[code]) throw new Error('未知权限点：' + code);
      db.run('INSERT OR IGNORE INTO role_permissions(role_id, permission_id) VALUES (?, ?)', roleId[roleCode], permId[code]);
    }
  }

  // 模块默认状态
  for (const m of modules.load()) {
    db.run(
      'INSERT OR IGNORE INTO module_states(module_id, state, updated_by, updated_at) VALUES (?, ?, ?, ?)',
      m.id,
      m.defaultState,
      owner.id,
      now
    );
  }

  console.log('[seed] roles=' + ROLE_DEFS.length + ', permissions=' + perms.length + ', accounts=' + db.get('SELECT COUNT(*) AS n FROM users').n);
}

if (require.main === module) {
  try {
    db.tx(() => seed());
    console.log('[seed] done');
  } finally {
    db.close();
  }
}

module.exports = { seed, ROLE_DEFS, ROLE_PERMS };
