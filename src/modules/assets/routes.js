'use strict';
const express = require('express');
const exporter = require('../../core/export');
const multer = require('multer');
const { requirePerm } = require('../../core/rbac');
const { verifyCsrf } = require('../../core/csrf');
const { gate } = require('../../core/modules');
const { renderWithLayout } = require('../../core/render');
const ui = require('../../core/ui');
const svc = require('./service');

const router = express.Router();
const BASE = '/app/assets';

function flash(res, r, base) {
  const key = r.ok ? 'toast' : 'err';
  return res.redirect(303, (base || BASE) + '?' + key + '=' + encodeURIComponent(r.msg));
}

function fail(res, r) {
  if (r.code === 403) return ui.sendError(res, 403, r.msg, BASE);
  if (r.code === 400) return ui.sendError(res, 400, r.msg, BASE);
  return flash(res, r);
}

function uploadSingle(req, res, next) {
  if (!req.is('multipart/form-data')) return next();
  const m = multer({ storage: multer.memoryStorage(), limits: { fileSize: svc.maxBytes() } }).single('file');
  m(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `文件超过大小上限（${svc.maxMb()}MB）` : '上传失败：' + err.message;
      return ui.sendError(res, 400, msg, '/app/assets/upload');
    }
    return next();
  });
}

router.get('/assets', gate('assets'), requirePerm('assets.asset.read'), (req, res) => {
  renderWithLayout(
    res,
    'assets',
    Object.assign(svc.assetsPage(req.ctx, req.query), {
      toast: req.query.toast ? String(req.query.toast) : '',
      err: req.query.err ? String(req.query.err) : '',
    })
  );
});

router.get('/assets/upload', gate('assets'), requirePerm('assets.asset.write'), (req, res) => {
  renderWithLayout(res, 'asset-upload', svc.uploadPage(req.ctx));
});

router.post('/assets/upload', gate('assets'), requirePerm('assets.asset.write'), uploadSingle, verifyCsrf, (req, res) => {
  const r = svc.saveUploadedAsset(req.ctx, req.body || {}, req.file || null, req.ip);
  if (!r.ok) {
    if (r.code === 403 || r.code === 400) return ui.sendError(res, r.code, r.msg, '/app/assets/upload');
    return flash(res, r);
  }
  return flash(res, r);
});

router.get('/assets/recycle', gate('assets'), requirePerm('assets.recycle.manage'), (req, res) => {
  renderWithLayout(
    res,
    'assets-recycle',
    Object.assign(svc.recyclePage(req.ctx), {
      toast: req.query.toast ? String(req.query.toast) : '',
      err: req.query.err ? String(req.query.err) : '',
    })
  );
});

router.post('/assets/recycle/:id/restore', gate('assets'), verifyCsrf, requirePerm('assets.recycle.manage'), (req, res) => {
  const r = svc.restoreAsset(req.ctx, Number(req.params.id), req.ip);
  if (!r.ok && r.code === 403) return ui.sendError(res, 403, r.msg, '/app/assets');
  return flash(res, r, '/app/assets/recycle');
});

router.get('/assets/:id/download', gate('assets'), requirePerm('assets.asset.download'), (req, res) => {
  const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : 0;
  const info = svc.downloadInfo(req.ctx, id);
  if (!info.ok) return ui.sendError(res, info.code, info.msg, '/app/assets');
  if (info.link) return res.redirect(302, info.url);
  if (info.mime) res.type(info.mime);
  return res.download(info.abs, info.name);
});

router.post('/assets/:id', gate('assets'), verifyCsrf, requirePerm('assets.asset.write'), (req, res) => {
  return fail(res, svc.updateAsset(req.ctx, Number(req.params.id), req.body || {}, req.ip));
});

router.post('/assets/:id/publish', gate('assets'), verifyCsrf, requirePerm('assets.asset.publish'), (req, res) => {
  return fail(res, svc.setAssetPublish(req.ctx, Number(req.params.id), req.body || {}, req.ip));
});

router.post('/assets/:id/delete', gate('assets'), verifyCsrf, requirePerm('assets.asset.delete'), (req, res) => {
  return fail(res, svc.deleteAsset(req.ctx, Number(req.params.id), req.ip));
});

router.post('/assets/:id/links', gate('assets'), verifyCsrf, requirePerm('assets.asset.write'), (req, res) => {
  return fail(res, svc.addAssetLink(req.ctx, Number(req.params.id), req.body || {}, req.ip));
});

router.post('/assets/:id/links/delete', gate('assets'), verifyCsrf, requirePerm('assets.asset.write'), (req, res) => {
  return fail(res, svc.removeAssetLink(req.ctx, Number(req.params.id), req.body || {}, req.ip));
});


router.get('/assets/export.csv', gate('assets'), requirePerm('assets.asset.read'), (req, res) => {
  const out = exporter.exportAssets(req.ctx);
  return exporter.sendCsv(res, out.filename, out.csv);
});

module.exports = router;
