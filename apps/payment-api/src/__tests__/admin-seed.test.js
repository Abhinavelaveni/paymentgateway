import '../../../../scripts/test-support.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '@HPG/db';
import { startServer } from '../index.js';

test('INITIAL_ADMIN_* creates the admin login on boot', async () => {
  process.env.INITIAL_ADMIN_EMAIL = 'seed@example.test';
  process.env.INITIAL_ADMIN_PASSWORD = 'seed-password-for-tests';
  const db = new Database({ inMemory: true });
  const api = await startServer(6351, db);
  try {
    const res = await fetch(`http://localhost:${api.port}/api/v1/admin/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'seed@example.test', password: 'seed-password-for-tests' })
    });
    assert.equal(res.status, 200);
  } finally {
    await api.close();
    db.close();
  }
});
