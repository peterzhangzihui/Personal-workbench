'use strict';
const express = require('express');
const exporter = require('../../core/export');
const { requirePerm } = require('../../core/rbac');
const { verifyCsrf } = require('../../core/csrf');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const ui = require('../../core/ui');
const svc = require('./service');

const router = express.Router();
const BASE = '/app/delivery';

function flash(res, r) {
  const key = r.ok ? 'toast' : 'err';
  return res.redirect(303, BASE + '?' + key + '=' + encodeURIComponent(r.msg));
}

function fail(res, r) {
  if (r.code === 403) return ui.sendError(res, 403, r.msg, BASE);
  if (r.code === 400) return ui.sendError(res, 400, r.msg, BASE);
  return flash(res, r);
}

function anyPerm(codes) {
  return (req, res, next) => {
    const ctx = req.ctx;
    if (!ctx) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
    if (codes.some((c) => ctx.perms.has(c))) return next();
    return res.status(403).render('errors/403', {
      title: '无权限访问',
      message: '当前账号没有推进场次状态的权限。',
      backHref: '/app',
    });
  };
}

router.get('/delivery', gate('delivery'), requirePerm('delivery.session.read'), (req, res) => {
  renderWithLayout(
    res,
    'delivery',
    Object.assign(svc.deliveryPage(req.ctx, req.query), {
      toast: req.query.toast ? String(req.query.toast) : '',
      err: req.query.err ? String(req.query.err) : '',
    })
  );
});

router.get('/delivery/calendar', gate('delivery'), requirePerm('delivery.session.read'), (req, res) => {
  renderWithLayout(res, 'delivery-calendar', svc.calendarPage(req.ctx, req.query));
});

router.post('/delivery', gate('delivery'), verifyCsrf, requirePerm('delivery.session.write'), (req, res) => {
  return fail(res, svc.createDelivery(req.ctx, req.body || {}, req.ip));
});

router.post('/delivery/:id', gate('delivery'), verifyCsrf, requirePerm('delivery.session.write'), (req, res) => {
  return fail(res, svc.updateDelivery(req.ctx, Number(req.params.id), req.body || {}, req.ip));
});

router.post('/delivery/:id/status', gate('delivery'), verifyCsrf, anyPerm(['delivery.session.status', 'delivery.session.write']), (req, res) => {
  return fail(res, svc.transitionDelivery(req.ctx, Number(req.params.id), req.body || {}, req.ip));
});

router.post('/delivery/:id/delete', gate('delivery'), verifyCsrf, requirePerm('delivery.session.delete'), (req, res) => {
  return fail(res, svc.deleteDelivery(req.ctx, Number(req.params.id), req.ip));
});

router.post('/delivery/:id/tasks', gate('delivery'), verifyCsrf, requirePerm('delivery.task.write'), (req, res) => {
  return fail(res, svc.createTask(req.ctx, Number(req.params.id), req.body || {}, req.ip));
});

router.post('/delivery/:id/tasks/update', gate('delivery'), verifyCsrf, requirePerm('delivery.task.write'), (req, res) => {
  return fail(res, svc.updateTask(req.ctx, Number(req.params.id), req.body || {}, req.ip));
});

router.post('/delivery/:id/tasks/delete', gate('delivery'), verifyCsrf, requirePerm('delivery.task.write'), (req, res) => {
  return fail(res, svc.deleteTask(req.ctx, Number(req.params.id), req.body || {}, req.ip));
});


router.get('/delivery/export.csv', gate('delivery'), requirePerm('delivery.session.read'), (req, res) => {
  const out = exporter.exportDeliveries(req.ctx);
  return exporter.sendCsv(res, out.filename, out.csv);
});

module.exports = router;
