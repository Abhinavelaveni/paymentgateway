import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { Database, MerchantRepository, MerchantUserRepository } from '@youpi/db';
import { startServer as startPaymentApi } from '../../../apps/payment-api/src/index.js';
import { AndroidObserverDriver } from '../driver.js';
import { createAdminSession } from '../../payment-api/src/auth-guard.js';
import { PaymentStatus, resolveSecret } from '@youpi/common';

describe('Android Payment Observer Integration Tests', () => {
  let apiInstance;
  let driver;
  let testDb;
  let merchantUserRepo;
  let merchantUser;

  before(async () => {
    testDb = new Database({ inMemory: true });
    apiInstance = await startPaymentApi(6217, testDb);
    const merchant = new MerchantRepository(testDb).getDefault();
    merchantUserRepo = new MerchantUserRepository(testDb);
    merchantUser = merchantUserRepo.create({
      merchantId: merchant.id,
      name: 'Observer Owner',
      email: 'observer-owner@example.test',
      password: 'secure-observer-password',
      role: 'OWNER'
    });
    driver = new AndroidObserverDriver({
      apiBaseUrl: `http://localhost:${apiInstance.port}`,
      deviceName: 'Pixel 8 Pro Tester',
      deviceModel: 'Pixel 8 Pro'
    });
  });

  after(async () => {
    driver.stopHeartbeat();
    await apiInstance.close();
    testDb.close();
  });

  test('rejects pairing with invalid enrollment token', async () => {
    await assert.rejects(
      () => driver.pair('invalid_token_123'),
      /Device pairing failed/
    );
  });

  test('successfully pairs Android device with valid enrollment token', async () => {
    const enrollmentSecret = resolveSecret('android_enrollment_secret', 'ANDROID_ENROLLMENT_SECRET');
    const pairResult = await driver.pair(enrollmentSecret);

    assert.ok(pairResult.paired);
    assert.ok(pairResult.deviceId);
    assert.ok(pairResult.signingKey);

    assert.equal(driver.deviceId, pairResult.deviceId);
    assert.equal(driver.signingKey, pairResult.signingKey);
  });

  test('sends heartbeat acknowledging liveness', async () => {
    const hbResult = await driver.sendHeartbeat();
    assert.equal(hbResult.status, 'HEARTBEAT_ACK');
    assert.ok(hbResult.timestamp);
  });

  test('account login enrolls a store-scoped device with a revocable token', async () => {
    const loginResponse = await fetch(`http://localhost:${apiInstance.port}/api/v1/merchant-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: merchantUser.email, password: 'secure-observer-password' })
    });
    assert.equal(loginResponse.status, 200);
    const login = await loginResponse.json();
    assert.equal(login.stores.length, 1);
    assert.equal(login.stores[0].merchantId, merchantUser.merchantId);

    const registration = await fetch(`http://localhost:${apiInstance.port}/api/v1/merchant/devices/register`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storeId: login.stores[0].id,
        deviceName: 'Pixel observer',
        deviceModel: 'Pixel 8'
      })
    });
    assert.equal(registration.status, 201);
    const result = await registration.json();
    const storedDevice = testDb.queryOne('SELECT * FROM android_devices WHERE id = ?', [result.device.id]);
    assert.equal(storedDevice.store_id, login.stores[0].id);
    assert.equal(storedDevice.registered_by_user_id, merchantUser.id);
    assert.notEqual(storedDevice.device_token_hash, result.deviceToken);

    const heartbeat = await fetch(`http://localhost:${apiInstance.port}/api/v1/pollers/android/heartbeat`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${result.deviceToken}`,
        'X-Device-Id': result.device.id,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ deviceId: result.device.id })
    });
    assert.equal(heartbeat.status, 200);

    merchantUserRepo.changePassword(merchantUser.id, 'new-secure-observer-password');
    const revokedHeartbeat = await fetch(`http://localhost:${apiInstance.port}/api/v1/pollers/android/heartbeat`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${result.deviceToken}`,
        'X-Device-Id': result.device.id,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ deviceId: result.device.id })
    });
    assert.equal(revokedHeartbeat.status, 403);
  });

  test('merchant device listing is store-scoped and removal revokes the device token', async () => {
    const user = merchantUserRepo.create({
      merchantId: merchantUser.merchantId,
      name: 'Observer Manager',
      email: 'observer-manager@example.test',
      password: 'secure-observer-password',
      role: 'OWNER'
    });
    const loginResponse = await fetch(`http://localhost:${apiInstance.port}/api/v1/merchant-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: 'secure-observer-password' })
    });
    const login = await loginResponse.json();
    const registrationResponse = await fetch(`http://localhost:${apiInstance.port}/api/v1/merchant/devices/register`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storeId: login.stores[0].id,
        deviceName: 'Managed observer',
        deviceModel: 'Pixel'
      })
    });
    const registration = await registrationResponse.json();

    const listResponse = await fetch(
      `http://localhost:${apiInstance.port}/api/v1/merchant/devices?storeId=${login.stores[0].id}`,
      { headers: { Authorization: `Bearer ${login.token}` } }
    );
    assert.equal(listResponse.status, 200);
    const listed = await listResponse.json();
    const device = listed.devices.find((item) => item.id === registration.device.id);
    assert.equal(device.status, 'ONLINE');
    assert.equal(device.deviceToken, undefined);
    assert.equal(device.signingKey, undefined);

    const removalResponse = await fetch(
      `http://localhost:${apiInstance.port}/api/v1/merchant/devices/${registration.device.id}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${login.token}` } }
    );
    assert.equal(removalResponse.status, 200);

    const heartbeatResponse = await fetch(`http://localhost:${apiInstance.port}/api/v1/pollers/android/heartbeat`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${registration.deviceToken}`,
        'X-Device-Id': registration.device.id,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ deviceId: registration.device.id })
    });
    assert.equal(heartbeatResponse.status, 403);
  });

  test('admin unpair removes the device from the paired list', async () => {
    const id = 'unpair-regression-device';
    const merchantId = '00000000-0000-0000-0000-000000000001';
    testDb.execute(
      "INSERT INTO android_devices (id, merchant_id, device_name, signing_key_hash, is_active, created_at) VALUES (?, ?, 'Old phone', 'x', 1, datetime('now'))",
      [id, merchantId]
    );
    const url = `http://localhost:${apiInstance.port}/api/v1/admin/sms-gateway/devices`;
    const headers = { Authorization: `Bearer ${createAdminSession().token}` };
    const listed = async () => (await (await fetch(url, { headers })).json()).devices.some((d) => d.id === id);

    assert.equal(await listed(), true);
    assert.equal((await fetch(`${url}/${id}`, { method: 'DELETE', headers })).status, 200);
    assert.equal(await listed(), false);
  });

  test('rejects observation with expired/drifted timestamp (Replay Protection)', async () => {
    // Timestamp 2 minutes in the past (> 60s drift)
    const oldTimestamp = Date.now() - 120000;
    const res = await driver.submitObservation({
      amount: '200.00',
      timestampOverride: oldTimestamp
    });

    assert.equal(res.status, 401);
    assert.ok(res.body.error.includes('validity window'));
  });

  test('submits valid HMAC-signed observation and confirms payment in Payment API', async () => {
    // 1. Create and activate a payment session for ₹350
    const session = apiInstance.app.context.sessionRepo.create({
      merchantId: '00000000-0000-0000-0000-000000000001',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      orderId: 'ANDR-ORD-350',
      amountPaise: 35000n
    });

    apiInstance.app.context.queueEngine.enqueueOrActivate(session.id, '00000000-0000-0000-0000-000000000002');
    apiInstance.app.context.timingEngine.handlePaymentDone(session.id);

    // 2. Android observer submits observation for ₹350
    const res = await driver.submitObservation({
      amount: '350.00',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      utr: 'UTR-ANDR-9876',
      senderVpa: 'customer@paytm',
      notificationText: 'Payment of ₹350 received from customer@paytm on PhonePe'
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.accepted, true);
    assert.equal(res.body.attribution.attributed, true);
    assert.equal(res.body.attribution.paymentSessionId, session.id);
    assert.equal(res.body.attribution.outcomeStatus, PaymentStatus.OBSERVED_SUCCESS);

    // 3. Verify session in DB updated to SUCCESS
    const updated = apiInstance.app.context.sessionRepo.findById(session.id);
    assert.equal(updated.status, PaymentStatus.OBSERVED_SUCCESS);
  });

  test('Issue #61: rejects notification observation when rawNotification has missing or empty package', async () => {
    const resWithoutPkg = await driver.submitObservation({
      amount: '100.00',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      utr: 'UTR-MISSING-PKG',
      notificationText: 'Payment of ₹100 received from user@bank on UPI',
      package: ''
    });

    assert.equal(resWithoutPkg.status, 400);
    assert.match(resWithoutPkg.body.error, /must specify a valid package name/);
  });

  test('Issue #61: rejects notification observation from untrusted/unallowed package name', async () => {
    const resUntrusted = await driver.submitObservation({
      amount: '100.00',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      utr: 'UTR-UNTRUSTED-PKG',
      notificationText: 'Payment of ₹100 received from fake@bank on FakeApp',
      package: 'com.attacker.fake.banking'
    });

    assert.equal(resUntrusted.status, 400);
    assert.match(resUntrusted.body.error, /Untrusted Android notification package/);
  });

  test('submits observation with clientMessageId and returns it in response', async () => {
    const clientMsgId = 'msg-uuid-999-client';
    const session = apiInstance.app.context.sessionRepo.create({
      merchantId: '00000000-0000-0000-0000-000000000001',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      orderId: 'ANDR-ORD-CLIENT-150',
      amountPaise: 15000n
    });
    apiInstance.app.context.queueEngine.enqueueOrActivate(session.id, '00000000-0000-0000-0000-000000000002');
    apiInstance.app.context.timingEngine.handlePaymentDone(session.id);

    const res = await driver.submitObservation({
      amount: '150.00',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      utr: 'UTR-MSG-112233',
      clientMessageId: clientMsgId,
      notificationText: 'Payment of ₹150 received via UPI'
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.accepted, true);
    assert.equal(res.body.clientMessageId, clientMsgId);
  });

  test('submits raw bank SMS with clientMessageId and processes through pipeline', async () => {
    const clientMsgId = 'sms-uuid-777-client';
    const session = apiInstance.app.context.sessionRepo.create({
      merchantId: '00000000-0000-0000-0000-000000000001',
      receivingAccountId: '00000000-0000-0000-0000-000000000002',
      orderId: 'ANDR-ORD-CLIENT-500',
      amountPaise: 50000n
    });
    apiInstance.app.context.queueEngine.enqueueOrActivate(session.id, '00000000-0000-0000-0000-000000000002');
    apiInstance.app.context.timingEngine.handlePaymentDone(session.id);

    const res = await driver.submitSms({
      sender: 'VK-HDFCBK',
      body: 'Dear Customer, INR 500.00 credited to your A/C ending 4321 via UPI Ref 999888777666 on 20-OCT-26.',
      clientMessageId: clientMsgId
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.accepted, true);
    assert.equal(res.body.clientMessageId, clientMsgId);
  });

  test('on-device bank SMS filter logic validates institutional senders and rejects personal numbers', () => {
    const INSTITUTIONAL_SENDER_PATTERN = /^(?:[A-Za-z]{2}-)?([A-Za-z0-9]{3,9})$/;
    const NUMERIC_PHONE_PATTERN = /^\+?[0-9]{7,15}$/;
    const CREDIT_KEYWORD_PATTERN = /(?:credited|received|deposit(?:ed)?|payment\s+received|transferred\s+to\s+your|has\s+transferred|deposited\s+in|cr\b|upi\s+credit)/i;
    const EXPLICIT_DEBIT_PATTERN = /(?:debited\b|spent\s+on|paid\s+to|withdrawn\s+from|dr\b|payment\s+sent)/i;

    // Test institutional senders
    assert.ok(INSTITUTIONAL_SENDER_PATTERN.test('VK-HDFCBK'));
    assert.ok(INSTITUTIONAL_SENDER_PATTERN.test('AD-SBIINB'));
    assert.ok(INSTITUTIONAL_SENDER_PATTERN.test('BZ-ICICIB'));
    assert.ok(INSTITUTIONAL_SENDER_PATTERN.test('VM-AXISBK'));
    assert.ok(INSTITUTIONAL_SENDER_PATTERN.test('HDFCBK'));

    // Test rejection of personal phone numbers
    assert.ok(NUMERIC_PHONE_PATTERN.test('+919876543210'));
    assert.ok(NUMERIC_PHONE_PATTERN.test('9876543210'));
    assert.ok(NUMERIC_PHONE_PATTERN.test('+14155552671'));

    // Test credit vs debit intent
    const creditSms = 'INR 500.00 credited to your A/C ending 4321 via UPI';
    const debitSms = 'INR 500.00 debited from your A/C ending 4321 towards Amazon';
    assert.ok(CREDIT_KEYWORD_PATTERN.test(creditSms));
    assert.ok(EXPLICIT_DEBIT_PATTERN.test(debitSms));
  });
  test('Paytm credit notification (real format, no UTR) is accepted and matched by exact amount', async () => {
    const accountId = '00000000-0000-0000-0000-000000000002';
    const session = apiInstance.app.context.sessionRepo.create({
      merchantId: '00000000-0000-0000-0000-000000000001',
      receivingAccountId: accountId,
      orderId: 'PAYTM-ORD-10018',
      amountPaise: 10018n
    });
    apiInstance.app.context.queueEngine.enqueueOrActivate(session.id, accountId);
    apiInstance.app.context.timingEngine.handlePaymentDone(session.id);

    const res = await driver.submitObservation({
      amount: '100.18',
      receivingAccountId: accountId,
      notificationTitle: 'Received ₹100.18 from Elaveni Abhinav',
      notificationText: 'Deposited in your State Bank Of India - 2508 on 27 October at 7:53 PM',
      package: 'net.one97.paytm'
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.accepted, true);
    assert.equal(res.body.attribution.attributed, true);
    assert.equal(res.body.attribution.paymentSessionId, session.id);
  });

  test('No-UTR relaxation is Paytm-only: the same notification from another trusted app is rejected', async () => {
    const accountId = '00000000-0000-0000-0000-000000000002';
    const session = apiInstance.app.context.sessionRepo.create({
      merchantId: '00000000-0000-0000-0000-000000000001',
      receivingAccountId: accountId,
      orderId: 'PHONEPE-ORD-10019',
      amountPaise: 10019n
    });
    apiInstance.app.context.queueEngine.enqueueOrActivate(session.id, accountId);
    apiInstance.app.context.timingEngine.handlePaymentDone(session.id);

    const res = await driver.submitObservation({
      amount: '100.19',
      receivingAccountId: accountId,
      notificationTitle: 'Received ₹100.19 from Someone',
      notificationText: 'Deposited in your State Bank Of India - 2508 on 27 October at 7:53 PM',
      package: 'com.phonepe.app'
    });

    assert.equal(res.status, 400);
    assert.equal(res.body.reason, 'MISSING_12_DIGIT_REFERENCE');
  });

  test('Android app is Paytm-only: listener gate and SMS switch are enforced in the Java source', () => {
    const dir = new URL('../app/src/main/java/com/youpi/observer/', import.meta.url);
    const read = f => readFileSync(new URL(f, dir), 'utf8');
    const policy = read('ObserverPolicy.java');
    const pattern = (name) => new RegExp(JSON.parse(policy.match(new RegExp(name + ' = Pattern\\.compile\\(("[^"]*")'))[1]), 'i');
    const isReceipt = (text) => pattern('RECEIVED').test(text) && !pattern('NOT_A_RECEIPT').test(text);
    assert.ok(isReceipt('Payment Received ₹350 from A Customer'));
    assert.ok(isReceipt('A Customer paid you ₹350'));
    for (const text of ['Money request received for ₹350', 'Cashback of ₹10 received', 'Payment of ₹350 failed, not received', '₹350 paid to A Shop', '₹900 settled to your bank']) {
      assert.ok(!isReceipt(text), text);
    }
    assert.match(read('PaymentNotificationListenerService.java'), /!ObserverPolicy\.isPaymentReceived\(/);

    assert.match(read('ObserverPolicy.java'), /PAYTM_PACKAGE\s*=\s*"net\.one97\.paytm"/);
    assert.match(read('ObserverPolicy.java'), /isSmsObservationEnabled\(\)\s*\{\s*return false;/);
    assert.match(read('PaymentNotificationListenerService.java'), /!ObserverPolicy\.isObservedPackage\(pkgName\)/);
    assert.match(read('SmsReceiver.java'), /!ObserverPolicy\.isSmsObservationEnabled\(\)/);
  });

  test('local LAN API default is permitted by Android network security config', () => {
    const apiClient = readFileSync(
      new URL('../app/src/main/java/com/youpi/observer/ApiClient.java', import.meta.url),
      'utf8'
    );
    const networkConfig = readFileSync(
      new URL('../app/src/main/res/xml/network_security_config.xml', import.meta.url),
      'utf8'
    );
    assert.match(apiClient, /DEFAULT_API_URL\s*=\s*"http:\/\/192\.168\.0\.233:6100"/);
    assert.match(networkConfig, /<domain includeSubdomains="false">192\.168\.0\.233<\/domain>/);
  });
  test('two stores: one payment confirms one order, and a shared UPI ID goes to manual review', async () => {
    const { sessionRepo, queueEngine, timingEngine, storeRepo } = apiInstance.app.context;
    const merchantId = '00000000-0000-0000-0000-000000000001';
    const mainAccount = '00000000-0000-0000-0000-000000000002';
    const reset = () => {
      testDb.execute("UPDATE payment_sessions SET status = 'EXPIRED' WHERE status IN ('ACTIVE', 'PROCESSING', 'QUEUED')");
      testDb.execute('UPDATE payment_receiving_accounts SET is_slot_busy = 0, current_active_session_id = NULL');
    };
    const second = storeRepo.create({ merchantId, name: 'Second', slug: 'second' });
    const secondAccount = crypto.randomUUID();
    const now = new Date().toISOString();
    testDb.execute('INSERT INTO payment_receiving_accounts (id, merchant_id, store_id, upi_id, payee_name, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
      [secondAccount, merchantId, second.id, 'second@paytm', 'Second', now, now]);
    const order = (orderId, accountId, amountPaise) => {
      const session = sessionRepo.create({ merchantId, receivingAccountId: accountId, orderId, amountPaise });
      queueEngine.enqueueOrActivate(session.id, accountId);
      timingEngine.handlePaymentDone(session.id);
      return session.id;
    };
    const statusOf = (id) => sessionRepo.findById(id).status;
    const notify = (receivingAccountId, rupees, payer) => driver.submitObservation({
      amount: rupees, receivingAccountId, package: 'net.one97.paytm',
      notificationTitle: `Received ₹${rupees} from ${payer}`, notificationText: 'Deposited in your State Bank Of India - 2508'
    });

    reset();
    const a = order('TWO-A', mainAccount, 71100n);
    const b = order('TWO-B', secondAccount, 71100n);
    assert.equal((await notify(mainAccount, '711.00', 'Customer One')).status, 200);
    assert.equal((await notify(secondAccount, '711.00', 'Customer One')).status, 400);
    assert.equal(statusOf(a), PaymentStatus.OBSERVED_SUCCESS);
    assert.notEqual(statusOf(b), PaymentStatus.OBSERVED_SUCCESS);

    // A different customer paying the same amount at the same store, straight after.
    const next = order('TWO-A-NEXT', mainAccount, 71100n);
    assert.equal((await notify(mainAccount, '711.00', 'Customer Two')).status, 200);
    assert.equal(statusOf(next), PaymentStatus.OBSERVED_SUCCESS);

    reset();
    testDb.execute('UPDATE payment_receiving_accounts SET upi_id = (SELECT upi_id FROM payment_receiving_accounts WHERE id = ?) WHERE id = ?', [mainAccount, secondAccount]);
    const c = order('SHARED-A', mainAccount, 72200n);
    const d = order('SHARED-B', secondAccount, 72200n);
    assert.equal((await notify(mainAccount, '722.00', 'Customer Three')).status, 400);
    assert.equal(statusOf(c), PaymentStatus.MANUAL_REVIEW);
    assert.equal(statusOf(d), PaymentStatus.MANUAL_REVIEW);
  });

  test('a resent alert is counted once, and an old alert cannot pay a newer order', async () => {
    const accountId = '00000000-0000-0000-0000-000000000002';
    const newOrder = (orderId, amountPaise) => {
      const session = apiInstance.app.context.sessionRepo.create({
        merchantId: '00000000-0000-0000-0000-000000000001', receivingAccountId: accountId, orderId, amountPaise
      });
      apiInstance.app.context.queueEngine.enqueueOrActivate(session.id, accountId);
      apiInstance.app.context.timingEngine.handlePaymentDone(session.id);
      return session;
    };
    const send = async (body) => {
      const raw = JSON.stringify({ deviceId: driver.deviceId, receivingAccountId: accountId, ...body });
      const ts = String(Date.now());
      const res = await fetch(`http://localhost:${apiInstance.port}/api/v1/pollers/android/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json', 'X-Device-Id': driver.deviceId, 'X-Timestamp': ts,
          'X-Signature': crypto.createHmac('sha256', driver.signingKey).update(`${raw}:${ts}`).digest('hex')
        },
        body: raw
      });
      return { status: res.status, body: await res.json() };
    };
    const alert = (id, rupees, ageMs) => ({
      clientMessageId: id, ageMs, amount: rupees,
      rawNotification: { package: 'net.one97.paytm', title: `Received ₹${rupees} from A Customer`, text: 'Deposited in your State Bank Of India - 2508' }
    });

    // Earlier tests leave orders in the queue; start from an empty one.
    testDb.execute("UPDATE payment_sessions SET status = 'EXPIRED' WHERE status IN ('ACTIVE', 'PROCESSING', 'QUEUED')");
    testDb.execute('UPDATE payment_receiving_accounts SET is_slot_busy = 0, current_active_session_id = NULL');
    const late = newOrder('RETRY-LATE', 61100n);
    const stale = await send(alert('retry-old', '611.00', 3600000));
    assert.equal(stale.status, 400);
    assert.notEqual(apiInstance.app.context.sessionRepo.findById(late.id).status, PaymentStatus.OBSERVED_SUCCESS);

    const first = await send(alert('retry-new', '611.00', 5));
    assert.equal(first.status, 200);
    const next = newOrder('RETRY-NEXT', 61100n);
    const again = await send(alert('retry-new', '611.00', 10));
    assert.equal(again.status, 200);
    assert.equal(again.body.duplicate, true);
    assert.notEqual(apiInstance.app.context.sessionRepo.findById(next.id).status, PaymentStatus.OBSERVED_SUCCESS);
  });

});
