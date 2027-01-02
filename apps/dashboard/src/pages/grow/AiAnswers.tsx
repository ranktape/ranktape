import { useState, type CSSProperties } from 'react';
import { attempt, send, useData } from '../../api';
import { useApp } from '../../context';
import { timeAgo } from '../../format';
import { usePhone } from '../../media';
import { CountUp } from '../../components/kit';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { BrandIcon, OrgIcon, SiteIcon } from '../../components/logos';
import { Panes, type PaneDef } from '../../components/Panes';
import { Sign } from '../../components/Sign';
import { Cell } from '../../components/standing';
import { InfoTip } from '../../components/ui';
import { AiSearches, type AtlasData } from './AiSearches';
import { AiShelfChart, type AiShelfData } from './AiShelf';
import { BlindTests } from './BlindTest';
import { CopyPrompt } from './shared';
import { BTN } from './trafficKit';
import { AppMark } from './WeekPictures';
import type { AiMark } from '@ranktape/engine/traffic';
import type { TrafficView } from './trafficTypes';

/**
 * AI answers: how many named you and who else they named, day by day; what buyers ask, and how each answer
 * went; what ChatGPT searched before it answered; whether an AI would use your words; and the pages it leans
 * on.
 */

const ASK_IN: Array<[string, string, (q: string) => string]> = [
  ['ChatGPT', 'ChatGPT', (q) => `https://chatgpt.com/?q=${encodeURIComponent(q)}`],
  ['Perplexity', 'Perplexity', (q) => `https://www.perplexity.ai/search?q=${encodeURIComponent(q)}`],
  ['Google', 'Google AI Mode', (q) => `https://www.google.com/search?udm=50&q=${encodeURIComponent(q)}`],
];

const MARKS: Array<[AiMark, string]> = [
  ['recommended', 'Told to pick you'],
  ['named', 'Named you'],
  ['left_out', 'Left you out'],
];
const MARK_WORD = Object.fromEntries(MARKS) as Record<AiMark, string>;
const WEEK = 7 * 86_400_000;
type Ai = TrafficView['ai'];
type Question = Ai['questions'][number];

/** Solid told buyers to pick you, light named you, hollow left you out. */
function MarkSquare({ mark, title, i }: { mark: AiMark; title?: string; i?: number }) {
  const look: CSSProperties =
    mark === 'recommended'
      ? { background: 'var(--c-ai)' }
      : mark === 'named'
        ? { background: 'color-mix(in srgb, var(--c-ai) 42%, var(--surface))' }
        : { boxShadow: 'inset 0 0 0 1.5px var(--axis)' };
  return (
    <span
      role="img"
      aria-label={title ?? MARK_WORD[mark]}
      title={title}
      className={`inline-block h-[14px] w-[14px] shrink-0 rounded-[4px] ${i === undefined ? '' : 'mark-in'}`}
      style={{ ...look, '--i': i ?? 0 } as CSSProperties}
    />
  );
}

