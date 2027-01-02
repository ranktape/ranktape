import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { MARKETS } from '@ranktape/shared/src/markets';
import { ApiError, send, toast, useData } from '../../api';
import { Icon } from '../../components/icons';
import { BrandIcon, Flag, SiteIcon } from '../../components/logos';
import { Panes, type PaneDef } from '../../components/Panes';
import { InfoTip } from '../../components/ui';
import { useApp } from '../../context';
import { timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { usePhone } from '../../media';
import { lookPlan } from './LookPlan';
import {
  aiSays,
  googleSays,
  ladder,
  ladderSays,
  lookPrompt,
  openReal,
  overviewSays,
  type AiSide,
  type From,
  type GoogleSide,
  type Look,
  type LooksView,
  type Said,
  type Seen,
  type Side,
} from './lookSay';
import { blocks, type Bit } from './lookText';
import { useCli, useNow } from './shared';

/**
 * See it live: one search, as a customer sees it. One line says where the owner stands on Google, in Google's
 * own AI answer and with ChatGPT, and how strong the websites on page one are beside theirs. Under it the two
 * real pages, each shown the moment it arrives, and under those what to do: the page to make, and easier
 * searches (LookPlan.tsx).
 */

/**
 * Another screen's "See it live": the search it stands for, looked at as soon as this one opens. Never from
 * an address, which could spend a look by itself.
 */
export const lookNext = { query: '' };

/** Rows drawn before the answer is there, so the window has its size from the start. */
const ROWS = [0, 1, 2, 3, 4, 5, 6];

type Shown = 'google' | 'ai';

function Window({
  org,
  l,
  children,
  i,
  busy,
  shown,
}: {
  org: 'Google' | 'ChatGPT';
  l: Look;
  children: ReactNode;
  i: number;
  busy: boolean;
  shown: boolean;
}) {
  return (
    <section
      className={`card rise lk-win min-w-0 flex-col lg:flex ${shown ? 'flex' : 'hidden'}`}
      style={{ '--i': i } as CSSProperties}
      aria-label={`${org} for ${l.query}`}
      aria-busy={busy}
    >
      <header className="flex items-center gap-3 border-b border-[var(--border)] px-4 py-2.5 sm:px-5">
        <BrandIcon name={org} size={20} />
        <span className="min-w-0 flex-1 truncate rounded-full bg-hover px-3.5 py-1.5 text-[15px] text-ink-2">
          {l.query}
        </span>
        <a
          href={openReal(org, l.query, l.from)}
          target="_blank"
          rel="noreferrer noopener"
          title={`Open it on ${org}`}
          aria-label={`Open it on ${org}`}
          className="press grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink"
        >
          <Icon name="external" size={17} />
        </a>
      </header>
      <div className="lk-body no-scrollbar min-w-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5" tabIndex={0}>
        {children}
      </div>
    </section>
  );
}

/** One place the owner can stand, said in a word or two. On a phone it also opens its window. */
function Mark({
  icon,
  name,
  said,
  since,
  on,
  onPress,
}: {
  icon: string;
  name: string;
  said: Said | null;
  since: number | null;
  on: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      aria-pressed={on}
      className="lk-mark press min-w-0 flex-1 text-left lg:pointer-events-none"
      data-good={said?.good || undefined}
    >
      <span className="flex items-center gap-1.5 text-[15px] text-muted sm:gap-2">
        <BrandIcon name={icon} size={16} />
        <span className="truncate">{name}</span>
      </span>
      <span className="lk-word mt-1 block truncate text-[19px] font-semibold tracking-tight sm:text-[25px]">
        {said ? said.text : since ? <Seconds since={since} /> : '–'}
      </span>
    </button>
  );
}

/** Seconds something has been on its way: a wait with a clock is shorter than one without. */
function Seconds({ since }: { since: number }) {
  const now = useNow(1000);
  return (
    <span className="lk-shine tnum" role="status">
      {Math.max(0, Math.round((now - since) / 1000))} s
    </span>
  );
}

/**
 * Page one, by strength, with a line at the owner's own height: whether it can be won is seen before it is
 * read.
 */
function Ladder({ g }: { g: GoogleSide }) {
  const l = ladder(g);
  if (!l) return null;
  const tall = (n: number) => 6 + (n / 100) * 94;
  return (
    <div className="lk-ladder min-w-0">
      <div
        className="relative flex h-[46px] items-end gap-[5px]"
        role="img"
        aria-label={`${ladderSays(l)}. Your strength is ${Math.round(l.you)} of 100.`}
      >
        {l.steps.map((x, i) => (
          <span
            key={`${x.place}${x.host}`}
            title={`#${x.place} ${x.host}: strength ${Math.round(x.strength)}`}
            className="lk-step"
            data-is={x.is}
            style={{ height: `${tall(x.strength)}%`, '--i': i } as CSSProperties}
          />
        ))}
        <span
          aria-hidden
          className="lk-you-line"
          style={{ bottom: `${tall(l.you)}%` }}
          title={`You: ${Math.round(l.you)}`}
        />
      </div>
      <p className="mt-2 truncate text-[15px] text-muted max-lg:hidden">{ladderSays(l)}</p>
    </div>
  );
}

function Glance({
  l,
  shown,
  onShow,
  again,
}: {
  l: Look;
  shown: Shown;
  onShow: (s: Shown) => void;
  again: { label: string; go: () => void } | null;
}) {
  const [g, a] = [l.google, l.ai];
  const here = g.state === 'here' ? g.side : null;
  const since = g.state === 'asking' ? g.since : null;
  return (
    <section
      className="card rise flex flex-col gap-x-8 gap-y-4 p-3 sm:p-4 lg:flex-row lg:items-center lg:px-6"
      style={{ '--i': 1 } as CSSProperties}
      aria-label="Where you stand"
    >
      <div className="flex min-w-0 flex-1 gap-1 sm:gap-3">
        <Mark
          icon="Google"
          name="Google"
          said={here && googleSays(here)}
          since={since}
          on={shown === 'google'}
          onPress={() => onShow('google')}
        />
        {here?.answer !== undefined || since ? (
          <Mark
            icon="Gemini"
            name="Google AI"
            said={here && overviewSays(here)}
            since={since}
            on={shown === 'google'}
            onPress={() => onShow('google')}
          />
        ) : null}
        <Mark
          icon="ChatGPT"
          name="ChatGPT"
          said={a.state === 'here' ? aiSays(a.side) : null}
          since={a.state === 'asking' ? a.since : null}
          on={shown === 'ai'}
          onPress={() => onShow('ai')}
        />
      </div>
      {here && <Ladder key={here.at} g={here} />}
      {again && (
        <button
          type="button"
          onClick={again.go}
          aria-label={again.label}
          title={again.label}
          className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink max-lg:hidden"
        >
          <Icon name="refresh" size={17} />
        </button>
      )}
    </section>
  );
}

function Failed({ why }: { why: string }) {
  return (
    <p className="grid h-full min-h-40 place-items-center px-6 text-center text-[17px] leading-relaxed text-muted">
      {why}
    </p>
  );
}

function Result({ r, i }: { r: Seen; i: number }) {
  const inside = (
    <>
      <span className="flex items-center gap-2.5">
        <SiteIcon domain={r.host} size={18} />
        <span className="min-w-0 truncate text-[15px] text-muted">{r.host}</span>
        {r.who === 'you' && <span className="lk-you">You, #{r.place}</span>}
        {r.who === 'rival' && <span className="text-[15px] text-muted">· a rival</span>}
      </span>
      <span className="mt-1 block text-[18px] font-medium leading-snug text-[var(--lk-link)] [overflow-wrap:anywhere]">
        {r.title}
      </span>
      {r.text && <span className="mt-0.5 line-clamp-2 text-[15px] leading-normal text-ink-2">{r.text}</span>}
    </>
  );
  return (
    <li className="lk-in" data-you={r.who === 'you' || undefined} style={{ '--i': i } as CSSProperties}>
      {r.url || r.door ? (
        <a href={r.url || r.door} target="_blank" rel="noreferrer noopener" className="lk-row press block">
          {inside}
        </a>
      ) : (
        <div className="lk-row">{inside}</div>
      )}
    </li>
  );
}

/** Google's own AI answer, folded the way Google folds it. */
function Overview({ g, names }: { g: GoogleSide; names: string[] }) {
  const [open, setOpen] = useState(false);
  const a = g.answer;
  if (!a) return null;
  return (
    <div className="lk-in mb-5 border-b border-[var(--border)] pb-4" style={{ '--i': 0 } as CSSProperties}>
      <p className="mb-2.5 flex items-center gap-2 text-[15px] text-muted">
        <BrandIcon name="Gemini" size={16} /> AI Overview
      </p>
      <div className="lk-fold" data-open={open || undefined}>
        <Answer text={a.text} names={names} />
      </div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="press mt-2 inline-flex items-center gap-1.5 text-[16px] font-medium text-ink-2 hover:text-ink"
      >
        {open ? 'Less' : 'More'}{' '}
        <Icon
          name="chevronDown"
          size={15}
          className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>
    </div>
  );
}

function GoogleWindow({
  l,
  names,
  shown,
  onLook,
}: {
  l: Look;
  names: string[];
  shown: boolean;
  onLook: ((q: string) => void) | null;
}) {
  const side = l.google;
  const g = side.state === 'here' ? side.side : null;
  return (
    <Window org="Google" l={l} i={2} busy={side.state === 'asking'} shown={shown}>
      {side.state === 'failed' && <Failed why={side.why} />}
      {side.state === 'asking' && (
        <ul aria-hidden>
          {ROWS.map((r) => (
            <li key={r} className="mb-6">
              <span className="lk-ghost block h-4 w-2/5" />
              <span className="lk-ghost mt-2 block h-5" style={{ width: `${88 - ((r * 13) % 34)}%` }} />
            </li>
          ))}
        </ul>
      )}
      {g && (
        <>
          <Overview key={g.at} g={g} names={names} />
          <ol className="space-y-1">
            {g.results.map((r, i) => (
              <Result key={`${r.place}${r.host}`} r={r} i={i + 1} />
            ))}
            {!g.place && (
              <li className="lk-in lk-empty" style={{ '--i': g.results.length } as CSSProperties}>
                Your place on this page is still free
              </li>
            )}
          </ol>
          {Boolean(g.asks?.length) && (
            <div className="mt-6">
              <p className="text-[17px] font-medium">People also ask</p>
              <ul className="mt-2">
                {g.asks!.map((q) => (
                  <li key={q} className="border-t border-[var(--border)]">
                    {onLook ? (
                      <button
                        type="button"
                        onClick={() => onLook(q)}
                        className="lk-near press flex min-h-11 w-full items-center gap-3 py-2 text-left text-[16px]"
                      >
                        <span className="min-w-0 flex-1">{q}</span>
                        <Icon name="arrowRight" size={16} className="lk-go shrink-0" />
                      </button>
                    ) : (
                      <span className="flex min-h-11 items-center py-2 text-[16px]">{q}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </Window>
  );
}

function Bits({ bits }: { bits: Bit[] }) {
  return (
    <>
      {bits.map((b, i) => {
        const t = b.you ? <mark className="lk-name">{b.text}</mark> : b.text;
        const strong = b.bold ? <strong className="font-semibold">{t}</strong> : t;
        return b.href ? (
          <a
            key={i}
            href={b.href}
            target="_blank"
            rel="noreferrer noopener"
            className="underline decoration-[var(--border-strong)] underline-offset-[3px] hover:decoration-current"
          >
            {strong}
          </a>
        ) : (
          <span key={i}>{strong}</span>
        );
      })}
    </>
  );
}

function Answer({ text, names }: { text: string; names: string[] }) {
  return (
    <div className="space-y-2.5 text-[17px] leading-relaxed">
      {blocks(text, names).map((b, i) => {
        const style = { '--i': Math.min(i, 24) } as CSSProperties;
        if (b.is === 'head')
          return (
            <h4 key={i} className="lk-in pt-2 text-[19px] font-semibold leading-snug" style={style}>
              <Bits bits={b.bits} />
            </h4>
          );
        if (b.is === 'item')
          return (
            <p
              key={i}
              className="lk-in grid grid-cols-[22px_minmax(0,1fr)]"
              style={{ ...style, paddingLeft: (b.deep ?? 0) * 20 }}
            >
              <span className="tnum text-muted">{b.mark || '•'}</span>
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <Bits bits={b.bits} />
              </span>
            </p>
          );
        if (b.is === 'row')
          return (
            <p
              key={i}
              className="lk-in grid gap-3 border-b border-[var(--border)] pb-2 text-[16px]"
              style={{ ...style, gridTemplateColumns: `repeat(${b.cells!.length}, minmax(0, 1fr))` }}
            >
              {b.cells!.map((c, k) => (
                <span key={k} className="min-w-0 [overflow-wrap:anywhere]">
                  <Bits bits={c} />
                </span>
              ))}
            </p>
          );
        return (
          <p key={i} className="lk-in [overflow-wrap:anywhere]" style={style}>
            <Bits bits={b.bits} />
          </p>
        );
      })}
    </div>
  );
}

function AiWindow({ l, names, shown }: { l: Look; names: string[]; shown: boolean }) {
  const side: Side<AiSide> = l.ai;
  const a = side.state === 'here' ? side.side : null;
  return (
    <Window org="ChatGPT" l={l} i={3} busy={side.state === 'asking'} shown={shown}>
      {side.state === 'failed' ? (
        <Failed why={side.why} />
      ) : (
        <>
          <p className="mb-5 flex justify-end">
            <span className="max-w-[85%] rounded-[20px] bg-hover px-4 py-2.5 text-[17px] [overflow-wrap:anywhere]">
              {l.query}
            </span>
          </p>
          {side.state === 'asking' && (
            <>
              <p className="lk-shine mb-4 inline-block text-[16px]" title="ChatGPT usually takes 12 to 40 seconds">
                Reading the web
              </p>
              <div aria-hidden>
                {ROWS.map((r) => (
                  <span
                    key={r}
                    className="lk-ghost mt-3 block h-4"
                    style={{ width: `${r % 4 === 3 ? 46 : 96 - ((r * 11) % 19)}%` }}
                  />
                ))}
              </div>
            </>
          )}
          {a && (
            <>
              {(a.searches?.length || a.read > 0) && (
                <p className="lk-in mb-4 text-[16px] leading-relaxed text-muted" style={{ '--i': 0 } as CSSProperties}>
                  {a.searches?.length ? (
                    <>
                      Searched for{' '}
                      {a.searches.slice(0, 3).map((s, i) => (
                        <span key={s}>
                          {i > 0 && ', '}
                          <span className="text-ink-2">“{s.replace(/^["“]|["”]$/g, '')}”</span>
                        </span>
                      ))}
                      {a.read > 0 && ' and read '}
                    </>
                  ) : (
                    'Read '
                  )}
                  {a.read > 0 &&
                    `${a.read} ${a.read === 1 ? 'page' : 'pages'}${a.readYou ? ', one of them yours' : a.named ? '' : ', none of them yours'}`}
                </p>
              )}
              <Answer text={a.text} names={names} />
              {a.sources.length > 0 && (
                <ul
                  className="mt-5 flex flex-wrap gap-2 border-t border-[var(--border)] pt-4"
                  aria-label="Pages it points to"
                >
                  {[...new Map(a.sources.map((s) => [s.host, s])).values()].map((s) => (
                    <li key={s.host}>
                      <a
                        href={s.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        title={s.title || s.url}
                        className="press inline-flex max-w-[220px] items-center gap-2 rounded-full bg-hover px-3 py-1.5 text-[15px]"
                        data-you={s.who || undefined}
                      >
                        <SiteIcon domain={s.host} size={16} />
                        <span className="truncate">{s.host}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </Window>
  );
}

/**
 * Which country's Google, one press away. A phone and a computer both have a good list of countries of their
 * own.
 */
function FromWhere({
  from,
  canEdit,
  onPick,
}: {
  from: From;
  canEdit: boolean;
  onPick: (country: string, language: string) => void;
}) {
  const is = `${from.country} ${from.language}`;
  return (
    <span
      className="lk-from press relative inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[12px] px-2.5 text-[16px] hover:bg-hover"
      title={`Google and ChatGPT as seen from ${from.name}`}
    >
      <Flag code={from.country} size={20} />
      <span className="hidden sm:inline">{from.name}</span>
      {canEdit && (
        <>
          <Icon name="chevronDown" size={15} className="text-muted" />
          <select
            aria-label="Seen from"
            value={is}
            onChange={(e) => onPick(e.target.value.split(' ')[0]!, e.target.value.split(' ')[1]!)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          >
            {MARKETS.flatMap((m) =>
              m.languages.map((x) => (
                <option key={`${m.country} ${x.code}`} value={`${m.country} ${x.code}`}>
                  {m.name}
                  {m.languages.length > 1 ? `, ${x.name}` : ''}
                </option>
              )),
            )}
          </select>
        </>
      )}
    </span>
  );
}

/** On a computer the page to make stands beside the easier searches and the pages others wrote. */
function Plan({ parts }: { parts: Array<PaneDef | null> }) {
  const all = parts.filter((p): p is PaneDef => Boolean(p));
  const page = all.find((p) => p.key === 'page');
  const rest = all.filter((p) => p !== page);
  if (!all.length) return null;
  if (!page)
    return (
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        {rest.map((p) => (
          <div key={p.key}>{p.body}</div>
        ))}
      </div>
    );
  return (
    <div
      className={`grid grid-cols-1 items-start gap-4 ${rest.length ? 'lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]' : ''}`}
    >
      {page.body}
      {rest.length > 0 && (
        <div className="space-y-4">
          {rest.map((p) => (
            <div key={p.key}>{p.body}</div>
          ))}
        </div>
      )}
    </div>
  );
}

export function LookTab() {
  const { base, site, canEdit, isDemo, isShare } = useApp();
  const phone = usePhone();
  const q = useData<LooksView>(`${base}/grow/look`);
  const cli = useCli();
  const [text, setText] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [mine, setMine] = useState<Look | null>(null);
  const [shown, setShown] = useState<Shown>('google');
  const field = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLElement>(null);
  useNow(30_000);
  useLiveEvent<{ type: string }>(base, 'grow', (m) => m.type === 'look' && q.reload());

  const d = q.data;
  const looks = d
    ? [
        ...(mine && !d.looks.some((l) => l.query.toLowerCase() === mine.query.toLowerCase() && l.at >= mine.at)
          ? [mine]
          : []),
        ...d.looks,
      ]
    : [];
  const now = looks.find((l) => l.query.toLowerCase() === open?.toLowerCase()) ?? looks[0] ?? null;
  const asking = Boolean(now && [now.google, now.ai, now.plan].some((x) => x?.state === 'asking'));
  // Behind a proxy that holds the live line back, the answer is still noticed.
  useEffect(() => {
    if (!asking) return;
    const t = setInterval(q.reload, 5000);
    return () => clearInterval(t);
  }, [asking]);

  const can = canEdit && !isDemo && !isShare;
  const look = async (raw: string) => {
    const query = raw.replace(/\s+/g, ' ').trim();
    if (query.length < 2) return field.current?.focus();
    const at = Date.now();
    const before = mine;
    const on = { state: 'asking', since: at } as const;
    setMine({ query, at, google: on, ai: on, plan: on, ways: [], from: d?.from });
    setOpen(query);
    setText('');
    top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    try {
      const l = await send<Look>('POST', `${base}/grow/look`, { query });
      setMine(l);
      setOpen(l.query);
      q.reload();
    } catch (e) {
      setMine(before);
      setOpen(null);
      setText(query);
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };

  const pick = async (country: string, language: string) => {
    try {
      await send('PUT', `${base}/grow/look/market`, { country, language });
      q.reload();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };

  useEffect(() => {
    const next = lookNext.query;
    if (!d || !next) return;
    lookNext.query = '';
    if (d.looks.some((l) => l.query.toLowerCase() === next.toLowerCase())) setOpen(next);
    else if (can && d.on && d.left > 0) void look(next);
    else setText(next);
  }, [d]);

  if (!d) {
    if (q.error) return <div className="grid h-60 place-items-center text-[17px] text-muted">{q.error}</div>;
    return <section className="card h-[132px] p-5 sm:p-8" aria-busy="true" />;
  }
  const press = can && d.on && d.left > 0 ? (query: string) => void look(query) : null;
  // Seen from another country than the one picked now: "look again" shows the difference.
  const moved = Boolean(now?.from && now.from.country + now.from.language !== d.from.country + d.from.language);
  const chips = [
    ...looks.map((l) => ({ q: l.query, had: true })),
    ...(can && d.on ? d.ideas.map((i) => ({ q: i, had: false })) : []),
  ];
  const again = Boolean(now && press && !asking && (moved || Date.now() - now.at > 3 * 60_000));
  const seen = now && (
    <>
      <Glance
        key={`g${now.query}`}
        l={now}
        shown={shown}
        onShow={setShown}
        again={
          again && press
            ? {
                label: moved
                  ? `Look from ${d.from.name}`
                  : `Look again. Seen ${timeAgo(now.at)}${now.from ? ` from ${now.from.name}` : ''}`,
                go: () => press(now.query),
              }
            : null
        }
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" key={now.query}>
        <GoogleWindow l={now} names={d.names} shown={shown === 'google'} onLook={press} />
        <AiWindow l={now} names={d.names} shown={shown === 'ai'} />
      </div>
    </>
  );
  const plan = now
    ? lookPlan({ l: now, domain: site.domain, prompt: lookPrompt(site.domain, cli, now), canEdit: can, onLook: press })
    : [];
  return (
    <div className="space-y-4">
      <section ref={top} className="card rise scroll-mt-28 p-3 sm:p-4" aria-label="Look at a search">
        <form
          className="flex h-[54px] items-center gap-1 rounded-[16px] bg-[var(--sunken)] pl-4 pr-[7px] focus-within:shadow-[0_0_0_2px_var(--ink)]"
          onSubmit={(e) => {
            e.preventDefault();
            void look(text);
          }}
        >
          <label className="flex min-w-0 flex-1 items-center gap-3">
            <span className="sr-only">What would your customer type?</span>
            <Icon name="search" size={19} className="shrink-0 text-muted" />
            <input
              ref={field}
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={200}
              disabled={!can}
              placeholder="Any search"
              className="bare-input min-w-0 flex-1 text-[18px]"
              autoComplete="off"
              enterKeyHint="search"
            />
          </label>
          <FromWhere from={d.from} canEdit={can} onPick={(c, x) => void pick(c, x)} />
          <button
            type="submit"
            aria-label="Look"
            title={
              can && d.on
                ? `${d.left.toLocaleString('en-US')} of ${d.of.toLocaleString('en-US')} looks left. They start again on ${d.again}`
                : 'Look'
            }
            disabled={!can || !d.on || (text.trim().length < 2 && Boolean(text))}
            className="press btn-ink grid h-10 w-10 shrink-0 place-items-center rounded-[12px] disabled:opacity-40"
          >
            <Icon name="arrowRight" size={19} />
          </button>
        </form>
        <div className="mt-2.5 flex items-center gap-2">
          <div className="no-scrollbar -mx-3 flex min-w-0 flex-1 gap-2 overflow-x-auto px-3 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
            {chips.slice(0, 10).map((c) => (
              <button
                key={`${c.had}${c.q}`}
                type="button"
                aria-pressed={c.had && now?.query === c.q}
                onClick={() => (c.had ? setOpen(c.q) : void look(c.q))}
                className="lk-chip press shrink-0"
                data-new={!c.had || undefined}
              >
                {!c.had && <Icon name="plus" size={14} />}
                <span className="truncate">{c.q}</span>
              </button>
            ))}
          </div>
          <span className="max-sm:hidden">
            <InfoTip>
              Google and ChatGPT as somebody {d.from.name ? `in ${d.from.name}` : 'there'} sees them.
              {can && d.on
                ? ` ${d.left.toLocaleString('en-US')} of ${d.of.toLocaleString('en-US')} looks left: they start again on ${d.again}.`
                : ''}
            </InfoTip>
          </span>
        </div>
      </section>

      {now ? (
        phone ? (
          <Panes key={now.query} id="look" panes={[{ key: 'seen', label: 'Seen', icon: 'eye', body: seen }, ...plan]} />
        ) : (
          <>
            {seen}
            <Plan parts={plan} />
          </>
        )
      ) : (
        <section
          className="card rise grid place-items-center px-6 py-16 text-center"
          style={{ '--i': 1 } as CSSProperties}
        >
          <span className="flex items-center gap-4">
            <BrandIcon name="Google" size={34} />
            <BrandIcon name="ChatGPT" size={34} />
          </span>
          <p className="mt-5 max-w-[30ch] text-[20px] font-medium leading-snug">
            {d.on ? 'See what they show when somebody looks for what you sell.' : 'Looking is off on this server.'}
          </p>
        </section>
      )}
    </div>
  );
}
