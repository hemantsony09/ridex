'use strict';

const root = document.documentElement;
const calm = matchMedia('(prefers-reduced-motion: reduce)');

// Mobile menu: locks scroll, closes on Escape or when a link is followed.
const toggle = document.querySelector('.menu-toggle');
const menu = document.getElementById('menu');
const behind = document.querySelectorAll('main, .site-footer');
function setMenu(open) {
  toggle.setAttribute('aria-expanded', String(open));
  menu.classList.toggle('open', open);
  root.classList.toggle('menu-open', open);
  behind.forEach((n) => { n.inert = open; });
}
toggle.addEventListener('click', () => setMenu(toggle.getAttribute('aria-expanded') !== 'true'));
menu.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
matchMedia('(min-width: 62rem)').addEventListener('change', () => setMenu(false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && menu.classList.contains('open')) {
    setMenu(false);
    toggle.focus();
  }
});

// Light / dark. One dissolves into the other; with reduced motion it simply changes.
const themeButton = document.querySelector('.theme-toggle');
const themeColor = document.querySelector('meta[name="theme-color"]');
const showTheme = () => {
  const dark = root.dataset.theme === 'dark';
  themeButton.setAttribute('aria-checked', String(dark));
  themeColor.content = dark ? '#0F2E27' : '#FBF9F2';
};
// The road photograph comes in a day and a dusk version: fetch the one that is needed, but not for long.
const pictures = () => Promise.race([
  new Promise((done) => { setTimeout(done, 600); }),
  Promise.allSettled([...document.querySelectorAll('.ride-road')].map((n) => {
    const { top, bottom } = n.parentElement.getBoundingClientRect();
    const [, url] = getComputedStyle(n).backgroundImage.match(/url\("(.+)"\)/) ?? [];
    if (!url || bottom < 0 || top > innerHeight) return null;
    const img = new Image();
    img.src = url;
    return img.decode();
  })),
]);
const setTheme = (theme) => {
  root.dataset.theme = theme;
  showTheme();
};
themeButton.hidden = false;
showTheme();
themeButton.addEventListener('click', () => {
  const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem('ridex.theme', theme);
  } catch (err) {
    console.warn('theme not saved', err.message);
  }
  if (calm.matches) {
    setTheme(theme);
  } else if (document.startViewTransition) {
    document.startViewTransition(() => { setTheme(theme); return pictures(); }).ready.catch(() => {}); // skipped, by a second click for example: the theme is set all the same
  } else {
    root.classList.add('theme-fade');
    setTheme(theme);
    setTimeout(() => root.classList.remove('theme-fade'), 400);
  }
});

// Scroll reveal. Nothing is hidden until this runs, and what is already on screen stays as it is.
if (!calm.matches && 'IntersectionObserver' in window) {
  let waiting = [...document.querySelectorAll('[data-in]')].filter((n) => {
    if (n.getBoundingClientRect().top >= innerHeight) return true;
    n.removeAttribute('data-in');
    return false;
  });
  const seen = new IntersectionObserver((entries) => {
    const arrived = entries.filter((e) => e.isIntersecting).map((e) => e.target);
    if (!arrived.length) return;
    // Things that arrive together follow one another.
    arrived.forEach((n, i) => {
      n.style.setProperty('--d', `${Math.min(i * 0.06, 0.24)}s`);
      n.classList.add('in');
      seen.unobserve(n);
    });
    // A jump can pass pieces without showing them: they are simply there on the way back.
    waiting = waiting.filter((n) => {
      if (n.classList.contains('in')) return false;
      if (n.getBoundingClientRect().bottom > 0) return true;
      n.removeAttribute('data-in');
      seen.unobserve(n);
      return false;
    });
  }, { rootMargin: '0px 0px -10% 0px' });
  waiting.forEach((n) => seen.observe(n));
  root.classList.add('motion');
  const showAll = () => root.classList.remove('motion');
  calm.addEventListener('change', showAll);
  // Keyboard focus never lands on something still hidden.
  document.addEventListener('focusin', (e) => e.target.closest('[data-in]:not(.in)')?.classList.add('in'));
}

// Inline field messages, using the browser's own validation rules and wording.
document.querySelectorAll('form.form').forEach((form) => {
  const check = (input) => {
    const field = input.closest('.field');
    if (!field) return;
    let note = field.querySelector('.field-error');
    const bad = !input.validity.valid;
    field.classList.toggle('invalid', bad);
    input.setAttribute('aria-invalid', String(bad));
    if (bad && !note) {
      note = document.createElement('span');
      note.className = 'field-error';
      note.id = input.id + '-error';
      field.append(note);
      input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), note.id].filter(Boolean).join(' '));
    }
    if (note) note.textContent = bad ? input.validationMessage : '';
  };
  form.addEventListener('invalid', (e) => check(e.target), true);
  form.addEventListener('input', (e) => { if (e.target.closest('.field.invalid')) check(e.target); });
  form.addEventListener('change', (e) => { if (e.target.closest('.field.invalid')) check(e.target); });
});
