(function () {
  var root = document.getElementById('drawer-root');
  var lastFocus = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function renderDetail(d) {
    var body = root.querySelector('.drawer-body');
    body.textContent = '';
    root.querySelector('.drawer-title').textContent = d.title || '详情';
    root.querySelector('.drawer-sub').textContent = d.subtitle || '';

    if (d.fields && d.fields.length) {
      var dl = el('dl', 'kv');
      d.fields.forEach(function (pair) {
        dl.appendChild(el('dt', null, pair[0]));
        dl.appendChild(el('dd', null, pair[1] === '' || pair[1] === undefined || pair[1] === null ? '—' : pair[1]));
      });
      body.appendChild(dl);
    }

    (d.sections || []).forEach(function (sec) {
      var wrap = el('div', 'sec');
      wrap.appendChild(el('h4', null, sec.title || ''));
      var lines = el('div', 'sec-lines');
      var list = sec.lines && sec.lines.length ? sec.lines : ['（暂无内容）'];
      list.forEach(function (line) {
        lines.appendChild(el('div', null, line === '' ? ' ' : line));
      });
      wrap.appendChild(lines);
      body.appendChild(wrap);
    });

    body.scrollTop = 0;
  }

  function openDrawer(detail) {
    lastFocus = document.activeElement;
    renderDetail(detail);
    root.classList.add('open');
    root.setAttribute('aria-hidden', 'false');
    var closeBtn = root.querySelector('.drawer-close');
    if (closeBtn) closeBtn.focus();
    document.body.style.overflow = 'hidden';
  }

  function closeDrawer() {
    if (!root.classList.contains('open')) return;
    root.classList.remove('open');
    root.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  document.addEventListener('click', function (e) {
    var trigger = e.target.closest ? e.target.closest('[data-detail]') : null;
    if (trigger) {
      var raw = trigger.getAttribute('data-detail');
      if (raw) {
        try { openDrawer(JSON.parse(raw)); } catch (err) { /* ignore broken json */ }
      }
      return;
    }
    if (root && root.classList.contains('open')) {
      if (e.target === root || e.target.classList.contains('drawer-backdrop') || e.target.closest('.drawer-close')) {
        closeDrawer();
      }
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeDrawer();
    var trigger = e.target.closest ? e.target.closest('tr[data-detail]') : null;
    if (trigger && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      trigger.click();
    }
  });

  document.querySelectorAll('tr[data-detail]').forEach(function (tr) {
    tr.setAttribute('tabindex', '0');
    tr.setAttribute('role', 'button');
  });

  window.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('tr[data-detail]').forEach(function (tr) {
      tr.setAttribute('tabindex', '0');
      tr.setAttribute('role', 'button');
    });
    var toast = document.getElementById('toast');
    if (toast) {
      setTimeout(function () {
        toast.style.transition = 'opacity .4s ease';
        toast.style.opacity = '0';
        setTimeout(function () { toast.remove(); }, 420);
      }, 3200);
    }
  });
})();
