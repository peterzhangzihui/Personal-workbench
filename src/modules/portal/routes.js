'use strict';
const express = require('express');
const { requirePerm } = require('../../core/rbac');
const { verifyCsrf } = require('../../core/csrf');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const ui = require('../../core/ui');
const svc = require('./service');

const router = express.Router();
const BASE = '/app/portal';

function flash(res, back, r) {
  const key = r.ok ? 'toast' : 'err';
  const base = r.ok ? back : back;
  return res.redirect(303, base + '?' + key + '=' + encodeURIComponent(r.msg));
}

function fail(res, r, back) {
  if (r.code === 403 || r.code === 400 || r.code === 404) return ui.sendError(res, r.code, r.msg, back || BASE);
  return flash(res, back || BASE, r);
}

function respond(res, r, back) {
  if (!r.ok) return fail(res, r, back);
  return flash(res, back, r);
}

router.get('/portal', gate('portal'), requirePerm('portal.page.read'), (req, res) => {
  renderWithLayout(
    res,
    'portal-config',
    Object.assign(svc.portalConfigPage(req.ctx, req.query), {
      toast: req.query.toast ? String(req.query.toast) : '',
      err: req.query.err ? String(req.query.err) : '',
    })
  );
});

router.get('/portal/inquiries', gate('portal'), requirePerm('portal.inquiry.read'), (req, res) => {
  renderWithLayout(
    res,
    'portal-inquiries',
    Object.assign(svc.portalInquiriesPage(req.ctx, req.query), {
      toast: req.query.toast ? String(req.query.toast) : '',
      err: req.query.err ? String(req.query.err) : '',
    })
  );
});

router.post('/portal/sections/:id', gate('portal'), verifyCsrf, requirePerm('portal.page.write'), (req, res) => {
  return respond(res, svc.saveSection(req.ctx, Number(req.params.id), req.body || {}, req.ip), BASE);
});

router.post('/portal/sections/:id/publish', gate('portal'), verifyCsrf, requirePerm('portal.page.publish'), (req, res) => {
  return respond(res, svc.setSectionPublish(req.ctx, Number(req.params.id), req.body || {}, req.ip), BASE);
});

router.post('/portal/courses/:id/publish', gate('portal'), verifyCsrf, requirePerm('portal.page.publish'), (req, res) => {
  const r = svc.setCoursePortal(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok && r.code !== 403 && r.code !== 400) return flash(res, BASE, r);
  if (!r.ok) return flash(res, BASE, r);
  return flash(res, BASE, r);
});

router.post('/portal/courses/:id/sort', gate('portal'), verifyCsrf, requirePerm('portal.page.write'), (req, res) => {
  return respond(res, svc.setSort(req.ctx, 'course', Number(req.params.id), req.body || {}, req.ip), BASE);
});

router.post('/portal/cases/:id/publish', gate('portal'), verifyCsrf, requirePerm('portal.page.publish'), (req, res) => {
  return respond(res, svc.setCasePortal(req.ctx, Number(req.params.id), req.body || {}, req.ip), BASE);
});

router.post('/portal/cases/:id/sort', gate('portal'), verifyCsrf, requirePerm('portal.page.write'), (req, res) => {
  return respond(res, svc.setSort(req.ctx, 'case', Number(req.params.id), req.body || {}, req.ip), BASE);
});

module.exports = router;
