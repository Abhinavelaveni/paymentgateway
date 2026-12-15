import crypto from 'node:crypto';
import { hashPassword, verifyPassword, normalizeEmail, isValidEmail, blindIndex } from '@youpi/common';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export class MerchantUserRepository {
  constructor(db, merchantRepo) {
    this.db = db;
    this.merchantRepo = merchantRepo;
  }

  create({ merchantId, name, email, password, role = 'OWNER', mustChangePassword = false }) {
    const cleanName = String(name || '').trim();
    const cleanEmail = normalizeEmail(email);
    if (!merchantId) throw new Error('Merchant is required.');
    if (!cleanName) throw new Error('User name is required.');
    if (!cleanEmail || !isValidEmail(cleanEmail)) throw new Error('Enter a valid email address.');
    if (typeof password !== 'string' || password.length < 12) throw new Error('Password must be at least 12 characters long.');
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.releaseDeletedEmail(cleanEmail);
    this.db.execute(`
      INSERT INTO merchant_users (id, merchant_id, name, email, password_hash, role, status, must_change_password, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)
    `, [id, merchantId, cleanName, cleanEmail, hashPassword(password), role === 'MEMBER' ? 'MEMBER' : 'OWNER', mustChangePassword ? 1 : 0, now, now]);
    return this.findById(id);
  }

  findById(id) {
    if (!id) return null;
    const row = this.db.queryOne('SELECT * FROM merchant_users WHERE id = ?', [id]);
    return row ? this.mapUser(row) : null;
  }

  findByEmail(email) {
    const clean = normalizeEmail(email);
    if (!clean) return null;
    const row = this.db.queryOne('SELECT * FROM merchant_users WHERE lower(email) = lower(?) AND status != \'DELETED\'', [clean]);
    return row ? this.mapUser(row) : null;
  }

  findByMerchant(merchantId) {
    return this.db.query('SELECT * FROM merchant_users WHERE merchant_id = ? ORDER BY created_at ASC', [merchantId]).map((row) => this.mapUser(row));
  }

  verifyCredentials(email, password) {
    if (typeof email !== 'string' || typeof password !== 'string') return null;
    const row = this.db.queryOne(`
      SELECT u.*
      FROM merchant_users u
      JOIN merchants m ON m.id = u.merchant_id
      WHERE lower(u.email) = lower(?) AND m.status = 'ACTIVE'
    `, [normalizeEmail(email)]);
    if (!row || row.status !== 'ACTIVE' || !verifyPassword(password, row.password_hash)) return null;
    this.db.execute('UPDATE merchant_users SET last_login_at = ?, updated_at = ? WHERE id = ?', [new Date().toISOString(), new Date().toISOString(), row.id]);
    return this.findById(row.id);
  }

  createSession(userId) {
    const token = `muser_${crypto.randomBytes(32).toString('base64url')}`;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    this.db.execute(`
      INSERT INTO merchant_user_sessions (id, merchant_user_id, token_hash, expires_at, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, ?, ?)
    `, [id, userId, blindIndex(token, 'merchant-user-session'), expiresAt, now, now]);
    return { token, expiresAt };
  }

  findSession(token) {
    if (!token || typeof token !== 'string') return null;
    const row = this.db.queryOne(`
      SELECT s.id AS session_id, s.expires_at, s.is_active,
             u.id AS user_id, u.merchant_id, u.name, u.email, u.role, u.status AS user_status, u.must_change_password,
             m.business_name, m.slug, m.status AS merchant_status
      FROM merchant_user_sessions s
      JOIN merchant_users u ON u.id = s.merchant_user_id
      JOIN merchants m ON m.id = u.merchant_id
      WHERE s.token_hash = ? AND s.is_active = 1
    `, [blindIndex(token, 'merchant-user-session')]);
    if (!row || row.user_status !== 'ACTIVE' || row.merchant_status !== 'ACTIVE') return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      this.db.execute('UPDATE merchant_user_sessions SET is_active = 0, updated_at = ? WHERE id = ?', [new Date().toISOString(), row.session_id]);
      return null;
    }
    return {
      sessionId: row.session_id,
      expiresAt: new Date(row.expires_at),
      user: { id: row.user_id, merchantId: row.merchant_id, name: row.name, email: row.email, role: row.role, mustChangePassword: Boolean(row.must_change_password) },
      merchant: { id: row.merchant_id, businessName: row.business_name, slug: row.slug }
    };
  }

  revokeSession(token) {
    if (!token) return false;
    this.db.execute('UPDATE merchant_user_sessions SET is_active = 0, updated_at = ? WHERE token_hash = ?', [new Date().toISOString(), blindIndex(token, 'merchant-user-session')]);
    return true;
  }

  revokeAllSessions(userId) {
    const now = new Date().toISOString();
    this.db.execute('UPDATE merchant_user_sessions SET is_active = 0, updated_at = ? WHERE merchant_user_id = ?', [now, userId]);
    this.db.execute(`
      UPDATE android_devices
      SET is_active = 0, revoked_at = ?
      WHERE registered_by_user_id = ? AND is_active = 1
    `, [now, userId]);
  }

  changePassword(userId, password) {
    if (typeof password !== 'string' || password.length < 12) throw new Error('Password must be at least 12 characters long.');
    this.db.execute('UPDATE merchant_users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', [hashPassword(password), new Date().toISOString(), userId]);
    this.revokeAllSessions(userId);
  }

  setTemporaryPassword(userId, password) {
    if (typeof password !== 'string' || password.length < 12) throw new Error('Password must be at least 12 characters long.');
    this.db.execute('UPDATE merchant_users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?', [hashPassword(password), new Date().toISOString(), userId]);
    this.revokeAllSessions(userId);
  }

  /** A deleted user keeps its row for history but must not hold the address forever. */
  releaseDeletedEmail(email) {
    this.db.execute('UPDATE merchant_users SET email = \'deleted:\' || id || \':\' || email WHERE status = \'DELETED\' AND lower(email) = lower(?)', [normalizeEmail(email)]);
  }

  isLastActiveOwner(user) {
    return user.role === 'OWNER' && user.status === 'ACTIVE' && !this.findByMerchant(user.merchantId)
      .some((other) => other.id !== user.id && other.role === 'OWNER' && other.status === 'ACTIVE');
  }

  enable(userId) {
    this.db.execute('UPDATE merchant_users SET status = \'ACTIVE\', updated_at = ? WHERE id = ? AND status = \'DISABLED\'', [new Date().toISOString(), userId]);
  }

  disable(userId) {
    this.db.execute('UPDATE merchant_users SET status = \'DISABLED\', updated_at = ? WHERE id = ?', [new Date().toISOString(), userId]);
    this.revokeAllSessions(userId);
  }

  delete(userId) {
    this.db.execute('UPDATE merchant_users SET status = \'DELETED\', updated_at = ? WHERE id = ?', [new Date().toISOString(), userId]);
    this.revokeAllSessions(userId);
  }

  mapUser(row) {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      name: row.name,
      email: row.email,
      role: row.role,
      status: row.status,
      mustChangePassword: Boolean(row.must_change_password),
      createdAt: row.created_at,
      lastLoginAt: row.last_login_at || null
    };
  }
}
