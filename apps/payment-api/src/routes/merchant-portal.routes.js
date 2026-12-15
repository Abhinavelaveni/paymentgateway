import crypto from 'node:crypto';
import { parseImageDataUrl } from '../image-upload.js';
import { isValidEmail, isValidVpa, toRupeesString, validateOutboundWebhookUrl } from '@HPG/common';
import { HttpServer } from '../server.js';
import { observerOnlineWindowSeconds } from './checkout.routes.js';

function bearer(req) {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers?.authorization || '');
  return match ? match[1].trim() : '';
}

function publicUser(user) {
  return { id: user.id, merchantId: user.merchantId, name: user.name, email: user.email, role: user.role, mustChangePassword: Boolean(user.mustChangePassword) };
}

function accessibleStore(req, ctx, requestedStoreId = '') {
  const user = req.merchantAuth.user;
  const stores = ctx.storeRepo.findAccessible(user.merchantId, user.id, user.role);
  const store = requestedStoreId
    ? stores.find((candidate) => candidate.id === requestedStoreId)
    : stores[0];
  return store || null;
}

function paymentSummary(session) {
  return {
    paymentId: session.id,
    orderId: session.orderId,
    amount: toRupeesString(session.amountPaise),
    amountPaise: String(session.amountPaise),
    currency: session.currency,
    status: session.status,
    method: session.method,
    createdAt: session.createdAt,
    completedAt: session.completedAt || null
  };
}

// Money actually received. COD is only an order placement, so it never counts.
const RECEIVED = "status IN ('SUCCESS', 'OBSERVED_SUCCESS', 'RECONCILED') AND method != 'COD'";
const IST_MS = 5.5 * 60 * 60 * 1000;

/** Start of an IST calendar day ('YYYY-MM-DD') as a UTC ISO string, or undefined if invalid. */
function istDayStart(day, addDays = 0) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return undefined;
  const utc = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(utc) ? undefined : new Date(utc - IST_MS + addDays * 86400000).toISOString();
}

function listFilters(query) {
  return {
    status: String(query.status || '').trim().toUpperCase() || undefined,
    search: String(query.search || '').trim().slice(0, 100) || undefined,
    from: istDayStart(query.from),
    to: istDayStart(query.to, 1)
  };
}

function receivedSummary(db, merchantId, storeId) {
  const today = new Date(Date.now() + IST_MS).toISOString().slice(0, 10);
  const since = [istDayStart(today), istDayStart(today, -6), istDayStart(`${today.slice(0, 8)}01`), ''];
  const [day, week, month, all] = since.map((from) => {
    const row = db.queryOne(`SELECT COUNT(*) AS count, COALESCE(SUM(amount_paise), 0) AS paise FROM payment_sessions
      WHERE merchant_id = ? AND store_id = ? AND ${RECEIVED} AND COALESCE(completed_at, updated_at) >= ?`, [merchantId, storeId, from]);
    return { count: Number(row.count), amount: toRupeesString(BigInt(row.paise)) };
  });
  const open = db.queryOne(`SELECT
      COALESCE(SUM(status = 'MANUAL_REVIEW'), 0) AS review,
      COALESCE(SUM(status IN ('ACTIVE', 'PROCESSING', 'QUEUED')), 0) AS pending
    FROM payment_sessions WHERE merchant_id = ? AND store_id = ?`, [merchantId, storeId]);
  return { today: day, week, month, all, needsReview: Number(open.review), pending: Number(open.pending) };
}

/** paymentSummary plus the bank reference and payer the observer saw, for reconciliation. */
function withBankDetails(db, sessions) {
  return sessions.map((session) => {
    const seen = db.queryOne('SELECT bank_reference_number, sender_vpa FROM payment_observations WHERE attributed_payment_id = ? LIMIT 1', [session.id]);
    const screenshot = db.queryOne('SELECT 1 AS found FROM payment_screenshots WHERE payment_session_id = ?', [session.id]);
    return { ...paymentSummary(session), utr: seen?.bank_reference_number || null, payerVpa: seen?.sender_vpa || null, hasScreenshot: Boolean(screenshot) };
  });
}

