import crypto from 'node:crypto';
import { PaymentSessionRepository } from '@HPG/db';
import { generateHmac, toRupeesString, orderAmountPaise, validateOutboundWebhookUrl } from '@HPG/common';
import { toPublicOutcome, isDispatchableOutcome, isTerminalStatus, settlementStateFor } from './state-machine.js';

function isReceived(status, method) {
  return ['SUCCESS', 'OBSERVED_SUCCESS', 'RECONCILED'].includes(status) && method !== 'COD';
}

function paymentExplanation(payment, webhookConfigured, attemptSuccessful) {
  if (payment.status === 'MANUAL_REVIEW') return 'Waiting for review';
  if (!isReceived(payment.status, payment.method)) return 'Payment not confirmed yet';
  if (!webhookConfigured) return 'No webhook URL set';
  if (attemptSuccessful === false) return 'Delivery failed';
  return null;
}

export class WebhookEngine {
  /**
   * @param {{
   *   db: import('@HPG/db').Database,
   *   merchantRepo: import('@HPG/db').MerchantRepository,
   *   maxRetries?: number
   * }} options
   */
  constructor(options) {
    this.db = options.db;
    this.merchantRepo = options.merchantRepo;
    this.sessionRepo = options.sessionRepo || new PaymentSessionRepository(this.db);
    this.maxRetries = Math.max(2, Math.min(20, Number(options.maxRetries) || 5));
  }

