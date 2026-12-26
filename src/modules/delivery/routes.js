'use strict';
const express = require('express');
const { requirePerm } = require('../../core/rbac');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const svc = require('./service');

const router = express.Router();

router.get('/delivery', gate('delivery'), requirePerm('delivery.session.read'), (req, res) => {
  renderWithLayout(res, 'list', svc.deliveryPage(req.ctx, req.query));
});

module.exports = router;