function csvCell(value) {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 8;

function loginThrottleKey(req, email) {
  const address = req.socket?.remoteAddress || 'unknown';
  return `${address}:${String(email || '').trim().toLowerCase()}`;
}

function isThrottled(key) {
  const now = Date.now();
  for (const [attemptKey, attempt] of loginAttempts) if (attempt.expiresAt <= now) loginAttempts.delete(attemptKey);
  return (loginAttempts.get(key)?.count || 0) >= MAX_LOGIN_ATTEMPTS;
}

function recordFailure(key) {
  const current = loginAttempts.get(key);
  loginAttempts.set(key, { count: (current?.count || 0) + 1, expiresAt: current?.expiresAt || Date.now() + LOGIN_WINDOW_MS });
}

export function registerMerchantPortalRoutes(server, ctx) {
  server.post('/api/v1/merchant-auth/login', async (req, res) => {
    const body = await HttpServer.parseBody(req);
    const key = loginThrottleKey(req, body.email);
    if (isThrottled(key)) {
      HttpServer.json(res, 429, { error: 'Too many sign-in attempts. Try again in 15 minutes.', code: 'LOGIN_RATE_LIMITED' });
      return;
    }
    const user = ctx.merchantUserRepo.verifyCredentials(body.email, body.password);
    if (!user) {
      recordFailure(key);
      HttpServer.json(res, 401, { error: 'Email or password is incorrect.', code: 'INVALID_CREDENTIALS' });
      return;
    }
    loginAttempts.delete(key);
    const session = ctx.merchantUserRepo.createSession(user.id);
    const merchant = ctx.merchantRepo.findById(user.merchantId);
    HttpServer.json(res, 200, {
      token: session.token,
      expiresAt: session.expiresAt,
      user: publicUser(user),
      merchant: merchant ? { id: merchant.id, businessName: merchant.businessName, slug: merchant.slug } : null,
      stores: ctx.storeRepo.findAccessible(user.merchantId, user.id, user.role)
    });
  });

  server.get('/api/v1/merchant-auth/me', async (req, res) => {
    HttpServer.json(res, 200, { user: publicUser(req.merchantAuth.user), merchant: req.merchantAuth.merchant });
  });

  server.get('/api/v1/merchant/stores', async (req, res) => {
    const user = req.merchantAuth.user;
    const stores = ctx.storeRepo.findAccessible(user.merchantId, user.id, user.role).map((store) => {
      const account = ctx.accountRepo.findActiveForMerchant(user.merchantId, store.id);
      return { ...store, upiId: account?.upiId || '', payeeName: account?.payeeName || '' };
    });
    HttpServer.json(res, 200, { stores });
  });

  // Owner-only payment settings.
  const ownerMerchant = (req, res) => {
    if (req.merchantAuth.user.role !== 'OWNER') {
      HttpServer.json(res, 403, { error: 'Only a merchant owner can change payment settings.', code: 'OWNER_REQUIRED' });
      return null;
    }
    return ctx.merchantRepo.findById(req.merchantAuth.user.merchantId);
  };
  const auditOwner = (req, entry) => ctx.auditRepo?.log({ merchantId: req.merchantAuth.user.merchantId, actorType: 'MERCHANT_USER', actorId: req.merchantAuth.user.id, ...entry });

  // Redirects money, so a stolen session alone is not enough: the owner re-enters their password.
  const passwordConfirmed = (res, user, password) => {
    const key = `upi:${user.id}`;
    if (isThrottled(key)) {
      HttpServer.json(res, 429, { error: 'Too many wrong passwords. Try again in 15 minutes.' });
      return false;
    }
    if (!ctx.merchantUserRepo.verifyCredentials(user.email, String(password || ''))) {
      recordFailure(key);
      // 403, not 401: the session is fine, only the confirmation password is wrong.
      HttpServer.json(res, 403, { error: 'Password is incorrect.', code: 'INVALID_CURRENT_PASSWORD' });
      return false;
    }
    return true;
  };

  // An empty image removes the wallet QR.
  server.post('/api/v1/merchant/stores/:storeId/wallet-qr', async (req, res, params) => {
    if (!ownerMerchant(req, res)) return;
    const user = req.merchantAuth.user;
    const store = accessibleStore(req, ctx, params.storeId);
    if (!store) {
      HttpServer.json(res, 404, { error: 'Store not found.' });
      return;
    }
    const body = await HttpServer.parseBody(req);
    const label = String(body.label || '').trim().slice(0, 40) || 'Wallet';
    const image = body.image ? parseImageDataUrl(body.image) : null;
    if (body.image && !image) {
      HttpServer.json(res, 400, { error: 'Upload a JPEG or PNG image of your wallet QR under 1.5 MB.' });
      return;
    }
    if (!passwordConfirmed(res, user, body.currentPassword)) return;
    if (image) {
      ctx.db.execute('INSERT OR REPLACE INTO store_wallet_qrs (store_id, label, mime, image_base64) VALUES (?, ?, ?, ?)', [store.id, label, image.mime, image.base64]);
    } else {
      ctx.db.execute('DELETE FROM store_wallet_qrs WHERE store_id = ?', [store.id]);
    }
    auditOwner(req, { storeId: store.id, entityType: 'STORE', entityId: store.id, action: image ? 'WALLET_QR_SET' : 'WALLET_QR_REMOVED', details: { label } });
    HttpServer.json(res, 200, { storeId: store.id, walletLabel: image ? label : null });
  });

  server.post('/api/v1/merchant/stores/:storeId/upi', async (req, res, params) => {
    if (!ownerMerchant(req, res)) return;
    const user = req.merchantAuth.user;
    const store = accessibleStore(req, ctx, params.storeId);
    if (!store) {
      HttpServer.json(res, 404, { error: 'Store not found.' });
      return;
    }
    const body = await HttpServer.parseBody(req);
    const upiId = String(body.upiId || '').trim();
    if (!isValidVpa(upiId)) {
      HttpServer.json(res, 400, { error: 'Enter a valid UPI ID that ends in a bank handle, for example name@okaxis or name@ybl. Email addresses are not UPI IDs.' });
      return;
    }
    if (!passwordConfirmed(res, user, body.currentPassword)) return;
    const current = ctx.accountRepo.findActiveForMerchant(user.merchantId, store.id);
    if (current && ctx.db.queryOne("SELECT 1 FROM payment_sessions WHERE receiving_account_id = ? AND status IN ('ACTIVE', 'PROCESSING') LIMIT 1", [current.id])) {
      HttpServer.json(res, 409, { error: 'A payment is in progress on this store. Try again in a few minutes.', code: 'PAYMENT_IN_PROGRESS' });
      return;
    }
    const payeeName = String(body.payeeName || '').trim().slice(0, 100) || current?.payeeName || store.name;
    const account = ctx.accountRepo.upsertActiveForMerchant(user.merchantId, upiId, payeeName, true, store.id);
    auditOwner(req, { storeId: store.id, entityType: 'PAYMENT_RECEIVING_ACCOUNT', entityId: account.id, action: 'RECEIVING_UPI_SET', details: { upiId, previousUpiId: current?.upiId || null } });
    HttpServer.json(res, 200, { storeId: store.id, upiId: account.upiId, payeeName: account.payeeName });
  });

  server.get('/api/v1/merchant/integration', async (req, res) => {
    const merchant = ownerMerchant(req, res);
    if (!merchant) return;
    HttpServer.json(res, 200, { merchantId: merchant.id, webhookUrl: merchant.webhookUrl || '', webhookSecret: merchant.webhookSecret || '' });
  });

  server.post('/api/v1/merchant/webhook', async (req, res) => {
    const merchant = ownerMerchant(req, res);
    if (!merchant) return;
    const webhookUrl = String((await HttpServer.parseBody(req)).webhookUrl || '').trim();
    if (webhookUrl) {
      const check = validateOutboundWebhookUrl(webhookUrl);
      if (!check.valid) {
        HttpServer.json(res, 400, { error: check.error });
        return;
      }
    }
    ctx.merchantRepo.update(merchant.id, { webhookUrl: webhookUrl || null });
    auditOwner(req, { entityType: 'merchant', entityId: merchant.id, action: 'WEBHOOK_URL_CHANGED', details: { webhookUrl } });
    HttpServer.json(res, 200, { webhookUrl });
  });

  server.post('/api/v1/merchant/stores', async (req, res) => {
    if (req.merchantAuth.user.role !== 'OWNER') {
      HttpServer.json(res, 403, { error: 'Only a merchant owner can create stores.', code: 'OWNER_REQUIRED' });
      return;
    }
    const body = await HttpServer.parseBody(req);
    if (!String(body.name || '').trim() || !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(String(body.slug || '').trim().toLowerCase())) {
      HttpServer.json(res, 400, { error: 'A store name and valid lowercase store slug are required.', code: 'INVALID_STORE' });
      return;
    }
    try {
      const store = ctx.storeRepo.create({
        merchantId: req.merchantAuth.user.merchantId,
        name: body.name,
        slug: body.slug
      });
      ctx.auditRepo?.log({
        merchantId: store.merchantId,
        storeId: store.id,
        entityType: 'store',
        entityId: store.id,
        action: 'CREATE',
        actorType: 'MERCHANT_USER',
        actorId: req.merchantAuth.user.id
      });
      HttpServer.json(res, 201, { store });
    } catch (err) {
      const conflict = /UNIQUE constraint failed/i.test(err.message);
      if (conflict) {
        HttpServer.json(res, 409, { error: 'That store slug is already in use for this merchant.', code: 'STORE_SLUG_TAKEN' });
        return;
      }
      if (err.code === 'STORE_LIMIT_REACHED' || err.code === 'MERCHANT_PLAN_UNAVAILABLE') {
        HttpServer.json(res, 409, { error: err.message, code: err.code });
        return;
      }
      throw err;
    }
  });

  server.get('/api/v1/merchant/devices', async (req, res) => {
    const user = req.merchantAuth.user;
    const store = accessibleStore(req, ctx, String(req.query.storeId || ''));
    if (!store) {
      HttpServer.json(res, 403, { error: 'Store is unavailable or you do not have access to it.', code: 'STORE_ACCESS_DENIED' });
      return;
    }
    const devices = ctx.db.query(`
      SELECT id, device_name, device_model, is_active, last_heartbeat_at, last_observation_at, created_at
      FROM android_devices
      WHERE merchant_id = ? AND store_id = ?
      ORDER BY created_at DESC
    `, [user.merchantId, store.id]).map((device) => {
      const lastSeen = device.last_heartbeat_at ? new Date(device.last_heartbeat_at) : null;
      const online = Boolean(device.is_active && lastSeen && Date.now() - lastSeen.getTime() <= observerOnlineWindowSeconds() * 1000);
      return {
        id: device.id,
        name: device.device_name,
        model: device.device_model,
        status: device.is_active ? (online ? 'ONLINE' : 'OFFLINE') : 'REVOKED',
        lastSeenAt: device.last_heartbeat_at,
        lastObservationAt: device.last_observation_at,
        createdAt: device.created_at
      };
    });
    HttpServer.json(res, 200, { storeId: store.id, devices });
  });

  server.post('/api/v1/merchant/devices/register', async (req, res) => {
    const body = await HttpServer.parseBody(req);
    const user = req.merchantAuth.user;
    const store = accessibleStore(req, ctx, String(body.storeId || ''));
    if (!store) {
      HttpServer.json(res, 403, { error: 'Store is unavailable or you do not have access to it.', code: 'STORE_ACCESS_DENIED' });
      return;
    }
    const deviceName = String(body.deviceName || '').trim().slice(0, 120);
    const deviceModel = String(body.deviceModel || '').trim().slice(0, 120);
    if (!deviceName || !deviceModel) {
      HttpServer.json(res, 400, { error: 'Device name and model are required.', code: 'INVALID_DEVICE' });
      return;
    }

    const plan = ctx.db.queryOne(`
      SELECT p.max_devices
      FROM merchants m JOIN merchant_plans p ON p.code = m.plan_code AND p.is_active = 1
      WHERE m.id = ? AND m.status = 'ACTIVE'
    `, [user.merchantId]);
    if (!plan) {
      HttpServer.json(res, 403, { error: 'The merchant plan is unavailable.', code: 'MERCHANT_PLAN_UNAVAILABLE' });
      return;
    }

    const id = crypto.randomUUID();
    const deviceToken = `yobs_${crypto.randomBytes(32).toString('base64url')}`;
    const deviceTokenHash = crypto.createHash('sha256').update(deviceToken).digest('hex');
    const signingKey = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();
    const limitError = ctx.db.transaction(() => {
      if (plan.max_devices !== null) {
        const activeCount = Number(ctx.db.queryOne(
          "SELECT COUNT(*) AS count FROM android_devices WHERE merchant_id = ? AND is_active = 1",
          [user.merchantId]
        )?.count || 0);
        if (activeCount >= Number(plan.max_devices)) return true;
      }
      ctx.db.execute(`
        INSERT INTO android_devices (
          id, merchant_id, store_id, registered_by_user_id, device_name, device_model,
          signing_key_hash, device_token_hash, is_active, last_heartbeat_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `, [id, user.merchantId, store.id, user.id, deviceName, deviceModel, signingKey, deviceTokenHash, now, now]);
      return false;
    });
    if (limitError) {
      HttpServer.json(res, 409, { error: 'The merchant device limit for its plan has been reached.', code: 'DEVICE_LIMIT_REACHED' });
      return;
    }
    ctx.auditRepo?.log({
      merchantId: user.merchantId,
      storeId: store.id,
      entityType: 'ANDROID_DEVICE',
      entityId: id,
      action: 'DEVICE_REGISTERED',
      actorType: 'MERCHANT_USER',
      actorId: user.id,
      details: { deviceName, deviceModel }
    });
    HttpServer.json(res, 201, {
      device: { id, merchantId: user.merchantId, storeId: store.id, name: deviceName, model: deviceModel },
      deviceToken,
      signingKey
    });
  });

  server.delete('/api/v1/merchant/devices/:id', async (req, res, params) => {
    const user = req.merchantAuth.user;
    const device = ctx.db.queryOne(
      'SELECT id, store_id FROM android_devices WHERE id = ? AND merchant_id = ?',
      [params.id, user.merchantId]
    );
    if (!device) {
      HttpServer.json(res, 404, { error: 'Device not found.' });
      return;
    }
    if (!ctx.storeRepo.canAccess(user.merchantId, user.id, user.role, device.store_id)) {
      HttpServer.json(res, 403, { error: 'You do not have access to this device’s store.', code: 'STORE_ACCESS_DENIED' });
      return;
    }
    ctx.db.execute(
      'UPDATE android_devices SET is_active = 0, revoked_at = ? WHERE id = ? AND merchant_id = ?',
      [new Date().toISOString(), device.id, user.merchantId]
    );
    ctx.auditRepo?.log({
      merchantId: user.merchantId,
      storeId: device.store_id,
      entityType: 'ANDROID_DEVICE',
      entityId: device.id,
      action: 'DEVICE_REVOKED',
      actorType: 'MERCHANT_USER',
      actorId: user.id
    });
    HttpServer.json(res, 200, { success: true, deviceId: device.id, status: 'REVOKED' });
  });

  server.post('/api/v1/merchant-auth/logout', async (req, res) => {
    ctx.merchantUserRepo.revokeSession(bearer(req));
    HttpServer.json(res, 200, { success: true });
  });

  server.post('/api/v1/merchant-auth/change-password', async (req, res) => {
    const body = await HttpServer.parseBody(req);
    const user = req.merchantAuth.user;
    if (!body.currentPassword || !ctx.merchantUserRepo.verifyCredentials(user.email, body.currentPassword)) {
      HttpServer.json(res, 401, { error: 'Current password is incorrect.', code: 'INVALID_CURRENT_PASSWORD' });
      return;
    }
    try {
      ctx.merchantUserRepo.changePassword(user.id, body.newPassword);
      const session = ctx.merchantUserRepo.createSession(user.id);
      HttpServer.json(res, 200, { success: true, token: session.token, expiresAt: session.expiresAt });
    } catch (err) {
      HttpServer.json(res, 400, { error: err.message });
    }
  });

  server.get('/api/v1/merchant/dashboard', async (req, res) => {
    const user = req.merchantAuth.user;
    const merchantId = user.merchantId;
    const store = accessibleStore(req, ctx, String(req.query.storeId || ''));
    if (!store) {
      HttpServer.json(res, 403, { error: 'Store is unavailable or you do not have access to it.', code: 'STORE_ACCESS_DENIED' });
      return;
    }
    const merchant = ctx.merchantRepo.findById(merchantId);
    const account = ctx.accountRepo.findActiveForMerchant(merchantId, store.id);
    const payments = withBankDetails(ctx.db, ctx.sessionRepo.findByMerchantStore(merchantId, store.id, {
      ...listFilters(req.query),
      limit: Math.min(Number(req.query.limit) || 50, 500)
    }));
    HttpServer.json(res, 200, {
      user: publicUser(user),
      store,
      merchant: merchant ? { id: merchant.id, businessName: merchant.businessName, slug: merchant.slug, contactEmail: merchant.contactEmail } : null,
      receivingAccount: account ? { upiId: account.upiId, payeeName: account.payeeName, isActive: account.isActive } : null,
      apiKeyConfigured: Boolean(merchant?.apiKeyHash),
      summary: receivedSummary(ctx.db, merchantId, store.id),
      payments
    });
  });

  server.get('/api/v1/merchant/transactions', async (req, res) => {
    const user = req.merchantAuth.user;
    const store = accessibleStore(req, ctx, String(req.query.storeId || ''));
    if (!store) {
      HttpServer.json(res, 403, { error: 'Store is unavailable or you do not have access to it.', code: 'STORE_ACCESS_DENIED' });
      return;
    }
    const rows = ctx.sessionRepo.findByMerchantStore(user.merchantId, store.id, {
      ...listFilters(req.query),
      limit: Math.min(Number(req.query.limit) || 100, 200),
      offset: Math.max(Number(req.query.offset) || 0, 0)
    });
    HttpServer.json(res, 200, { storeId: store.id, payments: withBankDetails(ctx.db, rows) });
  });

  // The payment, only if it belongs to a store this user can access.
  const ownPayment = (req, id) => {
    const session = ctx.sessionRepo.findById(id);
    return session && session.merchantId === req.merchantAuth.user.merchantId && session.storeId
      && accessibleStore(req, ctx, session.storeId) ? session : null;
  };

  // A store user's decision after checking the screenshot against their bank. Recorded in the audit log.
  server.post('/api/v1/merchant/payments/:id/review', async (req, res, params) => {
    const session = ownPayment(req, params.id);
    const body = await HttpServer.parseBody(req).catch(() => ({}));
    if (!session || !ctx.sessionRepo.hasScreenshot(params.id)) {
      HttpServer.json(res, 404, { error: 'Payment with a screenshot not found.' });
      return;
    }
    if (body.decision !== 'APPROVE' && body.decision !== 'REJECT') {
      HttpServer.json(res, 400, { error: "decision must be 'APPROVE' or 'REJECT'." });
      return;
    }
    if (session.status !== 'MANUAL_REVIEW') {
      HttpServer.json(res, 409, { error: `Only a payment waiting for review can be decided (status is '${session.status}').` });
      return;
    }
    const status = body.decision === 'APPROVE' ? 'RECONCILED' : 'FAILED';
    ctx.sessionRepo.transitionToTerminal(session.id, status);
    ctx.auditRepo.log({
      merchantId: session.merchantId,
      entityType: 'PAYMENT_SESSION',
      entityId: session.id,
      action: body.decision === 'APPROVE' ? 'SCREENSHOT_PAYMENT_APPROVED' : 'SCREENSHOT_PAYMENT_REJECTED',
      actorType: 'MERCHANT',
      actorId: req.merchantAuth.user.id,
      details: {}
    });
    ctx.eventEmitter.emit(body.decision === 'APPROVE' ? 'PAYMENT.RECONCILED' : 'PAYMENT.FAILED', {
      paymentId: session.id,
      orderId: session.orderId,
      merchantId: session.merchantId,
      amountPaise: session.amountPaise
    });
    HttpServer.json(res, 200, { paymentId: session.id, status });
  });

  server.get('/api/v1/merchant/payments/:id/screenshot', async (req, res, params) => {
    const session = ownPayment(req, params.id);
    const shot = session && ctx.db.queryOne('SELECT mime, image_base64 FROM payment_screenshots WHERE payment_session_id = ?', [session.id]);
    if (!shot) {
      HttpServer.json(res, 404, { error: 'Screenshot not found.' });
      return;
    }
    res.writeHead(200, { 'Content-Type': shot.mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(Buffer.from(shot.image_base64, 'base64'));
  });

  server.get('/api/v1/merchant/transactions/export.csv', async (req, res) => {
    const user = req.merchantAuth.user;
    const store = accessibleStore(req, ctx, String(req.query.storeId || ''));
    if (!store) {
      HttpServer.json(res, 403, { error: 'Store is unavailable or you do not have access to it.', code: 'STORE_ACCESS_DENIED' });
      return;
    }
    const filters = listFilters(req.query);
    let payments = [];
    let offset = 0;
    while (payments.length < 10000) {
      const page = ctx.sessionRepo.findByMerchantStore(user.merchantId, store.id, {
        ...filters,
        limit: 200,
        offset
      });
      payments.push(...page);
      if (page.length < 200) break;
      offset += page.length;
    }
    const lines = [
      ['paymentId', 'orderId', 'amountPaise', 'currency', 'status', 'method', 'createdAt', 'completedAt', 'utr', 'payerVpa'].join(','),
      ...withBankDetails(ctx.db, payments).map(({ utr, payerVpa }, index) => [payments[index], utr, payerVpa]).map(([payment, utr, payerVpa]) => [
        payment.id,
        payment.orderId,
        payment.amountPaise,
        payment.currency,
        payment.status,
        payment.method,
        payment.createdAt?.toISOString?.() || payment.createdAt,
        payment.completedAt?.toISOString?.() || payment.completedAt || '',
        utr,
        payerVpa
      ].map(csvCell).join(','))
    ];
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="transactions-${store.slug}.csv"`,
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(lines.join('\r\n'));
  });

  server.post('/api/v1/merchant/api-key/rotate', async (req, res) => {
    if (req.merchantAuth.user.role !== 'OWNER') {
      HttpServer.json(res, 403, { error: 'Only a merchant owner can rotate API keys.', code: 'OWNER_REQUIRED' });
      return;
    }
    const rotated = ctx.merchantRepo.rotateApiKey(req.merchantAuth.user.merchantId);
    if (!rotated) {
      HttpServer.json(res, 404, { error: 'Merchant not found.' });
      return;
    }
    HttpServer.json(res, 200, { apiKey: rotated.merchantKey, message: 'Copy this key now. It will not be shown again.' });
  });

  // Owners manage only the members of their own merchant. Owner accounts stay with the administrator.
  const memberAction = (action, run) => async (req, res, params) => {
    const actor = req.merchantAuth.user;
    if (actor.role !== 'OWNER') {
      HttpServer.json(res, 403, { error: 'Only a merchant owner can manage team members.', code: 'OWNER_REQUIRED' });
      return;
    }
    const user = ctx.merchantUserRepo.findById(params.id);
    if (!user || user.merchantId !== actor.merchantId || user.status === 'DELETED') {
      HttpServer.json(res, 404, { error: 'Team member not found.' });
      return;
    }
    if (user.role !== 'MEMBER') {
      HttpServer.json(res, 403, { error: 'Owner accounts are managed by the administrator.', code: 'MEMBER_REQUIRED' });
      return;
    }
    const result = run(user);
    ctx.auditRepo?.log({ merchantId: actor.merchantId, entityType: 'merchant_user', entityId: user.id, action, actorType: 'MERCHANT', details: { by: actor.id } });
    HttpServer.json(res, 200, { success: true, userId: user.id, ...result });
  };

  server.delete('/api/v1/merchant/users/:id', memberAction('SOFT_DELETE', (user) => {
    ctx.merchantUserRepo.delete(user.id);
    return { status: 'DELETED' };
  }));

  server.post('/api/v1/merchant/users/:id/disable', memberAction('DISABLED', (user) => {
    ctx.merchantUserRepo.disable(user.id);
    return { status: 'DISABLED' };
  }));

  server.post('/api/v1/merchant/users/:id/enable', memberAction('ENABLED', (user) => {
    ctx.merchantUserRepo.enable(user.id);
    return { status: 'ACTIVE' };
  }));

  server.post('/api/v1/merchant/users/:id/reset-password', memberAction('PASSWORD_RESET', (user) => {
    const temporaryPassword = crypto.randomBytes(24).toString('base64url');
    ctx.merchantUserRepo.setTemporaryPassword(user.id, temporaryPassword);
    return { temporaryPassword };
  }));

  server.get('/api/v1/merchant/users', async (req, res) => {
    const users = ctx.merchantUserRepo.findByMerchant(req.merchantAuth.user.merchantId).filter((user) => user.status !== 'DELETED').map((user) => ({
      id: user.id, name: user.name, email: user.email, role: user.role, status: user.status, lastLoginAt: user.lastLoginAt
    }));
    HttpServer.json(res, 200, { users });
  });

  server.post('/api/v1/merchant/users', async (req, res) => {
    if (req.merchantAuth.user.role !== 'OWNER') {
      HttpServer.json(res, 403, { error: 'Only a merchant owner can add team members.', code: 'OWNER_REQUIRED' });
      return;
    }
    const body = await HttpServer.parseBody(req);
    if (!body.name?.trim() || !isValidEmail(body.email)) {
      HttpServer.json(res, 400, { error: 'A user name and valid email are required.' });
      return;
    }
    const merchantId = req.merchantAuth.user.merchantId;
    const stores = ctx.storeRepo.findAccessible(merchantId, req.merchantAuth.user.id, 'OWNER');
    const requestedStoreIds = Array.isArray(body.storeIds)
      ? [...new Set(body.storeIds.map((id) => String(id)))]
      : [ctx.storeRepo.findDefaultForMerchant(merchantId)?.id].filter(Boolean);
    if (requestedStoreIds.some((storeId) => !stores.some((store) => store.id === storeId))) {
      HttpServer.json(res, 400, { error: 'One or more selected stores are unavailable.', code: 'INVALID_STORE_ACCESS' });
      return;
    }
    if (ctx.merchantUserRepo.findByEmail(body.email)) {
      HttpServer.json(res, 409, { error: 'A merchant user with this email already exists.', code: 'EMAIL_IN_USE' });
      return;
    }
    const temporaryPassword = crypto.randomBytes(24).toString('base64url');
    try {
      const user = ctx.merchantUserRepo.create({
        merchantId,
        name: body.name,
        email: body.email,
        password: temporaryPassword,
        role: 'MEMBER',
        mustChangePassword: true
      });
      for (const storeId of requestedStoreIds) ctx.storeRepo.grantUserAccess(merchantId, user.id, storeId);
      HttpServer.json(res, 201, { user: publicUser(user), temporaryPassword, message: 'Share the temporary password securely; it is shown once.' });
    } catch (err) {
      HttpServer.json(res, 409, { error: err.message });
    }
  });
}
