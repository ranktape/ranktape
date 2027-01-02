import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ApiError, send, toast, useData } from '../../api';
import { useApp } from '../../context';
import { timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { navigate } from '../../router';
import { Icon } from '../../components/icons';
import { CountUp } from '../../components/kit';
import { Lines } from '../../components/Lines';
import { SiteIcon } from '../../components/logos';
import { Panes } from '../../components/Panes';
import { InfoTip, LiveDot, Spinner } from '../../components/ui';
import { runnable } from './pagesAsk';
import { useRace } from './Race';
import { CopyPrompt, useCli } from './shared';
import { RIVALS_VERSION } from '@ranktape/engine/types';
import type { Report, Rival, TestJob } from './types';
import { TheirPages } from './RivalNews';

/**
 * You and your rivals, side by side, the way a shopping AI meets you: does AI name you, what do you charge,
 * can an AI get in, can a machine read your product. One row each. A row opens to what to do about it.
 */

type State = 'pass' | 'fail' | 'unknown';
interface Road {
  kind: 'shopify' | 'woocommerce' | 'other';
  product: { name: string; price: string | null; currency: string | null; url: string } | null;
  steps: Array<{ id: string; state: State; reason?: string; url?: string }>;
  signals: { productData: boolean; ucp: boolean; acp: boolean; llmsTxt: boolean };
}
/** What the site offers, area by area, as the owner's AI mapped it (save_product_profile). */
interface Profile {
  at: number;
  agent?: string;
  oneLine: string;
  audience: string;
  unique: string[];
  areas: Array<{ name: string; searches: string[]; pages: string[]; rivals: Array<{ name: string; url: string }> }>;
}
interface RivalsData {
  looks: { at: number; rows: Array<{ name: string; url: string; road: Road | null }> } | null;
  you: (Road & { at: number }) | null;
  named: Array<{ name: string; count: number; you: boolean }>;
  /** the ones the owner named (Race.tsx) */
  given?: Array<{ name: string; url: string }>;
  profile?: Profile | null;
  running: boolean;
}

interface Row {
  key: string;
  name: string;
  url: string;
  /** the product area this rival competes in, when the site is mapped */
  area?: string;
  you: boolean;
  named: number;
  price: string | null;
  door: State | null;
  data: State | null;
  guide: State | null;
  rival?: Rival;
}

const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

const priceOf = (road: Road | null, seen?: string): string | null => {
  const p = road?.product;
  if (p?.price) return `${p.currency ? `${p.currency} ` : ''}${p.price}`;
  return seen || null;
};

type Mark = 'door' | 'data' | 'guide';
const MARKS: Array<[Mark, string, string]> = [
  ['door', 'robot', 'Lets AI shoppers in'],
  ['data', 'card', 'A machine can read its price'],
  ['guide', 'note', 'Has a guide for AI (llms.txt)'],
];
const SAYS: Record<State, string> = { pass: 'yes', fail: 'no', unknown: "couldn't tell" };

/** What an AI can do there: dark is yes, pale is no. Red only on your own line, where you can change it. */
function Marks({ r }: { r: Row }) {
  return (
    <span className="flex items-center gap-2.5">
      {MARKS.map(([key, icon, means]) => {
        const state = r[key] ?? 'unknown';
        return (
          <span
            key={key}
            role="img"
            aria-label={`${means}: ${SAYS[state]}`}
            title={`${means}: ${SAYS[state]}`}
            className={
              state === 'pass' ? 'text-ink' : state === 'fail' && r.you ? 'text-down-bad' : 'text-faint opacity-60'
            }
          >
            <Icon name={icon} size={18} strokeWidth={state === 'pass' ? 2.1 : 1.6} />
          </span>
        );
      })}
    </span>
  );
}

/** "For [who it is for], ..." reads as a sentence with blanks to fill, not as brackets. */
function Blanks({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\[[^\]]+\])/).map((part, i) =>
        /^\[.+\]$/.test(part) ? (
          <span key={i} className="box-decoration-clone rounded-lg bg-[var(--s1-bar)] px-2 font-medium text-muted">
            {part.slice(1, -1)}
          </span>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

/**
 * What a rival says it is, in its own words: its page title without its own name ("Your shortcut to
 * everything").
 */
export function ownWords(r: Pick<Rival, 'name' | 'title' | 'h1' | 'description'>): string {
  const name = r.name.toLowerCase();
  const parts = [r.title, r.h1]
    .flatMap((t) => (t ?? '').split(/\s+[-–—|:·]\s+|:\s+/))
    .map((x) => x.trim())
    .filter(Boolean);
  const said =
    parts.find(
      (x) =>
        x.toLowerCase() !== name &&
        !/^github$/i.test(x) &&
        x.length >= 8 &&
        !x.toLowerCase().startsWith(`${name} `) &&
        !/\//.test(x),
    ) ?? parts.find((x) => x.toLowerCase() !== name && x.length >= 8 && !/\//.test(x));
  return (said ?? '').replace(/&amp;/g, '&').slice(0, 70);
}

/**
 * What is under a rival: what it says it is, what an AI can do there, and the page about it that brings its
 * people to you.
 */
function Opened({ r, domain, you }: { r: Row; domain: string; you: string }) {
  const host = hostOf(r.url);
  const page = r.rival?.yourPage;
  // A page about them already exists: make it better, don't start a second one. Words only: the page keeps
  // its look.
  const prompt = r.rival
    ? page
      ? `Improve my page ${page} on ${domain}, about ${r.name}. Read their site first${r.url ? ` (${r.url})` : ''} and my page as it is now. Make sure it answers what people searching "${r.name.toLowerCase()} alternative" want to know in its first lines, states only things you can show, says what ${r.name} does better too (people trust that), and leads with what only ${you} does. Change the words, the facts and the links only: keep the page's design, layout and look exactly as they are. Work on a local copy and don't deploy until I've looked at it.`
      : `Build an honest comparison page, ${you} vs ${r.name}, on ${domain} at /vs/${r.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}. Use my existing page template so it looks like the rest of my site, and run it locally only. Read their site first${r.url ? ` (${r.url})` : ''}, and only state things you can show. Say what they do better too: people trust that. Lead with what only we do. Don't deploy until I've looked at it.`
    : '';
  const link =
    'press inline-flex h-10 max-w-full items-center gap-2 rounded-xl bg-hover px-3.5 text-[15px] font-medium';
  return (
    <div className="fade-in px-1.5 pb-5 pt-1 sm:px-2.5">
      {r.rival?.h1 && <p className="mb-3 max-w-[62ch] text-[16px] text-ink-2">{r.rival.h1}</p>}
      <ul className="grid grid-cols-1 gap-x-8 gap-y-1.5 text-[16px] sm:grid-cols-3">
        {MARKS.map(([key, , means]) => {
          const state = r[key] ?? 'unknown';
          return (
            <li key={key} className={`flex items-center gap-2.5 ${state === 'pass' ? '' : 'text-muted'}`}>
              <Icon
                name={state === 'pass' ? 'check' : state === 'fail' ? 'x' : 'minus'}
                size={16}
                className={`shrink-0 ${state === 'pass' ? 'text-up-good' : state === 'fail' && r.you ? 'text-down-bad' : ''}`}
              />
              {means}
            </li>
          );
        })}
        {r.price && <li className="text-muted sm:hidden">{r.price}</li>}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {r.you ? (
          <button
            type="button"
            onClick={() => navigate({ view: 'grow', params: { tab: 'checkout' } })}
            className={link}
          >
            Your checkout <Icon name="arrowRight" size={15} />
          </button>
        ) : (
          <>
            {prompt && (
              <CopyPrompt
                text={prompt}
                id={`vs-${r.name}`}
                label={page ? 'Improve your page' : 'Build a compare page'}
              />
            )}
            {page && (
              <a href={`https://${domain}${page}`} target="_blank" rel="noreferrer" className={link}>
                <span className="truncate">{page}</span>{' '}
                <Icon name="external" size={15} className="shrink-0 text-muted" />
              </a>
            )}
            {host && (
              <a href={r.url} target="_blank" rel="noreferrer" className={link}>
                <span className="truncate">{host}</span>{' '}
                <Icon name="external" size={15} className="shrink-0 text-muted" />
              </a>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The job that maps the market: every page read, each kind of product with its searches, pages and real
 * rivals.
 */
export const mapRequest = (domain: string, cli: string): string =>
  runnable(
    `Map ${domain} for RankTape: read every page of the site (its sitemap lists them), then save each kind of product it offers, the searches people type for each, its pages about each, and each area's real rivals with their own websites, opened and checked. Leave out anything you could not confirm. Change nothing on the site. Save it with RankTape's tool save_product_profile, or in a terminal with \`ranktape grow map save --file map.json\` (\`ranktape grow map --help\` shows its shape).`,
    cli,
  );

const Chips = ({ title, words, dark }: { title: string; words: string[]; dark?: boolean }) =>
  words.length ? (
    <div className="mt-4">
      <h3 className="mb-2 text-[15px] text-muted">{title}</h3>
      <div className="flex flex-wrap gap-1.5">
        {words.map((w) => (
          <span
            key={w}
            className={`rounded-xl px-3 py-1.5 text-[16px] ${dark ? 'bg-s1 font-medium text-on-s1' : 'bg-hover'}`}
          >
            {w}
          </span>
        ))}
      </div>
    </div>
  ) : null;

/**
 * Who else they could choose: on Google, in AI answers, what is new on their sites, and what only you can
 * say.
 */
export function RivalsTab({
  report,
  job,
  onTest,
  needs,
}: {
  report: Report | null;
  job?: TestJob | null;
  onTest?: () => void;
  needs: ReactNode;
}) {
  const race = useRace();
  const ai = useInAi(report, job ?? null, onTest);
  return (
    <div className="space-y-4">
      {job && report && (
        <section className="card rise flex items-center gap-3.5 px-5 py-4">
          <LiveDot />
          <div className="min-w-0 flex-1">
            <div className="text-[16px] font-medium">Reading your site and your rivals again</div>
            <div className="truncate text-[15px] text-muted">
              {job.step}
              {job.of ? ` · ${job.done ?? 0} of ${job.of}` : ''}
            </div>
          </div>
        </section>
      )}
      <Panes
        id="rivals"
        panes={[
          ...race,
          { key: 'ai', label: 'In AI', icon: 'ai', body: ai ? ai.card : needs },
          report && {
            key: 'new',
            label: 'New',
            icon: 'note',
            body: (
              <div className={ai?.words ? 'grid grid-cols-1 items-start gap-4 lg:grid-cols-2' : ''}>
                <TheirPages />
                {ai?.words}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}

/**
 * You and your rivals the way a shopping AI meets you, and the words each of you uses. Nothing before the
 * site was tested once.
 */
function useInAi(
  report: Report | null,
  job: TestJob | null,
  onTest?: () => void,
): { card: ReactNode; words: ReactNode } | null {
  const { base, canEdit, isDemo, site } = useApp();
  const q = useData<RivalsData>(report ? `${base}/grow/rivals` : null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  // One area at a time, or all of them.
  const [area, setArea] = useState<string | null>(null);
  const profile = q.data?.profile ?? null;
  const cli = useCli();
  const mapAsk = mapRequest(site.domain, cli);
  const reload = useRef(q.reload);
  reload.current = q.reload;
  const edit = canEdit && !isDemo;
  const running = busy || Boolean(q.data?.running);
  const given = q.data?.given ?? [];
  const tests = report?.rivals.rivals ?? [];
  const hasRivals =
    given.length > 0 || tests.some((r) => r.url) || Boolean(profile?.areas.some((a) => a.rivals.length));

  const look = async (quiet = false) => {
    setBusy(true);
    try {
      await send('POST', `${base}/grow/rivals`);
      reload.current();
    } catch (e) {
      setBusy(false);
      if (!quiet && !(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };

  useLiveEvent<{ type: string }>(base, 'grow', (m) => {
    if (m.type === 'rivals' || m.type === 'checkout' || m.type === 'profile') {
      setBusy(false);
      reload.current();
    }
  });
  // A list made the old way (only rivals whose site could be guessed from their name) is made again once, by
  // itself: the new way keeps every rival the owner wrote a page about, at the address that page links to.
  const remade = useRef(false);
  const version = report?.rivals.version ?? 1;
  useEffect(() => {
    if (remade.current || !report || !edit || !onTest || job || version >= RIVALS_VERSION) return;
    remade.current = true;
    onTest();
  }, [version, edit, job]);
  // The first time, look by itself.
  const started = useRef(false);
  useEffect(() => {
    if (!q.data || q.data.looks || q.data.running || !edit || !hasRivals || started.current) return;
    started.current = true;
    void look(true);
  }, [q.data, edit, hasRivals]);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => reload.current(), 4000);
    return () => clearInterval(t);
  }, [running]);
  useEffect(() => {
    if (q.data && !q.data.running) setBusy(false);
  }, [q.data]);

  if (!report) return null;
  const v = report.rivals;
  const d = q.data;
  const namedOf = (n: string) => d?.named.find((x) => x.name.toLowerCase() === n.toLowerCase())?.count ?? 0;
  // The mapped rivals of every area first, each with its area; then any the test found that the map doesn't
  // hold.
  const tested = new Map(v.rivals.map((r) => [r.name.toLowerCase(), r]));
  const listedSeen = new Set<string>();
  const listed = [
    ...given.map((r) => ({
      ...r,
      area:
        profile?.areas.find((a) =>
          a.rivals.some((x) => x.name.toLowerCase() === r.name.toLowerCase() || hostOf(x.url) === hostOf(r.url)),
        )?.name ?? '',
    })),
    ...(profile?.areas ?? []).flatMap((a) => a.rivals.map((r) => ({ name: r.name, url: r.url, area: a.name }))),
    ...v.rivals.map((r) => ({ name: r.name, url: r.url, area: '' })),
  ].filter((x) => {
    // The same rival twice: by name, or by address when the names differ.
    const keys = [x.name.toLowerCase(), hostOf(x.url)].filter(Boolean);
    if (keys.some((k) => listedSeen.has(k))) return false;
    for (const k of keys) listedSeen.add(k);
    return true;
  });
  const names = (v.namesSeen ?? []).filter((n) => !listedSeen.has(n.toLowerCase()));

  if (d && !given.length && !v.rivals.length && !names.length && !profile?.areas.some((a) => a.rivals.length)) {
    return {
      card: (
        <section className="card rise p-4 sm:p-6">
          <h2 className="text-[24px] font-semibold leading-tight tracking-tight">Not sure who they are?</h2>
          <p className="mt-2 max-w-[56ch] text-[16px] text-muted">
            Your AI reads every page and finds the real rivals in each thing you offer.
          </p>
          <div className="mt-5">
            <CopyPrompt primary text={mapAsk} label="Give it to my AI" />
          </div>
        </section>
      ),
      words: null,
    };
  }

  // A site that didn't answer says nothing about what it lets in: only a real "no" is a no.
  const away = (road: Road | null | undefined) => road?.steps[0]?.reason === 'unreachable';
  const state = (road: Road | null | undefined, pick: (r: Road) => State): State | null =>
    road && !away(road) ? pick(road) : null;
  const marksOf = (road: Road | null | undefined) => ({
    door: state(road, (r) => r.steps[0]?.state ?? 'unknown'),
    data: state(road, (r) => (r.signals.productData ? 'pass' : 'fail')),
    guide: state(road, (r) => (r.signals.llmsTxt ? 'pass' : 'fail')),
  });
  const mine: Row = {
    key: 'you',
    name: report.brand.name,
    url: `https://${site.domain}`,
    you: true,
    named: d?.named.find((x) => x.you)?.count ?? 0,
    price: priceOf(d?.you ?? null),
    ...marksOf(d?.you),
  };
  const theirs = listed
    .map((x): Row => {
      const r = tested.get(x.name.toLowerCase());
      const road = d?.looks?.rows.find((y) => y.name.toLowerCase() === x.name.toLowerCase())?.road ?? null;
      return {
        key: x.name,
        name: x.name,
        url: x.url || r?.url || '',
        area: x.area,
        you: false,
        named: namedOf(x.name),
        price: priceOf(road, r?.priceSeen),
        ...marksOf(road),
        rival: r,
      };
    })
    .filter((r) => !area || r.area === area);
  const rows = [mine, ...theirs].sort(
    (a, b) => b.named - a.named || Number(b.you) - Number(a.you) || a.name.localeCompare(b.name),
  );
  const most = Math.max(1, ...rows.map((r) => r.named));
  const ahead = theirs.filter((r) => r.named > mine.named).length;
  const shut = theirs.filter((r) => r.door === 'fail');
  const shared = [...new Set([...v.theyAllSay, ...v.everyoneSays])].slice(0, 14);
  // What only this site does: the owner's AI's own words when it mapped the site, else the phrases only the
  // site uses.
  const only = (profile?.unique.length ? profile.unique : v.onlyYou).slice(0, 14);

  const card = (
    <section
      className="card rise p-4 sm:p-6"
      style={{ '--i': 2 } as CSSProperties}
      aria-label="You and your rivals in AI answers"
    >
      <header className="flex min-h-9 items-center gap-1">
        <h2 className="card-h">In AI answers</h2>
        <InfoTip>
          How many AI answers named each of you in the last 28 days. The pictures say what an AI can do on each site:
          {MARKS.map(([key, icon, means]) => (
            <span key={key} className="mt-1.5 flex items-center gap-2">
              <Icon name={icon} size={16} className="shrink-0 text-ink" /> {means}
            </span>
          ))}
          <span className="mt-1.5 block">Dark is yes, pale is no or couldn't tell.</span>
        </InfoTip>
        <span className="flex-1" />
        {edit && !profile && (
          <CopyPrompt icon text={mapAsk} id="map-product" label="Map what I offer, each with its real rivals" />
        )}
        {edit && hasRivals && (
          <button
            type="button"
            onClick={() => void look()}
            disabled={running}
            aria-label="Look again"
            title={`Look again${d?.looks ? `. Looked ${timeAgo(d.looks.at)}` : ''}`}
            className="press grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
          >
            {running ? <Spinner /> : <Icon name="refresh" size={18} />}
          </button>
        )}
      </header>
      {profile && profile.areas.length > 1 && (
        <div
          className="no-scrollbar -mx-4 mb-1 mt-2 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0"
          title={`Mapped${profile.agent ? ` by ${profile.agent}` : ''} ${timeAgo(profile.at)}`}
        >
          {[null, ...profile.areas.map((a) => a.name)].map((name) => (
            <button
              key={name ?? 'all'}
              type="button"
              onClick={() => setArea(name)}
              aria-pressed={area === name}
              className="lk-chip press shrink-0"
            >
              <span className="truncate">{name ?? 'Everything'}</span>
            </button>
          ))}
        </div>
      )}
      {theirs.length > 0 && (
        <div className="stand">
          <span className="stand-now">
            <span className="num">
              <CountUp value={ahead} format={(n) => String(Math.round(n))} />
            </span>
            <span className="text-[18px] font-medium text-muted">of {theirs.length} ahead of you</span>
          </span>
        </div>
      )}
      <Lines
        rows={rows}
        id={(r) => r.key}
        icon={(r) =>
          hostOf(r.url) ? (
            <SiteIcon domain={hostOf(r.url)} size={24} />
          ) : (
            <span className="grid h-6 w-6 place-items-center rounded-md bg-hover text-[15px] font-semibold">
              {r.name[0]}
            </span>
          )
        }
        name={(r) => (r.you ? 'You' : r.name)}
        note={(r) => r.area || (r.rival ? ownWords(r.rival) : '')}
        bar={(r) => (r.named / most) * 100}
        hue={(r) => (r.you ? 'var(--d1)' : 'var(--prev)')}
        cols={[
          {
            key: 'n',
            head: 'Named',
            w: 62,
            phone: 34,
            strong: true,
            get: (r) => r.named,
            title: () => 'AI answers that named it, 28 days',
          },
          {
            key: 'price',
            head: 'Price',
            w: 110,
            phone: 0,
            get: (r) => <span className="truncate">{r.price ?? '–'}</span>,
            title: () => 'Price seen on their pages',
          },
          { key: 'marks', head: 'For AI', w: 92, phone: 78, get: (r) => <Marks r={r} /> },
        ]}
        onOpen={(r) => setOpen(open === r.key ? null : r.key)}
        isOpen={(r) => open === r.key}
        body={(r) => <Opened r={r} domain={site.domain} you={report.brand.name} />}
      />
      {shut.length > 0 && (
        <p className="mt-2 flex items-center gap-2.5 px-1.5 text-[16px] text-muted sm:px-2.5">
          <Icon name="lock" size={17} className="shrink-0" /> {shut.map((r) => r.name).join(', ')}{' '}
          {shut.length === 1 ? 'keeps' : 'keep'} AI out. An opening for you.
        </p>
      )}
    </section>
  );
  const words =
    only.length || shared.length || v.positioning || names.length ? (
      <section
        className="card rise min-w-0 p-4 sm:p-6"
        style={{ '--i': 3 } as CSSProperties}
        aria-label="Your words and theirs"
      >
        <header className="flex h-9 items-center gap-1">
          <h2 className="card-h">Your words</h2>
          <InfoTip>
            {v.positioning
              ? 'One sentence that says who you are. Fill the grey part with the one thing only you do, and open your home page with it.'
              : 'What only your site says, and what everybody in your market says.'}
          </InfoTip>
        </header>
        {v.positioning && (
          <p className="mt-1 max-w-3xl text-[19px] font-semibold leading-snug tracking-tight">
            <Blanks text={v.positioning} />
          </p>
        )}
        <Chips title={profile?.unique.length ? 'Only you do' : 'Only you say'} words={only} dark />
        <Chips title="Everyone says" words={shared} />
        <Chips title="Also comes up" words={names.slice(0, 16)} />
      </section>
    ) : null;
  return { card, words };
}
