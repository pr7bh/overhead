// Runs before first paint so the page does not flash the wrong theme.
(() => {
  // The public site uses fewer data sources than a copy running on your own computer.
  if (!['127.0.0.1', 'localhost'].includes(location.hostname)) document.documentElement.dataset.hosted = '';
  let theme = 'system';
  try { theme = JSON.parse(localStorage.getItem('overhead.settings.v1')).theme; } catch { /* first run */ }
  const dark = theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
