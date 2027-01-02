import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  fromAddress,
  isEmpty,
  partsOf,
  siftAllJob,
  toAddress,
  without,
  type Sift,
  type SiftAnswer,
  type SiftAsked,
  type SiftDot,
  type SiftedSite,
} from '@ranktape/shared/src/sift';
import { ApiError, getJSON, send, toast, useData } from '../../api';
import { Icon } from '../../components/icons';
import { CountUp } from '../../components/kit';
import { SiteIcon } from '../../components/logos';
import { openPane, Panes, showPane } from '../../components/Panes';
import { Sign } from '../../components/Sign';
import { InfoTip, Select, Spinner, Tabs } from '../../components/ui';
import { useApp } from '../../context';
import { compact, money } from '../../format';
import { navigate, setParams } from '../../router';
import { NoGoogle } from './NoGoogle';
import { usePhone } from '../../media';
import { CopyPrompt } from './shared';
import { marked } from './falling';
import { Sieve } from './Sieve';
import { bandCounts, canSay, dotStays, SiftField } from './SiftField';
import { BTN, BTN_QUIET, pageName, ShowAll } from './trafficKit';
import type { TrafficView } from './trafficTypes';

/**
 * Searches: Google's Search Console asked with a press instead of a formula (packages/shared/src/sift.ts has
 * the questions, Sieve.tsx the picture). What is asked stands in the address, so it can be sent to a client.
 */

const SPANS: Array<[value: string, name: string, onPhone: string]> = [
  ['28', 'Last 28 days', '28 days'],
  ['90', 'Last 3 months', '3 months'],
  ['480', 'Last 16 months', '16 months'],
];
const n0 = (n: number) => n.toLocaleString('en-US');
const many = (n: number, one: string, more: string) => `${n0(n)} ${n === 1 ? one : more}`;
const SERP_WORDS: Record<string, string> = {
  open: 'Open for a young site',
  closed: 'Held by big names',
  contested: 'Crowded',
};
const ALL = { match: [], skip: [], beyond: [] };

/** The answer to what is asked, and the dots it is about. The dots are fetched once for the same days. */
function useSift(base: string, sift: Sift, on: boolean) {
  const sig = toAddress(sift);
  const about = `${base} ${sift.days ?? 90} ${sift.country ?? ''} ${sift.device ?? ''}`;
  const have = useRef<{ about: string; base: string; dots: SiftDot[] }>({ about: '', base: '', dots: [] });
  const [anew, setAnew] = useState('');
  // Decided once for each question, or the first answer would be asked for a second time without its dots.
  const url = useMemo(
    () =>
      on
        ? `${base}/sift?sift=${encodeURIComponent(JSON.stringify(sift))}${have.current.about !== about || anew === about ? '&dots=1' : ''}`
        : null,
    // `sig` is the question. eslint-disable-next-line react-hooks/exhaustive-deps
    [base, sig, about, on, anew],
  );
  const q = useData<SiftAnswer>(url);
  const a = q.data;
  if (a?.dots && a.base !== have.current.base) have.current = { about, base: a.base, dots: a.dots };
  // Numbers of another day came without their dots: ask for both.
  const stale = Boolean(
    a && a.state === 'ready' && !a.dots && a.base !== have.current.base && toAddress(a.sift) === sig,
  );
  useEffect(() => {
    if (stale) setAnew(about);
  }, [stale, about]);
  return { q, answer: a, dots: have.current.dots, fresh: Boolean(a && toAddress(a.sift) === sig) };
}

