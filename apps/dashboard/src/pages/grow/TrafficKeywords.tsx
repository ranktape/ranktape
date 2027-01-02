import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { ApiError, getJSON, send, toast } from '../../api';
import { useApp } from '../../context';
import { timeAgo } from '../../format';
import { Icon } from '../../components/icons';
import { OrgIcon } from '../../components/logos';
import { Panes } from '../../components/Panes';
import { InfoTip, Seg, Spinner } from '../../components/ui';
import { KeywordsTab } from './Keywords';
import { Hard } from './Race';
import { CopyPrompt } from './shared';
import { setParams } from '../../router';
import { BTN, BTN_ICON, Chevron, ShowAll } from './trafficKit';
import { Unanswered } from './Unanswered';
import type { Report } from './types';
import type { LabKeyword, LabResult, TrafficView } from './trafficTypes';

/** One idea in, every way people really type it out. Real numbers appear only when they're real. */

type Lens = 'all' | 'questions' | 'compare' | 'buy' | 'problem' | 'long' | 'nopage' | 'following';

const LENSES: Array<[Lens, string]> = [
  ['all', 'All'],
  ['questions', 'Questions'],
  ['compare', 'Comparing'],
  ['buy', 'Buying'],
  ['problem', 'Problems'],
  ['long', 'Long'],
  ['nopage', 'No page'],
  ['following', 'Following'],
];

const ENGINE: Record<string, string> = { google: 'Google', bing: 'Microsoft', duckduckgo: 'DuckDuckGo' };
const VERDICT: Record<string, string> = { open: 'Open', contested: 'Crowded', closed: 'Hard' };

type Sort = 'offered' | 'volume' | 'difficulty' | 'position' | 'words';

function csv(rows: LabKeyword[]): string {
  const q = (s: string | number | undefined) => (s === undefined ? '' : `"${String(s).replace(/"/g, '""')}"`);
  return [
    'phrase,offered_0_100,monthly_searches,difficulty,your_position,times_shown,your_page,kind',
    ...rows.map((k) =>
      [
        q(k.text),
        k.offered,
        k.volume ?? '',
        k.difficulty ?? '',
        k.position ?? '',
        k.impressions ?? '',
        q(k.page ?? ''),
        k.intent,
      ].join(','),
    ),
  ].join('\n');
}

