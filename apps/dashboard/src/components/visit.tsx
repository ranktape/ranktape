import { didWords } from '@ranktape/shared/src/did';
import {
  agoShort,
  countryName,
  deviceLabel,
  duration,
  money,
  parseTime,
  shortDate,
  timeAgo,
  titleCase,
} from '../format';
import { LogoTile, VisitorBadge } from './logos';
import { Icon } from './icons';
import { openPayment, openVisit } from './open';
import type { Verdict, VisitFacts } from './verdict';

export interface Visit extends VisitFacts {
  session_id: string;
  visitor_id: string;
  name: string;
  hue: number;
  animal?: string;
  started: string;
  ended: string;
  duration_s: number;
  pages: number;
  events: number;
  revenue: number;
  channel: string;
  source: string;
  entry_path: string;
  exit_path: string;
  country: string;
  region?: string;
  city: string;
  device: string;
  browser: string;
  os: string;
  link_id: string;
  user_id: string;
  referrer_host?: string;
  referrer_path?: string;
  utm_campaign?: string;
  utm_term?: string;
  ai_engine?: string;
  via?: string;
  earlier?: { first_seen: string; source: string; channel: string } | null;
  intent: number;
  frustration: number;
  hesitation: number;
}

export interface Step {
  at: string;
  kind: 'page' | 'event' | 'revenue' | 'identify' | 'rage' | 'dead' | 'hesitate' | 'copy' | 'error' | 'exit';
  path: string;
  label: string;
  value?: number;
  detail?: Record<string, string | number>;
}

export interface Payment {
  provider: string;
  tx_id: string;
  kind: 'payment' | 'renewal' | 'refund';
  name: string;
  amount: number;
  currency: string;
  amount_site: number;
  at: number;
  channel: string | null;
  source: string | null;
  attributed: string;
  who: string | null;
  visitor_id: string | null;
  session_id: string | null;
  visit_at: number | null;
  user_id: string | null;
  customer_payments: number | null;
  customer_total: number | null;
  first_paid_at: number | null;
  country?: string;
  region?: string;
  city?: string;
  device?: string;
  browser?: string;
  os?: string;
  entry_path?: string;
  referrer_host?: string;
  referrer_path?: string;
  utm_campaign?: string;
  utm_term?: string;
  ai_engine?: string;
  via?: string;
  link_id?: string;
}

export const ADS = new Set(['paid_search', 'paid_social', 'display']);
export const isDirect = (s: Pick<Visit, 'channel' | 'source' | 'link_id'>) =>
  !s.link_id && (s.channel === 'direct' || !s.source || s.source === 'Direct');

type NoTrail = Pick<Visit, 'via' | 'earlier' | 'entry_path'>;

const inner = (path: string | undefined) => Boolean(path) && path !== '/';

const sinceWords = (t: string) => {
  const ms = parseTime(t);
  return Date.now() - ms < 7 * 86_400_000 ? timeAgo(ms) : `on ${shortDate(ms)}`;
};

function noTrail(s: Partial<NoTrail>): string {
  if (s.via === 'reopen') return 'Came back to a tab left open';
  if (s.earlier)
    return s.earlier.channel === 'direct' ? 'Came back by themselves' : `Came back (first from ${s.earlier.source})`;
  if (s.via === 'sent') return 'Pressed a link that hides its name';
  if (s.earlier === null) return inner(s.entry_path) ? 'Was sent a link' : 'Typed your address';
  return 'Came straight to your site';
}

export function noTrailStory(s: Partial<NoTrail>): { title: string; lines: string[] } {
  const e = s.earlier;
  const before = e
    ? e.channel === 'direct'
      ? `They first came ${sinceWords(e.first_seen)}, by themselves too.`
      : `${e.source} first brought them, ${sinceWords(e.first_seen)}.`
    : '';
  if (s.via === 'reopen')
    return {
      title: 'Had your site open in a tab',
      lines: ['They went quiet for half an hour or more, then carried on. Nobody sent them this time.', before].filter(
        Boolean,
      ),
    };
  if (e)
    return {
      title: 'Came back by themselves',
      lines: [
        before,
        s.via === 'sent'
          ? 'This time: a link on a website that hides its name.'
          : 'This time: your address typed, a bookmark, or a link in an app that keeps it private.',
      ],
    };
  if (s.via === 'sent')
    return {
      title: 'Pressed a link on another website',
      lines: ['That website hides its name. AI apps like Claude and ChatGPT for work do.'],
    };
  if (e === null) {
    return inner(s.entry_path)
      ? {
          title: 'Was sent a link to this page',
          lines: [
            'Their first visit, straight to a page inside your site.',
            'Somebody passed them the link in a chat, an email or a document: places that never say where a click came from.',
          ],
        }
      : {
          title: 'Typed your address',
          lines: [
            'Their first visit, straight to your home page: they knew your name.',
            'Or a plain link in an app that keeps it private.',
          ],
        };
  }
  return {
    title: 'Typed your address, or used a bookmark',
    lines: ['Or tapped a link in an app that keeps it private, like WhatsApp, Slack or email.'],
  };
}

