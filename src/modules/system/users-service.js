'use strict';
const db = require('../../db/connection');
const ui = require('../../core/ui');
const { audit } = require('../../core/audit');
const { hashPassword, verifyPassword } = require('../../core/auth');
const accounts = require('../../core/accounts');
const { ROLE_LABELS } = require('../../core/rbac');

const INVITE_ROLES = ['ops', 'editor', 'client', 'student'];
const STATUS_LABELS = { active: '正常', invited: '待激活', disabled: '已停用' };
const STATUS_BADGES = { active: 'ok', invited: 'warn', disabled: 'danger' };
const ASSIGN_TYPES = { client: '客户', delivery: '场次', course: '课程', asset: '资产', note: '笔记' };

function S(v, max) {
  return String(v === undefined || v === null ? '' : v).trim().slice(0, max || 200);
}

function badEmail(email) {
  return !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ''));
}

function resourceName(type, id) {
  const map = {
    client: ['clients', 'name'],
    delivery: ['deliveries', 'title'],
    course: ['courses', 'title'],
    asset: ['assets', 'name'],
    note: ['notes', 'title'],
  };
  const [table, col] = map[type] || [];
  if (!table) return null;
  const row = db.get(`SELECT id, ${col} AS name FROM ${table} WHERE id = ? AND deleted_at IS NULL`, id);
  return row ? row.name : null;
}

function resourceOptions() {
  const pick = (table, col) =>
    db
      .all(`SELECT id, ${col} AS name FROM ${table} WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 100`)
      .map((r) => ({ value: String(r.id), label: r.name }));
  return {
    client: pick('clients', 'name'),
    delivery: pick('deliveries', 'title'),
    course: pick('courses', 'title'),
    asset: pick('assets', 'name'),
    note: pick('notes', 'title'),
  };
}

function assignmentListOf(user) {
  const out = [];
  for (const a of db.all('SELECT * FROM assignments WHERE user_id = ? ORDER BY id', user.id)) {
    out.push({
      kind: 'assignment',
      id: a.id,
      typeLabel: ASSIGN_TYPES[a.resource_type] || a.resource_type,
      name: resourceName(a.resource_type, a.resource_id) || '（已删除对象 #' + a.resource_id + '）',
    });
  }
  for (const b of db.all('SELECT * FROM client_bindings WHERE user_id = ? ORDER BY id', user.id)) {
    out.push({
      kind: 'binding',
      id: b.id,
      typeLabel: '绑定客户',
      name: resourceName('client', b.client_id) || '（已删除客户 #' + b.client_id + '）',
    });
  }
  for (const s of db.all('SELECT * FROM delivery_students WHERE user_id = ? ORDER BY id', user.id)) {
    out.push({
      kind: 'student',
      id: s.id,
      typeLabel: '学员场次',
      name: resourceName('delivery', s.delivery_id) || '（已删除场次 #' + s.delivery_id + '）',
    });
  }
  return out;
}

function usersAdminPage(ctx, opts) {
  const o = opts || {};
  const rows = db
    .all("SELECT * FROM users WHERE deleted_at IS NULL ORDER BY CASE WHEN is_owner = 1 THEN 0 ELSE 1 END, id")
    .map((u) => {
      const roles = db
        .all('SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? ORDER BY r.id', u.id)
        .map((r) => r.code);
      const pending = accounts.pendingInviteForUser(u.id);
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        isOwner: u.is_owner === 1 || roles.includes('owner'),
        status: u.status,
        statusLabel: STATUS_LABELS[u.status] || u.status,
        statusBadge: STATUS_BADGES[u.status] || 'muted',
        roles,
        rolesText: roles.map((c) => ROLE_LABELS[c] || c).join('、') || '—',
        assignments: assignmentListOf(u),
        pendingInviteUrl: pending ? '/activate/' + pending.token : '',
        pendingInviteExpiresText: pending ? ui.fmtDate(pending.expires_at) : '',
        mustChange: accounts.mustChange(u.id),
        createdAtText: ui.fmtDate(u.created_at),
      };
    });
  const roleOptions = INVITE_ROLES.map((c) => ({ value: c, label: ROLE_LABELS[c] || c }));
  const resources = resourceOptions();
  const resourceGroups = Object.keys(ASSIGN_TYPES).map((type) => ({
    type,
    label: ASSIGN_TYPES[type],
    items: resources[type].map((it) => ({ value: type + ':' + it.value, label: it.label })),
  }));
  const activeAssignable = db
    .all("SELECT id, name, email FROM users WHERE status = 'active' AND deleted_at IS NULL AND is_owner = 0 ORDER BY id")
    .map((u) => ({ value: String(u.id), label: u.name + '（' + u.email + '）' }));
  return {
    title: '系统管理 · 用户与账号',
    breadcrumb: [{ label: '系统管理', href: '/admin/modules' }, { label: '用户与账号' }],
    moduleCode: 'M11',
    headerIcon: 'settings',
    subtitle: '邀请协作方 / 客户对接人 / 学员，指派资源与绑定客户，停用、启用与重置密码（全部动作写审计日志）',
    adminTabs: o.adminTabs,
    users: rows,
    roleOptions,
    resources,
    resourceGroups,
    activeAssignable,
    inviteResult: o.inviteResult || null,
    toast: o.toast || '',
    err: o.err || '',
  };
}

