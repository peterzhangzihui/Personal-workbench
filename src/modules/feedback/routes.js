'use strict';
const express = require('express');
const multer = require('multer');
const { requirePerm } = require('../../core/rbac');
const { verifyCsrf } = require('../../core/csrf');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const ui = require('../../core/ui');
const svc = require('./service');

const router = express.Router();

function uploadCsv(req, res, next) {
  if (!req.is('multipart/form-data')) return next();
  const m = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } }).single('csv_file');
  m(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'CSV 文件不能超过 5MB' : '上传失败：' + err.message;
      return ui.sendError(res, 400, msg, '/app/feedback/import');
    }
    return next();
  });
}

function parseId(v) {
  return /^\d+$/.test(String(v)) ? Number(v) : 0;
}

function renderReport(req, res, opts) {
  const id = parseId(req.params.id);
  const data = svc.reportView(req.ctx, id, opts);
  if (!data) return ui.sendError(res, 403, '场次不存在或无权查看该报告', '/app/feedback');
  return renderWithLayout(
    res,
    'feedback-report',
    Object.assign(data, {
      toast: req.query.toast ? String(req.query.toast) : '',
      err: req.query.err ? String(req.query.err) : '',
    })
  );
}

router.get('/feedback', gate('feedback'), requirePerm('feedback.survey.read'), (req, res) => {
  renderWithLayout(
    res,
    'feedback',
    Object.assign(svc.feedbackPage(req.ctx, req.query), {
      toast: req.query.toast ? String(req.query.toast) : '',
      err: req.query.err ? String(req.query.err) : '',
    })
  );
});

router.get('/feedback/import', gate('feedback'), requirePerm('feedback.survey.import'), (req, res) => {
  renderWithLayout(res, 'feedback-import', svc.importPage(req.ctx));
});

router.post(
  '/feedback/import',
  gate('feedback'),
  requirePerm('feedback.survey.import'),
  uploadCsv,
  verifyCsrf,
  (req, res) => {
    const r = svc.importSurvey(req.ctx, req.body || {}, req.file || null, req.ip);
    if (!r.ok) return ui.sendError(res, r.code || 400, r.msg, '/app/feedback/import');
    const q = 'survey=' + r.surveyId + '&toast=' + encodeURIComponent(r.msg);
    return res.redirect(303, '/app/deliveries/' + r.deliveryId + '/report?' + q);
  }
);

router.get('/deliveries/:id/report', gate('feedback'), requirePerm('feedback.report.read'), (req, res) => {
  const id = parseId(req.params.id);
  const opts = { survey: req.query.survey };
  if (String(req.query.screen) === '1') {
    const data = svc.screenView(req.ctx, id, opts);
    if (!data) return ui.sendError(res, 403, '场次不存在或无权查看该报告', '/app/feedback');
    return res.render('feedback-screen', data, (err, html) => {
      if (err) {
        console.error('[feedback] screen view failed:', err);
        return res.status(500).send('大屏页面渲染失败');
      }
      return res.send(html);
    });
  }
  return renderReport(req, res, opts);
});

router.post('/deliveries/:id/report/highlights', gate('feedback'), verifyCsrf, requirePerm('feedback.highlight.publish'), (req, res) => {
  const id = parseId(req.params.id);
  const r = svc.createHighlight(req.ctx, id, req.body || {}, req.ip);
  if (!r.ok) {
    if (r.code === 403) return ui.sendError(res, 403, r.msg, '/app/feedback');
    return res.redirect(303, '/app/deliveries/' + id + '/report?err=' + encodeURIComponent(r.msg));
  }
  return res.redirect(303, '/app/deliveries/' + id + '/report?toast=' + encodeURIComponent(r.msg));
});

router.post('/deliveries/:id/report/highlights/:hid/publish', gate('feedback'), verifyCsrf, requirePerm('feedback.highlight.publish'), (req, res) => {
  const id = parseId(req.params.id);
  const hid = parseId(req.params.hid);
  const r = svc.setHighlightPublic(req.ctx, id, hid, req.body || {}, req.ip);
  if (!r.ok) {
    if (r.code === 403) return ui.sendError(res, 403, r.msg, '/app/feedback');
    return res.redirect(303, '/app/deliveries/' + id + '/report?err=' + encodeURIComponent(r.msg));
  }
  return res.redirect(303, '/app/deliveries/' + id + '/report?toast=' + encodeURIComponent(r.msg));
});

router.post('/deliveries/:id/report/publish', gate('feedback'), verifyCsrf, requirePerm('feedback.highlight.publish'), (req, res) => {
  const id = parseId(req.params.id);
  const r = svc.setReportPublish(req.ctx, id, req.body || {}, req.ip);
  if (!r.ok) {
    if (r.code === 403) return ui.sendError(res, 403, r.msg, '/app/feedback');
    return res.redirect(303, '/app/deliveries/' + id + '/report?err=' + encodeURIComponent(r.msg));
  }
  return res.redirect(303, '/app/deliveries/' + id + '/report?toast=' + encodeURIComponent(r.msg));
});

module.exports = router;
