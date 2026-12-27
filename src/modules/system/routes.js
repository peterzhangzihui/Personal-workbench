'use strict';
const express = require('express');
const db = require('../../db/connection');
const modules = require('../../core/modules');
const { requireOwner } = require('../../core/rbac');
const { verifyCsrf } = require('../../core/csrf');
const { audit } = require('../../core/audit');
const events = require('../../core/events');
const { renderWithLayout } = require('../../core/render');
const ui = require('../../core/ui');
const svc = require('./service');
const backupCore = require('../../core/backup');
const usersSvc = require('./users-service');
const insightsSvc = require('./insights-service');
const exportCore = require('../../core/export');

const router = express.Router();

// eslint-disable-next-line no-unused-vars
router.get('/', requireOwner, (req, res) => res.redirect('/admin/modules'));

/* -------------------- 迭代看板（S5.2，仅 owner） -------------------- */

router.get('/insights', modules.gate('system'), requireOwner, (req, res) => {
  renderWithLayout(res, 'admin-insights', insightsSvc.insightsPage(req.ctx, { days: req.query.days }));
});

router.get('/insights/export.csv', modules.gate('system'), requireOwner, (req, res) => {
  const r = insightsSvc.insightsCsv(req.query.days);
  return exportCore.sendCsv(res, r.filename, r.csv);
});

router.get('/modules', modules.gate('system'), requireOwner, (req, res) => {
  renderWithLayout(res, 'module-admin', svc.modulesAdminPage(req.ctx, { toast: req.query.toast }));
});

router.get('/data', modules.gate('system'), requireOwner, (req, res) => {
  const data = svc.dataAdminPage(req.ctx, req.query);
  if (data.tableError) res.status(400);
  renderWithLayout(res, 'admin-data', data);
});

