(function () {
  function ready(fn) {
    if (document.readyState !== 'loading') fn();
    else document.addEventListener('DOMContentLoaded', fn);
  }
  ready(function () {
    var items = document.querySelectorAll('.demo-item[data-demo-email]');
    if (!items.length) return;
    var email = document.getElementById('email');
    var password = document.getElementById('password');
    var filled = document.getElementById('demo-filled');

    items.forEach(function (btn) {
      btn.addEventListener('click', function () {
        items.forEach(function (b) {
          b.classList.remove('selected');
          var fill = b.querySelector('.demo-fill');
          if (fill) fill.textContent = '点击填入';
        });
        btn.classList.add('selected');
        var label = btn.querySelector('.demo-fill');
        if (label) label.textContent = '已填入';
        var mail = btn.getAttribute('data-demo-email') || '';
        var pwd = btn.getAttribute('data-demo-password') || '';
        if (email) email.value = mail;
        if (password) password.value = pwd;
        if (filled) {
          filled.hidden = false;
          filled.textContent = '已填入 ' + mail + '，点上方「登录」即可进入。';
        }
        var submit = document.querySelector('.auth-btn');
        if (submit) submit.focus();
      });
    });
  });
})();
