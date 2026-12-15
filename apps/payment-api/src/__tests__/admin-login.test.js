import { it } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '@youpi/db';
import { startServer } from '../index.js';
import { authFetch } from '../../../../scripts/test-support.js';

it('admin signs in with email and password', async () => {
  const db = new Database({ inMemory: true });
  const api = await startServer(6233, db);
  const base = 'http://localhost:6233/api/v1/admin';
  const call = async (fetcher, method, path, body, token) => {
    const res = await fetcher(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, body: await res.json() };
  };
  const admin = (method, path, body) => call(authFetch, method, path, body);
  const anon = (method, path, body, token) => call(fetch, method, path, body, token);
  const login = (password, email = 'boss@example.test') => anon('POST', '/login', { email, password });
  try {
    // Nothing set up yet, and only an existing admin may set it up.
    assert.equal((await login('anything-long')).status, 401);
    assert.equal((await anon('POST', '/login-settings', { email: 'x@y.test', password: 'long-enough-1' })).status, 401);
    assert.equal((await admin('POST', '/login-settings', { email: 'boss@example.test', password: 'short' })).status, 400);
    assert.equal((await admin('POST', '/login-settings', { email: 'Boss@Example.test', password: 'first-password' })).status, 200);

    assert.equal((await login('wrong-password')).status, 401);
    const first = (await login('first-password')).body.token;
    assert.match(first, /^asess_/);
    assert.equal((await anon('GET', '/merchants', null, first)).status, 200);

    // A new password ends the other sessions; signing out ends your own.
    const second = (await login('first-password')).body.token;
    assert.equal((await anon('POST', '/login-settings', { email: 'boss@example.test', password: 'second-password' }, second)).status, 200);
    assert.equal((await anon('GET', '/merchants', null, first)).status, 401);
    assert.equal((await anon('GET', '/merchants', null, second)).status, 200);
    assert.equal((await anon('POST', '/logout', null, second)).status, 200);
    assert.equal((await anon('GET', '/merchants', null, second)).status, 401);

    for (let i = 0; i < 8; i += 1) await login('wrong-password');
    assert.equal((await login('second-password')).status, 429);
  } finally {
    await api.close();
    db.close();
  }
});
