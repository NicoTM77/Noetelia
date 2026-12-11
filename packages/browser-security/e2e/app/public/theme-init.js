// Theme bootstrap (docs/SECURITY.md §4.3): a classic, blocking, same-origin script in <head>
// that runs before the first paint. It only reads the stored preference and sets one attribute
// through the DOM; no inline code, so no nonce or hash is needed in script-src.
(function () {
  var preference = 'system';
  try {
    var stored = window.localStorage.getItem('noetelia.theme');
    if (stored === 'light' || stored === 'dark') preference = stored;
  } catch {
    // storage unavailable (blocked, private mode, quota): follow the operating system
  }
  if (preference !== 'system') document.documentElement.setAttribute('data-theme', preference);
})();
