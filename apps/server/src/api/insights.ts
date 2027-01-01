import { CHANNEL_LABELS, type Channel, type Hidden } from '@ranktape/shared';
import { ghosts, type Ghosts } from '../analytics/ghosts';
import { hiddenAi } from '../analytics/hidden';
import type { Site } from '../db/app';
import { localDateKey, type Period } from './period';
import { noticedIn } from '../notice/notice';
import {
  behavior,
  breakdown,
  cachedReport,
  confidenceOf,
  overview,
  pCounts,
  pDiff,
  pNone,
  type BreakdownRow,
  type Filters,
} from './stats';

export { confidenceOf, pDiff } from './stats';

interface InsightAction {
  label: string;
  view: string;
  filters?: Record<string, string>;
  params?: Record<string, string>;
  dates?: { from: string; to: string };
}

export interface Insight {
  id: string;
  kind: 'opportunity' | 'warning' | 'win';
  cause?: 'Motivation' | 'Ability' | 'Prompt';
  title: string;
  detail: string;
  fix?: string;
  principle?: string;
  impact?: number;
  confidence?: 'high' | 'medium' | 'low';
  action?: InsightAction;
  short?: string;
  stat?: { value: string; label: string };
  subject?: { dim: string; value: string };
  checks?: Array<{ label: string; state: 'ok' | 'doubt' | 'unknown' }>;
  band?: { day: string; value: number; low: number; high: number; recent: number[] };
  receipt?: string;
}

const label = (c: string) => CHANNEL_LABELS[c as Channel] ?? c;
const r1 = (n: number) => Math.round(n * 10) / 10;
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

export function adjusted(p: number, m: number): number {
  return Math.min(1, p * Math.max(1, m));
}

function versusRest(row: Pick<BreakdownRow, 'visitors' | 'customers'>, total: { visitors: number; converted: number }) {
  const restN = Math.max(0, total.visitors - row.visitors);
  const restX = Math.max(0, total.converted - row.customers);
  const p = pDiff(row.customers, row.visitors, restX, restN);
  return { p, rate: pct(row.customers, row.visitors), restRate: pct(restX, restN), restN };
}

export function insights(site: Site, p: Period, f: Filters): Promise<Insight[]> {
  return cachedReport('insights', site, p, f, async () => {
    const [rules, noticed] = await Promise.all([insightsNow(site, p, f), noticedFor(site, p, f)]);
    return [...noticed, ...rules].slice(0, 12);
  });
}

async function noticedFor(site: Site, p: Period, f: Filters): Promise<Insight[]> {
  if (Object.keys(f).length) return [];
  const tz = site.timezone || 'UTC';
  try {
    return await noticedIn(site.id, localDateKey(p.from, tz), localDateKey(new Date(p.to.getTime() - 1), tz));
  } catch (e) {
    console.error('[insights] could not read what the brain noticed', site.domain, (e as Error).message);
    return [];
  }
}

export interface InsightData {
  ov: Awaited<ReturnType<typeof overview>>;
  channels: BreakdownRow[];
  ai: BreakdownRow[];
  beh: Awaited<ReturnType<typeof behavior>>;
  devices: BreakdownRow[];
  landings: BreakdownRow[];
  countries: BreakdownRow[];
  sources: BreakdownRow[];
  prevSources: BreakdownRow[];
  prevLandings: BreakdownRow[];
  hidden?: Hidden | null;
  ghosts?: Ghosts | null;
}

