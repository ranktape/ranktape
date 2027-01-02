import { useEffect, useState } from 'react';
import { useApp } from '../context';
import { send, useData } from '../api';
import { shortDate } from '../format';
import { SiteIcon } from './logos';
import { useInOrderReady } from '../inOrder';

type Kind = 'yours' | 'taken' | 'free' | 'unknown' | 'link' | 'checking';
type Mark = 'mine' | 'hide' | null;

interface HandleRow {
  platform: string;
  label: string;
  home: string;
  group: 'code' | 'social' | 'host';
  name: string;
  url: string;
  kind: Kind;
  title: string;
  created_at: number | null;
  mark: Mark;
}

interface HandlesData {
  status: 'private' | 'no_name' | 'busy' | 'checking' | 'done';
  name: string | null;
  rows: HandleRow[];
  hidden: number;
  checked: number;
  total: number;
  yours: number;
  taken: number;
  free: number;
}

const SAY: Record<Kind, string> = {
  yours: 'Yours',
  taken: 'Someone else',
  free: 'Free',
  unknown: "Couldn't tell",
  link: 'Open to check',
  checking: 'Checking…',
};
const LEGEND: Kind[] = ['yours', 'taken', 'free', 'unknown', 'link'];
const GROUPS: Array<{ id: HandleRow['group']; say: string }> = [
  { id: 'code', say: 'Code' },
  { id: 'social', say: 'Social' },
  { id: 'host', say: 'App addresses' },
];

/** The platform's name, and the handle when it isn't the plain name (Bluesky with the site's own domain). */
const chipText = (r: HandleRow, name: string | null) => (r.name === name ? r.label : `${r.label} · ${r.name}`);

function sentence(d: HandlesData): string {
  if (d.status === 'busy' && d.checked === 0) return 'Many checks are waiting. Yours start in a few minutes.';
  if (d.checked === 0) return 'Checking your name on each platform…';
  const parts = [];
  if (d.yours) parts.push(`Yours on ${d.yours}`);
  parts.push(d.taken ? `someone else has it on ${d.taken}` : 'nobody else has it');
  if (d.free) parts.push(`free on ${d.free}`);
  const s = parts.join(' · ');
  return s.charAt(0).toUpperCase() + s.slice(1) + '.';
}

/**
 * Your name on platforms: GitHub, npm, Bluesky, YouTube and the hosts AI builders publish on, each asked
 * through its own public door and each proving itself every day. "Yours" needs proof (the account links to
 * the site); places behind a login are never guessed, only linked.
 */
