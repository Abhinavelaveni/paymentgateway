import crypto from 'node:crypto';

export class StoreRepository {
  constructor(db) {
    this.db = db;
  }

  ensureDefaultForMerchant(merchantId, name = 'Main store') {
    const existing = this.findDefaultForMerchant(merchantId);
    if (existing) return existing;

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db.execute(`
      INSERT INTO stores (id, merchant_id, name, slug, status, is_default, created_at, updated_at)
      VALUES (?, ?, ?, 'main', 'ACTIVE', 1, ?, ?)
    `, [id, merchantId, name, now, now]);
    return this.findById(id, merchantId);
  }

  create({ merchantId, name, slug }) {
    if (!merchantId) throw new Error('Merchant is required.');
    const cleanName = String(name || '').trim();
    const cleanSlug = String(slug || '').trim().toLowerCase();
    if (!cleanName) throw new Error('Store name is required.');
    if (!/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(cleanSlug)) {
      throw new Error('Store slug must contain lowercase letters, numbers, and interior hyphens only.');
    }

    return this.db.transaction(() => {
      const merchant = this.db.queryOne(`
        SELECT m.plan_code, p.max_stores, p.is_active AS plan_active
        FROM merchants m
        LEFT JOIN merchant_plans p ON p.code = m.plan_code
        WHERE m.id = ?
      `, [merchantId]);
      if (!merchant || !merchant.plan_code || !merchant.plan_active) {
        const error = new Error('Merchant plan is unavailable.');
        error.code = 'MERCHANT_PLAN_UNAVAILABLE';
        throw error;
      }
      if (merchant.max_stores !== null) {
        const count = Number(this.db.queryOne(
          "SELECT COUNT(*) AS count FROM stores WHERE merchant_id = ? AND status != 'DELETED'",
          [merchantId]
        )?.count || 0);
        if (count >= Number(merchant.max_stores)) {
          const error = new Error('The merchant store limit for its plan has been reached.');
          error.code = 'STORE_LIMIT_REACHED';
          throw error;
        }
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      this.db.execute(`
        INSERT INTO stores (id, merchant_id, name, slug, status, is_default, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'ACTIVE', 0, ?, ?)
      `, [id, merchantId, cleanName, cleanSlug, now, now]);
      return this.findById(id, merchantId);
    });
  }

  findById(id, merchantId) {
    if (!id || !merchantId) return null;
    const row = this.db.queryOne('SELECT * FROM stores WHERE id = ? AND merchant_id = ?', [id, merchantId]);
    return row ? this.mapRow(row) : null;
  }

  findDefaultForMerchant(merchantId) {
    if (!merchantId) return null;
    const row = this.db.queryOne(
      'SELECT * FROM stores WHERE merchant_id = ? AND is_default = 1',
      [merchantId]
    );
    return row ? this.mapRow(row) : null;
  }

  findByMerchant(merchantId) {
    if (!merchantId) return [];
    return this.db.query(
      'SELECT * FROM stores WHERE merchant_id = ? ORDER BY is_default DESC, created_at ASC',
      [merchantId]
    ).map((row) => this.mapRow(row));
  }

  findAccessible(merchantId, userId, role) {
    if (!merchantId || !userId) return [];
    const rows = role === 'OWNER'
      ? this.db.query(
        'SELECT * FROM stores WHERE merchant_id = ? AND status = ? ORDER BY is_default DESC, created_at ASC',
        [merchantId, 'ACTIVE']
      )
      : this.db.query(`
        SELECT s.*
        FROM stores s
        JOIN merchant_user_stores access
          ON access.store_id = s.id AND access.merchant_id = s.merchant_id
        JOIN merchant_users u
          ON u.id = access.merchant_user_id AND u.merchant_id = access.merchant_id
        WHERE access.merchant_id = ? AND access.merchant_user_id = ?
          AND s.status = 'ACTIVE' AND u.status = 'ACTIVE'
        ORDER BY s.is_default DESC, s.created_at ASC
      `, [merchantId, userId]);
    return rows.map((row) => this.mapRow(row));
  }

  canAccess(merchantId, userId, role, storeId) {
    if (!merchantId || !userId || !storeId) return false;
    const store = this.findById(storeId, merchantId);
    if (!store || store.status !== 'ACTIVE') return false;
    if (role === 'OWNER') return true;
    return Boolean(this.db.queryOne(`
      SELECT 1
      FROM merchant_user_stores access
      JOIN merchant_users u
        ON u.id = access.merchant_user_id AND u.merchant_id = access.merchant_id
      WHERE access.merchant_id = ? AND access.merchant_user_id = ?
        AND access.store_id = ? AND u.status = 'ACTIVE'
    `, [merchantId, userId, storeId]));
  }

  grantUserAccess(merchantId, userId, storeId) {
    if (!this.db.queryOne('SELECT 1 FROM merchant_users WHERE id = ? AND merchant_id = ?', [userId, merchantId])) {
      throw new Error('Merchant user does not belong to this merchant.');
    }
    if (!this.findById(storeId, merchantId)) {
      throw new Error('Store does not belong to this merchant.');
    }
    this.db.execute(`
      INSERT OR IGNORE INTO merchant_user_stores (merchant_id, merchant_user_id, store_id)
      VALUES (?, ?, ?)
    `, [merchantId, userId, storeId]);
  }

  backfillDefaultStoreAccess(merchantId, storeId) {
    this.db.execute(`
      INSERT OR IGNORE INTO merchant_user_stores (merchant_id, merchant_user_id, store_id)
      SELECT merchant_id, id, ?
      FROM merchant_users
      WHERE merchant_id = ? AND role != 'OWNER' AND status = 'ACTIVE'
    `, [storeId, merchantId]);
  }

  mapRow(row) {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      name: row.name,
      slug: row.slug,
      status: row.status,
      isDefault: Boolean(row.is_default),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }
}