function addRole(userId, roleCode) {
  const role = db.get('SELECT id, code FROM roles WHERE code = ?', roleCode);
  if (!role) return false;
  db.run('INSERT OR IGNORE INTO user_roles(user_id, role_id) VALUES (?, ?)', userId, role.id);
  return true;
}

function createUserWithRole(body, ip) {
  const name = S(body.name, 60);
  const email = S(body.email, 120).toLowerCase();
  const role = S(body.role, 20);
  if (!name) return { ok: false, msg: '请填写姓名' };
  if (!email || badEmail(email)) return { ok: false, msg: '请填写有效的邮箱地址' };
  if (!INVITE_ROLES.includes(role)) return { ok: false, msg: '角色只能选择运营协作者 / 内容协作者 / 客户方对接人 / 学员' };
  const exists = db.get('SELECT id, deleted_at FROM users WHERE lower(email) = ?', email);
  if (exists) return { ok: false, msg: '邮箱已被使用：' + email };
  const now = new Date().toISOString();
  const res = db.run(
    "INSERT INTO users(name, email, password_hash, is_owner, status, created_at, updated_at) VALUES (?, ?, ?, 0, 'invited', ?, ?)",
    name,
    email,
    hashPassword(require('node:crypto').randomBytes(18).toString('hex')),
    now,
    now
  );
  const userId = Number(res.lastInsertRowid);
  addRole(userId, role);
  return { ok: true, userId, name, email, role };
}

function applyInitialGrants(userId, email, role, body) {
  const clientId = Number(body.client_id) || 0;
  const deliveryId = Number(body.delivery_id) || 0;
  const courseId = Number(body.course_id) || 0;
  const assetId = Number(body.asset_id) || 0;
  const granted = [];
  if (clientId) {
    if (role === 'client') {
      db.run('INSERT OR IGNORE INTO client_bindings(user_id, client_id) VALUES (?, ?)', userId, clientId);
      granted.push('绑定客户「' + (resourceName('client', clientId) || clientId) + '」');
    } else {
      db.run("INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id) VALUES (?, 'client', ?)", userId, clientId);
      granted.push('指派客户「' + (resourceName('client', clientId) || clientId) + '」');
    }
  }
  if (deliveryId) {
    if (role === 'student') {
      const ex = db.get('SELECT id FROM delivery_students WHERE delivery_id = ? AND lower(email) = ?', deliveryId, email);
      if (ex) db.run('UPDATE delivery_students SET user_id = ? WHERE id = ?', userId, ex.id);
      else
        db.run(
          'INSERT INTO delivery_students(delivery_id, user_id, name, email) VALUES (?, ?, ?, ?)',
          deliveryId,
          userId,
          db.get('SELECT name FROM users WHERE id = ?', userId).name,
          email
        );
      granted.push('场次学员「' + (resourceName('delivery', deliveryId) || deliveryId) + '」');
    } else {
      db.run("INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id) VALUES (?, 'delivery', ?)", userId, deliveryId);
      granted.push('指派场次「' + (resourceName('delivery', deliveryId) || deliveryId) + '」');
    }
  }
  if (courseId) {
    db.run("INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id) VALUES (?, 'course', ?)", userId, courseId);
    granted.push('指派课程「' + (resourceName('course', courseId) || courseId) + '」');
  }
  if (assetId) {
    db.run("INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id) VALUES (?, 'asset', ?)", userId, assetId);
    granted.push('指派资产「' + (resourceName('asset', assetId) || assetId) + '」');
  }
  return granted;
}

