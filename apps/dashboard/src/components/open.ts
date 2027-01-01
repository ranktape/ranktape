import { parseTime } from '../format';
import { setParams } from '../router';

const NONE = { who: null, paid: null, pay: null, visitor: null, session: null, live: null };

export const openGroup = (dim: string, value: string) => setParams({ ...NONE, who: `${dim}~${value}` });

export const openPayments = (dim?: string, value?: string) =>
  setParams({ ...NONE, paid: dim ? `${dim}~${value ?? ''}` : 'all' });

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

export const openPayment = (provider: string, tx: string) =>
  setParams({ pay: `${provider}~${tx}`, visitor: null, session: null, live: null });

export const openVisit = (s: { session_id: string; started: string | number }) =>
  setParams({
    session: `${s.session_id}~${typeof s.started === 'number' ? s.started : parseTime(s.started)}`,
    live: null,
  });

export const openLive = (id: string) => setParams({ ...NONE, live: id });

export const openPerson = (id: string) => setParams({ visitor: id, session: null, live: null });

export const closePeople = () => setParams(NONE);
