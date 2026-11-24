// Runs before first paint so the page does not flash the wrong theme.
(() => {
  let theme = 'system';
  try { theme = JSON.parse(localStorage.getItem('overhead.settings.v1')).theme; } catch { /* first run */ }
  const dark = theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
