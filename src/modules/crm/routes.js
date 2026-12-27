'use strict';
const express = require('express');
const multer = require('multer');
const exporter = require('../../core/export');
const importSvc = require('./import');
const { requirePerm } = require('../../core/rbac');
const { verifyCsrf } = require('../../core/csrf');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const ui = require('../../core/ui');
const svc = require('./service');

const router = express.Router();
const uploadMem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 } });

function importPage(extra) {
  return Object.assign(
    {
      title: '导入线索',
      moduleCode: 'M02',
      headerIcon: 'users',
      breadcrumb: [{ label: '客户与商机', href: '/app/crm' }, { label: '线索', href: '/app/crm/leads' }, { label: '导入线索' }],
      subtitle: '按模板 CSV 批量导入线索：逐行校验，成功入库，失败行给出原因',
      templateCsv: importSvc.TEMPLATE,
      headers: importSvc.HEADERS,
      result: null,
      toast: '',
    },
    extra || {}
  );
}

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

router.post('/crm/clients/:id(\\d+)', gate('crm'), verifyCsrf, requirePerm('crm.client.write'), (req, res) => {
  const r = svc.updateClient(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm');
  return flash(res, '/app/crm', r.msg);
});

router.post('/crm/contacts', gate('crm'), verifyCsrf, requirePerm('crm.contact.write'), (req, res) => {
  const r = svc.createContact(req.ctx, req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm');
  return flash(res, '/app/crm', r.msg);
});

router.post('/crm/contacts/:id(\\d+)', gate('crm'), verifyCsrf, requirePerm('crm.contact.write'), (req, res) => {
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

router.post('/crm/leads/:id(\\d+)', gate('crm'), verifyCsrf, requirePerm('crm.lead.write'), (req, res) => {
  const r = svc.updateLead(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm/leads');
  return flash(res, '/app/crm/leads', r.msg);
});

router.post('/crm/leads/:id(\\d+)/stage', gate('crm'), verifyCsrf, requirePerm('crm.lead.write'), (req, res) => {
  const r = svc.advanceLead(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm/leads');
  return flash(res, '/app/crm/leads', r.msg);
});

router.post('/crm/leads/:id(\\d+)/convert', gate('crm'), verifyCsrf, requirePerm('crm.lead.convert'), (req, res) => {
  const r = svc.convertLead(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r, '/app/crm/leads');
  return flash(res, '/app/crm/leads', r.msg);
});


/* -------------------- 导出 CSV（S3.4） -------------------- */

router.get('/crm/export/clients.csv', gate('crm'), requirePerm('crm.client.read'), (req, res) => {
  if (!req.ctx.perms.has('crm.client.export')) return ui.sendError(res, 403, '当前账号没有导出客户的权限。', '/app/crm');
  const out = exporter.exportClients(req.ctx);
  return exporter.sendCsv(res, out.filename, out.csv);
});

router.get('/crm/export/leads.csv', gate('crm'), requirePerm('crm.lead.read'), (req, res) => {
  if (!req.ctx.perms.has('crm.client.export')) return ui.sendError(res, 403, '当前账号没有导出数据的权限。', '/app/crm/leads');
  const out = exporter.exportLeads(req.ctx);
  return exporter.sendCsv(res, out.filename, out.csv);
});

/* -------------------- 导入线索（S3.4） -------------------- */

router.get('/crm/leads/import/template.csv', gate('crm'), requirePerm('crm.lead.write'), (req, res) => {
  return exporter.sendCsv(res, '线索导入模板.csv', '\ufeff' + importSvc.TEMPLATE);
});

// 兼容未挂 requirePerm 注入口的写法：在上方用 crm.lead.read 占位，这里统一做写权限校验
function requireLeadWrite(req, res, next) {
  if (req.ctx && req.ctx.perms.has('crm.lead.write')) return next();
  return ui.sendError(res, 403, '当前账号没有导入线索的权限。', '/app/crm/leads');
}

router.get('/crm/leads/import', gate('crm'), requireLeadWrite, (req, res) => {
  renderWithLayout(res, 'crm-leads-import', importPage({ toast: req.query.toast ? String(req.query.toast) : '' }));
});

router.post('/crm/leads/import', gate('crm'), uploadMem.single('file'), verifyCsrf, requireLeadWrite, (req, res) => {
  const body = Object.assign({}, req.body || {});
  if (req.file && req.file.buffer && req.file.buffer.length) {
    body.csv_text = req.file.buffer.toString('utf8');
  }
  const r = importSvc.importLeadsCsv(req.ctx, body, req.ip);
  if (!r.ok) {
    res.status(r.code || 400);
    return renderWithLayout(res, 'crm-leads-import', importPage({ result: { ok: false, msg: r.msg } }));
  }
  return renderWithLayout(
    res,
    'crm-leads-import',
    importPage({
      result: { ok: true, total: r.total, created: r.created, failed: r.failed, errors: r.errors, msg: r.msg },
      toast: r.msg,
    })
  );
});

module.exports = router;
