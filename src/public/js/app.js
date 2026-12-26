(function () {
  var root = document.getElementById('drawer-root');
  if (!root) return;
  var lastFocus = null;
  var drawerDirty = false;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function csrfToken() {
    var m = document.querySelector('meta[name="csrf-token"]');
    return m ? m.getAttribute('content') || '' : '';
  }

  function addHidden(form, name, value) {
    var i = document.createElement('input');
    i.type = 'hidden';
    i.name = name;
    i.value = value === undefined || value === null ? '' : String(value);
    form.appendChild(i);
  }

  function buildField(f) {
    var wrap = el('div', 'df-field');
    if (f.type === 'checkbox' && f.single) {
      var lab = el('label', 'df-check');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.name = f.name;
      cb.value = '1';
      if (f.value) cb.checked = true;
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(' ' + (f.label || f.name)));
      wrap.appendChild(lab);
      if (f.hint) wrap.appendChild(el('div', 'df-hint', f.hint));
      return wrap;
    }
    var id = 'df-' + String(f.name || 'f').replace(/[^a-zA-Z0-9_]/g, '') + '-' + Math.random().toString(36).slice(2, 7);
    var label = el('label', 'df-label', f.label || f.name);
    label.setAttribute('for', id);
    wrap.appendChild(label);

    if (f.type === 'checks') {
      var group = el('div', 'df-checks');
      (f.options || []).forEach(function (o) {
        var l = el('label', 'df-check');
        var box = document.createElement('input');
        box.type = 'checkbox';
        box.name = f.name;
        box.value = o.value;
        if (o.checked) box.checked = true;
        l.appendChild(box);
        l.appendChild(document.createTextNode(' ' + o.label));
        group.appendChild(l);
      });
      wrap.appendChild(group);
    } else if (f.type === 'select') {
      var sel = document.createElement('select');
      sel.id = id;
      sel.name = f.name;
      sel.className = 'df-input';
      if (f.required) sel.required = true;
      (f.options || []).forEach(function (o) {
        var op = document.createElement('option');
        op.value = o.value;
        op.textContent = o.label;
        if (String(o.value) === String(f.value === undefined || f.value === null ? '' : f.value)) op.selected = true;
        sel.appendChild(op);
      });
      wrap.appendChild(sel);
    } else if (f.type === 'textarea') {
      var ta = document.createElement('textarea');
      ta.id = id;
      ta.name = f.name;
      ta.className = 'df-input';
      ta.rows = f.rows || 3;
      ta.value = f.value || '';
      if (f.required) ta.required = true;
      if (f.placeholder) ta.placeholder = f.placeholder;
      wrap.appendChild(ta);
    } else {
      var inp = document.createElement('input');
      inp.id = id;
      inp.type = f.type || 'text';
      inp.name = f.name;
      inp.className = 'df-input';
      if (f.value !== undefined && f.value !== null) inp.value = String(f.value);
      if (f.required) inp.required = true;
      if (f.placeholder) inp.placeholder = f.placeholder;
      if (f.min !== undefined) inp.min = String(f.min);
      if (f.step) inp.step = f.step;
      wrap.appendChild(inp);
    }
    if (f.hint) wrap.appendChild(el('div', 'df-hint', f.hint));
    return wrap;
  }

  function buildForm(f, openDefault) {
    var details = el('details', 'dform');
    if (openDefault) details.open = true;
    details.appendChild(el('summary', 'dform-title', f.title || f.submit || '编辑'));

    var form = el('form', 'dform-body');
    form.method = 'post';
    form.action = f.action || '';
    addHidden(form, '_csrf', csrfToken());
    Object.keys(f.hidden || {}).forEach(function (k) {
      addHidden(form, k, f.hidden[k]);
    });
    (f.fields || []).forEach(function (fd) {
      form.appendChild(buildField(fd));
    });
    var btn = el('button', 'btn btn-primary btn-sm dform-submit', f.submit || '保存');
    btn.type = 'submit';
    form.appendChild(btn);

    form.addEventListener('input', function () {
      drawerDirty = true;
    });
    form.addEventListener('change', function () {
      drawerDirty = true;
    });
    form.addEventListener('submit', function (e) {
      if (f.confirm && !window.confirm(f.confirm)) {
        e.preventDefault();
        return;
      }
      drawerDirty = false;
      btn.disabled = true;
      btn.textContent = '保存中…';
    });
    details.appendChild(form);
    return details;
  }

  function buildActions(actions) {
    var wrap = el('div', 'drawer-actions');
    actions.forEach(function (a) {
      var form = el('form', 'df-action');
      form.method = 'post';
      form.action = a.action;
      addHidden(form, '_csrf', csrfToken());
      Object.keys(a.hidden || {}).forEach(function (k) {
        addHidden(form, k, a.hidden[k]);
      });
      var btn = el('button', 'btn btn-sm ' + (a.cls || 'btn-ghost'), a.label);
      btn.type = 'submit';
      form.appendChild(btn);
      if (a.confirm) {
        form.addEventListener('submit', function (e) {
          if (!window.confirm(a.confirm)) e.preventDefault();
        });
      }
      form.addEventListener('submit', function () {
        drawerDirty = false;
        btn.disabled = true;
        btn.textContent = '处理中…';
      });
      wrap.appendChild(form);
    });
    return wrap;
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

    if (d.actions && d.actions.length) {
      body.appendChild(buildActions(d.actions));
    }

    (d.forms || []).forEach(function (f) {
      body.appendChild(buildForm(f, !!f.open));
    });

    body.scrollTop = 0;
  }

  function openDrawer(detail) {
    lastFocus = document.activeElement;
    drawerDirty = false;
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
    drawerDirty = false;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function requestClose() {
    if (drawerDirty && root.querySelector('.drawer-body form')) {
      if (!window.confirm('有未保存的修改，确定关闭？')) return;
    }
    closeDrawer();
  }

  document.addEventListener('click', function (e) {
    var trigger = e.target.closest ? e.target.closest('[data-detail]') : null;
    if (trigger && !root.contains(trigger)) {
      var inner = e.target.closest ? e.target.closest('a[href], button, input, select, textarea, label') : null;
      if (inner && inner !== trigger && !inner.hasAttribute('data-detail')) return;
      var raw = trigger.getAttribute('data-detail');
      if (raw) {
        try {
          openDrawer(JSON.parse(raw));
        } catch (err) {
          /* ignore broken json */
        }
      }
      return;
    }
    if (root && root.classList.contains('open')) {
      if (e.target === root || e.target.classList.contains('drawer-backdrop') || e.target.closest('.drawer-close')) {
        requestClose();
      }
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && root.classList.contains('open')) {
      requestClose();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 's' && root.classList.contains('open')) {
      var form = root.querySelector('.drawer-body details[open] form') || root.querySelector('.drawer-body form');
      if (form) {
        e.preventDefault();
        if (form.requestSubmit) form.requestSubmit();
        else form.submit();
      }
      return;
    }
    var trigger = e.target.closest ? e.target.closest('tr[data-detail]') : null;
    if (trigger && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      trigger.click();
    }
  });

  function markRows() {
    document.querySelectorAll('tr[data-detail]').forEach(function (tr) {
      tr.setAttribute('tabindex', '0');
      tr.setAttribute('role', 'button');
    });
  }
  markRows();

  window.addEventListener('DOMContentLoaded', function () {
    markRows();
    var toast = document.getElementById('toast');
    if (toast) {
      setTimeout(function () {
        toast.style.transition = 'opacity .4s ease';
        toast.style.opacity = '0';
        setTimeout(function () {
          toast.remove();
        }, 420);
      }, 3200);
    }
  });

  if (window.__openDetail) {
    try {
      openDrawer(window.__openDetail);
    } catch (err) {
      /* ignore */
    }
  }
})();
