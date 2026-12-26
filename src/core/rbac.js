'use strict';
const db = require('../db/connection');

const ROLE_LABELS = {
  owner: '主理人',
  ops: '运营协作者',
  editor: '内容协作者',
  client: '客户方对接人',
  student: '学员',
  guest: '访客',
};

const SCOPE_BADGES = {
  owner: '全部数据',
  ops: '仅被指派对象',
  editor: '仅被指派 / 本人创建',
  client: '仅所属项目',
  student: '仅本人场次',
  guest: '仅公开内容',
};

function loadCtx(req, _res, next) {
  if (!req.user) {
    req.ctx = null;
    return next();
  }
  const roles = db
    .all(
      'SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? ORDER BY r.id',
      req.user.id
    )
    .map((r) => r.code);
  const perms = new Set(
    db
      .all(
        'SELECT DISTINCT p.code FROM user_roles ur ' +
          'JOIN role_permissions rp ON rp.role_id = ur.role_id ' +
          'JOIN permissions p ON p.id = rp.permission_id WHERE ur.user_id = ?',
        req.user.id
      )
      .map((r) => r.code)
  );
  const moduleStates = {};
  for (const row of db.all('SELECT module_id, state FROM module_states')) moduleStates[row.module_id] = row.state;
  req.ctx = {
    user: req.user,
    roles,
    perms,
    moduleStates,
    isOwner: roles.includes('owner'),
  };
  next();
}

function roleBadge(ctx) {
  if (!ctx) return '';
  const main = ctx.roles[0] || 'guest';
  return (ROLE_LABELS[main] || main) + ' · ' + (SCOPE_BADGES[main] || '');
}

function requirePerm(code) {
  return (req, res, next) => {
    const ctx = req.ctx;
    if (!ctx) {
      if (req.method === 'GET') return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
      return res.status(401).json({ ok: false, error: '未登录' });
    }
    if (ctx.perms.has(code)) return next();
    return res.status(403).render('errors/403', {
      title: '无权限访问',
      message: '当前账号没有访问这个页面的权限。',
      backHref: '/app',
    });
  };
}

function requireOwner(req, res, next) {
  if (req.ctx && req.ctx.isOwner) return next();
  return res.status(403).render('errors/403', {
    title: '无权限访问',
    message: '只有主理人可以进入系统管理。',
    backHref: '/app',
  });
}

module.exports = { loadCtx, roleBadge, requirePerm, requireOwner, ROLE_LABELS, SCOPE_BADGES };
