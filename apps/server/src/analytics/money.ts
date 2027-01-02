/**
 * What money means, in one place, like OPENED_PAGE for people (counted.ts). Every report uses these, so the
 * total at the top, each row of a list, a person's profile and the AI tools always agree. `money.test.ts`
 * fails on a report that writes its own.
 *
 * A payment is a row of type 'revenue'. A refund is one too, with its amount below zero, so a sum of
 * `revenue` is always the money that stayed. A renewal is a payment from someone who had already bought
 * (props['kind']).
 */

/** A sale: money in. A refund is never a sale, so it never counts as an order or makes anyone a customer. */
export const SALE = "type = 'revenue' AND revenue > 0";

/** A refund: money given back, kept as a payment row below zero. */
export const REFUND = "type = 'revenue' AND revenue < 0";

/** A conversion: a sale that isn't a renewal. A customer paying again next month didn't convert this month. */
export const NEW_SALE = `${SALE} AND props['kind'] != 'renewal'`;

/** A renewal: a customer paying again for what they already had. The other half of NEW_SALE. */
export const RENEWAL = `${SALE} AND props['kind'] = 'renewal'`;

/** Revenue: the money that stayed, refunds taken off. */
export const NET_REVENUE = "sumIf(revenue, type = 'revenue')";

/**
 * A customer who stayed (a row of the app database's `customers`, one per paying customer): they paid again,
 * a renewal or another purchase, and kept more than they took back.
 */
export const STAY_DAYS = 35;
export const STAYED = 'payments >= 2 AND total - refunds > 0';

/** A customer who took all their money back. */
export const REFUNDED_ALL = 'refunds > 0 AND total - refunds <= 0';