/** 邀请：mode=link 生成 7 天一次性激活链接；mode=temp 生成临时密码并要求首次登录改密 */
function inviteUser(ctx, body, ip) {
  const role = S(body.role, 20);
  const mode = S(body.mode) === 'temp' ? 'temp' : 'link';
  const created = createUserWithRole(body, ip);
  if (!created.ok) return { ok: false, code: 400, msg: created.msg };
  const { userId, email } = created;
  const emailNorm = email;
  let grants = [];
  let inviteResult;
  db.tx(() => {
    grants = applyInitialGrants(userId, emailNorm, role, body);
  });
  if (mode === 'link') {
    const inv = accounts.createInvite(userId, email);
    inviteResult = {
      mode: 'link',
      userId,
      name: created.name,
      email,
      roleLabel: ROLE_LABELS[role] || role,
      url: inv.url,
      expiresText: ui.fmtDateTime(inv.expires_at),
      grants,
    };
  } else {
    const tempPassword = accounts.setTempPassword(userId);
    db.run("UPDATE users SET status = 'active' WHERE id = ?", userId);
    inviteResult = {
      mode: 'temp',
      userId,
      name: created.name,
      email,
      roleLabel: ROLE_LABELS[role] || role,
      tempPassword,
      grants,
    };
  }
  audit(
    ctx,
    'user.invite',
    'user',
    userId,
    null,
    { name: created.name, email, role, mode, grants, has_password: mode === 'temp' },
    ip
  );
  return {
    ok: true,
    inviteResult,
    msg: mode === 'link' ? '已创建账号「' + created.name + '」并生成激活链接（7 天内有效）' : '已创建账号「' + created.name + '」并生成临时密码（首次登录须改密）',
  };
}

function setUserStatus(ctx, id, nextStatus, ip) {
  const user = db.get('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', id);
  if (!user) return { ok: false, code: 404, msg: '用户不存在' };
  if (user.is_owner === 1) return { ok: false, code: 400, msg: '主理人账号不能停用' };
  const next = nextStatus === 'active' ? 'active' : 'disabled';
  if (next === 'disabled' && user.status === 'invited') {
    /* 允许停用待激活账号 */
  }
  const from = user.status;
  if (from === next) return { ok: false, code: 400, msg: '该账号已经是「' + (STATUS_LABELS[next] || next) + '」' };
  db.tx(() => {
    db.run('UPDATE users SET status = ?, updated_at = ? WHERE id = ?', next, new Date().toISOString(), id);
    if (next === 'disabled') db.run('DELETE FROM sessions WHERE user_id = ?', id);
    if (next === 'active' && from === 'disabled') {
      /* 启用后保留原密码，可重新登录 */
    }
    audit(ctx, next === 'disabled' ? 'user.disable' : 'user.enable', 'user', id, { status: from }, { status: next }, ip);
  });
  return { ok: true, msg: next === 'disabled' ? '已停用「' + user.name + '」，其登录会话已立即失效' : '已启用「' + user.name + '」' };
}

function resetUserPassword(ctx, id, ip) {
  const user = db.get('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', id);
  if (!user) return { ok: false, code: 404, msg: '用户不存在' };
  if (user.is_owner === 1) return { ok: false, code: 400, msg: '主理人请到「个人设置」修改自己的密码' };
  const tempPassword = accounts.setTempPassword(id);
  db.tx(() => {
    db.run('DELETE FROM sessions WHERE user_id = ?', id);
    audit(ctx, 'user.password.reset', 'user', id, null, { via: 'admin', must_change: true }, ip);
  });
  return { ok: true, tempPassword, msg: '已重置「' + user.name + '」的密码，旧密码与旧会话立即失效' };
}

