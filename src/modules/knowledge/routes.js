'use strict';
const express = require('express');
const { requirePerm } = require('../../core/rbac');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const svc = require('./service');

const router = express.Router();

router.get('/knowledge', gate('knowledge'), requirePerm('knowledge.note.read'), (req, res) => {
  renderWithLayout(res, 'list', svc.knowledgePage(req.ctx, req.query));
});

module.exports = router;
