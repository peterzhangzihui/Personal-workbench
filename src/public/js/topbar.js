(function () {
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  /* ---------- 通知 / 头像下拉菜单 ---------- */
  function closeAllMenus(except) {
    document.querySelectorAll('.tb-menu').forEach(function (m) {
      if (m !== except) m.hidden = true;
    });
    document.querySelectorAll('[data-pop-toggle]').forEach(function (b) {
      var target = document.getElementById(b.getAttribute('data-pop-toggle'));
      if (b.getAttribute('data-pop-toggle') !== (except && except.id)) b.setAttribute('aria-expanded', 'false');
    });
  }

  document.addEventListener('click', function (e) {
    var toggle = e.target.closest ? e.target.closest('[data-pop-toggle]') : null;
    if (toggle) {
      var menu = document.getElementById(toggle.getAttribute('data-pop-toggle'));
      if (menu) {
        var willOpen = menu.hidden;
        closeAllMenus(menu);
        menu.hidden = !willOpen;
        toggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      }
      return;
    }
    if (!e.target.closest || !e.target.closest('.tb-menu')) closeAllMenus(null);
  });

  /* ---------- 全局搜索（Ctrl+K） ---------- */
  var cmdk = document.getElementById('cmdk');
  var input = document.getElementById('cmdk-input');
  var results = document.getElementById('cmdk-results');
  var allLink = document.getElementById('cmdk-all');
  var items = [];
  var activeIdx = -1;
  var timer = null;
  var seq = 0;

  function hint(text) {
    results.textContent = '';
    results.appendChild(el('div', 'cmdk-empty', text));
    items = [];
    activeIdx = -1;
    if (allLink) allLink.hidden = true;
  }

  function openCmdk() {
    if (!cmdk || !input) return;
    cmdk.hidden = false;
    closeAllMenus(null);
    input.value = '';
    hint('输入关键词搜索客户、联系人、线索、课程、场次、资产、笔记。');
    setTimeout(function () {
      input.focus();
    }, 0);
  }

  function closeCmdk() {
    if (!cmdk) return;
    cmdk.hidden = true;
  }

  function setActive(i) {
    if (!items.length) return;
    activeIdx = (i + items.length) % items.length;
    items.forEach(function (a, idx) {
      a.classList.toggle('active', idx === activeIdx);
    });
    var cur = items[activeIdx];
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  }

  function render(groups) {
    results.textContent = '';
    items = [];
    activeIdx = -1;
    if (!groups.length) {
      hint('没有匹配结果，换个关键词试试。');
      return;
    }
    groups.forEach(function (g) {
      var sec = el('div', 'cmdk-group');
      sec.appendChild(el('div', 'cmdk-group-title', g.type));
      g.items.forEach(function (it) {
        var a = el('a', 'cmdk-item');
        a.href = it.href;
        a.appendChild(el('span', 'cmdk-item-title', it.title));
        if (it.sub) a.appendChild(el('span', 'cmdk-item-sub', it.sub));
        a.addEventListener('mouseenter', function () {
          setActive(items.indexOf(a));
        });
        sec.appendChild(a);
        items.push(a);
      });
      results.appendChild(sec);
    });
    if (allLink) {
      allLink.href = groups[0].viewAll || '/app';
      allLink.hidden = false;
    }
    if (items.length) setActive(0);
  }

  if (cmdk && input && results) {
    input.addEventListener('input', function () {
      clearTimeout(timer);
      var kw = input.value.trim();
      if (!kw) {
        hint('输入关键词搜索客户、联系人、线索、课程、场次、资产、笔记。');
        return;
      }
      timer = setTimeout(function () {
        var my = ++seq;
        fetch('/app/search?q=' + encodeURIComponent(kw), { headers: { accept: 'application/json' }, credentials: 'same-origin' })
          .then(function (r) {
            return r.json();
          })
          .then(function (data) {
            if (my !== seq) return;
            render((data && data.groups) || []);
          })
          .catch(function () {
            if (my !== seq) return;
            hint('搜索失败，请稍后再试。');
          });
      }, 200);
    });

    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive(activeIdx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive(activeIdx - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (items[activeIdx]) window.location.href = items[activeIdx].href;
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeCmdk();
      }
    });
  }

  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
      e.preventDefault();
      if (cmdk && cmdk.hidden) openCmdk();
      else closeCmdk();
      return;
    }
    if (e.key === 'Escape') {
      closeAllMenus(null);
      if (cmdk && !cmdk.hidden) closeCmdk();
    }
  });

  document.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('[data-cmdk-open]')) {
      e.preventDefault();
      openCmdk();
    }
    if (e.target.closest && e.target.closest('[data-cmdk-close]')) closeCmdk();
  });
})();
