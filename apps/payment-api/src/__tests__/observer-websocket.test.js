import '../../../../scripts/test-support.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { HttpServer } from '../server.js';
import { WebSocket } from 'ws';
import { Database } from '@HPG/db';
import { generateHmac } from '@HPG/common';
import { startServer as startPaymentApi } from '../index.js';

describe('Observer WebSocket tunnel', () => {
  let api;
  let db;
  let ws;
  const deviceId = 'test-ws-device-1';
  const signingKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  let nextId = 0;
  const waiting = new Map();

  before(async () => {
    db = new Database({ inMemory: true });
    api = await startPaymentApi(6348, db);
    db.execute(`
      INSERT OR REPLACE INTO android_devices (id, merchant_id, device_name, device_model, signing_key_hash, is_active, last_heartbeat_at, created_at)
      VALUES (?, '00000000-0000-0000-0000-000000000001', 'WS Device', 'Test', ?, 1, '2000-01-01T00:00:00.000Z', datetime('now'))
    `, [deviceId, signingKey]);
    ws = new WebSocket(`ws://localhost:${api.port}/api/v1/observers/ws`);
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      waiting.get(msg.id)?.(msg);
    });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  });

  after(async () => {
    ws.close();
    await api.close();
    db.close();
  });

  const call = (path, body, headers = {}) => new Promise((resolve) => {
    const id = String(++nextId);
    waiting.set(id, resolve);
    ws.send(JSON.stringify({ id, path, headers, body }));
  });

  test('a heartbeat over the socket reaches the real route and marks the phone live', async () => {
    const out = await call('/api/v1/pollers/android/heartbeat', JSON.stringify({ deviceId }), { 'x-device-id': deviceId });
    assert.equal(out.status, 200);
    assert.equal(JSON.parse(out.body).status, 'HEARTBEAT_ACK');
    assert.notEqual(db.queryOne('SELECT last_heartbeat_at AS t FROM android_devices WHERE id = ?', [deviceId]).t, '2000-01-01T00:00:00.000Z');
  });

  test('a signed alert gets the same checks as over HTTP', async () => {
    const body = JSON.stringify({
      deviceId, amount: '500.00', amountPaise: '50000', observedAt: new Date().toISOString(),
      rawNotification: { title: 'Payment Received', text: 'Rs 500', package: 'com.malicious.fake.bank' }
    });
    const ts = Date.now().toString();
    const headers = { 'x-device-id': deviceId, 'x-timestamp': ts, 'x-signature': generateHmac(`${body}:${ts}`, signingKey) };
    const good = await call('/api/v1/pollers/android/events', body, headers);
    assert.equal(good.status, 400);
    assert.match(good.body, /Untrusted Android notification package/);

    const bad = await call('/api/v1/pollers/android/events', body, { ...headers, 'x-signature': 'f'.repeat(64) });
    assert.equal(bad.status, 401);
  });

  test('routes outside the observer allowlist are refused', async () => {
    const out = await call('/api/v1/merchant/dashboard', '{}');
    assert.equal(out.status, 400);
  });

  test('pongs alone stop counting a minute after the last app heartbeat', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const fake = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send() {}, ping() {}, terminate() {} });
    const server = new HttpServer();
    let alive = 0;
    server.onObserverAlive = () => alive++;
    server.dispatch = async () => ({ status: 200, body: '{}' });
    server.serveObserverSocket(fake, {});
    fake.emit('message', JSON.stringify({ id: '1', path: '/api/v1/pollers/android/heartbeat', headers: { 'x-device-id': 'd' }, body: '{}' }));
    await new Promise((r) => setImmediate(r));
    fake.emit('pong');
    t.mock.timers.tick(61_000);
    fake.emit('pong');
    assert.equal(alive, 1);
    fake.emit('close');
  });

  test('closing the socket takes the phone offline at once', async () => {
    ws.close();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(db.queryOne('SELECT last_heartbeat_at AS t FROM android_devices WHERE id = ?', [deviceId]).t, null);
  });
});
