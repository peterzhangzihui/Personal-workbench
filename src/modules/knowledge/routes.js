'use strict';
const express = require('express');
const { requirePerm } = require('../../core/rbac');
const { verifyCsrf } = require('../../core/csrf');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const ui = require('../../core/ui');
const svc = require('./service');
const aiSvc = require('./ai-service');

const router = express.Router();
const BASE = '/app/knowledge';

function withFlash(page, req) {
  return Object.assign(page, {
    toast: req.query.toast ? String(req.query.toast) : '',
    err: req.query.err ? String(req.query.err) : '',
  });
}

router.get('/knowledge', gate('knowledge'), requirePerm('knowledge.note.read'), (req, res) => {
  renderWithLayout(res, 'knowledge', withFlash(svc.knowledgePage(req.ctx, req.query), req));
});

router.get('/knowledge/notes/new', gate('knowledge'), requirePerm('knowledge.note.write'), (req, res) => {
  renderWithLayout(res, 'knowledge-note', withFlash(svc.noteEditorModel(req.ctx, null), req));
});

router.get('/knowledge/notes/:id(\\d+)', gate('knowledge'), requirePerm('knowledge.note.read'), (req, res) => {
  const id = Number(req.params.id);
  const row = svc.findNote(id);
  if (!row) return ui.sendError(res, 404, '笔记不存在或已删除。', BASE);
  if (!svc.canView(req.ctx, row)) return ui.sendError(res, 403, '当前账号无权查看这篇笔记。', BASE);
  return renderWithLayout(res, 'knowledge-note', withFlash(svc.noteEditorModel(req.ctx, id), req));
});

router.post('/knowledge/notes', gate('knowledge'), verifyCsrf, requirePerm('knowledge.note.write'), (req, res) => {
  const r = svc.createNote(req.ctx, req.body || {}, req.ip);
  if (!r.ok) {
    if (r.code === 403) return ui.sendError(res, 403, r.msg, BASE);
    return res.redirect(303, BASE + '/notes/new?err=' + encodeURIComponent(r.msg || '保存失败'));
  }
  return res.redirect(303, BASE + '/notes/' + r.id + '?toast=' + encodeURIComponent(r.msg));
});

router.post('/knowledge/notes/:id(\\d+)', gate('knowledge'), verifyCsrf, requirePerm('knowledge.note.write'), (req, res) => {
  const id = Number(req.params.id);
  const r = svc.updateNote(req.ctx, id, req.body || {}, req.ip);
  if (!r.ok) {
    if (r.code === 403) return ui.sendError(res, 403, r.msg, BASE + '/notes/' + id);
    if (r.code === 404) return ui.sendError(res, 404, r.msg, BASE);
    return res.redirect(303, BASE + '/notes/' + id + '?err=' + encodeURIComponent(r.msg || '保存失败'));
  }
  return res.redirect(303, BASE + '/notes/' + id + '?toast=' + encodeURIComponent(r.msg));
});

router.post('/knowledge/notes/:id(\\d+)/delete', gate('knowledge'), verifyCsrf, requirePerm('knowledge.note.delete'), (req, res) => {
  const id = Number(req.params.id);
  const r = svc.deleteNote(req.ctx, id, req.ip);
  if (!r.ok) return ui.sendError(res, r.code || 400, r.msg, BASE);
  return res.redirect(303, BASE + '?toast=' + encodeURIComponent(r.msg));
});

/* -------------------- AI 助手（S4.4） -------------------- */

const AI_BASE = '/app/knowledge/ai';

router.get('/knowledge/ai', gate('knowledge'), requirePerm('knowledge.note.write'), (req, res) => {
  renderWithLayout(res, 'knowledge-ai', withFlash(aiSvc.aiPage(req.ctx, req.query), req));
});

function aiFail(res, r) {
  return ui.sendError(res, r.code || 400, r.msg || 'AI 调用失败，请稍后重试', AI_BASE);
}

router.post('/knowledge/ai/outline', gate('knowledge'), verifyCsrf, requirePerm('knowledge.note.write'), async (req, res, next) => {
  try {
    const r = await aiSvc.runOutline(req.ctx, req.body || {}, req.ip);
    if (!r.ok) return aiFail(res, r);
    return res.redirect(303, AI_BASE + '?toast=' + encodeURIComponent(r.msg));
  } catch (err) {
    return next(err);
  }
});

router.post('/knowledge/ai/summary', gate('knowledge'), verifyCsrf, requirePerm('knowledge.note.write'), async (req, res, next) => {
  try {
    const r = await aiSvc.runSummary(req.ctx, req.body || {}, req.ip);
    if (!r.ok) return aiFail(res, r);
    return res.redirect(303, AI_BASE + '?toast=' + encodeURIComponent(r.msg));
  } catch (err) {
    return next(err);
  }
});

router.post('/knowledge/ai/qa', gate('knowledge'), verifyCsrf, requirePerm('knowledge.note.write'), async (req, res, next) => {
  try {
    const r = await aiSvc.runQa(req.ctx, req.body || {}, req.ip);
    if (!r.ok) return aiFail(res, r);
    return res.redirect(303, AI_BASE + '?toast=' + encodeURIComponent(r.msg));
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
