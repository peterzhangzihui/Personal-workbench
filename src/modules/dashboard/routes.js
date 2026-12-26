'use strict';
const express = require('express');
const { gate } = require('../../core/modules');
const { requirePerm } = require('../../core/rbac');
const { renderWithLayout } = require('../../core/render');
const svc = require('./service');

const router = express.Router();

router.get('/', gate('dashboard'), requirePerm('dashboard.view'), (req, res) => {
  renderWithLayout(res, 'dashboard', svc.dashboardPage(req.ctx));
});

module.exports = router;