export function SearchesPart({ v, canEdit, onChange }: { v: TrafficView; canEdit: boolean; onChange: () => void }) {
  const phone = usePhone();
  const { base, route, sites, site } = useApp();
  const asked = route.params.sift ?? '';
  const sift = useMemo(() => fromAddress(asked), [asked]);
  const everywhere = route.params.sites === 'all' && sites.length > 1;
  const setSift = (s: Sift) => setParams({ sift: toAddress(s) || null });
  const { q, answer, dots, fresh } = useSift(base, sift, Boolean(v.google) && !everywhere);

  const [pressed, setPressed] = useState<{ q: string } | null>(null);
  // What the dots can say themselves shows at once; the server's answer follows and settles it.
  const last = useRef<boolean[]>([]);
  const on = useMemo(() => {
    if (fresh && answer?.on !== undefined && answer.state === 'ready') last.current = marked(answer.on, dots.length);
    else if (canSay(sift)) last.current = dots.map((d) => dotStays(d, sift));
    else if (last.current.length !== dots.length) last.current = dots.map(() => true);
    return last.current;
  }, [answer, dots, fresh, sift]);

  if (!v.google) return <NoGoogle v={v} canEdit={canEdit} />;
  const tools = (
    <div
      className={`flex shrink-0 items-center gap-2.5 ${sites.length > 1 ? 'max-sm:w-full max-sm:flex-row-reverse max-sm:justify-between' : ''}`}
    >
      {sites.length > 1 && (
        <Tabs
          size="md"
          value={everywhere ? 'all' : 'one'}
          options={[
            ['one', 'This website'],
            ['all', `All ${sites.length}`],
          ]}
          onChange={(t) => setParams({ sites: t === 'all' ? 'all' : null })}
        />
      )}
      <Select
        aria-label="Days"
        value={String(sift.days && sift.days <= 45 ? 28 : sift.days && sift.days > 200 ? 480 : 90)}
        onChange={(e) => setSift({ ...sift, days: e.target.value === '90' ? undefined : Number(e.target.value) })}
        className="!h-12 w-auto !text-[16px]"
      >
        {SPANS.map(([d, name, short]) => (
          <option key={d} value={d}>
            {phone ? short : name}
          </option>
        ))}
      </Select>
    </div>
  );
  const field = (
    <SiftField
      sift={sift}
      onSift={setSift}
      answer={everywhere ? null : answer}
      dots={dots}
      whole={dots.length > 0 && answer?.searches === dots.length}
      formula={answer && fresh ? answer.formula : ALL}
      right={tools}
    />
  );

  if (everywhere)
    return (
      <section className="card rise p-4 sm:p-7">
        {field}
        <EveryWebsite sift={sift} cli={v.cli} canEdit={canEdit} />
      </section>
    );
  if (!answer)
    return (
      <section className="card grid h-[560px] place-items-center p-6 text-[17px] text-muted">
        {q.error ?? <Spinner />}
      </section>
    );
  if (answer.state === 'none' || !answer.searches)
    return (
      <section className="card rise p-6 sm:p-10">
        <h2 className="text-[24px] font-semibold tracking-tight">No searches yet</h2>
        <p className="mt-2 max-w-[52ch] text-[16px] text-muted">
          Google names them two or three days after it showed your site.
        </p>
      </section>
    );

  const inPicture = fresh ? answer.bands : bandCounts(dots, on);
  return (
    <section className="card rise p-4 sm:p-6">
      {field}
      <div className="mt-5 grid grid-cols-1 items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1fr)]">
        <Panes
          id="searches"
          className=""
          panes={[
            {
              key: 'picture',
              label: 'Picture',
              icon: 'visitors',
              body: (
                <div className="lg:sticky lg:top-[76px]">
                  <Sieve
                    dots={dots}
                    on={on}
                    bands={inPicture}
                    place={sift.place}
                    onPlace={(place) => setSift({ ...sift, place: place ?? undefined })}
                    onPick={(query) => {
                      setPressed({ q: query });
                      openPane('searches', 'list');
                    }}
                    picked={pressed?.q ?? null}
                    falls={answer.searches - answer.stays.searches}
                    label={`${answer.searches} searches by place in Google and times shown. ${answer.stays.searches} stay.`}
                  />
                </div>
              ),
            },
            {
              key: 'list',
              label: 'Searches',
              icon: 'menu',
              body: (
                <Answer
                  key={site.id}
                  a={answer}
                  pressed={pressed}
                  sift={sift}
                  setSift={setSift}
                  busy={!fresh}
                  v={v}
                  canEdit={canEdit}
                  onChange={onChange}
                />
              ),
            },
          ]}
        />
      </div>
    </section>
  );
}

// what stays

const FEW = 10;