  listDeliveries({ merchantId = '', storeId = '', limit = 500 } = {}) {
    const params = [];
    const filters = [];
    if (merchantId) {
      filters.push('ps.merchant_id = ?');
      params.push(merchantId);
    }
    if (storeId) {
      filters.push('ps.store_id = ?');
      params.push(storeId);
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    params.push(Math.max(1, Math.min(1000, Number(limit) || 500)));
    const rows = this.db.query(`
      SELECT ps.id AS payment_id, ps.merchant_id, ps.order_id, ps.status AS payment_status, ps.method,
             ps.store_id, ps.created_at AS payment_created_at,
             d.id AS delivery_id, d.event_type, d.created_at AS delivery_created_at,
             d.attempt_count, d.response_status AS last_status, d.is_successful AS last_success,
             a.attempt_number, a.attempted_at, a.response_status, a.response_error, a.is_successful,
             CASE WHEN m.webhook_url IS NULL OR m.webhook_url = '' THEN 0 ELSE 1 END AS webhook_configured
      FROM payment_sessions ps
      JOIN merchants m ON m.id = ps.merchant_id
      LEFT JOIN webhook_deliveries d ON d.payment_id = ps.id AND d.merchant_id = ps.merchant_id
      LEFT JOIN webhook_delivery_attempts a ON a.delivery_id = d.id
      ${where}
      ORDER BY COALESCE(a.attempted_at, d.created_at, ps.created_at) DESC
      LIMIT ?
    `, params);
    return rows.map((row) => {
      const state = row.is_successful == null ? row.last_success : row.is_successful;
      const successful = state == null ? null : Boolean(state);
      return {
        deliveryId: row.delivery_id || null,
        merchantId: row.merchant_id,
        paymentId: row.payment_id,
        orderId: row.order_id,
        storeId: row.store_id,
        event: row.event_type || null,
        time: row.attempted_at || row.delivery_created_at || row.payment_created_at,
        attemptNumber: row.attempt_number == null ? (row.delivery_id ? Number(row.attempt_count || 1) : null) : Number(row.attempt_number),
        httpStatus: row.response_status == null ? row.last_status : row.response_status,
        error: successful === false
          ? (row.response_error || (row.last_status ? `HTTP ${row.last_status}` : 'Delivery failed'))
          : null,
        deliveryState: successful === true ? 'DELIVERED' : successful === false ? 'FAILED' : 'NOT_SENT',
        paymentStatus: row.payment_status,
        explanation: paymentExplanation(
          { status: row.payment_status, method: row.method },
          Boolean(row.webhook_configured),
          successful
        )
      };
    });
  }

  /**
   * Builds the canonical webhook payload object for a payment session and outcome.
   * @param {string} publicOutcome
   * @param {any} session
   * @param {string} deliveryId
   * @param {number} timestampNum
   */
  _buildPayload(publicOutcome, session, deliveryId, timestampNum) {
    // Resolve UTR / bank reference number if attributed.
    // The bank reference (UTR/RRN) lives on the attributed observation, not on the
    // session row. Merchants need it to reconcile a webhook against their bank
    // statement, and it is part of the documented webhook contract.
    let utr = session.utr || session.bankReferenceNumber || session.bank_reference_number || '';
    const attributedObsId = session.attributedObservationId || session.attributed_observation_id;
    if (!utr && attributedObsId) {
      try {
        const obsRow = this.db.queryOne(
          'SELECT bank_reference_number FROM payment_observations WHERE id = ?',
          [attributedObsId]
        );
        if (obsRow?.bank_reference_number) utr = obsRow.bank_reference_number;
      } catch {}
    }

    const amountPaiseVal = session.amountPaise !== undefined ? session.amountPaise : session.amount_paise;
    const orderIdVal = session.orderId || session.order_id;
    const attemptIdVal = session.attemptId || session.attempt_id || session.id;
    const completedAtRaw = session.completedAt || session.completed_at;
    let metadataVal = session.metadata;
    if (typeof metadataVal === 'string') {
      try { metadataVal = JSON.parse(metadataVal); } catch { metadataVal = {}; }
    }

    return {
      event: publicOutcome,
      deliveryId,
      timestamp: timestampNum,
      paymentId: session.id,
      orderId: orderIdVal,
      attemptId: attemptIdVal,
      amount: toRupeesString(amountPaiseVal),
      amountPaise: Number(amountPaiseVal),
      orderAmount: toRupeesString(orderAmountPaise(session)),
      orderAmountPaise: Number(orderAmountPaise(session)),
      currency: session.currency || 'INR',
      method: session.method || 'UPI',
      utr: String(utr || ''),
      verificationTag: session.verificationTag || session.verification_tag || (session.method === 'COD' ? 'COD_ORDER_PLACED' : 'UNVERIFIED'),
      verificationLevel: session.verificationLevel != null ? Number(session.verificationLevel) : (session.verification_level != null ? Number(session.verification_level) : (session.method === 'COD' ? 1 : 0)),
      completedAt: completedAtRaw ? (typeof completedAtRaw.toISOString === 'function' ? completedAtRaw.toISOString() : String(completedAtRaw)) : new Date().toISOString(),
      metadata: metadataVal || {},
      settlementState: settlementStateFor(publicOutcome)
    };
  }

  /**
   * Formats and dispatches a signed webhook for a payment event.
   * Persists the pending delivery row in `webhook_deliveries` BEFORE making the outbound
   * HTTP call so that if the process crashes while the first delivery is in flight,
   * `retryPending()` will pick up and deliver the webhook upon restart.
   *
   * @param {string} event E.g. 'SUCCESS', 'FAILED', 'EXPIRED', 'CANCELLED'
   * @param {any} session The payment session entity
   * @returns {Promise<{ delivered: boolean, deliveryId: string, status?: number, error?: string }>}
   */
  async dispatch(event, session) {
    const merchantId = session.merchantId || session.merchant_id;
    const merchant = this.merchantRepo.findById(merchantId);
    if (!merchant || !merchant.webhookUrl) {
      return { delivered: false, deliveryId: '', error: 'No webhook URL configured for merchant.' };
    }

    const publicOutcome = isDispatchableOutcome(event) ? toPublicOutcome(event) : event;
    const nowIso = new Date().toISOString();

    // One durable delivery per payment/event, including duplicate or replayed in-process
    // events. SQLite serializes the final create-or-read in the transaction below.
    const prior = this.db.queryOne(
      'SELECT id, is_successful, response_status, response_body FROM webhook_deliveries WHERE payment_id = ? AND event_type = ? ORDER BY created_at DESC LIMIT 1',
      [session.id, publicOutcome]
    );
    if (prior) {
      return { delivered: Boolean(prior.is_successful), deliveryId: prior.id, status: prior.response_status, error: prior.is_successful ? undefined : prior.response_body };
    }

    // Terminal transitions already have a durable outbox entry. If configuration
    // is missing or unsafe, KEEP that entry instead of recording an irrecoverable
    // synthetic failure row; the operator can repair configuration and replay.
    const isOutboxed = Boolean(this.db.queryOne(
      'SELECT payment_id FROM payment_webhook_outbox WHERE payment_id = ?',
      [session.id]
    ));

    // Direct non-outboxed dispatches still write an auditable failure record.
    if (!merchant.webhookSecret) {
      if (isOutboxed) {
        return { delivered: false, deliveryId: '', status: 500, error: 'Merchant webhookSecret is not configured.' };
      }
      const deliveryId = crypto.randomUUID();
      this.db.execute(`
        INSERT INTO webhook_deliveries (
          id, merchant_id, payment_id, event_type, payload, endpoint_url,
          response_status, response_body, attempt_count, is_successful, next_retry_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 500, 'Merchant webhookSecret is not configured.', 1, 0, NULL, ?)
      `, [
        deliveryId,
        merchant.id,
        session.id,
        publicOutcome,
        JSON.stringify({ error: 'Missing webhookSecret', paymentId: session.id, orderId: session.orderId || session.order_id }),
        merchant.webhookUrl,
        nowIso
      ]);
      return { delivered: false, deliveryId, status: 500, error: 'Merchant webhookSecret is not configured.' };
    }

    // 2. Re-validate at dispatch time (SSRF guard)
    const endpointCheck = validateOutboundWebhookUrl(merchant.webhookUrl);
    if (!endpointCheck.valid) {
      if (isOutboxed) {
        return { delivered: false, deliveryId: '', status: 400, error: `Webhook delivery blocked: ${endpointCheck.error}` };
      }
      const deliveryId = crypto.randomUUID();
      this.db.execute(`
        INSERT INTO webhook_deliveries (
          id, merchant_id, payment_id, event_type, payload, endpoint_url,
          response_status, response_body, attempt_count, is_successful, next_retry_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 400, ?, 1, 0, NULL, ?)
      `, [
        deliveryId,
        merchant.id,
        session.id,
        publicOutcome,
        JSON.stringify({ error: 'SSRF blocked', paymentId: session.id, orderId: session.orderId || session.order_id }),
        merchant.webhookUrl,
        `Webhook delivery blocked: ${endpointCheck.error}`,
        nowIso
      ]);
      return { delivered: false, deliveryId, status: 400, error: `Webhook delivery blocked: ${endpointCheck.error}` };
    }

    // 3. Persist pending delivery row BEFORE outbound HTTP request (crash-safe write-ahead record).
    // Check if an unsent row already exists for this payment + event (e.g., created by recovery backfill).
    const existingPending = this.db.queryOne(`
      SELECT id, payload FROM webhook_deliveries
      WHERE payment_id = ? AND event_type = ? AND is_successful = 0
      ORDER BY created_at DESC LIMIT 1
    `, [session.id, publicOutcome]);

    let deliveryId;
    let timestamp;
    let payloadString;
    const inFlightLeaseIso = new Date(Date.now() + 15000).toISOString();

    if (existingPending && existingPending.payload) {
      deliveryId = existingPending.id;
      payloadString = existingPending.payload;
      let parsedTs = null;
      try {
        const parsed = JSON.parse(payloadString);
        if (parsed && parsed.timestamp != null) parsedTs = String(parsed.timestamp);
        if (parsed && parsed.deliveryId) deliveryId = String(parsed.deliveryId);
      } catch {}
      timestamp = parsedTs || Date.now().toString();
      this.db.execute(`
        UPDATE webhook_deliveries
        SET next_retry_at = ?, endpoint_url = ?
        WHERE id = ?
      `, [inFlightLeaseIso, merchant.webhookUrl, existingPending.id]);
    } else {
      deliveryId = crypto.randomUUID();
      const timestampNum = Date.now();
      timestamp = timestampNum.toString();
      const payloadObj = this._buildPayload(publicOutcome, session, deliveryId, timestampNum);
      payloadString = JSON.stringify(payloadObj);

    }

    const signature = generateHmac(payloadString, merchant.webhookSecret);
    const timestampedSignature = generateHmac(`${timestamp}.${payloadString}`, merchant.webhookSecret);

    const headers = {
      'Content-Type': 'application/json',
      'X-Gateway-Event': publicOutcome,
      'X-Gateway-Signature': `sha256=${signature}`,
      'X-Gateway-Signature-V2': `sha256=${timestampedSignature}`,
      'X-Gateway-Delivery-Id': deliveryId,
      'X-Gateway-Timestamp': timestamp
    };

    // Persist BEFORE network IO. A worker dying during fetch must leave an eligible
    // retry with its original deliveryId, timestamp and exact payload bytes.
    // The 60s lease avoids two senders racing while an attempt is in flight.
    const recoveryAt = new Date(Date.now() + 60000).toISOString();
    const existing = this.db.transaction(() => {
      const row = this.db.queryOne(
        'SELECT id, is_successful, response_status, response_body FROM webhook_deliveries WHERE payment_id = ? AND event_type = ? ORDER BY created_at DESC LIMIT 1',
        [session.id, publicOutcome]
      );
      if (row) {
        // The pending row may have been created by this dispatch while preparing the
        // signed body. Claim it and continue; only a row owned by another caller is a
        // duplicate that should return without sending a second request.
        if (existingPending && row.id === existingPending.id) {
          this.db.execute(`
            UPDATE webhook_deliveries
            SET next_retry_at = ?, endpoint_url = ?
            WHERE id = ?
          `, [recoveryAt, merchant.webhookUrl, row.id]);
          this.db.execute('DELETE FROM payment_webhook_outbox WHERE payment_id = ?', [session.id]);
          return null;
        }
        return row;
      }
      this.db.execute(`
        INSERT INTO webhook_deliveries (
          id, merchant_id, payment_id, event_type, payload, endpoint_url,
          response_status, response_body, attempt_count, is_successful, next_retry_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0, 0, ?, ?)
      `, [deliveryId, merchant.id, session.id, publicOutcome, payloadString, merchant.webhookUrl, recoveryAt, nowIso]);
      // Outbox cleanup commits together with durable delivery preparation.
      this.db.execute('DELETE FROM payment_webhook_outbox WHERE payment_id = ?', [session.id]);
      return null;
    });
    if (existing) {
      return { delivered: Boolean(existing.is_successful), deliveryId: existing.id, status: existing.response_status, error: existing.is_successful ? undefined : existing.response_body };
    }

    const activeDeliveryId = existingPending ? existingPending.id : deliveryId;
    const attempt = this.db.transaction(() => {
      const row = this.db.queryOne('SELECT attempt_count FROM webhook_deliveries WHERE id = ?', [activeDeliveryId]);
      if (!row) return null;
      const attemptNumber = Number(row.attempt_count || 0) + 1;
      const attemptId = crypto.randomUUID();
      this.db.execute(`
        UPDATE webhook_deliveries SET attempt_count = ?, next_retry_at = ?
        WHERE id = ?
      `, [attemptNumber, new Date(Date.now() + 60000).toISOString(), activeDeliveryId]);
      this.db.execute(`
        INSERT INTO webhook_delivery_attempts (
          id, delivery_id, attempt_number, attempt_type, attempted_at
        ) VALUES (?, ?, ?, 'AUTOMATIC', ?)
      `, [attemptId, activeDeliveryId, attemptNumber, new Date().toISOString()]);
      return { id: attemptId, attemptNumber };
    });
    if (!attempt) return { delivered: false, deliveryId: activeDeliveryId, error: 'Delivery record could not be claimed.' };

    let responseStatus = null;
    let responseBody = null;
    let isSuccessful = false;

    try {
      const res = await fetch(endpointCheck.url.toString(), {
        method: 'POST',
        headers,
        body: payloadString,
        // Never follow redirects: a public URL could otherwise 302 into internal network (SSRF)
        redirect: 'manual',
        signal: AbortSignal.timeout(10000) // 10s timeout
      });

      responseStatus = res.status;
      responseBody = (await res.text()).substring(0, 1000);
      isSuccessful = res.ok;
    } catch (err) {
      responseBody = err.message || 'Network timeout';
    }
    // 4. Finalize the delivery record in webhook_deliveries
    const nextRetryAt = isSuccessful
      ? null
      : new Date(Date.now() + 5000).toISOString();

    this.db.execute(`
      UPDATE webhook_deliveries
      SET response_status = ?,
          response_body = ?,
          is_successful = ?,
          next_retry_at = ?
      WHERE id = ?
    `, [
      responseStatus,
      responseBody,
      isSuccessful ? 1 : 0,
      nextRetryAt,
      existingPending ? existingPending.id : deliveryId
    ]);
    this.db.execute(`
      UPDATE webhook_delivery_attempts
      SET completed_at = ?, response_status = ?, response_error = ?, is_successful = ?
      WHERE id = ?
    `, [
      new Date().toISOString(),
      responseStatus,
      isSuccessful ? null : (responseStatus ? `HTTP ${responseStatus}` : 'Network error'),
      isSuccessful ? 1 : 0,
      attempt.id
    ]);

    return {
      delivered: isSuccessful,
      deliveryId,
      status: responseStatus,
      error: isSuccessful ? undefined : responseBody
    };
  }

  /**
   * Resends the exact persisted payload without changing the related payment.
   * A manual attempt is limited to three per actor per rolling minute.
   */
  async resend(deliveryId, actor) {
    const actorType = String(actor?.type || 'ADMIN');
    const actorId = String(actor?.id || actorType);
    const now = new Date();
    const started = this.db.transaction(() => {
      const recent = Number(this.db.queryOne(`
        SELECT COUNT(*) AS count FROM webhook_delivery_attempts
        WHERE attempt_type = 'MANUAL' AND actor_type = ? AND actor_id = ? AND attempted_at >= ?
      `, [actorType, actorId, new Date(now.getTime() - 60000).toISOString()])?.count || 0);
      if (recent >= 3) return { rateLimited: true };

      const delivery = this.db.queryOne('SELECT * FROM webhook_deliveries WHERE id = ?', [deliveryId]);
      if (!delivery) return { notFound: true };
      if (this.db.queryOne(
        'SELECT 1 FROM webhook_delivery_attempts WHERE delivery_id = ? AND completed_at IS NULL LIMIT 1',
        [deliveryId]
      )) return { inFlight: true };

      const attemptNumber = Number(delivery.attempt_count || 0) + 1;
      const attemptId = crypto.randomUUID();
      this.db.execute(`
        INSERT INTO webhook_delivery_attempts (
          id, delivery_id, attempt_number, attempt_type, actor_type, actor_id, attempted_at
        ) VALUES (?, ?, ?, 'MANUAL', ?, ?, ?)
      `, [attemptId, deliveryId, attemptNumber, actorType, actorId, now.toISOString()]);
      this.db.execute(`
        UPDATE webhook_deliveries SET attempt_count = ?, next_retry_at = ?
        WHERE id = ?
      `, [attemptNumber, new Date(now.getTime() + 60000).toISOString(), deliveryId]);
      return { delivery, attemptId };
    });

    if (started.rateLimited) return { rateLimited: true };
    if (started.notFound) return { notFound: true };
    if (started.inFlight) return { inFlight: true };

    const { delivery, attemptId } = started;
    const merchant = this.merchantRepo.findById(delivery.merchant_id);
    let responseStatus = null;
    let responseBody = null;
    let isSuccessful = false;
    let failureReason = '';

    if (!merchant?.webhookSecret) {
      failureReason = 'Webhook signing secret is unavailable.';
    } else {
      const endpointCheck = validateOutboundWebhookUrl(delivery.endpoint_url);
      if (!endpointCheck.valid) {
        failureReason = `Webhook delivery blocked: ${endpointCheck.error}`;
      } else {
        // Compute both signatures over the unchanged stored payload bytes.
        const signature = generateHmac(delivery.payload, merchant.webhookSecret);
        const timestampedSignaturePrefix = (() => {
          try {
            const event = JSON.parse(delivery.payload);
            return event.timestamp === undefined || event.timestamp === null ? null : String(event.timestamp);
          } catch {
            return null;
          }
        })();
        if (timestampedSignaturePrefix === null) {
          failureReason = 'Stored webhook event is malformed.';
        } else {
          const timestampedSignature = generateHmac(`${timestampedSignaturePrefix}.${delivery.payload}`, merchant.webhookSecret);
          let storedDeliveryId = delivery.id;
          try {
            const event = JSON.parse(delivery.payload);
            if (event.deliveryId) storedDeliveryId = String(event.deliveryId);
          } catch {
            failureReason = 'Stored webhook event is malformed.';
          }
          if (!failureReason) {
            try {
              const response = await fetch(endpointCheck.url.toString(), {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'X-Gateway-Event': delivery.event_type,
                  'X-Gateway-Signature': `sha256=${signature}`,
                  'X-Gateway-Signature-V2': `sha256=${timestampedSignature}`,
                  'X-Gateway-Delivery-Id': storedDeliveryId,
                  'X-Gateway-Timestamp': timestampedSignaturePrefix
                },
                body: delivery.payload,
                redirect: 'manual',
                signal: AbortSignal.timeout(10000)
              });
              responseStatus = response.status;
              responseBody = (await response.text()).substring(0, 1000);
              isSuccessful = response.ok;
              if (!isSuccessful) failureReason = `HTTP ${responseStatus}`;
            } catch {
              failureReason = 'Network error';
            }
          }
        }
      }
    }

    const completedAt = new Date().toISOString();
    this.db.transaction(() => {
      this.db.execute(`
        UPDATE webhook_deliveries
        SET response_status = ?, response_body = ?, is_successful = ?, next_retry_at = ?
        WHERE id = ?
      `, [
        responseStatus,
        responseBody || failureReason || null,
        isSuccessful ? 1 : 0,
        isSuccessful ? null : new Date(Date.now() + 5000).toISOString(),
        delivery.id
      ]);
      this.db.execute(`
        UPDATE webhook_delivery_attempts
        SET completed_at = ?, response_status = ?, response_error = ?, is_successful = ?
        WHERE id = ?
      `, [
        completedAt,
        responseStatus,
        isSuccessful ? null : failureReason,
        isSuccessful ? 1 : 0,
        attemptId
      ]);
    });

    return {
      delivered: isSuccessful,
      deliveryId: delivery.id,
      status: responseStatus,
      error: isSuccessful ? undefined : failureReason
    };
  }

