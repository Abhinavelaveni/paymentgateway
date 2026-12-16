import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Database } from '@HPG/db';
import { startServer as startPaymentApi } from '../index.js';
import { authFetch } from '../../../../scripts/test-support.js';

describe('Merchant Management & Multi-Tenant Onboarding Test Suite', () => {
  let apiInstance;
  let testDb;
  let baseUrl;
  let merchantOwner;
  let merchantMember;
  let additionalStore;
  const port = 6219;

  before(async () => {
    testDb = new Database({ inMemory: true });
    apiInstance = await startPaymentApi(port, testDb);
    baseUrl = `http://localhost:${port}`;
  });

  after(async () => {
    if (apiInstance) {
      await apiInstance.close();
    }
    if (testDb) {
      testDb.close();
    }
  });

  it('1. GET /api/v1/admin/merchants returns default seeded merchant', async () => {
    const res = await authFetch(`${baseUrl}/api/v1/admin/merchants`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.merchants), 'merchants array must be present');
    assert.ok(body.merchants.length >= 1, 'At least 1 default merchant must exist');
    const defaultM = body.merchants.find(m => m.id === '00000000-0000-0000-0000-000000000001');
    assert.ok(defaultM, 'Default merchant 00000000-0000-0000-0000-000000000001 must exist');
  });

  it('2. POST /api/v1/admin/merchants rejects request with missing businessName', async () => {
    const res = await authFetch(`${baseUrl}/api/v1/admin/merchants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'test-store' })
    });
    assert.strictEqual(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /businessName is required/);
  });

  let createdMerchant;
  it('3. POST /api/v1/admin/merchants creates new merchant with auto-generated API key & secret', async () => {
    const res = await authFetch(`${baseUrl}/api/v1/admin/merchants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        businessName: 'Nova Supermart',
        slug: 'nova-supermart',
        contactEmail: 'contact@nova.example',
        contactPhone: '9876543210',
        vpa: 'novastore@okhdfcbank',
        ownerPassword: 'OwnerPassword1!'
      })
    });
    assert.strictEqual(res.status, 201);
    const body = await res.json();
    assert.ok(body.merchant, 'merchant object must be returned');
    assert.ok(body.merchant.id, 'merchant ID must be generated');
    assert.strictEqual(body.merchant.businessName, 'Nova Supermart');
    assert.strictEqual(body.merchant.slug, 'nova-supermart');
    assert.ok(body.merchant.apiKey.startsWith('mk_live_'), 'live API key must have mk_live_ prefix');
    assert.ok(body.merchant.webhookSecret, 'webhookSecret must be generated');
    createdMerchant = body.merchant;
  });

  it('returns active stores and store access for merchant users', async () => {
    const res = await authFetch(`${baseUrl}/api/v1/admin/merchants/${createdMerchant.id}/users`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.stores));
    assert.ok(body.stores.length >= 1);
    merchantOwner = body.users.find((user) => user.role === 'OWNER');
    assert.ok(merchantOwner);
    assert.deepStrictEqual(merchantOwner.storeIds, []);
  });

  it('gives a newly created member access to the default active store', async () => {
    const createRes = await authFetch(`${baseUrl}/api/v1/admin/merchants/${createdMerchant.id}/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Store Member', email: 'member@nova.example', password: 'MemberPassword1!' })
    });
    assert.strictEqual(createRes.status, 201);
    const createBody = await createRes.json();
    merchantMember = createBody.user;
    assert.strictEqual(merchantMember.role, 'MEMBER');

    additionalStore = apiInstance.app.context.storeRepo.create({
      merchantId: createdMerchant.id,
      name: 'Nova Branch',
      slug: 'nova-branch'
    });
    const listRes = await authFetch(`${baseUrl}/api/v1/admin/merchants/${createdMerchant.id}/users`);
    const listBody = await listRes.json();
    const listedMember = listBody.users.find((user) => user.id === merchantMember.id);
    assert.deepStrictEqual(listedMember.storeIds, [listBody.stores.find((store) => store.isDefault).id]);
  });

  it('rejects invalid profile updates and protects the last active owner', async () => {
    const demoteOwnerRes = await authFetch(`${baseUrl}/api/v1/admin/merchant-users/${merchantOwner.id}/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: merchantOwner.name,
        email: merchantOwner.email,
        role: 'MEMBER',
        storeIds: [additionalStore.id]
      })
    });
    assert.strictEqual(demoteOwnerRes.status, 409);
    assert.strictEqual((await demoteOwnerRes.json()).code, 'LAST_ACTIVE_OWNER');

    const invalidStoreRes = await authFetch(`${baseUrl}/api/v1/admin/merchant-users/${merchantMember.id}/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Changed Name',
        email: 'member@nova.example',
        role: 'MEMBER',
        storeIds: ['not-a-store']
      })
    });
    assert.strictEqual(invalidStoreRes.status, 400);
    assert.strictEqual((await invalidStoreRes.json()).code, 'INVALID_STORE_ACCESS');
    assert.strictEqual(apiInstance.app.context.merchantUserRepo.findById(merchantMember.id).name, 'Store Member');
  });

  it('updates member profile and store access while revoking sessions and Observer devices', async () => {
    const context = apiInstance.app.context;
    const session = context.merchantUserRepo.createSession(merchantMember.id);
    const deviceId = randomUUID();
    testDb.execute(`
      INSERT INTO android_devices (
        id, merchant_id, store_id, registered_by_user_id, device_name,
        device_model, signing_key_hash, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `, [
      deviceId,
      createdMerchant.id,
      additionalStore.id,
      merchantMember.id,
      'Test Observer',
      'Test Model',
      'test-signing-key-hash',
      new Date().toISOString()
    ]);

    const updateRes = await authFetch(`${baseUrl}/api/v1/admin/merchant-users/${merchantMember.id}/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Updated Member',
        email: 'updated-member@nova.example',
        role: 'MEMBER',
        storeIds: [additionalStore.id]
      })
    });
    assert.strictEqual(updateRes.status, 200);
    const updateBody = await updateRes.json();
    assert.strictEqual(updateBody.user.name, 'Updated Member');
    assert.strictEqual(updateBody.user.email, 'updated-member@nova.example');
    assert.strictEqual(updateBody.sessionsRevoked, true);
    assert.strictEqual(context.merchantUserRepo.findSession(session.token), null);
    assert.strictEqual(testDb.queryOne('SELECT is_active FROM android_devices WHERE id = ?', [deviceId]).is_active, 0);

    const listRes = await authFetch(`${baseUrl}/api/v1/admin/merchants/${createdMerchant.id}/users`);
    const listBody = await listRes.json();
    assert.deepStrictEqual(listBody.users.find((user) => user.id === merchantMember.id).storeIds, [additionalStore.id]);
  });

  it('4. POST /api/v1/admin/merchants rejects duplicate slug', async () => {
    const res = await authFetch(`${baseUrl}/api/v1/admin/merchants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        businessName: 'Nova Another Store',
        slug: 'nova-supermart',
        contactEmail: 'another-owner@nova.example',
        ownerPassword: 'OwnerPassword1!'
      })
    });
    assert.strictEqual(res.status, 409);
    const body = await res.json();
    assert.match(body.error, /already exists/);
  });

  it('5. POST /api/v1/admin/merchants/:id/rotate-key rotates merchant API key', async () => {
    const res = await authFetch(`${baseUrl}/api/v1/admin/merchants/${createdMerchant.id}/rotate-key`, {
      method: 'POST'
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.ok(body.apiKey.startsWith('mk_live_'));
    assert.notStrictEqual(body.apiKey, createdMerchant.apiKey, 'New API key must differ from old key');
    createdMerchant.apiKey = body.apiKey;
  });

  it('6. POST /api/v1/payments verifies authentication with the new merchant ID and rotated API key', async () => {
    // Attempt with invalid key -> 401
    const failRes = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Merchant-Id': createdMerchant.id,
        'X-Merchant-Key': 'invalid_secret_key'
      },
      body: JSON.stringify({
        orderId: 'ORDER-NOVA-101',
        amount: '299.00',
        currency: 'INR'
      })
    });
    assert.strictEqual(failRes.status, 401);

    // Attempt with valid rotated key -> 201 Created
    const successRes = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Merchant-Id': createdMerchant.id,
        'X-Merchant-Key': createdMerchant.apiKey
      },
      body: JSON.stringify({
        orderId: 'ORDER-NOVA-101',
        amount: '299.00',
        currency: 'INR'
      })
    });
    assert.strictEqual(successRes.status, 201);
    const successBody = await successRes.json();
    assert.ok(successBody.paymentId);
    assert.strictEqual(successBody.orderId, 'ORDER-NOVA-101');
  });
});
