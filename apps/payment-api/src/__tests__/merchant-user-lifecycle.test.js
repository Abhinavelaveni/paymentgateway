import { it } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '@HPG/db';
import { startServer } from '../index.js';
import { authFetch } from '../../../../scripts/test-support.js';

it('merchant user lifecycle: disable, enable, delete, re-add, and owner team scoping', async () => {
  const db = new Database({ inMemory: true });
  const api = await startServer(6231, db);
  const base = 'http://localhost:6231/api/v1';
  const users = api.app.context.merchantUserRepo;
  const send = async (fetcher, method, path, body, token) => {
    const res = await fetcher(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, body: await res.json() };
  };
  const admin = (method, path, body) => send(authFetch, method, path, body);
  try {
    const shop = (await admin('POST', '/admin/merchants', { businessName: 'Life Shop', contactEmail: 'owner@life.example', ownerPassword: 'OwnerPassword1!' })).body.merchant;
    const other = (await admin('POST', '/admin/merchants', { businessName: 'Other Shop', contactEmail: 'owner@other.example', ownerPassword: 'OwnerPassword1!' })).body.merchant;
    const add = () => admin('POST', `/admin/merchants/${shop.id}/users`, { name: 'Staff', email: 'staff@life.example', password: 'MemberPassword1!' });
    const staff = (await add()).body.user;

    // Sole owner cannot be locked out.
    assert.equal((await admin('POST', `/admin/merchant-users/${shop.ownerUser.id}/disable`)).status, 409);
    assert.equal((await admin('DELETE', `/admin/merchant-users/${shop.ownerUser.id}`)).status, 409);

    assert.equal((await admin('POST', `/admin/merchant-users/${staff.id}/disable`)).body.status, 'DISABLED');
    assert.equal((await admin('POST', `/admin/merchant-users/${staff.id}/enable`)).body.status, 'ACTIVE');

    // Owner portal: own members only.
    users.changePassword(shop.ownerUser.id, 'owner-test-password');
    const owner = users.createSession(shop.ownerUser.id).token;
    const portal = (method, path) => send(fetch, method, path, undefined, owner);
    assert.equal((await portal('POST', `/merchant/users/${other.ownerUser.id}/reset-password`)).status, 404);
    assert.equal((await portal('POST', `/merchant/users/${shop.ownerUser.id}/disable`)).status, 403);
    const reset = await send(fetch, 'POST', `/merchant/users/${staff.id}/reset-password`, { password: 'ResetPassword1!' }, owner);
    assert.equal(reset.status, 200);
    assert.equal(users.verifyCredentials('staff@life.example', 'ResetPassword1!').mustChangePassword, false);
    assert.equal((await portal('POST', `/merchant/users/${staff.id}/disable`)).status, 200);
    assert.equal((await portal('POST', `/merchant/users/${staff.id}/enable`)).status, 200);
    assert.equal((await portal('DELETE', `/merchant/users/${staff.id}`)).status, 200);

    // Deleted stays deleted, leaves the list, and frees the email.
    for (const action of ['enable', 'disable', 'reset-password']) {
      assert.equal((await admin('POST', `/admin/merchant-users/${staff.id}/${action}`)).status, 409, action);
    }
    const listed = (await admin('GET', `/admin/merchants/${shop.id}/users`)).body.users;
    assert.ok(!listed.some((user) => user.id === staff.id));
    assert.equal((await add()).status, 201);
  } finally {
    await api.close();
    db.close();
  }
});