  /**
   * Prepare and send terminal events committed before a crash but not yet turned
   * into delivery records. The trigger records only new terminal transitions;
   * historic SUCCESS rows are never swept into webhooks on upgrade.
   */
  async recoverOutbox() {
    const rows = this.db.query(`
      SELECT o.payment_id, o.event_type
      FROM payment_webhook_outbox o
      WHERE NOT EXISTS (
        SELECT 1 FROM webhook_deliveries d
        WHERE d.payment_id = o.payment_id AND d.event_type = o.event_type
      )
      ORDER BY o.created_at, o.payment_id LIMIT 20
    `);
    const outcomes = [];
    for (const row of rows) {
      const session = this.sessionRepo.findById(row.payment_id);
      if (!session) continue;
      const merchant = this.merchantRepo.findById(session.merchantId);
      // Keep unconfigured merchants' events in the outbox for human remediation.
      if (!merchant?.webhookUrl || !merchant.webhookSecret) continue;
      outcomes.push(await this.dispatch(row.event_type, session));
    }
    return outcomes;
  }

  /**
   * Recovers webhook deliveries that were interrupted mid-flight by a process crash
   * or terminal payment sessions that transitioned just before `dispatch()` could run.
   *
   * @param {{ resetInFlight?: boolean }} [options]
   * @returns {number} Number of recovered/backfilled webhook delivery rows
   */
  recoverMissingDeliveries(options = {}) {
    const { resetInFlight = false } = options;
    const nowIso = new Date().toISOString();
    let recoveredCount = 0;

    if (resetInFlight) {
      // An attempt is counted before fetch(), so an interrupted request has no response yet.
      // Reset its next_retry_at to now so retryPending() claims it immediately on boot.
      const res = this.db.execute(`
        UPDATE webhook_deliveries
        SET next_retry_at = ?
        WHERE is_successful = 0 AND response_status IS NULL AND response_body IS NULL
      `, [nowIso]);
      recoveredCount += Number(res?.changes || 0);
    }

    // Find terminal payment sessions for merchants with configured webhooks that have NO webhook_deliveries row at all.
    const orphanedSessions = this.db.query(`
      SELECT ps.*
      FROM payment_sessions ps
      JOIN merchants m ON m.id = ps.merchant_id
      WHERE ps.status IN ('SUCCESS', 'FAILED', 'EXPIRED', 'CANCELLED')
        AND m.webhook_url IS NOT NULL AND m.webhook_url != ''
        AND m.webhook_secret IS NOT NULL AND m.webhook_secret != ''
        AND NOT EXISTS (
          SELECT 1 FROM webhook_deliveries wd WHERE wd.payment_id = ps.id
        )
      LIMIT 100
    `);

    for (const sessionRow of orphanedSessions) {
      const merchant = this.merchantRepo.findById(sessionRow.merchant_id);
      if (!merchant || !merchant.webhookUrl || !merchant.webhookSecret) continue;

      const endpointCheck = validateOutboundWebhookUrl(merchant.webhookUrl);
      if (!endpointCheck.valid) continue;

      const publicOutcome = isTerminalStatus(sessionRow.status)
        ? toPublicOutcome(sessionRow.status)
        : sessionRow.status;
      const deliveryId = crypto.randomUUID();
      const timestampNum = Date.now();
      const payloadObj = this._buildPayload(publicOutcome, sessionRow, deliveryId, timestampNum);
      const payloadString = JSON.stringify(payloadObj);

      this.db.execute(`
        INSERT INTO webhook_deliveries (
          id, merchant_id, payment_id, event_type, payload, endpoint_url,
          response_status, response_body, attempt_count, is_successful, next_retry_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0, 0, ?, ?)
      `, [
        deliveryId,
        merchant.id,
        sessionRow.id,
        publicOutcome,
        payloadString,
        merchant.webhookUrl,
        nowIso,
        nowIso
      ]);
      recoveredCount++;
    }

    return recoveredCount;
  }

