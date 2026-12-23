'use strict';

document.getElementById('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const message = document.getElementById('message');
  message.textContent = '';
  try {
    const res = await fetch('/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: event.target.password.value }),
    });
    if (res.ok) location.assign('/');
    else message.textContent = (await res.json()).detail;
  } catch {
    message.textContent = 'Could not reach the server.';
  }
});
