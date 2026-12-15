import '../../../../scripts/test-support.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Database } from '@HPG/db';
import { startServer as startPaymentApi } from '../index.js';
import { PaymentStatus } from '@HPG/common';

describe('Queued payments expire after the queue timeout', () => {
  let apiInstance;
  let testDb;

  before(async () => {
    testDb = new Database({ inMemory: true });
    apiInstance = await startPaymentApi(6347, testDb);
  });

  after(async () => {
    await apiInstance.close();
    testDb.close();
  });

  test('a payment queued longer than the timeout expires; the one in line and the live one are untouched', async () => {
    const { sessionRepo, accountRepo, queueEngine } = apiInstance.app.context;
    const merchantId = '00000000-0000-0000-0000-000000000001';
    const acc = accountRepo.create({
      merchantId,
      upiId: `queue-${crypto.randomUUID().slice(0, 8)}@okaxis`,
      payeeName: 'Queue Test',
      provider: 'AXIS_BANK'
    });
    const make = (n) => sessionRepo.create({
      merchantId,
      receivingAccountId: acc.id,
      orderId: `QT-${n}-${Date.now()}`,
      amountPaise: 10000n
    });

    const live = make(1);
    const stale = make(2);
    const fresh = make(3);
    assert.equal(queueEngine.enqueueOrActivate(live.id, acc.id).status, PaymentStatus.ACTIVE);
    assert.equal(queueEngine.enqueueOrActivate(stale.id, acc.id).status, PaymentStatus.QUEUED);
    assert.equal(queueEngine.enqueueOrActivate(fresh.id, acc.id).status, PaymentStatus.QUEUED);

    // Default timeout is 10 minutes; make `stale` 11 minutes old.
    testDb.execute('UPDATE payment_sessions SET created_at = ? WHERE id = ?', [new Date(Date.now() - 11 * 60000).toISOString(), stale.id]);

    await new Promise(r => setTimeout(r, 1600)); // the sweep runs every second

    assert.equal(sessionRepo.findById(stale.id).status, PaymentStatus.EXPIRED);
    assert.equal(sessionRepo.findById(fresh.id).status, PaymentStatus.QUEUED);
    assert.equal(sessionRepo.findById(live.id).status, PaymentStatus.ACTIVE);
    assert.equal(sessionRepo.findById(fresh.id).queuePosition, 1);
  });
});
