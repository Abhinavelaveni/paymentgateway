import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {
  Database,
  MerchantRepository,
  MerchantUserRepository,
  ReceivingAccountRepository,
  StoreRepository
} from '@youpi/db';
import { startServer } from '../index.js';
import { TEST_ADMIN_TOKEN } from '../../../../scripts/test-support.js';

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

describe('Store-scoped merchant payments', () => {
  let api;
  let db;
  let baseUrl;
  let mainStore;
  let secondStore;
  let memberToken;
  let ownerToken;

  before(async () => {
    db = new Database({ inMemory: true });
    api = await startServer(await freePort(), db);
    baseUrl = `http://127.0.0.1:${api.port}`;

    const merchant = new MerchantRepository(db).getDefault();
    const stores = new StoreRepository(db);
    mainStore = stores.findDefaultForMerchant(merchant.id);
    secondStore = stores.create({ merchantId: merchant.id, name: 'Branch', slug: 'branch' });
    stores.backfillDefaultStoreAccess(merchant.id, mainStore.id);

    const accounts = new ReceivingAccountRepository(db);
    accounts.create({ merchantId: merchant.id, storeId: mainStore.id, upiId: 'main@upi', payeeName: 'Main store' });
    accounts.create({ merchantId: merchant.id, storeId: secondStore.id, upiId: 'branch@upi', payeeName: 'Branch store' });

    const users = new MerchantUserRepository(db);
    const owner = users.create({
      merchantId: merchant.id,
      name: 'Store Owner',
      email: 'store-owner@example.test',
      password: 'a-secure-owner-password',
      role: 'OWNER'
    });
    const member = users.create({
      merchantId: merchant.id,
      name: 'Store Member',
      email: 'store-member@example.test',
      password: 'a-secure-member-password',
      role: 'MEMBER'
    });
    stores.grantUserAccess(merchant.id, member.id, mainStore.id);
    ownerToken = users.createSession(owner.id).token;
    memberToken = users.createSession(member.id).token;
  });

  after(async () => {
    if (api) await api.close();
    if (db) db.close();
  });

  async function createPayment(token, storeId, orderId) {
    const response = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, amount: '10.00', currency: 'INR', method: 'CASH_COUNTER', storeId })
    });
    return { response, body: await response.json() };
  }

  it('isolates same order IDs across stores and includes the selected store in payment records', async () => {
    const first = await createPayment(ownerToken, mainStore.id, 'SHARED-ORDER');
    const second = await createPayment(ownerToken, secondStore.id, 'SHARED-ORDER');
    assert.equal(first.response.status, 201);
    assert.equal(second.response.status, 201);
    assert.notEqual(first.body.paymentId, second.body.paymentId);
    assert.equal(first.body.storeId, mainStore.id);
    assert.equal(second.body.storeId, secondStore.id);
  });

  it('rejects a merchant member creating a payment in a store they cannot access', async () => {
    const result = await createPayment(memberToken, secondStore.id, 'DENIED-ORDER');
    assert.equal(result.response.status, 403);
    assert.equal(result.body.code, 'STORE_ACCESS_DENIED');
  });

  it('does not expose another store’s transactions in the merchant dashboard', async () => {
    const response = await fetch(`${baseUrl}/api/v1/merchant/dashboard?storeId=${secondStore.id}`, {
      headers: { Authorization: `Bearer ${memberToken}` }
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'STORE_ACCESS_DENIED');
  });

  it('returns only the public payment view to a member without access to its store', async () => {
    const payment = await createPayment(ownerToken, secondStore.id, 'PRIVATE-BRANCH-ORDER');
    assert.equal(payment.response.status, 201);
    const response = await fetch(`${baseUrl}/api/v1/payments/${payment.body.paymentId}`, {
      headers: { Authorization: `Bearer ${memberToken}` }
    });
    assert.equal(response.status, 200);
    const details = await response.json();
    assert.equal(details.internalStatus, undefined);
    assert.equal(details.metadata, undefined);
  });

  it('lets admins configure plan store limits and enforces them for merchant store creation', async () => {
    const adminHeaders = { Authorization: `Bearer ${TEST_ADMIN_TOKEN}`, 'Content-Type': 'application/json' };
    const createdPlan = await fetch(`${baseUrl}/api/v1/admin/plans`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ code: 'limited', name: 'Limited', maxStores: 2, maxDevices: 1 })
    });
    assert.equal(createdPlan.status, 201);

    const planAssignment = await fetch(`${baseUrl}/api/v1/admin/merchants/${mainStore.merchantId}/plan`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ planCode: 'limited' })
    });
    assert.equal(planAssignment.status, 200);

    const response = await fetch(`${baseUrl}/api/v1/merchant/stores`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Third store', slug: 'third-store' })
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'STORE_LIMIT_REACHED');
  });

  it('records KYC status and revokes merchant sessions when suspending the merchant', async () => {
    const adminHeaders = { Authorization: `Bearer ${TEST_ADMIN_TOKEN}`, 'Content-Type': 'application/json' };
    const verification = await fetch(`${baseUrl}/api/v1/admin/merchants/${mainStore.merchantId}/verification`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ status: 'VERIFIED' })
    });
    assert.equal(verification.status, 200);
    assert.equal((await verification.json()).merchant.verificationStatus, 'VERIFIED');

    const suspended = await fetch(`${baseUrl}/api/v1/admin/merchants/${mainStore.merchantId}/status`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ status: 'SUSPENDED' })
    });
    assert.equal(suspended.status, 200);
    const session = await fetch(`${baseUrl}/api/v1/merchant-auth/me`, {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    assert.equal(session.status, 401);
  });
});
