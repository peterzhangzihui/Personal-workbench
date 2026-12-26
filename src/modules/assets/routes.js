'use strict';
const express = require('express');
const { requirePerm } = require('../../core/rbac');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const svc = require('./service');

const router = express.Router();

router.get('/assets', gate('assets'), requirePerm('assets.asset.read'), (req, res) => {
  renderWithLayout(res, 'list', svc.assetsPage(req.ctx, req.query));
});

module.exports = router;