async function insightsNow(site: Site, p: Period, f: Filters): Promise<Insight[]> {
  const prev: Period = { ...p, from: p.prevFrom, to: p.prevTo };
  const [ov, channels, ai, beh, devices, landings, countries, sources, prevSources, prevLandings, hidden, missing] =
    await Promise.all([
      overview(site, p, f),
      breakdown(site, p, f, 'channel', 20),
      breakdown(site, p, { ...f, channel: 'ai_search' }, 'ai_engine', 10),
      behavior(site, p, f),
      f.device ? Promise.resolve([] as BreakdownRow[]) : breakdown(site, p, f, 'device', 10),
      breakdown(site, p, f, 'entry_path', 50),
      f.country ? Promise.resolve([] as BreakdownRow[]) : breakdown(site, p, f, 'country', 30),
      breakdown(site, p, f, 'source', 60),
      breakdown(site, prev, f, 'source', 200),
      breakdown(site, prev, f, 'entry_path', 200),
      Object.keys(f).length
        ? null
        : hiddenAi(site, p).catch((e) => {
            console.error('[insights] could not work out the hidden AI visits', site.domain, (e as Error).message);
            return null;
          }),
      Object.keys(f).length
        ? null
        : ghosts(site, p).catch((e) => {
            console.error(
              '[insights] could not look for the pages AI thinks the site has',
              site.domain,
              (e as Error).message,
            );
            return null;
          }),
    ]);
  return findInsights(p, {
    ov,
    channels,
    ai,
    beh,
    devices,
    landings,
    countries,
    sources,
    prevSources,
    prevLandings,
    hidden,
    ghosts: missing,
  });
}

