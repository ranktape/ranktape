import { EVENTS } from '../db/clickhouse';

export const PERSON = "multiIf(user_id != '', concat('u:', user_id), w_known != '', concat('u:', w_known), visitor_id)";

export const withKnown = (range: string): string =>
  `LEFT ANY JOIN (SELECT visitor_id, argMin(user_id, ts) AS w_known FROM ${EVENTS} WHERE ${range} AND user_id != '' GROUP BY visitor_id) AS w_who USING (visitor_id)`;
