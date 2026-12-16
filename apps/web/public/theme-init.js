// Blocking theme bootstrap (docs/design/knowledge-ui/README.md §7.3, docs/SECURITY.md §4.3.5).
// Loaded from <head> as a same-origin classic script, so a strict CSP without inline code still
// applies the explicit choice before first paint. "system" (default), missing, invalid or
// unreadable storage set nothing: the stylesheet then follows the OS through
// prefers-color-scheme, live, without any script.
(function () {
  try {
    var stored = window.localStorage.getItem('noetelia.theme');
    if (stored === 'light' || stored === 'dark') {
      document.documentElement.setAttribute('data-theme', stored);
    }
  } catch {
    // Storage blocked (privacy mode, policy, quota): stay on System.
  }
})();
