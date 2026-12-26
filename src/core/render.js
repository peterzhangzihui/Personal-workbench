'use strict';
const { ICONS } = require('./icons');

/** 先渲染页面片段，再套 layout.ejs 外壳 */
function renderWithLayout(res, view, data) {
  const payload = Object.assign({}, res.locals, data || {}, { icons: ICONS });
  res.render(view, payload, (err, html) => {
    if (err) {
      console.error('[render] view failed:', view, err);
      return res.status(500).render('errors/500', {
        title: '页面渲染失败',
        message: '页面渲染出错，请稍后重试。',
        backHref: '/app',
      });
    }
    res.render('layout', Object.assign({}, payload, { body: html }), (err2, full) => {
      if (err2) {
        console.error('[render] layout failed:', err2);
        return res.status(500).send('页面渲染失败');
      }
      res.send(full);
    });
  });
}

module.exports = { renderWithLayout };
