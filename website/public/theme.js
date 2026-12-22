'use strict';
// Loaded in <head>, before paint, so the chosen theme never flashes.
(() => {
  let theme;
  try {
    theme = localStorage.getItem('ridex.theme');
  } catch {
    theme = null; // storage blocked: follow the system
  }
  if (theme !== 'light' && theme !== 'dark') theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
})();