export function findInsights(p: Period, data: InsightData): Insight[] {
  const { ov, channels, ai, beh, devices, landings, countries, sources, prevSources, prevLandings } = data;
  const cur = ov.current;
  const before = ov.previous;
  const out: Insight[] = [];

  const typed = beh.typed[0];
  if (typed) {
    const their = typed.what === 'password' ? 'password' : typed.what === 'phone' ? 'phone number' : 'email';
    out.push({
      id: `typed-${typed.what}-${typed.path}`,
      kind: 'warning',
      short: `${their === 'email' ? 'An email' : `A ${their}`} in the address`,
      stat: {
        value: typed.sessions.toLocaleString('en-US'),
        label: `${typed.sessions === 1 ? 'visit' : 'visits'} on ${typed.path}`,
      },
      subject: { dim: 'page', value: typed.path },
      cause: 'Ability',
      title: `${typed.path} shows people's ${their}s in its address`,
      detail: `It opened as ${typed.path}?${typed.name}=… ${typed.count === 1 ? 'once' : `${typed.count} times`}. Your host's logs and every script on the page can read that. We don't keep what they typed.`,
      fix: `Add method="post" to the form that leads here: <form method="post">. Without it, someone who presses before the page's script arrives puts every field in the address. ${their === 'password' ? 'Then ask those people to change their password.' : `If your own code puts ${typed.name} in a link, take it out.`}`,
      action: { label: 'See this page', view: 'overview', filters: { page: typed.path } },
    });
  }

  if (cur.visitors < 20) return out;

  const days = Math.max(1, (p.to.getTime() - p.from.getTime()) / 86_400_000);
  const perMonth = (v: number) => Math.round((v / days) * 30);
  const gap = (visitors: number, rate: number, restRate: number) =>
    perMonth(((visitors * (restRate - rate)) / 100) * aov);
  const avgConv = cur.conversion_rate;
  const aov = cur.avg_order_value || 0;
  const total = { visitors: cur.visitors, converted: cur.converted };

  const aiRow = channels.find((c) => c.name === 'ai_search');
  if (aiRow && aiRow.visitors >= 20 && avgConv > 0) {
    const t = versusRest(aiRow, total);
    const conf = confidenceOf(t.p);
    if (conf && t.restRate > 0 && t.rate >= t.restRate * 1.3) {
      out.push({
        id: 'ai-search-converts',
        kind: 'win',
        short: 'AI visitors buy more',
        stat: { value: `${r1(t.rate / t.restRate)}×`, label: 'more likely to buy' },
        subject: ai[0] ? { dim: 'source', value: ai[0].name } : { dim: 'channel', value: 'ai_search' },
        title: `AI search visitors convert ${r1(t.rate / t.restRate)}× better than the rest`,
        detail: `${aiRow.visitors} visitors came from AI assistants (${ai
          .map((a) => a.name)
          .slice(0, 3)
          .join(
            ', ',
          )}) and converted at ${t.rate}% vs ${t.restRate}% for everyone else.${ai[0] ? ` ${ai[0].name} sent the most.` : ''}`,
        fix: 'Get cited more often: publish clear comparison and FAQ pages, and make sure AI crawlers are not blocked in robots.txt.',
        confidence: conf,
        action: { label: 'See AI visitors', view: 'overview', filters: { channel: 'ai_search' } },
      });
    }
  }

  const h = data.hidden;
  if (h?.state === 'found' && h.estimate && h.estimate.likely >= 10) {
    const { likely, low, high } = h.estimate;
    const n = (v: number) => v.toLocaleString('en-US');
    const most = (of: (v: Hidden['visits'][number]) => string) => {
      const sum = new Map<string, number>();
      for (const v of h.visits) sum.set(of(v), (sum.get(of(v)) ?? 0) + v.chance);
      return [...sum].sort((a, b) => b[1] - a[1])[0]?.[0];
    };
    const app = most((v) => v.app);
    const page = most((v) => v.path);
    out.push({
      id: 'hidden-ai-visits',
      kind: 'win',
      short: 'AI sends more than it shows',
      stat: { value: `≈${n(likely)}`, label: 'more visits, counted as Direct' },
      subject: app ? { dim: 'source', value: app } : { dim: 'channel', value: 'ai_search' },
      title: `About ${n(likely)} more visits came from AI than any tool can name`,
      detail: `When someone asks an AI, it opens your page right then. In the ${h.minutes} minutes after, ${n(h.after)} visits landed on that same page with no source; in the ${h.minutes} minutes before, ${n(h.before)}. Likely ${n(low)} to ${n(high)} visits in all${h.scaled ? '' : ', and that is only those we can match'}. They stay in Direct: this is an estimate.`,
      fix: page
        ? `Open ${page} and read it as a stranger: the price, the limits and the dates an AI repeats to people have to be right today.`
        : undefined,
      action: { label: 'See how we know', view: 'ai' },
    });
  }

  const lost = data.ghosts?.rows ?? [];
  const asked = lost.reduce((n, g) => n + g.asked, 0);
  if (asked >= 3) {
    const top = lost[0]!;
    const page = lost.find((g) => g.to?.how === 'page');
    out.push({
      id: 'ghost-pages',
      kind: 'opportunity',
      short: 'Pages AI thinks you have',
      stat: { value: `${asked}×`, label: 'someone asked, AI found nothing' },
      subject: top.apps[0] ? { dim: 'source', value: top.apps[0] } : { dim: 'channel', value: 'ai_search' },
      cause: 'Ability',
      title:
        lost.length === 1
          ? `AI opens ${top.path} for people, and it isn't there`
          : `AI opens ${lost.length} pages you don't have`,
      detail: `Someone asked an AI about you ${asked} times and it opened an address that answered "not found". Most often ${top.path} (${top.asked}).`,
      fix: page
        ? `Send ${page.path} to ${page.to!.path}. The AI crawls page has all of them, ready for your AI to add.`
        : `Nothing here is like ${top.path}. Write that page, or send people to the closest one.`,
      action: { label: 'See the pages', view: 'crawls' },
    });
  }

  if (avgConv > 0) {
    const candidates = channels.filter(
      (c) => !['internal', 'unattributed'].includes(c.name) && c.visitors >= Math.max(30, cur.visitors * 0.1),
    );
    const weak = candidates
      .map((c) => ({ c, t: versusRest(c, total) }))
      .map((x) => ({ ...x, conf: confidenceOf(adjusted(x.t.p, candidates.length)) }))
      .filter(({ t, conf }) => t.rate < t.restRate * 0.5 && conf)
      .sort((a, b) => b.c.visitors * (b.t.restRate - b.t.rate) - a.c.visitors * (a.t.restRate - a.t.rate))[0];
    if (weak) {
      const { c, t, conf } = weak;
      out.push({
        id: `weak-channel-${c.name}`,
        kind: 'opportunity',
        short: `${label(c.name)} visitors don't buy`,
        stat: { value: `${t.rate}%`, label: `buy, vs ${t.restRate}% for the rest` },
        subject: { dim: 'channel', value: c.name },
        cause: 'Motivation',
        title: `${label(c.name)} brings ${Math.round((c.visitors / cur.visitors) * 100)}% of visitors but few buyers`,
        detail: `${label(c.name)} converts at ${t.rate}% vs ${t.restRate}% for everyone else. People arrive but aren't convinced.`,
        fix: 'Check the message match: does the landing page continue the promise of the post, ad or search result that brought them? Try a landing page made for this audience.',
        principle: 'People stay when the page keeps the promise that made them click.',
        impact: gap(c.visitors, t.rate, t.restRate),
        confidence: conf!,
        action: { label: `Filter by ${label(c.name)}`, view: 'overview', filters: { channel: c.name } },
      });
    }
  }

  const rev = channels
    .filter((c) => c.revenue > 0 && c.name !== 'unattributed')
    .sort((a, b) => b.revenue - a.revenue)[0];
  if (rev && cur.revenue > 0 && rev.customers >= 3) {
    out.push({
      id: 'top-revenue-channel',
      kind: 'win',
      short: 'Where the money comes from',
      stat: { value: `${Math.round((rev.revenue / cur.revenue) * 100)}%`, label: `of revenue from ${label(rev.name)}` },
      subject: { dim: 'channel', value: rev.name },
      title: `${label(rev.name)} brought you the most money`,
      detail: `${Math.round((rev.revenue / cur.revenue) * 100)}% of revenue came from ${label(rev.name)} (${rev.customers} customers, ${rev.conversion_rate}% conversion).`,
      fix: 'Put more effort here first. It is already proven to bring buyers.',
      action: { label: 'See its sources', view: 'overview', filters: { channel: rev.name } },
    });
  }

  const unattributed = channels.find((c) => c.name === 'unattributed');
  if (unattributed && cur.revenue > 0 && unattributed.revenue >= cur.revenue * 0.3) {
    out.push({
      id: 'unattributed-revenue',
      kind: 'warning',
      short: 'Sales with no source',
      stat: {
        value: `${Math.round((unattributed.revenue / cur.revenue) * 100)}%`,
        label: 'of revenue not linked to a visit',
      },
      subject: { dim: 'channel', value: 'unattributed' },
      cause: 'Prompt',
      title: `${Math.round((unattributed.revenue / cur.revenue) * 100)}% of revenue isn't linked to a visit`,
      detail: 'These payments arrived, but nothing told us which visit they came from, so their source is unknown.',
      fix: 'Most often the tag is missing on the page people leave for the checkout from, so check that it is on every page. A payment form of your own needs one line: Money → Connect shows it for your payment company. Or call ranktape.identify(email) when people sign up.',
      action: { label: 'Open Revenue', view: 'revenue' },
    });
  }

  const trafficConf = confidenceOf(pCounts(cur.visitors, before.visitors));
  if (before.visitors >= 50 && cur.visitors >= 20 && trafficConf) {
    const change = (cur.visitors - before.visitors) / before.visitors;
    if (Math.abs(change) >= 0.3) {
      const prevMap = new Map(prevSources.map((s) => [s.name, s.visitors]));
      const deltas = new Map<string, number>();
      for (const s of sources) deltas.set(s.name, s.visitors - (prevMap.get(s.name) ?? 0));
      for (const s of prevSources) if (!deltas.has(s.name)) deltas.set(s.name, -s.visitors);
      const up = change > 0;
      const top = [...deltas]
        .filter(([, d]) => (up ? d > 0 : d < 0))
        .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
      const name = top ? top[0] || 'Direct' : '';
      out.push({
        id: `traffic-${up ? 'up' : 'down'}`,
        kind: up ? 'win' : 'warning',
        short: up ? 'Visitors are up' : 'Visitors are down',
        stat: {
          value: `${up ? '+' : '−'}${Math.round(Math.abs(change) * 100)}%`,
          label: top ? `mostly ${up ? 'from' : 'fewer from'} ${name}` : 'vs the period before',
        },
        subject: top ? { dim: 'source', value: top[0] || 'Direct' } : undefined,
        title: `Visitors ${up ? 'up' : 'down'} ${Math.round(Math.abs(change) * 100)}%${top ? `, mostly ${up ? 'from' : 'fewer from'} ${name} (${up ? '+' : '−'}${Math.abs(top[1])})` : ''}`,
        detail: `${cur.visitors.toLocaleString('en-US')} visitors vs ${before.visitors.toLocaleString('en-US')} in the previous period of the same length.`,
        fix: up
          ? 'Find out what worked (a post, a mention, a ranking) and do more of it while it is fresh.'
          : 'Check what changed: a lost ranking, a broken page, an ended campaign or a link that was removed.',
        confidence: trafficConf,
        action: top ? { label: `Filter by ${name}`, view: 'overview', filters: { source: top[0] } } : undefined,
      });
    }
  }

  const prevNames = new Set(prevSources.map((s) => s.name));
  const fresh = sources
    .filter((s) => s.name && !prevNames.has(s.name) && s.visitors >= 15)
    .sort((a, b) => b.visitors - a.visitors)[0];
  if (fresh && before.visitors > 0 && !out.some((i) => i.id === 'traffic-up' && i.title.includes(fresh.name))) {
    out.push({
      id: `new-source-${fresh.name}`,
      kind: 'win',
      short: `New: ${fresh.name}`,
      stat: {
        value: fresh.visitors.toLocaleString('en-US'),
        label: fresh.customers ? `visitors, ${fresh.customers} bought` : 'new visitors',
      },
      subject: { dim: 'source', value: fresh.name },
      title: `New: ${fresh.name} started sending visitors`,
      detail: `${fresh.visitors} visitors from ${fresh.name} this period and none before${fresh.customers ? `, ${fresh.customers} of them bought` : ''}.`,
      fix: 'Find the post or page that links to you and join the conversation there.',
      action: { label: `Filter by ${fresh.name}`, view: 'overview', filters: { source: fresh.name } },
    });
  }

  const mob = devices.find((d) => d.name === 'mobile');
  const desk = devices.find((d) => d.name === 'desktop');
  if (mob && desk && mob.visitors >= 50 && desk.visitors >= 50 && desk.conversion_rate > 0) {
    const pv = pDiff(mob.customers, mob.visitors, desk.customers, desk.visitors);
    const conf = confidenceOf(pv);
    if (conf && mob.conversion_rate < desk.conversion_rate * 0.6) {
      out.push({
        id: 'mobile-gap',
        kind: 'opportunity',
        short: 'Phones buy less',
        stat: {
          value: mob.conversion_rate
            ? `${r1(desk.conversion_rate / mob.conversion_rate)}×`
            : `${desk.conversion_rate}%`,
          label: mob.conversion_rate ? 'less often than computers' : 'on computers, 0 on phones',
        },
        subject: { dim: 'device', value: 'mobile' },
        cause: 'Ability',
        title: `Phone visitors buy ${mob.conversion_rate ? `${r1(desk.conversion_rate / mob.conversion_rate)}× less often` : 'far less often'} than computer visitors`,
        detail: `${mob.conversion_rate}% on phones vs ${desk.conversion_rate}% on computers, with ${Math.round((mob.visitors / cur.visitors) * 100)}% of visitors on phones.`,
        fix: 'Buy something on your own phone: check button sizes, form fields, page speed and payment options (UPI, wallets, Apple/Google Pay).',
        principle: 'Every extra tap or wait on a small screen loses people.',
        impact: gap(mob.visitors, mob.conversion_rate, desk.conversion_rate),
        confidence: conf,
        action: { label: 'See phone visitors', view: 'overview', filters: { device: 'mobile' } },
      });
    }
  }

  if (avgConv > 0) {
    const candidates = landings.filter((l) => l.visitors >= Math.max(50, cur.visitors * 0.05));
    const weakLanding = candidates
      .map((l) => ({ l, t: versusRest(l, total) }))
      .map((x) => ({ ...x, conf: confidenceOf(adjusted(x.t.p, candidates.length)) }))
      .filter(({ t, conf }) => t.rate < t.restRate * 0.5 && conf)
      .sort((a, b) => b.l.visitors * (b.t.restRate - b.t.rate) - a.l.visitors * (a.t.restRate - a.t.rate))[0];
    if (weakLanding) {
      const { l, t, conf } = weakLanding;
      out.push({
        id: `weak-landing-${l.name}`,
        kind: 'opportunity',
        short: "A page that doesn't sell",
        stat: { value: `${t.rate}%`, label: `buy, vs ${t.restRate}% elsewhere` },
        subject: { dim: 'page', value: l.name },
        cause: 'Motivation',
        title: `People who land on ${l.name} rarely buy`,
        detail: `${l.visitors} visitors started on ${l.name} and ${t.rate}% bought, vs ${t.restRate}% of everyone else.`,
        fix: 'Give this page a clear next step: a link to pricing or a free trial near the top, and one line on what your product does for this reader.',
        principle: 'Readers need a reason to go on, and a door to walk through.',
        impact: gap(l.visitors, t.rate, t.restRate),
        confidence: conf!,
        action: { label: 'Where they go next', view: 'journeys', params: { start: l.name } },
      });
    }
  }

  if (avgConv > 0) {
    const candidates = countries.filter((c) => c.name && c.visitors >= Math.max(100, cur.visitors * 0.1));
    const none = candidates
      .filter((c) => c.customers === 0)
      .map((c) => ({ c, t: versusRest(c, total) }))
      .map((x) => ({
        ...x,
        conf: confidenceOf(adjusted(pNone((x.c.visitors * x.t.restRate) / 100), candidates.length)),
      }))
      .filter(({ c, t, conf }) => (c.visitors * t.restRate) / 100 >= 3 && conf)
      .sort((a, b) => b.c.visitors - a.c.visitors)[0];
    if (none) {
      const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(none.c.name) ?? none.c.name;
      out.push({
        id: `country-gap-${none.c.name}`,
        kind: 'opportunity',
        short: `No buyers from ${name}`,
        stat: { value: none.c.visitors.toLocaleString('en-US'), label: 'visitors, 0 buyers' },
        subject: { dim: 'country', value: none.c.name },
        cause: 'Ability',
        title: `${none.c.visitors.toLocaleString('en-US')} visitors from ${name}, no buyers yet`,
        detail: `At your usual rate (${none.t.restRate}%) about ${Math.round((none.c.visitors * none.t.restRate) / 100)} of them would have bought.`,
        fix: 'Show prices in their currency and accept local payment methods (UPI in India, Pix in Brazil, iDEAL in the Netherlands). Consider fair regional pricing.',
        impact: gap(none.c.visitors, 0, none.t.restRate),
        confidence: none.conf!,
        action: { label: `See ${name}`, view: 'overview', filters: { country: none.c.name } },
      });
    }
  }

  const hotPages = beh.pages
    .filter((pg) => pg.friction_per_100 >= 8 && pg.views >= 30 && pg.rage + pg.dead >= 5)
    .slice(0, 2);
  for (const hot of hotPages) {
    const el = [...beh.rage, ...beh.dead].filter((e) => e.path === hot.path).sort((a, b) => b.count - a.count)[0];
    const n = (x: number) => x.toLocaleString('en-US');
    const parts = [
      hot.rage && `${n(hot.rage)} angry clicks`,
      hot.dead && `${n(hot.dead)} clicks that did nothing`,
      hot.errors && `${n(hot.errors)} errors`,
    ].filter(Boolean);
    out.push({
      id: `friction-${hot.path}`,
      kind: 'warning',
      short: el ? (el.kind === 'dead' ? 'Clicks that do nothing' : 'Angry repeat clicks') : 'People get stuck',
      stat: el
        ? {
            value: n(el.sessions),
            label: `${el.sessions === 1 ? 'visit' : 'visits'} ${el.kind === 'dead' ? 'pressed' : 'kept pressing'} "${el.label || el.selector}"`,
          }
        : { value: n(hot.rage + hot.dead), label: 'clicks that went wrong' },
      subject: { dim: 'page', value: hot.path },
      cause: 'Ability',
      title: el ? `"${el.label || el.selector}" frustrates visitors on ${hot.path}` : `People get stuck on ${hot.path}`,
      detail: `${parts.join(', ')} in ${hot.views.toLocaleString('en-US')} page views.${el ? ` Most of it is on "${el.label || el.selector}" (${n(el.sessions)} ${el.sessions === 1 ? 'visit' : 'visits'}).` : ''}`,
      fix: el
        ? el.kind === 'dead'
          ? `"${el.label || el.selector}" looks clickable but does nothing. Make it a real link/button, or style it so it doesn't look clickable.`
          : `"${el.label || el.selector}" gets clicked again and again. It is probably slow or not responding. Make sure it works and shows feedback (a spinner) instantly.`
        : 'Find and fix broken or confusing elements on this page.',
      principle: 'When something feels hard, people give up, even when they wanted it.',
      action: {
        label: 'Watch these visits',
        view: 'visitors',
        filters: { page: hot.path },
        params: { has: 'frustration' },
      },
    });
  }

  const BENIGN = /ResizeObserver loop|Script error\.?$/i;
  const err = beh.errors.filter((e) => !BENIGN.test(e.message) && e.sessions >= 5)[0];
  if (err) {
    const moneyPage = /checkout|pay|cart|pricing|signup/.test(err.path);
    out.push({
      id: `error-${err.message.slice(0, 40)}`,
      kind: 'warning',
      short: 'A JavaScript error',
      stat: { value: err.sessions.toLocaleString('en-US'), label: 'visitors hit it' },
      subject: { dim: 'page', value: err.path },
      cause: 'Ability',
      title: `A JavaScript error hits ${err.sessions} visitors on ${err.path}`,
      detail: `"${err.message}" happened ${err.count} times.${moneyPage ? ' This is a money page, so every error can be a lost sale.' : ''}`,
      fix: 'Send this error message to your developer. It points to the exact code that fails.',
      action: { label: 'See behavior', view: 'behaviour', filters: { page: err.path } },
    });
  }

  const hes = beh.hesitate.filter((h) => h.sessions >= 10)[0];
  if (hes) {
    out.push({
      id: `hesitation-${hes.selector}`,
      kind: 'opportunity',
      short: 'People hesitate here',
      stat: { value: `${r1(hes.avg_value / 1000)}s`, label: `pause on "${hes.label || hes.selector}"` },
      subject: { dim: 'page', value: hes.path },
      cause: 'Prompt',
      title: `Visitors hesitate on "${hes.label || hes.selector}"`,
      detail: `${hes.sessions} visitors hovered over it for ${r1(hes.avg_value / 1000)}s on average and then did not click (on ${hes.path}).`,
      fix: 'Reduce doubt right next to the button: add the price/plan in the button text, a short guarantee ("cancel anytime", "money-back"), or one line of social proof.',
      principle: 'Hesitation usually means uncertainty about value or risk, not lack of interest.',
      action: {
        label: 'Watch these visits',
        view: 'visitors',
        filters: { page: hes.path },
        params: { has: 'hesitation' },
      },
    });
  }

  const s = beh.scores;
  if (s.sessions >= 50 && s.high_intent_no_purchase_pct >= 5) {
    out.push({
      id: 'intent-no-purchase',
      kind: 'opportunity',
      short: "Ready to buy, didn't",
      stat: { value: `${s.high_intent_no_purchase_pct}%`, label: 'of visits showed buying intent' },
      cause: 'Prompt',
      title: `${s.high_intent_no_purchase_pct}% of visits showed buying intent but didn't buy`,
      detail: `${s.high_intent_no_purchase} visits reached pricing/signup pages, read deeply or compared prices, then left without paying.`,
      fix: 'Give these people a clear next step: a free trial button on the pricing page, a "talk to us" option, or an answer to the top objection right there.',
      principle: 'They wanted it, but nothing asked them at the right moment.',
      action: { label: 'Watch these visits', view: 'visitors', params: { sort: 'intent' } },
    });
  }

  const priceCopies = beh.copies.find((c) => c.type === 'price');
  if (priceCopies && priceCopies.sessions >= 5) {
    out.push({
      id: 'price-copying',
      kind: 'opportunity',
      short: 'Prices get copied',
      stat: { value: `${priceCopies.count}×`, label: 'copied to compare' },
      subject: { dim: 'page', value: priceCopies.path },
      cause: 'Motivation',
      title: `Visitors copied your prices ${priceCopies.count} times`,
      detail: `Copying a price usually means comparing you with competitors (mostly on ${priceCopies.path}).`,
      fix: 'Add a comparison table ("us vs alternatives") on the pricing page, so they don\'t have to leave to compare.',
      principle: 'If you show the comparison yourself, you get to frame it.',
      action: { label: 'See behavior', view: 'behaviour' },
    });
  }

  const slow = beh.vitals.find((v) => v.lcp_p75 > 2500 && v.samples >= 20);
  if (slow) {
    out.push({
      id: `slow-${slow.path}`,
      kind: 'warning',
      short: 'A slow page',
      stat: { value: `${r1(slow.lcp_p75 / 1000)}s`, label: 'to show the main content' },
      subject: { dim: 'page', value: slow.path },
      cause: 'Ability',
      title: `${slow.path} loads slowly`,
      detail: `Measured on ${slow.samples.toLocaleString('en-US')} real visits: a quarter of them waited ${r1(slow.lcp_p75 / 1000)}s or more for the main content (Google's "good" limit is 2.5s). Slow pages lose visitors and rank lower.`,
      fix: 'Compress and resize the biggest image, lazy-load content below the fold, and remove unused scripts.',
      action: { label: 'Page speed', view: 'behaviour' },
    });
  }

  if (before.visitors >= 50) {
    const prevMap = new Map(prevLandings.map((l) => [l.name, l.visitors]));
    const moves = landings
      .map((l) => ({ name: l.name, now: l.visitors, was: prevMap.get(l.name) ?? 0 }))
      .concat(
        prevLandings
          .filter((l) => !landings.some((x) => x.name === l.name))
          .slice(0, 50)
          .map((l) => ({ name: l.name, now: 0, was: l.visitors })),
      )
      .filter(
        (m) =>
          m.name &&
          Math.max(m.now, m.was) >= 30 &&
          Math.abs(m.now - m.was) >= 20 &&
          Math.abs(m.now - m.was) >= 0.5 * Math.max(1, Math.min(m.now, m.was)),
      )
      .map((m) => ({ ...m, conf: confidenceOf(adjusted(pCounts(m.now, m.was), Math.max(1, landings.length))) }))
      .filter((m) => m.conf)
      .sort((a, b) => Math.abs(b.now - b.was) - Math.abs(a.now - a.was));
    const m = moves[0];
    const trafficTitle = out.find((i) => i.id.startsWith('traffic-'))?.title ?? '';
    if (m && !trafficTitle.includes(m.name)) {
      const up = m.now > m.was;
      out.push({
        id: `landing-${up ? 'up' : 'down'}-${m.name}`,
        kind: up ? 'win' : 'warning',
        short: up ? 'A page is taking off' : 'A page lost visitors',
        stat: {
          value: `${up ? '+' : '−'}${Math.abs(m.now - m.was).toLocaleString('en-US')}`,
          label: `visitors starting on ${m.name}`,
        },
        subject: { dim: 'page', value: m.name },
        title: up
          ? `${m.name} brings far more visitors than before`
          : `${m.name} brings far fewer visitors than before`,
        detail: `${m.now.toLocaleString('en-US')} visits started on ${m.name} this period, against ${m.was.toLocaleString('en-US')} in the period before.`,
        fix: up
          ? 'It is probably ranking or being shared. Refresh it, link to it from your home page, and give it one clear next step so the new readers go on.'
          : 'Search Google for its main topic to see if it slipped. If it did, update the content and the title, and link to it from your busiest pages.',
        confidence: m.conf!,
        action: {
          label: up ? 'Where they go next' : 'See this page',
          view: up ? 'journeys' : 'overview',
          ...(up ? { params: { start: m.name } } : { filters: { entry_path: m.name } }),
        },
      });
    }
  }

  const order = { warning: 0, opportunity: 1, win: 2 } as const;
  const first = (i: Insight) => (i.id.startsWith('typed-password-') ? 0 : 1);
  return out
    .sort((a, b) => first(a) - first(b) || order[a.kind] - order[b.kind] || (b.impact ?? 0) - (a.impact ?? 0))
    .slice(0, 12);
}
