'use strict';
const express = require('express');
const db = require('../../db/connection');
const modules = require('../../core/modules');
const { requireOwner } = require('../../core/rbac');
const { verifyCsrf } = require('../../core/csrf');
const { audit } = require('../../core/audit');
const { renderWithLayout } = require('../../core/render');
const ui = require('../../core/ui');
const svc = require('./service');

const router = express.Router();

router.get('/', requireOwner, (req, res) => res.redirect('/admin/modules'));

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

module.exports = router;
