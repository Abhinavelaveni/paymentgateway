/** Largest discount, in paise, taken off an order to tell it apart from another live payment. */
export const UNIQUE_PAISE_MAX_DISCOUNT = 99;

/**
 * Unique-paise mode (opt-in, YOUPI_UNIQUE_PAISE=true): the first live order at an amount pays the
 * exact price; a clashing one pays 1..99 paise less, so an alert can be matched on amount alone and
 * many customers can pay at once. Off by default, which keeps the one-live-payment-per-UPI-ID
 * queue. Read at call time so tests and restarts pick up the setting.
 */
export function isUniquePaiseEnabled() {
  return String(process.env.YOUPI_UNIQUE_PAISE || '').trim().toLowerCase() === 'true';
}

/**
 * Smallest discount (0..99) such that base - discount is free and still positive.
 * @param {number} basePaise
 * @param {Iterable<number>} usedAmounts amounts (paise) already taken
 * @returns {number|null} null when every amount is taken
 */
export function pickUniquePaiseDiscount(basePaise, usedAmounts) {
  const used = new Set(usedAmounts);
  for (let discount = 0; discount <= UNIQUE_PAISE_MAX_DISCOUNT && Number(basePaise) - discount > 0; discount++) {
    if (!used.has(Number(basePaise) - discount)) return discount;
  }
  return null;
}

/** The merchant's order amount, which can be a few paise more than the amount the customer paid. */
export function orderAmountPaise(session) {
  let metadata = session.metadata;
  if (typeof metadata === 'string') {
    try { metadata = JSON.parse(metadata); } catch { metadata = null; }
  }
  return BigInt(metadata?.uniquePaise?.baseAmountPaise ?? session.amountPaise ?? session.amount_paise);
}
