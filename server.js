'use strict';
require('./src/core/env').loadEnv();
const { createApp } = require('./src/app');
const db = require('./src/db/connection');

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const app = createApp();

const server = app.listen(port, host, () => {
  console.log('个人工作台已启动：http://localhost:' + port);
  console.log('  - 对外门户  http://localhost:' + port + '/');
  console.log('  - 工作台    http://localhost:' + port + '/login');
});

function shutdown(signal) {
  console.log('收到 ' + signal + '，正在关闭服务…');
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 3000).unref();
}

['SIGINT', 'SIGTERM'].forEach((sig) => process.on(sig, () => shutdown(sig)));