function Answer({
  a,
  pressed,
  sift,
  setSift,
  busy,
  v,
  canEdit,
  onChange,
}: {
  a: SiftAnswer;
  pressed: { q: string } | null;
  sift: Sift;
  setSift: (s: Sift) => void;
  busy: boolean;
  v: TrafficView;
  canEdit: boolean;
  onChange: () => void;
}) {
  const { base, site } = useApp();
  const [open, setOpen] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [like, setLike] = useState<string[]>([]);
  const [looking, setLooking] = useState(false);
  /** why nothing more was found like them, said where it was asked */
  const [sorry, setSorry] = useState<string | null>(null);
  const pick = (q: string) => {
    setSorry(null);
    setLike((x) => (x.includes(q) ? x.filter((y) => y !== q) : [...x, q].slice(-5)));
  };
  const sig = toAddress(a.sift);
  useEffect(() => setAll(false), [sig]);
  // A dot was pressed: the question it belongs to opens, wherever it stands in the list.
  const groups = useRef(a.groups);
  groups.current = a.groups;
  useEffect(() => {
    const g = pressed && groups.current.find((x) => x.rows.some((r) => r.q === pressed.q));
    if (!g) return;
    setOpen(g.q);
    setFocus(g.q);
  }, [pressed]);

  const first = all ? a.groups : a.groups.slice(0, FEW);
  const opened = open ? a.groups.find((g) => g.q === open) : undefined;
  const rows = opened && !first.includes(opened) ? [opened, ...first] : first;
  const following = new Set(v.tracked.map((t) => t.keyword));
  const findLike = async () => {
    setLooking(true);
    try {
      const r = await getJSON<SiftAnswer>(
        `${base}/sift?${like.map((q) => `like=${encodeURIComponent(q)}`).join('&')}${sift.days ? `&days=${sift.days}` : ''}`,
      );
      setLike([]);
      setSift(r.sift);
    } catch (e) {
      setSorry((e as Error).message);
    } finally {
      setLooking(false);
    }
  };
  const s = a.stays;
  const hidden = a.all ? a.all.shown - s.shown : 0;

  return (
    // Only an answer that is really slow greys the last one: a flicker at every press says nothing.
    <div
      className="min-w-0"
      style={{ opacity: busy ? 0.55 : 1, transition: busy ? 'opacity 0.2s 0.3s' : 'opacity 0.1s' }}
    >
      <div className="flex min-h-10 items-center gap-2">
        <span className="flex items-baseline gap-2" data-stays={busy ? undefined : s.searches}>
          <span className="num text-[32px]">
            <CountUp value={s.searches} format={n0} />
          </span>
          <span className="text-[17px] font-semibold tracking-tight">{s.searches === 1 ? 'search' : 'searches'}</span>
        </span>
        {hidden > 0 && isEmpty(sift) && (
          <InfoTip side="left">
            Google names only part of what people search. It showed you {n0(a.all!.shown)} times in all; these are the
            searches it names.
          </InfoTip>
        )}
        <span className="flex-1" />
        {canEdit && a.job && <CopyPrompt icon text={a.job} label="Give them to my AI" id="sift" />}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-5 gap-y-1" hidden={!s.searches}>
        <span className="steps-fact" title={`Shown ${many(s.shown, 'time', 'times')}`}>
          <Icon name="eye" size={18} className="text-muted" />
          <b className="num">{compact(s.shown)}</b>
        </span>
        <span className="steps-fact" title={s.clicks ? many(s.clicks, 'click', 'clicks') : 'No clicks'}>
          <Icon name="click" size={18} className="text-muted" />
          <b className="num">{compact(s.clicks)}</b>
        </span>
        {s.money ? (
          <span className="steps-fact" title="What visits from Google bring on these pages, times these clicks">
            <Icon name="money" size={18} className="text-muted" />
            <b className="num">{money(s.money, site.currency, { compact: true })}</b>
          </span>
        ) : null}
      </div>

      {!a.groups.length ? (
        <Nothing sift={sift} setSift={setSift} />
      ) : (
        <div className="-mx-3 mt-4">
          <table className="t-tbl sv-tbl">
            <thead>
              <tr>
                <th className="w-9 !pr-0" aria-label="Pick" />
                <th>Place</th>
                <th>Search</th>
                <th className="!text-right">Shown</th>
                <th className="hidden !text-right sm:table-cell">Clicks</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => (
                <Question
                  key={g.q}
                  g={g}
                  v={v}
                  canEdit={canEdit}
                  open={open === g.q}
                  focus={focus === g.q}
                  picked={like.includes(g.q)}
                  onPick={() => pick(g.q)}
                  onToggle={() => {
                    setFocus(null);
                    setOpen(open === g.q ? null : g.q);
                  }}
                  following={following.has(g.q.toLowerCase())}
                  onChange={onChange}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {a.groups.length > first.length && <ShowAll n={a.groups.length} onClick={() => setAll(true)} />}
      {like.length > 0 && (
        <div className="sv-like pop fade-in">
          <span className="min-w-0 flex-1 text-[17px] leading-snug" role="status">
            {sorry ?? (like.length === 1 ? 'Pick one more like it' : `${like.length} picked`)}
          </span>
          {like.length > 1 && !sorry && (
            <button
              type="button"
              disabled={looking}
              onClick={() => void findLike()}
              className="btn-ink press inline-flex h-10 items-center gap-2 rounded-xl px-4 text-[16px] font-medium"
            >
              {looking && <Spinner size={14} />} More like these
            </button>
          )}
          <button
            type="button"
            onClick={() => setLike([])}
            aria-label="Let go of what I picked"
            className="press grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
          >
            <Icon name="x" size={17} />
          </button>
        </div>
      )}
    </div>
  );
}

function Nothing({ sift, setSift }: { sift: Sift; setSift: (s: Sift) => void }) {
  return (
    <div className="fade-in mt-10">
      <div className="text-[22px] font-semibold tracking-tight">Nothing stays. Take one away.</div>
      <div className="mt-4 flex flex-wrap gap-2">
        {partsOf(sift).map((p) => (
          <button key={p.key} type="button" onClick={() => setSift(without(sift, p.key))} className="sv-pick press">
            {p.says} <Icon name="x" size={15} className="text-muted" />
          </button>
        ))}
      </div>
    </div>
  );
}

// one question, with everybody who asked it

function askFor(v: TrafficView, g: SiftAsked): string {
  const ways = g.rows.slice(1, 6).map((r) => `"${r.q}"`);
  return `On ${v.domain}, the search "${g.q}" shows ${g.page} at place ${Math.round(g.place)}, ${n0(g.shown)} times so far, ${many(g.clicks, 'click', 'clicks')}.${ways.length ? ` People also ask it like this: ${ways.join(', ')}. One page answers all of them.` : ''} First run \`${v.cli} grow brief "${g.q}" --page ${g.page}\`. Then make the title start with the words people typed if that reads naturally, answer the search in the first 60 words, add one heading with those words, and add a real link from a related page. Change the words, not the address. When you state a fact that is not about my product, link those words to where it comes from, in the text. Use the sources the brief lists first: open each one and check it says what you say. Never make up a source, a number or a quote. Keep my design, use only true facts, and don't deploy until I've looked at it.`;
}

function Question({
  g,
  v,
  canEdit,
  open,
  focus,
  picked,
  onPick,
  onToggle,
  following,
  onChange,
}: {
  g: SiftAsked;
  v: TrafficView;
  canEdit: boolean;
  open: boolean;
  focus: boolean;
  picked: boolean;
  onPick: () => void;
  onToggle: () => void;
  following: boolean;
  onChange: () => void;
}) {
  const { base } = useApp();
  const ref = useRef<HTMLTableRowElement>(null);
  const [asking, setAsking] = useState<'no' | 'busy' | 'yes'>('no');
  useEffect(() => {
    if (!focus) return;
    showPane(ref.current);
    const t = setTimeout(() => ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 30);
    return () => clearTimeout(t);
  }, [focus]);
  const known = useMemo(() => v.searches.find((s) => g.rows.some((r) => r.q === s.query)), [v.searches, g]);
  const quietly = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return true;
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
      return false;
    }
  };
  const follow = () =>
    quietly(
      async () => (
        await send('POST', `${base}/grow/traffic/track`, { keywords: [g.q], remove: following }),
        onChange()
      ),
    );
  // Long ones are asked of ChatGPT the same way. A short one isn't a question anybody asks an AI.
  const askable = g.q.split(/\s+/).length >= 5;
  const ask = async () => {
    setAsking('busy');
    setAsking((await quietly(() => send('POST', `${base}/ai-watch`, { question: g.q, on: true }))) ? 'yes' : 'no');
  };
  const was = g.rows[0]?.was ?? null;
  const moved = was === null || g.ways > 1 ? 0 : Math.round(was) - Math.round(g.rows[0]!.place);
  return (
    <>
      <tr ref={ref} className={`row-click ${picked ? 'is-picked' : ''}`} onClick={onToggle}>
        <td className="!pr-0" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            role="checkbox"
            aria-checked={picked}
            aria-label={`Pick “${g.q}”`}
            title="Pick two, find the others like them"
            onClick={onPick}
            className="sv-tick"
          >
            <Icon name="check" size={13} />
          </button>
        </td>
        <td className="num text-[20px]">{Math.round(g.place)}</td>
        <td className="w-full leading-snug">
          <button type="button" aria-expanded={open} className="text-left leading-snug">
            <span className="font-medium">{g.q}</span>
            {g.ways > 1 && <span className="text-muted"> asked {g.ways} ways</span>}
          </button>
        </td>
        <td className="tnum text-right">{n0(g.shown)}</td>
        <td className="tnum hidden text-right sm:table-cell">{g.clicks ? n0(g.clicks) : '–'}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={5} className="!pb-5 !pt-1">
            <div className="fade-in rounded-2xl bg-hover p-4 sm:p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <span className="text-[16px] font-medium">{pageName(g.page)}</span>
                {Math.abs(moved) >= 2 && (
                  <Sign now={was!} before={g.rows[0]!.place} as={moved} than={`places, from ${Math.round(was!)}`} />
                )}
              </div>
              {known?.title && (
                <div className="mt-1.5 flex items-start gap-2 text-[16px] leading-snug text-muted">
                  {known.titleSaysIt !== null && (
                    <Icon
                      name={known.titleSaysIt ? 'check' : 'x'}
                      size={16}
                      className="mt-0.5 shrink-0"
                      style={{ color: known.titleSaysIt ? 'var(--ink)' : 'var(--down-bad)' }}
                      aria-label={known.titleSaysIt ? 'The title says it' : "The title doesn't say it"}
                    />
                  )}
                  <span>{known.title}</span>
                </div>
              )}
              {known && (known.serp || known.pages > 1) && (
                <div className="mt-3 flex flex-wrap gap-1.5 text-[16px]">
                  {known.serp && (
                    <span className="rounded-lg bg-[var(--surface)] px-2.5 py-1" title={known.serp.why.join('. ')}>
                      {SERP_WORDS[known.serp.verdict] ?? known.serp.verdict}
                    </span>
                  )}
                  {known.pages > 1 && (
                    <span className="rounded-lg bg-[var(--surface)] px-2.5 py-1">
                      {known.pages} of your pages take turns
                    </span>
                  )}
                </div>
              )}
              {g.ways > 1 && (
                <ul className="mt-3 space-y-2 text-[16px]">
                  {g.rows.map((r) => (
                    <li key={r.q} className="flex items-baseline gap-3">
                      <span className="tnum w-7 shrink-0 text-right text-muted">{Math.round(r.place)}</span>
                      <span className="min-w-0 flex-1 leading-snug">{r.q}</span>
                      <span className="tnum shrink-0 text-muted">{n0(r.shown)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {canEdit && (
                <div className="mt-4 flex flex-wrap items-center gap-x-1 gap-y-2">
                  <CopyPrompt
                    text={askFor(v, g)}
                    id={g.q}
                    label="Give it to my AI"
                    className={`${BTN} !bg-[var(--surface)]`}
                  />
                  <button type="button" onClick={() => void follow()} className={BTN_QUIET}>
                    <Icon name={following ? 'check' : 'plus'} size={16} /> {following ? 'Following' : 'Follow'}
                  </button>
                  {askable && (
                    <button
                      type="button"
                      disabled={asking !== 'no'}
                      onClick={() => void ask()}
                      title="Asked of ChatGPT, Gemini and Google’s AI every week: do they name you?"
                      className={BTN_QUIET}
                    >
                      <Icon name={asking === 'yes' ? 'check' : 'ai'} size={16} />{' '}
                      {asking === 'yes' ? 'Watched' : 'Ask ChatGPT this'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

// every website at once

function EveryWebsite({ sift, cli, canEdit }: { sift: Sift; cli: string; canEdit: boolean }): ReactNode {
  const asksGoogle = Boolean(sift.country || sift.device);
  const q = useData<{ sites: SiftedSite[]; without: number }>(
    asksGoogle ? null : `/api/sites/sift?sift=${encodeURIComponent(JSON.stringify(sift))}`,
  );
  if (asksGoogle)
    return (
      <p className="mt-8 text-[17px] text-muted">A country or a device is asked of Google for one website at a time.</p>
    );
  if (!q.data)
    return <div className="grid h-60 place-items-center text-[17px] text-muted">{q.error ?? <Spinner />}</div>;
  const { sites, without: none } = q.data;
  const most = Math.max(1, ...sites.map((s) => s.searches));
  const total = sites.reduce((a, s) => a + s.searches, 0);
  return (
    <div
      className="mt-7"
      style={{ opacity: q.loading ? 0.55 : 1, transition: q.loading ? 'opacity 0.2s 0.3s' : 'opacity 0.1s' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="flex items-baseline gap-2.5">
          <span className="num text-[40px]">
            <CountUp value={total} format={n0} />
          </span>
          <span className="text-[20px] font-semibold tracking-tight">
            {total === 1 ? 'search' : 'searches'} on{' '}
            {many(sites.filter((s) => s.searches).length, 'website', 'websites')}
          </span>
        </div>
        {canEdit && total > 0 && (
          <CopyPrompt
            primary
            text={siftAllJob({
              sift,
              sites,
              days: sift.days && sift.days <= 45 ? 28 : sift.days && sift.days > 200 ? 480 : 90,
              cli,
            })}
            id="sift-all"
            className={BTN}
          />
        )}
      </div>
      <div className="-mx-3 mt-4">
        <table className="t-tbl">
          <thead>
            <tr>
              <th>Website</th>
              <th className="sm:w-[34%] max-sm:!text-right">Searches</th>
              <th className="hidden md:table-cell">Asked most</th>
              <th className="hidden !text-right sm:table-cell">Shown</th>
              <th className="hidden !text-right sm:table-cell">Clicks</th>
            </tr>
          </thead>
          <tbody>
            {sites.map((s, i) => (
              <tr
                key={s.id}
                className="row-click"
                onClick={() =>
                  navigate({
                    site: s.id,
                    view: 'grow',
                    params: { tab: 'searches', ...(toAddress(sift) ? { sift: toAddress(sift) } : {}) },
                  })
                }
              >
                <td>
                  <button
                    type="button"
                    className="flex min-w-0 max-w-[52vw] items-center gap-2.5 text-left font-medium sm:max-w-[260px]"
                  >
                    <SiteIcon domain={s.domain} size={20} />
                    <span className="truncate">{s.name}</span>
                  </button>
                </td>
                <td>
                  <span className="flex items-center gap-3">
                    <span className="relative hidden h-3 flex-1 overflow-hidden rounded-full bg-s1-bar sm:block">
                      <span
                        className="nb-bar absolute inset-y-0 left-0 rounded-full bg-[var(--d1)]"
                        style={{ width: `${(s.searches / most) * 100}%`, '--i': i } as CSSProperties}
                      />
                    </span>
                    <span className="tnum shrink-0 max-sm:flex-1 max-sm:text-right sm:w-12">{n0(s.searches)}</span>
                  </span>
                </td>
                <td className="hidden max-w-[320px] truncate text-muted md:table-cell">{s.top[0]?.q ?? '–'}</td>
                <td className="tnum hidden text-right sm:table-cell">{n0(s.shown)}</td>
                <td className="tnum hidden text-right sm:table-cell">{s.clicks ? n0(s.clicks) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {none > 0 && (
        <p className="mt-4 text-[16px] text-muted">
          {many(none, 'website has', 'websites have')} no Google numbers yet.
        </p>
      )}
    </div>
  );
}
