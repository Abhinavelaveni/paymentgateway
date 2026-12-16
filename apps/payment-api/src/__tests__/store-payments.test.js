import { it } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '@HPG/db';
import { startServer } from '../index.js';
import { startAdminServer } from '../../../merchant-admin/src/index.js';
import { authFetch } from '../../../../scripts/test-support.js';

it('each user store takes API payments on its own UPI ID', async () => {
  const db = new Database({ inMemory: true });
  const api = await startServer(6232, db);
  const base = 'http://localhost:6232/api/v1';
  const users = api.app.context.merchantUserRepo;
  const send = async (fetcher, method, path, body, headers = {}) => {
    const res = await fetcher(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: ['GET', 'HEAD'].includes(method) || !body ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let responseBody;
    try { responseBody = JSON.parse(text); } catch { responseBody = text; }
    return { status: res.status, body: responseBody };
  };
  const admin = (method, path, body) => send(authFetch, method, path, body);
  try {
    const shop = (await admin('POST', '/admin/merchants', { businessName: 'Two Stores', contactEmail: 'owner@two.example', upiId: 'main@okaxis', ownerPassword: 'OwnerPassword1!' })).body.merchant;
    const other = (await admin('POST', '/admin/merchants', { businessName: 'Elsewhere', contactEmail: 'owner@else.example', ownerPassword: 'OwnerPassword1!' })).body.merchant;
    const branch = (await admin('POST', `/admin/merchants/${shop.id}/stores`, { name: 'Branch One' })).body.store;
    const main = api.app.context.storeRepo.findDefaultForMerchant(shop.id);
    const elsewhere = api.app.context.storeRepo.findDefaultForMerchant(other.id);
    assert.equal((await admin('POST', `/admin/merchants/${shop.id}/stores`, { name: 'Branch One' })).status, 409);

    const key = { 'X-Merchant-Id': shop.id, 'X-Merchant-Key': shop.apiKey };
    const pay = (orderId, storeId) => send(fetch, 'POST', '/payments', { orderId, amount: '10.00', ...(storeId ? { storeId } : {}) }, key);

    // No UPI ID yet: the branch must not borrow the main store's.
    assert.notEqual((await pay('ORDER-NO-UPI', branch.id)).status, 201);

    users.changePassword(shop.ownerUser.id, 'owner-test-password');
    const bearer = { Authorization: `Bearer ${users.createSession(shop.ownerUser.id).token}` };
    const owner = (method, path, body) => send(fetch, method, path, body, bearer);
    const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    assert.equal((await owner('POST', `/merchant/stores/${branch.id}/upi`, {
      upiId: 'branch@okicici',
      currentPassword: 'owner-test-password'
    })).status, 200);
    const memberResponse = await owner('POST', '/merchant/users', {
      name: 'Branch Member',
      email: 'member@two.example',
      password: 'MemberPassword1!',
      storeIds: [branch.id]
    });
    assert.equal(memberResponse.status, 201);
    const member = memberResponse.body.user;
    const memberBearer = { Authorization: `Bearer ${users.createSession(member.id).token}` };
    const memberRequest = (method, path, body) => send(fetch, method, path, body, memberBearer);
    assert.deepEqual((await memberRequest('GET', '/merchant/stores')).body.stores.map((store) => store.id), [branch.id]);
    assert.equal((await memberRequest('GET', `/merchant/dashboard?storeId=${main.id}`)).status, 403);
    assert.equal((await memberRequest('GET', `/merchant/daily-summary?storeId=${branch.id}`)).status, 200);
    assert.equal((await memberRequest('GET', `/merchant/daily-summary?storeId=${main.id}`)).status, 403);
    assert.equal((await memberRequest('GET', `/merchant/transactions/export.csv?storeId=${elsewhere.id}`)).status, 403);
    const memberIdentity = await memberRequest('GET', '/merchant-auth/me');
    assert.equal(memberIdentity.status, 200);
    assert.equal(memberIdentity.body.webhookSecret, undefined);
    assert.equal(memberIdentity.body.apiKey, undefined);
    for (const [method, path] of [
      ['GET', '/merchant/users'],
      ['GET', '/merchant/integration'],
      ['GET', '/merchant/plan-usage'],
      ['GET', '/merchant/audit-log'],
      ['GET', '/merchant/tickets'],
      ['GET', '/merchant/webhook-deliveries'],
      ['POST', '/merchant/api-key/rotate'],
      ['POST', `/merchant/users/${member.id}/store-access`],
      ['POST', `/merchant/webhook-deliveries/not-a-delivery/resend`]
    ]) {
      assert.equal((await memberRequest(method, path, {})).status, 403, `${method} ${path}`);
    }

    const memberPayment = await memberRequest('POST', '/payments', {
      orderId: 'ORDER-MEMBER-BRANCH',
      amount: '2.00',
      method: 'UPI',
      storeId: branch.id
    });
    assert.equal(memberPayment.status, 201, JSON.stringify(memberPayment.body));
    const memberReviewId = memberPayment.body.paymentId;
    db.execute("UPDATE payment_sessions SET status = 'ACTIVE', device_id = NULL WHERE id = ?", [memberReviewId]);
    const memberScreenshot = await fetch(`${base}/checkout/${memberReviewId}/screenshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: png })
    });
    assert.equal(memberScreenshot.status, 200);
    db.execute("UPDATE payment_sessions SET status = 'MANUAL_REVIEW' WHERE id = ?", [memberReviewId]);
    const memberReview = await memberRequest('POST', `/merchant/payments/${memberReviewId}/review`, { decision: 'APPROVE' });
    assert.equal(memberReview.status, 200);
    assert.equal(memberReview.body.status, 'MANUAL_REVIEW');
    assert.equal(db.queryOne('SELECT status FROM payment_sessions WHERE id = ?', [memberReviewId]).status, 'MANUAL_REVIEW');
    const memberForeignPayment = await memberRequest('POST', '/payments', {
      orderId: 'ORDER-MEMBER-FOREIGN',
      amount: '2.00',
      method: 'UPI',
      storeId: elsewhere.id
    });
    assert.equal(memberForeignPayment.status, 403);

    const registeredPhone = await owner('POST', '/merchant/devices/register', {
      storeId: branch.id,
      deviceName: 'Owner Phone',
      deviceModel: 'Test Model'
    });
    assert.equal(registeredPhone.status, 201, JSON.stringify(registeredPhone.body));
    assert.equal((await memberRequest('DELETE', `/merchant/devices/${registeredPhone.body.device.id}`)).status, 403);
    assert.equal((await memberRequest('POST', '/merchant/devices/register', {
      storeId: branch.id,
      deviceName: 'Member Phone',
      deviceModel: 'Test Model'
    })).status, 403);

    const passwordChanged = await memberRequest('POST', '/merchant-auth/change-password', {
      currentPassword: 'MemberPassword1!',
      newPassword: 'MemberNewPassword1!'
    });
    assert.equal(passwordChanged.status, 200);
    assert.equal(users.verifyCredentials('member@two.example', 'MemberNewPassword1!').mustChangePassword, false);

    // The owner can set where money goes, but must re-enter the password.
    const ownUpi = (storeId, body) => owner('POST', `/merchant/stores/${storeId}/upi`, body);
    assert.equal((await ownUpi(branch.id, { upiId: 'mine@okicici' })).status, 403);
    assert.equal((await ownUpi(branch.id, { upiId: 'mine@okicici', currentPassword: 'wrong' })).status, 403);
    assert.equal((await ownUpi(branch.id, { upiId: 'nonsense', currentPassword: 'owner-test-password' })).status, 400);
    assert.equal((await ownUpi(elsewhere.id, { upiId: 'mine@okicici', currentPassword: 'owner-test-password' })).status, 404);
    assert.equal((await ownUpi(branch.id, { upiId: 'mine@okicici', currentPassword: 'owner-test-password' })).status, 200);
    const upi = (merchantId, storeId, upiId) => admin('POST', `/admin/merchants/${merchantId}/stores/${storeId}/upi`, { upiId });
    assert.equal((await upi(shop.id, branch.id, 'branch@okicici')).status, 200);
    assert.equal((await upi(shop.id, branch.id, 'nonsense')).status, 400);
    const foreign = api.app.context.storeRepo.findDefaultForMerchant(other.id);
    assert.equal((await upi(shop.id, foreign.id, 'wrong@okaxis')).status, 404);

    const listed = (await owner('GET', '/merchant/stores')).body.stores;
    assert.deepEqual(listed.map((store) => store.upiId).sort(), ['branch@okicici', 'main@okaxis']);

    for (const [orderId, storeId, vpa] of [['ORDER-BRANCH', branch.id, 'branch@okicici'], ['ORDER-MAIN', undefined, 'main@okaxis']]) {
      const created = await pay(orderId, storeId);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.ok(created.body.checkoutUrl);
      const id = created.body.paymentId;
      await send(fetch, 'POST', `/checkout/${id}/select-method`, { method: 'UPI' });
      const checkout = await send(fetch, 'GET', `/checkout/${id}/state`);
      assert.equal(checkout.body.payeeVpa, vpa, orderId);
    }

    // A payer's screenshot is evidence for the store's own users only; it never confirms the payment.
    const shotId = db.queryOne("SELECT id FROM payment_sessions WHERE order_id = 'ORDER-MAIN'").id;
    db.execute("UPDATE payment_sessions SET status = 'ACTIVE', device_id = NULL WHERE id = ?", [shotId]);
    const upload = async (image) => (await authFetch(`${base}/checkout/${shotId}/screenshot`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }) })).status;
    assert.equal(await upload('data:image/png;base64,PHN2Zz4='), 400);
    assert.equal(await upload(png), 200);
    assert.equal(db.queryOne('SELECT status FROM payment_sessions WHERE id = ?', [shotId]).status, 'ACTIVE');
    const view = async (headers) => (await fetch(`${base}/merchant/payments/${shotId}/screenshot`, { headers })).status;
    assert.equal(await view(bearer), 200);
    assert.equal(await view({}), 401);
    users.changePassword(other.ownerUser.id, 'other-test-password');
    assert.equal(await view({ Authorization: `Bearer ${users.createSession(other.ownerUser.id).token}` }), 404);
    // Only a payment waiting for review can be decided, and only by the store's own users.
    const review = async (headers, decision) => (await fetch(`${base}/merchant/payments/${shotId}/review`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }) })).status;
    assert.equal(await review(bearer, 'APPROVE'), 409);
    db.execute("UPDATE payment_sessions SET status = 'MANUAL_REVIEW' WHERE id = ?", [shotId]);
    assert.equal(await review({}, 'APPROVE'), 401);
    assert.equal(await review({ Authorization: `Bearer ${users.createSession(other.ownerUser.id).token}` }, 'APPROVE'), 404);
    assert.equal(await review(bearer, 'APPROVE'), 200);
    assert.equal(db.queryOne('SELECT status FROM payment_sessions WHERE id = ?', [shotId]).status, 'MANUAL_REVIEW');
    assert.equal(await review(bearer, 'REJECT'), 409);
    db.execute("UPDATE payment_sessions SET status = 'EXPIRED' WHERE id = ?", [shotId]);
    assert.equal(await upload(png), 409);

    // Wallet QR: needs the owner's password, must be a real image, and shows on that store's checkout.
    const storeId = db.queryOne('SELECT store_id FROM payment_sessions WHERE id = ?', [shotId]).store_id;
    const setQr = async (headers, image, currentPassword) => (await fetch(`${base}/merchant/stores/${storeId}/wallet-qr`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ image, label: 'My Wallet', currentPassword }) })).status;
    const walletQr = async () => (await fetch(`${base}/checkout/${shotId}/wallet-qr`)).json();
    assert.equal(await setQr(bearer, png, 'wrong-password'), 403);
    assert.equal(await setQr(bearer, 'data:image/png;base64,PHN2Zz4=', 'x'), 400);
    assert.equal(await setQr({}, png, 'x'), 401);
    assert.equal(await setQr({ Authorization: `Bearer ${users.createSession(other.ownerUser.id).token}` }, png, 'other-test-password'), 404);
    assert.deepEqual(await walletQr(), { label: null });
    assert.equal(await setQr(bearer, png, 'owner-test-password'), 200);
    assert.deepEqual(await walletQr(), { label: 'My Wallet', image: png });
    assert.equal(await setQr(bearer, '', 'owner-test-password'), 200);
    assert.deepEqual(await walletQr(), { label: null });

    // Money received totals: verified UPI counts, COD (an order, not money) does not.
    db.execute("UPDATE payment_sessions SET status = 'ACTIVE' WHERE order_id = 'ORDER-BRANCH'");
    assert.equal((await ownUpi(branch.id, { upiId: 'late@okicici', currentPassword: 'owner-test-password' })).body.code, 'PAYMENT_IN_PROGRESS');
    const dash = async (query = '') => (await owner('GET', `/merchant/dashboard?storeId=${branch.id}${query}`)).body;
    assert.equal((await dash()).summary.today.count, 0);
    db.execute("UPDATE payment_sessions SET status = 'OBSERVED_SUCCESS', completed_at = ? WHERE order_id = 'ORDER-BRANCH'", [new Date().toISOString()]);
    assert.deepEqual((await dash()).summary.today, { count: 1, amount: '10.00' });
    assert.deepEqual((await dash()).summary.all, { count: 1, amount: '10.00' });
    const daily = await owner('GET', `/merchant/daily-summary?storeId=${branch.id}`);
    assert.equal(daily.body.days.length, 30);
    const today = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
    const dailyToday = daily.body.days.find((entry) => entry.day === today);
    assert.equal(dailyToday.receivedCount, 1);
    assert.equal(dailyToday.receivedAmountPaise, '1000');
    db.execute("UPDATE payment_sessions SET method = 'COD' WHERE order_id = 'ORDER-BRANCH'");
    assert.equal((await dash()).summary.all.count, 0);
    const day = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
    const dailyCsv = await fetch(`${base}/merchant/daily-summary.csv?storeId=${branch.id}`, { headers: bearer });
    assert.equal(dailyCsv.status, 200);
    assert.match(await dailyCsv.text(), /day_ist,received_count,received_amount_paise/);
    assert.equal((await owner('GET', `/merchant/daily-summary?storeId=${elsewhere.id}`)).status, 403);
    assert.equal((await dash(`&from=${day}&to=${day}`)).payments.length, 2);
    assert.equal((await dash('&to=2000-01-01')).payments.length, 0);

    // Through the admin proxy, a signed-in merchant user must not be given the default merchant's ID.
    const proxy = await startAdminServer(6233, { db, apiBaseUrl: 'http://localhost:6232' });
    try {
      const viaProxy = await fetch('http://localhost:6233/api/v1/payments', { method: 'POST', headers: { 'Content-Type': 'application/json', ...bearer }, body: JSON.stringify({ orderId: 'ORDER-PROXY', amount: '1.00' }) });
      assert.equal(viaProxy.status, 201, await viaProxy.text());
    } finally {
      await proxy.close();
    }

    // Delete: default store is protected, a live payment blocks, then the store stops working.
    const drop = (storeId) => admin('DELETE', `/admin/merchants/${shop.id}/stores/${storeId}`);
    assert.equal((await drop(main.id)).status, 409);
    db.execute("UPDATE payment_sessions SET status = 'EXPIRED' WHERE store_id = ? AND status IN ('ACTIVE', 'PROCESSING', 'QUEUED', 'MANUAL_REVIEW')", [branch.id]);
    db.execute("UPDATE payment_sessions SET status = 'ACTIVE' WHERE order_id = 'ORDER-BRANCH'");
    assert.equal((await drop(branch.id)).body.code, 'PAYMENT_IN_PROGRESS');
    assert.equal((await admin('DELETE', `/admin/merchants/${shop.id}`)).body.code, 'PAYMENT_IN_PROGRESS');
    db.execute("UPDATE payment_sessions SET status = 'EXPIRED' WHERE merchant_id = ?", [shop.id]);
    assert.equal((await drop(branch.id)).status, 200);
    assert.equal((await pay('ORDER-GONE', branch.id)).status, 403);
    assert.equal((await admin('POST', `/admin/merchants/${shop.id}/stores`, { name: 'Branch One' })).status, 201);

    assert.equal((await owner('GET', '/merchant/integration')).body.merchantId, shop.id);
    assert.equal((await owner('POST', '/merchant/webhook', { webhookUrl: 'ftp://nope' })).status, 400);
    assert.equal((await owner('POST', '/merchant/webhook', { webhookUrl: 'https://shop.example/hook' })).status, 200);

    // Delete the user: login and key stop, history stays, the same details can be used again.
    assert.equal((await admin('DELETE', '/admin/merchants/00000000-0000-0000-0000-000000000001')).status, 409);
    assert.equal((await admin('DELETE', `/admin/merchants/${shop.id}`)).status, 200);
    assert.equal((await owner('GET', '/merchant/stores')).status, 401);
    assert.notEqual((await pay('ORDER-AFTER')).status, 201);
    assert.ok(db.queryOne('SELECT 1 FROM payment_sessions WHERE merchant_id = ?', [shop.id]));
    assert.equal((await admin('POST', '/admin/merchants', { businessName: 'Two Stores', contactEmail: 'owner@two.example', ownerPassword: 'OwnerPassword1!' })).status, 201);
  } finally {
    await api.close();
    db.close();
  }
});
