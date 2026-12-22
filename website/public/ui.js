'use strict';

const root = document.documentElement;
const motionOk = matchMedia('(prefers-reduced-motion: no-preference)').matches;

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

// Light / dark.
const themeButton = document.querySelector('.theme-toggle');
const showTheme = () => themeButton.setAttribute('aria-pressed', String(root.dataset.theme === 'dark'));
themeButton.hidden = false;
showTheme();
themeButton.addEventListener('click', () => {
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem('ridex.theme', root.dataset.theme);
  } catch (err) {
    console.warn('theme not saved', err.message);
  }
  showTheme();
});

// Scroll reveal. Content is only hidden once this script is running.
if (motionOk && 'IntersectionObserver' in window) {
  const seen = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('in');
      seen.unobserve(entry.target);
    }
  }, { rootMargin: '0px 0px -8% 0px' });
  document.querySelectorAll('.reveal').forEach((n) => {
    if (n.getBoundingClientRect().top < innerHeight) return; // already on screen
    n.classList.add('waiting');
    seen.observe(n);
  });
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
