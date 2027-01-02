import { useEffect, useMemo, useState } from 'react';
import { useData } from '../../api';
import { useApp } from '../../context';
import { shortDate, timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { BrandIcon, hasBrand } from '../../components/logos';
import { LiveDot } from '../../components/ui';
import { useNow } from './shared';

/**
 * What the owner's AI did, live: every call it made through the command line or MCP, in plain words, the
 * moment it happens. Written down by the server itself, so an AI that tested the site yesterday shows
 * yesterday, whether or not it chose to report its work.
 */

export type ActKind = 'read' | 'test' | 'map' | 'send' | 'run' | 'ship' | 'step' | 'setup';

export interface AiAct {
  at: number;
  first: number;
  n: number;
  who: string;
  via: 'cli' | 'mcp';
  what: string;
  kind: ActKind;
  detail?: string;
  ok: boolean;
}

/** Working now: the AI called within this long. */
export const NOW_MS = 2 * 60_000;
const SAME_MS = 3 * 60_000;
/** Reads close together are one line: an AI reads several things before it acts. */
const READS_TOGETHER_MS = 10 * 60_000;

const BRAND: Array<[RegExp, string]> = [
  [/claude/i, 'Claude'],
  [/cursor|grok build/i, 'Cursor'],
  [/codex|openai|chatgpt/i, 'ChatGPT'],
  [/copilot/i, 'Copilot'],
  [/vs ?code/i, 'VS Code'],
  [/windsurf/i, 'Windsurf'],
  [/gemini/i, 'Gemini'],
];

export function AgentLogo({ name, size = 20 }: { name: string; size?: number }) {
  const b = BRAND.find(([re]) => re.test(name))?.[1];
  return b && hasBrand(b) ? <BrandIcon name={b} size={size} /> : <Icon name="ai" size={size} />;
}

const KIND_ICON: Record<ActKind, string> = {
  read: 'eye',
  test: 'audit',
  map: 'globe',
  send: 'share',
  run: 'play',
  ship: 'bolt',
  step: 'check',
  setup: 'settings',
};

/** The same thing again soon after counts up the newest line, exactly as the server keeps it. */
function foldAct(rows: AiAct[], a: AiAct): AiAct[] {
  const last = rows[rows.length - 1];
  if (
    last &&
    last.what === a.what &&
    last.who === a.who &&
    last.ok === a.ok &&
    last.detail === a.detail &&
    a.at - last.at <= SAME_MS &&
    a.at >= last.at
  ) {
    return [...rows.slice(0, -1), { ...last, at: a.at, n: last.n + a.n }];
  }
  return [...rows, a].slice(-150);
}

interface FeedLine {
  key: string;
  at: number;
  who: string;
  kind: ActKind;
  what: string;
  detail?: string;
  ok: boolean;
  n: number;
}

function readList(whats: string[]): string {
  const parts = [
    ...new Set(
      whats.map((w) =>
        w
          .replace(/^Read /, '')
          .replace(/^Opened /, '')
          .replace(/^Checked its /, 'its '),
      ),
    ),
  ];
  if (parts.length === 1) return `Read ${parts[0]}`;
  const shown = parts.slice(0, 3);
  const more = parts.length - shown.length;
  return `Read ${shown.slice(0, -1).join(', ')}${more ? `, ${shown[shown.length - 1]} and ${more} more` : ` and ${shown[shown.length - 1]}`}`;
}

/** Newest first, with reads close together folded into one line. */
function feedLines(rows: AiAct[]): FeedLine[] {
  const out: FeedLine[] = [];
  let reads: AiAct[] = [];
  const flush = () => {
    if (!reads.length) return;
    const newest = reads[0]!;
    out.push({
      key: `r${newest.first}-${newest.at}`,
      at: newest.at,
      who: newest.who,
      kind: 'read',
      what: reads.length > 1 ? readList(reads.map((r) => r.what)) : newest.what,
      ok: true,
      n: reads.reduce((s, r) => s + r.n, 0),
    });
    reads = [];
  };
  for (const r of [...rows].reverse()) {
    if (r.kind === 'read' && r.ok) {
      const oldest = reads[reads.length - 1];
      if (oldest && (oldest.who !== r.who || oldest.first - r.at > READS_TOGETHER_MS)) flush();
      reads.push(r);
      continue;
    }
    flush();
    out.push({
      key: `a${r.first}-${r.at}-${r.what}`,
      at: r.at,
      who: r.who,
      kind: r.kind,
      what: r.what,
      detail: r.detail,
      ok: r.ok,
      n: r.n,
    });
  }
  flush();
  return out;
}

const hm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** The time today, "Yesterday", or the day. */
function whenOf(ms: number, now: number): string {
  const today = new Date(now);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (ms >= start) return hm(ms);
  return shortDate(ms).replace(/ \d{4}$/, '');
}

/** The AI's calls for this site, kept up to date live. Null until the first answer. */
export function useAiActivity(): { rows: AiAct[] | null; reload: () => void } {
  const { base, canEdit, isDemo, isShare } = useApp();
  const can = canEdit && !isDemo && !isShare;
  const q = useData<{ rows: AiAct[]; now: number }>(can ? `${base}/grow/activity` : null);
  const [rows, setRows] = useState<AiAct[] | null>(null);
  useEffect(() => {
    if (q.data) setRows(q.data.rows);
  }, [q.data]);
  useLiveEvent<AiAct>(can ? base : null, 'ai', (a) => setRows((r) => foldAct(r ?? [], a)));
  // A dropped line can miss a call: catch up when it comes back.
  useLiveEvent<null>(can ? base : null, 'open', () => q.reload());
  return { rows: can ? rows : [], reload: q.reload };
}

/** One line under the AI's name: working now, or when it was last here, and how much it did today. */
export function aiStatus(rows: AiAct[], now: number): { working: boolean; last: AiAct | null; today: number } {
  const last = rows[rows.length - 1] ?? null;
  const start = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate()).getTime();
  return {
    working: Boolean(last && now - last.at < NOW_MS),
    last,
    today: rows.filter((r) => r.at >= start).reduce((s, r) => s + r.n, 0),
  };
}

