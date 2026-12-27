/* 匿名埋点：把 window.__WB_TRACK 里的事件用 navigator.sendBeacon 静默上报到 POST /api/public/event
   采集失败不影响页面；匿名 id 存 localStorage（仅随机串，不含个人信息）；ref 取自地址栏 ?ref= */
(function () {
  var list = Array.isArray(window.__WB_TRACK) ? window.__WB_TRACK : [];
  if (!list.length) return;
  if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return;
  var aid = '';
  try {
    aid = localStorage.getItem('wb-aid') || '';
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(aid)) {
      aid = 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      localStorage.setItem('wb-aid', aid);
    }
  } catch (_e) {
    aid = '';
  }
  var pageRef = '';
  try {
    pageRef = new URLSearchParams(location.search).get('ref') || '';
  } catch (_e) {
    pageRef = '';
  }
  for (var i = 0; i < list.length; i++) {
    var e = list[i] || {};
    if (!e.name) continue;
    var payload = {
      name: e.name,
      path: e.path || location.pathname,
      ref: pageRef || e.ref || '',
      anon_id: aid,
      meta: e.meta || {},
    };
    try {
      var blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      navigator.sendBeacon('/api/public/event', blob);
    } catch (_e2) {
      /* 静默 */
    }
  }
})();
