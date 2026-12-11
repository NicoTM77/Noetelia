// Design prototype behaviour: hash router, panes, dialogs, theme preference, keyboard.
// Same-origin classic script, no inline code, no network. See ../README.md.
(function () {
  'use strict';

  var WIDE = window.matchMedia('(min-width: 64rem)');
  var ROUTES = ['library', 'article', 'editor', 'search', 'history', 'trash', 'settings', 'states'];
  var announcer = document.getElementById('announcer');
  var first = true;

  function announce(text) {
    announcer.textContent = '';
    window.setTimeout(function () {
      announcer.textContent = text;
    }, 50);
  }

  function toast(text) {
    var el = document.getElementById('toast');
    el.textContent = text;
    el.hidden = false;
    window.setTimeout(function () {
      el.hidden = true;
    }, 5000);
  }

  // ---------- Templates for panes (inline pane >= 64rem, dialog below) ----------
  document.querySelectorAll('[data-template]').forEach(function (host) {
    var tpl = document.getElementById(host.getAttribute('data-template'));
    host.appendChild(tpl.content.cloneNode(true));
  });

  // ---------- Router ----------
  function route() {
    var hash = window.location.hash;
    if (hash && hash.indexOf('#/') !== 0) {
      var target = document.getElementById(decodeURIComponent(hash.slice(1)));
      if (target) {
        target.scrollIntoView();
        target.setAttribute('tabindex', '-1');
        target.focus({ preventScroll: true });
      }
      return;
    }
    var parts = (hash.slice(2) || 'library').split('/');
    var name = ROUTES.indexOf(parts[0]) >= 0 ? parts[0] : 'library';
    document.querySelectorAll('.screen').forEach(function (s) {
      s.hidden = s.id !== 'screen-' + name;
    });
    document.getElementById('proto-note').hidden = false;
    var screen = document.getElementById('screen-' + name);
    document.title = screen.getAttribute('data-title') + ' – Noetelia (design prototype)';
    var section = { article: 'library', editor: 'library', history: 'library' }[name] || name;
    document.querySelectorAll('[data-nav]').forEach(function (a) {
      // Library stays the current area while reading, editing or reviewing its articles.
      if (a.getAttribute('data-nav') === section) {
        a.setAttribute('aria-current', section === name ? 'page' : 'true');
      } else {
        a.removeAttribute('aria-current');
      }
    });
    var banner = document.getElementById('conflict-banner');
    banner.hidden = !(name === 'editor' && parts[1] === 'conflict');
    if (!first) {
      var h1 = screen.querySelector('h1');
      h1.setAttribute('tabindex', '-1');
      h1.focus({ preventScroll: false });
      announce(screen.getAttribute('data-title'));
      if (screen.querySelector('[data-focus-target]')) screen.querySelector('[data-focus-target]').focus();
    }
    if (window.__focusSearch) {
      window.__focusSearch = false;
      document.getElementById('q-page').focus();
    }
    first = false;
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);
  route();

  // ---------- Dialogs ----------
  document.addEventListener('click', function (event) {
    var opener = event.target.closest('[data-open]');
    if (opener) {
      var dlg = document.getElementById(opener.getAttribute('data-open'));
      dlg.showModal();
      return;
    }
    var closer = event.target.closest('[data-close], [data-close-on-click]');
    if (closer) {
      var parent = closer.closest('dialog');
      if (parent) parent.close();
      return;
    }
    if (event.target.tagName === 'DIALOG' && event.target.getAttribute('role') !== 'alertdialog') {
      event.target.close();
    }
  });

  // Return focus to the opener is native for <dialog>.showModal(); nothing to do.

  // ---------- Panes ----------
  function setExpanded(btn, open, openLabel, closeLabel) {
    btn.setAttribute('aria-expanded', String(open));
    var label = btn.querySelector('span');
    if (label && openLabel) label.textContent = open ? closeLabel : openLabel;
  }

  document.querySelectorAll('[data-pane-toggle]').forEach(function (btn) {
    var which = btn.getAttribute('data-pane-toggle');
    btn.addEventListener('click', function () {
      if (which === 'left') {
        if (!WIDE.matches) return document.getElementById('dlg-browse').showModal();
        var layout = document.querySelector('.layout--panes');
        var open = layout.getAttribute('data-pane-left') !== 'open';
        layout.setAttribute('data-pane-left', open ? 'open' : 'closed');
        // The label names what the button does next.
        setExpanded(btn, open, 'Show folders and tags', 'Hide folders and tags');
      } else if (which === 'outline' || which === 'context') {
        if (!WIDE.matches) return document.getElementById('dlg-' + which).showModal();
        var rl = document.getElementById('reading-layout');
        var isOpen = rl.getAttribute('data-' + which) === 'open';
        rl.setAttribute('data-' + which, isOpen ? 'closed' : 'open');
        btn.setAttribute('aria-expanded', String(!isOpen));
        // Below 90rem the reading column keeps its measure: one side pane at a time.
        var other = which === 'outline' ? 'context' : 'outline';
        if (!isOpen && !window.matchMedia('(min-width: 90rem)').matches) {
          rl.setAttribute('data-' + other, 'closed');
          document.querySelector('[data-pane-toggle=' + other + ']').setAttribute('aria-expanded', 'false');
        }
      } else if (which === 'editor-outline') {
        var grid = document.getElementById('editor-grid');
        var gOpen = grid.getAttribute('data-outline') === 'open';
        grid.setAttribute('data-outline', gOpen ? 'closed' : 'open');
        btn.setAttribute('aria-expanded', String(!gOpen));
      }
    });
  });

  // ---------- Level of detail ----------
  document.querySelectorAll('[data-detail]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var mode = btn.getAttribute('data-detail');
      document.getElementById('reader').setAttribute('data-detail', mode);
      btn.parentElement.querySelectorAll('button').forEach(function (b) {
        b.setAttribute('aria-pressed', String(b === btn));
      });
      announce(mode === 'summary' ? 'Showing summaries' : 'Showing full detail');
    });
  });

  // ---------- Editor tabs (below 64rem) ----------
  var tabs = Array.prototype.slice.call(document.querySelectorAll('#editor-tabs [role=tab]'));
  function selectTab(tab, focus) {
    tabs.forEach(function (t) {
      var selected = t === tab;
      t.setAttribute('aria-selected', String(selected));
      t.tabIndex = selected ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')).hidden = !selected;
    });
    if (focus) tab.focus();
  }
  tabs.forEach(function (tab, i) {
    tab.addEventListener('click', function () {
      selectTab(tab, false);
    });
    tab.addEventListener('keydown', function (e) {
      var next = null;
      if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
      if (e.key === 'ArrowLeft') next = tabs[(i + tabs.length - 1) % tabs.length];
      if (e.key === 'Home') next = tabs[0];
      if (e.key === 'End') next = tabs[tabs.length - 1];
      if (next) {
        e.preventDefault();
        selectTab(next, true);
      }
    });
  });

  // ---------- Theme preference (README section 7) ----------
  var KEY = 'noetelia.theme';
  var memoryPref = 'system';
  var storageWorks = true;

  function readPref() {
    try {
      var v = window.localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' ? v : 'system';
    } catch (_e) {
      storageWorks = false;
      return memoryPref;
    }
  }

  function applyPref(pref) {
    if (pref === 'light' || pref === 'dark') document.documentElement.setAttribute('data-theme', pref);
    else document.documentElement.removeAttribute('data-theme');
    document.querySelectorAll('[data-theme-group] input[type=radio]').forEach(function (r) {
      r.checked = r.value === pref;
    });
  }

  function writePref(pref) {
    memoryPref = pref;
    try {
      if (pref === 'system') window.localStorage.removeItem(KEY);
      else window.localStorage.setItem(KEY, pref);
      storageWorks = true;
    } catch (_e) {
      storageWorks = false;
    }
    applyPref(pref);
    var status = document.getElementById('theme-status');
    var names = { system: 'System', light: 'Light', dark: 'Dark' };
    status.textContent = storageWorks
      ? names[pref] + ' selected. Saved on this device only.'
      : names[pref] + ' selected. Your browser blocks saving, so this applies until you close the tab.';
  }

  document.querySelectorAll('[data-theme-group] input[type=radio]').forEach(function (r) {
    r.addEventListener('change', function () {
      if (r.checked) writePref(r.value);
    });
  });
  window.addEventListener('storage', function (e) {
    if (e.key === KEY || e.key === null) applyPref(readPref());
  });
  applyPref(readPref());

  // ---------- Search ----------
  document.querySelectorAll('[data-search-form]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = form.querySelector('input[type=search]').value;
      document.getElementById('q-page').value = q || document.getElementById('q-page').value;
      window.location.hash = '#/search';
    });
  });
  var focusLink = document.querySelector('[data-focus-search]');
  focusLink.addEventListener('click', function () {
    window.__focusSearch = true;
  });

  // ---------- Keyboard ----------
  document.addEventListener('keydown', function (e) {
    var t = e.target;
    var typing = t.matches && t.matches('input, textarea, select, [contenteditable], [role=textbox]');
    var singleKey = document.getElementById('single-key').checked;
    if (!typing && singleKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === '/') {
        e.preventDefault();
        var visible = WIDE.matches || window.matchMedia('(min-width: 48rem)').matches;
        if (visible) document.getElementById('q-top').focus();
        else {
          window.__focusSearch = true;
          window.location.hash = '#/search';
        }
      } else if (e.key === '?') {
        e.preventDefault();
        document.getElementById('dlg-shortcuts').showModal();
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && window.location.hash.indexOf('#/editor') === 0) {
      e.preventDefault();
      document.getElementById('dlg-save').showModal();
    }
  });

  // ---------- Purge confirmation ----------
  var confirmInput = document.getElementById('purge-confirm');
  var purgeGo = document.getElementById('purge-go');
  var expected = 'Interleaving and discrimination learning';
  confirmInput.addEventListener('input', function () {
    purgeGo.setAttribute('aria-disabled', String(confirmInput.value.trim() !== expected));
  });
  purgeGo.addEventListener('click', function (e) {
    if (purgeGo.getAttribute('aria-disabled') === 'true') {
      e.preventDefault();
      confirmInput.focus();
      announce('Type the title exactly to enable permanent deletion.');
    }
  });

  // ---------- Trash restore ----------
  document.querySelectorAll('[data-restore]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var row = btn.closest('li');
      var title = row.querySelector('h2').textContent;
      var list = row.parentElement;
      var next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      var left = list.children.length;
      toast('Restored “' + title + '”.');
      announce('Restored ' + title + '. ' + left + (left === 1 ? ' item' : ' items') + ' left in Trash.');
      if (next) next.querySelector('button').focus();
      else document.getElementById('h-trash').focus();
    });
  });

  // ---------- Upload retry ----------
  var retry = document.getElementById('up-retry');
  retry.addEventListener('click', function () {
    var msg = document.getElementById('up-fail-msg');
    msg.className = 'meta';
    msg.setAttribute('role', 'status');
    msg.textContent = 'Retrying upload…';
    window.setTimeout(function () {
      msg.textContent = 'Uploaded.';
    }, 700);
  });
})();