function updateUserRole(ctx, id, roleCode, ip) {
  const user = db.get('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', id);
  if (!user) return { ok: false, code: 404, msg: '用户不存在' };
  if (user.is_owner === 1) return { ok: false, code: 400, msg: '主理人角色不可更改' };
  if (!INVITE_ROLES.includes(roleCode)) return { ok: false, code: 400, msg: '目标角色不存在' };
  const before = db
    .all('SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?', id)
    .map((r) => r.code);
  db.tx(() => {
    db.run('DELETE FROM user_roles WHERE user_id = ?', id);
    addRole(id, roleCode);
    audit(ctx, 'user.role.change', 'user', id, { roles: before }, { roles: [roleCode] }, ip);
  });
  return { ok: true, msg: '已把「' + user.name + '」的角色改为「' + (ROLE_LABELS[roleCode] || roleCode) + '」' };
}

function targetUserHasRole(userId, roleCode) {
  return !!db.get('SELECT 1 AS x FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? AND r.code = ?', userId, roleCode);
}

function addAssignment(ctx, userId, resourceType, resourceId, ip) {
  const user = db.get('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', userId);
  if (!user) return { ok: false, code: 404, msg: '用户不存在' };
  if (!ASSIGN_TYPES[resourceType]) return { ok: false, code: 400, msg: '不支持的指派类型' };
  const name = resourceName(resourceType, resourceId);
  if (!name) return { ok: false, code: 400, msg: '指派对象不存在' };
  if (resourceType === 'client' && targetUserHasRole(userId, 'client')) {
    const exists = db.get('SELECT 1 AS x FROM client_bindings WHERE user_id = ? AND client_id = ?', userId, resourceId);
    if (exists) return { ok: false, code: 400, msg: '该客户已经绑定给这个账号' };
    const prev = db.all('SELECT client_id FROM client_bindings WHERE user_id = ?', userId).map((b) => b.client_id);
    db.tx(() => {
      // 客户方对接人绑定单个客户：重新绑定即改绑，旧绑定立即解除
      db.run('DELETE FROM client_bindings WHERE user_id = ?', userId);
      db.run('INSERT INTO client_bindings(user_id, client_id) VALUES (?, ?)', userId, resourceId);
      audit(ctx, 'user.bind.add', 'user', userId, { client_ids: prev }, { client_id: resourceId, client_name: name }, ip);
    });
    return { ok: true, msg: (prev.length ? '已改绑' : '已绑定') + '客户「' + name + '」给「' + user.name + '」' };
  }
  if (resourceType === 'delivery' && targetUserHasRole(userId, 'student')) {
    const exists = db.get('SELECT 1 AS x FROM delivery_students WHERE delivery_id = ? AND user_id = ?', resourceId, userId);
    if (exists) return { ok: false, code: 400, msg: '该学员已关联这场次' };
    const byEmail = db.get('SELECT id FROM delivery_students WHERE delivery_id = ? AND lower(email) = ?', resourceId, String(user.email).toLowerCase());
    db.tx(() => {
      if (byEmail) db.run('UPDATE delivery_students SET user_id = ? WHERE id = ?', userId, byEmail.id);
      else db.run('INSERT INTO delivery_students(delivery_id, user_id, name, email) VALUES (?, ?, ?, ?)', resourceId, userId, user.name, user.email);
      audit(ctx, 'user.assign.add', 'user', userId, null, { resource_type: 'delivery', resource_id: resourceId, name }, ip);
    });
    return { ok: true, msg: '已把场次「' + name + '」关联给学员「' + user.name + '」' };
  }
  const exists = db.get('SELECT 1 AS x FROM assignments WHERE user_id = ? AND resource_type = ? AND resource_id = ?', userId, resourceType, resourceId);
  if (exists) return { ok: false, code: 400, msg: '这个对象已经指派给该账号' };
  db.tx(() => {
    db.run('INSERT INTO assignments(user_id, resource_type, resource_id, created_by) VALUES (?, ?, ?, ?)', userId, resourceType, resourceId, ctx.user.id);
    audit(ctx, 'user.assign.add', 'user', userId, null, { resource_type: resourceType, resource_id: resourceId, name }, ip);
  });
  return { ok: true, msg: '已指派' + ASSIGN_TYPES[resourceType] + '「' + name + '」给「' + user.name + '」' };
}

