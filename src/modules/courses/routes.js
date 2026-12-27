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

function flash(res, msg, isErr) {
  const key = isErr ? 'err' : 'toast';
  return res.redirect(303, '/app/courses?' + key + '=' + encodeURIComponent(msg));
}

function fail(res, r) {
  if (r.code === 403) return ui.sendError(res, 403, r.msg, '/app/courses');
  if (r.code === 400) return ui.sendError(res, 400, r.msg, '/app/courses');
  return flash(res, r.msg, true);
}

router.get('/courses', gate('courses'), requirePerm('courses.course.read'), (req, res) => {
  renderWithLayout(
    res,
    'courses',
    Object.assign(svc.coursesPage(req.ctx, req.query), {
      toast: req.query.toast ? String(req.query.toast) : '',
      err: req.query.err ? String(req.query.err) : '',
    })
  );
});

router.post('/courses', gate('courses'), verifyCsrf, requirePerm('courses.course.write'), (req, res) => {
  const r = svc.createCourse(req.ctx, req.body || {}, req.ip);
  if (!r.ok) return fail(res, r);
  return flash(res, r.msg);
});

router.post('/courses/:id', gate('courses'), verifyCsrf, requirePerm('courses.course.write'), (req, res) => {
  const r = svc.updateCourse(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r);
  return flash(res, r.msg);
});

router.post('/courses/:id/versions', gate('courses'), verifyCsrf, requirePerm('courses.version.write'), (req, res) => {
  const r = svc.createVersion(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r);
  return flash(res, r.msg);
});

router.post('/courses/:id/publish', gate('courses'), verifyCsrf, requirePerm('courses.course.publish'), (req, res) => {
  const r = svc.setPublish(req.ctx, Number(req.params.id), req.body || {}, req.ip);
  if (!r.ok) return fail(res, r);
  return flash(res, r.msg);
});


router.get('/courses/export.csv', gate('courses'), requirePerm('courses.course.read'), (req, res) => {
  const out = exporter.exportCourses(req.ctx);
  return exporter.sendCsv(res, out.filename, out.csv);
});

module.exports = router;
