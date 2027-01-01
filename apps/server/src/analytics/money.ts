export const SALE = "type = 'revenue' AND revenue > 0";

export const REFUND = "type = 'revenue' AND revenue < 0";

export const NEW_SALE = `${SALE} AND props['kind'] != 'renewal'`;

export const RENEWAL = `${SALE} AND props['kind'] = 'renewal'`;

export const NET_REVENUE = "sumIf(revenue, type = 'revenue')";

export const STAY_DAYS = 35;
export const STAYED = 'payments >= 2 AND total - refunds > 0';

export const REFUNDED_ALL = 'refunds > 0 AND total - refunds <= 0';
