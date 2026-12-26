'use strict';
const express = require('express');
const { requirePerm } = require('../../core/rbac');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const svc = require('./service');

const router = express.Router();

router.get('/courses', gate('courses'), requirePerm('courses.course.read'), (req, res) => {
  renderWithLayout(res, 'list', svc.coursesPage(req.ctx));
});

module.exports = router;
