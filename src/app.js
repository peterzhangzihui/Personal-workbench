'use strict';
const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { ROOT, loadEnv } = require('./core/env');

loadEnv();

const db = require('./db/connection');
const auth = require('./core/auth');
const rbac = require('./core/rbac');
const csrf = require('./core/csrf');
const modules = require('./core/modules');
const notify = require('./core/notify');
const accounts = require('./core/accounts');
const { ICONS } = require('./core/icons');
const pkg = require('../package.json');

const WORKBENCH_MODULES = [
  'dashboard',
  'crm',
  'courses',
  'assets',
  'delivery',
  'feedback',
  'marketing',
  'finance',
  'knowledge',
  'portal',
];

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('views', path.join(ROOT, 'src', 'views'));
  app.set('view engine', 'ejs');

  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(
    '/static',
    express.static(path.join(ROOT, 'src', 'public'), {
      maxAge: process.env.NODE_ENV === 'production' ? '7d' : 0,
    })
  );

  app.use(auth.attachUser);
  app.use(rbac.loadCtx);
  app.use(csrf.ensureCsrf);
  app.use((req, res, next) => {
    res.locals.ctx = req.ctx;
    res.locals.user = req.user || null;
    res.locals.nav = modules.getNav(req.ctx, req.path);
    res.locals.kicker = modules.activeModule(req.ctx, req.path);
    res.locals.roleText = rbac.roleBadge(req.ctx);
    res.locals.csrf = req.csrfToken;
    res.locals.currentPath = req.path;
    res.locals.icons = ICONS;
    res.locals.unread = req.user ? notify.unreadCount(req.user.id) : 0;
    res.locals.topNotifications = req.user
      ? db.all('SELECT id, type, title, body, link, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 10', req.user.id)
      : [];
    res.locals.can = (code) => !!(req.ctx && req.ctx.perms.has(code));
    next();
  });

  app.get('/health', (req, res) => {
    try {
      db.get('SELECT 1 AS ok');
      res.json({ ok: true, db: 'ok', version: pkg.version, env: process.env.NODE_ENV || 'development' });
    } catch (err) {
      res.status(503).json({ ok: false, db: 'error', error: err.message });
    }
  });

  app.use(auth.authRouter);
  app.use(require('./core/activate-routes'));
  app.use(require('./modules/portal/share-public'));
  app.use(require('./modules/portal/public'));

  const appRouter = express.Router();
  appRouter.use(auth.requireLogin);
  appRouter.use((req, res, next) => {
    if (req.user && accounts.mustChange(req.user.id) && req.path !== '/me' && req.path !== '/me/password') {
      return res.redirect('/app/me?must_change=1');
    }
    next();
  });
  appRouter.use(require('./core/self-routes'));
  for (const name of WORKBENCH_MODULES) {
    appRouter.use(require('./modules/' + name + '/routes'));
  }
  app.use('/app', appRouter);

  const adminRouter = express.Router();
  adminRouter.use(auth.requireLogin);
  adminRouter.use(require('./modules/system/routes'));
  app.use('/admin', adminRouter);

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ ok: false, error: '接口不存在' });
    }
    res.status(404).render('errors/404', {
      title: '页面不存在',
      message: '你访问的页面不存在，或所属模块已下线。',
      backHref: req.user ? '/app' : '/',
    });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error('[error]', req.method, req.originalUrl, err && err.stack ? err.stack : err);
    if (res.headersSent) return next(err);
    if (req.path.startsWith('/api/')) {
      return res.status(500).json({ ok: false, error: '服务出错' });
    }
    return res.status(500).render('errors/500', {
      title: '服务出错',
      message: '服务器处理请求时出错，请稍后再试。',
      backHref: req.user ? '/app' : '/',
    });
  });

  return app;
}

module.exports = { createApp };
