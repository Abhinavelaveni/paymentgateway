import crypto from 'node:crypto';
import { getAdminToken, getObserverToken, safeEqual, hasBearer } from '@youpi/common';
import { HttpServer } from './server.js';

/** Admin-prefixed routes that are intentionally public (static APK download for pairing). */
const PUBLIC_ADMIN_PATHS = new Set(['/api/v1/admin/sms-gateway/download-apk', '/api/v1/admin/login']);

/** Admin-prefixed routes the local observer processes call with the observer token. */
const OBSERVER_ADMIN_PATHS = new Set(['/api/v1/admin/gmail/credentials']);

// Password sign-ins get a short-lived token, never the permanent admin token.
// shortcut: held in memory, so a restart signs admins out; persist if several API processes run.
const adminSessions = new Map();
const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;

export function createAdminSession() {
  for (const [token, expiresAt] of adminSessions) if (expiresAt <= Date.now()) adminSessions.delete(token);
  const token = `asess_${crypto.randomBytes(32).toString('hex')}`;
  const expiresAt = Date.now() + ADMIN_SESSION_MS;
  adminSessions.set(token, expiresAt);
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

/** Ends every password session except `keep`. */
export function endAdminSessions(keep = '') {
  for (const token of adminSessions.keys()) if (token !== keep) adminSessions.delete(token);
}

export function endAdminSession(token) {
  adminSessions.delete(token);
}

function isAdminCredential(presented) {
  return safeEqual(presented, getAdminToken()) || adminSessions.get(presented) > Date.now();
}

export function bearerToken(req) {
  const header = req.headers['authorization'] || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : '';
}

function isDevTool(pathname) {
  return pathname.startsWith('/api/v1/admin/dev/') || /^\/api\/v1\/checkout\/[^/]+\/simulate-observation$/.test(pathname);
}

/**
 * Decides which credential a request needs.
 * @returns {null | 'admin' | 'observer' | 'merchant'} null = public
 */
function requiredLevel(method, pathname) {
  if (pathname === '/api/v1/merchant-auth/login' && method === 'POST') return null;
  if (pathname.startsWith('/api/v1/merchant-auth/') || pathname.startsWith('/api/v1/merchant/')) return 'merchant';
  if (pathname.startsWith('/api/v1/admin/')) {
    if (PUBLIC_ADMIN_PATHS.has(pathname)) return null;
    if (OBSERVER_ADMIN_PATHS.has(pathname)) return 'observer';
    return 'admin';
  }
  if (method === 'POST' && pathname === '/api/v1/pollers/events') return 'observer';
  if (method === 'GET' && pathname === '/api/v1/pollers/active-window') return 'observer';
  // Customer device records (fingerprint, platform) are support data.
  if (method === 'GET' && pathname.startsWith('/api/v1/devices/')) return 'admin';
  // Injects a synthetic bank message into the real verification pipeline.
  if (method === 'POST' && /^\/api\/v1\/checkout\/[^/]+\/simulate-observation$/.test(pathname)) return 'admin';
  return null;
}

/**
 * Guard for HttpServer.use(). Admin credential = ADMIN_API_TOKEN (or data/.secrets/admin_api_token).
 * Observer credential = OBSERVER_API_TOKEN (or data/.secrets/observer_api_token); admin token also satisfies it.
 */
export function authGuard(req, res, pathname, url, merchantUserRepo = null) {
  const method = req.method.toUpperCase();

  // Developer simulators push synthetic bank messages into the real pipeline and can settle live sessions.
  if (method !== 'GET' && isDevTool(pathname) && process.env.NODE_ENV === 'production' && process.env.YOUPI_ALLOW_DEV_TOOLS !== 'true') {
    HttpServer.json(res, 403, { error: 'Developer tools are disabled in production.', code: 'DEV_TOOLS_DISABLED' });
    return true;
  }

  const level = requiredLevel(method, pathname);

  // The token is only ever accepted from the Authorization header. Accepting it from a
  // query parameter put an admin credential into access logs, browser history and Referer
  // headers; the admin dashboard now opens its streams with fetch() so the credential
  // travels in the header only.
  const presented = bearerToken(req);
  const merchantAuth = presented?.startsWith('muser_') ? merchantUserRepo?.findSession(presented) : null;
  if (merchantAuth) req.merchantAuth = merchantAuth;

  if (level === 'merchant') {
    if (!merchantAuth) {
      HttpServer.json(res, 401, { error: 'Merchant sign-in required.', code: 'MERCHANT_AUTH_REQUIRED' });
      return true;
    }
    if (merchantAuth.user.mustChangePassword && pathname !== '/api/v1/merchant-auth/change-password' && pathname !== '/api/v1/merchant-auth/logout' && pathname !== '/api/v1/merchant-auth/me') {
      HttpServer.json(res, 403, { error: 'Change your temporary password before continuing.', code: 'PASSWORD_CHANGE_REQUIRED' });
      return true;
    }
    return false;
  }

  if (!level) {
    if (merchantAuth?.user.mustChangePassword && pathname !== '/api/v1/merchant-auth/change-password' && pathname !== '/api/v1/merchant-auth/logout' && pathname !== '/api/v1/merchant-auth/me' && pathname !== '/api/v1/merchant-auth/login') {
      HttpServer.json(res, 403, { error: 'Change your temporary password before continuing.', code: 'PASSWORD_CHANGE_REQUIRED' });
      return true;
    }
    return false;
  }

  const isBearerOk = presented && (
    isAdminCredential(presented) ||
    (level === 'observer' && safeEqual(presented, getObserverToken()))
  );

  // A device id is not a credential: paired phones use their own signed /observers and /pollers/android routes.
  if (isBearerOk) return false;

  HttpServer.json(res, 401, { error: 'Unauthorized', code: 'AUTH_REQUIRED' });
  return true;
}

/** True only when the request carries the admin token (observer token is not enough). */
export function isAdminRequest(req) {
  const presented = bearerToken(req);
  return Boolean(presented) && isAdminCredential(presented);
}

/**
 * True when the caller may read the merchant-private fields of a payment session.
 *
 * Requires proof of ownership: either the gateway's own admin/observer credential, or the
 * owning merchant's webhook secret presented via `X-Merchant-Key` (which every merchant
 * integration already holds). Without it, only the public view is returned, so a leaked or
 * guessed payment id cannot be used to read internal status, verification internals,
 * merchant metadata or the return URL.
 */
export function isPaymentOwner(req, session, ctx) {
  if (isAdminRequest(req)) return true;
  const merchantUser = req.merchantAuth?.user;
  if (merchantUser?.merchantId === session.merchantId) {
    if (!session.storeId || !ctx.storeRepo) return true;
    return ctx.storeRepo.canAccess(
      session.merchantId,
      merchantUser.id,
      merchantUser.role,
      session.storeId
    );
  }
  if (hasBearer(req, getObserverToken())) return true;

  const presented = req.headers['x-merchant-key'];
  if (!presented || typeof presented !== 'string' || !presented.trim()) return false;

  const merchant = ctx.merchantRepo?.findById ? ctx.merchantRepo.findById(session.merchantId) : null;
  if (!merchant) return false;
  if (typeof ctx.merchantRepo?.verifyApiKey === 'function') {
    return ctx.merchantRepo.verifyApiKey(merchant, presented.trim());
  }
  if (!merchant.webhookSecret) return false;
  return safeEqual(presented.trim(), merchant.webhookSecret);
}
