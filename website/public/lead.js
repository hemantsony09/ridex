'use strict';

// Early-access form: POST /api/v1/leads (same origin).
function leadBody(f) {
  const body = { name: f.name.trim(), email: f.email.trim(), vehicle: f.vehicle, consent: f.consent === 'on', website: f.website || '' };
  for (const key of ['city', 'message']) {
    const value = (f[key] || '').trim();
    if (value) body[key] = value;
  }
  return body;
}

async function sendLead(fields) {
  let res;
  try {
    res = await fetch('/api/v1/leads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(leadBody(fields)) });
  } catch {
    throw new Error('Cannot reach RIDEX. Check your connection and try again.');
  }
  if (res.status === 201) return;
  const data = await res.json().catch(() => null);
  throw new Error((data && data.detail) || 'Something went wrong. Please try again.');
}

if (typeof document !== 'undefined') {
  const form = document.getElementById('lead-form');
  const button = form.querySelector('button[type=submit]');
  const error = form.querySelector('.error');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    button.disabled = true;
    try {
      await sendLead(Object.fromEntries(new FormData(form)));
      form.hidden = true;
      const done = document.getElementById('lead-done');
      done.hidden = false;
      done.focus();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      button.disabled = false;
    }
  });
} else {
  module.exports = { sendLead };
}