  /**
   * Retries overdue pending webhook deliveries with atomic claim & exponential backoff.
   * Backoff strategy: 5s, 30s, 2m, 10m, 1h
   */
  async retryPending() {
    // Ensure any terminal session whose dispatch() was skipped before creating a row is backfilled first.
    try {
      this.recoverMissingDeliveries({ resetInFlight: false });
    } catch {}

    const nowIso = new Date().toISOString();

    // Invariant: Atomically claim overdue pending deliveries in a transaction to prevent duplicate dispatches
    const claimed = this.db.transaction(() => {
      const pending = this.db.query(`
        SELECT id, merchant_id, payment_id, event_type, payload, endpoint_url, attempt_count
        FROM webhook_deliveries
        WHERE is_successful = 0 AND attempt_count < ? AND next_retry_at <= ?
        LIMIT 20
      `, [this.maxRetries, nowIso]);

      if (pending.length === 0) return [];

      // Lock claimed items by setting next_retry_at 60 seconds into the future
      const claimLockIso = new Date(Date.now() + 60000).toISOString();
      for (const item of pending) {
        const attemptNumber = Number(item.attempt_count || 0) + 1;
        const attemptId = crypto.randomUUID();
        this.db.execute(`
          UPDATE webhook_deliveries
          SET next_retry_at = ?, attempt_count = ?
          WHERE id = ?
        `, [claimLockIso, attemptNumber, item.id]);
        this.db.execute(`
          INSERT INTO webhook_delivery_attempts (
            id, delivery_id, attempt_number, attempt_type, attempted_at
          ) VALUES (?, ?, ?, 'AUTOMATIC', ?)
        `, [attemptId, item.id, attemptNumber, nowIso]);
        item.attemptId = attemptId;
        item.attemptNumber = attemptNumber;
      }

      return pending;
    });

    if (claimed.length === 0) return [];

    const results = [];
    const backoffs = [5000, 30000, 120000, 600000, 3600000];

    for (const item of claimed) {
      const merchant = this.merchantRepo.findById(item.merchant_id);
      if (!merchant || !merchant.webhookSecret || !item.endpoint_url) {
        const error = 'Missing merchant or webhookSecret';
        this.db.execute(`
          UPDATE webhook_deliveries
          SET is_successful = 0, next_retry_at = NULL, response_body = ?
          WHERE id = ?
        `, [error, item.id]);
        this.db.execute(`
          UPDATE webhook_delivery_attempts
          SET completed_at = ?, response_error = ?, is_successful = 0
          WHERE id = ?
        `, [new Date().toISOString(), error, item.attemptId]);
        continue;
      }

      // Re-validate the stored endpoint before every retry (SSRF guard).
      const retryEndpoint = validateOutboundWebhookUrl(item.endpoint_url);
      if (!retryEndpoint.valid) {
        const error = `SSRF blocked: ${retryEndpoint.error}`;
        this.db.execute(`
          UPDATE webhook_deliveries
          SET is_successful = 0, next_retry_at = NULL, response_body = ?
          WHERE id = ?
        `, [error, item.id]);
        this.db.execute(`
          UPDATE webhook_delivery_attempts
          SET completed_at = ?, response_error = ?, is_successful = 0
          WHERE id = ?
        `, [new Date().toISOString(), error, item.attemptId]);
        continue;
      }

      // The retry resends the ORIGINAL body byte for byte, so the headers must describe
      // that same body. Recomputing a fresh timestamp here would make the header disagree
      // with the timestamp embedded in the payload, and the merchant's verification (which
      // cross-checks the two) would reject every retry.
      let storedTimestamp = null;
      let storedDeliveryId = item.id;
      try {
        const storedPayload = JSON.parse(item.payload);
        if (storedPayload && storedPayload.timestamp !== undefined && storedPayload.timestamp !== null) {
          storedTimestamp = String(storedPayload.timestamp);
        }
        if (storedPayload && storedPayload.deliveryId) {
          storedDeliveryId = String(storedPayload.deliveryId);
        }
      } catch {}

      const timestamp = storedTimestamp || Date.now().toString();
      const signature = generateHmac(item.payload, merchant.webhookSecret);
      const timestampedSignature = generateHmac(`${timestamp}.${item.payload}`, merchant.webhookSecret);

      let isSuccess = false;
      let respStatus = null;
      let respBody = null;

      try {
        const res = await fetch(retryEndpoint.url.toString(), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Gateway-Event': item.event_type,
            'X-Gateway-Signature': `sha256=${signature}`,
            'X-Gateway-Signature-V2': `sha256=${timestampedSignature}`,
            'X-Gateway-Delivery-Id': storedDeliveryId,
            'X-Gateway-Timestamp': timestamp
          },
          body: item.payload,
          redirect: 'manual',
          signal: AbortSignal.timeout(10000)
        });
        respStatus = res.status;
        respBody = (await res.text()).substring(0, 1000);
        isSuccess = res.ok;
      } catch (err) {
        respBody = err.message;
      }

      const nextAttempt = item.attemptNumber;
      const nextRetryDelay = backoffs[Math.min(nextAttempt - 1, backoffs.length - 1)];
      const nextRetryAt = isSuccess || nextAttempt >= this.maxRetries
        ? null
        : new Date(Date.now() + nextRetryDelay).toISOString();

      this.db.execute(`
        UPDATE webhook_deliveries
        SET is_successful = ?, response_status = ?, response_body = ?, next_retry_at = ?
        WHERE id = ?
      `, [isSuccess ? 1 : 0, respStatus, respBody, nextRetryAt, item.id]);
      this.db.execute(`
        UPDATE webhook_delivery_attempts
        SET completed_at = ?, response_status = ?, response_error = ?, is_successful = ?
        WHERE id = ?
      `, [
        new Date().toISOString(),
        respStatus,
        isSuccess ? null : (respStatus ? `HTTP ${respStatus}` : 'Network error'),
        isSuccess ? 1 : 0,
        item.attemptId
      ]);

      results.push({ id: item.id, success: isSuccess, attempt: nextAttempt });
    }

    return results;
  }
}