export function cameFrom(s: Pick<Visit, 'channel' | 'source' | 'ai_engine' | 'link_id'> & Partial<NoTrail>): string {
  const src = s.source || 'Direct';
  if (s.link_id) return src === 'Direct' ? 'Came through your link' : `Came through your link on ${src}`;
  if (isDirect(s)) return noTrail(s);
  if (s.channel === 'ai_search') return `${s.ai_engine || src} sent them`;
  if (s.channel === 'organic_search') return `Found you on ${src}`;
  if (ADS.has(s.channel)) return `Clicked your ad on ${src}`;
  return `Came from ${src}`;
}

const ENDINGS: Record<Verdict, (s: Visit, currency: string, now?: string) => string> = {
  bought: (s, c) => (s.revenue > 0 ? `, and paid ${money(s.revenue, c)}` : ', and bought'),
  acted: (s) => (s.did ? `, then ${didWords(s.did)}` : ', and took action'),
  stuck: () => ', and got stuck',
  unsure: () => ', and hesitated',
  close: () => ', and came close to buying',
  explored: () => '',
  read: () => ', reading closely',
  away: () => ', then went to another tab',
  here: (_s, _c, now) => (now ? `, and is on ${pageWords(now)} now` : ', and is here now'),
  left: () => '',
  looked: () => '',
};

export const pageWords = (path: string) => (path === '/' || path === '' ? 'your home page' : path);

export function storyOf(s: Visit, currency: string, now?: string): string {
  const from = cameFrom(s);
  const v = s.verdict ?? 'looked';
  if (v === 'left') return `${from} and left in seconds.`;
  const saw = s.pages <= 1 ? `looked at ${pageWords(s.entry_path)}` : `looked at ${s.pages} pages`;
  const time = s.looking_s ? ` for ${duration(s.looking_s)}` : '';
  return `${from}, ${saw}${time}${ENDINGS[v](s, currency, now)}.`;
}

export const placeOf = (s: Pick<Visit, 'city' | 'region' | 'country'>, full = false) =>
  [
    s.city === countryName(s.country) ? '' : s.city,
    full && s.region && s.region !== s.city ? s.region : '',
    countryName(s.country),
  ]
    .filter(Boolean)
    .join(', ');

const PLACE_DIMS = new Set(['country', 'region', 'city']);
function placeIn(s: Pick<Visit, 'city' | 'region' | 'country'>, shared?: string): string {
  if (shared === 'city') return '';
  if (shared === 'country' || shared === 'region') return s.city;
  return placeOf(s);
}

export function PersonLine({ s, currency, shared }: { s: Visit; currency: string; shared?: string }) {
  const meta = [placeIn(s, shared), shared === 'device' ? '' : deviceLabel(s.device)]
    .filter((x) => x && x !== 'Unknown')
    .join(' · ');
  return (
    <button
      type="button"
      onClick={() => openVisit(s)}
      className="press flex w-full items-start gap-3 rounded-2xl px-2 py-2.5 text-left hover:bg-hover"
    >
      <VisitorBadge
        source={s.source}
        country={shared && PLACE_DIMS.has(shared) ? '' : s.country}
        size={40}
        paid={s.revenue > 0}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate text-[16px] font-semibold tracking-[-0.01em]">{titleCase(s.name)}</span>
          <span className="tnum shrink-0 text-[15px] text-muted">{timeAgo(s.started)}</span>
        </span>
        {meta && <span className="block truncate text-[15px] text-muted">{meta}</span>}
        <span className="mt-1 line-clamp-2 block text-[16px] leading-snug text-ink-2">{storyOf(s, currency)}</span>
      </span>
    </button>
  );
}

export function PersonGlance({ s, currency }: { s: Visit; currency: string }) {
  return (
    <button
      type="button"
      onClick={() => openVisit(s)}
      className="press flex h-[52px] w-full items-center gap-3 rounded-[12px] px-2 text-left hover:bg-hover"
      title={`${titleCase(s.name)}. ${storyOf(s, currency)}`}
    >
      <VisitorBadge source={s.source} country={s.country} size={36} paid={s.revenue > 0} />
      <span className="min-w-0 flex-1 truncate font-mono text-[15px]">{s.entry_path || s.exit_path}</span>
      {s.revenue > 0 ? (
        <span className="badge badge-money tnum">{money(s.revenue, currency)}</span>
      ) : (
        <span className="tnum shrink-0 text-[15px] text-ink-2">{s.looking_s ? duration(s.looking_s) : ''}</span>
      )}
      <span className="tnum w-[34px] shrink-0 text-right text-[15px] text-muted">{agoShort(s.started)}</span>
    </button>
  );
}

