// Run: node --test website/tests/app.test.js  (do not deploy this folder)
'use strict';
const test = require('node:test');
const assert = require('node:assert');

const store = new Map();
global.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, v),
  removeItem: (k) => store.delete(k),
};
Object.defineProperty(global, 'navigator', { value: {}, configurable: true });
const { request, readTokens, saveTokens, deleteAccount } = require('../app.js');

const json = (status, body) => new Response(JSON.stringify(body), { status });

test('parallel 401s share one refresh; a rejected refresh clears the session', async () => {
  let refreshes = 0;
  global.fetch = async (url, opts) => {
    if (url === '/api/v1/auth/refresh') {
      refreshes++;
      return json(200, { access_token: 'new', refresh_token: 'r2' });
    }
    return opts.headers.Authorization === 'Bearer new' ? json(200, { ok: true }) : json(401, { detail: 'invalid token' });
  };
  saveTokens({ access_token: 'old', refresh_token: 'r1' });
  await Promise.all([request('GET', '/users/me'), request('GET', '/rides?scope=mine')]);
  assert.strictEqual(refreshes, 1);
  assert.strictEqual(readTokens().refresh_token, 'r2');

  global.fetch = async () => json(401, { detail: 'invalid refresh token' });
  await assert.rejects(request('GET', '/users/me'), { status: 401 });
  assert.strictEqual(readTokens(), null);
});

test('a server error during refresh keeps the session', async () => {
  global.fetch = async (url) => (url === '/api/v1/auth/refresh' ? json(502, {}) : json(401, {}));
  saveTokens({ access_token: 'old', refresh_token: 'r1' });
  await assert.rejects(request('GET', '/users/me'), { status: 502 });
  assert.strictEqual(readTokens().refresh_token, 'r1');
});

test('account deletion aborts when a different account is now signed in', async () => {
  const methods = [];
  global.fetch = async (url, opts) => {
    methods.push(opts.method);
    return json(200, { id: 'other' });
  };
  saveTokens({ access_token: 'a', refresh_token: 'r' });
  await assert.rejects(deleteAccount('shown'), /different account/);
  assert.deepStrictEqual(methods, ['GET']);
  assert.strictEqual(readTokens().refresh_token, 'r');
});