export function AiFeed({ rows }: { rows: AiAct[] }) {
  const now = useNow(15_000);
  const lines = useMemo(() => feedLines(rows), [rows]);
  const { working, last, today } = aiStatus(rows, now);
  const [open, setOpen] = useState<string | null>(null);
  if (!last) return null;
  // Two AIs at work (Claude Code in a terminal, Claude in its app): a line done by the other one says so.
  const more = (l: FeedLine) => [l.who !== last.who ? l.who : '', l.detail ?? ''].filter(Boolean).join(' · ');
  const vias = [...new Set(rows.slice(-30).map((r) => (r.via === 'cli' ? 'the command line' : 'MCP')))].join(' and ');
  return (
    <section className="card rise min-w-0 p-4 sm:p-6" aria-label="Your AI at work">
      <header className="mb-1 flex min-h-10 items-center gap-3" title={`Through ${vias}`}>
        <AgentLogo name={last.who} size={26} />
        <h2 className="card-h min-w-0 truncate">{last.who}</h2>
        {working && <LiveDot />}
        <span className="ml-auto shrink-0 text-[15px] text-muted">
          {working ? 'Working now' : timeAgo(last.at, now)}
        </span>
        {today > 0 && (
          <span
            className="tnum shrink-0 rounded-full bg-hover px-2.5 py-1 text-[15px] font-semibold"
            title={`${today} ${today === 1 ? 'thing' : 'things'} today`}
          >
            {today}
          </span>
        )}
      </header>
      <Lines
        rows={lines}
        id={(l) => l.key}
        icon={(l) => (
          <Icon
            name={l.ok ? KIND_ICON[l.kind] : 'x'}
            size={17}
            className={l.ok ? (l.kind === 'read' ? 'text-muted' : 'text-ink') : 'text-down-bad'}
          />
        )}
        name={(l) => <span className={l.kind === 'read' && l.ok ? 'font-normal text-ink-2' : ''}>{l.what}</span>}
        title={(l) => [l.ok ? '' : "Didn't work", more(l)].filter(Boolean).join('. ') || undefined}
        wrap
        first={8}
        cols={[
          { key: 'n', w: 34, phone: 0, get: (l) => (l.n > 1 && l.kind !== 'read' ? `${l.n}×` : '') },
          { key: 'at', w: 62, phone: 52, get: (l) => whenOf(l.at, now), title: (l) => new Date(l.at).toLocaleString() },
        ]}
        onOpen={(l) => setOpen(open === l.key ? null : l.key)}
        isOpen={(l) => open === l.key}
        body={(l) => (
          <p className="fade-in break-words px-1.5 pb-3 text-[16px] leading-relaxed text-muted sm:pl-12 sm:pr-2.5">
            {l.what}
            {l.ok ? '' : ". It didn't work"}
            {more(l) ? `. ${more(l)}` : ''}
            {l.n > 1 ? `. ${l.n} times` : ''}
          </p>
        )}
      />
    </section>
  );
}
