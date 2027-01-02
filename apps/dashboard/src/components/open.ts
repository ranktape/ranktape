import { parseTime } from '../format';
import { setParams } from '../router';

/**
 * Opening people from anywhere: one panel at the side shows who is behind a row, a face, a number or a
 * payment, so an owner never has to go looking (people.tsx draws it). Everything is in the address, so a
 * press is one step and the panel survives a reload. Page-specific params, so moving to another screen closes
 * it.
 *
 * Lists (one at a time):
 *   who=country~CH       the people behind a row (here: everyone from Switzerland in these dates)
 *   who=has~bounced      the visits behind a number (left after one page; sort~duration: the longest…)
 *   paid=all             who paid in these dates (paid=source~Google: only those Google sent; paid=country~CH: only
 *                        those whose visit was in Switzerland; paid=country~: those with no place known)
 * On top of a list, each one level deeper:
 *   pay=<provider>~<tx>  one payment: who paid, where they came from, what they did before paying
 *   visitor=<id>         one person across all their visits
 *   session=<id>~<ms>    one visit, start to finish
 *   live=<public id>     the visit of someone on the site right now, from their face on the Earth
 */

const NONE = { who: null, paid: null, pay: null, visitor: null, session: null, live: null };

/**
 * The people behind a row (a country, a source, a page, a goal…) or a number (dim "has" or "sort"), in the
 * dates and filters on screen.
 */
export const openGroup = (dim: string, value: string) => setParams({ ...NONE, who: `${dim}~${value}` });

/**
 * Who paid in these dates; with a source, a channel or any detail of the visit (a country, a page…), only
 * those payments.
 */
export const openPayments = (dim?: string, value?: string) =>
  setParams({ ...NONE, paid: dim ? `${dim}~${value ?? ''}` : 'all' });

/** The rows a payment can be found by (the visit details it keeps). */
export const PAYMENT_DIMS = new Set([
  'source',
  'channel',
  'country',
  'region',
  'city',
  'device',
  'browser',
  'os',
  'entry_path',
  'referrer_host',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ai_engine',
  'via',
  'link_id',
]);

/** One payment. The list it was opened from stays underneath. */
export const openPayment = (provider: string, tx: string) =>
  setParams({ pay: `${provider}~${tx}`, visitor: null, session: null, live: null });

/**
 * One visit (its start as a database time or milliseconds). Whatever it was opened from stays underneath, so
 * Back returns to it.
 */
export const openVisit = (s: { session_id: string; started: string | number }) =>
  setParams({
    session: `${s.session_id}~${typeof s.started === 'number' ? s.started : parseTime(s.started)}`,
    live: null,
  });

/** The visit of someone on the site now, by the public id their face carries. */
export const openLive = (id: string) => setParams({ ...NONE, live: id });

/** One person across all their visits (an anonymous visitor id, or user:<id> once they signed in). */
export const openPerson = (id: string) => setParams({ visitor: id, session: null, live: null });

export const closePeople = () => setParams(NONE);
