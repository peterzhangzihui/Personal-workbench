'use strict';
require('./src/core/env').loadEnv();
const { createApp } = require('./src/app');
const db = require('./src/db/connection');
const { scanDueNotifications } = require('./src/core/notify');

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const app = createApp();

const server = app.listen(port, host, () => {
  console.log('个人工作台已启动：http://localhost:' + port);
  console.log('  - 对外门户  http://localhost:' + port + '/');
  console.log('  - 工作台    http://localhost:' + port + '/login');
});

function runNotifyScan(label) {
  try {
    const r = scanDueNotifications();
    if (r.created) {
      console.log('[' + label + '] 通知扫描：新增 ' + r.created + ' 条（清单 3 天内 ' + r.taskDue + ' · 清单当天 ' + r.taskToday + ' · 明日开课 ' + r.deliverySoon + '）');
    }
  } catch (err) {
    console.error('[scan] failed:', err && err.message);
  }
}

runNotifyScan('启动');
const notifyTimer = setInterval(() => runNotifyScan('定时'), 10 * 60 * 1000);
notifyTimer.unref();

function shutdown(signal) {
  console.log('收到 ' + signal + '，正在关闭服务…');
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 3000).unref();
}

['SIGINT', 'SIGTERM'].forEach((sig) => process.on(sig, () => shutdown(sig)));