router.post('/modules/:id/state', verifyCsrf, modules.gate('system'), requireOwner, (req, res) => {
  const id = req.params.id;
  const next = String((req.body && req.body.state) || '');
  const manifest = modules.byId(id);
  if (!manifest || !modules.VALID_STATES.has(next)) {
    return ui.sendError(res, 404, '模块或目标状态不存在。', '/admin/modules');
  }
  const back = (msg) => res.redirect('/admin/modules?toast=' + encodeURIComponent(msg));
  if (id === 'system' && next === 'disabled') {
    return back('系统管理模块不能下线（否则无法在界面恢复），可选「隐藏」');
  }
  const row = db.get('SELECT state FROM module_states WHERE module_id = ?', id);
  const from = row ? row.state : manifest.defaultState;
  if (from === next) return back('「' + manifest.name + '」已经是「' + svc.STATE_LABELS[next] + '」状态');
  try {
    db.tx(() => {
      db.run(
        `INSERT INTO module_states(module_id, state, updated_by, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(module_id) DO UPDATE SET state = excluded.state, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        id,
        next,
        req.ctx.user.id,
        new Date().toISOString()
      );
      audit(req.ctx, 'module.state.change', 'module', id, { state: from }, { state: next }, req.ip);
    });
    events.track({
      name: 'module_toggle',
      path: '/admin/modules',
      userId: req.ctx.user.id,
      ip: req.ip,
      meta: { module_id: id, from, to: next },
    });
  } catch (err) {
    console.error('[system] module state change failed:', err);
    return back('切换失败，请稍后重试');
  }
  return back('「' + manifest.name + '」已切为「' + svc.STATE_LABELS[next] + '」，立即生效');
});

router.get('/shares', modules.gate('system'), requireOwner, (req, res) => {
  renderWithLayout(
    res,
    'admin-shares',
    svc.sharesAdminPage(req.ctx, { toast: req.query.toast, new: req.query.new })
  );
});

router.post('/shares', verifyCsrf, modules.gate('system'), requireOwner, (req, res) => {
  const r = svc.createShareAdmin(req.ctx, req.body || {}, req.ip);
  if (!r.ok) return ui.sendError(res, r.code || 400, r.msg, '/admin/shares');
  return res.redirect(
    303,
    '/admin/shares?toast=' + encodeURIComponent(r.msg) + '&new=' + encodeURIComponent(r.token)
  );
});

router.post('/shares/:id/revoke', verifyCsrf, modules.gate('system'), requireOwner, (req, res) => {
  const r = svc.revokeShareAdmin(req.ctx, Number(req.params.id), req.ip);
  if (!r.ok) return ui.sendError(res, r.code || 400, r.msg, '/admin/shares');
  return res.redirect(303, '/admin/shares?toast=' + encodeURIComponent(r.msg));
});


/* -------------------- 用户与账号（S3.1） -------------------- */

function usersPage(req, extra) {
  return usersSvc.usersAdminPage(
    req.ctx,
    Object.assign({ adminTabs: svc.adminTabs('/admin/users') }, extra || {})
  );
}

router.get('/users', modules.gate('system'), requireOwner, (req, res) => {
  renderWithLayout(res, 'admin-users', usersPage(req, { toast: req.query.toast, err: req.query.err }));
});

router.post('/users/invite', verifyCsrf, modules.gate('system'), requireOwner, (req, res) => {
  const r = usersSvc.inviteUser(req.ctx, req.body || {}, req.ip);
  if (!r.ok) {
    res.status(r.code || 400);
    return renderWithLayout(res, 'admin-users', usersPage(req, { err: r.msg }));
  }
  return renderWithLayout(res, 'admin-users', usersPage(req, { inviteResult: r.inviteResult, toast: r.msg }));
});

router.post('/users/:id/status', verifyCsrf, modules.gate('system'), requireOwner, (req, res) => {
  const next = String((req.body && req.body.status) || '') === 'active' ? 'active' : 'disabled';
  const r = usersSvc.setUserStatus(req.ctx, Number(req.params.id), next, req.ip);
  if (!r.ok) {
    res.status(r.code || 400);
    return renderWithLayout(res, 'admin-users', usersPage(req, { err: r.msg }));
  }
  return res.redirect(303, '/admin/users?toast=' + encodeURIComponent(r.msg));
});

router.post('/users/:id/reset-password', verifyCsrf, modules.gate('system'), requireOwner, (req, res) => {
  const r = usersSvc.resetUserPassword(req.ctx, Number(req.params.id), req.ip);
  if (!r.ok) {
    res.status(r.code || 400);
    return renderWithLayout(res, 'admin-users', usersPage(req, { err: r.msg }));
  }
  return renderWithLayout(
    res,
    'admin-users',
    usersPage(req, {
      toast: r.msg,
      inviteResult: { mode: 'reset', email: req.body && req.body.email ? String(req.body.email) : '', tempPassword: r.tempPassword },
    })
  );
});

router.post('/users/:id/role', verifyCsrf, modules.gate('system'), requireOwner, (req, res) => {
  const r = usersSvc.updateUserRole(req.ctx, Number(req.params.id), String((req.body && req.body.role) || ''), req.ip);
  if (!r.ok) {
    res.status(r.code || 400);
    return renderWithLayout(res, 'admin-users', usersPage(req, { err: r.msg }));
  }
  return res.redirect(303, '/admin/users?toast=' + encodeURIComponent(r.msg));
});

function readResource(raw) {
  const m = /^(client|delivery|course|asset):(\d+)$/.exec(String(raw || ''));
  return m ? { type: m[1], id: Number(m[2]) } : null;
}

router.post('/users/:id/assign', verifyCsrf, modules.gate('system'), requireOwner, (req, res) => {
  const body = req.body || {};
  let type = String(body.resource_type || '');
  let id = Number(body.resource_id) || 0;
  if (body.resource) {
    const p = readResource(body.resource);
    if (p) {
      type = p.type;
      id = p.id;
    }
  }
  const r = usersSvc.addAssignment(req.ctx, Number(req.params.id), type, id, req.ip);
  if (!r.ok) {
    res.status(r.code || 400);
    return renderWithLayout(res, 'admin-users', usersPage(req, { err: r.msg }));
  }
  return res.redirect(303, '/admin/users?toast=' + encodeURIComponent(r.msg));
});

router.post('/assign', verifyCsrf, modules.gate('system'), requireOwner, (req, res) => {
  const body = req.body || {};
  const backRaw = String(body.return || '/app');
  const back = /^\/(app|admin)(\/|$)/.test(backRaw) ? backRaw : '/app';
  const r = usersSvc.addAssignment(req.ctx, Number(body.user_id) || 0, String(body.resource_type || ''), Number(body.resource_id) || 0, req.ip);
  if (!r.ok) return ui.sendError(res, r.code || 400, r.msg, back);
  return res.redirect(303, back + (back.includes('?') ? '&' : '?') + 'toast=' + encodeURIComponent(r.msg));
});

router.post('/users/:id/assign/:kind/:aid/remove', verifyCsrf, modules.gate('system'), requireOwner, (req, res) => {
  const r = usersSvc.removeAssignment(req.ctx, Number(req.params.id), String(req.params.kind), Number(req.params.aid), req.ip);
  if (!r.ok) {
    res.status(r.code || 400);
    return renderWithLayout(res, 'admin-users', usersPage(req, { err: r.msg }));
  }
  return res.redirect(303, '/admin/users?toast=' + encodeURIComponent(r.msg));
});


/* -------------------- 审计日志（S3.3） -------------------- */

router.get('/audit', modules.gate('system'), requireOwner, (req, res) => {
  renderWithLayout(res, 'admin-audit', svc.auditAdminPage(req.ctx, Object.assign({}, req.query, { adminTabs: svc.adminTabs('/admin/audit') })));
});


/* -------------------- 备份恢复（S3.4） -------------------- */

router.get('/backup', modules.gate('system'), requireOwner, (req, res) => {
  renderWithLayout(res, 'admin-backup', svc.backupAdminPage(req.ctx, { toast: req.query.toast, err: req.query.err }));
});

router.post('/backup/run', verifyCsrf, modules.gate('system'), requireOwner, (req, res) => {
  try {
    const r = backupCore.createBackup({});
    audit(req.ctx, 'setting.backup', 'backup', r.name, null, { db_bytes: r.dbBytes, uploads_files: r.uploadsCount, removed: r.removed }, req.ip);
    const msg = '已生成备份 ' + r.name + (r.removed.length ? '，并清理最旧 ' + r.removed.length + ' 份' : '');
    return res.redirect(303, '/admin/backup?toast=' + encodeURIComponent(msg));
  } catch (err) {
    console.error('[backup] run failed:', err);
    return res.redirect(303, '/admin/backup?err=' + encodeURIComponent('备份失败：' + (err && err.message ? err.message : '未知错误')));
  }
});

module.exports = router;
