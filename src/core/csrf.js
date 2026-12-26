'use strict';
const crypto = require('node:crypto');

const COOKIE = 'csrf';

function ensureCsrf(req, res, next) {
  let token = req.cookies && req.cookies[COOKIE];
  if (!token || !/^[a-f0-9]{32,64}$/.test(token)) {
    token = crypto.randomBytes(24).toString('hex');
    res.cookie(COOKIE, token, { httpOnly: false, sameSite: 'lax', path: '/' });
  }
  req.csrfToken = token;
  res.locals.csrf = token;
  next();
}

function verifyCsrf(req, res, next) {
  const a = (req.cookies && req.cookies[COOKIE]) || '';
  const b = (req.body && req.body._csrf) || '';
  const ok =
    a.length >= 32 &&
    a.length === b.length &&
    crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  if (!ok) {
    return res.status(403).render('errors/403', {
      title: '请求校验失败',
      message: '表单校验已失效，请返回上一页刷新后重试。',
      backHref: '/app',
    });
  }
  next();
}

module.exports = { ensureCsrf, verifyCsrf, COOKIE };
