import { EVENTS } from '../db/clickhouse';

/**
 * One person, over more than one visit. Somebody looks around, and signs up later: what they did before the
 * sign-up is part of what came after it. And who signs in on a second device is still that person, with all
 * they did on both.
 *
 * A hit that says who it is belongs to that user. One that doesn't belongs to the first user who signed in on
 * the same browser in the same stretch of time; without one, the browser is the person.
 */
export const PERSON = "multiIf(user_id != '', concat('u:', user_id), w_known != '', concat('u:', w_known), visitor_id)";

/**
 * Goes right behind the events table in FROM. `range`: the site and the times, the same as in the rest of the
 * query.
 */
export const withKnown = (range: string): string =>
  `LEFT ANY JOIN (SELECT visitor_id, argMin(user_id, ts) AS w_known FROM ${EVENTS} WHERE ${range} AND user_id != '' GROUP BY visitor_id) AS w_who USING (visitor_id)`;
