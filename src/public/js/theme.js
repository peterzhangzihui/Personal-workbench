(function () {
  var KEY = 'wb-ui-theme';
  var root = document.documentElement;
  var def = root.getAttribute('data-default') || 'light';
  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) { saved = null; }
  var theme = (saved === 'dark' || saved === 'light') ? saved : def;
  root.setAttribute('data-theme', theme);

  function sync() {
    var b = document.getElementById('theme-fab');
    if (!b) return;
    var dark = root.getAttribute('data-theme') === 'dark';
    var label = dark ? '切换浅色' : '切换深色';
    b.setAttribute('aria-label', label);
    b.setAttribute('title', label);
    b.setAttribute('aria-pressed', dark ? 'true' : 'false');
  }

  function toggle() {
    var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem(KEY, next); } catch (e) { /* ignore */ }
    sync();
  }

  document.addEventListener('DOMContentLoaded', function () {
    sync();
    var b = document.getElementById('theme-fab');
    if (b) b.addEventListener('click', toggle);
  });
})();
