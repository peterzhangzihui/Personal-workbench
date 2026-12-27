'use strict';
const express = require('express');
const db = require('../db/connection');
const { verifyCsrf } = require('./csrf');
const { renderWithLayout } = require('./render');
const { audit } = require('./audit');
const { hashPassword, verifyPassword } = require('./auth');
const accounts = require('./accounts');
const { search } = require('./search');
const events = require('./events');

const router = express.Router();

function safeBack(v, fallback) {
  const s = String(v || '');
  return /^\/app(\/|$)/.test(s) ? s : fallback || '/app';
}

router.get('/search', (req, res) => {
  const kw = String((req.query && req.query.q) || '').trim();
  try {
    const groups = kw ? search(req.ctx, kw) : [];
    if (kw) {
      const resultCount = groups.reduce((n, g) => n + (g && Array.isArray(g.items) ? g.items.length : 0), 0);
      events.track({
        name: 'search',
        path: '/app/search',
        userId: req.ctx.user.id,
        ip: req.ip,
        meta: { keyword_len: kw.length, result_count: resultCount },
      });
    }
    res.json({ ok: true, q: kw, groups });
  } catch (err) {
    console.error('[search] failed:', err && err.message);
    res.status(500).json({ ok: false, error: '搜索失败，请稍后再试' });
  }
});

router.post('/notifications/:id/open', verifyCsrf, (req, res) => {
  const id = Number(req.params.id);
  const back = safeBack(req.body && req.body._back);
  const n = db.get('SELECT * FROM notifications WHERE id = ? AND user_id = ?', id, req.ctx.user.id);
  if (!n) return res.redirect(303, back);
  if (!n.read_at) db.run('UPDATE notifications SET read_at = ? WHERE id = ?', new Date().toISOString(), id);
  const link = n.link && /^\/app(\/|$)/.test(String(n.link)) ? String(n.link) : back;
  return res.redirect(303, link);
});

router.post('/notifications/read-all', verifyCsrf, (req, res) => {
  db.run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', new Date().toISOString(), req.ctx.user.id);
  const back = safeBack(req.body && req.body._back);
  return res.redirect(303, back + (back.includes('?') ? '&' : '?') + 'toast=' + encodeURIComponent('通知已全部标为已读'));
});

function meView(req, extra) {
  return Object.assign(
    {
      title: '个人设置',
      breadcrumb: [{ label: '个人设置' }],
      toast: '',
      err: '',
      pwError: '',
      mustChange: !!(req.ctx && accounts.mustChange(req.ctx.user.id)),
    },
    extra || {}
  );
}

router.get('/me', (req, res) => {
  renderWithLayout(
    res,
    'me',
    meView(req, {
      toast: req.query && req.query.toast ? String(req.query.toast) : '',
      err: req.query && req.query.err ? String(req.query.err) : '',
    })
  );
});

router.post('/me/password', verifyCsrf, (req, res) => {
  const body = req.body || {};
  const current = String(body.current_password || '');
  const next = String(body.new_password || '');
  const confirm = String(body.confirm_password || '');
  const row = db.get('SELECT * FROM users WHERE id = ?', req.ctx.user.id);
  let msg = '';
  if (!current || !next || !confirm) msg = '请完整填写当前密码、新密码与确认密码';
  else if (!row || !verifyPassword(current, row.password_hash)) msg = '当前密码不正确';
  else if (next.length < 8) msg = '新密码至少 8 位';
  else if (!/[A-Za-z]/.test(next) || !/\d/.test(next)) msg = '新密码需同时包含字母和数字';
  else if (next !== confirm) msg = '两次输入的新密码不一致';
  else if (next === current) msg = '新密码不能与当前密码相同';

  if (msg) {
    res.status(400);
    return renderWithLayout(res, 'me', meView(req, { pwError: msg }));
  }

  const now = new Date().toISOString();
  db.tx(() => {
    db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashPassword(next), now, row.id);
    db.run('DELETE FROM sessions WHERE user_id = ? AND sid != ?', row.id, req.sessionId);
    accounts.clearMustChange(row.id);
    audit(req.ctx, 'user.password.change', 'user', row.id, null, { changed_at: now }, req.ip);
  });
  return res.redirect(303, '/app/me?toast=' + encodeURIComponent('密码已修改，其他设备上的登录已失效'));
});

module.exports = router;