const monthWord = (m: string) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Where the monthly numbers in a table came from, each source once with its newest month. */
function numbersFrom(keywords: LabKeyword[]): string | null {
  const by = new Map<string, string>();
  for (const k of keywords) {
    if (k.volume === undefined || !k.volumeSource) continue;
    const had = by.get(k.volumeSource) ?? '';
    if (!by.has(k.volumeSource) || (k.volumeMonth ?? '') > had) by.set(k.volumeSource, k.volumeMonth ?? had);
  }
  if (!by.size) return null;
  return `Monthly searches from ${[...by].map(([s, m]) => (m ? `${s}, ${monthWord(m)}` : s)).join('; ')}.`;
}

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function Lab({ v, canEdit, onChange }: { v: TrafficView; canEdit: boolean; onChange: () => void }) {
  const { base } = useApp();
  const [seed, setSeed] = useState(v.labs[0]?.seed ?? '');
  const [lab, setLab] = useState<LabResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [lens, setLens] = useState<Lens>('all');
  const [group, setGroup] = useState<string | null>(null);
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const [sort, setSort] = useState<Sort>('offered');
  const [more, setMore] = useState(false);
  const [filters, setFilters] = useState(false);
  const [following, setFollowing] = useState<Set<string>>(() => new Set(v.tracked.map((t) => t.keyword)));

  useEffect(() => setFollowing(new Set(v.tracked.map((t) => t.keyword))), [v.tracked]);

  const open = useCallback(
    async (text: string, fresh: boolean) => {
      const idea = text.trim();
      if (!idea) return;
      setSeed(idea);
      setBusy(true);
      setGroup(null);
      setLens('all');
      setMore(false);
      try {
        setLab(
          fresh
            ? await send<LabResult>('POST', `${base}/grow/traffic/lab`, { seed: idea })
            : await getJSON<LabResult>(`${base}/grow/traffic/lab?seed=${encodeURIComponent(idea)}`),
        );
        if (fresh) onChange();
      } catch (e) {
        if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
      } finally {
        setBusy(false);
      }
    },
    [base, onChange],
  );

  // Coming back to the page: what you last looked up is still here, instantly.
  const last = v.labs[0]?.seed;
  useEffect(() => {
    if (last) void open(last, false);
    // Only when the page opens. eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = useMemo(() => {
    if (!lab) return [];
    const has = (k: LabKeyword, w: string) => k.text.includes(w);
    const inc = include
      .toLowerCase()
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const exc = exclude
      .toLowerCase()
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const out = lab.keywords.filter((k) => {
      if (group && !k.text.split(' ').some((w) => w.replace(/s$/, '') === group.replace(/s$/, ''))) return false;
      if (lens === 'questions' && !k.question) return false;
      if ((lens === 'compare' || lens === 'buy' || lens === 'problem') && k.intent !== lens) return false;
      if (lens === 'long' && k.words < 4) return false;
      if (lens === 'nopage' && k.page) return false;
      if (lens === 'following' && !following.has(k.text)) return false;
      if (inc.length && !inc.every((w) => has(k, w))) return false;
      if (exc.some((w) => has(k, w))) return false;
      return true;
    });
    if (sort === 'offered') return out;
    const val = (k: LabKeyword): number =>
      sort === 'volume'
        ? -(k.volume ?? -1)
        : sort === 'difficulty'
          ? (k.difficulty ?? 1000)
          : sort === 'position'
            ? (k.position ?? 1000)
            : k.words;
    return [...out].sort((a, b) => val(a) - val(b));
  }, [lab, lens, group, include, exclude, sort, following]);

  const toggleFollow = async (text: string) => {
    const on = following.has(text);
    setFollowing((s) => {
      const n = new Set(s);
      if (on) n.delete(text);
      else n.add(text);
      return n;
    });
    try {
      await send('POST', `${base}/grow/traffic/track`, { keywords: [text], remove: on });
      onChange();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };

  const hasVolume = Boolean(lab?.keywords.some((k) => k.volume !== undefined));
  const hasDifficulty = Boolean(lab?.keywords.some((k) => k.difficulty !== undefined));
  const hasPosition = Boolean(lab?.keywords.some((k) => k.position !== undefined));
  const shown = more ? rows : rows.slice(0, 15);
  const prompt = `These are searches people really type around "${lab?.seed ?? seed}", for ${v.domain}. First tell me which ones fit what I really sell, and why. For the ones I agree on, run \`${v.cli} grow brief "<search>"\`, then write or improve one page per search. When you state a fact that is not about my product, link those words to where it comes from, in the text. Use the sources the brief lists first: open each one and check it says what you say. Never make up a source, a number or a quote. Keep my design, use only true facts, and don't deploy until I've looked at it.\n\n${rows
    .slice(0, 40)
    .map(
      (k) =>
        `- ${k.text}${k.page ? ` (I have ${k.page})` : ' (no page yet)'}${k.position !== undefined ? `, I'm at ${k.position}` : ''}`,
    )
    .join('\n')}`;
  const heads = (id: Sort, label: string, cls = '') => (
    <th className={`!text-right ${cls}`}>
      <button
        type="button"
        onClick={() => setSort(sort === id ? 'offered' : id)}
        className={`press inline-flex items-center gap-1 ${sort === id ? 'text-ink' : 'hover:text-ink'}`}
      >
        {label}
        {sort === id && <Icon name="chevronDown" size={13} />}
      </button>
    </th>
  );
  const starts = v.labs.length
    ? []
    : [v.category, ...v.rivals.slice(0, 3).map((r) => `${r} alternative`)].filter(Boolean);

  return (
    <section className="card rise p-4 sm:p-6">
      <form
        className="flex items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void open(seed, true);
        }}
      >
        <Icon name="search" size={22} className="shrink-0 text-muted" />
        <input
          aria-label="An idea to look up"
          value={seed}
          onChange={(e) => setSeed(e.target.value)}
          placeholder="Type an idea"
          className="big-input min-w-0 flex-1 !text-[22px] sm:!text-[26px]"
          maxLength={80}
        />
        {canEdit && (
          <button
            type="submit"
            disabled={busy || seed.trim().length < 2}
            className="press inline-flex h-11 shrink-0 items-center gap-2 rounded-xl bg-s1 px-5 text-[17px] font-semibold text-on-s1 disabled:opacity-40"
          >
            Look up
          </button>
        )}
      </form>

      {(v.labs.length > 1 || starts.length > 0) && (
        <div className="no-scrollbar -mx-2 mt-2 flex items-center gap-1 overflow-x-auto text-[16px] text-muted sm:ml-[26px]">
          {v.labs.slice(0, 6).map((l) => (
            <button
              key={l.seed}
              type="button"
              onClick={() => void open(l.seed, false)}
              className={`press shrink-0 rounded-lg px-2.5 py-1.5 ${lab?.seed === l.seed ? 'bg-hover text-ink' : 'hover:bg-hover'}`}
            >
              {l.seed}
            </button>
          ))}
          {starts.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setSeed(t)}
              className="press shrink-0 rounded-lg px-2.5 py-1.5 hover:bg-hover"
            >
              {t}
            </button>
          ))}
        </div>
      )}

      {busy && (
        <div className="mt-10 flex items-center gap-3 pb-8 text-[17px] text-muted" aria-live="polite">
          <Spinner />
          {Object.values(ENGINE).map((e) => (
            <OrgIcon key={e} org={e} size={20} />
          ))}
          <span>A few seconds</span>
        </div>
      )}

      {!busy && lab?.failed && (
        <p className="mt-8 pb-4 text-[17px] text-muted">The search boxes didn't answer. Try again in a few minutes.</p>
      )}

      {!busy && lab && !lab.failed && (
        <div className="fade-in mt-7 grid grid-cols-1 gap-8 lg:grid-cols-[190px_minmax(0,1fr)]">
          <aside className="hidden lg:block">
            <ul>
              <li>
                <button
                  type="button"
                  onClick={() => setGroup(null)}
                  className={`press flex w-full items-center justify-between rounded-xl px-3 py-2 text-[16px] ${group === null ? 'bg-hover font-medium' : 'hover:bg-hover'}`}
                >
                  All <span className="tnum text-[16px] text-muted">{lab.keywords.length}</span>
                </button>
              </li>
              {lab.groups.slice(0, 12).map((g) => (
                <li key={g.word}>
                  <button
                    type="button"
                    onClick={() => setGroup(group === g.word ? null : g.word)}
                    className={`press flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-[16px] ${group === g.word ? 'bg-hover font-medium' : 'hover:bg-hover'}`}
                  >
                    <span className="truncate">{g.word}</span>{' '}
                    <span className="tnum text-[16px] text-muted">{g.count}</span>
                  </button>
                </li>
              ))}
            </ul>
          </aside>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Seg
                className="t-seg no-scrollbar min-w-0 flex-1 overflow-x-auto"
                role="tablist"
                aria-label="Kind of search"
              >
                {LENSES.map(([id, label]) => (
                  <button key={id} type="button" role="tab" aria-selected={lens === id} onClick={() => setLens(id)}>
                    {label}
                  </button>
                ))}
              </Seg>
              <button
                type="button"
                aria-label="Filter by words"
                aria-expanded={filters}
                title="Filter by words"
                onClick={() => setFilters(!filters)}
                className={`${BTN_ICON} ${filters || include || exclude ? 'bg-hover text-ink' : ''}`}
              >
                <Icon name="filter" size={18} />
              </button>
            </div>
            {filters && (
              <div className="fade-in mt-3 flex flex-wrap items-center gap-2">
                <input
                  aria-label="Has these words"
                  value={include}
                  onChange={(e) => setInclude(e.target.value)}
                  placeholder="Has these words"
                  className="rt-field h-11 min-w-0 flex-1 bg-hover px-4 text-[17px] sm:max-w-[220px]"
                />
                <input
                  aria-label="Without these words"
                  value={exclude}
                  onChange={(e) => setExclude(e.target.value)}
                  placeholder="Without these words"
                  className="rt-field h-11 min-w-0 flex-1 bg-hover px-4 text-[17px] sm:max-w-[220px]"
                />
              </div>
            )}
            <div className="-mx-3 mt-4">
              <table className="t-tbl">
                <thead>
                  <tr>
                    <th>
                      <span className="tnum mr-1">{rows.length.toLocaleString('en-US')}</span> phrases
                    </th>
                    <th className="hidden w-[130px] sm:table-cell">
                      <span className="inline-flex items-center gap-0.5">
                        Suggested
                        <InfoTip>
                          How often and how early search boxes suggest it, compared with the others here. It isn't
                          search volume. Looked up {timeAgo(lab.at)}.
                        </InfoTip>
                      </span>
                    </th>
                    {hasVolume && heads('volume', 'Monthly')}
                    {hasDifficulty && heads('difficulty', 'To win', 'hidden sm:table-cell')}
                    {hasPosition && heads('position', 'Place')}
                    <th className="hidden !text-center sm:table-cell">Page</th>
                    {canEdit && <th className="w-8" />}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((k) => (
                    <tr key={k.text}>
                      <td>
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="min-w-0 font-medium leading-snug">{k.text}</span>
                          {k.serp && (
                            <span className="shrink-0 rounded-lg bg-hover px-2 py-0.5 text-[15px] text-muted">
                              {VERDICT[k.serp]}
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="hidden sm:table-cell">
                        <span
                          className="flex items-center gap-2"
                          title={
                            k.engines.length
                              ? `Suggested by ${k.engines.map((e) => ENGINE[e] ?? e).join(', ')}`
                              : 'No search box suggested this. Google showed you for it.'
                          }
                        >
                          <span className="block h-[5px] w-16 overflow-hidden rounded-full bg-s1-bar" aria-hidden>
                            <span
                              className="block h-full rounded-full bg-[var(--d1)]"
                              style={{ width: `${Math.max(5, k.offered)}%` }}
                            />
                          </span>
                          <span className="flex items-center gap-1">
                            {k.engines.map((e) => (
                              <OrgIcon key={e} org={ENGINE[e] ?? e} size={14} />
                            ))}
                          </span>
                        </span>
                      </td>
                      {hasVolume && (
                        <td className="tnum text-right">
                          {k.volume !== undefined ? k.volume.toLocaleString('en-US') : '–'}
                        </td>
                      )}
                      {hasDifficulty && (
                        <td className="hidden text-right text-[15px] text-ink-2 sm:table-cell">
                          <Hard d={k.difficulty ?? null} />
                        </td>
                      )}
                      {hasPosition && (
                        <td className="tnum text-right">{k.position !== undefined ? Math.round(k.position) : '–'}</td>
                      )}
                      <td className="hidden text-center sm:table-cell" title={k.page ?? 'No page yet'}>
                        {k.page ? (
                          <Icon name="check" size={17} className="inline" aria-label={`You have ${k.page}`} />
                        ) : (
                          <span aria-label="No page yet" className="text-muted">
                            –
                          </span>
                        )}
                      </td>
                      {canEdit && (
                        <td className="text-right">
                          <button
                            type="button"
                            aria-label={following.has(k.text) ? `Stop following ${k.text}` : `Follow ${k.text}`}
                            title={following.has(k.text) ? 'Following. Press to stop.' : 'Follow this search'}
                            onClick={() => void toggleFollow(k.text)}
                            className={`press inline-grid h-9 w-9 place-items-center rounded-xl ${following.has(k.text) ? 'bg-s1 text-on-s1' : 'text-muted hover:bg-hover hover:text-ink'}`}
                          >
                            <Icon name={following.has(k.text) ? 'check' : 'plus'} size={16} />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > shown.length && <ShowAll n={rows.length} onClick={() => setMore(true)} />}
            {rows.length === 0 && <p className="py-8 text-[17px] text-muted">Nothing matches.</p>}
            {rows.length > 0 && (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {canEdit && <CopyPrompt text={prompt} id="lab" label="Give these to my AI" className={BTN} />}
                <button
                  type="button"
                  aria-label="Download these as a spreadsheet"
                  title="Download"
                  onClick={() => download(`keywords-${lab.seed.replace(/\W+/g, '-')}.csv`, csv(rows))}
                  className={BTN_ICON}
                >
                  <Icon name="download" size={18} />
                </button>
                <NumbersFrom v={v} lab={lab} />
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** Under the lab's table: where its monthly numbers came from, what is still on its way, or what stopped it. */
function NumbersFrom({ v, lab }: { v: TrafficView; lab: LabResult }) {
  const from = numbersFrom(lab.keywords);
  const paused = v.bought?.stopped?.startsWith('Bought data is paused') ? v.bought.stopped : null;
  const waiting =
    v.bought?.on && !paused && v.bought.waiting > 0
      ? `Numbers for ${v.bought.waiting.toLocaleString('en-US')} more are on their way.`
      : null;
  if (!from && !paused && !waiting) return null;
  return <InfoTip>{[from, paused ?? waiting].filter(Boolean).join(' ')}</InfoTip>;
}

// the whole part

/**
 * What was found without a page, and what is followed (Rankings shows where each of those stands): a line
 * each.
 */
function More({ v, report }: { v: TrafficView; report: Report | null }) {
  const [open, setOpen] = useState(false);
  const typed = report?.keywords.keywords.filter((k) => k.intent !== 'brand') ?? [];
  const missing = typed.filter((k) => !k.page).length;
  return (
    <>
      <section className="card rise p-2 sm:px-4 sm:py-3" style={{ '--i': 2 } as CSSProperties}>
        {typed.length > 0 && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="press line-row line-press"
          >
            <Icon name="note" size={19} className="shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate text-[16px] font-medium">Searches with no page</span>
            <b className="num text-[18px]">{missing}</b>
            <Chevron open={open} />
          </button>
        )}
        <button
          type="button"
          onClick={() => setParams({ tab: 'rankings', section: null })}
          className="press line-row line-press"
        >
          <Icon name="goals" size={19} className="shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate text-[16px] font-medium">Following</span>
          <b className="num text-[18px]">{v.tracked.length}</b>
          <Icon name="chevronRight" size={18} className="shrink-0 text-muted" />
        </button>
      </section>
      {open && report && <KeywordsTab report={report} />}
    </>
  );
}

export function KeywordsPart({
  v,
  report,
  canEdit,
  onChange,
}: {
  v: TrafficView;
  report: Report | null;
  canEdit: boolean;
  onChange: () => void;
}) {
  return (
    <Panes
      id="keywords"
      panes={[
        { key: 'ideas', label: 'Ideas', icon: 'search', body: <Lab v={v} canEdit={canEdit} onChange={onChange} /> },
        {
          key: 'holes',
          label: 'Unanswered',
          icon: 'info',
          body: <Unanswered domain={v.domain} cli={v.cli} canEdit={canEdit} />,
        },
        { key: 'more', label: 'Yours', icon: 'note', body: <More v={v} report={report} /> },
      ]}
    />
  );
}
