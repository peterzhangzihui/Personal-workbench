'use strict';
const express = require('express');
const csrf = require('./csrf');
const users = require('../modules/system/users-service');

const router = express.Router();

function renderPage(res, status, data) {
  return res.status(status).render('activate', Object.assign({ title: '激活账号 · 个人工作台', csrf: res.locals.csrf }, data));
}

router.get('/activate/:token', (req, res) => {
  const chk = users.findActivateInvite(req.params.token);
  if (!chk.ok) return renderPage(res, 400, { ok: false, msg: chk.msg });
  return renderPage(res, 200, {
    ok: true,
    msg: '',
    token: req.params.token,
    name: chk.user.name,
    email: chk.user.email,
    expiresText: chk.invite.expires_at,
  });
});

router.post('/activate/:token', csrf.verifyCsrf, (req, res) => {
  const chk = users.findActivateInvite(req.params.token);
  if (!chk.ok) return renderPage(res, 400, { ok: false, msg: chk.msg });
  const r = users.activateAccount(req.params.token, req.body || {}, req.ip);
  if (!r.ok) {
    return renderPage(res, 400, {
      ok: true,
      msg: r.msg,
      token: req.params.token,
      name: chk.user.name,
      email: chk.user.email,
      expiresText: chk.invite.expires_at,
    });
  }
  return res.render('activate', {
    title: '账号已激活 · 个人工作台',
    csrf: res.locals.csrf,
    ok: false,
    done: true,
    msg: r.msg,
  });
});

module.exports = router;
