'use strict';
const express = require('express');
const { requirePerm } = require('../../core/rbac');
const { verifyCsrf } = require('../../core/csrf');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const ui = require('../../core/ui');
const svc = require('./service');

const router = express.Router();

function flash(res, base, msg, isErr) {
  const key = isErr ? 'err' : 'toast';
  return res.redirect(303, base + '?' + key + '=' + encodeURIComponent(msg));
}

function fail(res, r, base) {
  if (r.code === 403) return ui.sendError(res, 403, r.msg, '/app/crm');
  if (r.code === 400) return ui.sendError(res, 400, r.msg, base);
  return flash(res, base, r.msg, true);
}

router.get('/crm', gate('crm'), requirePerm('crm.client.read'), (req, res) => {
  renderWithLayout(
    res,
    'crm-clients',
    Object.assign(svc.clientsPage(req.ctx, req.query), {
      toast: req.query.toast ? String(req.query.toast) : '',
      err: req.query.err ? String(req.query.err) : '',
    })
  );
});

router.get('/crm/leads', gate('crm'), requirePerm('crm.lead.read'), (req, res) => {
  renderWithLayout(
    res,
    'crm-leads',
    Object.assign(svc.leadsPage(req.ctx, req.query), {
      toast: req.query.toast ? String(req.query.toast) : '',
      err: req.query.err ? String(req.query.err) : '',
    })
  );
});

router.post('/crm/clients', gate('crm'), verifyCsrf, requirePerm('crm.client.write'), (req, res) => {
  const r = svc.createClient(req.ctx, req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm');
  return flash(res, '/app/crm', r.msg);
});

router.post('/crm/clients/:id', gate('crm'), verifyCsrf, requirePerm('crm.client.write'), (req, res) => {
  const r = svc.updateClient(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm');
  return flash(res, '/app/crm', r.msg);
});

router.post('/crm/contacts', gate('crm'), verifyCsrf, requirePerm('crm.contact.write'), (req, res) => {
  const r = svc.createContact(req.ctx, req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm');
  return flash(res, '/app/crm', r.msg);
});

router.post('/crm/contacts/:id', gate('crm'), verifyCsrf, requirePerm('crm.contact.write'), (req, res) => {
  const r = svc.updateContact(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm');
  return flash(res, '/app/crm', r.msg);
});

router.post('/crm/interactions', gate('crm'), verifyCsrf, (req, res, next) => {
  const ctx = req.ctx;
  if (!(ctx.perms.has('crm.client.write') || ctx.perms.has('crm.lead.write'))) {
    return ui.sendError(res, 403, '当前账号没有权限添加跟进记录。', '/app/crm');
  }
  next();
}, (req, res) => {
  const body = req.body || {};
  const r = svc.createInteraction(req.ctx, body, req.ip);
  const base = String(body.return) === 'leads' ? '/app/crm/leads' : '/app/crm';
  if (!r.ok) return fail(res, r, base);
  return flash(res, base, r.msg);
});

router.post('/crm/leads', gate('crm'), verifyCsrf, requirePerm('crm.lead.write'), (req, res) => {
  const r = svc.createLead(req.ctx, req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm/leads');
  return flash(res, '/app/crm/leads', r.msg);
});

router.post('/crm/leads/:id', gate('crm'), verifyCsrf, requirePerm('crm.lead.write'), (req, res) => {
  const r = svc.updateLead(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm/leads');
  return flash(res, '/app/crm/leads', r.msg);
});

router.post('/crm/leads/:id/stage', gate('crm'), verifyCsrf, requirePerm('crm.lead.write'), (req, res) => {
  const r = svc.advanceLead(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm/leads');
  return flash(res, '/app/crm/leads', r.msg);
});

router.post('/crm/leads/:id/convert', gate('crm'), verifyCsrf, requirePerm('crm.lead.convert'), (req, res) => {
  const r = svc.convertLead(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm/leads');
  return flash(res, '/app/crm/leads', r.msg);
});

module.exports = router;
