'use strict';
const express = require('express');
const { requirePerm } = require('../../core/rbac');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const svc = require('./service');

const router = express.Router();

router.get('/finance', gate('finance'), requirePerm('finance.contract.read'), (req, res) => {
  renderWithLayout(res, 'list', svc.financePage(req.ctx));
});

module.exports = router;
