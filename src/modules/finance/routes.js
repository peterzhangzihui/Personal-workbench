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
const BASE = '/app/finance';

function flash(res, base, r) {
  const key = r.ok ? 'toast' : 'err';
  return res.redirect(303, base + '?' + key + '=' + encodeURIComponent(r.msg || ''));
}

function fail(res, r, base) {
  if (r.code === 403) return ui.sendError(res, 403, r.msg, base);
  if (r.code === 400) return ui.sendError(res, 400, r.msg, base);
  if (r.code === 404) return ui.sendError(res, 404, r.msg, base);
  return flash(res, base, r);
}

function withFlash(page, req) {
  return Object.assign(page, {
    toast: req.query.toast ? String(req.query.toast) : '',
    err: req.query.err ? String(req.query.err) : '',
  });
}

/* ---------------- 页面 ---------------- */

router.get('/finance', gate('finance'), requirePerm('finance.contract.read'), (req, res) => {
  renderWithLayout(res, 'finance', withFlash(svc.financePage(req.ctx, req.query), req));
});

router.get('/finance/contracts', gate('finance'), requirePerm('finance.contract.read'), (req, res) => {
  res.redirect(302, BASE);
});

router.get('/finance/payments', gate('finance'), requirePerm('finance.contract.read'), (req, res) => {
  renderWithLayout(res, 'finance-payments', withFlash(svc.paymentsPage(req.ctx, req.query), req));
});

router.get('/finance/costs', gate('finance'), requirePerm('finance.contract.read'), (req, res) => {
  renderWithLayout(res, 'finance-costs', withFlash(svc.costsPage(req.ctx, req.query), req));
});

/* ---------------- 经营报表 ---------------- */

router.get('/finance/reports', gate('finance'), requirePerm('finance.report.read'), (req, res) => {
  renderWithLayout(res, 'finance-reports', withFlash(svc.reportsPage(req.ctx, req.query), req));
});

router.get('/finance/reports/export.csv', gate('finance'), requirePerm('finance.report.read'), (req, res) => {
  const out = svc.exportReportCsv(req.ctx, req.query);
  return exporter.sendCsv(res, out.filename, out.csv);
});

/* ---------------- 合同写操作 ---------------- */

router.post('/finance/contracts', gate('finance'), verifyCsrf, requirePerm('finance.contract.write'), (req, res) => {
  const r = svc.createContract(req.ctx, req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, BASE);
  return flash(res, BASE, r);
});

router.post('/finance/contracts/:id(\\d+)', gate('finance'), verifyCsrf, requirePerm('finance.contract.write'), (req, res) => {
  const r = svc.updateContract(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, BASE);
  return flash(res, BASE, r);
});

router.post('/finance/contracts/:id(\\d+)/status', gate('finance'), verifyCsrf, requirePerm('finance.contract.write'), (req, res) => {
  const r = svc.setContractStatus(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, BASE);
  return flash(res, BASE, r);
});

router.post('/finance/contracts/:id(\\d+)/deliveries', gate('finance'), verifyCsrf, requirePerm('finance.contract.write'), (req, res) => {
  const r = svc.linkDelivery(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, BASE);
  return flash(res, BASE, r);
});

router.post('/finance/contracts/:id(\\d+)/payments', gate('finance'), verifyCsrf, requirePerm('finance.payment.write'), (req, res) => {
  const r = svc.createPayment(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, BASE + '/payments');
  return flash(res, BASE + '/payments', r);
});

/* ---------------- 回款写操作 ---------------- */

router.post('/finance/payments/:id(\\d+)/paid', gate('finance'), verifyCsrf, requirePerm('finance.payment.write'), (req, res) => {
  const r = svc.markPaymentPaid(req.ctx, Number(req.params.id), req.ip);
  if (!r.ok) return fail(res, r, BASE + '/payments');
  return flash(res, BASE + '/payments', r);
});

/* ---------------- 成本写操作 ---------------- */

router.post('/finance/costs', gate('finance'), verifyCsrf, requirePerm('finance.cost.write'), (req, res) => {
  const r = svc.createCost(req.ctx, req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, BASE + '/costs');
  return flash(res, BASE + '/costs', r);
});

router.post('/finance/costs/:id(\\d+)/delete', gate('finance'), verifyCsrf, requirePerm('finance.cost.write'), (req, res) => {
  const r = svc.deleteCost(req.ctx, Number(req.params.id), req.ip);
  if (!r.ok) return fail(res, r, BASE + '/costs');
  return flash(res, BASE + '/costs', r);
});

module.exports = router;
module.exports.BASE = BASE;
