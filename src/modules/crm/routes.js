'use strict';
const express = require('express');
const { requirePerm } = require('../../core/rbac');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const svc = require('./service');

const router = express.Router();

router.get('/crm', gate('crm'), requirePerm('crm.client.read'), (req, res) => {
  renderWithLayout(res, 'list', svc.clientsPage(req.ctx));
});

router.get('/crm/leads', gate('crm'), requirePerm('crm.lead.read'), (req, res) => {
  renderWithLayout(res, 'list', svc.leadsPage(req.ctx));
});

module.exports = router;