export function HandlesCard() {
  const { base, canEdit } = useApp();
  const [live, setLive] = useState(true);
  const { data: d, error, reload } = useData<HandlesData>(`${base}/mentions/handles`, live ? 3_000 : 600_000);
  useInOrderReady(Boolean(d || error));
  const [open, setOpen] = useState<string | null>(null);
  const [rowOpen, setRowOpen] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const looking = d ? d.status === 'checking' || d.status === 'busy' : true;
  useEffect(() => setLive(looking), [looking]);
  if (!d || d.status === 'private' || d.status === 'no_name') return null;

  const keyOf = (r: HandleRow) => `${r.platform} ${r.name}`;
  const mark = async (r: HandleRow, m: Mark) => {
    setSending(keyOf(r));
    try {
      await send('POST', `${base}/mentions/handles/mark`, { platform: r.platform, name: r.name, mark: m });
      reload();
    } finally {
      setSending(null);
    }
  };
  const picked = open ? d.rows.find((r) => keyOf(r) === open) : undefined;
  const others = d.rows.filter((r) => r.kind === 'taken');
  const seen = new Set(d.rows.map((r) => r.kind));

  return (
    <section className="card rise p-3" style={{ '--i': 6 } as React.CSSProperties}>
      <h3 className="mb-1 flex flex-wrap items-baseline justify-between gap-2 px-1 card-h">
        <span>Your name on platforms{d.name && <span className="font-normal text-muted"> · {d.name}</span>}</span>
        {looking && (
          <span className="tnum text-[15px] font-normal text-muted" aria-live="polite">
            {d.checked} of {d.total} checked
          </span>
        )}
      </h3>
      <p className="px-1 pb-2 text-[16px]">{sentence(d)}</p>
      {looking && (
        <div className="dom-progress mx-1 mb-2" aria-hidden>
          <span style={{ width: `${d.total ? Math.round((d.checked / d.total) * 100) : 0}%` }} />
        </div>
      )}

      <div className="space-y-2 px-1">
        {GROUPS.map((g) => {
          const rows = d.rows.filter((r) => r.group === g.id);
          if (!rows.length) return null;
          return (
            <div key={g.id}>
              <p className="pb-1 text-[15px] text-muted">{g.say}</p>
              <div className="flex flex-wrap gap-1.5" role="list">
                {rows.map((r) =>
                  r.kind === 'link' ? (
                    <a
                      key={keyOf(r)}
                      role="listitem"
                      href={r.url}
                      target="_blank"
                      rel="noreferrer noopener nofollow"
                      data-kind="link"
                      title={`${r.url}: we can't see behind its login. Open it to check.`}
                      className="dom-chip press"
                    >
                      <SiteIcon domain={r.home} size={15} />
                      {chipText(r, d.name)}
                      <span aria-hidden className="text-muted">
                        ↗
                      </span>
                    </a>
                  ) : (
                    <button
                      key={keyOf(r)}
                      type="button"
                      role="listitem"
                      data-kind={r.kind}
                      aria-pressed={open === keyOf(r)}
                      onClick={() => setOpen(open === keyOf(r) ? null : keyOf(r))}
                      title={`${r.url}: ${SAY[r.kind]}`}
                      className="dom-chip press"
                    >
                      <SiteIcon domain={r.home} size={15} />
                      {chipText(r, d.name)}
                    </button>
                  ),
                )}
              </div>
            </div>
          );
        })}
      </div>

      {picked && <Detail row={picked} canEdit={canEdit} busy={sending === keyOf(picked)} onMark={mark} />}

      <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 px-1 text-[15px] text-muted" aria-label="What the colors mean">
        {LEGEND.filter((k) => seen.has(k)).map((k) => (
          <li key={k} className="flex items-center gap-1.5">
            <i className="dom-key" data-kind={k} aria-hidden />
            {SAY[k]}
          </li>
        ))}
      </ul>

      {others.length > 0 && (
        <ul className="mt-2 divide-y divide-[var(--border)] border-t border-[var(--border)]">
          {others.map((r) => (
            <li key={keyOf(r)} className="px-1 py-2 text-[16px]">
              <div className="flex items-center gap-2.5">
                <SiteIcon domain={r.home} size={18} />
                <span className="min-w-0 flex-1">
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noreferrer noopener nofollow"
                    className="block truncate font-medium hover:underline"
                  >
                    {r.url.replace(/^https?:\/\/(www\.)?/, '')}
                  </a>
                  <span className="block truncate text-[15px] text-muted">
                    {[r.title ? `“${r.title}”` : 'Someone else', r.created_at ? `since ${shortDate(r.created_at)}` : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setRowOpen(rowOpen === keyOf(r) ? null : keyOf(r))}
                  aria-expanded={rowOpen === keyOf(r)}
                  aria-label={`More about ${r.label}`}
                  className="press shrink-0 rounded-full px-2 py-0.5 text-[15px] text-muted hover:bg-hover hover:text-ink"
                >
                  More
                </button>
              </div>
              {rowOpen === keyOf(r) && <Detail row={r} canEdit={canEdit} busy={sending === keyOf(r)} onMark={mark} />}
            </li>
          ))}
        </ul>
      )}
      {d.hidden > 0 && (
        <p className="px-1 pt-1.5 text-[15px] text-muted">
          {d.hidden} {d.hidden === 1 ? "account you said isn't" : "accounts you said aren't"} related.
        </p>
      )}
    </section>
  );
}

/** One account: what we know, its link, and the owner's say. */
function Detail({
  row,
  canEdit,
  busy,
  onMark,
}: {
  row: HandleRow;
  canEdit: boolean;
  busy: boolean;
  onMark: (r: HandleRow, m: Mark) => Promise<void>;
}) {
  const btn = 'press rounded-full px-2 py-0.5 text-muted hover:bg-hover hover:text-ink disabled:opacity-50';
  const facts = [
    row.title ? `“${row.title}”` : '',
    row.created_at ? `since ${shortDate(row.created_at)}` : '',
    row.kind === 'unknown' ? "It didn't answer clearly today; we ask again in a few hours" : '',
  ].filter(Boolean);
  return (
    <div className="dom-detail mx-1 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2.5 py-2 text-[15px]">
      <i className="dom-key" data-kind={row.kind} aria-hidden />
      <b className="min-w-0 truncate font-medium">{row.url.replace(/^https?:\/\/(www\.)?/, '')}</b>
      <span className="text-muted">{SAY[row.kind]}</span>
      {facts.map((f) => (
        <span key={f} className="min-w-0 truncate text-muted">
          {f}
        </span>
      ))}
      <span className="ml-auto flex items-center gap-1">
        <a href={row.url} target="_blank" rel="noreferrer noopener nofollow" className={btn}>
          Open
        </a>
        {canEdit &&
          row.kind !== 'free' &&
          row.kind !== 'checking' &&
          (row.mark === 'mine' ? (
            <button type="button" disabled={busy} onClick={() => void onMark(row, null)} className={btn}>
              Not mine
            </button>
          ) : row.kind !== 'yours' ? (
            <>
              <button type="button" disabled={busy} onClick={() => void onMark(row, 'mine')} className={btn}>
                That's mine
              </button>
              <button type="button" disabled={busy} onClick={() => void onMark(row, 'hide')} className={btn}>
                Not related
              </button>
            </>
          ) : null)}
      </span>
    </div>
  );
}