/** How many of the newest answers named you, everybody they named day by day, and each AI app by itself. */
function Named({ v, shelf, canEdit }: { v: TrafficView; shelf: AiShelfData | null; canEdit: boolean }) {
  const { ai } = v;
  const asked = ai.now.asked > 0;
  const old = asked && Date.now() - ai.now.lastAt > WEEK;
  const prompt = `Ask these questions using your own web search, one at a time, the way a buyer would. After each answer run \`${v.cli} grow ai "<question>" --engine "<your name and search tool>" --named yes|no --recommended yes|no --others "<every other product named>" --sources "<urls cited>"\`. Say --recommended yes only if the answer told the buyer to pick ${v.domain}, not just named it. Add --note if it says something wrong about ${v.domain}, like an old price. Report only what you really got. Don't change anything on my site. If you can schedule tasks, repeat this every week, so a change shows up.\n\n${ai.questions.map((q) => `- ${q.question}`).join('\n')}`;
  const charted = Boolean(shelf?.days.length);
  // You're always on the list, even at zero: that gap is the whole story.
  const names =
    asked && !charted
      ? [...(ai.names.some((n) => n.you) ? [] : [{ name: v.brand, count: 0, you: true }]), ...ai.names]
          .sort((a, b) => b.count - a.count || Number(b.you) - Number(a.you))
          .slice(0, 7)
      : [];
  const top = Math.max(1, ...names.map((n) => n.count));
  const apps = ai.apps.slice(0, 4);
  return (
    <section className="card rise p-4 sm:p-6" aria-label="Who AI names">
      <header className="flex min-h-9 items-center gap-1">
        <h2 className="card-h">AI names you</h2>
        <InfoTip>
          {asked
            ? `Real answers from ${ai.now.engines.join(', ')} to the questions below, last asked ${timeAgo(ai.now.lastAt)}. A sample, not a score.`
            : 'Your AI asks the questions below the way a buyer would, and writes down who was named.'}
        </InfoTip>
        {canEdit && (
          <CopyPrompt
            primary={!asked || old}
            icon={asked && !old}
            text={prompt}
            id="ask"
            label={asked ? 'Ask again' : 'Have my AI ask'}
            className={`ml-auto ${asked && !old ? '' : BTN}`}
          />
        )}
      </header>
      <div className="stand">
        {asked && (
          <span className="stand-now" title="Of the newest answers, this many named you">
            <span className="num">
              <CountUp value={ai.now.named} format={(n) => String(Math.round(n))} />
            </span>
            <span className="text-[20px] font-medium text-muted">of {ai.now.asked}</span>
            <Sign
              now={ai.now.named}
              before={ai.now.named - ai.now.moved}
              as={ai.now.moved}
              than="answers since they were asked before"
            />
          </span>
        )}
        {asked && (
          <span className="steps-fact" title="Told buyers to pick you">
            <Icon name="heart" size={19} className="text-muted" />
            <b className="num">{ai.now.recommended}</b>
            <small>picked you</small>
          </span>
        )}
        <span
          className="steps-fact"
          title={
            ai.visits
              ? `Came from AI, 28 days. ${ai.visits.engines.map((e) => `${e.name}: ${e.visitors.toLocaleString('en-US')}`).join(', ')}`
              : "Couldn't count who came from AI just now"
          }
        >
          <Icon name="visitors" size={19} className="text-muted" />
          <b className="num">{ai.visits ? ai.visits.visitors.toLocaleString('en-US') : '–'}</b>
          <small>came</small>
        </span>
      </div>
      {charted && <AiShelfChart shelf={shelf!} />}
      {names.length > 0 && (
        <Lines
          rows={names}
          id={(n) => n.name}
          name={(n) => (n.you ? 'You' : n.name)}
          bar={(n) => (n.count / top) * 100}
          hue={(n) => (n.you ? 'var(--d1)' : 'var(--prev)')}
          cols={[{ key: 'n', w: 44, strong: true, get: (n) => n.count, title: () => 'Answers that named it' }]}
        />
      )}
      {asked && apps.length > 0 && (
        <div
          className="platforms four mt-3"
          style={{ '--n': apps.length } as CSSProperties}
          aria-label="In each AI app, 28 days"
        >
          {apps.map((a) => (
            <Cell
              key={a.name}
              name={a.name.replace(/^Google /, '')}
              title={`${a.name}: ${a.n} of ${a.asked} answers named you, 28 days`}
              icon={<AppMark name={a.name} />}
              value={`${Math.round((a.n / Math.max(1, a.asked)) * 100)}%`}
              sign={
                <span className="tnum text-[15px] text-muted">
                  {a.n}/{a.asked}
                </span>
              }
              w={(a.n / Math.max(1, a.asked)) * 100}
            />
          ))}
        </div>
      )}
      {ai.notes.length > 0 && (
        <div className="mt-4 max-w-[62ch] rounded-2xl bg-hover p-4 text-[16px] leading-relaxed">
          <div className="mb-1 font-medium">AI got wrong</div>
          {ai.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      )}
    </section>
  );
}

/** What buyers ask an AI: a question on a line, and a square for each answer, the newest at the right. */
function Asked({
  ai,
  shelf,
  reload,
  canEdit,
}: {
  ai: Ai;
  shelf: AiShelfData | null;
  reload: () => void;
  canEdit: boolean;
}) {
  const { base } = useApp();
  const phone = usePhone();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const watched = new Set((shelf?.watching ?? []).map((w) => w.question.toLowerCase()));
  const waiting = (shelf?.watching ?? []).filter((w) => w.waits).length;
  const on = (q: Question) => watched.has(q.question.toLowerCase());
  const toggle = async (q: Question) => {
    const want = !on(q);
    setBusy(q.question);
    await attempt(
      () => send('POST', `${base}/ai-watch`, { question: q.question, on: want }),
      want ? 'Asked now, then one AI a day' : 'No longer asked',
    );
    setBusy(null);
    reload();
  };
  const eye = (q: Question) => {
    const says = on(q) ? 'Watched. Press to stop' : 'Watch: ChatGPT, Gemini and Google’s AI are asked every week';
    return (
      <button
        type="button"
        disabled={busy === q.question}
        onClick={() => void toggle(q)}
        aria-pressed={on(q)}
        aria-label={says}
        title={says}
        className={`press grid h-10 w-10 shrink-0 place-items-center rounded-xl disabled:opacity-40 ${on(q) ? 'bg-[var(--d1-soft)] text-[var(--d1-strong)]' : 'text-muted hover:bg-hover'}`}
      >
        <Icon name="eye" size={19} />
      </button>
    );
  };
  const can = canEdit && Boolean(shelf);
  return (
    <section className="card rise p-4 sm:p-6" style={{ '--i': 1 } as CSSProperties} aria-label="What buyers ask">
      <header className="mb-1 flex min-h-9 items-center gap-1">
        <h2 className="card-h">Buyers ask</h2>
        <InfoTip>
          A square is one answer, the newest at the right.
          {MARKS.map(([m, word]) => (
            <span key={m} className="mt-1.5 flex items-center gap-2">
              <MarkSquare mark={m} /> {word}
            </span>
          ))}
          {can && (
            <span className="mt-1.5 block">
              The eye keeps a question watched: each AI is asked every week.
              {shelf && !shelf.on && watched.size > 0 ? ' It starts as soon as bought data is switched on.' : ''}
            </span>
          )}
        </InfoTip>
        {shelf?.on && waiting > 0 && (
          <span className="ml-auto text-[15px] text-muted" title={`This server watches ${shelf.max}`}>
            {waiting} wait
          </span>
        )}
      </header>
      <Lines
        rows={ai.questions}
        id={(q) => q.question}
        name={(q) => q.question}
        wrap
        first={phone ? 7 : 6}
        cols={[
          {
            key: 'marks',
            w: 128,
            phone: 86,
            get: (q) => (
              <span className="flex items-center gap-1">
                {(phone ? q.marks.slice(-5) : q.marks).map((m, j) => (
                  <MarkSquare
                    key={`${m.at}-${m.engine}`}
                    i={j}
                    mark={m.mark}
                    title={`${MARK_WORD[m.mark]}, ${m.engine}, ${timeAgo(m.at)}`}
                  />
                ))}
              </span>
            ),
          },
        ]}
        onOpen={(q) => setOpen(open === q.question ? null : q.question)}
        isOpen={(q) => open === q.question}
        side={can && !phone ? eye : undefined}
        body={(q) => (
          <div className="fade-in px-1.5 pb-4 pt-1 sm:px-2.5">
            {q.others.length > 0 && <p className="mb-3 text-[16px] text-muted">Named: {q.others.join(', ')}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {ASK_IN.map(([icon, name, href]) => (
                <a
                  key={name}
                  href={href(q.question)}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Ask ${name}`}
                  title={`Ask ${name}`}
                  className="press inline-flex h-10 items-center gap-2 rounded-xl bg-hover px-3.5 text-[15px] font-medium"
                >
                  {icon === 'Google' ? <OrgIcon org="Google" size={18} /> : <BrandIcon name={icon} size={18} />} {icon}
                </a>
              ))}
              {can && phone && eye(q)}
            </div>
          </div>
        )}
      />
    </section>
  );
}

/**
 * The pages its answers lean on: a place to be on, one line for a website however many of its pages were
 * used.
 */
function Leans({ ai, domain }: { ai: Ai; domain: string }) {
  const sites = [
    ...ai.sources
      .reduce((m, x) => {
        const seen = m.get(x.host);
        m.set(x.host, { host: x.host, url: seen?.url ?? x.url, count: (seen?.count ?? 0) + x.count });
        return m;
      }, new Map<string, { host: string; url: string; count: number }>())
      .values(),
  ].sort((a, b) => b.count - a.count);
  const top = Math.max(1, ...sites.map((x) => x.count));
  const yours = (host: string) => host === domain || host.endsWith(`.${domain}`);
  return (
    <section className="card rise min-w-0 p-4 sm:p-6" style={{ '--i': 2 } as CSSProperties} aria-label="Pages AI uses">
      <header className="mb-1 flex h-9 items-center gap-1">
        <h2 className="card-h">Pages AI uses</h2>
        <InfoTip>
          The websites those answers pointed at, and how often. Being named on them is being named by AI.
        </InfoTip>
      </header>
      <Lines
        rows={sites}
        id={(x) => x.host}
        name={(x) => (yours(x.host) ? 'You' : x.host)}
        icon={(x) => <SiteIcon domain={x.host} size={22} />}
        bar={(x) => (x.count / top) * 100}
        hue={(x) => (yours(x.host) ? 'var(--d1)' : 'var(--prev)')}
        cols={[{ key: 'n', w: 44, strong: true, get: (x) => x.count, title: () => 'Times it was used' }]}
        first={6}
        side={(x) => (
          <a
            href={x.url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${x.host}`}
            title={x.url}
            className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
          >
            <Icon name="external" size={16} />
          </a>
        )}
      />
    </section>
  );
}

export function AiPart({ v, canEdit }: { v: TrafficView; canEdit: boolean }) {
  const { base } = useApp();
  const phone = usePhone();
  // The watch (aiwatch/): which questions are asked, each AI once a week, and who the answers named, day by
  // day.
  const shelf = useData<AiShelfData>(`${base}/ai-watch`);
  // What ChatGPT searched before answering, and whether it found the site (atlas/atlas.ts).
  const atlas = useData<AtlasData>(`${base}/ai-atlas`).data;
  const searched = atlas?.measured ? <AiSearches atlas={atlas} /> : null;
  const leans = v.ai.sources.length > 0 ? <Leans ai={v.ai} domain={v.domain} /> : null;
  const two: Array<PaneDef | false> = phone
    ? [
        searched !== null && { key: 'searched', label: 'Searched', icon: 'search', body: searched },
        leans !== null && { key: 'pages', label: 'Pages', icon: 'globe', body: leans },
      ]
    : [
        (searched !== null || leans !== null) && {
          key: 'two',
          label: 'Searched',
          icon: 'search',
          body:
            searched && leans ? (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {searched}
                {leans}
              </div>
            ) : (
              (searched ?? leans)
            ),
        },
      ];
  return (
    <Panes
      id="ai"
      panes={[
        { key: 'you', label: 'You', icon: 'ai', body: <Named v={v} shelf={shelf.data} canEdit={canEdit} /> },
        {
          key: 'asked',
          label: 'Questions',
          icon: 'chat',
          body: <Asked ai={v.ai} shelf={shelf.data} reload={shelf.reload} canEdit={canEdit} />,
        },
        ...two,
        {
          key: 'words',
          label: 'Your words',
          icon: 'edit',
          body: <BlindTests domain={v.domain} cli={v.cli} canEdit={canEdit} />,
        },
      ]}
    />
  );
}