export function PaymentGlance({ p, currency, more = false }: { p: Payment; currency: string; more?: boolean }) {
  return (
    <button
      type="button"
      onClick={() => openPayment(p.provider, p.tx_id)}
      className="press flex h-[52px] w-full items-center gap-3 rounded-[12px] px-2 text-left hover:bg-hover"
      title={`${paidWords(p, currency)}. ${paidFrom(p)}`}
    >
      <BuyerBadge p={p} size={36} />
      <span className="min-w-0 flex-1 truncate text-[16px]">{titleCase(p.who ?? 'A buyer')}</span>
      {more && (
        <span className="min-w-0 flex-1 truncate text-[15px] text-muted max-sm:hidden">
          {p.kind === 'renewal' ? 'Again' : p.kind === 'refund' ? 'Given back' : p.name}
        </span>
      )}
      {more && (
        <span className="min-w-0 flex-1 truncate text-[15px] text-muted max-lg:hidden">{p.source || 'Direct'}</span>
      )}
      <span
        className={`tnum shrink-0 text-right text-[16px] font-semibold ${more ? 'sm:w-[80px]' : ''} ${p.amount_site < 0 ? 'text-down-bad' : ''}`}
      >
        {money(p.amount_site, currency)}
      </span>
      <span className="tnum w-[34px] shrink-0 text-right text-[15px] text-muted">{agoShort(p.at)}</span>
    </button>
  );
}

export const unlinked = (p: Pick<Payment, 'attributed' | 'source'>) =>
  p.attributed === 'none' || !p.source || p.source === 'Unattributed';

export function paidWords(p: Pick<Payment, 'kind' | 'name' | 'amount_site'>, currency: string): string {
  const amt = money(Math.abs(p.amount_site), currency);
  if (p.kind === 'refund') return `Refunded ${amt}`;
  if (p.kind === 'renewal') return `Renewed for ${amt}`;
  return p.name && p.name !== 'Purchase' ? `Paid ${amt} for ${p.name}` : `Paid ${amt}`;
}

function paidFrom(p: Payment): string {
  if (unlinked(p)) return 'Not tied to a visit yet';
  return cameFrom({
    channel: p.channel ?? '',
    source: p.source ?? '',
    ai_engine: p.ai_engine,
    link_id: p.link_id ?? '',
    via: p.via,
  });
}

export function customerWords(p: Payment, currency: string): string {
  if (p.customer_payments === null || p.customer_payments === undefined) return '';
  const n = p.customer_payments;
  if (n <= 1) return p.kind === 'payment' ? 'first payment' : '';
  return `paid ${n} times, ${money(p.customer_total ?? 0, currency)} in all`;
}

export function BuyerBadge({ p, size, shared }: { p: Payment; size: number; shared?: string }) {
  if (unlinked(p))
    return (
      <LogoTile size={size}>
        <Icon name="money" size={Math.round(size * 0.45)} className="text-ink-2" />
      </LogoTile>
    );
  return (
    <VisitorBadge
      source={p.source ?? ''}
      country={shared && PLACE_DIMS.has(shared) ? '' : (p.country ?? '')}
      size={size}
      paid={p.kind !== 'refund'}
    />
  );
}

export function PaymentLine({ p, currency, shared }: { p: Payment; currency: string; shared?: string }) {
  const place = p.country ? placeIn({ city: p.city ?? '', region: p.region ?? '', country: p.country }, shared) : '';
  const extra = customerWords(p, currency);
  return (
    <button
      type="button"
      onClick={() => openPayment(p.provider, p.tx_id)}
      className="press flex w-full items-start gap-3 rounded-2xl px-2 py-2.5 text-left hover:bg-hover"
    >
      <BuyerBadge p={p} size={40} shared={shared} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate text-[16px] font-semibold tracking-[-0.01em]">{titleCase(p.who ?? 'A buyer')}</span>
          <span
            className={`tnum shrink-0 text-[16px] font-semibold ${p.amount_site < 0 ? 'text-[var(--critical)]' : ''}`}
          >
            {money(p.amount_site, currency)}
          </span>
        </span>
        <span className="block truncate text-[15px] text-muted">
          {[place, shared === 'device' ? '' : deviceLabel(p.device ?? ''), timeAgo(p.at)]
            .filter((x) => x && x !== 'Unknown')
            .join(' · ')}
        </span>
        <span className="mt-1 line-clamp-2 block text-[16px] leading-snug text-ink-2">
          {paidWords(p, currency)}. {paidFrom(p)}
          {extra ? `, ${extra}` : ''}.
        </span>
      </span>
    </button>
  );
}
