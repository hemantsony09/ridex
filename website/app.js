'use strict';

// ---- API client (same-origin; nginx proxies /api/v1) ----

const API = '/api/v1';
const KEY = 'ridex.auth';

// ponytail: tokens live in localStorage, readable by any script on this origin.
// Move to HttpOnly cookies if the backend ever supports them.
function readTokens() {
  try {
    return JSON.parse(localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

function saveTokens(t) {
  localStorage.setItem(KEY, JSON.stringify({ access_token: t.access_token, refresh_token: t.refresh_token }));
}

function clearTokens() {
  localStorage.removeItem(KEY);
}

async function send(method, path, body, token) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  try {
    return await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error('Cannot reach RideX. Check your connection and try again.');
  }
}

async function parse(res) {
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) {
    const err = new Error((data && data.detail) || 'Something went wrong. Please try again.');
    err.status = res.status;
    throw err;
  }
  return data;
}

// Refresh tokens rotate and reusing an old one revokes every session, so only
// one refresh may run at a time, across tabs too.
let queue = Promise.resolve();
function locked(fn) {
  if (typeof navigator !== 'undefined' && navigator.locks) return navigator.locks.request(KEY, fn);
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
}

function refresh(staleAccess) {
  return locked(async () => {
    const t = readTokens();
    if (!t) return null;
    if (t.access_token !== staleAccess) return t; // someone else already refreshed
    try {
      const next = await parse(await send('POST', '/auth/refresh', { refresh_token: t.refresh_token }));
      saveTokens(next);
      return next;
    } catch (err) {
      if (err.status !== 401) throw err; // offline or server error: keep the session
      clearTokens();
      return null;
    }
  });
}

function signedOutError() {
  const err = new Error('Please sign in again.');
  err.status = 401;
  return err;
}

// Authenticated request; refreshes the access token once on 401.
async function request(method, path, body) {
  let t = readTokens();
  if (!t) throw signedOutError();
  let res = await send(method, path, body, t.access_token);
  if (res.status === 401) {
    t = await refresh(t.access_token);
    if (!t) throw signedOutError();
    res = await send(method, path, body, t.access_token);
  }
  return parse(res);
}

async function signIn(path, body) {
  saveTokens(await parse(await send('POST', path, body)));
}

function signOut() {
  return locked(async () => {
    const t = readTokens();
    clearTokens();
    if (t) await parse(await send('POST', '/auth/logout', { refresh_token: t.refresh_token }));
  });
}

// The account on screen may no longer be the signed-in one (changed in another tab).
async function deleteAccount(shownId) {
  const current = await request('GET', '/users/me');
  if (current.id !== shownId) throw new Error('A different account is now signed in. Reload the page.');
  await request('DELETE', '/users/me');
  clearTokens();
}

// ---- pages ----

function $(sel) {
  return document.querySelector(sel);
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function showError(target, err) {
  target.textContent = err.message;
  target.hidden = false;
}

function onSubmit(form, action) {
  const button = form.querySelector('button[type=submit]');
  const error = form.querySelector('.error');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    button.disabled = true;
    try {
      await action(Object.fromEntries(new FormData(form)));
    } catch (err) {
      showError(error, err);
      button.disabled = false;
    }
  });
}

function authPage(form, path) {
  if (readTokens()) return location.replace('/account.html');
  onSubmit(form, async (fields) => {
    // bcrypt limits passwords to 72 bytes, not characters.
    if (path === '/auth/register' && new TextEncoder().encode(fields.password).length > 72) {
      throw new Error('Password is too long (72 bytes at most). Accented letters and emoji count as more than one.');
    }
    await signIn(path, fields);
    location.assign('/account.html');
  });
}

function formatDate(value) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function rideItem(ride, myId) {
  const item = document.createElement('li');
  const parts = [ride.status, ride.host_id === myId ? 'you host' : 'hosted by ' + ride.host.display_name,
    ride.participant_count + (ride.participant_count === 1 ? ' driver' : ' drivers')];
  if (ride.scheduled_at) parts.push(formatDate(ride.scheduled_at));
  if (ride.join_code && (ride.status === 'scheduled' || ride.status === 'live')) parts.push('join code ' + ride.join_code);
  item.append(el('h3', ride.title), el('p', parts.join(' · '), 'muted'));
  return item;
}

async function accountPage() {
  if (!readTokens()) return location.replace('/signin.html');
  const status = $('#status');

  // Never keep showing one account after the tokens changed elsewhere or the page was restored from cache.
  window.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === null) location.reload();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) location.reload();
  });

  $('#signout').addEventListener('click', async () => {
    try {
      await signOut();
    } catch (err) {
      console.warn('sign out: server not told', err.message); // local tokens are already gone
    }
    location.assign('/');
  });

  let me;
  try {
    me = await request('GET', '/users/me');
  } catch (err) {
    if (err.status === 401) {
      clearTokens(); // otherwise signin.html sends us straight back here
      return location.replace('/signin.html');
    }
    return showError(status, err);
  }

  $('#display-name').textContent = me.display_name;
  $('#username').textContent = '@' + me.username;
  $('#email').textContent = me.email;
  $('#bio').textContent = me.bio || 'No bio yet. You can add one in the app.';
  $('#since').textContent = formatDate(me.created_at);
  $('#confirm-hint').textContent = me.username;

  onSubmit($('#delete-form'), async (fields) => {
    if (fields.confirm.trim().toLowerCase() !== me.username) {
      throw new Error('Type your username exactly to confirm.');
    }
    await deleteAccount(me.id);
    location.assign('/?deleted=1');
  });

  status.hidden = true;
  $('#account').hidden = false;

  const rides = $('#rides');
  try {
    const data = await request('GET', '/rides?scope=mine');
    if (data.rides.length) rides.replaceChildren(...data.rides.map((r) => rideItem(r, me.id)));
    else rides.replaceChildren(el('li', 'No rides yet. Create or join one in the app.'));
    // The backend returns at most 50 rides, newest first.
    if (data.rides.length === 50) rides.append(el('li', 'Showing your 50 most recent rides. Older rides are not listed here.', 'muted'));
  } catch (err) {
    rides.replaceChildren(el('li', err.message, 'error'));
  }
}

if (typeof document !== 'undefined') {
  const signedIn = Boolean(readTokens());
  document.querySelectorAll('[data-guest]').forEach((n) => { n.hidden = signedIn; });
  document.querySelectorAll('[data-user]').forEach((n) => { n.hidden = !signedIn; });

  const page = document.body.dataset.page;
  if (page === 'signin') authPage($('#auth-form'), '/auth/login');
  if (page === 'signup') authPage($('#auth-form'), '/auth/register');
  if (page === 'account') accountPage();
  if (page === 'home' && new URLSearchParams(location.search).has('deleted')) $('#deleted').hidden = false;
} else {
  module.exports = { request, readTokens, saveTokens, deleteAccount };
}