function removeAssignment(ctx, userId, kind, id, ip) {
  const user = db.get('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', userId);
  if (!user) return { ok: false, code: 404, msg: '用户不存在' };
  let before = null;
  if (kind === 'assignment') {
    const row = db.get('SELECT * FROM assignments WHERE id = ? AND user_id = ?', id, userId);
    if (!row) return { ok: false, code: 404, msg: '指派记录不存在' };
    before = { resource_type: row.resource_type, resource_id: row.resource_id };
    db.tx(() => {
      db.run('DELETE FROM assignments WHERE id = ?', id);
      audit(ctx, 'user.assign.remove', 'user', userId, before, null, ip);
    });
    return { ok: true, msg: '已收回' + (ASSIGN_TYPES[before.resource_type] || '') + '指派' };
  }
  if (kind === 'binding') {
    const row = db.get('SELECT * FROM client_bindings WHERE id = ? AND user_id = ?', id, userId);
    if (!row) return { ok: false, code: 404, msg: '绑定记录不存在' };
    before = { client_id: row.client_id };
    db.tx(() => {
      db.run('DELETE FROM client_bindings WHERE id = ?', id);
      audit(ctx, 'user.bind.remove', 'user', userId, before, null, ip);
    });
    return { ok: true, msg: '已解绑客户' };
  }
  if (kind === 'student') {
    const row = db.get('SELECT * FROM delivery_students WHERE id = ? AND user_id = ?', id, userId);
    if (!row) return { ok: false, code: 404, msg: '学员场次记录不存在' };
    before = { delivery_id: row.delivery_id, email: row.email };
    db.tx(() => {
      db.run('UPDATE delivery_students SET user_id = NULL WHERE id = ?', id);
      audit(ctx, 'user.assign.remove', 'user', userId, before, null, ip);
    });
    return { ok: true, msg: '已取消学员与该场次的关联' };
  }
  return { ok: false, code: 400, msg: '不支持的收回类型' };
}

/** 激活链接：校验令牌 → 设置密码 → 状态改为 active → 回填学员场次 user_id */
function findActivateInvite(token) {
  const inv = accounts.findInvite(S(token));
  if (!inv) return { ok: false, msg: '激活链接不存在或已使用，请联系主理人重新邀请。' };
  if (inv.expired) return { ok: false, msg: '激活链接已过期（有效期 7 天），请联系主理人重新邀请。' };
  const user = db.get('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', inv.user_id);
  if (!user) return { ok: false, msg: '邀请对应的账号不存在。' };
  if (user.status !== 'invited') return { ok: false, msg: '该账号已激活，请直接登录。' };
  return { ok: true, invite: inv, user };
}

function activateAccount(token, body, ip) {
  const chk = findActivateInvite(token);
  if (!chk.ok) return { ok: false, code: 400, msg: chk.msg };
  const password = String(body.password || '');
  const confirm = String(body.confirm_password || '');
  if (password.length < 8) return { ok: false, code: 400, msg: '密码至少 8 位' };
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return { ok: false, code: 400, msg: '密码需同时包含字母和数字' };
  if (password !== confirm) return { ok: false, code: 400, msg: '两次输入的密码不一致' };
  const { invite, user } = chk;
  const now = new Date().toISOString();
  db.tx(() => {
    db.run("UPDATE users SET password_hash = ?, status = 'active', updated_at = ? WHERE id = ?", hashPassword(password), now, user.id);
    db.run("UPDATE delivery_students SET user_id = ? WHERE lower(email) = ? AND user_id IS NULL", user.id, String(user.email).toLowerCase());
    accounts.clearMustChange(user.id);
    accounts.consumeInvite(invite.token, user.id);
    audit({ user }, 'user.activate', 'user', user.id, { status: 'invited' }, { status: 'active', email: user.email }, ip);
  });
  return { ok: true, msg: '账号已激活，请使用邮箱和刚设置的密码登录。' };
}

module.exports = {
  usersAdminPage,
  inviteUser,
  setUserStatus,
  resetUserPassword,
  updateUserRole,
  addAssignment,
  removeAssignment,
  findActivateInvite,
  activateAccount,
  resourceOptions,
  resourceName,
  INVITE_ROLES,
  STATUS_LABELS,
  verifyPassword,
};
